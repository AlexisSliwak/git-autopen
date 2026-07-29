use std::collections::HashMap;

use crate::git::Git;
use crate::gpg;
use crate::profile::{MatchField, Profile};

#[derive(Debug)]
pub struct HistoryResult {
    pub branch: String,
    pub original_tip: String,
    pub rewritten_tip: String,
    pub backup_ref: Option<String>,
    pub reachable_commits: usize,
    pub matching_commits: usize,
    pub already_signed: usize,
    pub commits_to_sign: usize,
    pub descendants_to_rewrite: usize,
    pub applied: bool,
}

impl HistoryResult {
    pub fn print(&self, profile: &Profile) {
        println!("Branch: {}", self.branch);
        println!(
            "Identity: {} <{}> ({})",
            profile.name,
            profile.email,
            profile.match_field.as_str()
        );
        println!("Reachable commits: {}", self.reachable_commits);
        println!("Matching commits: {}", self.matching_commits);
        println!(
            "Already signed with configured key: {}",
            self.already_signed
        );
        println!("Matching commits to sign: {}", self.commits_to_sign);
        println!(
            "Unsigned descendants to recreate: {}",
            self.descendants_to_rewrite
        );

        if self.commits_to_sign == 0 && self.descendants_to_rewrite == 0 {
            println!("No history changes are needed.");
        } else if !self.applied {
            println!();
            println!("Preview only. Run `git autopen sign-history --apply` to rewrite history.");
        } else {
            println!();
            println!("History rewritten successfully.");
            println!("  Old tip: {}", self.original_tip);
            println!("  New tip: {}", self.rewritten_tip);
            if let Some(backup) = &self.backup_ref {
                println!("  Backup:  {backup}");
            }
        }
    }
}

#[derive(Debug)]
struct PlanEntry {
    oid: String,
    parents: Vec<String>,
    identity_matches: bool,
    will_change: bool,
}

#[derive(Debug)]
struct RewritePlan {
    branch: String,
    original_tip: String,
    entries: Vec<PlanEntry>,
    matching_commits: usize,
    already_signed: usize,
    commits_to_sign: usize,
    descendants_to_rewrite: usize,
}

#[derive(Debug)]
struct CommitMetadata {
    parents: Vec<String>,
    author: Identity,
    committer: Identity,
    has_signature: bool,
    has_mergetag: bool,
}

#[derive(Debug)]
struct Identity {
    name: Vec<u8>,
    email: Vec<u8>,
}

#[derive(Clone, Copy, Debug)]
struct HeaderBlock<'a> {
    name: &'a [u8],
    value: &'a [u8],
    raw: &'a [u8],
}

pub fn run(git: &Git, profile: &Profile, apply: bool) -> Result<HistoryResult, String> {
    let plan = build_plan(git, profile)?;
    if !apply || (plan.commits_to_sign == 0 && plan.descendants_to_rewrite == 0) {
        return Ok(result_from_plan(plan, None, None, false));
    }

    let mut mapping = HashMap::with_capacity(plan.entries.len());
    let mut batch = git.cat_file_batch()?;
    for entry in &plan.entries {
        if !entry.will_change {
            mapping.insert(entry.oid.clone(), entry.oid.clone());
            continue;
        }

        let raw = batch.read_commit(&entry.oid)?;
        let new_parents: Vec<_> = entry
            .parents
            .iter()
            .map(|parent| {
                mapping.get(parent).cloned().ok_or_else(|| {
                    format!(
                        "history order error: parent {parent} of {} was not processed",
                        entry.oid
                    )
                })
            })
            .collect::<Result<_, _>>()?;
        let unsigned = rewrite_commit(&raw, &new_parents)?;
        let rewritten = if entry.identity_matches {
            let signature =
                gpg::sign_payload(&profile.gpg_program, &profile.fingerprint, &unsigned)
                    .map_err(|error| format!("could not sign commit {}: {error}", entry.oid))?;
            embed_signature(&unsigned, &signature)?
        } else {
            unsigned
        };
        let new_oid = git.write_commit_object(&rewritten)?;
        if entry.identity_matches {
            let signer = git.signature_primary_fingerprint(&new_oid, profile)?;
            if signer.as_deref() != Some(profile.fingerprint.as_str()) {
                return Err(format!(
                    "rewritten commit {new_oid} did not verify with the configured fingerprint"
                ));
            }
        }
        mapping.insert(entry.oid.clone(), new_oid);
    }
    drop(batch);

    let new_tip = mapping
        .get(&plan.original_tip)
        .cloned()
        .ok_or_else(|| "rewritten history did not produce a branch tip".to_owned())?;
    if new_tip == plan.original_tip {
        return Err("rewrite unexpectedly produced the original branch tip".to_owned());
    }
    let backup = git.update_branch_with_backup(&plan.branch, &plan.original_tip, &new_tip)?;
    Ok(result_from_plan(plan, Some(new_tip), Some(backup), true))
}

