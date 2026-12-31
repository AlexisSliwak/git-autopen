//! Private desktop transport. Each response field is UTF-8 followed by NUL.
//! In serve mode each request contains a counted list of length-prefixed
//! arguments (cwd first) and a length-prefixed stdin block. Responses start
//! with a status byte. Frame and field lengths are big-endian u32 values.
//! Native executable paths are selected or reused within the engine.
use std::env;
use std::ffi::{OsStr, OsString};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use autopen_core::{
    git::{BatchCatFile, Git},
    gpg, history,
    process::{both, check_status},
    profile::MatchField,
    signing,
};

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
    let git = Git::discover()?;
    if action == "serve" && args.is_empty() {
        return serve(git, io::stdin().lock(), output);
    }
    let (expected, args) = binding(action, args)?;
    let cwd = env::current_dir().map_err(|error| error.to_string())?;
    let mut session = Session::open(git, &cwd, expected)?;
    dispatch(&mut session, action, args, io::stdin().lock(), output)
}

fn binding<'a>(
    action: &OsStr,
    args: &'a [OsString],
) -> Result<(Option<&'a str>, &'a [OsString]), String> {
    let (expected, args) = if action == "inspect" && args.is_empty() {
        (None, args)
    } else {
        let (id, args) = args.split_first().ok_or("Open a repository first.")?;
        (Some(text(id)?), args)
    };
    Ok((expected, args))
}

struct Session {
    git: Git,
    root: PathBuf,
    identity: String,
    batch: Option<BatchCatFile>,
}

impl Session {
    fn open(mut git: Git, cwd: &Path, expected: Option<&str>) -> Result<Self, String> {
        let (root, identity) = git.bind_at(cwd, expected)?;
        Ok(Self {
            git,
            root,
            identity,
            batch: None,
        })
    }
}

