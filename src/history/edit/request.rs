//! One bounded, versioned, UTF-8 request on stdin. User prose is hex encoded
//! by the main process, never used as options or command-line arguments.
use super::super::commit::{Changes, DateChange, MessageChange, PersonChange};
use super::super::structure::Operation;
use crate::git::validate_oid;
use crate::profile::{decode_utf8, validate_identity};
use std::collections::{BTreeSet, HashMap};

#[derive(Clone, Copy, Default, PartialEq, Eq)]
pub(super) enum Signing {
    #[default]
    Keep,
    Sign,
    Renew,
    Remove,
}

#[derive(Default)]
pub(super) struct Selection {
    pub signing: Signing,
    pub changes: Changes,
}

pub(super) struct Request {
    pub branch: String,
    pub tip: String,
    pub operation: Operation,
    pub ids: Vec<String>,
    pub selected: HashMap<String, Selection>,
}

const INVALID: &str = "Invalid edit request. Reopen the editor and review the selection.";

fn decode(hex: &str) -> Result<String, String> {
    if hex.len() > 2 * 1024 * 1024 {
        return Err("Keep each text field under 1 MiB.".into());
    }
    let value = decode_utf8(hex, "edit text")?;
    if value.contains('\0') {
        return Err("Commit text cannot include NUL bytes.".into());
    }
    Ok(value)
}

fn person(name: &str, email: &str, stamp: &str) -> Result<PersonChange, String> {
    let identity = if name.is_empty() && email.is_empty() {
        None
    } else {
        let name = decode(name)?;
        let email = decode(email)?;
        validate_identity(&name, &email)?;
        Some((name, email))
    };
    Ok(PersonChange {
        identity,
        timestamp: DateChange::parse(stamp)?,
    })
}

impl Request {
    pub fn parse(input: &str) -> Result<Self, String> {
        if input.len() > super::MAX_REQUEST
            || input.contains(['\0', '\r'])
            || !input.ends_with('\n')
        {
            return Err(INVALID.into());
        }
        let mut lines = input.lines();
        let fields: Vec<_> = lines.next().ok_or(INVALID)?.split('\t').collect();
        let ["v1", branch, tip, op, message, paths] = fields.as_slice() else {
            return Err(INVALID.into());
        };
        let branch = decode(branch)?;
        if !branch.starts_with("refs/heads/") || branch.chars().any(char::is_control) {
            return Err("Check out a local branch before editing history.".into());
        }
        validate_oid(tip)?;
        let operation = match *op {
            "split" => {
                let mut selected = BTreeSet::new();
                for hex in paths.split(',') {
                    let path = decode(hex)?;
                    if path.is_empty()
                        || path.contains('�')
                        || path.starts_with('/')
                        || path.split('/').any(|part| matches!(part, "" | "." | ".."))
                        || !selected.insert(path.into_bytes())
                    {
                        return Err("Choose each valid changed path only once.".into());
                    }
                    if selected.len() > 4096 {
                        return Err("Select at most 4,096 files.".into());
                    }
                }
                Operation::Split {
                    message: decode(message)?,
                    paths: selected,
                }
            }
            "squash" if paths.is_empty() => Operation::Squash(decode(message)?),
            _ if !message.is_empty() || !paths.is_empty() => return Err(INVALID.into()),
            "edit" => Operation::Edit,
            "fixup" => Operation::Fixup,
            "drop" => Operation::DropEmpty,
            "reorder" => Operation::Reorder,
            _ => return Err(INVALID.into()),
        };
        let mut ids = Vec::new();
        let mut selected = HashMap::new();
        for line in lines {
            let columns: Vec<_> = line.split('\t').collect();
            let [
                id,
                signing,
                mode,
                value,
                needle,
                author,
                author_email,
                author_date,
                committer,
                committer_email,
                committer_date,
                trailer,
            ] = columns.as_slice()
            else {
                return Err(INVALID.into());
            };
            validate_oid(id)?;
            if id.len() != tip.len() || id.bytes().any(|byte| byte.is_ascii_uppercase()) {
                return Err(INVALID.into());
            }
            let signing = match *signing {
                "keep" => Signing::Keep,
                "sign" => Signing::Sign,
                "renew" => Signing::Renew,
                "remove" => Signing::Remove,
                _ => return Err(INVALID.into()),
            };
            let value = decode(value)?;
            let message = match *mode {
                "replace" if !needle.is_empty() => MessageChange::Replace {
                    needle: decode(needle)?,
                    replacement: value,
                },
                _ if !needle.is_empty() => return Err(INVALID.into()),
                "keep" if value.is_empty() => MessageChange::Keep,
                "reword" if !value.trim().is_empty() => MessageChange::Reword(value),
                "prefix" if !value.is_empty() && !value.contains(['\r', '\n']) => {
                    MessageChange::Prefix(value)
                }
                "append" if !value.trim().is_empty() => MessageChange::Append(value),
                _ => return Err("Enter the message or text to change.".into()),
            };
            let trailer = if trailer.is_empty() {
                None
            } else {
                let trailer = decode(trailer)?;
                if trailer.chars().any(char::is_control)
                    || !trailer.split_once(": ").is_some_and(|(name, value)| {
                        !name.is_empty()
                            && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
                            && !value.trim().is_empty()
                    })
                {
                    return Err("Enter one trailer such as Co-authored-by followed by a colon, a space and a value.".into());
                }
                Some(trailer)
            };
            let changes = Changes {
                message,
                trailer,
                author: person(author, author_email, author_date)?,
                committer: person(committer, committer_email, committer_date)?,
                tree: None,
            };
            let empty = changes.is_empty() && signing == Signing::Keep;
            if empty == matches!(operation, Operation::Edit) {
                return Err(
                    "Choose at least one edit per commit. Review structural changes separately."
                        .into(),
                );
            }
            if selected
                .insert(id.to_string(), Selection { signing, changes })
                .is_some()
            {
                return Err("One commit was selected more than once.".into());
            }
            ids.push(id.to_string());
            if ids.len() > 10_000 {
                return Err("Review at most 10,000 commits at once.".into());
            }
        }
        if selected.is_empty() {
            return Err("Choose at least one commit.".into());
        }
        Ok(Self {
            branch,
            tip: tip.to_string(),
            operation,
            ids,
            selected,
        })
    }
}
