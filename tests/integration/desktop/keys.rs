use super::*;
#[cfg(unix)]
use std::ffi::{OsStr, OsString};
use std::path::PathBuf;

#[cfg(unix)]
#[test]
fn a_stalled_agent_does_not_hide_gpg_or_local_ssh_pairs() {
    let c = TestContext::new();
    generate_ssh(&c, "working");
    let socket = c.root.join("unresponsive.sock");
    let _listener = std::os::unix::net::UnixListener::bind(&socket).unwrap();
    // The test socket accepts connections into its backlog and never replies.
    let data = fields(
        request(&c, &["discover-keys", "auto", ""])
            .env("SSH_AUTH_SOCK", &socket)
            .run(),
    );
    assert!(data[5].contains("timed out"), "{}", data[5]);
    let mut keys = data[7..].chunks_exact(6);
    assert!(
        keys.clone()
            .any(|row| row[0] == "gpg" && row[1] == c.fingerprint)
    );
    assert!(keys.any(|row| row[0] == "ssh-file" && row[4].is_empty()));
}

#[test]
fn a_stalled_gpg_listing_does_not_hide_an_available_ssh_pair() {
    let c = TestContext::new();
    generate_ssh(&c, "working");
    let stalled = c.compile_fixture(
        "locked-keyring",
        r#"
        fn main() {
            if std::env::args().nth(1).as_deref() == Some("--version") {
                println!("gpg (GnuPG) 2.4");
                return;
            }
            std::thread::sleep(std::time::Duration::from_secs(15));
            panic!("a locked keyring was left running");
        }
    "#,
        &[],
    );
    let data = fields(engine(
        &c,
        &["discover-keys", "pick", stalled.to_str().unwrap()],
    ));
    assert!(data[4].contains("timed out"), "{}", data[4]);
    assert!(
        data[7..]
            .chunks_exact(6)
            .any(|row| row[0] == "ssh-file" && row[4].is_empty())
    );
}

#[test]
fn discovery_skips_clients_that_can_fingerprint_but_cannot_sign() {
    let c = TestContext::new();
    generate_ssh(&c, "demo");
    let old = c.compile_fixture(
        "ssh-keygen",
        r#"
        fn main() {
            let mut log = std::fs::OpenOptions::new().append(true).create(true)
                .open(std::env::var_os("CLIENT_TRACE").unwrap()).unwrap();
            use std::io::Write;
            writeln!(log, "{}", std::env::args().nth(1).unwrap()).unwrap();
            eprintln!("usage: ssh-keygen [-l] [-E hash]");
            std::process::exit(1);
        }
        "#,
        &[],
    );
    let inherited = std::env::var_os("PATH").unwrap();
    let path = std::env::join_paths(
        std::iter::once(c.root.clone()).chain(std::env::split_paths(&inherited)),
    )
    .unwrap();
    let trace = c.root.join("client.trace");
    let data = fields(
        request(&c, &["discover-keys", "auto", ""])
            .env("CLIENT_TRACE", &trace)
            .env("PATH", path)
            .run(),
    );
    let selected = Path::new(&data[6]);
    assert!(selected.is_absolute() && selected.is_file());
    assert_ne!(selected, old);
    assert_eq!(
        fs::read_to_string(trace)
            .unwrap()
            .lines()
            .collect::<Vec<_>>(),
        ["-?"]
    );
    assert!(
        data[7..]
            .chunks_exact(6)
            .any(|row| row[0] == "ssh-file" && row[4].is_empty())
    );
}

#[test]
fn desktop_finds_a_second_configured_keyring_when_the_preferred_one_is_empty() {
    let c = TestContext::new();
    let empty = c.compile_fixture(
        "empty-keyring",
        r#"
        fn main() {
            if std::env::args().nth(1).as_deref() == Some("--version") {
                println!("gpg (GnuPG) 2.4");
            }
        }
    "#,
        &[],
    );
    let fallback = c.compile_fixture(
        "other-keyring",
        include_str!("../../support/gpg_path_fixture.rs"),
        &[],
    );
    for (name, program) in [("gpg.openpgp.program", &empty), ("gpg.program", &fallback)] {
        c.git(["config", "--global", name])
            .arg(program)
            .checked("install isolated program hint");
    }
    let data = fields(
        request(&c, &["discover-keys", "auto", ""])
            .env("AUTOPEN_PATH_TRACE", c.root.join("used-program"))
            .env("AUTOPEN_REAL_GPG", &c.gpg_program)
            .run(),
    );
    assert_eq!(Path::new(&data[3]), fallback);
    assert_eq!(data[8], c.fingerprint);
    let explicit = fields(engine(
        &c,
        &["discover-keys", "pick", empty.to_str().unwrap()],
    ));
    assert_eq!(Path::new(&explicit[3]), empty);
    assert!(!explicit[7..].contains(&c.fingerprint));
}

