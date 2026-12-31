//! Disposable repositories, isolated configuration, and ephemeral signing keys.
use std::ffi::{OsStr, OsString};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

pub(super) const MATCH_NAME: &str = "History Match";
pub(super) const MATCH_EMAIL: &str = "history-match@example.test";
pub(super) const OTHER_NAME: &str = "Other Contributor";
pub(super) const OTHER_EMAIL: &str = "other-contributor@example.test";

pub(super) const MATCHING: (&str, &str) = (MATCH_NAME, MATCH_EMAIL);
pub(super) const OTHER: (&str, &str) = (OTHER_NAME, OTHER_EMAIL);

pub(super) trait TestCommand {
    fn run(&mut self) -> Output;
    fn checked(&mut self, label: &str) -> Output;
    fn checked_with_input(&mut self, input: &[u8], label: &str) -> Output;
}

impl TestCommand for Command {
    #[track_caller]
    fn run(&mut self) -> Output {
        self.output()
            .unwrap_or_else(|error| panic!("could not run {:?}: {error}", self.get_program()))
    }

    #[track_caller]
    fn checked(&mut self, label: &str) -> Output {
        let output = self.run();
        assert_success(&output, label);
        output
    }
    #[track_caller]
    fn checked_with_input(&mut self, input: &[u8], label: &str) -> Output {
        let mut child = self
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let mut stdin = child.stdin.take().unwrap();
        std::thread::scope(|scope| {
            let writer = scope.spawn(move || stdin.write_all(input));
            let output = child.wait_with_output().unwrap();
            assert_success(&output, label);
            writer.join().unwrap().unwrap();
            output
        })
    }
}

static NEXT_TEMP_ID: AtomicU64 = AtomicU64::new(0);

// Cargo builds examples for ordinary test runs, but --all-targets uses a test
// harness for each example. Build the runnable fixture once in either mode.
pub(super) fn regression_driver() -> &'static Path {
    static DRIVER: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();
    DRIVER.get_or_init(|| {
        let test_exe = std::env::current_exe().unwrap();
        let profile_dir = test_exe.parent().unwrap().parent().unwrap();
        let mut build = Command::new(env!("CARGO"));
        build.current_dir(env!("CARGO_MANIFEST_DIR")).args([
            "build",
            "--example",
            "regression-driver",
            "--locked",
        ]);
        if !cfg!(debug_assertions) {
            build.arg("--release");
        }
        build.checked("build isolated test driver");
        profile_dir
            .join("examples")
            .join(executable_name("regression-driver"))
    })
}

pub(super) struct TestContext {
    pub(super) root: PathBuf,
    pub(super) repository: PathBuf,
    pub(super) global_config: PathBuf,
    pub(super) gpg_home: OsString,
    extra_gpg_homes: Vec<OsString>,
    pub(super) gpg_program: PathBuf,
    pub(super) fingerprint: String,
}

impl TestContext {
    pub(super) fn new() -> Self {
        Self::new_with_object_format(None)
    }

    pub(super) fn new_with_object_format(object_format: Option<&str>) -> Self {
        let gpg_program = find_gpg();
        let root = unique_temp_directory();
        fs::create_dir_all(&root).expect("create isolated test root");
        let repository = root.join("repository");
        let global_config = root.join("global.gitconfig");
        let native_gpg_home = root.join("gnupg");
        let gpg_home = path_for_gpg(&gpg_program, &native_gpg_home);
        assert_isolated_gpg_home(&gpg_home);

        // Construct TestContext before generating keys or initializing Git so
        // Drop still stops GnuPG daemons and removes the temp root on panic.
        let mut context = Self {
            root,
            repository,
            global_config,
            gpg_home,
            extra_gpg_homes: Vec::new(),
            gpg_program,
            fingerprint: String::new(),
        };
        create_gpg_home(&native_gpg_home);
        fs::write(&context.global_config, []).expect("create isolated global Git config");
        context.fingerprint = generate_test_key(&context.gpg_program, &context.gpg_home);
        let mut init = context.git_at(&context.root, ["init", "-b", "main"]);
        if let Some(object_format) = object_format {
            init.arg(format!("--object-format={object_format}"));
        }
        init.arg("repository").checked("initialize repository");
        context
    }

    pub(super) fn extra_gpg_home(&mut self, name: &str) -> OsString {
        let native = self.root.join(name);
        create_gpg_home(&native);
        let home = path_for_gpg(&self.gpg_program, &native);
        assert_isolated_gpg_home(&home);
        self.extra_gpg_homes.push(home.clone());
        home
    }