fn dispatch(
    session: &mut Session,
    action: &OsStr,
    args: &[OsString],
    input: impl Read,
    output: &mut impl Write,
) -> Result<(), String> {
    let git = &session.git;
    let batch = &mut session.batch;
    let fields = match (text(action)?, args) {
        ("check-repository", []) => {
            let (branch, tip) = git.prepare_history_rewrite()?;
            vec![branch, tip]
        }
        ("tracked-files", []) => git.tracked_files()?,
        ("inspect", []) => {
            let (branch, profile) = both(
                || git.capture(&["symbolic-ref", "--quiet", "HEAD"]),
                || git.optional_profile(),
            )?;
            let branch = branch?;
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
            let root = session
                .root
                .clone()
                .into_os_string()
                .into_string()
                .map_err(
                    |_| "The repository path cannot be displayed reliably. Choose a Unicode path.",
                )?;
            let mut fields = vec![session.identity.clone(), root, branch];
            match profile {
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
                vec![selection.public_key(git)?]
            } else if action == "test-sign" {
                selection.test(git)?;
                vec!["verified".into()]
            } else {
                selection.save(git)?;
                return emit(output, &["saved".into()]).map_err(|error| {
                    format!("The configuration was saved, but could not write a response: {error}")
                });
            }
        }
        ("keys", [mode, path]) => {
            let program = signing::program(git, text(mode)?, Path::new(path))?;
            gpg::signing_fingerprints(git, program.as_deref())?
        }
        ("discover-keys", [mode, path]) => signing::discover(git, text(mode)?, Path::new(path))?,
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
            let mut result =
                history::run_checked(git, &profile, reviewed.is_some(), reviewed, batch)?;
            let fields = result.desktop_fields(&profile)?;
            return emit(output, &fields).map_err(|error| result.output_error(error));
        }
        ("graph-snapshot", [scope, order, filter, query, extra @ ..]) if extra.len() <= 1 => git
            .graph_snapshot(
                autopen_core::git::GraphQuery {
                    scope: text(scope)?,
                    order: text(order)?,
                    filter: text(filter)?,
                    query: text(query)?,
                    offset: 0,
                    snapshot: "",
                },
                extra
                    .first()
                    .map(|value| text(value))
                    .transpose()?
                    .unwrap_or(""),
            )?,
        ("graph", [scope, order, filter, query, offset, snapshot]) => git.graph(
            autopen_core::git::GraphQuery {
                scope: text(scope)?,
                order: text(order)?,
                filter: text(filter)?,
                query: text(query)?,
                offset: text(offset)?.parse().map_err(|_| "Invalid graph offset")?,
                snapshot: text(snapshot)?,
            },
            batch,
        )?,
        ("detail", [oid]) => git.detail(text(oid)?, batch)?,
        ("compare-details", [left, right]) => {
            let mut pair = git.detail(text(left)?, batch)?;
            pair.extend(git.detail(text(right)?, batch)?);
            pair
        }
        ("resolve", [prefix]) => vec![git.resolve_commit(text(prefix)?, git.reader(batch)?)?],
        ("reflog", []) => git.reflog("HEAD")?,
        ("stashes", []) => git.reflog("refs/stash")?,
        ("relation", [left, right]) => {
            git.relation(text(left)?, text(right)?, git.reader(batch)?)?
        }
        ("tree", [oid]) => git.list_tree(text(oid)?, batch)?,
        ("blob", [oid]) => git.view_blob(text(oid)?, batch)?,
        ("blame", [oid, blob, path, start]) => git.blame(
            text(oid)?,
            text(blob)?,
            text(path)?,
            text(start)?.parse().map_err(|_| "Invalid starting line.")?,
            git.reader(batch)?,
        )?,
        ("diff", [base, oid, whitespace, context]) => git.diff(
            text(base)?,
            text(oid)?,
            text(whitespace)?,
            text(context)?,
            batch,
        )?,
        ("verify", ids) if (1..=128).contains(&ids.len()) => {
            let profile = git.load_profile()?.ready()?;
            let ids = ids
                .iter()
                .map(|id| text(id))
                .collect::<Result<Vec<_>, _>>()?;
            let results = git.signatures_match_profile(&ids, &profile, batch)?;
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
            input
                .take(history::edit::MAX_REQUEST as u64 + 1)
                .read_to_string(&mut request)
                .map_err(|error| format!("Could not read the selected edits: {error}"))?;
            let fields = history::edit::run(git, &request, review, batch)?;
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
                git,
                text(branch)?,
                text(current)?,
                text(backup)?,
                text(target)?,
                receipt,
                batch,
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

const MAX_FRAME: usize = 16 * 1024 * 1024;
const INVALID: &str = "Invalid desktop request frame.";

fn number(bytes: &mut &[u8]) -> Result<usize, String> {
    let (value, tail) = bytes.split_first_chunk::<4>().ok_or(INVALID)?;
    *bytes = tail;
    Ok(u32::from_be_bytes(*value) as usize)
}

fn framed_request(
    git: &Git,
    cache: &mut Option<Session>,
    mut body: &[u8],
) -> Result<Vec<u8>, String> {
    let count = number(&mut body)?;
    // The largest request verifies 128 IDs plus cwd, action and binding.
    if !(2..=131).contains(&count) {
        return Err(INVALID.into());
    }
    let mut fields = Vec::with_capacity(count);
    for _ in 0..count {
        let len = number(&mut body)?;
        let (field, rest) = body.split_at_checked(len).ok_or(INVALID)?;
        let field = std::str::from_utf8(field).map_err(|_| INVALID)?;
        if field.contains('\0') {
            return Err(INVALID.into());
        }
        fields.push(OsString::from(field));
        body = rest;
    }
    let [cwd, action, args @ ..] = fields.as_slice() else {
        return Err(INVALID.into());
    };
    let action_name = text(action)?;
    if number(&mut body)? != body.len() || (!body.is_empty() && action_name != "edit-preview") {
        return Err(INVALID.into());
    }
    if action_name == "close" && args.is_empty() {
        *cache = None;
        return Ok(Vec::new());
    }
    let cwd = Path::new(cwd);
    if !cwd.is_absolute() {
        return Err(INVALID.into());
    }
    // The main process may cancel this entire process group at any time.
    // New actions stay one-shot until they are explicitly safe to interrupt.
    if !matches!(
        action_name,
        "inspect"
            | "check-repository"
            | "tracked-files"
            | "detail"
            | "compare-details"
            | "graph"
            | "graph-snapshot"
            | "diff"
            | "tree"
            | "blob"
            | "blame"
            | "resolve"
            | "reflog"
            | "stashes"
            | "relation"
            | "backups"
            | "verify"
            | "preview"
            | "edit-preview"
            | "reverse-preview"
            | "keys"
            | "discover-keys"
            | "outcome"
            | "branch-tip"
    ) {
        return Err("The persistent desktop worker is read-only.".into());
    }
    let (expected, args) = binding(action, args)?;
    // Git can expand a Windows short path. verify_unchanged compares the
    // canonical roots as well as the directory identities and worktree links.
    let matches = cache.as_ref().is_some_and(|session| {
        expected == Some(session.identity.as_str()) && session.git.verify_unchanged(cwd).is_ok()
    });
    if !matches {
        *cache = None;
        *cache = Some(Session::open(git.clone(), cwd, expected)?);
    }
    let session = cache.as_mut().ok_or(INVALID)?;
    let mut output = Vec::new();
    let result = dispatch(session, action, args, body, &mut output);
    if result.is_err() {
        // A failed read can leave a partial body or queued responses.
        session.batch = None;
    }
    result.map(|()| output)
}

fn serve(git: Git, mut input: impl Read, output: &mut impl Write) -> Result<(), String> {
    let mut cache = None;
    let mut length = [0u8; 4];
    loop {
        if input
            .read(&mut length[..1])
            .map_err(|error| error.to_string())?
            == 0
        {
            return Ok(());
        }
        input.read_exact(&mut length[1..]).map_err(|_| INVALID)?;
        let len = u32::from_be_bytes(length) as usize;
        let response = if len > MAX_FRAME {
            Err("Desktop request exceeds 16 MiB.".to_owned())
        } else {
            let mut body = vec![0; len];
            input.read_exact(&mut body).map_err(|_| INVALID)?;
            framed_request(&git, &mut cache, &body)
        };
        let (status, payload) = match response {
            Ok(bytes) => (0, bytes),
            Err(message) => (2, message.into_bytes()),
        };
        let size = u32::try_from(payload.len()).map_err(|_| "Desktop response too large.")?;
        output
            .write_all(&[status])
            .and_then(|()| output.write_all(&size.to_be_bytes()))
            .and_then(|()| output.write_all(&payload))
            .and_then(|()| output.flush())
            .map_err(|error| format!("Could not send the desktop response: {error}"))?;
        if len > MAX_FRAME {
            return Ok(());
        }
    }
}
