use std::env;
use std::ffi::{OsStr, OsString};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Output, Stdio};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::profile::{CONFIG_KEY, Profile};

#[derive(Clone, Debug)]
pub struct Git {
    program: OsString,
}

impl Git {
    pub fn discover() -> Result<Self, String> {
        let program = match env::var_os("GIT_AUTOPEN_GIT") {
            Some(value) if value.is_empty() => {
                return Err("GIT_AUTOPEN_GIT is set but empty".to_owned());
            }
            Some(value) => value,
            None => OsString::from("git"),
        };
        prevent_recursion(&program)?;
        Ok(Self { program })
    }

    pub fn program(&self) -> &OsStr {
        &self.program
    }

    pub fn require_repository(&self) -> Result<(), String> {
        let output = self.capture(&["rev-parse", "--git-dir"])?;
        if output.status.success() {
            Ok(())
        } else {
            Err(format!(
                "this command must run inside a Git repository{}",
                format_stderr(&output)
            ))
        }
    }

    pub fn store_profile(&self, profile: &Profile) -> Result<(), String> {
        let encoded = profile.encode()?;
        let output = self.capture_os(&[
            OsString::from("config"),
            OsString::from("--local"),
            OsString::from("--replace-all"),
            OsString::from(CONFIG_KEY),
            OsString::from(encoded),
        ])?;
        if output.status.success() {
            Ok(())
        } else {
            Err(format!(
                "could not store the repository profile{}",
                format_stderr(&output)
            ))
        }
    }

    pub fn load_profile(&self) -> Result<Profile, String> {
        let output = self.capture(&["config", "--local", "--get-all", CONFIG_KEY])?;
        if output.status.code() == Some(1) && output.stdout.is_empty() {
            return Err(
                "this repository is not configured; run `git autopen setup` first".to_owned(),
            );
        }
        if !output.status.success() {
            return Err(format!(
                "could not read {CONFIG_KEY}{}",
                format_stderr(&output)
            ));
        }
        let text = String::from_utf8(output.stdout)
            .map_err(|_| format!("{CONFIG_KEY} is not valid UTF-8"))?;
        let values: Vec<_> = text.lines().collect();
        if values.len() != 1 {
            return Err(format!(
                "expected exactly one {CONFIG_KEY} value, found {}",
                values.len()
            ));
        }
        Profile::decode(values[0])
    }

    pub fn global_config_value(&self, key: &str) -> Result<Option<OsString>, String> {
        let output = self.capture(&["config", "--includes", "--global", "--null", "--get", key])?;
        if output.status.success() {
            return parse_null_config_value(output.stdout, key).map(Some);
        }
        if output.status.code() == Some(1) {
            Ok(None)
        } else {
            Err(format!(
                "could not read global Git configuration {key}{}",
                format_stderr(&output)
            ))
        }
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
        self.require_repository()?;

        if self.capture_text(&["rev-parse", "--is-shallow-repository"])? == "true" {
            return Err(
                "refusing to rewrite a shallow repository; fetch the complete history first"
                    .to_owned(),
            );
        }

        let replacements = self.capture(&["replace", "-l"])?;
        if !replacements.status.success() {
            return Err(format!(
                "could not inspect replacement objects{}",
                format_stderr(&replacements)
            ));
        }
        if !replacements.stdout.is_empty() {
            return Err(
                "refusing to rewrite while git replace objects are active; remove them first"
                    .to_owned(),
            );
        }

        let grafts_output = self.capture(&["rev-parse", "--git-path", "info/grafts"])?;
        if !grafts_output.status.success() {
            return Err(format!(
                "could not inspect legacy graft state{}",
                format_stderr(&grafts_output)
            ));
        }
        let grafts = path_from_output(grafts_output.stdout)?;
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

        if self.capture_text(&["rev-parse", "--is-bare-repository"])? == "false" {
            let status = self.capture(&[
                "status",
                "--porcelain=v1",
                "--untracked-files=no",
                "--ignore-submodules=none",
            ])?;
            if !status.status.success() {
                return Err(format!(
                    "could not inspect the worktree{}",
                    format_stderr(&status)
                ));
            }
            if !status.stdout.is_empty() {
                return Err(
                    "refusing to rewrite with tracked worktree or index changes; commit or stash \
                     them first"
                        .to_owned(),
                );
            }
        }

        let branch_output = self.capture(&["symbolic-ref", "--quiet", "HEAD"])?;
        if branch_output.status.code() == Some(1) {
            return Err("refusing to rewrite a detached HEAD; check out a branch first".to_owned());
        }
        if !branch_output.status.success() {
            return Err(format!(
                "could not resolve the current branch{}",
                format_stderr(&branch_output)
            ));
        }
        let branch = parse_one_line(branch_output.stdout, "current branch")?;
        if !branch.starts_with("refs/heads/") {
            return Err(format!("HEAD points to unsupported ref {branch:?}"));
        }

        let head = self.capture(&["rev-parse", "--verify", "HEAD^{commit}"])?;
        if !head.status.success() {
            return Err(format!(
                "the current branch has no commit history{}",
                format_stderr(&head)
            ));
        }
        let head = parse_oid_output(head.stdout)?;
        Ok((branch, head))
    }

