use std::ffi::{OsStr, OsString};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};
use std::sync::atomic::{AtomicU64, Ordering};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const TEST_NAME: &str = "Autopen Test";
const TEST_EMAIL: &str = "autopen@example.test";
const OTHER_NAME: &str = "Different Committer";
const OTHER_EMAIL: &str = "different@example.test";
const PROFILE_KEY: &str = "autopen.profile";

static NEXT_TEMP_ID: AtomicU64 = AtomicU64::new(0);

struct TestContext {
    root: PathBuf,
    repository: PathBuf,
    global_config: PathBuf,
    gpg_home_for_gpg: OsString,
    gpg_homes_for_cleanup: Vec<OsString>,
    gpg_program: PathBuf,
    fingerprint: String,
}

impl TestContext {
    fn new() -> Self {
        let root = unique_temp_directory();
        fs::create_dir_all(&root).expect("create isolated test root");
        let repository = root.join("repository");
        let gpg_home = root.join("gnupg");
        let global_config = root.join("global.gitconfig");
        create_gpg_home(&gpg_home);
        fs::write(&global_config, []).expect("create isolated global Git config");

        let gpg_program = find_gpg();
        let gpg_home_for_gpg = path_for_gpg(&gpg_program, &gpg_home);
        let fingerprint = generate_test_key(&gpg_program, &gpg_home_for_gpg);

        let context = Self {
            root,
            repository,
            global_config,
            gpg_home_for_gpg: gpg_home_for_gpg.clone(),
            gpg_homes_for_cleanup: vec![gpg_home_for_gpg],
            gpg_program,
            fingerprint,
        };
        let output = context
            .git_at(&context.root, ["init", "-b", "main", "repository"])
            .output()
            .expect("run git init");
        assert_success(&output, "git init");
        context
    }

    fn setup(&self) {
        let output = self
            .setup_command(true)
            .output()
            .expect("run git-autopen setup");
        assert_success(&output, "git-autopen setup");
    }

