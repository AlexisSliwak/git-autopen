//! Selective editing. Resolve the affected DAG and prove which existing
//! signatures survive. Apply reconstructs that same plan from the immutable
//! main-process request and checks its digest before creating any objects.
mod request;
use super::{
    Review,
    commit::{self, Changes, CommitMetadata},
    structure::{self, Group},
};
use crate::git::{
    BatchCatFile, CommitWriter, Git, PackKeep, PendingTrees, SignatureVerifier, SignedCommits,
    Submit,
};
use crate::process::both;
use crate::profile::{Profile, SigningSession};
use request::{Request, Signing};
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;

pub const MAX_REQUEST: usize = 8 * 1024 * 1024;
const NO_PROFILE: &str =
    "Save a valid signing profile before editing signed history or signing commits.";

#[derive(Clone, Eq, Hash, PartialEq)]
enum Target {
    Existing(String),
    Written(usize),
}

impl Target {
    fn resolve<'a>(&'a self, written: &'a [String]) -> Result<&'a str, String> {
        match self {
            Self::Existing(id) => Ok(id),
            Self::Written(index) => written
                .get(*index)
                .map(String::as_str)
                .ok_or_else(|| "History is not parent-first.".into()),
        }
    }
}

struct Step {
    source: String,
    parents: Vec<Target>,
    changes: Changes,
    structural: bool,
    sign: bool,
}

#[derive(Default)]
struct Plan {
    steps: Vec<Step>,
    trees: PendingTrees,
    positions: HashMap<String, Option<Target>>,
    retired: HashSet<String>,
    impacts: Vec<String>,
    binding: Vec<u8>,
    bounded: bool,
    reachable: usize,
    check_collapse: bool,
    selected: usize,
    affected: usize,
    descendants: usize,
    signatures: usize,
    replacements: usize,
    renewals: usize,
    removals: usize,
    visible_bytes: usize,
}

struct Inspected {
    oid: String,
    meta: CommitMetadata,
    changed: bool,
    still_matches: bool,
    description: [String; 7],
}

impl Plan {
    // A signed commit needs verification only if this edit could affect it.
    // Finished batches have exact replacements. Inside this parent-first
    // batch, conservatively include descendants of every selection because
    // verifying a selected signature can itself decide if its ID changes.
    fn could_affect(
        &self,
        id: &str,
        meta: &CommitMetadata,
        request: &Request,
        possible: &HashSet<&str>,
    ) -> bool {
        request.selected.contains_key(id)
            || meta.parents.iter().any(|id| {
                possible.contains(id.as_str())
                    || self.positions.get(id).is_some_and(Option::is_some)
            })
    }

    fn target(&self, oid: &str) -> Result<Target, String> {
        // Every selected commit and reachable descendant is in the range.
        // Parents outside it retain their original bytes and signatures.
        match self.positions.get(oid) {
            Some(Some(target)) => Ok(target.clone()),
            None if !self.bounded => Err(format!(
                "Incomplete history. Parent {oid} was not visited before its child."
            )),
            _ => Ok(Target::Existing(oid.into())),
        }
    }

    fn record(&mut self, item: &Inspected, role: &str, signature: &str) {
        self.affected += 1;
        if role == "descendant" {
            self.descendants += 1;
        }
        if matches!(signature, "sign" | "renew" | "replace") {
            self.signatures += 1;
        }
        if signature == "renew" {
            self.renewals += 1;
        }
        if signature == "replace" {
            self.replacements += 1;
        }
        if signature == "remove" {
            self.removals += 1;
        }
        for field in [item.oid.as_str(), role, signature] {
            self.binding.extend_from_slice(field.as_bytes());
            self.binding.push(0);
        }
        // Include the complete impact list in the digest even when the
        // human-readable list must be clipped to fit the transport.
        if self.visible_bytes < 8 * 1024 * 1024 {
            let fields = [item.oid.clone(), role.into(), signature.into()];
            self.visible_bytes += fields
                .iter()
                .chain(item.description.iter())
                .map(|field| field.len() + 1)
                .sum::<usize>();
            self.impacts.extend(fields);
            self.impacts.extend(item.description.clone());
        }
    }

