use std::ffi::OsString;
use std::fs;
use std::path::PathBuf;
use std::process::Command;

use crate::support::*;

#[test]
fn persistent_writer_faults_preserve_refs_and_clean_scratch_files() {
    let context = TestContext::configured("author");
    context.commit("matching root", MATCHING, MATCHING);
    let long = context.commit("long descendant payload", OTHER, OTHER);
    // Exceed both the writer buffer and pipe capacity before the short tip.
    let long = context.write_commit_object(
        format!("{}{}\n", context.raw_commit(&long), "x".repeat(256 * 1024)).as_bytes(),
    );
    context.git_ok(["update-ref", "HEAD", &long]);
    let original = context.commit("short", OTHER, OTHER);
    let wrapper = context.compile_fixture(
        "git-write-fault",
        include_str!("../support/git_write_fault.rs"),
        &[],
    );
    #[cfg(windows)]
    let temp = context.root.join("writer space λ");
    #[cfg(not(windows))]
    let temp = context.root.join("writer space \"quoted\"\nλ");
    fs::create_dir(&temp).unwrap();
    for mode in [
        "truncated",
        "malformed",
        "wrong-width",
        "wrong-checksum",
        "early-error",
        "oversized",
        "finish-failure",
        "trailing",
        "valid",
    ] {
        let trace = context.root.join(format!("writer-trace-{mode}"));
        let result = context
            .apply()
            .env("GIT_AUTOPEN_GIT", &wrapper)
            .env("AUTOPEN_WRITE_FAULT", mode)
            .env("AUTOPEN_WRITE_TRACE", &trace)
            .env("GIT_FLUSH", "0")
            .env("TMP", &temp)
            .env("TEMP", &temp)
            .env("TMPDIR", &temp)
            .run();
        assert_eq!(fs::read_to_string(&trace).unwrap(), "writer started\n");
        assert!(
            !fs::read_dir(&temp).unwrap().any(|entry| entry
                .unwrap()
                .file_name()
                .to_string_lossy()
                .starts_with("git-autopen-write-")),
            "scratch leaked after {mode}"
        );
        assert!(
            !fs::read_dir(context.repository.join(".git/objects/pack"))
                .unwrap()
                .any(|entry| entry
                    .unwrap()
                    .path()
                    .extension()
                    .is_some_and(|ext| ext == "keep")),
            "pack marker leaked after {mode}"
        );
        if mode == "valid" {
            assert_success(
                &result,
                "pack writer with native temp path and inherited GIT_FLUSH=0",
            );
            assert_ne!(context.rev_parse("HEAD"), original);
            context.assert_single_backup(&original);
            let tip = context.rev_parse("HEAD");
            let loose = context
                .repository
                .join(".git/objects")
                .join(&tip[..2])
                .join(&tip[2..]);
            assert!(!loose.exists(), "the writer created a loose commit");
            context.git_ok(["fsck", "--full"]);
            let original_parent = context.rev_parse(&format!("{original}^"));
            let new_parent = context.rev_parse("HEAD^");
            assert_eq!(
                context.raw_commit("HEAD"),
                context.raw_commit(&original).replacen(
                    &format!("parent {original_parent}\n"),
                    &format!("parent {new_parent}\n"),
                    1
                ),
                "shorter pack entry retained bytes from its predecessor"
            );
        } else {
            assert_eq!(result.status.code(), Some(2), "accepted {mode}");
            let error = String::from_utf8_lossy(&result.stderr);
            match mode {
                "early-error" => {
                    assert!(error.contains("fixture: pack rejected"), "{error}");
                    assert!(error.len() < 16 * 1024);
                }
                "finish-failure" => {
                    assert!(error.contains("fixture: failed after pack"), "{error}")
                }
                _ => assert!(error.contains("expected pack checksum"), "{mode}: {error}"),
            }
            assert!(result.stdout.is_empty());
            assert_eq!(
                context.rev_parse("HEAD"),
                original,
                "moved refs after {mode}"
            );
            assert!(context.backup_refs().is_empty());
        }
    }
}