fn result_from_plan(
    plan: RewritePlan,
    rewritten_tip: Option<String>,
    backup_ref: Option<String>,
    applied: bool,
) -> HistoryResult {
    let original_tip = plan.original_tip;
    HistoryResult {
        branch: plan.branch,
        rewritten_tip: rewritten_tip.unwrap_or_else(|| original_tip.clone()),
        original_tip,
        backup_ref,
        reachable_commits: plan.entries.len(),
        matching_commits: plan.matching_commits,
        already_signed: plan.already_signed,
        commits_to_sign: plan.commits_to_sign,
        descendants_to_rewrite: plan.descendants_to_rewrite,
        applied,
    }
}

fn build_plan(git: &Git, profile: &Profile) -> Result<RewritePlan, String> {
    let (branch, original_tip) = git.prepare_history_rewrite()?;
    let commits = git.rev_list_parent_first(&original_tip)?;
    let mut batch = git.cat_file_batch()?;
    let mut changes = HashMap::with_capacity(commits.len());
    let mut entries = Vec::with_capacity(commits.len());
    let mut matching_commits = 0;
    let mut already_signed = 0;
    let mut commits_to_sign = 0;
    let mut descendants_to_rewrite = 0;

    for oid in commits {
        let raw = batch.read_commit(&oid)?;
        let metadata = parse_metadata(&raw)?;
        let identity_matches = identity_matches(&metadata, profile);
        if identity_matches {
            matching_commits += 1;
        }

        let mut parent_changed = false;
        for parent in &metadata.parents {
            let changed = changes.get(parent).copied().ok_or_else(|| {
                format!("history is incomplete or not parent-first: {oid} references {parent}")
            })?;
            parent_changed |= changed;
        }

        let signed_with_configured_key = if identity_matches && metadata.has_signature {
            git.signature_primary_fingerprint(&oid, profile)?.as_deref()
                == Some(profile.fingerprint.as_str())
        } else {
            false
        };
        if signed_with_configured_key {
            already_signed += 1;
        }

        if parent_changed && metadata.has_mergetag {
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

        let will_change = if identity_matches {
            parent_changed || !signed_with_configured_key
        } else {
            parent_changed
        };
        if will_change {
            if identity_matches {
                commits_to_sign += 1;
            } else {
                descendants_to_rewrite += 1;
            }
        }
        changes.insert(oid.clone(), will_change);
        entries.push(PlanEntry {
            oid,
            parents: metadata.parents,
            identity_matches,
            will_change,
        });
    }
    drop(batch);

    Ok(RewritePlan {
        branch,
        original_tip,
        entries,
        matching_commits,
        already_signed,
        commits_to_sign,
        descendants_to_rewrite,
    })
}

fn identity_matches(metadata: &CommitMetadata, profile: &Profile) -> bool {
    let matches = |identity: &Identity| {
        identity.name == profile.name.as_bytes() && identity.email == profile.email.as_bytes()
    };
    match profile.match_field {
        MatchField::Author => matches(&metadata.author),
        MatchField::Committer => matches(&metadata.committer),
        MatchField::Either => matches(&metadata.author) || matches(&metadata.committer),
    }
}

fn parse_metadata(raw: &[u8]) -> Result<CommitMetadata, String> {
    let (headers, _) = parse_headers(raw)?;
    let mut parents = Vec::new();
    let mut author = None;
    let mut committer = None;
    let mut has_signature = false;
    let mut has_mergetag = false;
    let mut tree_count = 0;

    for header in headers {
        match header.name {
            b"tree" => {
                validate_oid_bytes(header.value, "tree")?;
                tree_count += 1;
            }
            b"parent" => {
                validate_oid_bytes(header.value, "parent")?;
                parents.push(
                    String::from_utf8(header.value.to_vec())
                        .map_err(|_| "commit parent is not valid ASCII".to_owned())?,
                );
            }
            b"author" => set_unique(
                &mut author,
                parse_identity(header.value, "author")?,
                "author",
            )?,
            b"committer" => set_unique(
                &mut committer,
                parse_identity(header.value, "committer")?,
                "committer",
            )?,
            b"gpgsig" | b"gpgsig-sha256" => has_signature = true,
            b"mergetag" => has_mergetag = true,
            _ => {}
        }
    }
    if tree_count != 1 {
        return Err(format!(
            "commit contains {tree_count} tree headers instead of one"
        ));
    }
    Ok(CommitMetadata {
        parents,
        author: author.ok_or_else(|| "commit has no author header".to_owned())?,
        committer: committer.ok_or_else(|| "commit has no committer header".to_owned())?,
        has_signature,
        has_mergetag,
    })
}

fn rewrite_commit(raw: &[u8], new_parents: &[String]) -> Result<Vec<u8>, String> {
    let (headers, message) = parse_headers(raw)?;
    let mut rewritten = Vec::with_capacity(raw.len() + 256);
    let mut parent_index = 0;
    for header in headers {
        match header.name {
            b"gpgsig" | b"gpgsig-sha256" => {}
            b"parent" => {
                let parent = new_parents.get(parent_index).ok_or_else(|| {
                    "rewritten commit has fewer parents than the original".to_owned()
                })?;
                rewritten.extend_from_slice(b"parent ");
                rewritten.extend_from_slice(parent.as_bytes());
                rewritten.push(b'\n');
                parent_index += 1;
            }
            _ => rewritten.extend_from_slice(header.raw),
        }
    }
    if parent_index != new_parents.len() {
        return Err("rewritten commit has more parents than the original".to_owned());
    }
    rewritten.push(b'\n');
    rewritten.extend_from_slice(message);
    Ok(rewritten)
}

fn embed_signature(unsigned: &[u8], signature: &[u8]) -> Result<Vec<u8>, String> {
    let separator = unsigned
        .windows(2)
        .position(|window| window == b"\n\n")
        .ok_or_else(|| "unsigned commit has no header separator".to_owned())?;
    if signature.is_empty() || signature.contains(&0) {
        return Err("GnuPG returned an invalid empty or NUL-containing signature".to_owned());
    }

    let insert_at = separator + 1;
    let mut signed = Vec::with_capacity(unsigned.len() + signature.len() + 16);
    signed.extend_from_slice(&unsigned[..insert_at]);
    signed.extend_from_slice(b"gpgsig ");
    for (index, byte) in signature.iter().copied().enumerate() {
        signed.push(byte);
        if byte == b'\n' && index + 1 < signature.len() {
            signed.push(b' ');
        }
    }
    if !signature.ends_with(b"\n") {
        signed.push(b'\n');
    }
    signed.extend_from_slice(&unsigned[insert_at..]);
    Ok(signed)
}

fn parse_headers(raw: &[u8]) -> Result<(Vec<HeaderBlock<'_>>, &[u8]), String> {
    let separator = raw
        .windows(2)
        .position(|window| window == b"\n\n")
        .ok_or_else(|| "commit object has no header separator".to_owned())?;
    let header_bytes = &raw[..=separator];
    let message = &raw[separator + 2..];

    let mut starts = vec![0];
    for (index, byte) in header_bytes.iter().copied().enumerate() {
        if byte == b'\n' && index + 1 < header_bytes.len() && header_bytes[index + 1] != b' ' {
            starts.push(index + 1);
        }
    }

    let mut headers = Vec::with_capacity(starts.len());
    for (position, start) in starts.iter().copied().enumerate() {
        let end = starts
            .get(position + 1)
            .copied()
            .unwrap_or(header_bytes.len());
        let raw_header = &header_bytes[start..end];
        let first_line_end = raw_header
            .iter()
            .position(|byte| *byte == b'\n')
            .ok_or_else(|| "commit header is not newline terminated".to_owned())?;
        let first_line = &raw_header[..first_line_end];
        let space = first_line
            .iter()
            .position(|byte| *byte == b' ')
            .ok_or_else(|| "commit header has no name/value separator".to_owned())?;
        if space == 0 {
            return Err("commit starts with a continuation header".to_owned());
        }
        headers.push(HeaderBlock {
            name: &first_line[..space],
            value: &first_line[space + 1..],
            raw: raw_header,
        });
    }
    Ok((headers, message))
}

fn parse_identity(value: &[u8], label: &str) -> Result<Identity, String> {
    let close = value
        .iter()
        .rposition(|byte| *byte == b'>')
        .ok_or_else(|| format!("commit {label} has no closing email delimiter"))?;
    let open = value[..close]
        .iter()
        .rposition(|byte| *byte == b'<')
        .ok_or_else(|| format!("commit {label} has no opening email delimiter"))?;
    if close + 1 >= value.len() || value[close + 1] != b' ' {
        return Err(format!("commit {label} has malformed timestamp metadata"));
    }
    let name_end = if open > 0 && value[open - 1] == b' ' {
        open - 1
    } else {
        open
    };
    if name_end == 0 || open + 1 == close {
        return Err(format!("commit {label} has an empty name or email"));
    }
    Ok(Identity {
        name: value[..name_end].to_vec(),
        email: value[open + 1..close].to_vec(),
    })
}

fn validate_oid_bytes(value: &[u8], label: &str) -> Result<(), String> {
    if !matches!(value.len(), 40 | 64) || !value.iter().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(format!("commit contains an invalid {label} object ID"));
    }
    Ok(())
}

