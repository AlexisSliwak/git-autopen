use std::env;
use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};
use std::process::{Command, Output};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::process::{both, check_status};
use crate::profile::{CONFIG_KEY, Profile};

mod batch;
mod browse;
mod navigate;
mod repository;
mod transaction;
mod trees;
pub(crate) use trees::{PendingTrees, TreeBuilder};
mod verify;
pub(crate) use verify::{SignatureVerifier, SignedCommits, Submit};
mod walk;
mod write;
pub use batch::BatchCatFile;
pub use browse::GraphQuery;
pub(crate) use write::{CommitWriter, PackKeep};

#[derive(Clone, Debug)]
pub struct Git {
    program: OsString,
    repository: Option<repository::Repository>,
}

#[derive(Default)]
pub(crate) struct SigningHints {
    pub name: String,
    pub email: String,
    pub format: String,
    pub signing_key: String,
}

impl SigningHints {
    fn parse(bytes: &[u8]) -> Self {
        let mut hints = Self::default();
        let Some(records) = bytes.strip_suffix(b"\0") else {
            return hints;
        };
        for record in records.split(|b| *b == 0) {
            let mut fields = record.splitn(2, |b| *b == b'\n');
            let hint = match fields.next() {
                Some(b"user.name") => &mut hints.name,
                Some(b"user.email") => &mut hints.email,
                Some(b"gpg.format") => &mut hints.format,
                Some(b"user.signingkey") => &mut hints.signing_key,
                _ => continue,
            };
            // Like --get, keep the last value even if it clears an earlier one.
            *hint = fields
                .next()
                .filter(|value| value.len() <= 16_384)
                .and_then(|value| std::str::from_utf8(value).ok())
                .filter(|value| !value.chars().any(char::is_control))
                .unwrap_or_default()
                .to_owned();
        }
        hints
    }
}

impl Git {
    fn command(&self) -> Command {
        let mut command = crate::process::background_command(&self.program);
        // Reading partial history must never implicitly fetch and write objects.
        // Use the option so older Git versions fail closed instead of ignoring it.
        command.arg("--no-lazy-fetch");
        // Keep object reads immutable even if someone installs a replacement
        // after preflight. The explicit replacement-ref check still lists them.
        command.env("GIT_NO_REPLACE_OBJECTS", "1");
        if let Some(repository) = &self.repository {
            repository.pin(&mut command);
        }
        command
    }

    pub fn discover() -> Result<Self, String> {
        let program = match env::var_os("GIT_AUTOPEN_GIT") {
            Some(value) if value.is_empty() => {
                return Err("GIT_AUTOPEN_GIT is set but empty".to_owned());
            }
            Some(value) => value,
            None => OsString::from("git"),
        };
        prevent_recursion(&program)?;
        let git = Self {
            program,
            repository: None,
        };
        let version = git.capture(&["--version"])?;
        check_status(&version, "Git 2.45 or newer is required")?;
        require_supported_version(&version.stdout)?;
        Ok(git)
    }

    pub fn program(&self) -> &OsStr {
        &self.program
    }

    pub fn require_repository(&self) -> Result<(), String> {
        let output = self.capture(&["rev-parse", "--git-dir"])?;
        check_status(&output, "this command must run inside a Git repository")
    }

    pub fn repository_root(&self) -> Result<PathBuf, String> {
        let root = self.capture(&["rev-parse", "--show-toplevel"])?;
        if root.status.success() {
            return path_from_output(root.stdout);
        }
        if self.capture_text(&["rev-parse", "--is-bare-repository"])? != "true" {
            return Err(
                "Choose the repository working tree folder, outside its .git directory.".into(),
            );
        }
        let root = self.capture(&["rev-parse", "--absolute-git-dir"])?;
        check_status(&root, "Could not locate the bare repository")?;
        path_from_output(root.stdout)
    }

    pub(crate) fn store_profile(
        &self,
        profile: &Profile,
        previous: Option<&[u8]>,
    ) -> Result<(), String> {
        let encoded = profile.encode()?;
        self.check_repository()?;
        if self.profile_bytes()?.as_deref() != previous {
            return Err("The signing profile changed during key validation. Reopen the repository before saving.".into());
        }
        let output = self.capture_config(&["--local", "--replace-all", CONFIG_KEY, &encoded])?;
        check_status(&output, "could not store the repository profile")
    }

    pub fn load_profile(&self) -> Result<Profile, String> {
        self.optional_profile()?.ok_or_else(|| {
            "this repository is not configured; save a signing profile first".to_owned()
        })
    }

    pub(crate) fn profile_bytes(&self) -> Result<Option<Vec<u8>>, String> {
        let output = self.capture_config(&["--local", "--get-all", CONFIG_KEY])?;
        if output.status.code() == Some(1) && output.stdout.is_empty() {
            return Ok(None);
        }
        check_status(&output, format_args!("could not read {CONFIG_KEY}"))?;
        Ok(Some(output.stdout))
    }

