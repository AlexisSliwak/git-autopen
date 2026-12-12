//! Local object navigation. Keep ref names, reflog messages and file names
//! out of revision arguments. Only exact object IDs reach the object readers.
use super::{Git, parse_oid_output, validate_oid};
use crate::process::{bounded_output, check_status};

const MAX_LIST: usize = 2 * 1024 * 1024;
const MAX_TEXT: usize = 256 * 1024;

impl Git {
    pub fn resolve_commit(&self, prefix: &str) -> Result<String, String> {
        if !(7..=64).contains(&prefix.len()) || !prefix.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err("Enter at least seven hexadecimal characters from a commit ID.".into());
        }
        let prefix = prefix.to_ascii_lowercase();
        let (bytes, clipped) = bounded_output(
            self.command()
                .args(["rev-parse", &format!("--disambiguate={prefix}")]),
            512,
            "Could not resolve a commit ID",
        )?;
        if bytes.is_empty() {
            return Err("No local object matches that ID.".into());
        }
        if clipped || bytes.iter().filter(|&&b| b == b'\n').count() != 1 {
            return Err("More than one object matches. Enter a longer commit ID.".into());
        }
        let id = parse_oid_output(bytes)?;
        if !id.starts_with(&prefix) {
            return Err("Git returned an unexpected commit ID.".into());
        }
        self.cat_file_batch()?.read_prefix(&id, 0)?;
        Ok(id)
    }

    pub fn reflog(&self, reference: &str) -> Result<Vec<String>, String> {
        if !matches!(reference, "HEAD" | "refs/stash") {
            return Err("Choose HEAD or the stash list.".into());
        }
        let head = self.capture(&[
            "rev-parse",
            "--verify",
            "--quiet",
            &format!("{reference}^{{commit}}"),
        ])?;
        if head.status.code() == Some(1) {
            return Ok(Vec::new());
        }
        check_status(&head, "Could not read the selected reference")?;
        let (bytes, clipped) = bounded_output(
            self.command().args([
                "log",
                "-g",
                "-z",
                "--no-show-signature",
                "--no-color",
                "--no-decorate",
                "--no-notes",
                "--no-patch",
                "--date=raw",
                "--max-count=300",
                "--format=%H%x00%gD%x00%gs",
                reference,
                "--",
            ]),
            MAX_LIST,
            "Could not read the local reflog",
        )?;
        if clipped {
            return Err("The local reflog exceeds the display limit.".into());
        }
        let mut fields = Vec::new();
        let mut parts = bytes.split_inclusive(|b| *b == 0);
        let invalid = "Git returned an incomplete reflog entry.";
        while let Some(id) = parts.next() {
            let id =
                std::str::from_utf8(id.strip_suffix(&[0]).ok_or(invalid)?).map_err(|_| invalid)?;
            validate_oid(id)?;
            let selector = parts
                .next()
                .and_then(|p| p.strip_suffix(&[0]))
                .ok_or(invalid)?;
            let message = parts
                .next()
                .and_then(|p| p.strip_suffix(&[0]))
                .ok_or(invalid)?;
            let date = std::str::from_utf8(selector)
                .ok()
                .and_then(|s| s.rsplit_once("@{"))
                .and_then(|(_, s)| s.strip_suffix('}'))
                .unwrap_or_default();
            fields.extend([
                id.to_owned(),
                date.to_owned(),
                String::from_utf8_lossy(message).into_owned(),
            ]);
        }
        Ok(fields)
    }

    pub fn relation(&self, left: &str, right: &str) -> Result<Vec<String>, String> {
        self.expect_object(left, "commit")?;
        self.expect_object(right, "commit")?;
        let counts = self.capture(&[
            "rev-list",
            "--left-right",
            "--count",
            &format!("{left}...{right}"),
            "--",
        ])?;
        check_status(&counts, "Could not compare the two histories")?;
        let mut result: Vec<String> = std::str::from_utf8(&counts.stdout)
            .map_err(|_| "Invalid commit counts")?
            .split_ascii_whitespace()
            .map(str::to_owned)
            .collect();
        if result.len() != 2 || result.iter().any(|n| n.parse::<u64>().is_err()) {
            return Err("Git returned incomplete commit counts.".into());
        }
        let common = self.capture(&["merge-base", "--all", left, right])?;
        if common.status.code() != Some(1) {
            check_status(&common, "Could not find common ancestors")?;
            for id in std::str::from_utf8(&common.stdout)
                .map_err(|_| "Invalid common ancestor")?
                .lines()
            {
                validate_oid(id)?;
                result.push(id.to_owned());
            }
        }
        Ok(result)
    }

    fn expect_object(&self, id: &str, kind: &str) -> Result<(), String> {
        validate_oid(id)?;
        let output = self.capture(&["cat-file", "-t", id])?;
        check_status(&output, "The requested object is unavailable locally")?;
        if output.stdout.trim_ascii_end() != kind.as_bytes() {
            return Err(format!("The selected object is not a {kind}."));
        }
        Ok(())
    }

    /// Attribute a page of lines from the same blob the user inspected.
    /// Do not use the index, working tree, textconv or a configured ignore list.
    pub fn blame(
        &self,
        id: &str,
        blob: &str,
        path: &str,
        start: usize,
    ) -> Result<Vec<String>, String> {
        if path.is_empty()
            || path.len() > 4096
            || path.starts_with(['/', '\\'])
            || path.contains(['\0', '\n', '\r'])
            || path
                .split(['/', '\\'])
                .any(|part| matches!(part, ".." | "."))
            || !(1..=MAX_TEXT).contains(&start)
        {
            return Err("Choose a file and line in the committed snapshot.".into());
        }
        self.expect_object(id, "commit")?;
        validate_oid(blob)?;
        let (listing, clipped) = bounded_output(
            self.command().args([
                "--literal-pathspecs",
                "ls-tree",
                "-z",
                "--full-tree",
                id,
                "--",
                path,
            ]),
            8192,
            "Could not locate this file in the snapshot",
        )?;
        let matches = listing
            .strip_suffix(&[0])
            .and_then(|entry| {
                entry
                    .iter()
                    .position(|b| *b == b'\t')
                    .map(|tab| (&entry[..tab], &entry[tab + 1..]))
            })
            .is_some_and(|(meta, name)| {
                meta.ends_with(format!(" blob {blob}").as_bytes()) && name == path.as_bytes()
            });
        if clipped || !matches {
            return Err("The selected file does not match the committed snapshot.".into());
        }
        let range = format!("{start},+400");
        let (bytes, clipped) = bounded_output(
            self.command().args([
                "--literal-pathspecs",
                "blame",
                "--no-textconv",
                "--line-porcelain",
                "--encoding=none",
                "--ignore-revs-file",
                "",
                "-L",
                &range,
                id,
                "--",
                path,
            ]),
            MAX_LIST,
            "Could not read line history",
        )?;
        if clipped {
            return Err("Line history for this file exceeds the display limit.".into());
        }
        let mut fields = Vec::new();
        let mut lines = bytes.split(|b| *b == b'\n');
        let invalid = "Git returned an incomplete line history.";
        while let Some(header) = lines.next() {
            if header.is_empty() {
                continue;
            }
            let header = std::str::from_utf8(header).map_err(|_| invalid)?;
            let mut parts = header.split_ascii_whitespace();
            let commit = parts.next().ok_or(invalid)?;
            validate_oid(commit)?;
            let original = parts
                .next()
                .ok_or(invalid)?
                .parse::<usize>()
                .map_err(|_| invalid)?;
            let number = parts
                .next()
                .ok_or(invalid)?
                .parse::<usize>()
                .map_err(|_| invalid)?;
            if number != start + fields.len() / 4 || number >= start + 400 {
                return Err(invalid.into());
            }
            let mut author = String::new();
            let mut summary = String::new();
            loop {
                let line = lines.next().ok_or(invalid)?;
                if line.starts_with(b"\t") {
                    break;
                }
                for (prefix, value) in [
                    (b"author ".as_slice(), &mut author),
                    (b"summary ", &mut summary),
                ] {
                    if let Some(text) = line.strip_prefix(prefix) {
                        *value = String::from_utf8_lossy(&text[..text.len().min(1024)])
                            .replace('\0', "�");
                    }
                }
            }
            fields.extend([commit.into(), original.to_string(), author, summary]);
        }
        Ok(fields)
    }

    pub fn list_tree(&self, id: &str) -> Result<Vec<String>, String> {
        self.expect_object(id, "tree")?;
        let (bytes, clipped) = bounded_output(
            self.command().args(["ls-tree", "--full-tree", "-z", id]),
            MAX_LIST,
            "Could not list the selected directory",
        )?;
        let mut fields = vec![String::from(if clipped { "1" } else { "0" })];
        let invalid = "Git returned an invalid tree entry.";
        for record in bytes.split_inclusive(|b| *b == 0) {
            let Some(record) = record.strip_suffix(&[0]) else {
                if clipped {
                    break;
                }
                return Err(invalid.into());
            };
            let tab = record.iter().position(|b| *b == b'\t').ok_or(invalid)?;
            let mut parts = std::str::from_utf8(&record[..tab])
                .map_err(|_| invalid)?
                .split(' ');
            let mode = parts.next().ok_or(invalid)?;
            let kind = parts.next().ok_or(invalid)?;
            let oid = parts.next().ok_or(invalid)?;
            validate_oid(oid)?;
            if !matches!(kind, "tree" | "blob" | "commit") || parts.next().is_some() {
                return Err(invalid.into());
            }
            let name = String::from_utf8_lossy(&record[tab + 1..]);
            let lossy = matches!(name, std::borrow::Cow::Owned(_));
            fields.extend([
                mode.into(),
                kind.into(),
                oid.into(),
                name.into_owned(),
                u8::from(lossy).to_string(),
            ]);
        }
        Ok(fields)
    }

    pub fn view_blob(&self, id: &str) -> Result<Vec<String>, String> {
        self.expect_object(id, "blob")?;
        let size = self.capture(&["cat-file", "-s", id])?;
        check_status(&size, "Could not read the file size")?;
        let size = std::str::from_utf8(size.stdout.trim_ascii_end())
            .ok()
            .and_then(|n| n.parse::<u64>().ok())
            .ok_or("Git returned an invalid file size.")?;
        let (bytes, clipped) = bounded_output(
            self.command().args(["cat-file", "blob", id]),
            MAX_TEXT,
            "Could not read the file at this commit",
        )?;
        // A UTF-8 character can straddle the preview boundary.
        let text = match std::str::from_utf8(&bytes) {
            Ok(text) => Some(text),
            Err(error) if clipped && error.error_len().is_none() => {
                std::str::from_utf8(&bytes[..error.valid_up_to()]).ok()
            }
            _ => None,
        }
        .filter(|s| !s.contains('\0'));
        Ok(vec![
            size.to_string(),
            u8::from(clipped).to_string(),
            u8::from(text.is_none()).to_string(),
            text.unwrap_or_default().to_owned(),
        ])
    }
}