#[cfg(windows)]
#[test]
fn persistent_writer_supports_long_temporary_paths_without_changing_config() {
    // The pack writer must remain independent of the temporary path length.
    assert_apply_with_windows_temporary_root(220);
}

#[cfg(windows)]
#[test]
fn signature_verification_supports_deep_temporary_paths_without_changing_config() {
    assert_apply_with_windows_temporary_root(312);
}

#[cfg(windows)]
fn assert_apply_with_windows_temporary_root(root_length: usize) {
    let context = TestContext::configured("author");
    let original = context.commit("matching root", MATCHING, MATCHING);
    context.git_ok(["config", "core.longpaths", "false"]);
    let mut temp_parent = context.root.join("long-writer-temp");
    let root_length = root_length.max(temp_parent.as_os_str().len() + 2);
    while root_length - temp_parent.as_os_str().len() > 200 {
        temp_parent = temp_parent.join("long-component-for-private-temporary-files");
    }
    let temp = temp_parent.join("x".repeat(root_length - temp_parent.as_os_str().len() - 1));
    fs::create_dir_all(&temp).unwrap();
    context
        .apply()
        .env("TMP", &temp)
        .env("TEMP", &temp)
        .env("TMPDIR", &temp)
        .checked("apply with a long Windows temporary root");
    assert_ne!(context.rev_parse("HEAD"), original);
    context.assert_single_backup(&original);
    context.assert_signed(&context.rev_parse("HEAD"));
    assert_eq!(
        stdout_text(&context.git(["config", "--get", "core.longpaths"]).run()).trim(),
        "false"
    );
    assert!(!fs::read_dir(&temp).unwrap().any(|entry| {
        entry
            .unwrap()
            .file_name()
            .to_string_lossy()
            .starts_with("git-autopen-write-")
    }));
    let preview = context
        .preview()
        .env("TMP", &temp)
        .env("TEMP", &temp)
        .env("TMPDIR", &temp)
        .checked("reuse verified signature with long temporary paths");
    assert!(stdout_text(&preview).contains("No history changes are needed."));
}

#[test]
fn lost_commit_acknowledgement_reports_uncertain_outcome() {
    let context = TestContext::configured("author");
    let original = context.commit("root", MATCHING, MATCHING);
    let wrapper = context.compile_fixture(
        "git-transaction-fault",
        include_str!("../support/git_transaction_fault.rs"),
        &[],
    );
    let result = context.apply().env("GIT_AUTOPEN_GIT", wrapper).run();
    assert_eq!(result.status.code(), Some(2));
    assert!(result.stdout.is_empty());
    assert_ne!(context.rev_parse("HEAD"), original);
    let backups = context.backup_refs();
    assert_eq!(backups.len(), 1);
    assert_eq!(backups[0].1, original);
    let diagnostic = String::from_utf8_lossy(&result.stderr);
    assert!(diagnostic.contains("commit outcome could not be confirmed"));
    assert!(diagnostic.contains("may already have changed"));
    assert!(diagnostic.contains("refs/heads/main"));
    assert!(diagnostic.contains(&backups[0].0));
    assert!(diagnostic.contains(&original));
    assert!(diagnostic.contains(&context.rev_parse("HEAD")));
    assert!(diagnostic.contains("inspect both refs before retrying"));
    context.assert_signed(&context.rev_parse("HEAD"));
}