    pub fn rev_list_parent_first(&self, tip: &str) -> Result<Vec<String>, String> {
        let output = self.capture(&["rev-list", "--reverse", "--topo-order", tip])?;
        if !output.status.success() {
            return Err(format!(
                "could not enumerate commit history{}",
                format_stderr(&output)
            ));
        }
        let text = String::from_utf8(output.stdout)
            .map_err(|_| "Git returned non-UTF-8 object IDs".to_owned())?;
        let mut commits = Vec::new();
        for line in text.lines() {
            validate_oid(line)?;
            commits.push(line.to_owned());
        }
        if commits.is_empty() {
            return Err("the current branch has no commits".to_owned());
        }
        Ok(commits)
    }

    pub fn cat_file_batch(&self) -> Result<BatchCatFile, String> {
        let mut child = Command::new(&self.program)
            .args(["cat-file", "--batch"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn()
            .map_err(|error| format!("could not start git cat-file: {error}"))?;
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| "could not open git cat-file input".to_owned())?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "could not open git cat-file output".to_owned())?;
        Ok(BatchCatFile {
            child,
            stdin: Some(stdin),
            stdout: BufReader::new(stdout),
        })
    }

    pub fn signature_primary_fingerprint(
        &self,
        oid: &str,
        profile: &Profile,
    ) -> Result<Option<String>, String> {
        let mut args = Vec::new();
        push_config(&mut args, "gpg.format", OsStr::new("openpgp"));
        push_config(&mut args, "gpg.program", profile.gpg_program.as_os_str());
        push_config(
            &mut args,
            "gpg.openpgp.program",
            profile.gpg_program.as_os_str(),
        );
        args.extend([
            OsString::from("show"),
            OsString::from("--no-patch"),
            OsString::from("--format=%GP"),
            OsString::from(oid),
        ]);
        let output = self.capture_os(&args)?;
        if !output.status.success() {
            return Err(format!(
                "could not inspect the signature on commit {oid}{}",
                format_stderr(&output)
            ));
        }
        let fingerprint = String::from_utf8(output.stdout)
            .map_err(|_| "Git returned a non-UTF-8 signing fingerprint".to_owned())?;
        let fingerprint = fingerprint.trim();
        if fingerprint.is_empty() {
            Ok(None)
        } else {
            Ok(Some(fingerprint.to_ascii_uppercase()))
        }
    }

    pub fn write_commit_object(&self, content: &[u8]) -> Result<String, String> {
        let output =
            self.capture_with_input(&["hash-object", "-t", "commit", "-w", "--stdin"], content)?;
        if !output.status.success() {
            return Err(format!(
                "could not write rewritten commit object{}",
                format_stderr(&output)
            ));
        }
        parse_oid_output(output.stdout)
    }

    pub fn update_branch_with_backup(
        &self,
        branch: &str,
        old_tip: &str,
        new_tip: &str,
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
        let transaction =
            format!("create {backup} {old_tip}\nupdate {branch} {new_tip} {old_tip}\n");
        let output = self.capture_with_input(
            &[
                "update-ref",
                "-m",
                "git-autopen: sign matching history",
                "--stdin",
            ],
            transaction.as_bytes(),
        )?;
        if output.status.success() {
            Ok(backup)
        } else {
            Err(format!(
                "could not atomically update {branch} and create its backup{}",
                format_stderr(&output)
            ))
        }
    }

    pub fn capture(&self, args: &[&str]) -> Result<Output, String> {
        Command::new(&self.program)
            .args(args)
            .output()
            .map_err(|error| format!("could not run {}: {error}", self.program.to_string_lossy()))
    }

    pub fn capture_os(&self, args: &[OsString]) -> Result<Output, String> {
        Command::new(&self.program)
            .args(args)
            .output()
            .map_err(|error| format!("could not run {}: {error}", self.program.to_string_lossy()))
    }

    fn capture_text(&self, args: &[&str]) -> Result<String, String> {
        let output = self.capture(args)?;
        if !output.status.success() {
            return Err(format!("Git command failed{}", format_stderr(&output)));
        }
        parse_one_line(output.stdout, "Git output")
    }