    pub(super) fn configured(match_field: &str) -> Self {
        let context = Self::new();
        context.setup(match_field);
        context
    }

    pub(super) fn preview(&self) -> Command {
        self.autopen(["sign-history"])
    }

    pub(super) fn apply(&self) -> Command {
        self.autopen(["sign-history", "--apply"])
    }

    pub(super) fn setup_command(&self) -> Command {
        self.autopen([
            "setup",
            "--name",
            MATCH_NAME,
            "--email",
            MATCH_EMAIL,
            "--fingerprint",
            &self.fingerprint,
        ])
    }

    pub(super) fn compile_fixture(&self, name: &str, code: &str, flags: &[&str]) -> PathBuf {
        let source = self.root.join(format!("{name}.rs"));
        let binary = self.root.join(executable_name(name));
        fs::write(&source, code).expect("write fixture source");
        Command::new("rustc")
            .arg("--edition=2024")
            .args(flags)
            .arg(source)
            .arg("-o")
            .arg(&binary)
            .checked(name);
        binary
    }

    pub(super) fn setup(&self, match_field: &str) {
        self.setup_command()
            .args(["--match", match_field, "--gpg-program"])
            .arg(&self.gpg_program)
            .checked("configure git-autopen");
    }

    pub(super) fn autopen<I, S>(&self, args: I) -> Command
    where
        I: IntoIterator<Item = S>,
        S: AsRef<OsStr>,
    {
        self.autopen_at(&self.repository, args)
    }

    pub(super) fn autopen_at<I, S>(&self, directory: &Path, args: I) -> Command
    where
        I: IntoIterator<Item = S>,
        S: AsRef<OsStr>,
    {
        let mut command = self.base_command(regression_driver(), directory);
        command.args(args);
        command
    }

    #[track_caller]
    pub(super) fn git_ok(&self, args: impl IntoIterator<Item = impl AsRef<OsStr>>) -> Output {
        let mut command = self.git(args);
        let output = command.run();
        if !output.status.success() {
            assert_success(
                &output,
                &format!("git {:?}", command.get_args().collect::<Vec<_>>()),
            );
        }
        output
    }

    pub(super) fn git<I, S>(&self, args: I) -> Command
    where
        I: IntoIterator<Item = S>,
        S: AsRef<OsStr>,
    {
        self.git_at(&self.repository, args)
    }

    pub(super) fn git_at<I, S>(&self, directory: &Path, args: I) -> Command
    where
        I: IntoIterator<Item = S>,
        S: AsRef<OsStr>,
    {
        let mut command = self.base_command("git", directory);
        command.args(args);
        command
    }

    pub(super) fn base_command(&self, program: impl AsRef<OsStr>, directory: &Path) -> Command {
        assert_isolated_gpg_home(&self.gpg_home);
        let mut command = Command::new(program);
        command
            .current_dir(directory)
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_CONFIG_GLOBAL", &self.global_config)
            .env("GIT_TEMPLATE_DIR", "")
            .env("GIT_DEFAULT_HASH", "sha1")
            .env("GIT_DEFAULT_REF_FORMAT", "files")
            .env("GNUPGHOME", &self.gpg_home)
            .env("HOME", &self.root)
            .env("USERPROFILE", &self.root)
            .env("SSH_AUTH_SOCK", "")
            .env_remove("SSH_AGENT_PID")
            .env_remove("SSH_ASKPASS")
            .env("SSH_ASKPASS_REQUIRE", "never")
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GIT_EDITOR", "true")
            .env("GIT_MERGE_AUTOEDIT", "no")
            .env("GIT_AUTOPEN_GIT", "git")
            .env_remove("GIT_AUTHOR_NAME")
            .env_remove("GIT_AUTHOR_EMAIL")
            .env_remove("GIT_AUTHOR_DATE")
            .env_remove("GIT_COMMITTER_NAME")
            .env_remove("GIT_COMMITTER_EMAIL")
            .env_remove("GIT_COMMITTER_DATE")
            .env_remove("GIT_CONFIG")
            .env("GIT_CONFIG_COUNT", "0")
            .env_remove("GIT_CONFIG_PARAMETERS")
            .env_remove("GIT_DIR")
            .env_remove("GIT_WORK_TREE")
            .env_remove("GIT_COMMON_DIR")
            .env_remove("GIT_GRAFT_FILE")
            .env_remove("GIT_SHALLOW_FILE")
            .env_remove("GIT_INDEX_FILE")
            .env_remove("GIT_OBJECT_DIRECTORY")
            .env_remove("GIT_ALTERNATE_OBJECT_DIRECTORIES")
            .env_remove("GPG_TTY");
        command
    }