#[test]
fn submodule_untracked_files_are_ignored_but_tracked_changes_are_rejected() {
    let context = TestContext::configured("author");
    fs::write(context.repository.join("tracked.txt"), b"original").unwrap();
    context.git_ok(["add", "tracked.txt"]);
    let root = context.commit("root", MATCHING, MATCHING);
    let source = context.repository.to_str().unwrap();
    context.git_ok([
        "-c",
        "protocol.file.allow=always",
        "submodule",
        "add",
        source,
        "sub",
    ]);
    let tip = context.commit("submodule", MATCHING, MATCHING);
    let sub = context.repository.join("sub");
    fs::write(sub.join("untracked.txt"), b"keep me").unwrap();
    let objects = context.all_objects();
    context
        .preview()
        .checked("preview with untracked submodule file");
    assert_eq!(context.all_objects(), objects);
    // A user's ignore=all setting must not hide tracked changes.
    context.git_ok(["config", "submodule.sub.ignore", "all"]);
    fs::write(sub.join("tracked.txt"), b"changed").unwrap();
    for staged in [false, true] {
        if staged {
            context
                .git_at(&sub, ["add", "tracked.txt"])
                .checked("stage submodule change");
        }
        let result = context.apply().run();
        assert_refused(&result, "worktree or index changes");
        assert_refused(&result, r#"Unstaged modification · "sub""#);
        context.assert_unpublished(&tip);
        assert_eq!(context.all_objects(), objects);
    }
    context
        .git_at(
            &sub,
            [
                "restore",
                "--source=HEAD",
                "--staged",
                "--worktree",
                "tracked.txt",
            ],
        )
        .checked("restore submodule");
    context
        .git_at(
            &sub,
            ["commit", "--allow-empty", "-m", "changed submodule tip"],
        )
        .env("GIT_AUTHOR_NAME", OTHER_NAME)
        .env("GIT_AUTHOR_EMAIL", OTHER_EMAIL)
        .env("GIT_COMMITTER_NAME", OTHER_NAME)
        .env("GIT_COMMITTER_EMAIL", OTHER_EMAIL)
        .checked("advance submodule tip");
    assert_refused(&context.apply().run(), "worktree or index changes");
    context.assert_unpublished(&tip);
    context
        .git_at(&sub, ["checkout", "--detach", &root])
        .checked("restore recorded submodule tip");
    context
        .apply()
        .checked("apply with untracked submodule content");
    assert_eq!(fs::read(sub.join("untracked.txt")).unwrap(), b"keep me");
    assert_eq!(context.rev_parse("HEAD:sub"), root);
    assert_eq!(context.backup_refs()[0].1, tip);
}

#[test]
fn signing_and_ref_transaction_failures_never_move_the_branch() {
    let mut context = TestContext::configured("author");
    let old_tip = context.commit("matching commit", MATCHING, MATCHING);
    let empty_home = context.extra_gpg_home("empty-gnupg");

    assert_refused(
        &context.apply().env("GNUPGHOME", empty_home).run(),
        "could not sign commit",
    );
    context.assert_unpublished(&old_tip);
    let pack_dir = context.repository.join(".git/objects/pack");
    assert!(
        !fs::read_dir(pack_dir).unwrap().any(|entry| entry
            .unwrap()
            .file_name()
            .to_string_lossy()
            .starts_with("tmp_pack_")),
        "a failure before the first object left a temporary Git pack"
    );

    let branch_lock = context
        .repository
        .join(".git")
        .join("refs")
        .join("heads")
        .join("main.lock");
    fs::write(&branch_lock, "locked by integration test\n").expect("create branch lock");
    let transaction_failed = context.apply().run();
    assert_refused(&transaction_failed, "ref transaction for");
    assert!(
        !String::from_utf8_lossy(&transaction_failed.stderr)
            .contains("outcome could not be confirmed")
    );
    context.assert_unpublished(&old_tip);
    fs::remove_file(branch_lock).expect("remove branch lock");
}

#[test]
fn tracked_changes_explain_both_sides_of_the_index_without_writing() {
    let context = TestContext::configured("author");
    let repo = &context.repository;
    for name in ["old name.txt", "both.txt", "gone.txt", "missing.txt"] {
        fs::write(repo.join(name), name).unwrap();
    }
    context.git_ok(["add", "--all"]);
    let tip = context.commit("tracked files", MATCHING, MATCHING);
    context.git_ok(["mv", "old name.txt", "new name.txt"]);
    fs::write(repo.join("both.txt"), "staged version").unwrap();
    fs::write(repo.join("added.txt"), "new file").unwrap();
    fs::remove_file(repo.join("gone.txt")).unwrap();
    context.git_ok(["add", "--all"]);
    fs::write(repo.join("both.txt"), "worktree version").unwrap();
    fs::write(repo.join("new name.txt"), "edited after rename").unwrap();
    fs::remove_file(repo.join("missing.txt")).unwrap();
    fs::write(repo.join("untracked.txt"), "ignored").unwrap();

    let objects = context.all_objects();
    let index = fs::read(repo.join(".git/index")).unwrap();
    let trace = context.root.join("tracked-changes.trace");
    for mut command in [context.preview(), context.apply()] {
        let result = command.env("GIT_TRACE", &trace).run();
        assert_refused(
            &result,
            "worktree or index changes; commit or stash them first",
        );
        assert!(result.stdout.is_empty());
        let error = std::str::from_utf8(&result.stderr).unwrap();
        let details: Vec<_> = error.lines().skip(1).collect();
        let expected = [
            r#"Staged addition · "added.txt""#,
            r#"Staged and unstaged modifications · "both.txt""#,
            r#"Staged deletion · "gone.txt""#,
            r#"Unstaged deletion · "missing.txt""#,
            r#"Staged rename, unstaged modification · "old name.txt" → "new name.txt""#,
        ];
        assert_eq!(details.len(), expected.len(), "{error}");
        for line in expected {
            assert!(details.contains(&line), "{error}");
        }
        context.assert_unpublished(&tip);
        assert_eq!(fs::read(repo.join(".git/index")).unwrap(), index);
        assert_eq!(context.all_objects(), objects);
    }
    let log = fs::read_to_string(trace).unwrap();
    assert_eq!(log.matches(" status ").count(), 2, "{log}");
}

#[test]
fn tracked_changes_identify_unmerged_paths_without_a_pending_operation() {
    let context = TestContext::configured("author");
    let commit = |content| {
        fs::write(context.repository.join("conflict.txt"), content).unwrap();
        context.git_ok(["add", "conflict.txt"]);
        context.commit(content, MATCHING, MATCHING)
    };
    commit("base");
    context.git_ok(["switch", "-c", "side"]);
    commit("theirs");
    context.git_ok(["switch", "main"]);
    let tip = commit("ours");
    // A squash merge leaves conflicts in the index without a MERGE_HEAD.
    let merge = context
        .git(["merge", "--squash", "side"])
        .env("GIT_COMMITTER_NAME", MATCH_NAME)
        .env("GIT_COMMITTER_EMAIL", MATCH_EMAIL)
        .run();
    assert_eq!(merge.status.code(), Some(1), "{merge:?}");
    assert_refused(
        &context.preview().run(),
        r#"Unmerged (both modified) · "conflict.txt""#,
    );
    context.assert_unpublished(&tip);
}

#[cfg(unix)]
#[test]
fn tracked_changes_cannot_inject_another_status_line() {
    let context = TestContext::configured("author");
    let tip = context.commit("root", MATCHING, MATCHING);
    context.git_ok(["config", "core.quotePath", "false"]);
    let file = context
        .repository
        .join("a\" -> \"b\nM  fake\t\u{1b}\u{202e}");
    fs::write(&file, "new").unwrap();
    context.git_ok(["add", "--all"]);
    let result = context.preview().run();
    assert_refused(&result, "worktree or index changes");
    let error = std::str::from_utf8(&result.stderr).unwrap();
    assert_eq!(
        error.lines().skip(1).collect::<Vec<_>>(),
        [r#"Staged addition · "a\" -> \"b\nM\x20\x20fake\t\x1b\xe2\x80\xae""#]
    );
    context.assert_unpublished(&tip);
}

#[test]
fn safety_checks_reject_unsafe_repository_states() {
    let context = TestContext::configured("author");
    fs::write(context.repository.join("tracked.txt"), "original\n").expect("write tracked file");
    context.git_ok(["add", "tracked.txt"]);
    context.commit("matching tracked commit", MATCHING, MATCHING);
    fs::write(context.repository.join("tracked.txt"), "modified\n").expect("modify tracked file");

    assert_refused(&context.preview().run(), "worktree or index changes");

    context.git_ok(["add", "tracked.txt"]);
    let staged = context.preview().run();
    assert_refused(&staged, "worktree or index changes");

    context.git_ok([
        "restore",
        "--source=HEAD",
        "--staged",
        "--worktree",
        "tracked.txt",
    ]);

    let replacement_target = context.commit("unmatched descendant", OTHER, OTHER);
    let replacement_value = context.rev_parse("HEAD^");
    context.git_ok(["replace", &replacement_target, &replacement_value]);
    assert_refused(&context.preview().run(), "replace objects are active");
    context.assert_unpublished(&replacement_target);
    context.git_ok(["replace", "-d", &replacement_target]);

    let grafts_path = context.repository.join(".git").join("info").join("grafts");
    fs::create_dir_all(grafts_path.parent().unwrap()).expect("create fixture info directory");
    fs::write(
        &grafts_path,
        format!("{replacement_target} {replacement_value}\n"),
    )
    .expect("create legacy graft");
    assert_refused(&context.preview().run(), "info/grafts exists");
    context.assert_unpublished(&replacement_target);
    fs::remove_file(grafts_path).expect("remove legacy graft");

    let head = context.rev_parse("HEAD");
    let shallow_path = context.repository.join(".git").join("shallow");
    fs::write(&shallow_path, format!("{head}\n")).expect("create shallow marker");
    let shallow = context.preview().run();
    assert_refused(&shallow, "shallow repository");
    fs::remove_file(shallow_path).expect("remove shallow marker");

    context.git_ok(["checkout", "--detach"]);
    assert_refused(&context.preview().run(), "detached HEAD");
}

#[test]
fn replacement_refs_of_every_kind_block_a_rewrite() {
    for format in ["files", "reftable"] {
        let c = TestContext::new();
        fs::remove_dir_all(&c.repository).unwrap();
        c.git_at(&c.root, ["init", "-b", "main"])
            .arg(format!("--ref-format={format}"))
            .arg("repository")
            .checked("create a repository with this ref format");
        c.setup("author");
        let first = c.commit("first", MATCHING, MATCHING);
        let tip = c.commit("second", MATCHING, MATCHING);
        let refused = |label: &str, base: Option<&str>| {
            for mut command in [c.preview(), c.apply()] {
                if let Some(base) = base {
                    command.env("GIT_REPLACE_REF_BASE", base);
                }
                let result = command.run();
                assert_eq!(result.status.code(), Some(2), "{format} {label}");
                let error = String::from_utf8_lossy(&result.stderr);
                assert!(
                    error.contains("replace objects are active"),
                    "{label}: {error}"
                );
            }
            assert_eq!(c.rev_parse("refs/heads/main"), tip);
            assert!(c.backup_refs().is_empty());
        };
        let name = format!("refs/replace/{tip}");
        c.git_ok(["replace", &tip, &first]);
        refused("ordinary", None);
        c.git_ok(["pack-refs", "--all"]);
        refused("packed", None);
        c.git_ok(["replace", "-d", &tip]);
        c.preview()
            .checked("preview after removing the replacement");

        let nested = format!("refs/replace/nested/{tip}");
        for unusual in [&nested, "refs/replace/unrelated-name"] {
            c.git_ok(["update-ref", unusual, &first]);
            refused(unusual, None);
            c.git_ok(["update-ref", "-d", unusual]);
        }
        // Ordinary ref listings leave out a dangling symbolic ref.
        for target in ["refs/heads/main", "refs/heads/absent"] {
            c.git_ok(["symbolic-ref", &name, target]);
            refused(target, None);
            c.git_ok(["symbolic-ref", "-d", &name]);
        }
        c.git_ok(["update-ref", &format!("refs/elsewhere/{tip}"), &first]);
        c.preview().checked("other refs are not replacements");
        refused("custom namespace", Some("refs/elsewhere/"));
        c.apply().checked("sign without replacements");
        c.assert_single_backup(&tip);
    }
}

#[test]
fn reference_hook_rejection_aborts_and_releases_locks() {
    let context = TestContext::configured("author");
    let tip = context.commit("root", MATCHING, MATCHING);
    let hook = context.repository.join(".git/hooks/reference-transaction");
    fs::create_dir_all(hook.parent().unwrap()).unwrap();
    fs::write(
        &hook,
        b"#!/bin/sh\nif test \"$1\" = prepared; then\n  echo fixture-rejection >&2\n  exit 1\nfi\n",
    )
    .unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&hook, fs::Permissions::from_mode(0o700)).unwrap();
    }
    let result = context.apply().run();
    assert_eq!(result.status.code(), Some(2));
    assert!(result.stdout.is_empty());
    assert!(String::from_utf8_lossy(&result.stderr).contains("fixture-rejection"));
    context.assert_unpublished(&tip);
    fs::remove_file(hook).unwrap();
    context
        .apply()
        .checked("retry after reference hook rejection");
    assert_eq!(context.backup_refs().len(), 1);
}

