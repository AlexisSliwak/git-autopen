use std::collections::HashMap;
use std::io::{self, Write};
use std::num::NonZeroUsize;
use std::ops::Range;
use std::path::Path;

use crate::crypto::{Sha256, hex};
use crate::git::{BatchCatFile, Git, SignatureVerifier, SignedCommits};
use crate::process::both;
use crate::profile::Profile;

pub(crate) mod commit;
pub mod edit;
mod structure;
use commit::{embed_signature, parse_metadata, rewrite_commit, signature_header_for_oid};

// Reserve space for each kind so a long unsigned prefix cannot hide replacements.
const PREVIEW_PER_ACTION: usize = 10_000;

#[derive(Debug)]
pub struct HistoryResult {
    branch: String,
    original_tip: String,
    publication: Option<Publication>,
    reachable_commits: usize,
    matching_commits: usize,
    already_signed: usize,
    commits_to_sign: usize,
    descendants_to_rewrite: usize,
    replacements: usize,
    resignatures: usize,
    change_digest: String,
    display_digest: String,
    preview_rows: Vec<String>,
}

#[derive(Debug)]
struct Publication {
    new_tip: String,
    backup: String,
}

impl HistoryResult {
    /// Includes everything the user authorizes in the desktop preview. Git ref
    /// names exclude control bytes and the profile encoding is ASCII.
    fn review_fields(&self, profile: &Profile) -> Result<Vec<String>, String> {
        Ok(vec![
            self.branch.clone(),
            self.original_tip.clone(),
            profile.encode()?,
            self.reachable_commits.to_string(),
            self.matching_commits.to_string(),
            self.already_signed.to_string(),
            self.commits_to_sign.to_string(),
            self.descendants_to_rewrite.to_string(),
            self.replacements.to_string(),
            self.resignatures.to_string(),
            self.change_digest.clone(),
            self.display_digest.clone(),
        ])
    }

    pub fn desktop_fields(&mut self, profile: &Profile) -> Result<Vec<String>, String> {
        let mut fields = self.review_fields(profile)?;
        if let Some(publication) = &self.publication {
            fields.extend([publication.new_tip.clone(), publication.backup.clone()]);
        } else {
            fields.append(&mut self.preview_rows);
        }
        Ok(fields)
    }

    fn needs_changes(&self) -> bool {
        self.commits_to_sign != 0 || self.descendants_to_rewrite != 0
    }

    pub fn output_error(&self, error: io::Error) -> String {
        match &self.publication {
            Some(Publication { new_tip, backup }) => format!(
                "history was rewritten: {} is at {new_tip}, backup {backup} is at {}; \
                 could not write history summary: {error}",
                self.branch, self.original_tip
            ),
            None => format!("could not write history summary (no refs were changed): {error}"),
        }
    }

    pub fn write_to(&self, profile: &Profile, output: &mut impl Write) -> io::Result<()> {
        writeln!(output, "Branch: {}", self.branch)?;
        writeln!(
            output,
            "Identity: {} <{}> ({})",
            profile.name,
            profile.email,
            profile.match_field.as_str()
        )?;
        writeln!(output, "Reachable commits: {}", self.reachable_commits)?;
        writeln!(output, "Matching commits: {}", self.matching_commits)?;
        writeln!(
            output,
            "Already signed with configured key: {}",
            self.already_signed
        )?;
        writeln!(output, "Matching commits to sign: {}", self.commits_to_sign)?;
        writeln!(
            output,
            "Unsigned descendants to recreate: {}",
            self.descendants_to_rewrite
        )?;

        if let Some(Publication { new_tip, backup }) = &self.publication {
            writeln!(output)?;
            writeln!(output, "History rewritten successfully.")?;
            writeln!(output, "  Old tip: {}", self.original_tip)?;
            writeln!(output, "  New tip: {new_tip}")?;
            writeln!(output, "  Backup:  {backup}")?;
        } else if self.needs_changes() {
            writeln!(output)?;
            writeln!(
                output,
                "Preview only. Run `git autopen sign-history --apply` to rewrite history."
            )?;
        } else {
            writeln!(output, "No history changes are needed.")?;
        }
        Ok(())
    }
}

#[derive(Debug)]
struct PlanEntry {
    oid: Box<str>,
    // Slice of the plan's parent indices, in the commit's original order.
    parents: Range<usize>,
    identity_matches: bool,
}