    pub fn optional_profile(&self) -> Result<Option<Profile>, String> {
        Self::decode_profile(self.profile_bytes()?.as_deref())
    }

    pub(crate) fn decode_profile(bytes: Option<&[u8]>) -> Result<Option<Profile>, String> {
        let Some(bytes) = bytes else {
            return Ok(None);
        };
        let text =
            std::str::from_utf8(bytes).map_err(|_| format!("{CONFIG_KEY} is not valid UTF-8"))?;
        let values: Vec<_> = text.lines().collect();
        if values.len() != 1 {
            return Err(format!(
                "expected exactly one {CONFIG_KEY} value, found {}",
                values.len()
            ));
        }
        Profile::decode(values[0]).map(Some)
    }

    pub fn global_config_value(&self, key: &str) -> Result<Option<OsString>, String> {
        let output = self.capture_config(&["--includes", "--global", "--null", "--get", key])?;
        if output.status.code() == Some(1) {
            return Ok(None);
        }
        check_status(
            &output,
            format_args!("could not read global Git configuration {key}"),
        )?;
        parse_null_config_value(output.stdout, key).map(Some)
    }

    /// Identity and display hints only. Never use an effective (possibly
    /// repository-local) setting as a program or a path to open.
    pub(crate) fn signing_hints(&self) -> SigningHints {
        self.capture_config(&[
            "--null",
            "--get-regexp",
            r"^(user\.(name|email|signingkey)|gpg\.format)$",
        ])
        .ok()
        .filter(|output| output.status.success())
        .map(|output| SigningHints::parse(&output.stdout))
        .unwrap_or_default()
    }

    pub fn exec_path(&self) -> Result<Option<OsString>, String> {
        let output = self.capture(&["--exec-path"])?;
        if !output.status.success() {
            return Ok(None);
        }
        let value = String::from_utf8(output.stdout)
            .map_err(|_| "Git's executable path is not valid UTF-8".to_owned())?;
        let value = value.trim_end_matches(['\r', '\n']);
        if value.is_empty() {
            Ok(None)
        } else {
            Ok(Some(OsString::from(value)))
        }
    }

    pub fn prepare_history_rewrite(&self) -> Result<(String, String), String> {
        let (branch, tip, _) = self.prepare_history_rewrite_with_pack()?;
        Ok((branch, tip))
    }

