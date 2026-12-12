use std::ffi::OsString;
use std::fs;
use std::process::Command;

use crate::support::*;

#[test]
fn textmode_cannot_make_message_line_endings_interchangeable() {
    let context = TestContext::configured("author");
    let options = context.root.join("gnupg").join("gpg.conf");
    fs::write(options, "textmode\n").unwrap();
    context.commit("first line\nsecond line", MATCHING, MATCHING);
    context.apply().checked("sign commit with textmode enabled");
    context.assert_signed("HEAD");

    let raw = context.raw_commit("HEAD");
    let modified = raw.replacen("first line\nsecond line", "first line\r\nsecond line", 1);
    assert_ne!(modified, raw);
    let changed = context.write_commit_object(modified.as_bytes());
    assert_eq!(context.signature_details(&changed).0, "B");
}

#[test]
fn additional_gnupg_signers_fail_before_objects_are_written() {
    let context = TestContext::new();
    let other = generate_key(
        &context.gpg_program,
        &context.gpg_home,
        "Additional Signer <additional@example.test>",
    );
    let options = context.root.join("gnupg").join("gpg.conf");
    fs::write(&options, format!("local-user {other}\n")).unwrap();
    context.setup("author");
    context.commit("single signer required", MATCHING, MATCHING);
    let tip = context.rev_parse("HEAD");
    let objects = context.all_objects();
    let rejected = context.apply().run();
    assert_eq!(rejected.status.code(), Some(2));
    let error = String::from_utf8_lossy(&rejected.stderr);
    assert!(error.contains("multiple signatures"), "{error}");
    assert!(error.contains("local-user"), "{error}");
    assert_eq!(context.rev_parse("HEAD"), tip);
    assert_eq!(context.all_objects(), objects);
    assert!(context.backup_refs().is_empty());

    // A default signing preference is overridden by the profile fingerprint.
    fs::write(&options, format!("default-key {other}\n")).unwrap();
    context.apply().checked("profile overrides default-key");
    context.assert_signed("HEAD");
    let signed = context.rev_parse("HEAD");
    context
        .apply()
        .checked("repeat uses configured certificate");
    assert_eq!(context.rev_parse("HEAD"), signed);
    assert_eq!(context.backup_refs().len(), 1);
}

#[test]
fn parallel_verification_failure_finishes_all_workers_before_returning() {
    let context = TestContext::configured("author");
    for index in 0..32 {
        context.commit(&format!("matching commit {index}"), MATCHING, MATCHING);
    }
    let original = context.rev_parse("HEAD");
    let wrapper = context.compile_fixture(
        "git-parallel-verify-fault",
        include_str!("../support/git_verify_fault.rs"),
        &[],
    );
    let evidence = context.root.join("verified-partitions");
    fs::create_dir(&evidence).unwrap();
    let result = context
        .apply()
        .env("GIT_AUTOPEN_GIT", &wrapper)
        .env("AUTOPEN_TEST_VERIFY_FAULT", "parallel-malformed")
        .env("AUTOPEN_TEST_FINGERPRINT", &context.fingerprint)
        .env("AUTOPEN_TEST_VERIFIED_RECORDS", &evidence)
        .run();
    assert_eq!(result.status.code(), Some(2));
    assert!(result.stdout.is_empty());
    assert!(String::from_utf8_lossy(&result.stderr).contains("unknown signature status"));
    context.assert_unpublished(&original);
    assert!(evidence.join("failure-claimed").is_file());
    let mut verified = Vec::new();
    for entry in fs::read_dir(evidence).unwrap() {
        let path = entry.unwrap().path();
        if path.extension().is_some_and(|extension| extension == "txt") {
            let records = fs::read_to_string(path).unwrap();
            verified.extend(
                records
                    .lines()
                    .map(|line| line.split('\0').next().unwrap().to_owned()),
            );
        }
    }
    verified.sort();
    verified.dedup();
    assert_eq!(
        verified.len(),
        32,
        "all partitions finished real verification before the command returned"
    );
    context
        .apply()
        .checked("retry after a parallel verification failure");
    assert_ne!(context.rev_parse("HEAD"), original);
    context.assert_single_backup(&original);
}

