use std::ffi::OsString;
use std::fs;
use std::process::{Command, Output, Stdio};

use crate::support::*;

const GPG_FORWARDER: &str = include_str!("../support/gpg_path_fixture.rs");

#[cfg(windows)]
#[test]
fn verbatim_gpg_paths_cannot_select_a_different_executable() {
    use std::os::windows::ffi::OsStrExt;
    let context = TestContext::configured("author");
    let ordinary = context.root.join("program");
    let literal = fs::canonicalize(&context.root).unwrap().join("program.");
    fs::create_dir(&ordinary).unwrap();
    fs::create_dir(&literal).unwrap();
    let ordinary_exe = ordinary.join("gpg.exe");
    let literal_exe = literal.join("gpg.exe");
    for (is_literal, target) in [(false, &ordinary_exe), (true, &literal_exe)] {
        // Compile to an ordinary path, then copy to the exact native target.
        let flags: &[&str] = if is_literal {
            &["--cfg", "literal"]
        } else {
            &[]
        };
        let binary = context.compile_fixture("gpg-forwarder", GPG_FORWARDER, flags);
        fs::copy(&binary, target).unwrap();
    }
    assert_ne!(
        fs::canonicalize(&ordinary_exe).unwrap(),
        fs::canonicalize(&literal_exe).unwrap()
    );
    let trace = context.root.join("gpg-path-trace");
    let setup = || {
        let mut command = context.setup_command();
        command
            .env("AUTOPEN_PATH_TRACE", &trace)
            .env("AUTOPEN_REAL_GPG", &context.gpg_program);
        command
    };
    let profile = || {
        let result = context.git_ok(["config", "--local", "--get", "autopen.profile"]);
        stdout_text(&result).trim_end().to_owned()
    };
    let before = profile();
    let rejected = setup().arg("--gpg-program").arg(&literal_exe).run();
    assert_refused(&rejected, "different executable");
    assert!(
        !trace.exists(),
        "executed a candidate before checking path semantics"
    );
    assert_eq!(profile(), before);

    for (key, path) in [
        ("gpg.openpgp.program", &literal_exe),
        ("gpg.program", &context.gpg_program),
    ] {
        context.git_ok([
            OsString::from("config"),
            OsString::from("--global"),
            OsString::from(key),
            path.as_os_str().to_owned(),
        ]);
    }
    setup().checked("skip unsafe global candidate for a usable fallback");
    assert!(!trace.exists());

    let safe_verbatim = fs::canonicalize(&ordinary_exe).unwrap();
    setup()
        .arg("--gpg-program")
        .arg(&safe_verbatim)
        .checked("accept equivalent verbatim GnuPG path");
    context.commit("root", MATCHING, MATCHING);
    context
        .apply()
        .env("AUTOPEN_PATH_TRACE", &trace)
        .env("AUTOPEN_REAL_GPG", &context.gpg_program)
        .checked("same executable signs and verifies after normalization");
    context.assert_signed("HEAD");
    let markers = fs::read_to_string(&trace).unwrap();
    assert!(markers.lines().count() >= 4);
    assert!(markers.lines().all(|marker| marker == "ordinary"));
    fs::remove_file(&trace).unwrap();

    let mut fields: Vec<_> = profile().split(':').map(str::to_owned).collect();
    fields[6] = literal_exe
        .as_os_str()
        .encode_wide()
        .flat_map(u16::to_le_bytes)
        .map(|byte| format!("{byte:02x}"))
        .collect();
    let unsafe_profile = fields.join(":");
    context.git_ok(["config", "--local", "autopen.profile", &unsafe_profile]);
    let original = context.rev_parse("HEAD");
    let objects = context.all_objects();
    let backups = context.backup_refs();
    for args in [&["sign-history"][..], &["sign-history", "--apply"]] {
        assert_refused(
            &context
                .autopen(args)
                .env("AUTOPEN_PATH_TRACE", &trace)
                .env("AUTOPEN_REAL_GPG", &context.gpg_program)
                .run(),
            "different executable",
        );
        assert!(!trace.exists());
        assert_eq!(context.rev_parse("HEAD"), original);
        assert_eq!(context.all_objects(), objects);
        assert_eq!(context.backup_refs(), backups);
        assert_eq!(profile(), unsafe_profile);
    }
}