    fn group(&mut self, group: Group) -> Result<Target, String> {
        let mut parent = group
            .parent
            .as_deref()
            .map(|id| self.target(id))
            .transpose()?;
        self.trees = group.trees;
        for (source, changes) in group.steps {
            let index = self.steps.len();
            self.steps.push(Step {
                source,
                changes,
                structural: true,
                parents: parent.into_iter().collect(),
                sign: false,
            });
            parent = Some(Target::Written(index));
        }
        parent.ok_or_else(|| "This operation would remove the entire history.".into())
    }

    fn add(
        &mut self,
        mut item: Inspected,
        request: &Request,
        verified: bool,
        group: &mut Option<Group>,
    ) -> Result<(), String> {
        let id = &item.oid;
        let selection = request.selected.get(id);
        self.selected += usize::from(selection.is_some());
        let short = super::abbreviate(id);
        if let Some(interval) = group.as_ref() {
            if interval.chain.contains(id) {
                if interval.chain.first() == Some(id) {
                    if let Some((_, changes)) = interval.steps.first() {
                        if let commit::MessageChange::Reword(text) = &changes.message {
                            item.description[4] = preview_text(text);
                        }
                    }
                }
                self.record(&item, request.operation.name(), "");
                if interval.chain.last() == Some(id) {
                    let replacement =
                        self.group(group.take().ok_or("Missing structural interval.")?)?;
                    self.positions.insert(item.oid, Some(replacement));
                } else {
                    self.retired.insert(item.oid.clone());
                    self.positions.insert(item.oid, None);
                }
                return Ok(());
            }
        }
        let meta = &item.meta;
        let parents: Vec<_> = meta
            .parents
            .iter()
            .map(|id| self.target(id))
            .collect::<Result<_, _>>()?;
        let changed_parent = meta
            .parents
            .iter()
            .any(|id| self.positions.get(id).is_some_and(Option::is_some));
        // An ancestry path can omit an unchanged side of a merge. Its
        // commits are absent from the normal per-object collision check.
        if self.bounded
            && meta.parents.len() > 1
            && meta
                .parents
                .iter()
                .any(|id| !self.positions.contains_key(id))
        {
            self.check_collapse = true;
        }
        if changed_parent
            && meta
                .mergetag_targets
                .iter()
                .any(|id| self.positions.get(id).is_some_and(Option::is_some))
        {
            return Err(format!(
                "Cannot change {short}. A signed merge tag refers to a parent that would change."
            ));
        }
        if changed_parent
            && parents.iter().collect::<HashSet<_>>().len()
                < meta.parents.iter().collect::<HashSet<_>>().len()
        {
            return Err(format!(
                "This edit would collapse distinct parents of merge {short}."
            ));
        }
        let signing = selection.map(|s| s.signing).unwrap_or_default();
        let wants_sign = matches!(signing, Signing::Sign | Signing::Renew);
        if wants_sign && (!item.still_matches || (meta.has_signature && !meta.identity_matches)) {
            return Err(format!(
                "Commit {short} does not match the configured signing identity. Check the profile’s name, email and matching rule."
            ));
        }
        let remove = signing == Signing::Remove && meta.has_signature;
        if remove && (!verified || !meta.identity_matches) {
            return Err(format!(
                "Cannot remove the signature on {short}. It must verify against your configured key and identity."
            ));
        }
        let changed = changed_parent
            || item.changed
            || remove
            || (wants_sign && (!verified || signing == Signing::Renew));
        if !changed {
            self.positions.insert(item.oid, None);
            return Ok(());
        }
        if meta.has_signature
            && !remove
            && (!meta.identity_matches || !item.still_matches || (!verified && !wants_sign))
        {
            return Err(format!(
                "Cannot rewrite {short} without invalidating an existing signature. A signed commit must still match your profile and verify with its key. Only a matching commit explicitly selected for signing may replace another signature."
            ));
        }
        let sign = !remove && (wants_sign || meta.has_signature);
        let signature = if remove {
            "remove"
        } else if !sign {
            ""
        } else if verified {
            "renew"
        } else if meta.has_signature {
            "replace"
        } else {
            "sign"
        };
        self.record(
            &item,
            if selection.is_none() {
                "descendant"
            } else if item.changed {
                "edit"
            } else {
                "selected"
            },
            signature,
        );
        let index = self.steps.len();
        self.steps.push(Step {
            source: item.oid.clone(),
            parents,
            changes: selection.map(|s| s.changes.clone()).unwrap_or_default(),
            structural: false,
            sign,
        });
        self.positions
            .insert(item.oid, Some(Target::Written(index)));
        Ok(())
    }
}