#[test]
fn later_batch_verification_failures_leave_refs_unchanged() {
    let context = TestContext::configured("author");
    context.commit("root", MATCHING, MATCHING);
    let original = context.commit("child", MATCHING, MATCHING);
    let wrapper = context.compile_fixture(
        "git-verify-fault",
        include_str!("../support/git_verify_fault.rs"),
        &[],
    );
    for (mode, expected) in [
        ("missing", "no signature verification result"),
        ("reordered", "unexpected commit"),
        ("malformed", "unknown signature status"),
        (
            "bad-status",
            "did not verify with the configured fingerprint",
        ),
        (
            "wrong-fingerprint",
            "did not verify with the configured fingerprint",
        ),
    ] {
        let evidence = context.root.join(format!("verified-{mode}.txt"));
        let result = context
            .apply()
            .env("GIT_AUTOPEN_GIT", &wrapper)
            .env("AUTOPEN_TEST_VERIFY_FAULT", mode)
            .env("AUTOPEN_TEST_FINGERPRINT", &context.fingerprint)
            .env("AUTOPEN_TEST_VERIFIED_RECORDS", &evidence)
            .run();
        assert_eq!(result.status.code(), Some(2), "mode {mode}");
        assert!(result.stdout.is_empty(), "mode {mode}");
        let error = String::from_utf8_lossy(&result.stderr);
        assert!(error.contains(expected), "mode {mode}: {error}");
        assert_eq!(context.rev_parse("HEAD"), original, "mode {mode}");
        assert!(context.backup_refs().is_empty(), "mode {mode}");
        let verified =
            fs::read_to_string(evidence).expect("real verifier accepted both new objects");
        let oids: Vec<_> = verified
            .lines()
            .map(|line| line.split('\0').next().unwrap())
            .collect();
        assert_eq!(oids.len(), 2);
        // The unchanged branch is the result of rejecting the faulty response,
        // not a signing failure before verification was reached.
        for oid in oids {
            context.assert_signed(oid);
        }
    }
    context
        .apply()
        .checked("retry after failed batch verification");
    assert_ne!(context.rev_parse("HEAD"), original);
    context.assert_single_backup(&original);
}

#[test]
fn signed_descendants_across_batch_boundaries_are_resigned_and_reused() {
    let context = TestContext::configured("author");
    let mut input = String::new();
    // Place existing signatures on each side of the 128-entry boundary, with
    // unsigned nonmatching descendants between them and a matching root.
    for index in 0..127 {
        let (name, email) = if index == 0 { MATCHING } else { OTHER };
        let message = format!("commit {index}\n");
        input.push_str(&format!(
            "commit refs/heads/main\nmark :{}\nauthor {name} <{email}> 1700000000 +0000\ncommitter {OTHER_NAME} <{OTHER_EMAIL}> 1700000001 +0000\ndata {}\n{message}",
            index + 1, message.len()
        ));
        if index != 0 {
            input.push_str(&format!("from :{index}\n"));
        }
        input.push('\n');
    }
    input.push_str("done\n");
    context
        .git(["fast-import", "--quiet", "--done"])
        .checked_with_input(input.as_bytes(), "import unsigned boundary fixture");
    let first_signed = context.signed_commit("signed at index 127", MATCHING, OTHER);
    let original = context.signed_commit("signed at index 128", MATCHING, OTHER);
    context.assert_signed(&first_signed);
    context.assert_signed(&original);
    let before = context.history_snapshot();
    let objects = context.all_objects();
    let preview = context
        .preview()
        .checked("preview boundary-spanning rewrite");
    for expected in [
        "Reachable commits: 129",
        "Matching commits: 3",
        "Already signed with configured key: 2",
        "Matching commits to sign: 3",
        "Unsigned descendants to recreate: 126",
    ] {
        assert!(
            stdout_text(&preview).contains(expected),
            "missing {expected}"
        );
    }
    assert_eq!(context.rev_parse("HEAD"), original);
    assert_eq!(context.all_objects(), objects);
    assert!(context.backup_refs().is_empty());
    context.apply().checked("apply boundary-spanning rewrite");
    let commits = context.commits_oldest_first();
    assert_eq!(commits.len(), 129);
    assert_ne!(commits[127], first_signed);
    assert_ne!(commits[128], original);
    for index in [0, 127, 128] {
        context.assert_signed(&commits[index]);
    }
    assert_eq!(context.history_snapshot(), before);
    let parents = context.git_ok(["rev-list", "--reverse", "--parents", "HEAD"]);
    for (index, line) in stdout_text(&parents).lines().enumerate() {
        let fields: Vec<_> = line.split_whitespace().collect();
        if index == 0 {
            assert_eq!(fields, [commits[0].as_str()]);
        } else {
            assert_eq!(
                fields,
                [commits[index].as_str(), commits[index - 1].as_str()]
            );
        }
    }
    let backups = context.backup_refs();
    assert_eq!(backups.len(), 1);
    assert_eq!(backups[0].1, original);
    let repeat = context.apply().checked("repeat boundary-spanning rewrite");
    assert!(stdout_text(&repeat).contains("Already signed with configured key: 3"));
    assert!(stdout_text(&repeat).contains("No history changes are needed"));
    assert_eq!(context.rev_parse("HEAD"), commits[128]);
    assert_eq!(context.backup_refs(), backups);
}