#[test]
fn duplicate_public_copy_does_not_hide_a_pair_or_require_an_identity_for_proof() {
    let c = TestContext::new();
    let key = generate_ssh(&c, "team");
    fs::copy(key.with_extension("pub"), c.root.join(".ssh/00-copy.pub")).unwrap();
    c.git_ok(["config", "user.signingkey", "~/.ssh/00-copy.pub"]);
    let data = fields(engine(&c, &["discover-keys", "auto", ""]));
    let keys = data[7..]
        .chunks_exact(6)
        .filter(|key| key[0] == "ssh-file")
        .collect::<Vec<_>>();
    assert_eq!(keys.len(), 1);
    assert_eq!(&keys[0][4..], ["", "1"]);
    let run = |action: &str| engine(&c, &[action, "", "", &keys[0][1], "author", "ssh-file", ""]);
    assert_eq!(fields(run("test-sign")), ["verified"]);
    assert!(!run("configure").status.success());
    assert_eq!(open(&c, &c.repository).len(), 4);
}

pub(super) fn generate_ssh(context: &TestContext, name: &str) -> PathBuf {
    let dir = context.root.join(".ssh");
    fs::create_dir_all(&dir).unwrap();
    let file = dir.join(name);
    context
        .base_command("ssh-keygen", &context.root)
        .args(["-q", "-t", "ed25519", "-N", "", "-C", MATCH_EMAIL, "-f"])
        .arg(&file)
        .checked("generate an isolated SSH signing key");
    file
}

pub(super) fn ssh_fields(context: &TestContext, kind: &str) -> Vec<String> {
    let result = fields(engine(context, &["discover-keys", "auto", ""]));
    result[7..]
        .chunks_exact(6)
        .find(|item| item[0] == kind)
        .unwrap()
        .to_vec()
}

pub(super) fn choose(context: &TestContext, action: &str, fingerprint: &str, mode: &str) -> Output {
    engine(
        context,
        &[
            action,
            MATCH_NAME,
            MATCH_EMAIL,
            fingerprint,
            "committer",
            mode,
            "",
        ],
    )
}

#[test]
fn verify_checks_multiple_signatures_in_order_without_writing_refs_or_objects() {
    let c = TestContext::configured("author");
    let first = c.signed_commit("signed", MATCHING, MATCHING);
    let last = c.commit("unsigned", MATCHING, MATCHING);
    let objects = c.all_objects();
    let result = fields(engine(&c, &["verify", &first, &last, &first]));
    assert_eq!(
        result,
        [
            "verified",
            c.fingerprint.as_str(),
            "unverified",
            &c.fingerprint,
            "verified",
            &c.fingerprint
        ]
    );
    let mut args = vec!["verify"];
    args.extend(std::iter::repeat_n(first.as_str(), 128));
    assert_eq!(fields(engine(&c, &args)).len(), 256);
    args.push(&first);
    assert_refused(&engine(&c, &args), "Unsupported desktop request");
    assert_refused(
        &engine(&c, &["verify", &first, "HEAD"]),
        "invalid object ID",
    );
    assert_eq!(objects, c.all_objects());
    c.assert_unpublished(&last);
}

#[test]
fn discovery_matches_git_hints_and_testing_gpg_does_not_change_config_or_objects() {
    let c = TestContext::new();
    let tip = c.commit("testing", MATCHING, MATCHING);
    for (key, value) in [
        ("user.name", MATCH_NAME),
        ("user.email", MATCH_EMAIL),
        ("user.signingkey", &c.fingerprint),
    ] {
        c.git_ok(["config", "--local", key, value]);
    }
    let old = c.all_objects();
    let config = c.git_ok(["config", "--local", "--list"]).stdout;
    let trace = c.root.join("discovery.trace");
    let args = ["discover-keys", "pick", c.gpg_program.to_str().unwrap()];
    let data = fields(request(&c, &args).env("GIT_TRACE", &trace).run());
    let log = fs::read_to_string(trace).unwrap();
    let hints = log
        .lines()
        .filter(|line| {
            line.contains("git config ") && !line.contains("--global") && !line.contains("--local")
        })
        .count();
    assert_eq!(hints, 1, "{log}");
    assert_eq!(&data[..2], [MATCH_NAME, MATCH_EMAIL]);
    assert_eq!(data[7], "gpg");
    assert_eq!(data[8], c.fingerprint);
    // The key UID is deliberately different from the configured committer.
    // Preserve both so the desktop can explain the GitHub mismatch.
    assert_eq!(data[9], "History Signing Test <history-key@example.test>");
    assert_eq!(&data[11..13], ["", "1"]);
    assert_eq!(
        fields(choose(&c, "test-sign", &c.fingerprint, "auto")),
        ["verified"]
    );
    let data = fields(choose(&c, "public-key", &c.fingerprint, "auto"));
    assert_eq!(data.len(), 1);
    assert!(data[0].starts_with("-----BEGIN PGP PUBLIC KEY BLOCK-----"));
    assert!(!data[0].contains("PRIVATE"));
    assert_eq!(old, c.all_objects());
    assert_eq!(config, c.git_ok(["config", "--local", "--list"]).stdout);
    c.assert_unpublished(&tip);

    // A later empty or invalid value must clear an earlier valid hint.
    c.git_ok(["config", "--add", "user.name", "untrusted\nuser.email"]);
    c.git_ok(["config", "--add", "user.email", ""]);
    c.git_ok(["config", "--add", "user.signingkey", "different"]);
    c.git_ok(["config", "gpg.format", "ssh"]);
    let changed = fields(engine(&c, &args));
    assert_eq!(&changed[..3], ["", "", "ssh"]);
    assert_eq!(changed[12], "0");
}

