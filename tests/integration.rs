use std::ffi::{OsStr, OsString};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};
use std::sync::atomic::{AtomicU64, Ordering};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const MATCH_NAME: &str = "History Match";
const MATCH_EMAIL: &str = "history-match@example.test";
const OTHER_NAME: &str = "Other Contributor";
const OTHER_EMAIL: &str = "other-contributor@example.test";

static NEXT_TEMP_ID: AtomicU64 = AtomicU64::new(0);

struct TestContext {
    root: PathBuf,
    repository: PathBuf,
    global_config: PathBuf,
    gpg_home: OsString,
    gpg_program: PathBuf,
    fingerprint: String,
}

impl TestContext {
    fn new() -> Self {
        let root = unique_temp_directory();
        fs::create_dir_all(&root).expect("create isolated test root");
        let repository = root.join("repository");
        let global_config = root.join("global.gitconfig");
        let native_gpg_home = root.join("gnupg");
        create_gpg_home(&native_gpg_home);
        fs::write(&global_config, []).expect("create isolated global Git config");

        let gpg_program = find_gpg();
        let gpg_home = path_for_gpg(&gpg_program, &native_gpg_home);
        let fingerprint = generate_test_key(&gpg_program, &gpg_home);

        let context = Self {
            root,
            repository,
            global_config,
            gpg_home,
            gpg_program,
            fingerprint,
        };
        let init = context
            .git_at(&context.root, ["init", "-b", "main", "repository"])
            .output()
            .expect("initialize repository");
        assert_success(&init, "initialize repository");
        context
    }

    fn setup(&self, match_field: &str) {
        let output = self
            .autopen([
                OsString::from("setup"),
                OsString::from("--name"),
                OsString::from(MATCH_NAME),
                OsString::from("--email"),
                OsString::from(MATCH_EMAIL),
                OsString::from("--fingerprint"),
                OsString::from(&self.fingerprint),
                OsString::from("--match"),
                OsString::from(match_field),
                OsString::from("--gpg-program"),
                self.gpg_program.as_os_str().to_owned(),
            ])
            .output()
            .expect("configure git-autopen");
        assert_success(&output, "configure git-autopen");
    }

    fn autopen<I, S>(&self, args: I) -> Command
    where
        I: IntoIterator<Item = S>,
        S: AsRef<OsStr>,
    {
        let mut command = self.base_command(env!("CARGO_BIN_EXE_git-autopen"), &self.repository);
        command.args(args);
        command
    }

    fn git<I, S>(&self, args: I) -> Command
    where
        I: IntoIterator<Item = S>,
        S: AsRef<OsStr>,
    {
        self.git_at(&self.repository, args)
    }

    fn git_at<I, S>(&self, directory: &Path, args: I) -> Command
    where
        I: IntoIterator<Item = S>,
        S: AsRef<OsStr>,
    {
        let mut command = self.base_command("git", directory);
        command.args(args);
        command
    }

    fn base_command(&self, program: impl AsRef<OsStr>, directory: &Path) -> Command {
        let mut command = Command::new(program);
        command
            .current_dir(directory)
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_CONFIG_GLOBAL", &self.global_config)
            .env("GNUPGHOME", &self.gpg_home)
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
            .env("GIT_CONFIG_COUNT", "0")
            .env_remove("GIT_CONFIG_PARAMETERS")
            .env_remove("GIT_DIR")
            .env_remove("GIT_WORK_TREE")
            .env_remove("GIT_COMMON_DIR")
            .env_remove("GIT_INDEX_FILE")
            .env_remove("GIT_OBJECT_DIRECTORY")
            .env_remove("GIT_ALTERNATE_OBJECT_DIRECTORIES")
            .env_remove("GPG_TTY");
        command
    }