    fn capture_with_input(&self, args: &[&str], input: &[u8]) -> Result<Output, String> {
        let mut child = Command::new(&self.program)
            .args(args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|error| {
                format!("could not run {}: {error}", self.program.to_string_lossy())
            })?;
        let write_result = child
            .stdin
            .take()
            .ok_or_else(|| "could not open Git standard input".to_owned())?
            .write_all(input);
        if let Err(error) = write_result {
            let _ = child.kill();
            let _ = child.wait();
            return Err(format!("could not send data to Git: {error}"));
        }
        child
            .wait_with_output()
            .map_err(|error| format!("could not wait for Git: {error}"))
    }
}

pub struct BatchCatFile {
    child: Child,
    stdin: Option<ChildStdin>,
    stdout: BufReader<ChildStdout>,
}

impl BatchCatFile {
    pub fn read_commit(&mut self, oid: &str) -> Result<Vec<u8>, String> {
        validate_oid(oid)?;
        let stdin = self
            .stdin
            .as_mut()
            .ok_or_else(|| "git cat-file input is closed".to_owned())?;
        stdin
            .write_all(oid.as_bytes())
            .and_then(|()| stdin.write_all(b"\n"))
            .and_then(|()| stdin.flush())
            .map_err(|error| format!("could not query git cat-file: {error}"))?;

        let mut header = Vec::new();
        self.stdout
            .read_until(b'\n', &mut header)
            .map_err(|error| format!("could not read git cat-file header: {error}"))?;
        if header.pop() != Some(b'\n') {
            return Err("git cat-file returned an unterminated header".to_owned());
        }
        if header.last() == Some(&b'\r') {
            header.pop();
        }
        let header = String::from_utf8(header)
            .map_err(|_| "git cat-file returned a non-UTF-8 header".to_owned())?;
        let fields: Vec<_> = header.split_whitespace().collect();
        if fields.len() != 3 || fields[1] != "commit" {
            return Err(format!(
                "git cat-file returned an unexpected header: {header}"
            ));
        }
        let size: usize = fields[2]
            .parse()
            .map_err(|_| format!("git cat-file returned an invalid size: {}", fields[2]))?;
        let mut content = vec![0; size];
        self.stdout
            .read_exact(&mut content)
            .map_err(|error| format!("could not read commit {oid}: {error}"))?;
        let mut separator = [0];
        self.stdout
            .read_exact(&mut separator)
            .map_err(|error| format!("could not finish reading commit {oid}: {error}"))?;
        if separator != *b"\n" {
            return Err("git cat-file returned a malformed object separator".to_owned());
        }
        Ok(content)
    }
}

impl Drop for BatchCatFile {
    fn drop(&mut self) {
        self.stdin.take();
        let _ = self.child.wait();
    }
}

fn push_config(args: &mut Vec<OsString>, key: &str, value: &OsStr) {
    let mut assignment = OsString::from(key);
    assignment.push("=");
    assignment.push(value);
    args.push(OsString::from("-c"));
    args.push(assignment);
}

fn parse_oid_output(output: Vec<u8>) -> Result<String, String> {
    let oid = parse_one_line(output, "object ID")?;
    validate_oid(&oid)?;
    Ok(oid)
}

fn validate_oid(oid: &str) -> Result<(), String> {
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
    os_string_from_bytes(&output).map(PathBuf::from)
}

fn parse_null_config_value(mut output: Vec<u8>, key: &str) -> Result<OsString, String> {
    if output.pop() != Some(0) || output.contains(&0) {
        return Err(format!(
            "global Git configuration {key} returned malformed null-delimited output"
        ));
    }
    os_string_from_bytes(&output)
        .map_err(|_| format!("global Git configuration {key} is not valid on this platform"))
}

#[cfg(unix)]
fn os_string_from_bytes(bytes: &[u8]) -> Result<OsString, String> {
    use std::os::unix::ffi::OsStringExt;
    Ok(OsString::from_vec(bytes.to_vec()))
}

#[cfg(not(unix))]
fn os_string_from_bytes(bytes: &[u8]) -> Result<OsString, String> {
    String::from_utf8(bytes.to_vec())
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

fn format_stderr(output: &Output) -> String {
    let stderr = String::from_utf8_lossy(&output.stderr);
    let stderr = stderr.trim();
    if stderr.is_empty() {
        String::new()
    } else {
        format!(": {stderr}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_sha1_and_sha256_object_ids() {
        assert!(validate_oid(&"a".repeat(40)).is_ok());
        assert!(validate_oid(&"B".repeat(64)).is_ok());
        assert!(validate_oid("deadbeef").is_err());
        assert!(validate_oid(&"z".repeat(40)).is_err());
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
    fn null_config_values_preserve_spaces() {
        assert_eq!(
            parse_null_config_value(b"C:\\Program Files\\gpg.exe\0".to_vec(), "gpg.program")
                .unwrap(),
            OsString::from("C:\\Program Files\\gpg.exe")
        );
    }
}
