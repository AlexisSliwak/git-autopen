use crate::support::*;
use std::fs;
use std::path::Path;
use std::process::{Command, Output};

fn desktop(context: &TestContext, directory: &Path) -> Command {
    context.base_command(env!("CARGO_BIN_EXE_autopen-engine"), directory)
}

fn open(context: &TestContext, directory: &Path) -> Vec<String> {
    fields(desktop(context, directory).arg("inspect").run())
}

fn request(context: &TestContext, args: &[&str]) -> Command {
    let id = &open(context, &context.repository)[0];
    let mut command = desktop(context, &context.repository);
    command.arg(args[0]).arg(id).args(&args[1..]);
    if args[0] == "apply" {
        command.arg(context.root.join("publication"));
    }
    command
}

fn engine(context: &TestContext, args: &[&str]) -> Output {
    request(context, args).run()
}

fn fields(result: Output) -> Vec<String> {
    assert_success(&result, "desktop engine");
    String::from_utf8(result.stdout)
        .unwrap()
        .split_terminator('\0')
        .map(str::to_owned)
        .collect()
}

#[test]
fn reviewed_plan_is_bound_to_profile_branch_tip_and_counts() {
    let context = TestContext::configured("author");
    let old = context.commit("before preview", MATCHING, MATCHING);
    let preview = fields(engine(&context, &["preview"]));
    let token = preview.join("\n");
    assert_eq!(preview[0], "refs/heads/main");
    assert_eq!(preview[1], old);
    assert_eq!(preview[6], "1");

    context.git_ok(["switch", "-c", "other-branch"]);
    assert_refused(&engine(&context, &["apply", &token]), "Preview again");
    context.assert_unpublished(&old);
    context.git_ok(["switch", "main"]);
    context.setup("either");
    assert_refused(&engine(&context, &["apply", &token]), "Preview again");
    context.assert_unpublished(&old);
    context.setup("author");
    let newer = context.commit("after preview", OTHER, OTHER);
    assert_refused(&engine(&context, &["apply", &token]), "Preview again");
    context.assert_unpublished(&newer);

    let fresh = fields(engine(&context, &["preview"]));
    let mut changed_counts = fresh.clone();
    changed_counts[6] = "0".into();
    assert_refused(
        &engine(&context, &["apply", &changed_counts.join("\n")]),
        "Preview again",
    );
    context.assert_unpublished(&newer);
    let applied = fields(engine(&context, &["apply", &fresh.join("\n")]));
    assert_eq!(&applied[..10], &fresh);
    let tip = &applied[10];
    let backup = &applied[11];
    assert_eq!(&context.rev_parse("HEAD"), tip);
    assert_eq!(
        fields(engine(&context, &["outcome", &fresh[0], backup])),
        [tip.as_str(), newer.as_str()]
    );
    assert_eq!(
        fields(engine(
            &context,
            &[
                "outcome",
                "refs/heads/missing",
                "refs/git-autopen/backups/missing"
            ]
        )),
        ["", ""]
    );
    assert_eq!(
        fields(engine(&context, &["backups"])),
        [backup.as_str(), newer.as_str()]
    );
    assert_refused(
        &engine(&context, &["recover", backup, &old, "recovery"]),
        "backup changed",
    );
    fields(engine(
        &context,
        &["recover", backup, &newer, "recovery/original"],
    ));
    assert_eq!(context.rev_parse("recovery/original"), newer);
    assert_refused(
        &engine(&context, &["recover", backup, &newer, "main"]),
        "Could not create",
    );
    assert_eq!(&context.rev_parse("HEAD"), tip);
    assert_eq!(fields(engine(&context, &["preview"]))[6], "0");
}

#[test]
fn desktop_profile_setup_lists_keys_and_repairs_invalid_local_profiles() {
    let context = TestContext::new();
    let nested = context.repository.join("nested");
    std::fs::create_dir(&nested).unwrap();
    let located = open(&context, &nested);
    assert_eq!(
        Path::new(&located[1]).canonicalize().unwrap(),
        context.repository.canonicalize().unwrap()
    );
    assert_eq!(&located[2..], ["main", ""]);
    assert_eq!(
        fields(engine(
            &context,
            &["keys", "pick", context.gpg_program.to_str().unwrap()]
        )),
        [context.fingerprint.as_str()]
    );
    context.git_ok(["config", "--local", "autopen.profile", "broken"]);
    assert!(fields(engine(&context, &["inspect"]))[3].contains("malformed"));
    fields(engine(
        &context,
        &[
            "configure",
            MATCH_NAME,
            MATCH_EMAIL,
            &context.fingerprint,
            "either",
            "pick",
            context.gpg_program.to_str().unwrap(),
        ],
    ));
    let profile = fields(engine(&context, &["inspect"]));
    assert_eq!(
        &profile[4..8],
        [MATCH_NAME, MATCH_EMAIL, &context.fingerprint, "either"]
    );
    assert_eq!(
        fields(engine(&context, &["keys", "keep", ""])),
        [context.fingerprint.as_str()]
    );
}