    fn commit(&self, message: &str, author: (&str, &str), committer: (&str, &str)) -> String {
        let output = self
            .git([
                "-c",
                "commit.gpgSign=false",
                "commit",
                "--allow-empty",
                "-m",
                message,
            ])
            .env("GIT_AUTHOR_NAME", author.0)
            .env("GIT_AUTHOR_EMAIL", author.1)
            .env("GIT_AUTHOR_DATE", "1700000000 +0000")
            .env("GIT_COMMITTER_NAME", committer.0)
            .env("GIT_COMMITTER_EMAIL", committer.1)
            .env("GIT_COMMITTER_DATE", "1700000001 +0000")
            .output()
            .expect("create unsigned fixture commit");
        assert_success(&output, "create unsigned fixture commit");
        self.rev_parse("HEAD")
    }

    fn signed_commit(
        &self,
        message: &str,
        author: (&str, &str),
        committer: (&str, &str),
    ) -> String {
        self.signed_commit_with_fingerprint(message, author, committer, &self.fingerprint)
    }

    fn signed_commit_with_fingerprint(
        &self,
        message: &str,
        author: (&str, &str),
        committer: (&str, &str),
        fingerprint: &str,
    ) -> String {
        let mut gpg_program = OsString::from("gpg.openpgp.program=");
        gpg_program.push(self.gpg_program.as_os_str());
        let output = self
            .git([
                OsString::from("-c"),
                OsString::from("gpg.format=openpgp"),
                OsString::from("-c"),
                gpg_program,
                OsString::from("-c"),
                OsString::from(format!("user.signingKey={fingerprint}")),
                OsString::from("commit"),
                OsString::from("--allow-empty"),
                OsString::from(format!("--gpg-sign={fingerprint}")),
                OsString::from("-m"),
                OsString::from(message),
            ])
            .env("GIT_AUTHOR_NAME", author.0)
            .env("GIT_AUTHOR_EMAIL", author.1)
            .env("GIT_AUTHOR_DATE", "1700000010 +0000")
            .env("GIT_COMMITTER_NAME", committer.0)
            .env("GIT_COMMITTER_EMAIL", committer.1)
            .env("GIT_COMMITTER_DATE", "1700000011 +0000")
            .output()
            .expect("create signed fixture commit");
        assert_success(&output, "create signed fixture commit");
        self.rev_parse("HEAD")
    }

    fn rev_parse(&self, revision: &str) -> String {
        let output = self
            .git(["rev-parse", revision])
            .output()
            .expect("resolve revision");
        assert_success(&output, "resolve revision");
        stdout_text(&output).trim().to_owned()
    }

    fn commits_oldest_first(&self) -> Vec<String> {
        let output = self
            .git(["rev-list", "--reverse", "--topo-order", "HEAD"])
            .output()
            .expect("list commits");
        assert_success(&output, "list commits");
        stdout_text(&output).lines().map(str::to_owned).collect()
    }

    fn raw_commit(&self, oid: &str) -> String {
        let output = self
            .git(["cat-file", "commit", oid])
            .output()
            .expect("read raw commit");
        assert_success(&output, "read raw commit");
        stdout_text(&output)
    }

    fn assert_signed(&self, oid: &str) {
        assert!(
            self.raw_commit(oid)
                .lines()
                .any(|line| line.starts_with("gpgsig ")),
            "expected {oid} to be signed"
        );
        let mut gpg_program = OsString::from("gpg.openpgp.program=");
        gpg_program.push(self.gpg_program.as_os_str());
        let output = self
            .git([
                OsString::from("-c"),
                OsString::from("gpg.format=openpgp"),
                OsString::from("-c"),
                gpg_program,
                OsString::from("show"),
                OsString::from("--no-patch"),
                OsString::from("--format=%GP"),
                OsString::from(oid),
            ])
            .output()
            .expect("inspect signing fingerprint");
        assert_success(&output, "inspect signing fingerprint");
        assert_eq!(
            stdout_text(&output).trim().to_ascii_uppercase(),
            self.fingerprint
        );
    }