// The one-based position among changed commits, or None for an unchanged parent.
type ParentIndex = Option<NonZeroUsize>;

#[derive(Debug)]
struct RewritePlan {
    summary: HistoryResult,
    entries: Vec<PlanEntry>,
    parent_indices: Vec<ParentIndex>,
    check_collapse: bool,
}

pub fn run(git: &Git, profile: &Profile, apply: bool) -> Result<HistoryResult, String> {
    run_checked(git, profile, apply, None, &mut None)
}

/// The desktop owns both the reviewed plan and the private recovery path.
pub struct Review<'a> {
    pub token: &'a str,
    pub receipt: &'a Path,
}

pub fn run_checked(
    git: &Git,
    profile: &Profile,
    apply: bool,
    reviewed: Option<Review<'_>>,
    reader: &mut Option<BatchCatFile>,
) -> Result<HistoryResult, String> {
    let (branch, original_tip, pack) = git.prepare_history_rewrite_with_pack()?;
    let batch = git.reader(reader)?;
    // Apply reuses the public keys and policy that the plan was built with.
    let mut verifier = git.signature_verifier(profile);
    let mut plan = build_plan(git, profile, &verifier, branch, original_tip, apply, batch)?;
    if let Some(reviewed) = &reviewed {
        if plan.summary.review_fields(profile)?.join("\n") != reviewed.token {
            return Err(
                "The branch, tip, signing profile, or plan changed. Preview again before signing."
                    .to_owned(),
            );
        }
    }
    if !apply || !plan.summary.needs_changes() {
        return Ok(plan.summary);
    }

    let signature_header = signature_header_for_oid(&plan.summary.original_tip)?;
    let mut signer = profile.signing_session(plan.summary.commits_to_sign)?;
    let mut rewritten_oids: Vec<String> = Vec::with_capacity(plan.entries.len());
    let mut writer =
        git.commit_writer(plan.summary.original_tip.len(), plan.entries.len(), pack)?;
    verifier.check_while(plan.summary.commits_to_sign, |check_new| {
        for chunk in plan.entries.chunks(BatchCatFile::MAX_REQUESTS) {
            let requests: Vec<_> = chunk.iter().map(|entry| entry.oid.as_ref()).collect();
            batch.queue_commits(&requests)?;
            for entry in chunk {
                let raw = batch.read_commit(&entry.oid)?;
                let new_parents = plan.parent_indices[entry.parents.clone()]
                    .iter()
                    .map(|parent| parent.map(|index| rewritten_oids[index.get() - 1].as_str()));
                let unsigned = rewrite_commit(raw, new_parents)
                    .map_err(|error| format!("could not rewrite commit {}: {error}", entry.oid))?;
                let rewritten = if entry.identity_matches {
                    let signature = signer
                        .sign(&unsigned)
                        .map_err(|error| format!("could not sign commit {}: {error}", entry.oid))?;
                    embed_signature(unsigned, &signature, signature_header).map_err(|error| {
                        format!(
                            "could not embed signature for commit {}: {error}",
                            entry.oid
                        )
                    })?
                } else {
                    unsigned
                };
                let new_oid = writer.write_commit(&rewritten).map_err(|error| {
                    format!("could not store rewritten commit {}: {error}", entry.oid)
                })?;
                if entry.identity_matches {
                    check_new(&new_oid, rewritten)?;
                }
                rewritten_oids.push(new_oid);
            }
        }
        Ok(())
    })?;
    drop(signer);
    *reader = None;
    let _pack = writer.finish()?;
    verifier.verify_signed()?;

    let new_tip = plan
        .entries
        .last()
        .filter(|entry| entry.oid.as_ref() == plan.summary.original_tip)
        .and_then(|_| rewritten_oids.pop())
        .ok_or_else(|| "rewritten history did not produce a branch tip".to_owned())?;
    if new_tip == plan.summary.original_tip {
        return Err("rewrite unexpectedly produced the original branch tip".to_owned());
    }
    // Signing can reproduce a commit already present on a different merge
    // path. A linear history needs no second walk.
    if plan.check_collapse && git.reachable_count(&new_tip)? != plan.summary.reachable_commits {
        return Err("Signing would collapse distinct commits. No refs were changed.".into());
    }
    let (branch, original_tip) = (&plan.summary.branch, &plan.summary.original_tip);
    if reviewed.is_some() {
        let (safe, current_profile) = both(
            || recheck_tip(git, branch, original_tip),
            || git.load_profile()?.ready(),
        )?;
        safe?;
        if &current_profile? != profile {
            return Err("The signing profile changed during signing. Preview again.".to_owned());
        }
    } else {
        recheck_tip(git, branch, original_tip)?;
    }
    let backup = git.update_branch_with_backup(
        &plan.summary.branch,
        &plan.summary.original_tip,
        &new_tip,
        reviewed.map(|review| review.receipt),
    )?;
    plan.summary.publication = Some(Publication { new_tip, backup });
    Ok(plan.summary)
}

