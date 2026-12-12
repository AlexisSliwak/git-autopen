//! Private desktop transport. Each response field is UTF-8 followed by NUL.
//! Native executable paths are selected or reused within the engine.
use std::env;
use std::ffi::{OsStr, OsString};
use std::io::{self, Write};
use std::path::Path;
use std::process::ExitCode;

use autopen_core::{configure, git::Git, gpg, history, process::check_status, profile::MatchField};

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
                Ok(Some(profile)) => fields.extend([
                    String::new(),
                    profile.name,
                    profile.email,
                    profile.fingerprint,
                    profile.match_field.as_str().into(),
                    profile.gpg_program.display().to_string(),
                ]),
                Ok(None) => fields.push(String::new()),
                Err(message) => fields.push(message),
            }
            fields
        }
        ("configure", [name, email, fingerprint, field, mode, path]) => {
            let previous = if mode == "keep" {
                Some(git.load_profile()?.gpg_program)
            } else {
                None
            };
            let program = match text(mode)? {
                "keep" => previous.as_deref(),
                "pick" if Path::new(path).is_absolute() => Some(Path::new(path)),
                "auto" if path.is_empty() => None,
                _ => return Err("Choose a GnuPG executable or use automatic discovery.".into()),
            };
            configure(
                &git,
                text(name)?.into(),
                text(email)?.into(),
                text(fingerprint)?,
                MatchField::parse(text(field)?)?,
                program,
            )?;
            return emit(output, &["saved".into()]).map_err(|error| {
                format!("The configuration was saved, but could not write a response: {error}")
            });
        }
        ("keys", [mode, path]) => {
            let previous = if mode == "keep" {
                Some(git.load_profile()?.gpg_program)
            } else {
                None
            };
            let program = match text(mode)? {
                "keep" => previous.as_deref(),
                "auto" => None,
                "pick" if Path::new(path).is_absolute() => Some(Path::new(path)),
                _ => return Err("Choose a GnuPG executable first.".into()),
            };
            gpg::signing_fingerprints(&git, program)?
        }
        ("preview", []) | ("apply", [_, _]) => {
            let mut profile = git.load_profile()?;
            profile.gpg_program = gpg::compatible_program_path(profile.gpg_program)?;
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
