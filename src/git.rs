use std::env;
use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};
use std::process::{Command, Output};

use crate::profile::{CONFIG_KEY, Profile};

#[derive(Clone, Debug)]
pub struct Git {
    program: OsString,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum CommitKind {
    Standard,
    CommitTree,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum PersistedSigningSource {
    None,
    Sequencer,
    Rebase,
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

    pub fn proxy(&self, args: &[OsString]) -> Result<i32, String> {
        let Some(command_index) = locate_command(args)? else {
            return self.run_passthrough(args);
        };
        let Some(kind) = commit_kind(&args[command_index]) else {
            return self.run_passthrough(args);
        };
        if is_recovery_only(&args[command_index], &args[command_index + 1..]) {
            return self.run_passthrough(args);
        }

        let prefix = &args[..command_index];
        let Some(profile) = self.load_profile(prefix)? else {
            return self.run_passthrough(args);
        };
        let inherited_identity = self.command_identity_config(prefix)?;
        let (committer_name, committer_email) =
            self.resolve_committer(prefix, &profile, &inherited_identity)?;
        let matches = committer_name == profile.name && committer_email == profile.email;
        if !matches && self.persisted_signing_requested(prefix, &args[command_index])? {
            return Err(
                "refusing this nonmatching continuation because Git persisted a signing \
                 request for the operation; continue with the matching committer or abort \
                 and restart the operation"
                    .to_owned(),
            );
        }
        let policy_args = build_policy_args(
            args,
            command_index,
            kind,
            &profile,
            &inherited_identity,
            matches,
        )?;

        self.run_passthrough(&policy_args)
    }

    pub fn require_repository(&self) -> Result<(), String> {
        let output =
            self.capture_os(&[OsString::from("rev-parse"), OsString::from("--git-dir")])?;
        if output.status.success() {
            return Ok(());
        }
        Err(format!(
            "setup must run inside a Git repository{}",
            format_stderr(&output)
        ))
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

    pub fn global_config_value(&self, key: &str) -> Result<Option<OsString>, String> {
        let output = self.capture_os(&[
            OsString::from("config"),
            OsString::from("--includes"),
            OsString::from("--global"),
            OsString::from("--null"),
            OsString::from("--get"),
            OsString::from(key),
        ])?;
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
        let output = self.capture_os(&[OsString::from("--exec-path")])?;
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

    pub fn capture_os(&self, args: &[OsString]) -> Result<Output, String> {
        Command::new(&self.program)
            .args(args)
            .output()
            .map_err(|error| format!("could not run {}: {error}", self.program.to_string_lossy()))
    }

    fn capture_os_c_locale(&self, args: &[OsString]) -> Result<Output, String> {
        Command::new(&self.program)
            .args(args)
            .env("LC_ALL", "C")
            .env("LANG", "C")
            .output()
            .map_err(|error| format!("could not run {}: {error}", self.program.to_string_lossy()))
    }

    fn run_passthrough(&self, args: &[OsString]) -> Result<i32, String> {
        let status = Command::new(&self.program)
            .args(args)
            .status()
            .map_err(|error| {
                format!("could not run {}: {error}", self.program.to_string_lossy())
            })?;
        Ok(status_code(status))
    }

    fn load_profile(&self, prefix: &[OsString]) -> Result<Option<Profile>, String> {
        let mut args = prefix.to_vec();
        args.extend([
            OsString::from("config"),
            OsString::from("--local"),
            OsString::from("--get-all"),
            OsString::from(CONFIG_KEY),
        ]);
        let output = self.capture_os_c_locale(&args)?;

        if output.status.code() == Some(1) && output.stdout.is_empty() {
            return Ok(None);
        }
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            if stderr.contains("--local can only be used inside a git repository")
                || stderr.contains("not in a git directory")
            {
                return Ok(None);
            }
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

        Profile::decode(values[0]).map(Some)
    }

    fn resolve_committer(
        &self,
        prefix: &[OsString],
        profile: &Profile,
        inherited_identity: &[(String, OsString)],
    ) -> Result<(String, String), String> {
        let mut args = Vec::new();
        push_identity_defaults(&mut args, profile, inherited_identity);
        args.extend_from_slice(prefix);
        args.extend([OsString::from("var"), OsString::from("GIT_COMMITTER_IDENT")]);

        let output = self.capture_os(&args)?;
        if !output.status.success() {
            return Err(format!(
                "could not resolve the effective committer identity{}",
                format_stderr(&output)
            ));
        }
        let text = String::from_utf8(output.stdout)
            .map_err(|_| "effective Git committer identity is not valid UTF-8".to_owned())?;
        parse_ident(&text)
    }

    fn command_identity_config(
        &self,
        prefix: &[OsString],
    ) -> Result<Vec<(String, OsString)>, String> {
        let mut args = prefix.to_vec();
        args.extend([
            OsString::from("config"),
            OsString::from("--show-origin"),
            OsString::from("--null"),
            OsString::from("--get-regexp"),
            OsString::from(r"^user\.(name|email)$"),
        ]);
        let output = self.capture_os_c_locale(&args)?;
        if output.status.code() == Some(1) && output.stdout.is_empty() {
            return Ok(Vec::new());
        }
        if !output.status.success() {
            return Err(format!(
                "could not inspect command-scoped Git identity configuration{}",
                format_stderr(&output)
            ));
        }
        parse_command_identity(&output.stdout)
    }

    fn persisted_signing_requested(
        &self,
        prefix: &[OsString],
        command: &OsStr,
    ) -> Result<bool, String> {
        let source = persisted_signing_source(command);
        if source == PersistedSigningSource::None {
            return Ok(false);
        }

        let mut args = prefix.to_vec();
        args.extend([
            OsString::from("rev-parse"),
            OsString::from("--absolute-git-dir"),
        ]);
        let output = self.capture_os(&args)?;
        if !output.status.success() {
            return Err(format!(
                "could not inspect the repository operation state{}",
                format_stderr(&output)
            ));
        }
        let git_dir = path_from_output(output.stdout)?;

        match source {
            PersistedSigningSource::None => Ok(false),
            PersistedSigningSource::Sequencer => {
                self.sequencer_signing_requested(&git_dir.join("sequencer").join("opts"))
            }
            PersistedSigningSource::Rebase => {
                signing_state_file_exists(&git_dir.join("rebase-merge").join("gpg_sign_opt"))
                    .and_then(|merge_backend| {
                        if merge_backend {
                            Ok(true)
                        } else {
                            signing_state_file_exists(
                                &git_dir.join("rebase-apply").join("gpg_sign_opt"),
                            )
                        }
                    })
            }
        }
    }

    fn sequencer_signing_requested(&self, options: &Path) -> Result<bool, String> {
        if !signing_state_file_exists(options)? {
            return Ok(false);
        }

        let no_commit = self.capture_os(&[
            OsString::from("config"),
            OsString::from("--no-includes"),
            OsString::from("--file"),
            options.as_os_str().to_owned(),
            OsString::from("--type=bool"),
            OsString::from("--get"),
            OsString::from("options.no-commit"),
        ])?;
        if no_commit.status.success() {
            match String::from_utf8(no_commit.stdout)
                .map_err(|_| "Git's persisted no-commit policy is not valid UTF-8".to_owned())?
                .trim()
            {
                "true" => return Ok(false),
                "false" => {}
                _ => {
                    return Err("Git returned a malformed persisted no-commit policy".to_owned());
                }
            }
        } else if no_commit.status.code() != Some(1) {
            return Err(format!(
                "could not inspect Git's persisted no-commit policy{}",
                format_stderr(&no_commit)
            ));
        }

        let output = self.capture_os(&[
            OsString::from("config"),
            OsString::from("--no-includes"),
            OsString::from("--file"),
            options.as_os_str().to_owned(),
            OsString::from("--get"),
            OsString::from("options.gpg-sign"),
        ])?;
        if output.status.success() {
            return Ok(true);
        }
        if output.status.code() == Some(1) {
            return Ok(false);
        }
        Err(format!(
            "could not inspect Git's persisted sequencer signing policy{}",
            format_stderr(&output)
        ))
    }
}

fn build_policy_args(
    original: &[OsString],
    command_index: usize,
    kind: CommitKind,
    profile: &Profile,
    inherited_identity: &[(String, OsString)],
    matches: bool,
) -> Result<Vec<OsString>, String> {
    let mut args = Vec::new();

    // These are defaults. Explicit Git -c options in the user's global prefix,
    // and GIT_COMMITTER_* environment variables, may intentionally override them.
    push_identity_defaults(&mut args, profile, inherited_identity);
    args.extend_from_slice(&original[..command_index]);

    // These policy settings come after user global options so callers cannot
    // accidentally replace the selected key or signing decision.
    if matches {
        push_config(&mut args, "gpg.format", OsStr::new("openpgp"));
        push_config(&mut args, "gpg.program", profile.gpg_program.as_os_str());
        push_config(
            &mut args,
            "gpg.openpgp.program",
            profile.gpg_program.as_os_str(),
        );
        push_config(
            &mut args,
            "user.signingKey",
            OsStr::new(&profile.fingerprint),
        );
        push_config(&mut args, "commit.gpgSign", OsStr::new("true"));
    } else {
        push_config(&mut args, "commit.gpgSign", OsStr::new("false"));
    }

    args.push(original[command_index].clone());
    if matches && kind == CommitKind::CommitTree {
        args.push(OsString::from(format!(
            "--gpg-sign={}",
            profile.fingerprint
        )));
    }
    validate_no_signing_overrides(&original[command_index], &original[command_index + 1..])?;
    args.extend_from_slice(&original[command_index + 1..]);
    Ok(args)
}

fn push_identity_defaults(
    args: &mut Vec<OsString>,
    profile: &Profile,
    inherited_identity: &[(String, OsString)],
) {
    push_config(args, "user.name", OsStr::new(&profile.name));
    push_config(args, "user.email", OsStr::new(&profile.email));
    for (key, value) in inherited_identity {
        push_config(args, key, value);
    }
}

fn push_config(args: &mut Vec<OsString>, key: &str, value: &OsStr) {
    args.push(OsString::from("-c"));
    let mut setting = OsString::from(key);
    setting.push("=");
    setting.push(value);
    args.push(setting);
}

fn locate_command(args: &[OsString]) -> Result<Option<usize>, String> {
    let mut index = 0;
    while index < args.len() {
        let rendered = args[index].to_string_lossy();
        let argument = rendered.as_ref();

        if matches!(
            argument,
            "-v" | "--version"
                | "-h"
                | "--help"
                | "--list-cmds"
                | "--exec-path"
                | "--html-path"
                | "--man-path"
                | "--info-path"
        ) {
            return Ok(None);
        }

        if matches!(
            argument,
            "-C" | "-c"
                | "--git-dir"
                | "--work-tree"
                | "--namespace"
                | "--config-env"
                | "--super-prefix"
                | "--attr-source"
        ) {
            if index + 1 >= args.len() {
                return Err(format!("Git global option {argument} requires a value"));
            }
            index += 2;
            continue;
        }

        if argument.starts_with("--list-cmds=")
            || (argument.starts_with("-C") && argument.len() > 2)
            || [
                "--git-dir=",
                "--work-tree=",
                "--namespace=",
                "--config-env=",
                "--super-prefix=",
                "--exec-path=",
                "--attr-source=",
            ]
            .iter()
            .any(|prefix| argument.starts_with(prefix))
            || matches!(
                argument,
                "-p" | "--paginate"
                    | "-P"
                    | "--no-pager"
                    | "--bare"
                    | "--no-replace-objects"
                    | "--literal-pathspecs"
                    | "--glob-pathspecs"
                    | "--noglob-pathspecs"
                    | "--icase-pathspecs"
                    | "--no-optional-locks"
                    | "--no-advice"
                    | "--no-lazy-fetch"
            )
        {
            index += 1;
            continue;
        }

        if argument.starts_with('-') {
            return Err(format!(
                "unsupported Git global option before the subcommand: {argument}"
            ));
        }
        return Ok(Some(index));
    }
    Ok(None)
}

fn commit_kind(command: &OsStr) -> Option<CommitKind> {
    match command.to_str()? {
        "commit" | "merge" | "pull" | "cherry-pick" | "revert" | "rebase" | "am" => {
            Some(CommitKind::Standard)
        }
        "commit-tree" => Some(CommitKind::CommitTree),
        _ => None,
    }
}

fn is_recovery_only(command: &OsStr, args: &[OsString]) -> bool {
    let Some(command) = command.to_str() else {
        return false;
    };
    if !matches!(
        command,
        "merge" | "cherry-pick" | "revert" | "rebase" | "am"
    ) {
        return false;
    }

    if args.len() != 1 {
        return false;
    }
    matches!(
        args[0].to_str(),
        Some("--abort" | "--quit" | "--edit-todo" | "--show-current-patch")
    ) || args[0]
        .to_str()
        .is_some_and(|arg| arg.starts_with("--show-current-patch="))
}

fn persisted_signing_source(command: &OsStr) -> PersistedSigningSource {
    match command.to_str() {
        Some("cherry-pick" | "revert") => PersistedSigningSource::Sequencer,
        Some("rebase") => PersistedSigningSource::Rebase,
        _ => PersistedSigningSource::None,
    }
}

fn signing_state_file_exists(path: &Path) -> Result<bool, String> {
    path.try_exists().map_err(|error| {
        format!(
            "could not inspect Git's persisted signing state at {}: {error}",
            path.display()
        )
    })
}

fn validate_no_signing_overrides(command: &OsStr, args: &[OsString]) -> Result<(), String> {
    let command = command
        .to_str()
        .ok_or_else(|| "Git subcommand is not valid Unicode".to_owned())?;
    let mut index = 0;

    while index < args.len() {
        let rendered = args[index].to_string_lossy();
        let text = rendered.as_ref();
        if text == "--" {
            break;
        }

        if text.starts_with("--") {
            let option = text.split_once('=').map_or(text, |(option, _)| option);
            if is_signing_long_option(option) {
                return Err(format!(
                    "signing option {text:?} is controlled by the repository profile"
                ));
            }
            let has_attached_value = text.contains('=');
            if !has_attached_value && long_option_takes_value(command, option) {
                index += 2;
            } else {
                index += 1;
            }
            continue;
        }

        if text.starts_with('-') && text.len() > 1 {
            let cluster = &text[1..];
            let mut consumes_next = false;
            for (offset, option) in cluster.char_indices() {
                if option == 'S' {
                    return Err(format!(
                        "signing option {text:?} is controlled by the repository profile"
                    ));
                }
                if short_option_takes_value(command, option) {
                    consumes_next = offset + option.len_utf8() == cluster.len();
                    break;
                }
            }
            index += if consumes_next { 2 } else { 1 };
            continue;
        }

        index += 1;
    }
    Ok(())
}

fn is_signing_long_option(option: &str) -> bool {
    ["--gpg-sign", "--no-gpg-sign"]
        .iter()
        .any(|canonical| option.len() >= 3 && canonical.starts_with(option))
}

fn long_option_takes_value(command: &str, option: &str) -> bool {
    let candidates: &[&str] = match command {
        "commit" => &[
            "--message",
            "--file",
            "--reuse-message",
            "--reedit-message",
            "--fixup",
            "--squash",
            "--template",
            "--author",
            "--date",
            "--cleanup",
            "--pathspec-from-file",
            "--trailer",
        ],
        "merge" => &[
            "--message",
            "--file",
            "--strategy",
            "--strategy-option",
            "--cleanup",
            "--into-name",
        ],
        "pull" => &[
            "--strategy",
            "--strategy-option",
            "--depth",
            "--deepen",
            "--shallow-since",
            "--shallow-exclude",
            "--refmap",
            "--server-option",
            "--negotiation-tip",
            "--upload-pack",
        ],
        "cherry-pick" | "revert" => &[
            "--mainline",
            "--cleanup",
            "--strategy",
            "--strategy-option",
            "--empty",
        ],
        "rebase" => &[
            "--onto",
            "--exec",
            "--strategy",
            "--strategy-option",
            "--empty",
            "--whitespace",
        ],
        "am" => &[
            "--whitespace",
            "--directory",
            "--exclude",
            "--include",
            "--patch-format",
            "--quoted-cr",
            "--resolvemsg",
            "--empty",
        ],
        "commit-tree" => &[],
        _ => &[],
    };
    candidates
        .iter()
        .any(|canonical| option.len() >= 3 && canonical.starts_with(option))
}

fn short_option_takes_value(command: &str, option: char) -> bool {
    match command {
        "commit" => matches!(option, 'm' | 'F' | 'C' | 'c' | 't'),
        "merge" => matches!(option, 'm' | 'F' | 's' | 'X'),
        "pull" => matches!(option, 's' | 'X' | 'o'),
        "cherry-pick" | "revert" => matches!(option, 'm' | 'X'),
        "rebase" => matches!(option, 'C' | 's' | 'X' | 'x'),
        "am" => matches!(option, 'C' | 'p'),
        "commit-tree" => matches!(option, 'p' | 'm' | 'F'),
        _ => false,
    }
}

fn parse_ident(text: &str) -> Result<(String, String), String> {
    let text = text.trim_end_matches(['\r', '\n']);
    let close = text
        .rfind("> ")
        .ok_or_else(|| "Git returned a malformed committer identity".to_owned())?;
    let open = text[..close]
        .rfind('<')
        .ok_or_else(|| "Git returned a malformed committer identity".to_owned())?;
    let suffix = &text[close + 2..];
    if suffix.split_whitespace().count() < 2 {
        return Err("Git returned a malformed committer identity".to_owned());
    }

    let name = text[..open].strip_suffix(' ').unwrap_or(&text[..open]);
    let email = &text[open + 1..close];
    if name.is_empty() || email.is_empty() {
        return Err("Git returned an empty committer identity".to_owned());
    }
    Ok((name.to_owned(), email.to_owned()))
}

fn parse_command_identity(output: &[u8]) -> Result<Vec<(String, OsString)>, String> {
    let fields: Vec<_> = output.split(|byte| *byte == 0).collect();
    let fields = fields.strip_suffix(&[&[][..]]).unwrap_or(fields.as_slice());
    if fields.len() % 2 != 0 {
        return Err("Git returned malformed command-scoped configuration".to_owned());
    }

    let mut identity = Vec::new();
    for pair in fields.chunks_exact(2) {
        if pair[0] != b"command line:" {
            continue;
        }
        let Some(separator) = pair[1].iter().position(|byte| *byte == b'\n') else {
            return Err("Git returned malformed command-scoped configuration".to_owned());
        };
        let key = std::str::from_utf8(&pair[1][..separator])
            .map_err(|_| "Git returned a non-UTF-8 configuration key".to_owned())?;
        if key.eq_ignore_ascii_case("user.name") || key.eq_ignore_ascii_case("user.email") {
            identity.push((
                key.to_owned(),
                os_string_from_bytes(&pair[1][separator + 1..])?,
            ));
        }
    }
    Ok(identity)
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
        .map_err(|_| "Git returned a non-UTF-8 configuration value".to_owned())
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

fn prevent_recursion(program: &OsStr) -> Result<(), String> {
    let current = env::current_exe().ok();
    let configured = Path::new(program);

    if let Some(current) = &current {
        let resolved = resolve_executable(program);
        if resolved
            .as_deref()
            .and_then(|path| std::fs::canonicalize(path).ok())
            == std::fs::canonicalize(current).ok()
        {
            return Err("GIT_AUTOPEN_GIT resolves to git-autopen itself".to_owned());
        }
    }

    if current
        .as_deref()
        .and_then(Path::file_stem)
        .zip(configured.file_stem())
        .is_some_and(|(current, candidate)| {
            current
                .to_string_lossy()
                .eq_ignore_ascii_case(&candidate.to_string_lossy())
        })
    {
        return Err("GIT_AUTOPEN_GIT names git-autopen itself".to_owned());
    }

    if program == "git"
        && current
            .as_deref()
            .and_then(Path::file_stem)
            .is_some_and(|stem| stem.to_string_lossy().eq_ignore_ascii_case("git"))
    {
        return Err(
            "git-autopen appears to be named `git`; set GIT_AUTOPEN_GIT to the real Git executable"
                .to_owned(),
        );
    }
    Ok(())
}

fn resolve_executable(program: &OsStr) -> Option<PathBuf> {
    let candidate = Path::new(program);
    if candidate.components().count() > 1 {
        return candidate.is_file().then(|| candidate.to_path_buf());
    }

    let path = env::var_os("PATH")?;
    for directory in env::split_paths(&path) {
        let direct = directory.join(candidate);
        if direct.is_file() {
            return Some(direct);
        }

        #[cfg(windows)]
        if candidate.extension().is_none() {
            let extensions =
                env::var_os("PATHEXT").unwrap_or_else(|| OsString::from(".COM;.EXE;.BAT;.CMD"));
            for extension in extensions.to_string_lossy().split(';') {
                if extension.is_empty() {
                    continue;
                }
                let mut name = program.to_os_string();
                name.push(extension);
                let with_extension = directory.join(name);
                if with_extension.is_file() {
                    return Some(with_extension);
                }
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

fn status_code(status: std::process::ExitStatus) -> i32 {
    if let Some(code) = status.code() {
        return code;
    }

    #[cfg(unix)]
    {
        use std::os::unix::process::ExitStatusExt;
        status.signal().map_or(1, |signal| 128 + signal)
    }

    #[cfg(not(unix))]
    {
        1
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn os(value: &str) -> OsString {
        OsString::from(value)
    }

    #[cfg(unix)]
    fn raw(bytes: &[u8]) -> OsString {
        use std::os::unix::ffi::OsStringExt;
        OsString::from_vec(bytes.to_vec())
    }

    fn profile() -> Profile {
        Profile {
            name: "Autopen Test".to_owned(),
            email: "autopen@example.test".to_owned(),
            fingerprint: "0123456789012345678901234567890123456789".to_owned(),
            gpg_program: PathBuf::from("gpg"),
        }
    }

    #[test]
    fn locates_commands_after_repeated_global_options() {
        let args = vec![
            os("-C"),
            os("repo"),
            os("-c"),
            os("user.name=Override"),
            os("--no-pager"),
            os("commit"),
            os("-m"),
            os("message"),
        ];
        assert_eq!(locate_command(&args).unwrap(), Some(5));
    }

    #[test]
    fn attached_c_directory_is_a_global_option() {
        let args = vec![os("-Crepo"), os("merge"), os("topic")];
        assert_eq!(locate_command(&args).unwrap(), Some(1));
    }

    #[cfg(unix)]
    #[test]
    fn non_utf8_attached_global_paths_are_preserved() {
        assert_eq!(
            locate_command(&[raw(b"-Crepo\xff"), os("commit")]).unwrap(),
            Some(1)
        );
        assert_eq!(
            locate_command(&[raw(b"--git-dir=repo\xff"), os("commit")]).unwrap(),
            Some(1)
        );
    }

    #[test]
    fn terminal_and_unknown_global_options_are_not_misclassified() {
        assert_eq!(locate_command(&[os("--version")]).unwrap(), None);
        assert_eq!(locate_command(&[os("--list-cmds=main")]).unwrap(), None);
        assert!(locate_command(&[os("--unknown"), os("commit")]).is_err());
        assert!(locate_command(&[os("-C")]).is_err());
    }

    #[test]
    fn attr_source_global_option_preserves_policy_routing() {
        assert_eq!(
            locate_command(&[os("--attr-source=HEAD"), os("commit")]).unwrap(),
            Some(1)
        );
        assert_eq!(
            locate_command(&[os("--attr-source"), os("HEAD"), os("commit")]).unwrap(),
            Some(2)
        );
    }

    #[test]
    fn recognizes_supported_commit_writers() {
        for command in [
            "commit",
            "merge",
            "pull",
            "cherry-pick",
            "revert",
            "rebase",
            "am",
        ] {
            assert_eq!(commit_kind(OsStr::new(command)), Some(CommitKind::Standard));
        }
        assert_eq!(
            commit_kind(OsStr::new("commit-tree")),
            Some(CommitKind::CommitTree)
        );
        assert_eq!(commit_kind(OsStr::new("stash")), None);
    }

    #[test]
    fn recovery_operations_bypass_policy_preflights() {
        assert!(is_recovery_only(OsStr::new("rebase"), &[os("--abort")]));
        assert!(is_recovery_only(
            OsStr::new("am"),
            &[os("--show-current-patch")]
        ));
        assert!(!is_recovery_only(
            OsStr::new("cherry-pick"),
            &[os("--continue")]
        ));
        assert!(!is_recovery_only(
            OsStr::new("merge"),
            &[os("-m"), os("--abort"), os("topic")]
        ));
    }

    #[test]
    fn persisted_signing_sources_are_command_specific() {
        assert_eq!(
            persisted_signing_source(OsStr::new("cherry-pick")),
            PersistedSigningSource::Sequencer
        );
        assert_eq!(
            persisted_signing_source(OsStr::new("revert")),
            PersistedSigningSource::Sequencer
        );
        assert_eq!(
            persisted_signing_source(OsStr::new("rebase")),
            PersistedSigningSource::Rebase
        );
        for command in ["commit", "merge", "pull", "am", "commit-tree"] {
            assert_eq!(
                persisted_signing_source(OsStr::new(command)),
                PersistedSigningSource::None
            );
        }
    }

    #[test]
    fn rejects_canonical_and_abbreviated_signing_controls() {
        for option in [
            "--gpg-sign=OTHER",
            "--gpg=OTHER",
            "--no-gpg-sign",
            "--no-gpg",
            "-SOTHER",
            "-qSOTHER",
        ] {
            assert!(
                validate_no_signing_overrides(OsStr::new("commit"), &[os(option)]).is_err(),
                "{option} should be rejected"
            );
        }

        for (command, args) in [
            (
                "commit",
                vec![os("--untracked-files"), os("--gpg-sign=OTHER")],
            ),
            ("pull", vec![os("--jobs"), os("--no-gpg-sign")]),
            ("pull", vec![os("-j"), os("-SOTHER")]),
            ("pull", vec![os("-m"), os("-SOTHER")]),
            ("pull", vec![os("-F"), os("--no-gpg-sign")]),
        ] {
            assert!(
                validate_no_signing_overrides(OsStr::new(command), &args).is_err(),
                "{command} optional argument must not conceal a signing option"
            );
        }
    }

    #[test]
    fn signing_like_message_values_are_not_misclassified() {
        for args in [
            vec![os("-m"), os("-S")],
            vec![os("-mSUBJECT")],
            vec![os("--message"), os("--no-gpg-sign")],
            vec![os("--message=--gpg-sign")],
            vec![os("-F-S")],
            vec![os("--"), os("--no-gpg-sign")],
        ] {
            validate_no_signing_overrides(OsStr::new("commit"), &args).unwrap();
        }
        validate_no_signing_overrides(OsStr::new("am"), &[os("--resolvemsg"), os("--no-gpg-sign")])
            .unwrap();
        validate_no_signing_overrides(OsStr::new("pull"), &[os("-o"), os("-S")]).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn non_utf8_signing_controls_fail_closed_but_values_are_allowed() {
        assert!(validate_no_signing_overrides(OsStr::new("commit"), &[raw(b"-SKEY\xff")]).is_err());
        assert!(
            validate_no_signing_overrides(OsStr::new("commit"), &[raw(b"--gpg-sign=KEY\xff")])
                .is_err()
        );
        validate_no_signing_overrides(OsStr::new("commit"), &[raw(b"-mmessage\xff")]).unwrap();
        validate_no_signing_overrides(OsStr::new("commit"), &[os("-m"), raw(b"-Smessage\xff")])
            .unwrap();
    }

    #[test]
    fn parses_git_committer_ident() {
        assert_eq!(
            parse_ident("Autopen Test <autopen@example.test> 1785312000 -0700\n").unwrap(),
            ("Autopen Test".to_owned(), "autopen@example.test".to_owned())
        );
    }

    #[test]
    fn rejects_malformed_committer_ident() {
        assert!(parse_ident("not an ident").is_err());
        assert!(parse_ident("Name <mail> missing-timezone").is_err());
    }

    #[test]
    fn extracts_only_command_scoped_identity_configuration() {
        let output = b"file:C:/global.gitconfig\0user.name\nGlobal User\0\
                       command line:\0user.name\nDifferent Committer\0\
                       command line:\0user.email\ndifferent@example.test\0";
        assert_eq!(
            parse_command_identity(output).unwrap(),
            [
                ("user.name".to_owned(), os("Different Committer")),
                ("user.email".to_owned(), os("different@example.test")),
            ]
        );
        assert!(parse_command_identity(b"command line:\0missing-newline\0").is_err());
    }

    #[test]
    fn parses_null_terminated_global_configuration() {
        assert_eq!(
            parse_null_config_value(b"C:/Tools/gpg.exe\0".to_vec(), "gpg.program").unwrap(),
            os("C:/Tools/gpg.exe")
        );
        assert!(parse_null_config_value(b"missing terminator".to_vec(), "gpg.program").is_err());
        assert!(parse_null_config_value(b"one\0two\0".to_vec(), "gpg.program").is_err());
    }

    #[test]
    fn repository_path_parser_removes_only_gits_output_terminator() {
        assert_eq!(
            path_from_output(b"repository\n".to_vec()).unwrap(),
            PathBuf::from("repository")
        );
        assert_eq!(
            path_from_output(b"repository\n\n".to_vec()).unwrap(),
            PathBuf::from("repository\n")
        );
        #[cfg(windows)]
        assert_eq!(
            path_from_output(b"repository\r\n".to_vec()).unwrap(),
            PathBuf::from("repository")
        );
        #[cfg(unix)]
        assert_eq!(
            path_from_output(b"repository\r\n".to_vec()).unwrap(),
            PathBuf::from("repository\r")
        );
        assert!(path_from_output(b"repository".to_vec()).is_err());
        assert!(path_from_output(b"\n".to_vec()).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn global_configuration_preserves_non_utf8_bytes_on_unix() {
        use std::os::unix::ffi::OsStrExt;

        let value = parse_null_config_value(b"/tmp/gpg\xff\0".to_vec(), "gpg.program").unwrap();
        assert_eq!(value.as_os_str().as_bytes(), b"/tmp/gpg\xff");
    }

    #[test]
    fn policy_defaults_precede_user_globals_and_protected_config_follows() {
        let original = vec![
            os("-c"),
            os("user.name=Other"),
            os("commit"),
            os("--allow-empty"),
        ];
        let built =
            build_policy_args(&original, 2, CommitKind::Standard, &profile(), &[], true).unwrap();
        let rendered: Vec<_> = built
            .iter()
            .map(|value| value.to_string_lossy().into_owned())
            .collect();

        assert_eq!(
            &rendered[..4],
            [
                "-c",
                "user.name=Autopen Test",
                "-c",
                "user.email=autopen@example.test"
            ]
        );
        let user_override = rendered
            .iter()
            .position(|arg| arg == "user.name=Other")
            .unwrap();
        let protected = rendered
            .iter()
            .position(|arg| arg == "commit.gpgSign=true")
            .unwrap();
        assert!(
            rendered.iter().any(|arg| arg == "gpg.program=gpg"),
            "legacy Git versions must receive the protected generic program"
        );
        let command = rendered.iter().position(|arg| arg == "commit").unwrap();
        assert!(user_override < protected && protected < command);
    }

    #[test]
    fn commit_tree_gets_an_explicit_signature_option() {
        let original = vec![os("commit-tree"), os("TREE"), os("-m"), os("message")];
        let built =
            build_policy_args(&original, 0, CommitKind::CommitTree, &profile(), &[], true).unwrap();
        let rendered: Vec<_> = built
            .iter()
            .map(|value| value.to_string_lossy().into_owned())
            .collect();
        let command = rendered
            .iter()
            .position(|arg| arg == "commit-tree")
            .unwrap();
        assert_eq!(
            rendered[command + 1],
            "--gpg-sign=0123456789012345678901234567890123456789"
        );
    }
}