    pub(super) fn commit(
        &self,
        message: &str,
        author: (&str, &str),
        committer: (&str, &str),
    ) -> String {
        let mut command = self.git(["-c", "commit.gpgSign=false", "commit"]);
        self.finish_commit(
            &mut command,
            message,
            author,
            committer,
            ("1700000000 +0000", "1700000001 +0000"),
        )
    }

    fn openpgp_git(&self) -> Command {
        let mut program = OsString::from("gpg.openpgp.program=");
        program.push(&self.gpg_program);
        let mut command = self.git(["-c", "gpg.format=openpgp", "-c"]);
        command.arg(program);
        command
    }

    fn finish_commit(
        &self,
        command: &mut Command,
        message: &str,
        author: (&str, &str),
        committer: (&str, &str),
        dates: (&str, &str),
    ) -> String {
        command
            .args(["--allow-empty", "-m", message])
            .env("GIT_AUTHOR_NAME", author.0)
            .env("GIT_AUTHOR_EMAIL", author.1)
            .env("GIT_AUTHOR_DATE", dates.0)
            .env("GIT_COMMITTER_NAME", committer.0)
            .env("GIT_COMMITTER_EMAIL", committer.1)
            .env("GIT_COMMITTER_DATE", dates.1)
            .checked("create fixture commit");
        self.rev_parse("HEAD")
    }

    pub(super) fn signed_commit(
        &self,
        message: &str,
        author: (&str, &str),
        committer: (&str, &str),
    ) -> String {
        self.signed_commit_with_fingerprint(message, author, committer, &self.fingerprint)
    }

    pub(super) fn signed_commit_with_fingerprint(
        &self,
        message: &str,
        author: (&str, &str),
        committer: (&str, &str),
        fingerprint: &str,
    ) -> String {
        let mut command = self.openpgp_git();
        command.args([
            "-c",
            &format!("user.signingKey={fingerprint}"),
            "commit",
            &format!("--gpg-sign={fingerprint}"),
        ]);
        self.finish_commit(
            &mut command,
            message,
            author,
            committer,
            ("1700000010 +0000", "1700000011 +0000"),
        )
    }

    pub(super) fn rev_parse(&self, revision: &str) -> String {
        let output = self.git_ok(["rev-parse", revision]);
        stdout_text(&output).trim().to_owned()
    }

    pub(super) fn commits_oldest_first(&self) -> Vec<String> {
        let output = self.git_ok(["rev-list", "--reverse", "--topo-order", "HEAD"]);
        stdout_text(&output).lines().map(str::to_owned).collect()
    }

    pub(super) fn raw_commit(&self, oid: &str) -> String {
        String::from_utf8(self.raw_commit_bytes(oid)).expect("UTF-8 fixture commit")
    }

    pub(super) fn raw_commit_bytes(&self, oid: &str) -> Vec<u8> {
        let output = self.git_ok(["cat-file", "commit", oid]);
        output.stdout
    }

    pub(super) fn write_commit_object(&self, content: &[u8]) -> String {
        self.write_commit_fixture(content, false)
    }

    pub(super) fn write_commit_fixture(&self, content: &[u8], literally: bool) -> String {
        let mut command = self.git(["hash-object", "-t", "commit", "-w", "--stdin"]);
        if literally {
            command.arg("--literally");
        }
        let output = command.checked_with_input(content, "write commit object");
        stdout_text(&output).trim().to_owned()
    }

    pub(super) fn signature_details(&self, oid: &str) -> (String, String) {
        let output = self
            .openpgp_git()
            .args(["show", "--no-patch", "--format=%G?%x00%GP", oid])
            .checked("inspect signature");
        let details = stdout_text(&output);
        let (status, fingerprint) = details
            .trim_end_matches(['\r', '\n'])
            .split_once('\0')
            .expect("signature status and fingerprint");
        (status.to_owned(), fingerprint.to_ascii_uppercase())
    }

    fn has_signature(&self, oid: &str) -> bool {
        self.raw_commit(oid)
            .lines()
            .any(|line| line.starts_with("gpgsig ") || line.starts_with("gpgsig-sha256 "))
    }