#[test]
fn branch_switch_at_transaction_time_never_moves_refs() {
    let context = TestContext::configured("author");
    let tip = context.commit("root", MATCHING, MATCHING);
    context.git_ok(["branch", "other"]);
    let wrapper = context.compile_fixture("git-race", include_str!("../support/git_race.rs"), &[]);
    let result = context.apply().env("GIT_AUTOPEN_GIT", &wrapper).run();
    assert_refused(&result, "HEAD changed during the rewrite");
    assert!(result.stdout.is_empty());
    assert_eq!(context.rev_parse("refs/heads/main"), tip);
    assert_eq!(context.rev_parse("refs/heads/other"), tip);
    assert_eq!(
        stdout_text(&context.git(["symbolic-ref", "HEAD"]).run()).trim(),
        "refs/heads/other"
    );
    assert!(context.backup_refs().is_empty());
    for lock in ["HEAD.lock", "refs/heads/main.lock", "refs/heads/other.lock"] {
        assert!(
            !context.repository.join(".git").join(lock).exists(),
            "left {lock} behind"
        );
    }
    context.git_ok(["symbolic-ref", "HEAD", "refs/heads/main"]);
    context
        .apply()
        .checked("retry after aborted ref transaction");
    assert_ne!(context.rev_parse("HEAD"), tip);
    assert_eq!(context.rev_parse("refs/heads/other"), tip);
    assert_eq!(context.backup_refs().len(), 1);
}