    fn setup_command(&self, explicit_gpg_program: bool) -> Command {
        let mut arguments = vec![
            OsString::from("setup"),
            OsString::from("--name"),
            OsString::from(TEST_NAME),
            OsString::from("--email"),
            OsString::from(TEST_EMAIL),
            OsString::from("--fingerprint"),
            OsString::from(&self.fingerprint),
        ];
        if explicit_gpg_program {
            arguments.extend([
                OsString::from("--gpg-program"),
                self.gpg_program.as_os_str().to_owned(),
            ]);
        }
        self.autopen(arguments)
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
            .env("GNUPGHOME", &self.gpg_home_for_gpg)
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GIT_EDITOR", "true")
            .env("GIT_MERGE_AUTOEDIT", "no")
            .env("GIT_AUTOPEN_GIT", "git")
            .env_remove("GIT_AUTHOR_NAME")
            .env_remove("GIT_AUTHOR_EMAIL")
            .env_remove("GIT_COMMITTER_NAME")
            .env_remove("GIT_COMMITTER_EMAIL")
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

    fn commit(&self, message: &str) -> String {
        let output = self
            .autopen(["commit", "--allow-empty", "-m", message])
            .output()
            .expect("run commit through git-autopen");
        assert_success(&output, "matching commit");
        self.rev_parse("HEAD")
    }

    fn rev_parse(&self, revision: &str) -> String {
        let output = self
            .git(["rev-parse", revision])
            .output()
            .expect("run git rev-parse");
        assert_success(&output, "git rev-parse");
        stdout_text(&output).trim().to_owned()
    }

    fn raw_commit(&self, object: &str) -> String {
        let output = self
            .git(["cat-file", "commit", object])
            .output()
            .expect("inspect raw commit");
        assert_success(&output, "git cat-file commit");
        stdout_text(&output)
    }

    fn assert_signed(&self, object: &str) {
        assert!(
            self.raw_commit(object)
                .lines()
                .any(|line| line.starts_with("gpgsig ")),
            "expected {object} to contain a gpgsig header"
        );

        let mut verify = self.git([
            "-c",
            &format!("gpg.openpgp.program={}", self.gpg_program.display()),
            "verify-commit",
            object,
        ]);
        let output = verify.output().expect("run git verify-commit");
        assert_success(&output, "git verify-commit");

        let output = self
            .git([
                "-c",
                &format!("gpg.openpgp.program={}", self.gpg_program.display()),
                "show",
                "-s",
                "--format=%GP",
                object,
            ])
            .output()
            .expect("read signing fingerprint");
        assert_success(&output, "git show signing fingerprint");
        assert_eq!(
            stdout_text(&output).trim().to_ascii_uppercase(),
            self.fingerprint
        );
    }

    fn assert_unsigned(&self, object: &str) {
        assert!(
            !self
                .raw_commit(object)
                .lines()
                .any(|line| line.starts_with("gpgsig ")),
            "expected {object} to be unsigned"
        );
    }

    fn replace_keyring_with_offline_primary(&mut self) {
        // Git for Windows' bundled gpg-agent has a tight socket-path limit.
        let source_home = self.root.join("ops");
        let target_home = self.root.join("opt");
        create_gpg_home(&source_home);
        create_gpg_home(&target_home);
        let source_home = path_for_gpg(&self.gpg_program, &source_home);
        let target_home = path_for_gpg(&self.gpg_program, &target_home);
        self.gpg_homes_for_cleanup.push(source_home.clone());
        self.gpg_homes_for_cleanup.push(target_home.clone());

        let fingerprint = generate_key(
            &self.gpg_program,
            &source_home,
            "Offline Primary Test <offline-primary@example.test>",
            "cert",
        );
        let add_subkey = Command::new(&self.gpg_program)
            .env("GNUPGHOME", &source_home)
            .args([
                "--batch",
                "--yes",
                "--no-tty",
                "--pinentry-mode",
                "loopback",
                "--passphrase",
                "",
                "--quick-add-key",
                &fingerprint,
                "ed25519",
                "sign",
                "1d",
            ])
            .output()
            .expect("add ephemeral signing subkey");
        assert_success(&add_subkey, "add ephemeral signing subkey");

        let public_key = Command::new(&self.gpg_program)
            .env("GNUPGHOME", &source_home)
            .args(["--batch", "--yes", "--export", "--", &fingerprint])
            .output()
            .expect("export ephemeral public key");
        assert_success(&public_key, "export ephemeral public key");
        let secret_subkeys = Command::new(&self.gpg_program)
            .env("GNUPGHOME", &source_home)
            .args([
                "--batch",
                "--yes",
                "--no-tty",
                "--pinentry-mode",
                "loopback",
                "--passphrase",
                "",
                "--export-secret-subkeys",
                "--",
                &fingerprint,
            ])
            .output()
            .expect("export ephemeral secret subkeys");
        assert_success(&secret_subkeys, "export ephemeral secret subkeys");

        let public_path = self.root.join("offline-primary-public.gpg");
        let secret_path = self.root.join("offline-primary-secret-subkeys.gpg");
        fs::write(&public_path, public_key.stdout).expect("write public-key fixture");
        fs::write(&secret_path, secret_subkeys.stdout).expect("write secret-subkey fixture");
        for path in [&public_path, &secret_path] {
            let import = Command::new(&self.gpg_program)
                .env("GNUPGHOME", &target_home)
                .args(["--batch", "--yes", "--import"])
                .arg(path_for_gpg(&self.gpg_program, path))
                .output()
                .expect("import offline-primary fixture");
            assert_success(&import, "import offline-primary fixture");
        }

        let listing = Command::new(&self.gpg_program)
            .env("GNUPGHOME", &target_home)
            .args([
                "--batch",
                "--no-tty",
                "--with-colons",
                "--list-secret-keys",
                "--",
                &fingerprint,
            ])
            .output()
            .expect("inspect offline-primary fixture");
        assert_success(&listing, "inspect offline-primary fixture");
        let listing = stdout_text(&listing);
        let primary = listing
            .lines()
            .find(|line| line.starts_with("sec:"))
            .expect("fixture has a secret primary record");
        let signing_subkey = listing
            .lines()
            .find(|line| line.starts_with("ssb:"))
            .expect("fixture has a secret subkey record");
        assert_eq!(
            primary.split(':').nth(14),
            Some("#"),
            "primary secret material should be offline"
        );
        assert_ne!(
            signing_subkey.split(':').nth(14),
            Some("#"),
            "signing subkey secret material should remain available"
        );

        self.gpg_home_for_gpg = target_home;
        self.fingerprint = fingerprint;
    }
}

impl Drop for TestContext {
    fn drop(&mut self) {
        let gpgconf = self
            .gpg_program
            .parent()
            .map(|parent| parent.join(executable_name("gpgconf")));
        if let Some(gpgconf) = gpgconf.filter(|path| path.is_file()) {
            for home in &self.gpg_homes_for_cleanup {
                let _ = Command::new(&gpgconf)
                    .args(["--homedir"])
                    .arg(home)
                    .args(["--kill", "all"])
                    .output();
            }
        }

        // gpg-agent can release its Windows socket files just after --kill.
        for _ in 0..5 {
            if !self.root.exists() || fs::remove_dir_all(&self.root).is_ok() {
                break;
            }
            thread::sleep(Duration::from_millis(50));
        }
    }
}

#[test]
fn setup_is_repository_local_and_rejects_unknown_keys_transactionally() {
    let context = TestContext::new();

    let unknown_fingerprint = "A".repeat(40);
    let output = context
        .autopen([
            OsString::from("setup"),
            OsString::from("--name"),
            OsString::from(TEST_NAME),
            OsString::from("--email"),
            OsString::from(TEST_EMAIL),
            OsString::from("--fingerprint"),
            OsString::from(unknown_fingerprint),
            OsString::from("--gpg-program"),
            context.gpg_program.as_os_str().to_owned(),
        ])
        .output()
        .expect("run setup with unknown key");
    assert!(!output.status.success());

    let missing = context
        .git(["config", "--local", "--get-all", PROFILE_KEY])
        .output()
        .expect("read missing profile");
    assert_eq!(missing.status.code(), Some(1));

    context.setup();
    let local = context
        .git(["config", "--local", "--get-all", PROFILE_KEY])
        .output()
        .expect("read local profile");
    assert_success(&local, "read local profile");
    let encoded = stdout_text(&local);
    assert!(encoded.starts_with("v1:"));
    assert!(encoded.contains(&context.fingerprint));
    assert!(!encoded.contains(TEST_NAME));
    assert!(!encoded.contains(TEST_EMAIL));

    let rejected_reconfiguration = context
        .autopen([
            OsString::from("setup"),
            OsString::from("--name"),
            OsString::from("Replacement Test"),
            OsString::from("--email"),
            OsString::from("replacement@example.test"),
            OsString::from("--fingerprint"),
            OsString::from("B".repeat(40)),
            OsString::from("--gpg-program"),
            context.gpg_program.as_os_str().to_owned(),
        ])
        .output()
        .expect("run rejected reconfiguration");
    assert!(!rejected_reconfiguration.status.success());
    let after_rejection = context
        .git(["config", "--local", "--get-all", PROFILE_KEY])
        .output()
        .expect("read profile after rejected reconfiguration");
    assert_success(
        &after_rejection,
        "read profile after rejected reconfiguration",
    );
    assert_eq!(after_rejection.stdout, local.stdout);

    let global = fs::read_to_string(&context.global_config).expect("read global config");
    assert!(global.is_empty(), "setup must not alter global Git config");
}

#[test]
fn setup_discovers_gpg_from_included_global_config_and_ignores_local_override() {
    let context = TestContext::new();
    let included_config = context.root.join("included.gitconfig");

    let write_included = context
        .git([
            OsString::from("config"),
            OsString::from("--file"),
            included_config.as_os_str().to_owned(),
            OsString::from("gpg.openpgp.program"),
            context.gpg_program.as_os_str().to_owned(),
        ])
        .output()
        .expect("write included global configuration");
    assert_success(&write_included, "write included global configuration");

    let add_include = context
        .git([
            OsString::from("config"),
            OsString::from("--global"),
            OsString::from("include.path"),
            included_config.as_os_str().to_owned(),
        ])
        .output()
        .expect("add global include");
    assert_success(&add_include, "add global include");

    let local_override = context
        .git([
            "config",
            "--local",
            "gpg.openpgp.program",
            "untrusted-local-gpg",
        ])
        .output()
        .expect("write local GnuPG override");
    assert_success(&local_override, "write local GnuPG override");

    let empty_path = context.root.join("empty-path");
    fs::create_dir(&empty_path).expect("create empty PATH directory");
    let git_program = find_on_path(executable_name("git").as_os_str())
        .expect("find Git on PATH")
        .canonicalize()
        .expect("canonicalize Git executable");
    let setup = context
        .setup_command(false)
        .env("PATH", &empty_path)
        .env("GIT_AUTOPEN_GIT", git_program)
        .output()
        .expect("run setup with automatic discovery");
    assert_success(&setup, "setup with included global GnuPG program");

    let object = context.commit("globally discovered signer");
    context.assert_signed(&object);
}

#[cfg(unix)]
#[test]
fn setup_preserves_non_utf8_global_gpg_path() {
    use std::fmt::Write as _;
    use std::os::unix::ffi::{OsStrExt, OsStringExt};
    use std::os::unix::fs::symlink;

    let context = TestContext::new();
    let unusual_name = OsString::from_vec(b"gpg-\xff".to_vec());
    let unusual_program = context.root.join(unusual_name);
    symlink(&context.gpg_program, &unusual_program).expect("create non-UTF-8 GnuPG symlink");
    let configure = context
        .git([
            OsString::from("config"),
            OsString::from("--global"),
            OsString::from("gpg.openpgp.program"),
            unusual_program.as_os_str().to_owned(),
        ])
        .output()
        .expect("configure non-UTF-8 global GnuPG path");
    assert_success(&configure, "configure non-UTF-8 global GnuPG path");

    let empty_path = context.root.join("empty-path");
    fs::create_dir(&empty_path).expect("create empty PATH directory");
    let git_program = find_on_path(executable_name("git").as_os_str())
        .expect("find Git on PATH")
        .canonicalize()
        .expect("canonicalize Git executable");
    let setup = context
        .setup_command(false)
        .env("PATH", &empty_path)
        .env("GIT_AUTOPEN_GIT", git_program)
        .output()
        .expect("run setup with non-UTF-8 GnuPG path");
    assert_success(&setup, "setup with non-UTF-8 GnuPG path");

    let profile = context
        .git(["config", "--local", "--get", PROFILE_KEY])
        .output()
        .expect("read profile containing non-UTF-8 path");
    assert_success(&profile, "read profile containing non-UTF-8 path");
    let mut encoded_path = String::new();
    for byte in unusual_program.as_os_str().as_bytes() {
        write!(&mut encoded_path, "{byte:02X}").expect("encode path byte");
    }
    assert!(
        stdout_text(&profile)
            .trim()
            .ends_with(&format!(":unix:{encoded_path}"))
    );

    let object = context.commit("non-UTF-8 GnuPG path");
    context.assert_signed(&object);
}

#[test]
fn offline_primary_with_secret_signing_subkey_is_supported() {
    let mut context = TestContext::new();
    context.replace_keyring_with_offline_primary();
    context.setup();

    let object = context.commit("offline primary");
    context.assert_signed(&object);
    let signing_fingerprint = context
        .git([
            "-c",
            &format!("gpg.openpgp.program={}", context.gpg_program.display()),
            "show",
            "-s",
            "--format=%GF",
            &object,
        ])
        .output()
        .expect("read actual signing-subkey fingerprint");
    assert_success(&signing_fingerprint, "read signing-subkey fingerprint");
    let signing_fingerprint = stdout_text(&signing_fingerprint)
        .trim()
        .to_ascii_uppercase();
    assert!(!signing_fingerprint.is_empty());
    assert_ne!(signing_fingerprint, context.fingerprint);
}

#[test]
fn malformed_profile_fails_closed_before_creating_a_commit() {
    let context = TestContext::new();
    let write = context
        .git(["config", "--local", PROFILE_KEY, "malformed"])
        .output()
        .expect("write malformed profile");
    assert_success(&write, "write malformed profile");

    let commit = context
        .autopen(["commit", "--allow-empty", "-m", "must not be created"])
        .output()
        .expect("run commit with malformed profile");
    assert!(!commit.status.success());
    assert!(
        String::from_utf8_lossy(&commit.stderr).contains("malformed"),
        "wrapper should explain the malformed profile"
    );

    let head = context
        .git(["rev-parse", "--verify", "HEAD"])
        .output()
        .expect("check absent HEAD");
    assert!(!head.status.success());
}

#[test]
fn signer_failure_and_duplicate_profiles_cannot_advance_head() {
    let context = TestContext::new();
    context.setup();
    let original_head = context.commit("known good commit");

    let empty_gpg_home = context.root.join("empty-gnupg");
    create_gpg_home(&empty_gpg_home);
    let missing_signer = context
        .autopen(["commit", "--allow-empty", "-m", "missing signer"])
        .env(
            "GNUPGHOME",
            path_for_gpg(&context.gpg_program, &empty_gpg_home),
        )
        .output()
        .expect("run commit without configured secret key");
    assert!(!missing_signer.status.success());
    assert_eq!(context.rev_parse("HEAD"), original_head);

    let profile = context
        .git(["config", "--local", "--get", PROFILE_KEY])
        .output()
        .expect("read repository profile");
    assert_success(&profile, "read repository profile");
    let duplicate = context
        .git([
            OsString::from("config"),
            OsString::from("--local"),
            OsString::from("--add"),
            OsString::from(PROFILE_KEY),
            OsString::from(stdout_text(&profile).trim()),
        ])
        .output()
        .expect("add duplicate repository profile");
    assert_success(&duplicate, "add duplicate repository profile");

    let rejected = context
        .autopen(["commit", "--allow-empty", "-m", "ambiguous profile"])
        .output()
        .expect("run commit with duplicate profiles");
    assert!(!rejected.status.success());
    assert!(
        String::from_utf8_lossy(&rejected.stderr).contains("expected exactly one"),
        "wrapper should explain duplicate profiles"
    );
    assert_eq!(context.rev_parse("HEAD"), original_head);
}

#[test]
fn matching_committer_is_signed_and_nonmatching_committer_is_unsigned() {
    let context = TestContext::new();
    context.setup();

    let first = context.commit("matching committer");
    context.assert_signed(&first);

    for override_option in ["--no-gpg", "--gpg=IGNORED"] {
        let rejected = context
            .autopen([
                "commit",
                "--allow-empty",
                override_option,
                "-m",
                "policy rejects signing overrides",
            ])
            .output()
            .expect("run commit with signing override");
        assert!(!rejected.status.success());
        assert_eq!(context.rev_parse("HEAD"), first);
    }

    let nonmatching = context
        .autopen(["commit", "--allow-empty", "-m", "different committer"])
        .env("GIT_COMMITTER_NAME", OTHER_NAME)
        .env("GIT_COMMITTER_EMAIL", OTHER_EMAIL)
        .output()
        .expect("run nonmatching commit");
    assert_success(&nonmatching, "nonmatching commit");
    let nonmatching_oid = context.rev_parse("HEAD");
    context.assert_unsigned(&nonmatching_oid);

    let author_only = context
        .autopen(["commit", "--allow-empty", "-m", "different author"])
        .env("GIT_AUTHOR_NAME", OTHER_NAME)
        .env("GIT_AUTHOR_EMAIL", OTHER_EMAIL)
        .output()
        .expect("run commit with different author");
    assert_success(&author_only, "commit with different author");
    let author_only_oid = context.rev_parse("HEAD");
    context.assert_signed(&author_only_oid);

    let identities = context
        .git([
            "show",
            "-s",
            "--format=%an%x00%ae%x00%cn%x00%ce",
            &author_only_oid,
        ])
        .output()
        .expect("inspect author and committer");
    assert_success(&identities, "inspect identities");
    assert_eq!(
        stdout_text(&identities).trim_end(),
        format!("{OTHER_NAME}\0{OTHER_EMAIL}\0{TEST_NAME}\0{TEST_EMAIL}")
    );
}

#[test]
fn global_options_and_signing_like_values_preserve_policy() {
    let context = TestContext::new();
    context.setup();
    context.commit("initial");

    let attr_source = context
        .autopen([
            "--attr-source=HEAD",
            "commit",
            "--allow-empty",
            "-m",
            "global option",
        ])
        .output()
        .expect("commit with --attr-source");
    assert_success(&attr_source, "commit with --attr-source");
    context.assert_signed(&context.rev_parse("HEAD"));

    let separate_message = context
        .autopen(["commit", "--allow-empty", "-m", "-S"])
        .output()
        .expect("commit with signing-like separate message");
    assert_success(
        &separate_message,
        "commit with signing-like separate message",
    );
    context.assert_signed(&context.rev_parse("HEAD"));

    let attached_message = context
        .autopen(["commit", "--allow-empty", "-mSUBJECT"])
        .output()
        .expect("commit with attached message");
    assert_success(&attached_message, "commit with attached message");
    context.assert_signed(&context.rev_parse("HEAD"));

    fs::write(context.repository.join("-S"), "message from file\n")
        .expect("write signing-like message filename");
    let file_message = context
        .autopen(["commit", "--allow-empty", "-F-S"])
        .output()
        .expect("commit with attached message filename");
    assert_success(&file_message, "commit with attached message filename");
    let head = context.rev_parse("HEAD");
    context.assert_signed(&head);

    let rejected = context
        .autopen([
            "commit",
            "--allow-empty",
            "--untracked-files",
            "--gpg-sign=OTHER",
            "-m",
            "concealed override",
        ])
        .output()
        .expect("attempt concealed signing override");
    assert!(!rejected.status.success());
    assert_eq!(context.rev_parse("HEAD"), head);
}

#[test]
fn explicit_git_identity_override_selects_unsigned_policy() {
    let context = TestContext::new();
    context.setup();

    let output = context
        .autopen([
            "-c",
            &format!("user.name={OTHER_NAME}"),
            "-c",
            &format!("user.email={OTHER_EMAIL}"),
            "commit",
            "--allow-empty",
            "-m",
            "explicit identity",
        ])
        .output()
        .expect("run commit with Git identity override");
    assert_success(&output, "commit with Git identity override");
    let object = context.rev_parse("HEAD");
    context.assert_unsigned(&object);

    let committer = context
        .git(["show", "-s", "--format=%cn%x00%ce", &object])
        .output()
        .expect("inspect overridden committer");
    assert_success(&committer, "inspect overridden committer");
    assert_eq!(
        stdout_text(&committer).trim_end(),
        format!("{OTHER_NAME}\0{OTHER_EMAIL}")
    );
}

#[test]
fn inherited_git_dash_c_identity_override_selects_unsigned_policy() {
    let context = TestContext::new();
    context.setup();

    let output = context
        .autopen(["commit", "--allow-empty", "-m", "outer Git identity"])
        .env("GIT_CONFIG_COUNT", "2")
        .env("GIT_CONFIG_KEY_0", "user.name")
        .env("GIT_CONFIG_VALUE_0", OTHER_NAME)
        .env("GIT_CONFIG_KEY_1", "user.email")
        .env("GIT_CONFIG_VALUE_1", OTHER_EMAIL)
        .output()
        .expect("run commit with inherited Git -c identity");
    assert_success(&output, "commit with inherited Git -c identity");
    let object = context.rev_parse("HEAD");
    context.assert_unsigned(&object);

    let committer = context
        .git(["show", "-s", "--format=%cn%x00%ce", &object])
        .output()
        .expect("inspect inherited committer");
    assert_success(&committer, "inspect inherited committer");
    assert_eq!(
        stdout_text(&committer).trim_end(),
        format!("{OTHER_NAME}\0{OTHER_EMAIL}")
    );
}

#[test]
fn actual_git_external_command_preserves_outer_identity_override() {
    let context = TestContext::new();
    context.setup();

    let binary = PathBuf::from(env!("CARGO_BIN_EXE_git-autopen"));
    let binary_directory = binary.parent().expect("binary has a parent directory");
    let inherited_path = std::env::var_os("PATH").unwrap_or_default();
    let path = std::env::join_paths(
        std::iter::once(binary_directory.to_path_buf())
            .chain(std::env::split_paths(&inherited_path)),
    )
    .expect("construct PATH containing git-autopen");

    let output = context
        .git([
            "-c",
            &format!("user.name={OTHER_NAME}"),
            "-c",
            &format!("user.email={OTHER_EMAIL}"),
            "autopen",
            "commit",
            "--allow-empty",
            "-m",
            "actual outer identity",
        ])
        .env("PATH", path)
        .output()
        .expect("run git autopen through external-command discovery");
    assert_success(&output, "git autopen with outer identity override");

    let object = context.rev_parse("HEAD");
    context.assert_unsigned(&object);
    let committer = context
        .git(["show", "-s", "--format=%cn%x00%ce", &object])
        .output()
        .expect("inspect external-command committer");
    assert_success(&committer, "inspect external-command committer");
    assert_eq!(
        stdout_text(&committer).trim_end(),
        format!("{OTHER_NAME}\0{OTHER_EMAIL}")
    );
}

#[test]
fn merge_and_commit_tree_create_verified_signatures() {
    let context = TestContext::new();
    context.setup();
    context.commit("initial");

    let branch = context
        .autopen(["checkout", "-b", "feature"])
        .output()
        .expect("create feature branch");
    assert_success(&branch, "create feature branch");
    context.commit("feature work");
    let feature_tip = context.rev_parse("HEAD");

    let checkout = context
        .autopen(["checkout", "main"])
        .output()
        .expect("checkout main");
    assert_success(&checkout, "checkout main");
    context.commit("main work");

    let merge = context
        .autopen(["merge", "-m", "--abort", "--no-ff", "feature"])
        .output()
        .expect("run merge through git-autopen");
    assert_success(&merge, "signed merge");
    let merge_object = context.rev_parse("HEAD");
    context.assert_signed(&merge_object);
    let subject = context
        .git(["show", "-s", "--format=%s", &merge_object])
        .output()
        .expect("inspect merge subject");
    assert_success(&subject, "inspect merge subject");
    assert_eq!(stdout_text(&subject).trim_end(), "--abort");

    let tree = context.rev_parse("HEAD^{tree}");
    let commit_tree = context
        .autopen(["commit-tree", &tree, "-m", "signed plumbing commit"])
        .output()
        .expect("run commit-tree through git-autopen");
    assert_success(&commit_tree, "signed commit-tree");
    let plumbing_object = stdout_text(&commit_tree).trim().to_owned();
    context.assert_signed(&plumbing_object);

    let unsigned_tree = context
        .autopen(["commit-tree", &tree, "-m", "unsigned plumbing commit"])
        .env("GIT_COMMITTER_NAME", OTHER_NAME)
        .env("GIT_COMMITTER_EMAIL", OTHER_EMAIL)
        .output()
        .expect("run nonmatching commit-tree");
    assert_success(&unsigned_tree, "unsigned commit-tree");
    context.assert_unsigned(stdout_text(&unsigned_tree).trim());

    let cherry_pick_branch = context
        .autopen(["checkout", "-b", "cherry-target", "HEAD~1"])
        .output()
        .expect("create cherry-pick target");
    assert_success(&cherry_pick_branch, "create cherry-pick target");
    let cherry_pick = context
        .autopen(["cherry-pick", "--allow-empty", &feature_tip])
        .output()
        .expect("run cherry-pick through git-autopen");
    assert_success(&cherry_pick, "signed cherry-pick");
    context.assert_signed(&context.rev_parse("HEAD"));
}

#[test]
fn rebase_revert_and_am_create_verified_signatures() {
    let context = TestContext::new();
    context.setup();

    fs::write(context.repository.join("base.txt"), "base\n").expect("write base file");
    let add = context
        .autopen(["add", "base.txt"])
        .output()
        .expect("stage base file");
    assert_success(&add, "stage base file");
    context.commit("base");

    let topic_branch = context
        .autopen(["checkout", "-b", "topic"])
        .output()
        .expect("create topic branch");
    assert_success(&topic_branch, "create topic branch");
    fs::write(context.repository.join("topic.txt"), "topic\n").expect("write topic file");
    let add = context
        .autopen(["add", "topic.txt"])
        .output()
        .expect("stage topic file");
    assert_success(&add, "stage topic file");
    let original_topic = context.commit("topic");

    let checkout = context
        .autopen(["checkout", "main"])
        .output()
        .expect("checkout main");
    assert_success(&checkout, "checkout main");
    fs::write(context.repository.join("main.txt"), "main\n").expect("write main file");
    let add = context
        .autopen(["add", "main.txt"])
        .output()
        .expect("stage main file");
    assert_success(&add, "stage main file");
    context.commit("main");

    let checkout = context
        .autopen(["checkout", "topic"])
        .output()
        .expect("checkout topic");
    assert_success(&checkout, "checkout topic");
    let rebase = context
        .autopen(["rebase", "main"])
        .output()
        .expect("run rebase through git-autopen");
    assert_success(&rebase, "signed rebase");
    let rebased_topic = context.rev_parse("HEAD");
    assert_ne!(rebased_topic, original_topic);
    context.assert_signed(&rebased_topic);

    let revert = context
        .autopen(["revert", "--no-edit", "HEAD"])
        .output()
        .expect("run revert through git-autopen");
    assert_success(&revert, "signed revert");
    context.assert_signed(&context.rev_parse("HEAD"));

    let patch_source = context
        .autopen(["checkout", "-b", "patch-source"])
        .output()
        .expect("create patch source branch");
    assert_success(&patch_source, "create patch source branch");
    fs::write(context.repository.join("mail.txt"), "mail patch\n").expect("write mail file");
    let add = context
        .autopen(["add", "mail.txt"])
        .output()
        .expect("stage mail file");
    assert_success(&add, "stage mail file");
    context.commit("mail patch");

    let patch = context
        .git(["format-patch", "-1", "HEAD", "--stdout"])
        .output()
        .expect("format patch");
    assert_success(&patch, "format patch");
    let patch_path = context.root.join("change.patch");
    fs::write(&patch_path, patch.stdout).expect("write patch fixture");

    let patch_target = context
        .autopen(["checkout", "-b", "patch-target", "HEAD~1"])
        .output()
        .expect("create patch target branch");
    assert_success(&patch_target, "create patch target branch");
    let am = context
        .autopen([OsString::from("am"), patch_path.as_os_str().to_owned()])
        .output()
        .expect("run git am through git-autopen");
    assert_success(&am, "signed git am");
    context.assert_signed(&context.rev_parse("HEAD"));
}

#[test]
fn cherry_pick_continuations_preserve_conditional_signing_policy() {
    let context = TestContext::new();
    context.setup();

    let conflict_path = context.repository.join("conflict.txt");
    fs::write(&conflict_path, "base\n").expect("write base side");
    let add = context
        .autopen(["add", "conflict.txt"])
        .output()
        .expect("stage base side");
    assert_success(&add, "stage base side");
    context.commit("base");

    let source_branch = context
        .autopen(["checkout", "-b", "pick-source"])
        .output()
        .expect("create source branch");
    assert_success(&source_branch, "create source branch");
    fs::write(&conflict_path, "source\n").expect("write source side");
    let add = context
        .autopen(["add", "conflict.txt"])
        .output()
        .expect("stage source side");
    assert_success(&add, "stage source side");
    let first_pick = context.commit("source conflict");

    fs::write(context.repository.join("later.txt"), "later\n").expect("write follow-up file");
    let add = context
        .autopen(["add", "later.txt"])
        .output()
        .expect("stage follow-up file");
    assert_success(&add, "stage follow-up file");
    let second_pick = context.commit("source follow-up");

    let checkout = context
        .autopen(["checkout", "main"])
        .output()
        .expect("checkout main");
    assert_success(&checkout, "checkout main");
    fs::write(&conflict_path, "target\n").expect("write target side");
    let add = context
        .autopen(["add", "conflict.txt"])
        .output()
        .expect("stage target side");
    assert_success(&add, "stage target side");
    let head_before = context.commit("target conflict");

    let stopped = context
        .autopen(["cherry-pick", first_pick.as_str(), second_pick.as_str()])
        .output()
        .expect("start conflicting cherry-pick sequence");
    assert!(!stopped.status.success());
    assert_eq!(context.rev_parse("HEAD"), head_before);
    assert_eq!(context.rev_parse("CHERRY_PICK_HEAD"), first_pick);
    assert!(context.repository.join(".git").join("sequencer").is_dir());

    fs::write(&conflict_path, "resolved\n").expect("resolve conflict");
    let add = context
        .autopen(["add", "conflict.txt"])
        .output()
        .expect("stage conflict resolution");
    assert_success(&add, "stage conflict resolution");

    let rejected = context
        .autopen(["cherry-pick", "--cont"])
        .env("GIT_COMMITTER_NAME", OTHER_NAME)
        .env("GIT_COMMITTER_EMAIL", OTHER_EMAIL)
        .output()
        .expect("attempt nonmatching continuation");
    assert!(!rejected.status.success());
    assert!(
        String::from_utf8_lossy(&rejected.stderr).contains("Git persisted a signing request"),
        "wrapper should explain the persisted-signing conflict"
    );
    assert_eq!(context.rev_parse("HEAD"), head_before);
    assert_eq!(context.rev_parse("CHERRY_PICK_HEAD"), first_pick);

    let continued = context
        .autopen(["cherry-pick", "--continue"])
        .output()
        .expect("continue sequence with matching identity");
    assert_success(&continued, "matching cherry-pick continuation");
    context.assert_signed(&context.rev_parse("HEAD"));
    context.assert_signed(&context.rev_parse("HEAD~1"));

    let nonmatching_target = context
        .autopen(["checkout", "-b", "nonmatching-target", &head_before])
        .output()
        .expect("create nonmatching target");
    assert_success(&nonmatching_target, "create nonmatching target");
    let stopped_nonmatching = context
        .autopen(["cherry-pick", first_pick.as_str(), second_pick.as_str()])
        .env("GIT_COMMITTER_NAME", OTHER_NAME)
        .env("GIT_COMMITTER_EMAIL", OTHER_EMAIL)
        .output()
        .expect("start sequence with nonmatching identity");
    assert!(!stopped_nonmatching.status.success());
    assert_eq!(context.rev_parse("HEAD"), head_before);

    fs::write(&conflict_path, "resolved after identity switch\n")
        .expect("resolve identity-switch conflict");
    let add = context
        .autopen(["add", "conflict.txt"])
        .output()
        .expect("stage nonmatching resolution");
    assert_success(&add, "stage nonmatching resolution");
    let continued_nonmatching = context
        .autopen(["cherry-pick", "--continue"])
        .env("GIT_COMMITTER_NAME", OTHER_NAME)
        .env("GIT_COMMITTER_EMAIL", OTHER_EMAIL)
        .output()
        .expect("continue sequence with same nonmatching identity");
    assert_success(
        &continued_nonmatching,
        "same-identity nonmatching cherry-pick continuation",
    );
    context.assert_unsigned(&context.rev_parse("HEAD"));
    context.assert_unsigned(&context.rev_parse("HEAD~1"));

    let switch_target = context
        .autopen(["checkout", "-b", "identity-switch-target", &head_before])
        .output()
        .expect("create identity-switch target");
    assert_success(&switch_target, "create identity-switch target");
    let stopped_for_switch = context
        .autopen(["cherry-pick", first_pick.as_str(), second_pick.as_str()])
        .env("GIT_COMMITTER_NAME", OTHER_NAME)
        .env("GIT_COMMITTER_EMAIL", OTHER_EMAIL)
        .output()
        .expect("start second sequence with nonmatching identity");
    assert!(!stopped_for_switch.status.success());
    assert_eq!(context.rev_parse("HEAD"), head_before);

    fs::write(&conflict_path, "resolved before switching identity\n")
        .expect("resolve second identity-switch conflict");
    let add = context
        .autopen(["add", "conflict.txt"])
        .output()
        .expect("stage second identity-switch resolution");
    assert_success(&add, "stage second identity-switch resolution");
    let switched = context
        .autopen(["cherry-pick", "--continue"])
        .output()
        .expect("continue sequence with matching identity");
    assert_success(&switched, "identity-switch continuation");
    context.assert_signed(&context.rev_parse("HEAD"));
    context.assert_signed(&context.rev_parse("HEAD~1"));
}

#[test]
fn no_commit_sequencer_can_continue_under_a_nonmatching_identity() {
    let context = TestContext::new();
    context.setup();

    let conflict_path = context.repository.join("no-commit-conflict.txt");
    fs::write(&conflict_path, "base\n").expect("write no-commit base");
    let add = context
        .autopen(["add", "no-commit-conflict.txt"])
        .output()
        .expect("stage no-commit base");
    assert_success(&add, "stage no-commit base");
    context.commit("no-commit base");

    let source = context
        .autopen(["checkout", "-b", "no-commit-source"])
        .output()
        .expect("create no-commit source branch");
    assert_success(&source, "create no-commit source branch");
    fs::write(&conflict_path, "source\n").expect("write no-commit source side");
    let add = context
        .autopen(["add", "no-commit-conflict.txt"])
        .output()
        .expect("stage no-commit source side");
    assert_success(&add, "stage no-commit source side");
    let first_pick = context.commit("no-commit conflict");
    fs::write(context.repository.join("no-commit-later.txt"), "later\n")
        .expect("write no-commit follow-up");
    let add = context
        .autopen(["add", "no-commit-later.txt"])
        .output()
        .expect("stage no-commit follow-up");
    assert_success(&add, "stage no-commit follow-up");
    let second_pick = context.commit("no-commit follow-up");

    let checkout = context
        .autopen(["checkout", "main"])
        .output()
        .expect("checkout no-commit target");
    assert_success(&checkout, "checkout no-commit target");
    fs::write(&conflict_path, "target\n").expect("write no-commit target side");
    let add = context
        .autopen(["add", "no-commit-conflict.txt"])
        .output()
        .expect("stage no-commit target side");
    assert_success(&add, "stage no-commit target side");
    let head_before = context.commit("no-commit target conflict");

    let stopped = context
        .autopen([
            "cherry-pick",
            "--no-commit",
            first_pick.as_str(),
            second_pick.as_str(),
        ])
        .output()
        .expect("start conflicting no-commit sequence");
    assert!(!stopped.status.success());
    assert_eq!(context.rev_parse("HEAD"), head_before);

    let skipped = context
        .autopen(["cherry-pick", "--skip"])
        .env("GIT_COMMITTER_NAME", OTHER_NAME)
        .env("GIT_COMMITTER_EMAIL", OTHER_EMAIL)
        .output()
        .expect("skip under nonmatching identity");
    assert_success(&skipped, "nonmatching no-commit continuation");
    assert_eq!(
        context.rev_parse("HEAD"),
        head_before,
        "a --no-commit sequence must not create commits"
    );
    let staged = context
        .git(["diff", "--cached", "--name-only"])
        .output()
        .expect("inspect staged no-commit result");
    assert_success(&staged, "inspect staged no-commit result");
    assert!(
        stdout_text(&staged)
            .lines()
            .any(|path| path == "no-commit-later.txt"),
        "the remaining no-commit pick should be staged"
    );
}

#[test]
fn rebase_blocks_a_nonmatching_identity_from_inheriting_saved_signing() {
    let context = TestContext::new();
    context.setup();

    let conflict_path = context.repository.join("rebase-conflict.txt");
    fs::write(&conflict_path, "base\n").expect("write rebase base");
    let add = context
        .autopen(["add", "rebase-conflict.txt"])
        .output()
        .expect("stage rebase base");
    assert_success(&add, "stage rebase base");
    context.commit("rebase base");

    let topic = context
        .autopen(["checkout", "-b", "rebase-topic"])
        .output()
        .expect("create rebase topic");
    assert_success(&topic, "create rebase topic");
    fs::write(&conflict_path, "topic\n").expect("write rebase topic side");
    let add = context
        .autopen(["add", "rebase-conflict.txt"])
        .output()
        .expect("stage rebase topic side");
    assert_success(&add, "stage rebase topic side");
    let conflicting_commit = context.commit("rebase topic conflict");
    fs::write(context.repository.join("rebase-later.txt"), "later\n")
        .expect("write later rebase change");
    let add = context
        .autopen(["add", "rebase-later.txt"])
        .output()
        .expect("stage later rebase change");
    assert_success(&add, "stage later rebase change");
    context.commit("rebase topic follow-up");

    let checkout = context
        .autopen(["checkout", "main"])
        .output()
        .expect("checkout rebase target");
    assert_success(&checkout, "checkout rebase target");
    fs::write(&conflict_path, "main\n").expect("write rebase target side");
    let add = context
        .autopen(["add", "rebase-conflict.txt"])
        .output()
        .expect("stage rebase target side");
    assert_success(&add, "stage rebase target side");
    let main_tip = context.commit("rebase target conflict");

    let checkout = context
        .autopen(["checkout", "rebase-topic"])
        .output()
        .expect("checkout rebase topic");
    assert_success(&checkout, "checkout rebase topic");
    let stopped = context
        .autopen(["rebase", "--merge", "main"])
        .output()
        .expect("start conflicting signed rebase");
    assert!(!stopped.status.success());
    assert_eq!(context.rev_parse("HEAD"), main_tip);
    assert_eq!(context.rev_parse("REBASE_HEAD"), conflicting_commit);
    assert!(
        context
            .repository
            .join(".git")
            .join("rebase-merge")
            .join("gpg_sign_opt")
            .is_file(),
        "Git should persist the matching start's signing request"
    );

    fs::write(&conflict_path, "resolved\n").expect("resolve rebase conflict");
    let add = context
        .autopen(["add", "rebase-conflict.txt"])
        .output()
        .expect("stage rebase conflict resolution");
    assert_success(&add, "stage rebase conflict resolution");
    let rejected = context
        .autopen(["rebase", "--continue"])
        .env("GIT_COMMITTER_NAME", OTHER_NAME)
        .env("GIT_COMMITTER_EMAIL", OTHER_EMAIL)
        .output()
        .expect("attempt nonmatching rebase continuation");
    assert!(!rejected.status.success());
    assert!(String::from_utf8_lossy(&rejected.stderr).contains("Git persisted a signing request"));
    assert_eq!(context.rev_parse("HEAD"), main_tip);
    assert_eq!(context.rev_parse("REBASE_HEAD"), conflicting_commit);

    let continued = context
        .autopen(["rebase", "--continue"])
        .output()
        .expect("continue rebase with matching identity");
    assert_success(&continued, "matching rebase continuation");
    context.assert_signed(&context.rev_parse("HEAD"));
    context.assert_signed(&context.rev_parse("HEAD~1"));
}

#[test]
fn nonmatching_committer_finishes_conflicted_merge_unsigned() {
    let context = TestContext::new();
    context.setup();

    let conflict_path = context.repository.join("merge-conflict.txt");
    fs::write(&conflict_path, "base\n").expect("write merge base");
    let add = context
        .autopen(["add", "merge-conflict.txt"])
        .output()
        .expect("stage merge base");
    assert_success(&add, "stage merge base");
    context.commit("merge base");

    let feature = context
        .autopen(["checkout", "-b", "merge-feature"])
        .output()
        .expect("create merge feature");
    assert_success(&feature, "create merge feature");
    fs::write(&conflict_path, "feature\n").expect("write feature side");
    let add = context
        .autopen(["add", "merge-conflict.txt"])
        .output()
        .expect("stage feature side");
    assert_success(&add, "stage feature side");
    let feature_tip = context.commit("feature side");

    let checkout = context
        .autopen(["checkout", "main"])
        .output()
        .expect("checkout merge target");
    assert_success(&checkout, "checkout merge target");
    fs::write(&conflict_path, "main\n").expect("write main side");
    let add = context
        .autopen(["add", "merge-conflict.txt"])
        .output()
        .expect("stage main side");
    assert_success(&add, "stage main side");
    let head_before = context.commit("main side");

    let merge = context
        .autopen(["merge", "merge-feature"])
        .output()
        .expect("start conflicting merge");
    assert!(!merge.status.success());
    assert_eq!(context.rev_parse("HEAD"), head_before);
    assert_eq!(context.rev_parse("MERGE_HEAD"), feature_tip);

    fs::write(&conflict_path, "resolved\n").expect("resolve merge conflict");
    let add = context
        .autopen(["add", "merge-conflict.txt"])
        .output()
        .expect("stage merge resolution");
    assert_success(&add, "stage merge resolution");

    let committed = context
        .autopen(["commit", "--no-edit"])
        .env("GIT_COMMITTER_NAME", OTHER_NAME)
        .env("GIT_COMMITTER_EMAIL", OTHER_EMAIL)
        .output()
        .expect("finish merge with nonmatching identity");
    assert_success(&committed, "finish merge with nonmatching identity");
    context.assert_unsigned(&context.rev_parse("HEAD"));
}

#[test]
fn pull_merge_commit_is_signed() {
    let context = TestContext::new();
    context.setup();
    context.commit("local root");

    let upstream = context.root.join("upstream");
    let init = context
        .git_at(&context.root, ["init", "-b", "main", "upstream"])
        .output()
        .expect("initialize upstream repository");
    assert_success(&init, "initialize upstream repository");
    fs::write(upstream.join("upstream.txt"), "upstream\n").expect("write upstream file");
    let add = context
        .git_at(&upstream, ["add", "upstream.txt"])
        .output()
        .expect("stage upstream file");
    assert_success(&add, "stage upstream file");
    let commit = context
        .git_at(
            &upstream,
            [
                "-c",
                "user.name=Upstream Test",
                "-c",
                "user.email=upstream@example.test",
                "-c",
                "commit.gpgSign=false",
                "commit",
                "-m",
                "upstream root",
            ],
        )
        .output()
        .expect("create upstream commit");
    assert_success(&commit, "create upstream commit");

    let pull = context
        .autopen([
            OsString::from("pull"),
            OsString::from("--no-rebase"),
            OsString::from("--no-ff"),
            OsString::from("--allow-unrelated-histories"),
            upstream.as_os_str().to_owned(),
            OsString::from("main"),
        ])
        .output()
        .expect("run pull through git-autopen");
    assert_success(&pull, "signed pull merge");
    context.assert_signed(&context.rev_parse("HEAD"));
}

#[test]
fn non_commit_commands_use_transparent_passthrough() {
    let context = TestContext::new();
    let direct = context
        .git(["status", "--short", "--branch"])
        .output()
        .expect("run direct Git status");
    let proxied = context
        .autopen(["status", "--short", "--branch"])
        .output()
        .expect("run proxied Git status");

    assert_eq!(proxied.status.code(), direct.status.code());
    assert_eq!(proxied.stdout, direct.stdout);
    assert_eq!(proxied.stderr, direct.stderr);
}

#[test]
fn commit_outside_repository_preserves_git_error_and_status() {
    let context = TestContext::new();
    let direct = context
        .git_at(
            &context.root,
            ["commit", "--allow-empty", "-m", "outside repository"],
        )
        .output()
        .expect("run direct commit outside repository");

    let mut proxied = context.base_command(env!("CARGO_BIN_EXE_git-autopen"), &context.root);
    let proxied = proxied
        .args(["commit", "--allow-empty", "-m", "outside repository"])
        .output()
        .expect("run proxied commit outside repository");

    assert_eq!(proxied.status.code(), direct.status.code());
    assert_eq!(proxied.stdout, direct.stdout);
    assert_eq!(proxied.stderr, direct.stderr);
}

fn generate_test_key(gpg_program: &Path, gpg_home: &OsStr) -> String {
    generate_key(
        gpg_program,
        gpg_home,
        "Autopen Test <autopen@example.test>",
        "sign",
    )
}

fn create_gpg_home(path: &Path) {
    fs::create_dir_all(path).expect("create isolated GnuPG home");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o700))
            .expect("secure isolated GnuPG home permissions");
    }
}