    /// Also return the pack directory when Git could report it unambiguously.
    pub(crate) fn prepare_history_rewrite_with_pack(
        &self,
    ) -> Result<(String, String, Option<PathBuf>), String> {
        // Ask for the OID before switching rev-parse to symbolic output.
        // Only accept the combined result when every native path fits one line.
        let query = [
            "rev-parse",
            "--is-bare-repository",
            "--is-shallow-repository",
            "--path-format=absolute",
            "--git-path",
            "HEAD",
            "--git-path",
            "info/grafts",
            "--git-path",
            "objects/pack",
            "HEAD^{commit}",
            "--symbolic-full-name",
            "HEAD",
        ];
        // Run the read-only checks together, but judge them in a fixed order
        // below. Only a bound repository is known to have a worktree in advance.
        // Other ref listings omit dangling symbolic refs, so ask git-replace.
        let has_worktree = self.repository.as_ref().is_some_and(|repo| !repo.bare);
        let ((output, replacements), early_status) = both(
            || both(|| self.capture(&query), || self.capture(&["replace", "-l"])),
            || has_worktree.then(|| self.tracked_status()),
        )
        .and_then(|(first, status)| Ok((first?, status)))?;
        let output = output?;
        let lines: Vec<_> = output.stdout.split_inclusive(|b| *b == b'\n').collect();
        let (state, grafts, resolved) = match lines.as_slice() {
            [bare, shallow, head, grafts, pack, oid, branch]
                if output.status.success()
                    && branch.starts_with(b"refs/heads/")
                    && output.stderr.is_empty() =>
            {
                (
                    parse_repository_state([*bare, *shallow, *head].concat())?,
                    Some(path_from_output(grafts.to_vec())?),
                    Some((
                        parse_one_line(branch.to_vec(), "current branch")?,
                        parse_oid_output(oid.to_vec())?,
                        Some(path_from_output(pack.to_vec())?),
                    )),
                )
            }
            _ => {
                let state = self.capture(&[
                    "rev-parse",
                    "--is-bare-repository",
                    "--is-shallow-repository",
                    "--path-format=absolute",
                    "--git-path",
                    "HEAD",
                ])?;
                check_status(&state, "this command must run inside a Git repository")?;
                (parse_repository_state(state.stdout)?, None, None)
            }
        };
        // HEAD's parent is the per-worktree Git directory, including linked worktrees.
        // These operation records can exist even when the index and worktree are clean.
        let git_dir = state
            .head_path
            .parent()
            .ok_or_else(|| "Git returned a HEAD path without a parent".to_owned())?;
        for (marker, operation) in [
            ("MERGE_HEAD", "merge"),
            ("CHERRY_PICK_HEAD", "cherry-pick"),
            ("REVERT_HEAD", "revert"),
            ("rebase-merge", "rebase"),
            ("rebase-apply", "rebase or am"),
            ("sequencer", "sequenced operation"),
            ("BISECT_LOG", "bisect"),
        ] {
            let path = git_dir.join(marker);
            if path
                .try_exists()
                .map_err(|error| format!("could not inspect {}: {error}", path.display()))?
            {
                return Err(format!(
                    "refusing to rewrite while a {operation} is in progress; finish or abort it first"
                ));
            }
        }

        if state.is_shallow {
            return Err(
                "refusing to rewrite a shallow repository; fetch the complete history first"
                    .to_owned(),
            );
        }

        let replacements = replacements?;
        check_status(&replacements, "could not inspect replacement objects")?;
        if !replacements.stdout.is_empty() {
            return Err(
                "refusing to rewrite while git replace objects are active; remove them first"
                    .to_owned(),
            );
        }

        let grafts = match grafts {
            Some(path) => path,
            None => {
                let output = self.capture(&[
                    "rev-parse",
                    "--path-format=absolute",
                    "--git-path",
                    "info/grafts",
                ])?;
                check_status(&output, "could not inspect legacy graft state")?;
                path_from_output(output.stdout)?
            }
        };
        if grafts.try_exists().map_err(|error| {
            format!(
                "could not inspect the legacy graft file {}: {error}",
                grafts.display()
            )
        })? {
            return Err(
                "refusing to rewrite while .git/info/grafts exists; remove it first".to_owned(),
            );
        }

        if !state.is_bare {
            let status = early_status.unwrap_or_else(|| self.tracked_status())?;
            if !status.is_empty() {
                // The status bytes alone block rewriting, even if the details are malformed.
                let details = tracked_changes(&status)
                    .unwrap_or_else(|| "Check git status for details.".into());
                return Err(format!(
                    "refusing to rewrite with tracked worktree or index changes; commit or stash \
                     them first\n{details}"
                ));
            }
        }

        if let Some(resolved) = resolved {
            return Ok(resolved);
        }
        let branch_output = self.capture(&["symbolic-ref", "--quiet", "HEAD"])?;
        if branch_output.status.code() == Some(1) {
            return Err("refusing to rewrite a detached HEAD; check out a branch first".to_owned());
        }
        check_status(&branch_output, "could not resolve the current branch")?;
        let branch = parse_one_line(branch_output.stdout, "current branch")?;
        if !branch.starts_with("refs/heads/") {
            return Err(format!("HEAD points to unsupported ref {branch:?}"));
        }

        let head = self.capture(&["rev-parse", "--verify", &format!("{branch}^{{commit}}")])?;
        check_status(&head, "the current branch has no commit history")?;
        let head = parse_oid_output(head.stdout)?;
        Ok((branch, head, None))
    }

    fn tracked_status(&self) -> Result<Vec<u8>, String> {
        let status = self.capture(&[
            "--no-optional-locks",
            "status",
            "--porcelain=v1",
            "-z",
            "--untracked-files=no",
            "--ignore-submodules=untracked",
        ])?;
        check_status(&status, "could not inspect the worktree")?;
        Ok(status.stdout)
    }

    /// A display-only snapshot. It cannot substitute for a rewrite safety check.
    pub fn tracked_files(&self) -> Result<Vec<String>, String> {
        if self.repository.as_ref().is_some_and(|repo| repo.bare) {
            return Ok(vec!["bare".into()]);
        }
        tracked_file_fields(&self.tracked_status()?).ok_or_else(|| {
            "Git returned unreadable file status. Check git status for details.".into()
        })
    }