fn preview_text(value: &str) -> String {
    const LIMIT: usize = 128 * 1024;
    if value.len() <= LIMIT {
        return value.into();
    }
    let mut end = LIMIT;
    while !value.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}\n… [Preview truncated at 128 KiB]", &value[..end])
}

fn describe(oid: &str, raw: &[u8], updated: &[u8]) -> [String; 7] {
    let before = commit::display_fields(oid, raw, false, false);
    let after = commit::display_fields(oid, updated, false, false);
    let person = |fields: &[String], index: usize| {
        format!(
            "{} <{}> · {}",
            fields[index],
            fields[index + 1],
            fields[index + 2]
        )
    };
    let mut fields: [String; 7] = Default::default();
    fields[0] = after[12].clone();
    for (index, slot) in [(3, 1), (6, 2)] {
        if before[index..index + 3] != after[index..index + 3] {
            fields[slot] = person(&after, index);
            fields[slot + 4] = person(&before, index);
        }
    }
    if let (Ok(old), Ok(new)) = (commit::message_text(raw), commit::message_text(updated)) {
        if old != new {
            fields[3] = preview_text(old);
            fields[4] = preview_text(new);
        }
    }
    fields
}

// Also return the body when `retain` asks for it and it is small enough or
// already in memory.
fn inspect(
    batch: &mut BatchCatFile,
    id: &str,
    request: &Request,
    profile: Option<&Profile>,
    retain: impl FnOnce(&CommitMetadata) -> bool,
) -> Result<(Inspected, Option<Vec<u8>>), String> {
    let changes = request
        .selected
        .get(id)
        .map(|selection| &selection.changes)
        .filter(|changes| !changes.is_empty());
    if let Some(changes) = changes {
        let raw = batch.read_commit(id)?;
        let meta = commit::inspect(&raw, profile)?;
        let transformed = commit::transform(&raw, changes)?;
        let still_matches = commit::inspect(&transformed, profile)?.identity_matches;
        let description = describe(id, &raw, &transformed);
        let retained = retain(&meta);
        let item = Inspected {
            oid: id.to_owned(),
            meta,
            changed: raw != transformed,
            still_matches,
            description,
        };
        Ok((item, retained.then_some(raw)))
    } else {
        let (meta, body) =
            batch.read_commit_headers_or_body(id, SignedCommits::MAX_BODY, |raw| {
                let meta = commit::inspect(raw, profile)?;
                let retained = retain(&meta);
                Ok((meta, retained))
            })?;
        let item = Inspected {
            oid: id.to_owned(),
            still_matches: meta.identity_matches,
            meta,
            changed: false,
            description: Default::default(),
        };
        Ok((item, body))
    }
}