fn generate_key(gpg_program: &Path, gpg_home: &OsStr, identity: &str, usage: &str) -> String {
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
            "--status-fd",
            "1",
            "--quick-generate-key",
            identity,
            "ed25519",
            usage,
            "1d",
        ])
        .output()
        .expect("generate ephemeral OpenPGP test key");
    assert_success(&output, "generate ephemeral OpenPGP test key");

    stdout_text(&output)
        .lines()
        .find_map(|line| {
            let fields: Vec<_> = line.split_whitespace().collect();
            (fields.len() >= 4 && fields[0] == "[GNUPG:]" && fields[1] == "KEY_CREATED")
                .then(|| fields[3].to_ascii_uppercase())
        })
        .expect("GnuPG status output must include KEY_CREATED fingerprint")
}

fn find_gpg() -> PathBuf {
    if let Some(path) = find_on_path(executable_name("gpg").as_os_str()) {
        return path;
    }

    let output = Command::new("git")
        .arg("--exec-path")
        .output()
        .expect("query Git executable path");
    assert_success(&output, "query Git executable path");
    let exec_path = PathBuf::from(stdout_text(&output).trim());
    for ancestor in exec_path.ancestors() {
        let candidate = ancestor
            .join("usr")
            .join("bin")
            .join(executable_name("gpg"));
        if candidate.is_file() {
            return candidate;
        }
    }
    panic!("could not find GnuPG for integration tests");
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
    if !is_msys_gpg {
        return path.as_os_str().to_owned();
    }

    let native = path.to_string_lossy().replace('\\', "/");
    let bytes = native.as_bytes();
    if bytes.len() >= 3 && bytes[1] == b':' && bytes[2] == b'/' {
        let drive = char::from(bytes[0]).to_ascii_lowercase();
        return OsString::from(format!("/{drive}/{}", &native[3..]));
    }
    OsString::from(native)
}