#[test]
fn ssh_profiles_verify_signatures_and_repeat_cleanly_in_both_object_formats() {
    for format in ["sha1", "sha256"] {
        let c = TestContext::new_with_object_format(Some(format));
        let file = generate_ssh(&c, "team key");
        fs::write(
            c.root.join(".ssh/invalid.pub"),
            "ssh-ed25519 abc\nmalformed",
        )
        .unwrap();
        let tip = c.commit("signed with SSH", MATCHING, MATCHING);
        c.git_ok([
            "config",
            "--local",
            "user.signingkey",
            "~/.ssh/team key.pub",
        ]);
        c.git_ok(["config", "--local", "gpg.format", "ssh"]);
        c.git_ok(["config", "--local", "gpg.ssh.program", "must-not-run"]);
        let row = ssh_fields(&c, "ssh-file");
        assert_eq!(&row[2..], [MATCH_EMAIL, "ssh-ed25519", "", "1"]);
        let fingerprint = &row[1];
        assert!(fingerprint.starts_with("SHA256:"));
        let old = c.all_objects();
        assert_eq!(
            fields(choose(&c, "test-sign", fingerprint, "ssh-file")),
            ["verified"]
        );
        let public = fields(choose(&c, "public-key", fingerprint, "ssh-file"));
        let bytes = fs::read_to_string(file.with_extension("pub")).unwrap();
        assert_eq!(
            public,
            [bytes
                .split_ascii_whitespace()
                .take(2)
                .collect::<Vec<_>>()
                .join(" ")]
        );
        assert_eq!(open(&c, &c.repository).len(), 4);
        assert_eq!(
            fields(choose(&c, "configure", fingerprint, "ssh-file")),
            ["saved"]
        );
        let stored = open(&c, &c.repository);
        assert_eq!(&stored[6], fingerprint);
        assert_eq!(stored[9], "ssh:file");
        let preview = fields(engine(&c, &["preview"]));
        assert_eq!(preview[6], "1");
        assert_eq!(c.all_objects(), old);
        let applied = fields(engine(&c, &["apply", &signing_token(&preview)]));
        assert_ne!(applied[12], tip);
        c.assert_single_backup(&tip);
        assert!(
            stdout_text(&c.git_ok(["cat-file", "commit", "HEAD"])).contains("BEGIN SSH SIGNATURE")
        );
        let again = fields(engine(&c, &["preview"]));
        assert_eq!(&again[5..7], ["1", "0"]);
        // Verification works from the pinned public key even if the signer goes offline.
        fs::remove_file(file).unwrap();
        assert_eq!(fields(engine(&c, &["preview"])), again);
        assert_refused(
            &choose(&c, "test-sign", fingerprint, "ssh-keep"),
            "Only the public key",
        );
        assert_eq!(
            c.git_ok(["config", "--get", "gpg.ssh.program"])
                .stdout
                .trim_ascii_end(),
            b"must-not-run"
        );
    }
}

#[test]
fn discovery_marks_public_only_keys_and_rejects_a_changed_pair_before_moving_refs() {
    let c = TestContext::new();
    let file = generate_ssh(&c, "local");
    let old = c.commit("before", MATCHING, MATCHING);
    let fingerprint = &ssh_fields(&c, "ssh-file")[1];
    fields(choose(&c, "configure", fingerprint, "ssh-file"));
    let preview = fields(engine(&c, &["preview"]));
    let other = generate_ssh(&c, "other");
    fs::copy(other.with_extension("pub"), file.with_extension("pub")).unwrap();
    assert_refused(
        &engine(&c, &["apply", &signing_token(&preview)]),
        "changed or disappeared",
    );
    c.assert_unpublished(&old);
    fs::remove_file(&file).unwrap();
    fs::remove_file(other).unwrap();
    let row = ssh_fields(&c, "ssh-file");
    assert!(row[4].contains("Public key only"));
    assert_refused(
        &choose(&c, "configure", &row[1], "ssh-file"),
        "Only a public key",
    );
    assert_eq!(open(&c, &c.repository)[6], *fingerprint);
}