#[test]
fn gpg_discovery_stops_after_the_first_usable_program() {
    let context = TestContext::new();
    let wrapper = context.compile_fixture(
        "git-discovery",
        include_str!("../support/git_discovery.rs"),
        &[],
    );
    let configure_program = |key: &str, program: &std::path::Path| {
        context.git_ok([
            OsString::from("config"),
            OsString::from("--global"),
            OsString::from(key),
            program.as_os_str().to_owned(),
        ]);
    };
    let setup = || {
        let mut command = context.setup_command();
        command.env("GIT_AUTOPEN_GIT", &wrapper);
        command
    };

    configure_program("gpg.openpgp.program", &context.gpg_program);
    setup()
        .env("AUTOPEN_TEST_REJECT_GIT_ARGUMENT", "gpg.program")
        .checked("usable preferred program does not depend on legacy discovery");
    let preferred_profile = context.git_ok(["config", "--local", "--get", "autopen.profile"]);

    let missing = context.root.join(executable_name("missing-gpg"));
    configure_program("gpg.openpgp.program", &missing);
    configure_program("gpg.program", &context.gpg_program);
    setup()
        .env("AUTOPEN_TEST_REJECT_GIT_ARGUMENT", "unused-argument")
        .checked("invalid preferred candidate falls back to usable legacy program");
    let legacy_profile = context.git_ok(["config", "--local", "--get", "autopen.profile"]);
    assert_eq!(legacy_profile.stdout, preferred_profile.stdout);

    let explicit = setup()
        .arg("--gpg-program")
        .arg(&missing)
        .env("AUTOPEN_TEST_REJECT_GIT_ARGUMENT", "gpg.openpgp.program")
        .run();
    assert_refused(&explicit, "requested GnuPG program");
    assert!(explicit.stdout.is_empty());
    let after_failure = context.git_ok(["config", "--local", "--get", "autopen.profile"]);
    assert_eq!(after_failure.stdout, preferred_profile.stdout);
}

#[test]
fn automatic_discovery_tries_later_path_entries_after_an_unusable_gpg() {
    let context = TestContext::new();
    let first = context.root.join("first");
    let second = context.root.join("second");
    fs::create_dir(&first).unwrap();
    fs::create_dir(&second).unwrap();

    let name = executable_name("gpg");
    fs::copy(regression_driver(), first.join(&name)).unwrap();
    let program = second.join(&name);
    let forwarder = context.compile_fixture("gpg-forwarder", GPG_FORWARDER, &[]);
    fs::copy(forwarder, &program).unwrap();
    let inherited_path = std::env::var_os("PATH").unwrap();
    let path = std::env::join_paths(
        [first, second]
            .into_iter()
            .chain(std::env::split_paths(&inherited_path)),
    )
    .unwrap();
    let trace = context.root.join("path-trace");
    let setup = || {
        let mut command = context.setup_command();
        command
            .env("PATH", &path)
            .env("AUTOPEN_PATH_TRACE", &trace)
            .env("AUTOPEN_REAL_GPG", &context.gpg_program);
        command
    };

    let explicit = setup().args(["--gpg-program", "gpg"]).run();
    assert_eq!(explicit.status.code(), Some(2));
    assert!(!trace.exists());

    setup().checked("skip unusable gpg earlier on PATH");
    assert!(fs::read_to_string(&trace).unwrap().lines().count() >= 2);
}

fn output_with_closed_stdout(mut command: Command) -> Output {
    let mut child = command
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("start command with a closed output consumer");
    drop(child.stdout.take());
    child.wait_with_output().expect("wait after closing stdout")
}

#[test]
fn setup_output_failure_reports_that_configuration_was_saved() {
    let context = TestContext::new();
    let mut setup = context.setup_command();
    setup.arg("--gpg-program").arg(&context.gpg_program);
    let result = output_with_closed_stdout(setup);
    let stored = context.git_ok(["config", "--local", "--get", "autopen.profile"]);
    assert!(stdout_text(&stored).contains(&context.fingerprint));
    assert_eq!(result.status.code(), Some(2));
    let diagnostic = String::from_utf8_lossy(&result.stderr);
    assert!(
        diagnostic.contains("configuration was saved"),
        "{diagnostic}"
    );
    assert!(diagnostic.contains("could not write"), "{diagnostic}");
    assert!(!diagnostic.contains("panicked"), "{diagnostic}");
}

#[test]
fn apply_output_failure_reports_committed_refs_and_backup() {
    let context = TestContext::configured("author");
    let original = context.commit("root", MATCHING, MATCHING);
    let result = output_with_closed_stdout(context.apply());
    let rewritten = context.rev_parse("HEAD");
    assert_ne!(rewritten, original);
    let backups = context.backup_refs();
    assert_eq!(backups.len(), 1);
    assert_eq!(backups[0].1, original);
    context.assert_signed(&rewritten);
    assert_eq!(result.status.code(), Some(2));
    let diagnostic = String::from_utf8_lossy(&result.stderr);
    for expected in [
        "history was rewritten",
        "could not write",
        "refs/heads/main",
        &original,
        &rewritten,
        &backups[0].0,
    ] {
        assert!(
            diagnostic.contains(expected),
            "missing {expected}: {diagnostic}"
        );
    }
    assert!(!diagnostic.contains("panicked"), "{diagnostic}");
}