    fn assert_unsigned(&self, oid: &str) {
        assert!(
            !self
                .raw_commit(oid)
                .lines()
                .any(|line| line.starts_with("gpgsig ")),
            "expected {oid} to remain unsigned"
        );
    }

    fn history_snapshot(&self) -> Vec<u8> {
        let output = self
            .git([
                "log",
                "--reverse",
                "--topo-order",
                "--format=%an%x00%ae%x00%at%x00%cn%x00%ce%x00%ct%x00%T%x00%s%x00",
            ])
            .output()
            .expect("capture history metadata");
        assert_success(&output, "capture history metadata");
        output.stdout
    }

    fn backup_refs(&self) -> Vec<(String, String)> {
        let output = self
            .git([
                "for-each-ref",
                "--format=%(refname)%00%(objectname)",
                "refs/git-autopen/backups",
            ])
            .output()
            .expect("list backup refs");
        assert_success(&output, "list backup refs");
        stdout_text(&output)
            .lines()
            .filter_map(|line| line.split_once('\0'))
            .map(|(name, oid)| (name.to_owned(), oid.to_owned()))
            .collect()
    }
}

impl Drop for TestContext {
    fn drop(&mut self) {
        if let Some(gpgconf) = self
            .gpg_program
            .parent()
            .map(|parent| parent.join(executable_name("gpgconf")))
            .filter(|candidate| candidate.is_file())
        {
            let _ = Command::new(gpgconf)
                .env("GNUPGHOME", &self.gpg_home)
                .args(["--kill", "all"])
                .output();
        }
        for _ in 0..20 {
            match fs::remove_dir_all(&self.root) {
                Ok(()) => return,
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => return,
                Err(_) => thread::sleep(Duration::from_millis(50)),
            }
        }
    }
}

#[test]
fn preview_apply_and_second_run_cover_complete_linear_history() {
    let context = TestContext::new();
    context.setup("author");

    context.commit(
        "matching root",
        (MATCH_NAME, MATCH_EMAIL),
        (MATCH_NAME, MATCH_EMAIL),
    );
    context.commit(
        "unmatched middle",
        (OTHER_NAME, OTHER_EMAIL),
        (OTHER_NAME, OTHER_EMAIL),
    );
    context.commit(
        "matching tip",
        (MATCH_NAME, MATCH_EMAIL),
        (OTHER_NAME, OTHER_EMAIL),
    );
    let old_tip = context.rev_parse("HEAD");
    let old_snapshot = context.history_snapshot();
    fs::write(
        context.repository.join("untracked-preview-note.txt"),
        "untracked files are outside commit history\n",
    )
    .expect("write untracked preview file");

    let preview = context
        .autopen(["sign-history"])
        .output()
        .expect("preview historical signing");
    assert_success(&preview, "preview historical signing");
    let preview_text = stdout_text(&preview);
    assert!(preview_text.contains("Matching commits to sign: 2"));
    assert!(preview_text.contains("Unsigned descendants to recreate: 1"));
    assert!(preview_text.contains("Preview only"));
    assert_eq!(context.rev_parse("HEAD"), old_tip);
    assert!(context.backup_refs().is_empty());

    let apply = context
        .autopen(["sign-history", "--apply"])
        .output()
        .expect("apply historical signing");
    assert_success(&apply, "apply historical signing");
    assert!(stdout_text(&apply).contains("History rewritten successfully"));
    let new_tip = context.rev_parse("HEAD");
    assert_ne!(new_tip, old_tip);
    assert_eq!(context.history_snapshot(), old_snapshot);
    let commits = context.commits_oldest_first();
    assert_eq!(commits.len(), 3);
    context.assert_signed(&commits[0]);
    context.assert_unsigned(&commits[1]);
    context.assert_signed(&commits[2]);

    let backups = context.backup_refs();
    assert_eq!(backups.len(), 1);
    assert_eq!(backups[0].1, old_tip);
    let status = context
        .git(["status", "--porcelain=v1", "--untracked-files=no"])
        .output()
        .expect("inspect worktree after rewrite");
    assert_success(&status, "inspect worktree after rewrite");
    assert!(status.stdout.is_empty());

    let second = context
        .autopen(["sign-history", "--apply"])
        .output()
        .expect("reapply already-signed history");
    assert_success(&second, "reapply already-signed history");
    assert!(stdout_text(&second).contains("No history changes are needed"));
    assert_eq!(context.rev_parse("HEAD"), new_tip);
    assert_eq!(context.backup_refs().len(), 1);
}