#[cfg(unix)]
struct DisposableAgent(std::process::Child);

#[cfg(unix)]
impl DisposableAgent {
    fn start(c: &TestContext, socket: &Path) -> Self {
        let agent = c
            .base_command("ssh-agent", &c.root)
            .args(["-D", "-a"])
            .arg(socket)
            .stdout(std::process::Stdio::null())
            .spawn()
            .unwrap();
        for _ in 0..100 {
            if socket.exists() {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        Self(agent)
    }
}

#[cfg(unix)]
impl Drop for DisposableAgent {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

/// Wrap the OpenSSH tools, so a test can count calls and make them fail.
#[cfg(unix)]
struct Tools<'a> {
    c: &'a TestContext,
    path: OsString,
    temporary: PathBuf,
}

#[cfg(unix)]
impl<'a> Tools<'a> {
    fn install(c: &'a TestContext) -> Self {
        use std::os::unix::fs::PermissionsExt;
        let bin = c.root.join("bin");
        let temporary = c.root.join("t");
        for dir in [&bin, &temporary] {
            fs::create_dir(dir).unwrap();
        }
        for name in ["ssh-keygen", "ssh-add", "ssh-agent"] {
            let real = find_on_path(name.as_ref()).unwrap();
            let script = format!(
                r#"#!/bin/sh
printf '%s %s %s\n' {name} "$$" "$*" >> "$HOME/tools.log"
case " $FAIL_TOOLS " in *" {name} "*) exit 1 ;; esac
exec '{}' "$@"
"#,
                real.display()
            );
            fs::write(bin.join(name), script).unwrap();
            fs::set_permissions(bin.join(name), fs::Permissions::from_mode(0o700)).unwrap();
        }
        let old = std::env::var_os("PATH").unwrap();
        let path =
            std::env::join_paths(std::iter::once(bin).chain(std::env::split_paths(&old))).unwrap();
        Self { c, path, temporary }
    }

    /// Commit, review and apply. Return the result and the calls it made.
    fn apply(&self, commits: usize, env: &[(&str, &OsStr)]) -> (Output, Vec<String>) {
        let c = self.c;
        let _ = fs::remove_file(c.root.join("publication"));
        for i in 0..commits {
            c.commit(&format!("commit {i}"), MATCHING, MATCHING);
        }
        let token = signing_token(&fields(engine(c, &["preview"])));
        let log = c.root.join("tools.log");
        let _ = fs::remove_file(&log);
        let mut command = request(c, &["apply", &token]);
        command
            .env("PATH", &self.path)
            .env("TMPDIR", &self.temporary);
        for (name, value) in env {
            command.env(name, value);
        }
        let result = command.run();
        let calls: Vec<_> = fs::read_to_string(log)
            .unwrap_or_default()
            .lines()
            .map(str::to_owned)
            .collect();
        // No agent, socket or directory outlives the operation.
        assert_eq!(fs::read_dir(&self.temporary).unwrap().count(), 0);
        for call in calls.iter().filter(|call| call.starts_with("ssh-agent ")) {
            let pid = call.split(' ').nth(1).unwrap();
            let alive = Command::new("kill")
                .args(["-0", pid])
                .stderr(std::process::Stdio::null())
                .status()
                .unwrap();
            assert!(!alive.success(), "{call} is still running");
        }
        (result, calls)
    }

    fn assert_verified(&self) {
        let ids = self.c.commits_oldest_first();
        let mut args = vec!["verify"];
        args.extend(ids.iter().map(String::as_str));
        let result = fields(engine(self.c, &args));
        assert!(result.chunks_exact(2).all(|row| row[0] == "verified"));
    }
}

#[cfg(unix)]
fn count(calls: &[String], tool: &str, text: &str) -> usize {
    calls
        .iter()
        .filter(|call| call.starts_with(&format!("{tool} ")) && call.contains(text))
        .count()
}

#[cfg(unix)]
#[test]
fn a_local_pair_signs_a_batch_through_one_private_agent() {
    use std::os::unix::fs::PermissionsExt;
    for kind in ["ed25519", "rsa", "ecdsa"] {
        let c = TestContext::new();
        let dir = c.root.join(".ssh");
        fs::create_dir(&dir).unwrap();
        let file = dir.join("key with spaces");
        c.base_command("ssh-keygen", &c.root)
            .args(["-q", "-t", kind, "-N", "", "-f"])
            .arg(&file)
            .checked("generate a disposable key");
        fields(choose(
            &c,
            "configure",
            &ssh_fields(&c, "ssh-file")[1],
            "ssh-file",
        ));
        let tools = Tools::install(&c);
        let private = file.to_str().unwrap();

        let (result, calls) = tools.apply(4, &[]);
        assert_success(&result, "sign a batch with a private agent");
        assert_eq!(count(&calls, "ssh-agent", "-D -a "), 1, "{calls:?}");
        assert_eq!(count(&calls, "ssh-add", private), 1, "{calls:?}");
        assert_eq!(count(&calls, "ssh-keygen", "-Y sign"), 0, "{calls:?}");
        tools.assert_verified();
        if kind != "ed25519" {
            continue;
        }

        // One commit is not worth an agent.
        let (result, calls) = tools.apply(1, &[]);
        assert_success(&result, "sign one commit");
        assert_eq!(count(&calls, "ssh-agent", ""), 0, "{calls:?}");
        assert_eq!(count(&calls, "ssh-keygen", "-Y sign"), 1, "{calls:?}");

        // Any failure to prepare the agent leaves signing to ssh-keygen.
        for failing in ["ssh-agent", "ssh-add"] {
            let (result, calls) = tools.apply(3, &[("FAIL_TOOLS", failing.as_ref())]);
            assert_success(&result, "sign without a private agent");
            assert_eq!(count(&calls, "ssh-agent", ""), 1, "{calls:?}");
            assert_eq!(count(&calls, "ssh-keygen", "-Y sign"), 3, "{calls:?}");
        }
        tools.assert_verified();

        // A key that the user's own agent already holds needs neither.
        let socket = c.root.join("agent.sock");
        let _agent = DisposableAgent::start(&c, &socket);
        let add = |key: &Path| {
            c.base_command("ssh-add", &c.root)
                .env("SSH_AUTH_SOCK", &socket)
                .arg(key)
                .checked("add a temporary identity");
        };
        add(&generate_ssh(&c, "unrelated"));
        let environment = [("SSH_AUTH_SOCK", socket.as_os_str())];
        let (result, calls) = tools.apply(2, &environment);
        assert_success(&result, "sign when the agent holds another key");
        assert_eq!(count(&calls, "ssh-agent", ""), 1, "{calls:?}");
        add(&file);
        for commits in [1, 3] {
            let (result, calls) = tools.apply(commits, &environment);
            assert_success(&result, "sign with the user's agent");
            assert_eq!(count(&calls, "ssh-agent", ""), 0, "{calls:?}");
            assert_eq!(count(&calls, "ssh-add", ""), 0, "{calls:?}");
            assert_eq!(count(&calls, "ssh-keygen", "-Y sign"), 0, "{calls:?}");
        }
        tools.assert_verified();

        // An agent that accepts connections but never answers is passed over.
        let stalled = c.root.join("stalled.sock");
        let _listener = std::os::unix::net::UnixListener::bind(&stalled).unwrap();
        let (result, calls) = tools.apply(2, &[("SSH_AUTH_SOCK", stalled.as_os_str())]);
        assert_success(&result, "sign beside a stalled agent");
        assert_eq!(count(&calls, "ssh-agent", ""), 1, "{calls:?}");
        tools.assert_verified();

        // A passphrase is asked for once per batch, by OpenSSH.
        c.base_command("ssh-keygen", &c.root)
            .args(["-q", "-p", "-P", "", "-N", "disposable passphrase", "-f"])
            .arg(&file)
            .checked("protect the disposable key");
        let askpass = c.root.join("askpass");
        let prompts = c.root.join("prompts");
        for (answer, works) in [("echo 'disposable passphrase'", true), ("exit 1", false)] {
            fs::write(
                &askpass,
                format!("#!/bin/sh\necho asked >> \"$HOME/prompts\"\n{answer}\n"),
            )
            .unwrap();
            fs::set_permissions(&askpass, fs::Permissions::from_mode(0o700)).unwrap();
            let _ = fs::remove_file(&prompts);
            let (result, calls) = tools.apply(
                3,
                &[
                    ("SSH_ASKPASS", askpass.as_os_str()),
                    ("SSH_ASKPASS_REQUIRE", "force".as_ref()),
                ],
            );
            let asked = fs::read_to_string(&prompts).unwrap().lines().count();
            if works {
                assert_success(&result, "unlock once");
                assert_eq!(asked, 1);
                assert_eq!(count(&calls, "ssh-keygen", "-Y sign"), 0, "{calls:?}");
                tools.assert_verified();
            } else {
                // The usual client reports why, after its own prompt.
                assert_refused(&result, "OpenSSH could not sign");
                assert_eq!(count(&calls, "ssh-keygen", "-Y sign"), 1, "{calls:?}");
                assert!(!c.root.join("publication").exists());
            }
        }
    }
}

#[cfg(unix)]
#[test]
fn a_private_agent_never_signs_with_a_key_other_than_the_selected_one() {
    let c = TestContext::new();
    let file = generate_ssh(&c, "selected");
    fields(choose(
        &c,
        "configure",
        &ssh_fields(&c, "ssh-file")[1],
        "ssh-file",
    ));
    let tools = Tools::install(&c);
    let other = generate_ssh(&c, "other");
    // Keep the pinned public half, but swap the private file beside it.
    fs::copy(&other, &file).unwrap();
    let (result, _) = tools.apply(3, &[]);
    assert!(!result.status.success());
    c.assert_unpublished(&c.rev_parse("HEAD"));
}

#[cfg(unix)]
#[test]
fn agent_signing_does_not_need_a_key_file_and_is_deduplicated() {
    let c = TestContext::new();
    let file = generate_ssh(&c, "id_ed25519");
    let socket = c.root.join("agent.sock");
    let _guard = DisposableAgent::start(&c, &socket);
    c.base_command("ssh-add", &c.root)
        .env("SSH_AUTH_SOCK", &socket)
        .arg(&file)
        .checked("add temporary agent identity");
    let call = |args: &[&str]| fields(request(&c, args).env("SSH_AUTH_SOCK", &socket).run());
    let data = call(&["discover-keys", "auto", ""]);
    let rows: Vec<_> = data[7..]
        .chunks_exact(6)
        .filter(|row| row[0].starts_with("ssh-"))
        .collect();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0][0], "ssh-agent");
    fs::remove_file(&file).unwrap();
    // A GUI user may have only the exported public half of an agent key,
    // possibly outside ~/.ssh. Browsing to it must still select the agent.
    let picked_file = c.root.join("exported signing key.pub");
    fs::copy(file.with_extension("pub"), &picked_file).unwrap();
    fs::remove_file(file.with_extension("pub")).unwrap();
    let picked = call(&["discover-keys", "ssh-pick", picked_file.to_str().unwrap()]);
    let picked_ssh: Vec<_> = picked[7..]
        .chunks_exact(6)
        .filter(|entry| entry[0].starts_with("ssh-"))
        .collect();
    assert_eq!(picked_ssh.len(), 1);
    assert_eq!(&picked_ssh[0][..2], &rows[0][..2]);
    assert_eq!(picked_ssh[0][4], "");
    let other = generate_ssh(&c, "other_key");
    fs::remove_file(&other).unwrap();
    let unrelated = call(&[
        "discover-keys",
        "ssh-pick",
        other.with_extension("pub").to_str().unwrap(),
    ]);
    let unrelated_ssh: Vec<_> = unrelated[7..]
        .chunks_exact(6)
        .filter(|entry| entry[0].starts_with("ssh-"))
        .collect();
    assert_eq!(unrelated_ssh.len(), 1);
    assert_eq!(unrelated_ssh[0][0], "ssh-pick");
    assert_ne!(unrelated_ssh[0][1], rows[0][1]);
    assert!(unrelated_ssh[0][4].contains("Public key only"));
    // Model a desktop launch that didn't inherit a shell socket. Only the
    // disposable agent under this test's home directory is reachable.
    std::os::unix::fs::symlink(&socket, c.root.join(".bitwarden-ssh-agent.sock")).unwrap();
    let gui = |args: &[&str]| fields(request(&c, args).env_remove("SSH_AUTH_SOCK").run());
    let discovered = gui(&["discover-keys", "auto", ""]);
    assert!(
        discovered[7..]
            .chunks_exact(6)
            .any(|row| row[0] == "ssh-agent" && row[1] == rows[0][1])
    );
    assert_eq!(
        gui(&["test-sign", "", "", &rows[0][1], "author", "ssh-agent", ""]),
        ["verified"]
    );
    let disabled = fields(engine(&c, &["discover-keys", "auto", ""]));
    assert!(
        !disabled[7..]
            .chunks_exact(6)
            .any(|row| row[0] == "ssh-agent")
    );
    assert!(disabled[5].contains("disabled"));
    let args = |action: &str| {
        call(&[
            action,
            MATCH_NAME,
            MATCH_EMAIL,
            &rows[0][1],
            "author",
            "ssh-agent",
            "",
        ])
    };
    assert_eq!(args("test-sign"), ["verified"]);
    assert_eq!(args("configure"), ["saved"]);
    for i in 0..11 {
        c.commit(&format!("Agent {i}"), MATCHING, MATCHING);
    }
    let tip = c.commit("Agent", MATCHING, MATCHING);
    let token = signing_token(&call(&["preview"]));
    assert_refused(&request(&c, &["apply", &token]).run(), "agent is disabled");
    c.assert_unpublished(&tip);
    // Verification still needs ssh-keygen, but signing must use the socket.
    use std::os::unix::fs::PermissionsExt;
    let wrapper = c.root.join("ssh-keygen");
    fs::write(
        &wrapper,
        r#"#!/bin/sh
if [ "$1 $2" = "-Y sign" ]; then
    [ -n "$AUTOPEN_TEST_SOCKET" ] || exit 1
    printf '%s\n' "$6" >> "$AUTOPEN_TEST_PATHS"
    export SSH_AUTH_SOCK="$AUTOPEN_TEST_SOCKET"
fi
exec "$REAL_KEYGEN" "$@"
"#,
    )
    .unwrap();
    fs::set_permissions(&wrapper, fs::Permissions::from_mode(0o700)).unwrap();
    let path = std::env::var_os("PATH").unwrap();
    let dirs = std::iter::once(c.root.clone()).chain(std::env::split_paths(&path));
    let path = std::env::join_paths(dirs).unwrap();
    let real = find_on_path(std::ffi::OsStr::new("ssh-keygen")).unwrap();
    fields(
        request(&c, &["apply", &token])
            .env("PATH", &path)
            .env("REAL_KEYGEN", &real)
            .env_remove("AUTOPEN_TEST_SOCKET")
            .env("SSH_AUTH_SOCK", &socket)
            .run(),
    );
    c.assert_single_backup(&tip);
    assert_eq!(call(&["preview"])[5], "12");
    let allowed = c.root.join("allowed_signers");
    fs::write(
        &allowed,
        format!("test {}", fs::read_to_string(picked_file).unwrap()),
    )
    .unwrap();
    for id in c.commits_oldest_first() {
        c.git([
            "-c",
            &format!("gpg.ssh.allowedSignersFile={}", allowed.display()),
            "verify-commit",
            &id,
        ])
        .checked("verify SSH agent signature");
    }

    // Acknowledge the verified publication before starting the next rewrite.
    fs::remove_file(c.root.join("publication")).unwrap();
    // Model a transport only the external OpenSSH client can reach.
    for i in 0..3 {
        c.commit(&format!("Fallback {i}"), MATCHING, MATCHING);
    }
    let token = signing_token(&call(&["preview"]));
    let trace = c.root.join("public-paths");
    fields(
        request(&c, &["apply", &token])
            .env("PATH", path)
            .env("REAL_KEYGEN", real)
            .env("SSH_AUTH_SOCK", c.root.join("unreachable"))
            .env("AUTOPEN_TEST_SOCKET", &socket)
            .env("AUTOPEN_TEST_PATHS", &trace)
            .run(),
    );
    let paths = fs::read_to_string(trace).unwrap();
    let paths: Vec<_> = paths.lines().collect();
    assert_eq!(paths.len(), 3);
    assert!(paths.iter().all(|path| *path == paths[0]));
    assert!(Path::new(paths[0]).is_absolute());
    assert!(!Path::new(paths[0]).exists());
}