    pub fn reader<'a>(
        &self,
        slot: &'a mut Option<BatchCatFile>,
    ) -> Result<&'a mut BatchCatFile, String> {
        match slot {
            Some(reader) => Ok(reader),
            None => Ok(slot.insert(self.cat_file_batch()?)),
        }
    }

    pub fn cat_file_batch(&self) -> Result<BatchCatFile, String> {
        BatchCatFile::start(self)
    }

    pub(crate) fn commit_writer(
        &self,
        oid_len: usize,
        expected_objects: usize,
        directory: Option<PathBuf>,
    ) -> Result<CommitWriter<'_>, String> {
        CommitWriter::start(self, oid_len, expected_objects, directory)
    }

    pub fn update_branch_with_backup(
        &self,
        branch: &str,
        old_tip: &str,
        new_tip: &str,
        receipt: Option<&Path>,
    ) -> Result<String, String> {
        self.publish_tip(branch, old_tip, new_tip, receipt, None)
    }

    pub(crate) fn publish_tip(
        &self,
        branch: &str,
        old_tip: &str,
        new_tip: &str,
        receipt: Option<&Path>,
        source_backup: Option<&str>,
    ) -> Result<String, String> {
        let branch_name = branch
            .strip_prefix("refs/heads/")
            .ok_or_else(|| format!("unsupported branch ref {branch:?}"))?;
        let timestamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|error| format!("system clock is before the Unix epoch: {error}"))?
            .as_nanos();
        let backup = format!(
            "refs/git-autopen/backups/{timestamp}-{}/{branch_name}",
            std::process::id()
        );
        transaction::update(
            self,
            branch,
            old_tip,
            new_tip,
            &backup,
            receipt,
            source_backup,
        )
        .map_err(|error| {
            format!("ref transaction for {branch} and backup {backup} failed: {error}")
        })?;
        Ok(backup)
    }

    pub fn capture(&self, args: &[&str]) -> Result<Output, String> {
        self.command()
            .args(args)
            .output()
            .map_err(|error| format!("could not run {}: {error}", self.program.to_string_lossy()))
    }

    fn capture_config(&self, args: &[&str]) -> Result<Output, String> {
        // GIT_CONFIG acts like --file and conflicts with our --local/--global scope.
        self.command()
            .env_remove("GIT_CONFIG")
            .arg("config")
            .args(args)
            .output()
            .map_err(|error| format!("could not run {}: {error}", self.program.to_string_lossy()))
    }

    fn capture_text(&self, args: &[&str]) -> Result<String, String> {
        let output = self.capture(args)?;
        check_status(&output, "Git command failed")?;
        parse_one_line(output.stdout, "Git output")
    }

    pub(crate) fn digest(input: &[u8], sha256: bool) -> String {
        crate::crypto::git_object_id(b"blob", input, sha256)
    }

    fn capture_with_input(&self, args: &[&str], input: &[u8]) -> Result<Output, String> {
        crate::process::capture_with_input(self.command().args(args), input, "Git")
    }
}

fn tracked_changes(output: &[u8]) -> Option<String> {
    let (rows, more) = status_rows(output, 6, |path| quoted_status_path(path, 32))?;
    let mut lines: Vec<_> = rows
        .into_iter()
        .map(|entry| format!("{} · {}", entry.label, entry.paths))
        .collect();
    if more {
        lines.push("More tracked changes omitted. See git status for the full list.".into());
    }
    Some(lines.join("\n"))
}

fn tracked_file_fields(output: &[u8]) -> Option<Vec<String>> {
    // Keep names searchable in their own alphabet. For invalid UTF-8 and
    // unusually long names, use the byte escapes from the short refusal.
    let (rows, more) = status_rows(output, 1000, |path| {
        if path.len() <= 512 {
            if let Ok(text) = std::str::from_utf8(path) {
                return format!("{text:?}");
            }
        }
        quoted_status_path(path, 256)
    })?;
    let mut fields = vec![if more { "1" } else { "0" }.to_owned()];
    for entry in rows {
        fields.extend([entry.scope.into(), entry.label, entry.paths]);
    }
    Some(fields)
}

struct StatusRow {
    scope: &'static str,
    label: String,
    paths: String,
}

fn status_rows(
    output: &[u8],
    limit: usize,
    quote: impl Fn(&[u8]) -> String,
) -> Option<(Vec<StatusRow>, bool)> {
    fn kind(code: u8) -> Option<&'static str> {
        match code {
            b'M' => Some("modification"),
            b'A' => Some("addition"),
            b'D' => Some("deletion"),
            b'T' => Some("type change"),
            b'R' => Some("rename"),
            b'C' => Some("copy"),
            _ => None,
        }
    }

    let mut rows = Vec::new();
    if output.is_empty() {
        return Some((rows, false));
    }
    let mut fields = output.strip_suffix(b"\0")?.split(|byte| *byte == 0);
    while let Some(record) = fields.next() {
        if rows.len() == limit {
            return Some((rows, true));
        }
        let (code, path) = record.split_first_chunk::<2>()?;
        let (scope, label) = match code {
            b"DD" => ("conflict", "Unmerged (both deleted)".into()),
            b"AU" => ("conflict", "Unmerged (added by us)".into()),
            b"UD" => ("conflict", "Unmerged (deleted by them)".into()),
            b"UA" => ("conflict", "Unmerged (added by them)".into()),
            b"DU" => ("conflict", "Unmerged (deleted by us)".into()),
            b"AA" => ("conflict", "Unmerged (both added)".into()),
            b"UU" => ("conflict", "Unmerged (both modified)".into()),
            b"MM" => ("both", "Staged and unstaged modifications".into()),
            [b' ', y] => ("unstaged", format!("Unstaged {}", kind(*y)?)),
            [x, b' '] => ("staged", format!("Staged {}", kind(*x)?)),
            [x, y] => (
                "both",
                format!("Staged {}, unstaged {}", kind(*x)?, kind(*y)?),
            ),
        };
        let path = quote(path.strip_prefix(b" ").filter(|p| !p.is_empty())?);
        // Porcelain v1 -z puts the destination first, with a separate source field.
        let paths = if code.contains(&b'R') || code.contains(&b'C') {
            format!(
                "{} → {path}",
                quote(fields.next().filter(|p| !p.is_empty())?)
            )
        } else {
            path
        };
        rows.push(StatusRow {
            scope,
            label,
            paths,
        });
    }
    Some((rows, false))
}