#[test]
fn preview_does_not_fetch_missing_promised_commits() {
    let context = TestContext::configured("author");
    context.commit("root", MATCHING, MATCHING);
    let tip = context.commit("tip", MATCHING, MATCHING);
    let origin = context.root.join("origin.git");
    context.git_ok([
        OsString::from("clone"),
        OsString::from("--bare"),
        OsString::from("--no-hardlinks"),
        context.repository.as_os_str().to_owned(),
        origin.as_os_str().to_owned(),
    ]);
    context.git_ok(["remote", "add", "origin", origin.to_str().unwrap()]);
    context.git_ok(["config", "remote.origin.promisor", "true"]);
    // Remove only this disposable repository's loose tip, still available remotely.
    let loose_tip = context
        .repository
        .join(".git/objects")
        .join(&tip[..2])
        .join(&tip[2..]);
    #[cfg(windows)]
    #[allow(clippy::permissions_set_readonly_false)] // No Unix permission bits exist here.
    {
        // Rust 1.85 does not remove read-only loose objects on Windows.
        let mut permissions = fs::metadata(&loose_tip).unwrap().permissions();
        permissions.set_readonly(false);
        fs::set_permissions(&loose_tip, permissions).unwrap();
    }
    fs::remove_file(loose_tip).unwrap();
    let before = context.all_objects();
    assert!(!before.contains(&tip));
    let preview = context.preview().run();
    assert_eq!(context.all_objects(), before, "preview fetched objects");
    assert_eq!(preview.status.code(), Some(2));
    context.assert_unpublished(&tip);
    // The fixture really can retrieve the absent commit when explicitly requested.
    context.git_ok(["fetch", "--refetch", "origin"]);
    context.preview().checked("preview after explicit fetch");
}