#[test]
fn signing_refuses_to_collapse_distinct_merge_parents() {
    let c = TestContext::new();
    generate_ssh(&c, "team");
    let unsigned = c.commit("same content", MATCHING, MATCHING);
    let fingerprint = &ssh_fields(&c, "ssh-file")[1];
    fields(choose(&c, "configure", fingerprint, "ssh-file"));
    let preview = fields(engine(&c, &["preview"]));
    fields(engine(&c, &["apply", &signing_token(&preview)]));
    let signed = c.rev_parse("HEAD");
    assert_ne!(unsigned, signed);
    let before = c.backup_refs();
    fs::remove_file(c.root.join("publication")).unwrap();

    // A source branch and its SSH-signed copy can both be merged.
    // Re-signing the same bytes with Ed25519 reproduces the signed parent.
    let raw = c.raw_commit(&unsigned);
    let (tree, rest) = raw.split_once('\n').unwrap();
    let merge = c.write_commit_object(
        format!("{tree}\nparent {unsigned}\nparent {signed}\n{rest}").as_bytes(),
    );
    c.git_ok(["update-ref", "HEAD", &merge, &signed]);
    assert_eq!(c.commits_oldest_first().len(), 3);
    let review = fields(engine(&c, &["preview"]));
    let result = engine(&c, &["apply", &signing_token(&review)]);
    assert_eq!(
        c.commits_oldest_first().len(),
        3,
        "a signed copy cannot replace both parents"
    );
    assert_refused(&result, "collapse distinct commits");
    assert_eq!(c.rev_parse("HEAD"), merge);
    assert_eq!(c.backup_refs(), before);
    assert!(!c.root.join("publication").exists());
}