    pub(super) fn assert_signed(&self, oid: &str) {
        assert!(self.has_signature(oid), "expected {oid} to be signed");
        let (status, fingerprint) = self.signature_details(oid);
        assert!(
            matches!(status.as_str(), "G" | "U"),
            "expected a good signature on {oid}, got status {status:?}"
        );
        assert_eq!(fingerprint, self.fingerprint);
    }

    pub(super) fn assert_unsigned(&self, oid: &str) {
        assert!(
            !self.has_signature(oid),
            "expected {oid} to remain unsigned"
        );
    }

    pub(super) fn history_snapshot(&self) -> Vec<u8> {
        let output = self.git_ok([
            "log",
            "--reverse",
            "--topo-order",
            "--format=%an%x00%ae%x00%at%x00%cn%x00%ce%x00%ct%x00%T%x00%s%x00",
        ]);
        output.stdout
    }

    #[track_caller]
    pub(super) fn assert_unpublished(&self, old_tip: &str) {
        assert_eq!(self.rev_parse("HEAD"), old_tip);
        assert!(self.backup_refs().is_empty());
    }

    #[track_caller]
    pub(super) fn assert_single_backup(&self, old_tip: &str) {
        let backups = self.backup_refs();
        assert_eq!(backups.len(), 1, "{backups:?}");
        assert_eq!(backups[0].1, old_tip);
    }

    pub(super) fn backup_refs(&self) -> Vec<(String, String)> {
        let output = self.git_ok([
            "for-each-ref",
            "--format=%(refname)%00%(objectname)",
            "refs/git-autopen/backups",
        ]);
        stdout_text(&output)
            .lines()
            .filter_map(|line| line.split_once('\0'))
            .map(|(name, oid)| (name.to_owned(), oid.to_owned()))
            .collect()
    }

    pub(super) fn all_objects(&self) -> Vec<String> {
        let output = self.git_ok([
            "cat-file",
            "--batch-all-objects",
            "--batch-check=%(objectname)",
        ]);
        let mut objects: Vec<_> = stdout_text(&output).lines().map(str::to_owned).collect();
        objects.sort();
        objects
    }
}

impl Drop for TestContext {
    fn drop(&mut self) {
        kill_gpg_daemons(&self.gpg_program, &self.gpg_home);
        for extra in &self.extra_gpg_homes {
            kill_gpg_daemons(&self.gpg_program, extra);
        }
        remove_temp_dir(&self.root);
    }
}

fn kill_gpg_daemons(gpg_program: &Path, gpg_home: &OsStr) {
    assert_isolated_gpg_home(gpg_home);
    if let Some(gpgconf) = gpg_program
        .parent()
        .map(|parent| parent.join(executable_name("gpgconf")))
        .filter(|candidate| candidate.is_file())
    {
        let _ = Command::new(gpgconf)
            .env("GNUPGHOME", gpg_home)
            .args(["--kill", "all"])
            .output();
    }
}

fn remove_temp_dir(root: &Path) {
    for _ in 0..20 {
        match fs::remove_dir_all(root) {
            Ok(()) => return,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return,
            Err(error) => {
                #[cfg(windows)]
                if error.kind() == std::io::ErrorKind::PermissionDenied {
                    clear_readonly_tree(root);
                }
                #[cfg(not(windows))]
                let _ = error;
                thread::sleep(Duration::from_millis(50));
            }
        }
    }
}