fn quoted_status_path(path: &[u8], edge: usize) -> String {
    // Escape raw bytes so controls, invalid UTF-8 and bidi text cannot mimic
    // another entry. Keep both ends of long names, including the extension.
    let quoted = if path.len() > 2 * edge {
        format!(
            "\"{}…{}\" (shortened)",
            path[..edge].escape_ascii(),
            path[path.len() - edge..].escape_ascii()
        )
    } else {
        format!("\"{}\"", path.escape_ascii())
    };
    // History notices collapse repeated spaces, which can hide a different file.
    quoted.replace("  ", r"\x20\x20")
}

struct RepositoryState {
    is_bare: bool,
    is_shallow: bool,
    head_path: PathBuf,
}

fn parse_repository_state(output: Vec<u8>) -> Result<RepositoryState, String> {
    let mut fields = output.splitn(3, |byte| *byte == b'\n');
    let mut boolean = |label| {
        let field = fields.next().unwrap_or_default();
        #[cfg(windows)]
        let field = field.strip_suffix(b"\r").unwrap_or(field);
        match field {
            b"true" => Ok(true),
            b"false" => Ok(false),
            _ => Err(format!("Git returned malformed {label} repository state")),
        }
    };
    let is_bare = boolean("bare")?;
    let is_shallow = boolean("shallow")?;
    let path = fields
        .next()
        .ok_or("Git did not return a repository HEAD path")?;
    Ok(RepositoryState {
        is_bare,
        is_shallow,
        head_path: path_from_output(path.to_vec())?,
    })
}

fn require_supported_version(output: &[u8]) -> Result<(), String> {
    let supported = std::str::from_utf8(output)
        .ok()
        .and_then(|text| text.strip_prefix("git version "))
        .and_then(|version| {
            let mut parts = version.trim().split('.');
            Some((
                parts.next()?.parse::<u32>().ok()?,
                parts.next()?.parse::<u32>().ok()?,
            ))
        })
        .is_some_and(|version| version >= (2, 45));
    if supported {
        Ok(())
    } else {
        Err("Git 2.45 or newer is required for safe history reads".to_owned())
    }
}

fn parse_oid_output(output: Vec<u8>) -> Result<String, String> {
    let oid = parse_one_line(output, "object ID")?;
    validate_oid(&oid)?;
    Ok(oid)
}

pub(crate) fn validate_oid(oid: &str) -> Result<(), String> {
    if !matches!(oid.len(), 40 | 64) || !oid.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(format!("Git returned an invalid object ID {oid:?}"));
    }
    Ok(())
}

fn parse_one_line(mut output: Vec<u8>, label: &str) -> Result<String, String> {
    if output.pop() != Some(b'\n') {
        return Err(format!("Git returned unterminated {label}"));
    }
    #[cfg(windows)]
    if output.last() == Some(&b'\r') {
        output.pop();
    }
    if output.is_empty() || output.contains(&b'\n') {
        return Err(format!("Git returned malformed {label}"));
    }
    String::from_utf8(output).map_err(|_| format!("Git returned non-UTF-8 {label}"))
}

fn path_from_output(mut output: Vec<u8>) -> Result<PathBuf, String> {
    if output.pop() != Some(b'\n') {
        return Err("Git returned an unterminated repository path".to_owned());
    }
    #[cfg(windows)]
    if output.last() == Some(&b'\r') {
        output.pop();
    }
    if output.is_empty() {
        return Err("Git returned an empty repository path".to_owned());
    }
    os_string_from_bytes(output).map(PathBuf::from)
}

fn parse_null_config_value(mut output: Vec<u8>, key: &str) -> Result<OsString, String> {
    if output.pop() != Some(0) || output.contains(&0) {
        return Err(format!(
            "Git configuration {key} returned malformed null-delimited output"
        ));
    }
    os_string_from_bytes(output)
        .map_err(|_| format!("Git configuration {key} is not valid on this platform"))
}