#[test]
fn configured_identity_field_controls_historical_matching() {
    let context = TestContext::new();
    context.setup("committer");
    context.commit(
        "committer matches",
        (OTHER_NAME, OTHER_EMAIL),
        (MATCH_NAME, MATCH_EMAIL),
    );
    context.commit(
        "only author matches",
        (MATCH_NAME, MATCH_EMAIL),
        (OTHER_NAME, OTHER_EMAIL),
    );

    let apply = context
        .autopen(["sign-history", "--apply"])
        .output()
        .expect("apply committer matching");
    assert_success(&apply, "apply committer matching");
    let commits = context.commits_oldest_first();
    context.assert_signed(&commits[0]);
    context.assert_unsigned(&commits[1]);
}

#[test]
fn merge_topology_and_final_tree_survive_rewrite() {
    let context = TestContext::new();
    context.setup("author");
    fs::write(context.repository.join("base.txt"), "base\n").expect("write base file");
    let add = context
        .git(["add", "base.txt"])
        .output()
        .expect("stage base");
    assert_success(&add, "stage base");
    context.commit(
        "matching base",
        (MATCH_NAME, MATCH_EMAIL),
        (MATCH_NAME, MATCH_EMAIL),
    );

    let branch = context
        .git(["checkout", "-b", "feature"])
        .output()
        .expect("create feature branch");
    assert_success(&branch, "create feature branch");
    fs::write(context.repository.join("feature.txt"), "feature\n").expect("write feature");
    let add = context
        .git(["add", "feature.txt"])
        .output()
        .expect("stage feature");
    assert_success(&add, "stage feature");
    context.commit(
        "feature commit",
        (OTHER_NAME, OTHER_EMAIL),
        (OTHER_NAME, OTHER_EMAIL),
    );

    let checkout = context
        .git(["checkout", "main"])
        .output()
        .expect("checkout main");
    assert_success(&checkout, "checkout main");
    fs::write(context.repository.join("main.txt"), "main\n").expect("write main");
    let add = context
        .git(["add", "main.txt"])
        .output()
        .expect("stage main");
    assert_success(&add, "stage main");
    context.commit(
        "main commit",
        (OTHER_NAME, OTHER_EMAIL),
        (OTHER_NAME, OTHER_EMAIL),
    );
    let merge = context
        .git([
            "-c",
            "commit.gpgSign=false",
            "-c",
            &format!("user.name={OTHER_NAME}"),
            "-c",
            &format!("user.email={OTHER_EMAIL}"),
            "merge",
            "--no-ff",
            "-m",
            "merge feature",
            "feature",
        ])
        .output()
        .expect("create merge");
    assert_success(&merge, "create merge");
    let old_tree = context.rev_parse("HEAD^{tree}");

    let apply = context
        .autopen(["sign-history", "--apply"])
        .output()
        .expect("rewrite merge history");
    assert_success(&apply, "rewrite merge history");
    assert_eq!(context.rev_parse("HEAD^{tree}"), old_tree);
    let parents = context
        .git(["show", "-s", "--format=%P", "HEAD"])
        .output()
        .expect("inspect merge parents");
    assert_success(&parents, "inspect merge parents");
    assert_eq!(stdout_text(&parents).split_whitespace().count(), 2);
    let commits = context.commits_oldest_first();
    assert_eq!(commits.len(), 4);
    context.assert_signed(&commits[0]);
    for oid in &commits[1..] {
        context.assert_unsigned(oid);
    }
}