/// Reverse a confirmed publication from this desktop session. The original
/// object bytes (including signatures) are reused, never reconstructed.
pub fn reverse(
    git: &Git,
    branch: &str,
    current: &str,
    source: &str,
    target: &str,
    receipt: Option<&Path>,
    batch: &mut Option<BatchCatFile>,
) -> Result<Vec<String>, String> {
    let (actual_branch, actual_tip) = git.prepare_history_rewrite()?;
    if branch != actual_branch || current != actual_tip {
        return Err("The branch or tip changed since the last rewrite. Inspect Backups and create a recovery branch instead.".into());
    }
    let base = source
        .strip_prefix("refs/git-autopen/backups/")
        .and_then(|name| name.split_once('/'));
    if !base.is_some_and(|(stamp, name)| {
        branch.strip_prefix("refs/heads/") == Some(name)
            && stamp.split_once('-').is_some_and(|(time, pid)| {
                [time, pid]
                    .iter()
                    .all(|part| !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit()))
            })
    }) || current == target
        || current.len() != target.len()
    {
        return Err("This backup does not match the previous rewrite.".into());
    }
    crate::git::validate_oid(target)?;
    let found = git.capture(&["show-ref", "--verify", "--hash", source])?;
    if !found.status.success() || found.stdout.trim_ascii_end() != target.as_bytes() {
        return Err("The backup changed or is no longer available. Refresh Backups.".into());
    }
    let reader = git.reader(batch)?;
    reader.queue_commits(&[current, target])?;
    let tree = commit::tree(reader.read_commit_headers(current)?)?;
    if tree != commit::tree(reader.read_commit_headers(target)?)? {
        return Err(
            "Restoring this backup would change the file tree. Create a recovery branch instead."
                .into(),
        );
    }
    let mut fields = vec![branch.into(), current.into(), source.into(), target.into()];
    if let Some(receipt) = receipt {
        recheck_tip(git, branch, current)?;
        let backup = git.publish_tip(branch, current, target, Some(receipt), Some(source))?;
        fields.push(backup);
    }
    Ok(fields)
}

fn recheck_tip(git: &Git, branch: &str, tip: &str) -> Result<(), String> {
    let (current_branch, current_tip) = git
        .prepare_history_rewrite()
        .map_err(|error| format!("repository became unsafe during the rewrite: {error}"))?;
    if current_branch != branch || current_tip != tip {
        return Err(format!(
            "repository history changed during the rewrite (expected {} at {}, found {} at {})",
            branch, tip, current_branch, current_tip
        ));
    }

    Ok(())
}