#[cfg(windows)]
fn clear_readonly_tree(root: &Path) {
    use std::os::windows::fs::MetadataExt;
    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;

    let mut stack = vec![root.to_path_buf()];
    while let Some(path) = stack.pop() {
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        // Never traverse symlinks or directory junctions outside the fixture.
        if meta.file_type().is_symlink()
            || (meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0
        {
            continue;
        }
        if meta.is_dir() {
            if let Ok(entries) = fs::read_dir(&path) {
                for entry in entries.flatten() {
                    stack.push(entry.path());
                }
            }
        } else if meta.is_file() && meta.permissions().readonly() {
            let mut perms = meta.permissions();
            #[allow(clippy::permissions_set_readonly_false)] // Windows read-only attribute only.
            perms.set_readonly(false);
            let _ = fs::set_permissions(&path, perms);
        }
    }
}

#[track_caller]
pub(super) fn assert_refused(output: &Output, expected: &str) {
    assert_eq!(output.status.code(), Some(2), "{output:?}");
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(
        stderr.contains(expected),
        "expected {expected:?} in {stderr:?}"
    );
}

#[track_caller]
pub(super) fn assert_success(output: &Output, action: &str) {
    assert!(
        output.status.success(),
        "{action} failed with {}\nstdout:\n{}\nstderr:\n{}",
        output.status,
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
}

pub(super) fn stdout_text(output: &Output) -> String {
    String::from_utf8_lossy(&output.stdout).into_owned()
}

pub(super) fn generate_test_key(gpg_program: &Path, gpg_home: &OsStr) -> String {
    generate_key(
        gpg_program,
        gpg_home,
        "History Signing Test <history-key@example.test>",
    )
}

pub(super) fn generate_key(gpg_program: &Path, gpg_home: &OsStr, identity: &str) -> String {
    assert_isolated_gpg_home(gpg_home);
    Command::new(gpg_program)
        .env("GNUPGHOME", gpg_home)
        .args([
            "--batch",
            "--yes",
            "--no-tty",
            "--pinentry-mode",
            "loopback",
            "--passphrase",
            "",
            "--quick-gen-key",
            identity,
            "ed25519",
            "sign",
            "1d",
        ])
        .checked("generate ephemeral signing key");

    let listing = Command::new(gpg_program)
        .env("GNUPGHOME", gpg_home)
        .args([
            "--batch",
            "--with-colons",
            "--with-fingerprint",
            "--list-secret-keys",
            "--",
            identity,
        ])
        .checked("list ephemeral signing key");
    String::from_utf8_lossy(&listing.stdout)
        .lines()
        .find_map(|line| line.strip_prefix("fpr:")?.split(':').nth(8))
        .expect("primary fingerprint")
        .to_owned()
}

pub(super) fn find_gpg() -> PathBuf {
    if let Some(path) = find_on_path(executable_name("gpg").as_os_str()) {
        return path;
    }
    #[cfg(windows)]
    for root in [
        PathBuf::from(r"C:\Program Files\Git"),
        PathBuf::from(r"C:\Program Files (x86)\Git"),
    ] {
        let candidate = root.join("usr").join("bin").join("gpg.exe");
        if candidate.is_file() {
            return candidate;
        }
    }
    panic!("GnuPG is required for integration tests");
}

pub(super) fn find_on_path(program: &OsStr) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    for directory in std::env::split_paths(&path) {
        let candidate = directory.join(program);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

pub(super) fn executable_name(name: &str) -> PathBuf {
    PathBuf::from(format!("{name}{}", std::env::consts::EXE_SUFFIX))
}

#[cfg(windows)]
pub(super) fn path_for_gpg(program: &Path, path: &Path) -> OsString {
    let is_msys_gpg = program
        .file_name()
        .zip(program.parent().and_then(Path::file_name))
        .zip(
            program
                .parent()
                .and_then(Path::parent)
                .and_then(Path::file_name),
        )
        .is_some_and(|((program, bin), usr)| {
            program.to_string_lossy().eq_ignore_ascii_case("gpg.exe")
                && bin.to_string_lossy().eq_ignore_ascii_case("bin")
                && usr.to_string_lossy().eq_ignore_ascii_case("usr")
        });
    if is_msys_gpg {
        let rendered = path.to_string_lossy().replace('\\', "/");
        if rendered.as_bytes().get(1) == Some(&b':') {
            return OsString::from(format!(
                "/{}/{}",
                rendered[..1].to_ascii_lowercase(),
                &rendered[3..]
            ));
        }
    }
    path.as_os_str().to_owned()
}

#[cfg(not(windows))]
pub(super) fn path_for_gpg(_program: &Path, path: &Path) -> OsString {
    path.as_os_str().to_owned()
}

pub(super) fn create_gpg_home(path: &Path) {
    fs::create_dir_all(path).expect("create GnuPG home");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o700))
            .expect("secure GnuPG home permissions");
    }
}

pub(super) fn unique_temp_directory() -> PathBuf {
    let timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("system clock after epoch")
        .as_nanos();
    let id = NEXT_TEMP_ID.fetch_add(1, Ordering::Relaxed);
    std::env::temp_dir().join(format!(
        "gaht-{:x}-{timestamp:x}-{id:x}",
        std::process::id()
    ))
}