#[test]
fn refuses_to_invalidate_a_nonmatching_existing_signature() {
    let context = TestContext::new();
    context.setup("author");
    context.commit(
        "matching ancestor",
        (MATCH_NAME, MATCH_EMAIL),
        (MATCH_NAME, MATCH_EMAIL),
    );
    let signed_tip = context.signed_commit(
        "signed other descendant",
        (OTHER_NAME, OTHER_EMAIL),
        (OTHER_NAME, OTHER_EMAIL),
    );

    let rejected = context
        .autopen(["sign-history", "--apply"])
        .output()
        .expect("attempt unsafe rewrite");
    assert!(!rejected.status.success());
    assert!(
        String::from_utf8_lossy(&rejected.stderr).contains("invalidating its existing signature")
    );
    assert_eq!(context.rev_parse("HEAD"), signed_tip);
    context.assert_signed(&signed_tip);
    assert!(context.backup_refs().is_empty());
}

#[test]
fn replaces_a_matching_commits_signature_from_another_certificate() {
    let context = TestContext::new();
    let other_fingerprint = generate_key(
        &context.gpg_program,
        &context.gpg_home,
        "Alternate History Key <alternate-key@example.test>",
    );
    context.setup("author");
    let old_tip = context.signed_commit_with_fingerprint(
        "matching commit signed by alternate key",
        (MATCH_NAME, MATCH_EMAIL),
        (MATCH_NAME, MATCH_EMAIL),
        &other_fingerprint,
    );

    let apply = context
        .autopen(["sign-history", "--apply"])
        .output()
        .expect("replace alternate signature");
    assert_success(&apply, "replace alternate signature");
    let new_tip = context.rev_parse("HEAD");
    assert_ne!(new_tip, old_tip);
    context.assert_signed(&new_tip);
}

#[test]
fn signing_failure_never_moves_the_branch() {
    let context = TestContext::new();
    context.setup("author");
    let old_tip = context.commit(
        "matching commit",
        (MATCH_NAME, MATCH_EMAIL),
        (MATCH_NAME, MATCH_EMAIL),
    );
    let empty_home = context.root.join("empty-gnupg");
    create_gpg_home(&empty_home);
    let empty_home = path_for_gpg(&context.gpg_program, &empty_home);

    let failed = context
        .autopen(["sign-history", "--apply"])
        .env("GNUPGHOME", empty_home)
        .output()
        .expect("run with unavailable signing key");
    assert!(!failed.status.success());
    assert!(String::from_utf8_lossy(&failed.stderr).contains("could not sign commit"));
    assert_eq!(context.rev_parse("HEAD"), old_tip);
    assert!(context.backup_refs().is_empty());
}

#[test]
fn safety_checks_reject_dirty_or_detached_worktrees() {
    let context = TestContext::new();
    context.setup("author");
    fs::write(context.repository.join("tracked.txt"), "original\n").expect("write tracked file");
    let add = context
        .git(["add", "tracked.txt"])
        .output()
        .expect("stage tracked file");
    assert_success(&add, "stage tracked file");
    context.commit(
        "matching tracked commit",
        (MATCH_NAME, MATCH_EMAIL),
        (MATCH_NAME, MATCH_EMAIL),
    );
    fs::write(context.repository.join("tracked.txt"), "modified\n").expect("modify tracked file");

    let dirty = context
        .autopen(["sign-history"])
        .output()
        .expect("preview dirty worktree");
    assert!(!dirty.status.success());
    assert!(String::from_utf8_lossy(&dirty.stderr).contains("worktree or index changes"));

    let restore = context
        .git(["restore", "tracked.txt"])
        .output()
        .expect("restore tracked file");
    assert_success(&restore, "restore tracked file");

    let head = context.rev_parse("HEAD");
    let shallow_path = context.repository.join(".git").join("shallow");
    fs::write(&shallow_path, format!("{head}\n")).expect("create shallow marker");
    let shallow = context
        .autopen(["sign-history"])
        .output()
        .expect("preview shallow repository");
    assert!(!shallow.status.success());
    assert!(String::from_utf8_lossy(&shallow.stderr).contains("shallow repository"));
    fs::remove_file(shallow_path).expect("remove shallow marker");

    let detach = context
        .git(["checkout", "--detach"])
        .output()
        .expect("detach HEAD");
    assert_success(&detach, "detach HEAD");
    let detached = context
        .autopen(["sign-history"])
        .output()
        .expect("preview detached HEAD");
    assert!(!detached.status.success());
    assert!(String::from_utf8_lossy(&detached.stderr).contains("detached HEAD"));
}