#[cfg(not(windows))]
fn path_for_gpg(_program: &Path, path: &Path) -> OsString {
    path.as_os_str().to_owned()
}

fn unique_temp_directory() -> PathBuf {
    let timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("system time after Unix epoch")
        .as_nanos();
    let id = NEXT_TEMP_ID.fetch_add(1, Ordering::Relaxed);
    std::env::temp_dir().join(format!(
        "git-autopen-test-{}-{timestamp}-{id}",
        std::process::id()
    ))
}

fn stdout_text(output: &Output) -> String {
    String::from_utf8(output.stdout.clone()).expect("command stdout is UTF-8")
}

fn assert_success(output: &Output, operation: &str) {
    assert!(
        output.status.success(),
        "{operation} failed with {}\nstdout:\n{}\nstderr:\n{}",
        output.status,
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
}

#[cfg(windows)]
#[test]
fn translates_gnupg_home_only_for_msys_gpg_programs() {
    assert_eq!(
        path_for_gpg(
            Path::new(r"D:\Tools\PortableGit\usr\bin\gpg.exe"),
            Path::new(r"D:\Temp\home")
        ),
        OsString::from("/d/Temp/home")
    );
    assert_eq!(
        path_for_gpg(
            Path::new(r"C:\Program Files\GnuPG\bin\gpg.exe"),
            Path::new(r"C:\Temp\home")
        ),
        OsString::from(r"C:\Temp\home")
    );
}