fn build(
    git: &Git,
    request: &Request,
    profile: Option<&Profile>,
    verifier: Option<&SignatureVerifier<'_>>,
    reader: &mut Option<BatchCatFile>,
) -> Result<Plan, String> {
    let batch = git.reader(reader)?;
    let mut group = structure::prepare(batch, &request.operation, &request.ids)?;
    let mut interior = HashMap::new();
    if let Some(group) = &group {
        for pair in group.chain.windows(2) {
            interior.insert(pair[0].clone(), pair[1].clone());
        }
    }
    // Excluding the parents of a common ancestor cannot exclude a selection
    // or its descendants. Only a single anchor permits ancestry filtering.
    let anchor = group
        .as_ref()
        .map(|g| g.chain[0].clone())
        .or_else(|| (request.ids.len() == 1).then(|| request.ids[0].clone()));
    let anchor = anchor.as_deref();
    let base = if anchor.is_none() {
        git.common_base(&request.ids)?
    } else {
        None
    };
    // Preflight already proved that this is the current tip. No descendant
    // can follow it, so even an octopus merge needs only one object read.
    let tip_only = group.is_none() && anchor == Some(request.tip.as_str());
    let mut excluded = if let Some(group) = &group {
        group.parent.iter().cloned().collect()
    } else if tip_only {
        Vec::new()
    } else if let Some(id) = anchor.or(base.as_deref()) {
        match batch.read_commit_headers(id) {
            Ok(raw) => commit::inspect(raw, None)
                .map(|meta| meta.parents)
                .unwrap_or_default(),
            Err(_) => {
                // A missing or non-commit selection must still give the
                // usual branch-membership error. Discard the failed stream.
                *batch = git.cat_file_batch()?;
                Vec::new()
            }
        }
    } else {
        Vec::new()
    };
    if excluded.len() > BatchCatFile::MAX_REQUESTS {
        excluded.clear(); // Bound the command line even for octopus merges.
    }
    let bounded = tip_only || !excluded.is_empty();
    let mut plan = Plan {
        bounded,
        ..Plan::default()
    };
    let mut visit = |ids: Vec<String>| {
        let queued: Vec<_> = ids.iter().map(String::as_str).collect();
        batch.queue_commits(&queued)?;
        let mut items = Vec::with_capacity(ids.len());
        let mut possible = HashSet::new();
        let mut signed = verifier.map(SignatureVerifier::signed_commits);
        for id in &ids {
            let mut candidate = false;
            let (item, body) = inspect(batch, id, request, profile, |meta| {
                if plan.could_affect(id, meta, request, &possible) {
                    possible.insert(id.as_str());
                    candidate = meta.has_signature && meta.identity_matches;
                }
                candidate
            })
            .map_err(|error| format!("Cannot edit {}. {error}", super::abbreviate(id)))?;
            if item
                .meta
                .parents
                .iter()
                .any(|parent| interior.get(parent).is_some_and(|child| child != id))
            {
                return Err(format!(
                    "Cannot change this range. Another child, {}, depends on an intermediate commit.",
                    super::abbreviate(id)
                ));
            }
            // An identity can only match when there is a profile to verify with.
            if let (true, Some(signed)) = (candidate, &mut signed) {
                signed.push(id, body)?;
            }
            items.push((item, candidate));
        }
        let verified = match signed {
            Some(signed) => signed.finish(batch)?,
            None => Vec::new(),
        };
        let mut verified = verified.into_iter();
        for (item, candidate) in items {
            let valid = candidate && verified.next().unwrap_or(false);
            plan.add(item, request, valid, &mut group)?;
        }
        Ok(())
    };
    if tip_only {
        visit(vec![request.tip.clone()])?;
    } else if bounded {
        git.walk_edit_chunks(&request.tip, anchor, &excluded, visit)?;
    } else {
        git.walk_revision_chunks(&request.tip, visit)?;
    }
    if plan.selected != request.ids.len() || group.is_some() {
        return Err("Some selected commits are outside the checked-out branch. Switch to their branch or narrow the selection.".into());
    }
    plan.reachable = if bounded {
        git.reachable_count(&request.tip)?
    } else {
        plan.positions.len()
    };
    if plan.reachable < plan.positions.len() {
        return Err("The revision walk exceeds the reachable commit count.".into());
    }
    Ok(plan)
}

