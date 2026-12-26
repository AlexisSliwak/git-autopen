//! Private desktop transport. Each response field is UTF-8 followed by NUL.
//! Native executable paths are selected or reused within the engine.
use std::env;
use std::ffi::{OsStr, OsString};
use std::io::{self, Read, Write};
use std::path::Path;
use std::process::ExitCode;

use autopen_core::{git::Git, gpg, history, process::check_status, profile::MatchField, signing};

fn main() -> ExitCode {
    match run(&mut io::stdout().lock()) {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            let _ = writeln!(io::stderr().lock(), "{message}");
            ExitCode::from(2)
        }
    }
}

fn emit(output: &mut impl Write, fields: &[String]) -> io::Result<()> {
    for field in fields {
        output.write_all(field.as_bytes())?;
        output.write_all(&[0])?;
    }
    output.flush()
}

fn text(value: &OsStr) -> Result<&str, String> {
    value
        .to_str()
        .ok_or_else(|| "This field must contain valid Unicode.".into())
}

fn run(output: &mut impl Write) -> Result<(), String> {
    let args: Vec<OsString> = env::args_os().skip(1).collect();
    let (action, args) = args
        .split_first()
        .ok_or("Open Git Autopen to select a repository.")?;
    let mut git = Git::discover()?;
    git.require_repository()?;
    let (expected, args) = if action == "inspect" && args.is_empty() {
        (None, args)
    } else {
        let (id, args) = args.split_first().ok_or("Open a repository first.")?;
        (Some(text(id)?), args)
    };
    let (root, identity) = git.bind_repository(expected)?;
    let fields = match (text(action)?, args) {
        ("inspect", []) => {
            let branch = git.capture(&["symbolic-ref", "--quiet", "HEAD"])?;
            let branch = if branch.status.code() == Some(1) {
                String::new()
            } else {
                check_status(&branch, "Could not read the current branch")?;
                String::from_utf8(branch.stdout)
                    .map_err(|_| "Branch name is not valid UTF-8")?
                    .trim_end_matches(['\r', '\n'])
                    .strip_prefix("refs/heads/")
                    .ok_or("HEAD points outside the local branches")?
                    .to_owned()
            };
            let root = root.into_os_string().into_string().map_err(
                |_| "The repository path cannot be displayed reliably. Choose a Unicode path.",
            )?;
            let mut fields = vec![identity, root, branch];
            match git.optional_profile() {
                Ok(Some(profile)) => {
                    let program = profile.encoded_program()?;
                    let display = profile.display_program();
                    fields.extend([
                        String::new(),
                        profile.name,
                        profile.email,
                        profile.fingerprint,
                        profile.match_field.as_str().into(),
                        display,
                        program,
                    ]);
                }
                Ok(None) => fields.push(String::new()),
                Err(message) => fields.push(message),
            }
            fields
        }
        (
            "configure" | "test-sign" | "public-key",
            [name, email, fingerprint, field, mode, path],
        ) => {
            let selection = signing::Selection {
                name: text(name)?,
                email: text(email)?,
                fingerprint: text(fingerprint)?,
                field: MatchField::parse(text(field)?)?,
                mode: text(mode)?,
                path: Path::new(path),
            };
            if action == "public-key" {
                vec![selection.public_key(&git)?]
            } else if action == "test-sign" {
                selection.test(&git)?;
                vec!["verified".into()]
            } else {
                selection.save(&git)?;
                return emit(output, &["saved".into()]).map_err(|error| {
                    format!("The configuration was saved, but could not write a response: {error}")
                });
            }
        }
        ("keys", [mode, path]) => {
            let program = signing::program(&git, text(mode)?, Path::new(path))?;
            gpg::signing_fingerprints(&git, program.as_deref())?
        }
        ("discover-keys", [mode, path]) => signing::discover(&git, text(mode)?, Path::new(path))?,
        ("preview", []) | ("apply", [_, _]) => {
            let profile = git.load_profile()?.ready()?;
            let reviewed = match args {
                [token, receipt] if Path::new(receipt).is_absolute() => Some(history::Review {
                    token: text(token)?,
                    receipt: Path::new(receipt),
                }),
                [] => None,
                _ => return Err("A local recovery path is required before signing.".into()),
            };
            let result = history::run_checked(&git, &profile, reviewed.is_some(), reviewed)?;
            let mut fields = result.review_fields(&profile)?;
            if let Some((new_tip, backup)) = result.publication() {
                fields.extend([new_tip.to_owned(), backup.to_owned()]);
            }
            return emit(output, &fields).map_err(|error| result.output_error(error));
        }
        ("graph", [scope, order, filter, query, offset, snapshot]) => {
            git.graph(autopen_core::git::GraphQuery {
                scope: text(scope)?,
                order: text(order)?,
                filter: text(filter)?,
                query: text(query)?,
                offset: text(offset)?.parse().map_err(|_| "Invalid graph offset")?,
                snapshot: text(snapshot)?,
            })?
        }
        ("detail", [oid]) => git.detail(text(oid)?)?,
        ("resolve", [prefix]) => vec![git.resolve_commit(text(prefix)?)?],
        ("reflog", []) => git.reflog("HEAD")?,
        ("stashes", []) => git.reflog("refs/stash")?,
        ("relation", [left, right]) => git.relation(text(left)?, text(right)?)?,
        ("tree", [oid]) => git.list_tree(text(oid)?)?,
        ("blob", [oid]) => git.view_blob(text(oid)?)?,
        ("blame", [oid, blob, path, start]) => git.blame(
            text(oid)?,
            text(blob)?,
            text(path)?,
            text(start)?.parse().map_err(|_| "Invalid starting line.")?,
        )?,
        ("diff", [base, oid, whitespace, context]) => {
            git.diff(text(base)?, text(oid)?, text(whitespace)?, text(context)?)?
        }
        ("verify", ids) if (1..=128).contains(&ids.len()) => {
            let profile = git.load_profile()?.ready()?;
            let ids = ids
                .iter()
                .map(|id| text(id))
                .collect::<Result<Vec<_>, _>>()?;
            let results = git.signatures_match_profile(&ids, &profile, &mut None)?;
            results
                .into_iter()
                .flat_map(|valid| {
                    [
                        if valid { "verified" } else { "unverified" }.into(),
                        profile.fingerprint.clone(),
                    ]
                })
                .collect()
        }
        ("branch", [oid, name]) => {
            git.branch_from(text(oid)?, text(name)?)?;
            vec![text(name)?.into()]
        }
        ("branch-tip", [name]) => vec![git.branch_tip(text(name)?)?],
        ("edit-preview", []) | ("edit-apply", [_, _]) => {
            let review = match args {
                [token, path] if Path::new(path).is_absolute() => Some(history::Review {
                    token: text(token)?,
                    receipt: Path::new(path),
                }),
                [] => None,
                _ => return Err("Choose a local recovery path before editing.".into()),
            };
            let mut request = String::new();
            io::stdin()
                .lock()
                .take(history::edit::MAX_REQUEST as u64 + 1)
                .read_to_string(&mut request)
                .map_err(|error| format!("Could not read the selected edits: {error}"))?;
            let fields = history::edit::run(&git, &request, review)?;
            return emit(output, &fields).map_err(|error| {
                if action == "edit-apply" {
                    format!("History was rewritten. Inspect {} at {} and the backup {} at {}. Could not send confirmation: {error}", fields[1], fields[14], fields[15], fields[2])
                } else { format!("Could not send the edit preview: {error}") }
            });
        }
        ("reverse-preview", [branch, current, backup, target])
        | ("reverse-apply", [branch, current, backup, target, _]) => {
            let receipt = args.get(4).map(Path::new);
            if receipt.is_some_and(|path| !path.is_absolute()) {
                return Err("A local recovery path is required before restoring history.".into());
            }
            let fields = history::reverse(
                &git,
                text(branch)?,
                text(current)?,
                text(backup)?,
                text(target)?,
                receipt,
            )?;
            return emit(output, &fields).map_err(|error| {
                if let Some(saved) = fields.get(4) {
                    format!("History was restored. Inspect {} at {} and backup {saved} at {}. Could not send confirmation: {error}", fields[0], fields[3], fields[1])
                } else { format!("Could not send the restoration preview: {error}") }
            });
        }
        ("backups", []) => {
            let refs = git.capture(&[
                "for-each-ref",
                "--sort=-refname",
                "--format=%(refname) %(objectname)",
                "refs/git-autopen/backups/",
            ])?;
            check_status(&refs, "Could not read backup references")?;
            let refs = String::from_utf8(refs.stdout)
                .map_err(|_| "A backup reference has an unsupported name")?;
            let mut fields = Vec::new();
            for line in refs.lines() {
                let (reference, oid) = line.split_once(' ').ok_or("Invalid backup record")?;
                fields.extend([reference.into(), oid.into()]);
            }
            fields
        }
        ("outcome", [branch, backup]) => {
            let (branch, backup) = (text(branch)?, text(backup)?);
            if !branch.starts_with("refs/heads/")
                || !backup.starts_with("refs/git-autopen/backups/")
            {
                return Err("Invalid recovery references.".into());
            }
            let refs = git.capture(&[
                "for-each-ref",
                "--format=%(refname) %(objectname)",
                branch,
                backup,
            ])?;
            check_status(&refs, "Could not check the branch and backup")?;
            let mut tips = vec![String::new(), String::new()];
            for line in refs.stdout.split(|byte| *byte == b'\n') {
                let Some((name, tip)) = std::str::from_utf8(line)
                    .ok()
                    .and_then(|line| line.split_once(' '))
                else {
                    continue;
                };
                if name == branch {
                    tips[0] = tip.trim_end().into();
                } else if name == backup {
                    tips[1] = tip.trim_end().into();
                }
            }
            tips
        }
        ("recover", [reference, expected, name]) => {
            let (reference, expected, name) = (text(reference)?, text(expected)?, text(name)?);
            if !reference.starts_with("refs/git-autopen/backups/")
                || name.starts_with('-')
                || name.is_empty()
            {
                return Err("Choose a backup and enter a valid new branch name.".into());
            }
            let valid = git.capture(&["check-ref-format", &format!("refs/heads/{name}")])?;
            check_status(&valid, "Invalid recovery branch name")?;
            let found = git.capture(&["show-ref", "--verify", "--hash", reference])?;
            check_status(&found, "The selected backup is no longer available")?;
            if found.stdout.trim_ascii_end() != expected.as_bytes() {
                return Err("The backup changed. Refresh the backup list.".into());
            }
            git.check_repository()?;
            let created = git.capture(&["branch", "--no-track", "--", name, expected])?;
            check_status(&created, "Could not create the recovery branch")?;
            return emit(output, &[name.into()]).map_err(|error| {
                format!("Created branch {name}, but could not write a response: {error}")
            });
        }
        _ => return Err("Unsupported desktop request. Open Git Autopen to continue.".into()),
    };
    emit(output, &fields).map_err(|error| format!("Could not send the desktop response: {error}"))
}