#[test]
fn clean_worktree_with_pending_operation_refuses_rewrite() {
    let context = TestContext::configured("author");
    let old_tip = context.commit("matching root", MATCHING, MATCHING);
    // A no-commit merge of branches with identical trees leaves a clean index.
    context.git_ok(["checkout", "-b", "side"]);
    context.commit("side", OTHER, OTHER);
    context.git_ok(["checkout", "main"]);
    context
        .git(["merge", "--no-ff", "--no-commit", "side"])
        .env("GIT_COMMITTER_NAME", MATCH_NAME)
        .env("GIT_COMMITTER_EMAIL", MATCH_EMAIL)
        .checked("start merge without tree changes");
    let status = context.git_ok(["status", "--porcelain=v1"]);
    assert!(status.stdout.is_empty());
    for args in [&["sign-history"][..], &["sign-history", "--apply"]] {
        let result = context.autopen(args).run();
        assert_eq!(result.status.code(), Some(2), "{}", stdout_text(&result));
        assert!(String::from_utf8_lossy(&result.stderr).contains("in progress"));
        context.assert_unpublished(&old_tip);
    }
    context.git_ok(["merge", "--abort"]);

    // Include operation directories and markers even when there are no index changes.
    for marker in [
        "CHERRY_PICK_HEAD",
        "REVERT_HEAD",
        "rebase-merge",
        "rebase-apply",
        "sequencer",
        "BISECT_LOG",
    ] {
        let path = context.repository.join(".git").join(marker);
        let directory = matches!(marker, "rebase-merge" | "rebase-apply" | "sequencer");
        if directory {
            fs::create_dir(&path).unwrap();
        } else {
            fs::write(&path, format!("{old_tip}\n")).unwrap();
        }
        let result = context.apply().run();
        assert_eq!(result.status.code(), Some(2), "accepted {marker}");
        assert!(
            String::from_utf8_lossy(&result.stderr).contains("in progress"),
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );
        context.assert_unpublished(&old_tip);
        if directory {
            fs::remove_dir(path).unwrap();
        } else {
            fs::remove_file(path).unwrap();
        }
    }
    context.preview().checked("preview after operation cleanup");
}