fn set_unique<T>(slot: &mut Option<T>, value: T, label: &str) -> Result<(), String> {
    if slot.is_some() {
        return Err(format!("commit contains multiple {label} headers"));
    }
    *slot = Some(value);
    Ok(())
}

fn abbreviate(oid: &str) -> &str {
    &oid[..oid.len().min(12)]
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    const TREE: &str = "1111111111111111111111111111111111111111";
    const PARENT: &str = "2222222222222222222222222222222222222222";
    const NEW_PARENT: &str = "3333333333333333333333333333333333333333";

    fn commit(extra: &[u8]) -> Vec<u8> {
        let mut raw = format!(
            "tree {TREE}\nparent {PARENT}\nauthor Match User <match@example.test> 1 +0000\n\
             committer Other User <other@example.test> 2 +0000\n"
        )
        .into_bytes();
        raw.extend_from_slice(extra);
        raw.extend_from_slice(b"\nsubject\n\nbody\xff\n");
        raw
    }

    fn profile(match_field: MatchField) -> Profile {
        Profile {
            name: "Match User".to_owned(),
            email: "match@example.test".to_owned(),
            fingerprint: "A".repeat(40),
            match_field,
            gpg_program: PathBuf::from("gpg"),
        }
    }

    #[test]
    fn parses_exact_author_and_committer_identities() {
        let metadata = parse_metadata(&commit(&[])).unwrap();
        assert!(identity_matches(&metadata, &profile(MatchField::Author)));
        assert!(!identity_matches(
            &metadata,
            &profile(MatchField::Committer)
        ));
        assert!(identity_matches(&metadata, &profile(MatchField::Either)));
    }

    #[test]
    fn rewrite_preserves_unknown_headers_and_non_utf8_messages() {
        let raw = commit(b"encoding ISO-8859-1\nx-custom exact bytes\n");
        let rewritten = rewrite_commit(&raw, &[NEW_PARENT.to_owned()]).unwrap();
        assert!(rewritten.starts_with(format!("tree {TREE}\nparent {NEW_PARENT}\n").as_bytes()));
        assert!(
            rewritten
                .windows(b"x-custom exact bytes\n".len())
                .any(|window| window == b"x-custom exact bytes\n")
        );
        assert!(rewritten.ends_with(b"subject\n\nbody\xff\n"));
    }

    #[test]
    fn rewrite_removes_old_signature_headers() {
        let raw = commit(
            b"gpgsig -----BEGIN PGP SIGNATURE-----\n folded\n\
              gpgsig-sha256 -----BEGIN PGP SIGNATURE-----\n folded-again\n",
        );
        let rewritten = rewrite_commit(&raw, &[NEW_PARENT.to_owned()]).unwrap();
        assert!(
            !rewritten
                .windows(b"gpgsig".len())
                .any(|window| window == b"gpgsig")
        );
    }

    #[test]
    fn embeds_ascii_armor_as_a_git_multiline_header() {
        let unsigned = commit(&[]);
        let signature = b"-----BEGIN PGP SIGNATURE-----\n\nabc\n-----END PGP SIGNATURE-----\n";
        let signed = embed_signature(&unsigned, signature).unwrap();
        assert!(
            signed
                .windows(
                    b"gpgsig -----BEGIN PGP SIGNATURE-----\n \n abc\n \
-----END PGP SIGNATURE-----\n\nsubject"
                        .len()
                )
                .any(|window| {
                    window
                        == b"gpgsig -----BEGIN PGP SIGNATURE-----\n \n abc\n \
-----END PGP SIGNATURE-----\n\nsubject"
                })
        );
    }

    #[test]
    fn malformed_commits_fail_closed() {
        assert!(parse_metadata(b"tree bad\n\nmessage").is_err());
        let duplicate = format!(
            "tree {TREE}\nauthor A <a@example.test> 1 +0000\n\
             author B <b@example.test> 1 +0000\n\
             committer C <c@example.test> 1 +0000\n\nmessage"
        );
        assert!(parse_metadata(duplicate.as_bytes()).is_err());
    }
}