fn apply(
    git: &Git,
    plan: &mut Plan,
    profile: Option<&Profile>,
    verifier: Option<SignatureVerifier<'_>>,
    tip: &str,
    directory: Option<PathBuf>,
) -> Result<(String, Option<PackKeep>), String> {
    // Dropping an empty tip may reuse its existing parent without writing objects.
    let (written, pack) = if plan.steps.is_empty() {
        (Vec::new(), None)
    } else {
        let (written, keep) = write_steps(git, plan, profile, verifier, tip, directory)?;
        (written, Some(keep))
    };
    let new_tip = plan.target(tip)?.resolve(&written)?.to_owned();
    if new_tip == tip {
        return Err("This edit produced the original branch tip. No refs were changed.".into());
    }
    if plan.check_collapse
        && git.reachable_count(&new_tip)? != plan.reachable - plan.affected + written.len()
    {
        return Err("This edit would collapse distinct commits. Change their messages or metadata and preview again. No refs were changed.".into());
    }
    // Verify both installed objects through a reader opened after index-pack.
    let mut batch = git.cat_file_batch()?;
    if commit::tree(batch.read_commit_headers(&new_tip)?)?
        != commit::tree(batch.read_commit_headers(tip)?)?
    {
        return Err(
            "The edited branch would have a different file tree. No refs were changed.".into(),
        );
    }
    Ok((new_tip, pack))
}

fn write_steps(
    git: &Git,
    plan: &mut Plan,
    profile: Option<&Profile>,
    verifier: Option<SignatureVerifier<'_>>,
    tip: &str,
    directory: Option<PathBuf>,
) -> Result<(Vec<String>, PackKeep), String> {
    let header = commit::signature_header_for_oid(tip)?;
    let count = plan.steps.iter().filter(|step| step.sign).count();
    let mut signing = if count == 0 {
        None
    } else {
        let session = profile.ok_or(NO_PROFILE)?.signing_session(count)?;
        Some((session, verifier.ok_or(NO_PROFILE)?))
    };
    let mut batch = git.cat_file_batch()?;
    let objects = plan.steps.len() + plan.trees.len();
    let mut writer = git.commit_writer(tip.len(), objects, directory)?;
    writer.write_trees(std::mem::take(&mut plan.trees))?;
    let written = match &mut signing {
        Some((signer, verifier)) => verifier.check_while(count, |check_new| {
            write_commits(
                plan,
                &mut batch,
                &mut writer,
                header,
                Some((signer, check_new)),
            )
        }),
        None => write_commits(plan, &mut batch, &mut writer, header, None),
    }?;
    drop(batch);
    let verifier = signing.map(|(_, verifier)| verifier);
    let pack = writer.finish()?;
    if let Some(verifier) = verifier {
        verifier.verify_signed()?;
    }
    Ok((written, pack))
}

fn write_commits(
    plan: &Plan,
    batch: &mut BatchCatFile,
    writer: &mut CommitWriter,
    header: &[u8],
    mut signing: Option<(&mut SigningSession<'_>, &mut Submit<'_>)>,
) -> Result<Vec<String>, String> {
    let mut written = Vec::with_capacity(plan.steps.len());
    let mut unique = HashSet::with_capacity(plan.steps.len());
    for chunk in plan.steps.chunks(BatchCatFile::MAX_REQUESTS) {
        batch.queue_commits(
            &chunk
                .iter()
                .map(|step| step.source.as_str())
                .collect::<Vec<_>>(),
        )?;
        for step in chunk {
            let raw = batch.read_commit(&step.source)?;
            let raw = if step.changes.is_empty() {
                raw
            } else {
                commit::transform(&raw, &step.changes)?
            };
            let parents = step
                .parents
                .iter()
                .map(|parent| parent.resolve(&written))
                .collect::<Result<Vec<_>, _>>()?;
            let unsigned = if step.structural {
                commit::linear_parent(&raw, parents.first().copied())?
            } else {
                commit::rewrite_commit(raw, parents.into_iter().map(Some))?
            };
            let edited = if step.sign {
                let (signer, _) = signing.as_mut().ok_or(NO_PROFILE)?;
                let signature = signer.sign(&unsigned)?;
                commit::embed_signature(unsigned, &signature, header)?
            } else {
                unsigned
            };
            let id = writer.write_commit(&edited)?;
            // Even when two parents have distinct plan slots, editing their
            // messages or identities can make their complete bytes identical.
            // Detect convergence against surviving originals and prior writes.
            // Squash/fixup may deliberately reproduce a retired member.
            let survives =
                matches!(plan.positions.get(&id), Some(None)) && !plan.retired.contains(&id);
            if survives || !unique.insert(id.clone()) {
                return Err(format!(
                    "This edit would collapse distinct commits into {}. Change their messages or metadata and preview again. No refs were changed.",
                    super::abbreviate(&id)
                ));
            }
            if step.sign {
                let (_, check_new) = signing.as_mut().ok_or(NO_PROFILE)?;
                check_new(&id, edited)?;
            }
            written.push(id);
        }
    }
    Ok(written)
}