#[test]
fn linked_worktree_operations_are_local_and_apply_preserves_other_branches() {
    let context = TestContext::configured("author");
    let old_tip = context.commit("root", MATCHING, MATCHING);
    #[cfg(unix)]
    let linked = context.root.join("linked\nworktree");
    #[cfg(not(unix))]
    let linked = context.root.join("linked worktree λ");
    context
        .git(["worktree", "add", "-b", "linked"])
        .arg(&linked)
        .checked("create linked worktree");
    let location = context
        .git_at(&linked, ["rev-parse", "--git-path", "MERGE_HEAD"])
        .checked("locate linked operation state");
    let marker = PathBuf::from(stdout_text(&location).trim_end());
    fs::write(&marker, format!("{old_tip}\n")).unwrap();
    assert_refused(
        &context
            .autopen_at(&linked, ["sign-history", "--apply"])
            .run(),
        "merge is in progress",
    );
    context
        .preview()
        .checked("preview another worktree without pending operations");
    assert_eq!(context.rev_parse("refs/heads/linked"), old_tip);
    assert!(context.backup_refs().is_empty());
    fs::remove_file(marker).unwrap();
    context
        .autopen_at(&linked, ["sign-history", "--apply"])
        .checked("rewrite linked branch after operation cleanup");
    assert_eq!(context.rev_parse("refs/heads/main"), old_tip);
    assert_ne!(context.rev_parse("refs/heads/linked"), old_tip);
    assert_eq!(context.backup_refs()[0].1, old_tip);
}