#[test]
fn signing_keeps_verified_openpgp_armor_without_a_checksum() {
    let c = TestContext::configured("author");
    let original = c.signed_commit("original", MATCHING, MATCHING);
    let raw = c.raw_commit(&original);
    let no_crc = raw
        .split_inclusive('\n')
        .filter(|line| !line.starts_with(" ="))
        .collect::<String>();
    let tip = c.write_commit_object(no_crc.as_bytes());
    let changed = c.write_commit_object(no_crc.replace("\n\noriginal", "\n\nchanged").as_bytes());
    assert_ne!(tip, changed);
    c.git_ok(["update-ref", "HEAD", &tip, &original]);
    c.assert_signed(&tip);
    let results = fields(engine(&c, &["verify", &tip, &changed]));
    assert_eq!((&*results[0], &*results[2]), ("verified", "unverified"));
    let preview = fields(engine(&c, &["preview"]));
    assert_eq!(&preview[5..7], ["1", "0"]);
    c.assert_unpublished(&tip);
}

#[test]
fn ssh_revocation_file_is_honored_even_with_a_pinned_public_key() {
    let c = TestContext::new();
    let key = generate_ssh(&c, "team");
    let fingerprint = &ssh_fields(&c, "ssh-file")[1];
    fields(choose(&c, "configure", fingerprint, "ssh-file"));
    c.commit("test revocation", MATCHING, MATCHING);
    let old = c.commit("for more than one commit", MATCHING, MATCHING);
    let preview = fields(engine(&c, &["preview"]));
    fields(engine(&c, &["apply", &signing_token(&preview)]));
    let tip = c.rev_parse("HEAD");
    fs::remove_file(c.root.join("publication")).unwrap();
    assert_eq!(fields(engine(&c, &["verify", &tip]))[0], "verified");
    let public = fs::read_to_string(key.with_extension("pub")).unwrap();
    fs::write(
        c.repository.join("allowed"),
        format!("git-autopen {public}"),
    )
    .unwrap();
    c.git_ok(["config", "gpg.ssh.allowedSignersFile", "allowed"]);
    c.git_ok(["verify-commit", &tip]);
    c.git_ok(["config", "gpg.ssh.revocationFile", "revoked keys"]);
    let revoked = c.repository.join("revoked keys");
    let other = generate_ssh(&c, "other");
    fs::copy(other.with_extension("pub"), &revoked).unwrap();
    assert_eq!(fields(engine(&c, &["verify", &tip]))[0], "verified");
    fs::write(&revoked, &public).unwrap();
    assert!(!c.git(["verify-commit", &tip]).run().status.success());
    let parent = c.rev_parse("HEAD^");
    let both = fields(engine(&c, &["verify", &tip, &parent]));
    assert_eq!((&*both[0], &*both[2]), ("unverified", "unverified"));
    let preview = fields(engine(&c, &["preview"]));
    assert_eq!(&preview[5..7], ["0", "2"]);
    assert_refused(
        &engine(&c, &["apply", &signing_token(&preview)]),
        "did not verify",
    );
    assert_eq!(c.rev_parse("HEAD"), tip);
    c.assert_single_backup(&old);
    assert!(!c.root.join("publication").exists());

    // OpenSSH also accepts binary key revocation lists.
    fs::remove_file(&revoked).unwrap();
    assert_eq!(fields(engine(&c, &["verify", &tip]))[0], "unverified");
    c.base_command("ssh-keygen", &c.repository)
        .args(["-k", "-f"])
        .arg(&revoked)
        .arg(key.with_extension("pub"))
        .checked("generate a key revocation list");
    assert_eq!(fields(engine(&c, &["verify", &tip]))[0], "unverified");
    fs::remove_file(&revoked).unwrap();
    c.base_command("ssh-keygen", &c.repository)
        .args(["-k", "-f"])
        .arg(&revoked)
        .arg(other.with_extension("pub"))
        .checked("generate a list for another key");
    let both = fields(engine(&c, &["verify", &tip, &parent]));
    assert_eq!((&*both[0], &*both[2]), ("verified", "verified"));
    // A malformed list rejects the key, as it does for Git.
    fs::write(&revoked, "not a key\n").unwrap();
    assert!(!c.git(["verify-commit", &tip]).run().status.success());
    assert_eq!(fields(engine(&c, &["verify", &tip]))[0], "unverified");
}