#[cfg(feature = "desktop-smoke")]
fn window(context: &TestContext) -> Command {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"));
    let mut command = context.base_command("node", root);
    command
        .arg("tests/desktop/launch-window.cjs")
        .env_remove("GIT_AUTOPEN_GIT")
        .env_remove("AUTOPEN_TEST_FAULT")
        .env("AUTOPEN_TEST_REPO", &context.repository)
        .env("AUTOPEN_TEST_DATA", context.root.join("desktop-data"))
        .env("AUTOPEN_TEST_GPG", &context.gpg_program)
        .env("AUTOPEN_TEST_NAME", MATCH_NAME)
        .env("AUTOPEN_TEST_EMAIL", MATCH_EMAIL);
    command
}

#[cfg(feature = "desktop-smoke")]
#[test]
fn electron_signs_and_recovers_through_the_window() {
    let context = TestContext::new();
    let original = context.commit("Desktop smoke test", MATCHING, MATCHING);
    let output = window(&context).checked("complete real Electron signing flow");
    assert!(stdout_text(&output).contains("Desktop workflow passed"));
    assert_ne!(context.rev_parse("HEAD"), original);
    context.assert_signed("HEAD");
    context.assert_single_backup(&original);
    assert_eq!(context.rev_parse("recovered-history"), original);
}

#[cfg(feature = "desktop-smoke")]
#[test]
fn electron_inspects_uncertain_publication_through_the_window() {
    let context = TestContext::configured("author");
    let second = generate_key(
        &context.gpg_program,
        &context.gpg_home,
        "Second <second@example.test>",
    );
    let original = context.signed_commit_with_fingerprint(
        "signed with different key",
        MATCHING,
        MATCHING,
        &second,
    );
    let wrapper = context.compile_fixture(
        "lost-ack",
        include_str!("../support/git_transaction_fault.rs"),
        &[],
    );
    let output = window(&context)
        .env("AUTOPEN_TEST_FAULT", wrapper)
        .env_remove("AUTOPEN_TEST_SCREENSHOT")
        .checked("inspect an interrupted signing result in Electron");
    assert!(stdout_text(&output).contains("Desktop workflow passed"));
    assert_ne!(context.rev_parse("HEAD"), original);
    context.assert_signed("HEAD");
    context.assert_single_backup(&original);
}

#[test]
fn moved_or_replaced_checkout_cannot_redirect_a_reviewed_plan() {
    let context = TestContext::configured("author");
    let tip = context.commit("identical tip", MATCHING, MATCHING);
    let profile = stdout_text(&context.git_ok(["config", "--local", "--get", "autopen.profile"]));
    let nested = context.repository.join("nested");
    let clone = || {
        context.git_ok(["clone", "--no-local", ".", "nested"]);
        context
            .git_at(&nested, ["config", "autopen.profile", profile.trim_end()])
            .checked("copy identical profile");
    };
    clone();
    let id = &open(&context, &nested)[0];
    let preview = fields(desktop(&context, &nested).args(["preview", id]).run());
    assert_eq!(preview, fields(engine(&context, &["preview"])));
    let token = preview.join("\n");
    let receipt = context.root.join("pending");
    let check = || {
        for args in [
            vec!["apply", id, &token, receipt.to_str().unwrap()],
            vec![
                "configure",
                id,
                MATCH_NAME,
                MATCH_EMAIL,
                &context.fingerprint,
                "either",
                "keep",
                "",
            ],
            vec!["backups", id],
            vec!["inspect", id],
        ] {
            assert_refused(
                &desktop(&context, &nested).args(args).run(),
                "repository folder changed",
            );
        }
        context.assert_unpublished(&tip);
        assert_eq!(
            stdout_text(&context.git_ok(["config", "--local", "--get", "autopen.profile"])),
            profile
        );
        assert!(!receipt.exists());
    };
    fs::rename(&nested, context.root.join("moved")).unwrap();
    fs::create_dir(&nested).unwrap();
    check();
    // A fresh clone at the very same path has an identical branch, profile and tip.
    clone();
    check();
}