fn build_plan(
    git: &Git,
    profile: &Profile,
    verifier: &SignatureVerifier<'_>,
    branch: String,
    original_tip: String,
    apply: bool,
    batch: &mut BatchCatFile,
) -> Result<RewritePlan, String> {
    let mut positions = HashMap::new();
    let mut entries = Vec::new();
    let mut parent_indices = Vec::new();
    let mut check_collapse = false;
    let mut changes = Sha256::new();
    let mut displayed = None;
    let mut summary = HistoryResult {
        branch,
        original_tip,
        publication: None,
        reachable_commits: 0,
        matching_commits: 0,
        already_signed: 0,
        commits_to_sign: 0,
        descendants_to_rewrite: 0,
        replacements: 0,
        resignatures: 0,
        change_digest: String::new(),
        display_digest: String::new(),
        preview_rows: Vec::new(),
    };

    git.walk_revision_chunks(&summary.original_tip, |oids| {
        summary.reachable_commits += oids.len();
        let requests: Vec<_> = oids.iter().map(String::as_str).collect();
        batch.queue_commits(&requests)?;
        // Retain bounded metadata, and only the bodies whose signatures need
        // checking. Verify those together, before propagating changes
        // parent-first.
        let mut inspected = Vec::with_capacity(oids.len());
        let mut signed = verifier.signed_commits();
        for oid in &requests {
            let (metadata, body) =
                batch.read_commit_headers_or_body(oid, SignedCommits::MAX_BODY, |raw| {
                    let metadata = parse_metadata(raw, profile)
                        .map_err(|error| format!("could not inspect commit {oid}: {error}"))?;
                    let wanted = metadata.identity_matches && metadata.has_signature;
                    Ok((metadata, wanted))
                })?;
            if metadata.identity_matches && metadata.has_signature {
                signed.push(oid, body)?;
            }
            inspected.push(metadata);
        }
        let mut verified = signed.finish(batch)?.into_iter();
        drop(requests);
        for (oid, metadata) in oids.into_iter().zip(inspected) {
            let identity_matches = metadata.identity_matches;
            if identity_matches {
                summary.matching_commits += 1;
            }

            let parents =
                append_parent_indices(&oid, &metadata.parents, &positions, &mut parent_indices)?;
            let parent_changed = parent_indices[parents.clone()]
                .iter()
                .any(Option::is_some);

            let signed_with_configured_key = if identity_matches && metadata.has_signature {
                verified
                    .next()
                    .ok_or_else(|| format!("missing verification result for commit {oid}"))?
            } else {
                false
            };
            if signed_with_configured_key {
                summary.already_signed += 1;
            }

            if metadata.mergetag_targets.iter().any(|target| {
                positions
                    .get(target.as_str())
                    .is_none_or(Option::is_some)
            }) {
                return Err(format!(
                    "cannot safely rewrite commit {} because an affected parent is represented by a \
                 signed merge tag",
                    abbreviate(&oid)
                ));
            }
            if parent_changed && metadata.has_signature && !identity_matches {
                return Err(format!(
                    "cannot rewrite nonmatching descendant commit {} without invalidating its existing \
                 signature; narrow the branch history or handle that signature explicitly",
                    abbreviate(&oid)
                ));
            }

            let will_change = parent_changed || (identity_matches && !signed_with_configured_key);
            let position = if will_change {
                let (action, ordinal) = if identity_matches {
                    summary.commits_to_sign += 1;
                    if signed_with_configured_key {
                        // A parent changed, so even a good signature must be recreated.
                        summary.resignatures += 1;
                        ("resign", summary.resignatures)
                    } else if metadata.has_signature {
                        summary.replacements += 1;
                        ("replace", summary.replacements)
                    } else {
                        ("sign", summary.commits_to_sign - summary.replacements - summary.resignatures)
                    }
                } else {
                    summary.descendants_to_rewrite += 1;
                    ("recreate", summary.descendants_to_rewrite)
                };
                // The desktop checks the displayed rows. Apply also checks the
                // complete stream. They share one digest until the first omission.
                let record = |hash: &mut Sha256| {
                    hash.update(action.as_bytes());
                    hash.update(b" ");
                    hash.update(oid.as_bytes());
                    hash.update(b"\n");
                };
                if ordinal > PREVIEW_PER_ACTION {
                    displayed.get_or_insert_with(|| changes.clone());
                } else {
                    if let Some(visible) = &mut displayed {
                        record(visible);
                    }
                    if !apply {
                        summary.preview_rows.push(format!("{action} {oid}"));
                    }
                }
                record(&mut changes);
                NonZeroUsize::new(summary.commits_to_sign + summary.descendants_to_rewrite)
            } else {
                None
            };
            let oid = oid.into_boxed_str();
            if apply && will_change {
                check_collapse |= parent_changed && parents.len() > 1;
                entries.push(PlanEntry {
                    oid: oid.clone(),
                    parents,
                    identity_matches,
                });
            } else {
                parent_indices.truncate(parents.start);
            }
            positions.insert(oid, position);
        }
        Ok(())
    })?;

    summary.change_digest = hex(&changes.finalize());
    summary.display_digest = displayed.map_or_else(
        || summary.change_digest.clone(),
        |hash| hex(&hash.finalize()),
    );
    Ok(RewritePlan {
        entries,
        parent_indices,
        check_collapse,
        summary,
    })
}

fn abbreviate(oid: &str) -> &str {
    &oid[..oid.len().min(12)]
}