pub fn run(
    git: &Git,
    input: &str,
    review: Option<Review<'_>>,
    reader: &mut Option<BatchCatFile>,
) -> Result<Vec<String>, String> {
    let request = Request::parse(input)?;
    let (branch, tip, pack) = git.prepare_history_rewrite_with_pack()?;
    if branch != request.branch || tip != request.tip {
        return Err("The branch or tip changed. Refresh history and preview again.".into());
    }
    let original_profile = git.profile_bytes()?;
    let needs_profile = request
        .selected
        .values()
        .any(|item| item.signing != Signing::Keep);
    // Use the exact bytes bound to the review. A second configuration read
    // could select a different executable even with the same fingerprint.
    let profile = match Git::decode_profile(original_profile.as_deref()) {
        Ok(Some(profile)) if needs_profile => Some(profile.ready()?),
        Ok(Some(profile)) => profile.ready().ok(),
        _ if needs_profile => return Err(NO_PROFILE.into()),
        _ => None,
    };
    // Apply reuses the public keys and policy that the plan was built with.
    let verifier = profile.as_ref().map(|p| git.signature_verifier(p));
    let mut plan = build(git, &request, profile.as_ref(), verifier.as_ref(), reader)?;
    let mut fields = vec![
        branch.clone(),
        tip.clone(),
        request.operation.name().into(),
        profile
            .as_ref()
            .map(|profile| profile.fingerprint.clone())
            .unwrap_or_default(),
        plan.reachable.to_string(),
        plan.selected.to_string(),
        plan.affected.to_string(),
        plan.descendants.to_string(),
        plan.signatures.to_string(),
        plan.replacements.to_string(),
        plan.renewals.to_string(),
        plan.removals.to_string(),
        plan.steps.len().to_string(),
    ];
    let mut binding = std::mem::take(&mut plan.binding);
    binding.extend_from_slice(fields.join("\0").as_bytes());
    binding.push(0);
    binding.extend_from_slice(original_profile.as_deref().unwrap_or_default());
    binding.push(0);
    binding.extend_from_slice(input.as_bytes());
    let token = Git::digest(&binding, tip.len() == 64);
    fields.insert(0, token.clone());
    if let Some(review) = review {
        if token != review.token || plan.affected == 0 {
            return Err(
                "The edit request, signing profile or affected commits changed. Preview again."
                    .into(),
            );
        }
        *reader = None;
        let (new_tip, _pack) = apply(git, &mut plan, profile.as_ref(), verifier, &tip, pack)?;
        let (safe, current_profile) = both(
            || super::recheck_tip(git, &branch, &tip),
            || git.profile_bytes(),
        )?;
        safe?;
        if current_profile? != original_profile {
            return Err("The signing profile changed during editing. Preview again.".into());
        }
        let backup =
            git.update_branch_with_backup(&branch, &tip, &new_tip, Some(review.receipt))?;
        fields.extend([new_tip, backup]);
    } else {
        fields.extend(plan.impacts);
    }
    Ok(fields)
}