#[test]
fn configured_identity_field_controls_historical_matching() {
    let context = TestContext::configured("committer");
    let unmatched_tip = context.commit("only author matches", MATCHING, OTHER);
    let no_matches = context
        .apply()
        .checked("apply history with no committer matches");
    assert!(stdout_text(&no_matches).contains("No history changes are needed"));
    context.assert_unpublished(&unmatched_tip);

    context.commit("committer matches", OTHER, MATCHING);

    context.apply().checked("apply committer matching");
    let commits = context.commits_oldest_first();
    context.assert_unsigned(&commits[0]);
    context.assert_signed(&commits[1]);
}

#[test]
fn fixtures_ignore_inherited_templates_and_repository_defaults() {
    let context = TestContext::new();
    let templates = context.root.join("inherited-templates");
    let hooks = templates.join("hooks");
    fs::create_dir_all(&hooks).unwrap();
    let hook = hooks.join("pre-commit");
    fs::write(
        &hook,
        b"#!/bin/sh\necho inherited-template-hook >&2\nexit 1\n",
    )
    .unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&hook, fs::Permissions::from_mode(0o700)).unwrap();
    }
    // A separate test process safely supplies hostile inherited defaults without
    // mutating this process's environment or recursively invoking this test.
    let child = Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "history::large_non_utf8_commit_preserves_every_unsigned_byte",
            "--test-threads=1",
        ])
        .env("GIT_TEMPLATE_DIR", templates)
        .env("GIT_DEFAULT_HASH", "sha256")
        .env("GIT_DEFAULT_REF_FORMAT", "reftable")
        .checked("run isolated fixture with inherited templates and alternate defaults");
    assert!(stdout_text(&child).contains("1 passed"));
}

#[test]
fn setup_is_repository_local_and_unconfigured_history_fails_closed() {
    let context = TestContext::new();
    let outside_repository = context.autopen_at(&context.root, ["sign-history"]).run();
    assert_eq!(outside_repository.status.code(), Some(2));
    assert!(outside_repository.stdout.is_empty());
    let outside_error = String::from_utf8_lossy(&outside_repository.stderr);
    assert!(outside_error.contains("must run inside a Git repository"));
    assert!(!outside_error.contains("--local"));

    context.commit("fixture commit", MATCHING, MATCHING);
    assert_refused(&context.preview().run(), "not configured");

    context.setup("either");
    let profile = context.git_ok(["config", "--local", "--get-all", "autopen.profile"]);
    assert_eq!(stdout_text(&profile).lines().count(), 1);
    assert!(stdout_text(&profile).starts_with("v2:"));
    assert!(stdout_text(&profile).contains(":either:"));
    let global = fs::read(&context.global_config).expect("read isolated global config");
    assert!(global.is_empty());

    let head = context.rev_parse("HEAD");
    context.git_ok(["config", "--local", "--add", "autopen.profile", "duplicate"]);
    let ambiguous = context.apply().run();
    assert_refused(
        &ambiguous,
        "expected exactly one autopen.profile value, found 2",
    );
    context.assert_unpublished(&head);
}

#[test]
fn explicit_config_scopes_survive_an_inherited_git_config_file() {
    let context = TestContext::new();
    let alternate = context.root.join("alternate.gitconfig");
    let contents = b"[autopen]\n\tprofile = invalid-alternate-profile\n";
    fs::write(&alternate, contents).unwrap();
    context.commit("root", MATCHING, MATCHING);
    let preview = || context.preview().env("GIT_CONFIG", &alternate).run();
    let unconfigured = preview();
    assert_refused(&unconfigured, "not configured");

    // Automatic discovery also reads the explicitly selected global config.
    context.git_ok([
        OsString::from("config"),
        OsString::from("--global"),
        OsString::from("gpg.openpgp.program"),
        context.gpg_program.as_os_str().to_owned(),
    ]);
    context
        .autopen([
            "setup",
            "--name",
            MATCH_NAME,
            "--email",
            MATCH_EMAIL,
            "--fingerprint",
            &context.fingerprint,
        ])
        .env("GIT_CONFIG", &alternate)
        .checked("save a repository-local profile");
    let configured = preview();
    assert_success(&configured, "read the repository-local profile");
    assert!(stdout_text(&configured).contains("Matching commits to sign: 1"));
    assert_eq!(fs::read(alternate).unwrap(), contents);
}