// Resolve every edge before admitting an entry to the plan, even when an earlier
// parent already changes. Apply can then use indices without another OID map.
fn append_parent_indices(
    oid: &str,
    parents: &[String],
    positions: &HashMap<Box<str>, ParentIndex>,
    indices: &mut Vec<ParentIndex>,
) -> Result<Range<usize>, String> {
    let start = indices.len();
    for parent in parents {
        let index = positions.get(parent.as_str()).ok_or_else(|| {
            format!("history is incomplete or not parent-first: {oid} references {parent}")
        })?;
        indices.push(*index);
    }
    Ok(start..indices.len())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn published_history() -> HistoryResult {
        HistoryResult {
            branch: "refs/heads/main".into(),
            original_tip: "old-tip".into(),
            publication: Some(Publication {
                new_tip: "new-tip".into(),
                backup: "refs/git-autopen/backups/test/main".into(),
            }),
            reachable_commits: 1,
            matching_commits: 1,
            already_signed: 0,
            commits_to_sign: 1,
            descendants_to_rewrite: 0,
            replacements: 0,
            resignatures: 0,
            change_digest: String::new(),
            display_digest: String::new(),
            preview_rows: Vec::new(),
        }
    }

    #[test]
    fn history_summary_reports_output_errors_and_completion_state() {
        let profile = Profile {
            name: "Example".into(),
            email: "example@example.com".into(),
            fingerprint: "A".repeat(40),
            match_field: crate::profile::MatchField::Author,
            signer: crate::profile::Signer::OpenPgp("gpg".into()),
        };
        let mut result = published_history();
        let mut output = Vec::new();
        result.write_to(&profile, &mut output).unwrap();
        let text = String::from_utf8(output).unwrap();
        assert!(text.contains("History rewritten successfully."));
        assert!(text.contains("Old tip: old-tip"));
        assert!(text.contains("New tip: new-tip"));
        assert!(text.contains("Backup:  refs/git-autopen/backups/test/main"));
        // A full fixed-size sink returns WriteZero, including after partial output.
        let mut short_output = [0; 16];
        let error = result
            .write_to(&profile, &mut short_output.as_mut_slice())
            .unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::WriteZero);

        result.publication = None;
        let mut output = Vec::new();
        result.write_to(&profile, &mut output).unwrap();
        let text = String::from_utf8(output).unwrap();
        assert!(text.contains("Preview only."));
        assert!(!text.contains("History rewritten successfully."));
        result.commits_to_sign = 0;
        let mut output = Vec::new();
        result.write_to(&profile, &mut output).unwrap();
        assert!(
            String::from_utf8(output)
                .unwrap()
                .contains("No history changes are needed.")
        );
    }

    #[test]
    fn parent_positions_preserve_merge_order_and_repeated_edges() {
        let second = NonZeroUsize::new(1);
        let positions = HashMap::from([("first".into(), None), ("second".into(), second)]);
        let mut indices = Vec::new();
        let root = append_parent_indices("root", &[], &positions, &mut indices).unwrap();
        let linear =
            append_parent_indices("child", &["first".into()], &positions, &mut indices).unwrap();
        let parents = ["second", "first", "second"].map(str::to_owned);
        let merge = append_parent_indices("merge", &parents, &positions, &mut indices).unwrap();
        assert_eq!(indices[root], []);
        assert_eq!(indices[linear], [None]);
        assert_eq!(indices[merge], [second, None, second]);
    }

    #[test]
    fn parent_positions_reject_missing_later_merge_parents() {
        let positions = HashMap::from([("first".into(), NonZeroUsize::new(1))]);
        let parents = ["first", "missing"].map(str::to_owned);
        assert_eq!(
            append_parent_indices("merge", &parents, &positions, &mut Vec::new()).unwrap_err(),
            "history is incomplete or not parent-first: merge references missing"
        );
    }

    #[test]
    fn history_output_errors_distinguish_completed_apply_from_preview_and_noop() {
        let mut result = published_history();
        let error = result.output_error(io::ErrorKind::BrokenPipe.into());
        for expected in [
            "history was rewritten",
            "refs/heads/main",
            "old-tip",
            "new-tip",
            "refs/git-autopen/backups/test/main",
        ] {
            assert!(error.contains(expected), "{error}");
        }
        result.publication = None;
        for commits_to_sign in [1, 0] {
            result.commits_to_sign = commits_to_sign;
            let error = result.output_error(io::ErrorKind::BrokenPipe.into());
            assert!(error.contains("no refs were changed"));
            assert!(!error.contains("history was rewritten"));
        }
    }
}