#[test]
fn matching_signed_descendant_is_resigned_when_its_parent_changes() {
    let context = TestContext::configured("author");
    context.commit("unsigned matching parent", MATCHING, OTHER);
    let old_tip = context.signed_commit("already signed matching child", MATCHING, OTHER);
    context.assert_signed(&old_tip);

    let preview = context
        .preview()
        .checked("preview signed descendant rewrite");
    let preview_text = stdout_text(&preview);
    assert!(preview_text.contains("Matching commits: 2"));
    assert!(preview_text.contains("Already signed with configured key: 1"));
    assert!(preview_text.contains("Matching commits to sign: 2"));

    context.apply().checked("resign matching descendant");
    let new_tip = context.rev_parse("HEAD");
    assert_ne!(new_tip, old_tip);
    let commits = context.commits_oldest_first();
    assert_eq!(commits.len(), 2);
    for oid in commits {
        context.assert_signed(&oid);
    }
    assert_eq!(context.backup_refs()[0].1, old_tip);
}

#[test]
fn refuses_to_invalidate_a_nonmatching_existing_signature() {
    let context = TestContext::configured("author");
    context.commit("matching ancestor", MATCHING, MATCHING);
    let signed_tip = context.signed_commit("signed other descendant", OTHER, OTHER);

    assert_refused(
        &context.apply().run(),
        "invalidating its existing signature",
    );
    assert_eq!(context.rev_parse("HEAD"), signed_tip);
    context.assert_signed(&signed_tip);
    assert!(context.backup_refs().is_empty());
}

fn signed_merge_tag_fixture(matching_base: bool) -> (TestContext, String, String) {
    let context = TestContext::configured("author");
    context.commit(
        "base",
        if matching_base { MATCHING } else { OTHER },
        MATCHING,
    );

    context.git_ok(["checkout", "-b", "tagged-feature"]);
    let feature_tip = context.commit("tagged feature commit", OTHER, OTHER);
    let mut gpg_program = OsString::from("gpg.openpgp.program=");
    gpg_program.push(context.gpg_program.as_os_str());
    context.git_ok([
        OsString::from("-c"),
        OsString::from("gpg.format=openpgp"),
        OsString::from("-c"),
        gpg_program.clone(),
        OsString::from("-c"),
        OsString::from(format!("user.name={OTHER_NAME}")),
        OsString::from("-c"),
        OsString::from(format!("user.email={OTHER_EMAIL}")),
        OsString::from("tag"),
        OsString::from("--sign"),
        OsString::from("--local-user"),
        OsString::from(&context.fingerprint),
        OsString::from("--message=signed feature tag"),
        OsString::from("signed-feature"),
        OsString::from(&feature_tip),
    ]);

    context.git_ok(["checkout", "main"]);
    context.commit("main side commit", MATCHING, OTHER);
    context.git_ok([
        OsString::from("-c"),
        OsString::from("commit.gpgSign=false"),
        OsString::from("-c"),
        OsString::from("gpg.format=openpgp"),
        OsString::from("-c"),
        gpg_program,
        OsString::from("-c"),
        OsString::from(format!("user.name={OTHER_NAME}")),
        OsString::from("-c"),
        OsString::from(format!("user.email={OTHER_EMAIL}")),
        OsString::from("merge"),
        OsString::from("--no-ff"),
        OsString::from("--message=merge signed tag"),
        OsString::from("signed-feature"),
    ]);
    let old_tip = context.rev_parse("HEAD");
    assert!(context.raw_commit(&old_tip).contains("mergetag object "));
    (context, old_tip, feature_tip)
}