fn parse_signature_verification(output: &[u8]) -> Result<Option<&[u8]>, String> {
    let output = output
        .strip_suffix(b"\n")
        .ok_or("Git returned unterminated signature verification output")?;
    let output = output.strip_suffix(b"\r").unwrap_or(output);
    if output.contains(&b'\r') || output.contains(&b'\n') {
        return Err("Git returned malformed signature verification output".to_owned());
    }

    let mut fields = output.split(|byte| *byte == 0);
    let status = fields.next().unwrap_or_default();
    let fingerprint = fields
        .next()
        .ok_or_else(|| "Git returned malformed signature verification output".to_owned())?;
    if fields.next().is_some() || status.len() != 1 {
        return Err("Git returned malformed signature verification output".to_owned());
    }

    match status[0] {
        b'G' | b'U' => {}
        b'B' | b'E' | b'N' | b'X' | b'Y' | b'R' => return Ok(None),
        status => {
            return Err(format!(
                "Git returned unknown signature status {:?}",
                char::from(status)
            ));
        }
    }

    if fingerprint.is_empty() {
        return Err("Git returned a good signature status without a fingerprint".to_owned());
    }
    if !crate::ssh::valid_fingerprint(fingerprint)
        && (!matches!(fingerprint.len(), 40 | 64)
            || !fingerprint.iter().all(|byte| byte.is_ascii_hexdigit()))
    {
        return Err("Git returned an invalid signing fingerprint".to_owned());
    }
    Ok(Some(fingerprint))
}

#[cfg(unix)]
fn os_string_from_bytes(bytes: Vec<u8>) -> Result<OsString, String> {
    use std::os::unix::ffi::OsStringExt;
    Ok(OsString::from_vec(bytes))
}

#[cfg(not(unix))]
fn os_string_from_bytes(bytes: Vec<u8>) -> Result<OsString, String> {
    String::from_utf8(bytes)
        .map(OsString::from)
        .map_err(|_| "Git returned a non-UTF-8 value".to_owned())
}

fn prevent_recursion(program: &OsStr) -> Result<(), String> {
    let current = env::current_exe().ok();
    let configured = Path::new(program);
    if let Some(current) = &current {
        let candidate = if configured.components().count() > 1 {
            configured.to_path_buf()
        } else {
            resolve_on_path(program).unwrap_or_else(|| configured.to_path_buf())
        };
        if std::fs::canonicalize(candidate).ok() == std::fs::canonicalize(current).ok() {
            return Err("GIT_AUTOPEN_GIT resolves to git-autopen itself".to_owned());
        }
    }
    Ok(())
}