#[test]
fn setup_is_repository_local_and_unconfigured_history_fails_closed() {
    let context = TestContext::new();
    context.commit(
        "fixture commit",
        (MATCH_NAME, MATCH_EMAIL),
        (MATCH_NAME, MATCH_EMAIL),
    );
    let unconfigured = context
        .autopen(["sign-history"])
        .output()
        .expect("preview unconfigured repository");
    assert!(!unconfigured.status.success());
    assert!(String::from_utf8_lossy(&unconfigured.stderr).contains("not configured"));

    context.setup("either");
    let profile = context
        .git(["config", "--local", "--get-all", "autopen.profile"])
        .output()
        .expect("read local profile");
    assert_success(&profile, "read local profile");
    assert_eq!(stdout_text(&profile).lines().count(), 1);
    assert!(stdout_text(&profile).starts_with("v2:"));
    assert!(stdout_text(&profile).contains(":either:"));
    let global = fs::read(&context.global_config).expect("read isolated global config");
    assert!(global.is_empty());
}

fn assert_success(output: &Output, action: &str) {
    assert!(
        output.status.success(),
        "{action} failed with {}\nstdout:\n{}\nstderr:\n{}",
        output.status,
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
}

fn stdout_text(output: &Output) -> String {
    String::from_utf8_lossy(&output.stdout).into_owned()
}

fn generate_test_key(gpg_program: &Path, gpg_home: &OsStr) -> String {
    generate_key(
        gpg_program,
        gpg_home,
        "History Signing Test <history-key@example.test>",
    )
}

fn generate_key(gpg_program: &Path, gpg_home: &OsStr, identity: &str) -> String {
    let output = Command::new(gpg_program)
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
        .output()
        .expect("generate ephemeral signing key");
    assert_success(&output, "generate ephemeral signing key");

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
        .output()
        .expect("list ephemeral signing key");
    assert_success(&listing, "list ephemeral signing key");
    String::from_utf8_lossy(&listing.stdout)
        .lines()
        .find_map(|line| {
            let fields: Vec<_> = line.split(':').collect();
            (fields.first() == Some(&"fpr"))
                .then(|| fields.get(9).copied())
                .flatten()
        })
        .expect("primary fingerprint")
        .to_owned()
}

fn find_gpg() -> PathBuf {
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

fn find_on_path(program: &OsStr) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    for directory in std::env::split_paths(&path) {
        let candidate = directory.join(program);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

fn executable_name(name: &str) -> PathBuf {
    if cfg!(windows) {
        PathBuf::from(format!("{name}.exe"))
    } else {
        PathBuf::from(name)
    }
}

#[cfg(windows)]
fn path_for_gpg(program: &Path, path: &Path) -> OsString {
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
fn path_for_gpg(_program: &Path, path: &Path) -> OsString {
    path.as_os_str().to_owned()
}

fn create_gpg_home(path: &Path) {
    fs::create_dir_all(path).expect("create GnuPG home");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o700))
            .expect("secure GnuPG home permissions");
    }
}

fn unique_temp_directory() -> PathBuf {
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