#[test]
fn refuses_to_rewrite_an_affected_signed_merge_tag() {
    let (context, old_tip, feature_tip) = signed_merge_tag_fixture(true);
    assert_refused(&context.apply().run(), "signed merge tag");
    context.assert_unpublished(&old_tip);
    assert_eq!(
        context.rev_parse("refs/tags/signed-feature^{}"),
        feature_tip
    );
}

#[test]
fn preserves_signed_merge_tag_when_only_the_other_parent_changes() {
    let (context, old_tip, feature_tip) = signed_merge_tag_fixture(false);
    let old_raw = context.raw_commit(&old_tip);
    let old_tree = context.rev_parse("HEAD^{tree}");
    let old_main_parent = context.rev_parse("HEAD^1");
    context
        .apply()
        .checked("rewrite the untagged parent of a merge");
    let new_tip = context.rev_parse("HEAD");
    let new_raw = context.raw_commit(&new_tip);
    let mergetag = |raw: &str| {
        raw.lines()
            .skip_while(|line| !line.starts_with("mergetag "))
            .take_while(|line| line.starts_with("mergetag ") || line.starts_with(' '))
            .map(str::to_owned)
            .collect::<Vec<_>>()
    };
    assert_eq!(mergetag(&old_raw), mergetag(&new_raw));
    assert_ne!(context.rev_parse("HEAD^1"), old_main_parent);
    assert_eq!(context.rev_parse("HEAD^2"), feature_tip);
    assert_eq!(context.rev_parse("HEAD^{tree}"), old_tree);
    context.git_ok(["fsck", "--no-dangling"]);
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
        MATCHING,
        MATCHING,
        &other_fingerprint,
    );

    context.apply().checked("replace alternate signature");
    let new_tip = context.rev_parse("HEAD");
    assert_ne!(new_tip, old_tip);
    context.assert_signed(&new_tip);
}

#[test]
fn corrupted_matching_signature_is_replaced_instead_of_treated_as_verified() {
    let context = TestContext::configured("author");
    let signed_tip = context.signed_commit("signed payload", MATCHING, MATCHING);
    let corrupted_raw =
        context
            .raw_commit(&signed_tip)
            .replacen("signed payload", "broken payload", 1);
    let corrupted_tip = context.write_commit_object(corrupted_raw.as_bytes());
    context.git_ok(["update-ref", "refs/heads/main", &corrupted_tip, &signed_tip]);
    assert_eq!(context.signature_details(&corrupted_tip).0, "B");

    let preview = context
        .preview()
        .checked("preview corrupted signature replacement");
    let preview_text = stdout_text(&preview);
    assert!(preview_text.contains("Already signed with configured key: 0"));
    assert!(preview_text.contains("Matching commits to sign: 1"));

    context.apply().checked("replace corrupted signature");
    let rewritten_tip = context.rev_parse("HEAD");
    assert_ne!(rewritten_tip, corrupted_tip);
    context.assert_signed(&rewritten_tip);
}