#[test]
fn bare_repository_preview_apply_and_pending_state_follow_safety_rules() {
    let context = TestContext::configured("author");
    let old_tip = context.commit("root", MATCHING, MATCHING);
    let bare = context.root.join("bare repository.git");
    context
        .git(["clone", "--bare", "--no-hardlinks"])
        .arg(&context.repository)
        .arg(&bare)
        .checked("clone isolated bare repository");
    let profile = context.git_ok(["config", "--local", "--get", "autopen.profile"]);
    context
        .git_at(
            &bare,
            [
                "config",
                "--local",
                "autopen.profile",
                stdout_text(&profile).trim(),
            ],
        )
        .checked("configure isolated bare repository");
    let refs = || {
        let result = context
            .git_at(&bare, ["for-each-ref", "--format=%(refname) %(objectname)"])
            .checked("inspect bare refs");
        result.stdout
    };
    let objects = || {
        let result = context
            .git_at(
                &bare,
                [
                    "cat-file",
                    "--batch-all-objects",
                    "--batch-check=%(objectname)",
                ],
            )
            .checked("inspect bare objects");
        result.stdout
    };
    let original_refs = refs();
    let original_objects = objects();
    fs::write(bare.join("MERGE_HEAD"), format!("{old_tip}\n")).unwrap();
    for args in [&["sign-history"][..], &["sign-history", "--apply"]] {
        assert_refused(
            &context.autopen_at(&bare, args).run(),
            "merge is in progress",
        );
        assert_eq!(refs(), original_refs);
        assert_eq!(objects(), original_objects);
    }
    fs::remove_file(bare.join("MERGE_HEAD")).unwrap();
    context
        .autopen_at(&bare, ["sign-history"])
        .checked("preview bare history");
    assert_eq!(refs(), original_refs);
    assert_eq!(objects(), original_objects);
    context
        .autopen_at(&bare, ["sign-history", "--apply"])
        .checked("apply bare history");
    let rewritten_refs = refs();
    assert_ne!(rewritten_refs, original_refs);
    let backups = context
        .git_at(
            &bare,
            [
                "for-each-ref",
                "--format=%(objectname)",
                "refs/git-autopen/backups/",
            ],
        )
        .checked("inspect bare backup");
    assert_eq!(stdout_text(&backups), format!("{old_tip}\n"));
    context
        .autopen_at(&bare, ["sign-history", "--apply"])
        .checked("repeat bare apply");
    assert_eq!(refs(), rewritten_refs);
    assert_eq!(
        context.rev_parse("HEAD"),
        old_tip,
        "changed source repository"
    );
}

#[test]
fn fixtures_ignore_inherited_repository_state_paths() {
    let context = TestContext::new();
    let grafts = context.root.join("external-grafts");
    let shallow = context.root.join("external-shallow");
    fs::write(&grafts, b"# external graft state\n").unwrap();
    fs::write(&shallow, b"external shallow state\n").unwrap();
    for (variable, path) in [("GIT_GRAFT_FILE", &grafts), ("GIT_SHALLOW_FILE", &shallow)] {
        let before = fs::read(path).unwrap();
        let child = Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "history::large_non_utf8_commit_preserves_every_unsigned_byte",
                "--test-threads=1",
            ])
            .env(variable, path)
            .run();
        assert_eq!(fs::read(path).unwrap(), before, "modified {variable}");
        assert_success(&child, &format!("isolate inherited {variable}"));
        assert!(stdout_text(&child).contains("1 passed"));
    }
}

#[test]
fn reference_hook_stdout_does_not_corrupt_transaction_protocol() {
    let context = TestContext::configured("author");
    let tip = context.commit("root", MATCHING, MATCHING);
    let hook = context.repository.join(".git/hooks/reference-transaction");
    fs::create_dir_all(hook.parent().unwrap()).unwrap();
    fs::write(&hook, b"#!/bin/sh\necho hook-$1\n").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&hook, fs::Permissions::from_mode(0o700)).unwrap();
    }
    context.apply().checked("apply with reference hook stdout");
    assert_ne!(context.rev_parse("HEAD"), tip);
    context.assert_single_backup(&tip);
}