fn normalize_gpg_path(text: &str) -> String {
    let trimmed = text
        .strip_prefix(r"\\?\UNC\")
        .or_else(|| text.strip_prefix(r"\\?\"))
        .unwrap_or(text);
    let mut normalized = trimmed.replace('\\', "/");
    while normalized.len() > 1 && normalized.ends_with('/') {
        normalized.pop();
    }
    if normalized.len() >= 2
        && normalized.as_bytes()[0].is_ascii_alphabetic()
        && normalized.as_bytes()[1] == b':'
    {
        let drive = normalized.as_bytes()[0].to_ascii_lowercase() as char;
        let rest = normalized[2..].trim_start_matches('/');
        normalized = format!("/{drive}/{rest}");
    }
    normalized.to_ascii_lowercase()
}

fn is_isolated_gpg_home(gpg_home: &OsStr) -> bool {
    let bytes = gpg_home.as_encoded_bytes();
    let absolute = if bytes.starts_with(b"/") {
        bytes.len() > 1
    } else if cfg!(windows) {
        if bytes.starts_with(br"\\") {
            bytes.len() > 2
        } else {
            bytes.len() > 3
                && bytes[0].is_ascii_alphabetic()
                && bytes[1] == b':'
                && matches!(bytes[2], b'\\' | b'/')
        }
    } else {
        false
    };
    if !absolute {
        return false;
    }
    let normalized = normalize_gpg_path(&gpg_home.to_string_lossy());
    if normalized == "/"
        || normalized == "/.gnupg"
        || normalized.ends_with("/.gnupg")
        || normalized.contains("/.gnupg/")
    {
        return false;
    }
    for (var, suffix) in [
        ("HOME", "/.gnupg"),
        ("USERPROFILE", "/.gnupg"),
        ("APPDATA", "/gnupg"),
    ] {
        if let Some(base) = std::env::var_os(var) {
            let personal = format!("{}{suffix}", normalize_gpg_path(&base.to_string_lossy()));
            if normalized == personal || normalized.starts_with(&format!("{personal}/")) {
                return false;
            }
        }
    }
    true
}

#[track_caller]
fn assert_isolated_gpg_home(gpg_home: &OsStr) {
    assert!(
        is_isolated_gpg_home(gpg_home),
        "refusing to run GnuPG without an isolated GNUPGHOME: {gpg_home:?}"
    );
}

#[cfg(test)]
mod isolation_tests {
    use super::*;

    #[test]
    fn isolated_gpg_home_guard_rejects_empty_relative_and_personal_paths() {
        for rejected in [
            "",
            ".",
            "gnupg",
            "~/.gnupg",
            "/",
            "///",
            "/home/user/.gnupg",
            "/home/user/.gnupg/sub",
            "/c/Users/user/.gnupg",
            "/c/Users/user/.gnupg/",
        ] {
            assert!(
                !is_isolated_gpg_home(OsStr::new(rejected)),
                "must reject {rejected:?}"
            );
        }
        if let Some(appdata) = std::env::var_os("APPDATA") {
            let personal = PathBuf::from(appdata).join("gnupg");
            assert!(
                !is_isolated_gpg_home(personal.as_os_str()),
                "must reject personal APPDATA/gnupg"
            );
        }
        assert!(is_isolated_gpg_home(OsStr::new("/tmp/gaht-1/gnupg")));
        #[cfg(windows)]
        {
            assert!(!is_isolated_gpg_home(OsStr::new(r"C:\Users\user\.gnupg")));
            assert!(!is_isolated_gpg_home(OsStr::new(r"C:\")));
            assert!(is_isolated_gpg_home(OsStr::new(
                r"C:\Users\user\AppData\Local\Temp\gaht-1\gnupg"
            )));
            assert!(is_isolated_gpg_home(OsStr::new(
                r"\\?\C:\Users\user\AppData\Local\Temp\gaht-1\gnupg"
            )));
        }
    }

    #[test]
    fn temp_dir_cleanup_removes_nested_readonly_files() {
        let root = unique_temp_directory();
        let nested = root.join("objects");
        fs::create_dir_all(&nested).unwrap();
        let file = nested.join("pack.idx");
        fs::write(&file, b"readonly").unwrap();
        let mut perms = fs::metadata(&file).unwrap().permissions();
        perms.set_readonly(true);
        fs::set_permissions(&file, perms).unwrap();

        remove_temp_dir(&root);
        assert!(!root.exists(), "temp root should be fully removed");
    }
}