#[test]
fn offline_primary_signs_and_verifies_through_a_secret_subkey() {
    let source = TestContext::new();
    Command::new(&source.gpg_program)
        .env("GNUPGHOME", &source.gpg_home)
        .args([
            "--batch",
            "--no-tty",
            "--pinentry-mode",
            "loopback",
            "--passphrase",
            "",
            "--quick-add-key",
            &source.fingerprint,
            "ed25519",
            "sign",
            "1d",
        ])
        .checked("create ephemeral signing subkey");
    let export = Command::new(&source.gpg_program)
        .env("GNUPGHOME", &source.gpg_home)
        .args([
            "--batch",
            "--pinentry-mode",
            "loopback",
            "--passphrase",
            "",
            "--export-secret-subkeys",
            &source.fingerprint,
        ])
        .run();
    // Never include secret fixture bytes in failure output.
    assert!(
        export.status.success(),
        "could not export ephemeral subkey: {}",
        String::from_utf8_lossy(&export.stderr)
    );
    assert!(!export.stdout.is_empty());
    let mut offline = TestContext::new();
    offline.fingerprint.clone_from(&source.fingerprint);
    Command::new(&offline.gpg_program)
        .env("GNUPGHOME", &offline.gpg_home)
        .args(["--batch", "--import"])
        .checked_with_input(
            &export.stdout,
            "import ephemeral signing subkey without primary secret",
        );
    let listing = Command::new(&offline.gpg_program)
        .env("GNUPGHOME", &offline.gpg_home)
        .args([
            "--batch",
            "--with-colons",
            "--list-secret-keys",
            &offline.fingerprint,
        ])
        .checked("inspect offline primary fixture");
    assert!(
        stdout_text(&listing).lines().any(|line| {
            let fields: Vec<_> = line.split(':').collect();
            fields.first() == Some(&"sec") && fields.get(14) == Some(&"#")
        }),
        "primary secret must be absent in the signing keyring"
    );
    offline.setup("author");
    offline.commit("subkey fixture", MATCHING, MATCHING);
    offline.apply().checked("sign with offline primary");
    let tip = offline.rev_parse("HEAD");
    offline.assert_signed(&tip);
    offline.apply().checked("reuse subkey signature");
    assert_eq!(offline.rev_parse("HEAD"), tip);
    assert_eq!(offline.backup_refs().len(), 1);
}

#[test]
fn display_configuration_does_not_break_signature_verification() {
    let context = TestContext::configured("author");
    let old_tip = context.commit("matching commit", MATCHING, MATCHING);
    for (key, value) in [
        ("log.showSignature", "true"),
        ("log.decorate", "full"),
        ("color.ui", "always"),
    ] {
        context.git_ok(["config", key, value]);
    }
    context
        .apply()
        .checked("sign with display configuration enabled");
    let new_tip = context.rev_parse("HEAD");
    assert_ne!(new_tip, old_tip);
    let second = context
        .apply()
        .checked("verify existing signature with display configuration enabled");
    assert!(stdout_text(&second).contains("No history changes are needed"));
    assert_eq!(context.rev_parse("HEAD"), new_tip);
    assert_eq!(context.backup_refs().len(), 1);
}

#[test]
fn log_encoding_does_not_break_signature_verification() {
    let context = TestContext::configured("author");
    let signed_root = context.signed_commit("signed root", MATCHING, MATCHING);
    let old_tip = context.commit("unsigned child", MATCHING, MATCHING);
    let objects = context.all_objects();
    for encoding in ["UTF-16", "UTF-16LE"] {
        context.git_ok(["config", "i18n.logOutputEncoding", encoding]);
        let preview = context
            .preview()
            .checked("preview signed history with non-ASCII log encoding");
        assert!(stdout_text(&preview).contains("Already signed with configured key: 1"));
        assert!(stdout_text(&preview).contains("Matching commits to sign: 1"));
        assert_eq!(context.all_objects(), objects);
        context.assert_unpublished(&old_tip);
    }
    context
        .apply()
        .checked("verify newly signed commit with non-ASCII log encoding");
    let new_tip = context.rev_parse("HEAD");
    assert_ne!(new_tip, old_tip);
    assert_eq!(context.rev_parse("HEAD^"), signed_root);
    let second = context
        .apply()
        .checked("reuse signatures with non-ASCII log encoding");
    assert!(stdout_text(&second).contains("No history changes are needed"));
    assert_eq!(context.rev_parse("HEAD"), new_tip);
    context.assert_single_backup(&old_tip);
    context.git_ok(["config", "--unset", "i18n.logOutputEncoding"]);
    context.assert_signed(&new_tip);
}