fn resolve_on_path(program: &OsStr) -> Option<PathBuf> {
    let paths = env::var_os("PATH")?;
    for directory in env::split_paths(&paths) {
        let candidate = directory.join(program);
        if candidate.is_file() {
            return Some(candidate);
        }
        #[cfg(windows)]
        {
            let executable = directory.join(format!("{}.exe", program.to_string_lossy()));
            if executable.is_file() {
                return Some(executable);
            }
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    const SHA1_FINGERPRINT: &str = "0123456789abcdef0123456789abcdef01234567";
    const SHA256_FINGERPRINT: &str =
        "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

    #[test]
    fn requires_git_with_lazy_fetch_control() {
        for version in [
            "2.45.0",
            "2.55.0.windows.3",
            "2.50.1 (Apple Git-155)",
            "3.0.0",
        ] {
            assert!(
                require_supported_version(format!("git version {version}\n").as_bytes()).is_ok()
            );
        }
        for version in ["", "2.44.9", "1.99.0", "invalid", "2", "2.invalid"] {
            assert!(
                require_supported_version(format!("git version {version}\n").as_bytes()).is_err()
            );
        }
        assert!(require_supported_version(b"other version 2.48.0\n").is_err());
    }

    fn signature_output(status: u8, fingerprint: &str, line_ending: &[u8]) -> Vec<u8> {
        let mut output = vec![status, 0];
        output.extend_from_slice(fingerprint.as_bytes());
        output.extend_from_slice(line_ending);
        output
    }

    #[test]
    fn parses_sha1_and_sha256_object_ids() {
        assert!(validate_oid(&"a".repeat(40)).is_ok());
        assert!(validate_oid(&"B".repeat(64)).is_ok());
        assert!(validate_oid("deadbeef").is_err());
        assert!(validate_oid(&"z".repeat(40)).is_err());
    }

    #[test]
    fn tracked_changes_keep_path_bytes_distinct_from_status_and_separators() {
        let changes =
            tracked_changes(b"C  to\xff\0M  from\\xff\0 R new\0old -> name\0T  file\0 A pending\0")
                .unwrap();
        assert_eq!(
            changes.lines().collect::<Vec<_>>(),
            [
                r#"Staged copy · "M\x20\x20from\\xff" → "to\xff""#,
                r#"Unstaged rename · "old -> name" → "new""#,
                r#"Staged type change · "file""#,
                r#"Unstaged addition · "pending""#,
            ]
        );
    }

    #[test]
    fn tracked_changes_treat_conflicts_as_one_unmerged_entry() {
        for (code, reason) in [
            ("DD", "both deleted"),
            ("AU", "added by us"),
            ("UD", "deleted by them"),
            ("UA", "added by them"),
            ("DU", "deleted by us"),
            ("AA", "both added"),
            ("UU", "both modified"),
        ] {
            assert_eq!(
                tracked_changes(format!("{code} file\0").as_bytes()).unwrap(),
                format!(r#"Unmerged ({reason}) · "file""#)
            );
        }
    }

    #[test]
    fn tracked_changes_bound_records_and_show_both_ends_of_long_paths() {
        let exact = "a".repeat(64);
        let six = format!(" M {exact}\0").repeat(6);
        assert_eq!(
            tracked_changes(six.as_bytes()).unwrap(),
            vec![format!("Unstaged modification · \"{exact}\""); 6].join("\n")
        );
        let path = format!("start{}.txt", "\x1b".repeat(4096));
        let many = format!("R  {path}\0{path}\0").repeat(6) + " D hidden.txt\0";
        let report = tracked_changes(many.as_bytes()).unwrap();
        assert!(report.len() < 4096);
        assert_eq!(report.lines().count(), 7);
        assert_eq!(report.matches("\"start").count(), 12);
        assert_eq!(report.matches(".txt\" (shortened)").count(), 12);
        assert!(report.contains("More tracked changes omitted"));
        assert!(!report.contains("hidden.txt"));
    }

    #[test]
    fn tracked_file_fields_bound_rows_and_keep_names_on_one_line() {
        let files = " M γ.txt\0UU conflict\n\u{202e}name\0";
        let list = tracked_file_fields(files.as_bytes()).unwrap();
        assert_eq!(
            &list[..4],
            ["0", "unstaged", "Unstaged modification", "\"γ.txt\""]
        );
        assert_eq!(list[4], "conflict");
        assert!(!list[6].contains(['\n', '\u{202e}']));
        let invalid_utf8 = tracked_file_fields(b" D path\xff\0").unwrap();
        assert_eq!(invalid_utf8[3], r#""path\xff""#);
        let many = format!("R  new\0old{}.txt\0", "x".repeat(1024)).repeat(1000);
        let fields = tracked_file_fields(many.as_bytes()).unwrap();
        assert_eq!(fields[0], "0");
        assert_eq!(fields.len(), 3001);
        assert!(fields[3].contains(".txt\" (shortened) → \"new\""));
        let clipped = tracked_file_fields((many + " D last\0").as_bytes()).unwrap();
        assert_eq!(clipped[0], "1");
        assert_eq!(clipped[1..], fields[1..]);
    }

    #[test]
    fn tracked_changes_do_not_echo_malformed_porcelain() {
        for invalid in [
            b" M unterminated".as_slice(),
            b"\0",
            b"M\0",
            b" M \0",
            b" Mxfile\0",
            b"?? untracked\0",
            b"M  valid\0\x1bX fake\0",
            b"R  missing-source\0",
            b"C  empty-source\0\0",
        ] {
            assert!(tracked_changes(invalid).is_none(), "{invalid:?}");
            assert!(tracked_file_fields(invalid).is_none(), "{invalid:?}");
        }
    }

    #[test]
    fn repository_path_parser_preserves_path_newlines() {
        assert_eq!(
            path_from_output(b"repository\n\n".to_vec()).unwrap(),
            PathBuf::from("repository\n")
        );
        assert!(path_from_output(b"repository".to_vec()).is_err());
    }

    #[test]
    fn repository_state_keeps_native_path_separate_from_exact_booleans() {
        for bare in [false, true] {
            for shallow in [false, true] {
                let state = parse_repository_state(
                    format!("{bare}\n{shallow}\nrepository\ntrue\nHEAD\n").into_bytes(),
                )
                .unwrap();
                assert_eq!(state.is_bare, bare);
                assert_eq!(state.is_shallow, shallow);
                assert_eq!(state.head_path, PathBuf::from("repository\ntrue\nHEAD"));
            }
        }
        for malformed in [
            b"".as_slice(),
            b"false\n",
            b"false\nfalse\n",
            b"false\nfalse\nHEAD",
            b"FALSE\nfalse\nHEAD\n",
            b"false \nfalse\nHEAD\n",
            b"false\n0\nHEAD\n",
            b"false\n\xff\nHEAD\n",
        ] {
            assert!(parse_repository_state(malformed.to_vec()).is_err());
        }
    }

    #[cfg(windows)]
    #[test]
    fn repository_state_accepts_windows_line_endings() {
        let state =
            parse_repository_state(b"true\r\nfalse\r\nC:\\repo\\HEAD\r\n".to_vec()).unwrap();
        assert!(state.is_bare);
        assert!(!state.is_shallow);
        assert_eq!(state.head_path, PathBuf::from(r"C:\repo\HEAD"));
    }

    #[cfg(unix)]
    #[test]
    fn repository_state_preserves_non_utf8_path_bytes() {
        use std::os::unix::ffi::OsStrExt;
        let state =
            parse_repository_state(b"false\nfalse\nrepository\xff\nHEAD\n".to_vec()).unwrap();
        assert_eq!(
            state.head_path.as_os_str().as_bytes(),
            b"repository\xff\nHEAD"
        );
    }

    #[test]
    fn signing_hints_keep_the_last_record_and_never_split_multiline_values() {
        let hints = SigningHints::parse(
            b"user.name\nold\0user.name\nAda Lovelace\0user.signingkey\nkey\0user.signingkey\0user.email\nbroken\nuser.name\nspoof\0gpg.format\nssh\0",
        );
        assert_eq!(hints.name, "Ada Lovelace");
        assert_eq!(hints.format, "ssh");
        assert!(hints.email.is_empty());
        assert!(hints.signing_key.is_empty());
        for invalid in [
            b"user.name\ninvalid\xff\0".as_slice(),
            b"user.name\ntruncated",
        ] {
            assert!(SigningHints::parse(invalid).name.is_empty());
        }
        let limit = "x".repeat(16_384);
        let data = format!("user.email\n{limit}\0user.name\n{limit}x\0");
        let hints = SigningHints::parse(data.as_bytes());
        assert_eq!(hints.email, limit);
        assert!(hints.name.is_empty());
    }

    #[test]
    fn null_config_values_preserve_spaces() {
        assert_eq!(
            parse_null_config_value(b"C:\\Program Files\\gpg.exe\0".to_vec(), "gpg.program")
                .unwrap(),
            OsString::from("C:\\Program Files\\gpg.exe")
        );
    }

    #[test]
    fn signature_parser_accepts_good_sha1_and_unknown_trust_sha256() {
        assert_eq!(
            parse_signature_verification(&signature_output(b'G', SHA1_FINGERPRINT, b"\n")).unwrap(),
            Some(SHA1_FINGERPRINT.as_bytes())
        );
        assert_eq!(
            parse_signature_verification(&signature_output(b'U', SHA256_FINGERPRINT, b"\n"))
                .unwrap(),
            Some(SHA256_FINGERPRINT.as_bytes())
        );
    }

    #[test]
    fn signature_parser_accepts_crlf_output() {
        assert_eq!(
            parse_signature_verification(&signature_output(b'G', SHA1_FINGERPRINT, b"\r\n"))
                .unwrap(),
            Some(SHA1_FINGERPRINT.as_bytes())
        );
    }

    #[test]
    fn signature_parser_rejects_all_nonacceptable_git_statuses() {
        for status in *b"BENXYR" {
            assert_eq!(
                parse_signature_verification(&signature_output(status, SHA1_FINGERPRINT, b"\n"))
                    .unwrap(),
                None,
                "status {} should not be accepted",
                char::from(status)
            );
        }
        for status in *b"BEN" {
            assert_eq!(
                parse_signature_verification(&signature_output(status, "", b"\n")).unwrap(),
                None
            );
            assert_eq!(
                parse_signature_verification(&signature_output(status, "not-a-fingerprint", b"\n"))
                    .unwrap(),
                None
            );
        }
    }

    #[test]
    fn signature_parser_rejects_malformed_machine_output() {
        let short_fingerprint = "a".repeat(39);
        let non_hex_fingerprint = "z".repeat(40);
        let cases = [
            Vec::new(),
            b"\n".to_vec(),
            b"\0\n".to_vec(),
            b"G\0fingerprint".to_vec(),
            format!("G{SHA1_FINGERPRINT}\n").into_bytes(),
            format!("GG\0{SHA1_FINGERPRINT}\n").into_bytes(),
            format!("G\0{SHA1_FINGERPRINT}\0\n").into_bytes(),
            format!("G\0{SHA1_FINGERPRINT}\nextra\n").into_bytes(),
            format!("G\0{SHA1_FINGERPRINT}\rjunk\n").into_bytes(),
            b"G\0\n".to_vec(),
            signature_output(b'G', &short_fingerprint, b"\n"),
            signature_output(b'G', &non_hex_fingerprint, b"\n"),
            signature_output(b'Q', SHA1_FINGERPRINT, b"\n"),
        ];
        for output in cases {
            assert!(
                parse_signature_verification(&output).is_err(),
                "malformed signature output should fail closed"
            );
        }
    }
}