#[test]
fn desktop_selection_supports_linked_worktrees_and_bare_repositories() {
    let context = TestContext::configured("author");
    let tip = context.commit("linked", MATCHING, MATCHING);
    let linked = context.root.join("linked");
    let bare = context.root.join("bare.git");
    context.git_ok(["worktree", "add", "-b", "side", linked.to_str().unwrap()]);
    context.git_ok(["clone", "--bare", ".", bare.to_str().unwrap()]);
    let profile = stdout_text(&context.git_ok(["config", "--get", "autopen.profile"]));
    context
        .git_at(&bare, ["config", "autopen.profile", profile.trim_end()])
        .checked("configure bare clone");
    for (directory, branch) in [(&linked, "side"), (&bare, "main")] {
        let id = &open(&context, directory)[0];
        let plan = fields(desktop(&context, directory).args(["preview", id]).run());
        assert_eq!(plan[0], format!("refs/heads/{branch}"));
        assert_eq!(plan[1], tip);
        let applied = fields(
            desktop(&context, directory)
                .args(["apply", id, &plan.join("\n")])
                .arg(context.root.join(format!("receipt-{branch}")))
                .run(),
        );
        assert_ne!(applied[10], tip);
        assert_eq!(
            stdout_text(
                &context
                    .git_at(directory, ["rev-parse", "HEAD"])
                    .checked("read new tip")
            )
            .trim(),
            applied[10]
        );
        assert_eq!(context.rev_parse("HEAD"), tip);
    }
}

#[test]
fn desktop_review_discloses_and_binds_replaced_and_recreated_signatures() {
    let context = TestContext::configured("author");
    let second = generate_key(
        &context.gpg_program,
        &context.gpg_home,
        "Other Key <other@example.test>",
    );
    context.commit("unsigned", MATCHING, MATCHING);
    context.signed_commit_with_fingerprint("different key", MATCHING, MATCHING, &second);
    let tip = context.signed_commit("valid but parent changes", MATCHING, MATCHING);
    let before = context.all_objects();
    let plan = fields(engine(&context, &["preview"]));
    assert_eq!(&plan[3..], ["3", "3", "1", "3", "0", "1", "1"]);
    for index in [8, 9] {
        let mut altered = plan.clone();
        altered[index] = "0".into();
        assert_refused(
            &engine(&context, &["apply", &altered.join("\n")]),
            "Preview again",
        );
        context.assert_unpublished(&tip);
    }
    assert_eq!(context.all_objects(), before);
    let applied = fields(engine(&context, &["apply", &plan.join("\n")]));
    assert_eq!(&applied[..10], &plan);
    for oid in context.commits_oldest_first() {
        context.assert_signed(&oid);
    }
    assert_eq!(
        &fields(engine(&context, &["preview"]))[5..],
        ["3", "0", "0", "0", "0"]
    );
}

#[test]
fn pending_record_blocks_publication_and_lost_acknowledgement_preserves_both_refs() {
    let context = TestContext::configured("author");
    let original = context.commit("pending", MATCHING, MATCHING);
    let plan = fields(engine(&context, &["preview"])).join("\n");
    let record = context.root.join("publication");
    fs::write(&record, "prior attempt").unwrap();
    assert_refused(&engine(&context, &["apply", &plan]), "recovery record");
    context.assert_unpublished(&original);
    assert_eq!(fs::read_to_string(&record).unwrap(), "prior attempt");
    fs::remove_file(&record).unwrap();

    let wrapper = context.compile_fixture(
        "desktop-lost-ack",
        include_str!("../support/git_transaction_fault.rs"),
        &[],
    );
    let lost = request(&context, &["apply", &plan])
        .env("GIT_AUTOPEN_GIT", wrapper)
        .run();
    assert_refused(&lost, "commit outcome could not be confirmed");
    let new_tip = context.rev_parse("HEAD");
    assert_ne!(new_tip, original);
    context.assert_signed("HEAD");
    context.assert_single_backup(&original);
    assert_eq!(
        fs::read_to_string(&record).unwrap(),
        format!(
            "refs/heads/main\0{original}\0{new_tip}\0{}\0",
            context.backup_refs()[0].0
        )
    );
}

#[test]
fn signing_profile_edit_during_key_validation_is_preserved() {
    let context = TestContext::configured("author");
    let wrapper = context.compile_fixture(
        "gpg-change",
        include_str!("../support/gpg_path_fixture.rs"),
        &[],
    );
    let edited = stdout_text(&context.git_ok(["config", "--get", "autopen.profile"]))
        .trim_end()
        .replace(":author:", ":committer:");
    assert!(edited.contains(":committer:"));
    let result = request(
        &context,
        &[
            "configure",
            MATCH_NAME,
            MATCH_EMAIL,
            &context.fingerprint,
            "either",
            "pick",
            wrapper.to_str().unwrap(),
        ],
    )
    .env("AUTOPEN_TEST_CONCURRENT_PROFILE", &edited)
    .env("AUTOPEN_PATH_TRACE", context.root.join("trace"))
    .env("AUTOPEN_REAL_GPG", &context.gpg_program)
    .run();
    assert_refused(&result, "profile changed during key validation");
    assert_eq!(
        stdout_text(&context.git_ok(["config", "--get", "autopen.profile"])).trim_end(),
        edited
    );
}
