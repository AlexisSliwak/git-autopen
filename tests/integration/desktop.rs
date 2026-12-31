use crate::support::*;
use std::fs;
use std::path::Path;
use std::process::{Command, Output};

#[path = "desktop/edits.rs"]
mod edits;
#[path = "desktop/graph.rs"]
mod graph;
#[path = "desktop/keys.rs"]
mod keys;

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

fn signing_token(fields: &[String]) -> String {
    fields[..12].join("\n")
}

// Build a long chain with one Git process. The first commits match and the
// remaining changes only propagate new parent IDs.
fn signing_chain(context: &TestContext, matching: usize, descendants: usize) {
    let mut import = String::new();
    for index in 1..=matching + descendants {
        let (name, email) = if index <= matching { MATCHING } else { OTHER };
        import.push_str(&format!(
            "commit refs/heads/main\nmark :{index}\ncommitter {name} <{email}> 1700000000 +0000\ndata 1\nx\n"
        ));
        if index > 1 {
            import.push_str(&format!("from :{}\n", index - 1));
        }
        import.push('\n');
    }
    import.push_str("done\n");
    context
        .git(["fast-import", "--quiet", "--done"])
        .checked_with_input(import.as_bytes(), "import signing preview");
}

#[test]
fn large_signing_preview_bounds_each_action_separately_and_keeps_full_counts() {
    let context = TestContext::configured("author");
    signing_chain(&context, 10_001, 1);
    let tip = context.rev_parse("HEAD");
    let plan = fields(engine(&context, &["preview"]));
    assert_eq!(
        &plan[3..10],
        ["10002", "10001", "0", "10001", "1", "0", "0"]
    );
    assert_eq!(plan.len(), 12 + 10_000 + 1);
    assert_ne!(plan[10], plan[11]);
    assert!(plan[12..10_012].iter().all(|row| row.starts_with("sign ")));
    assert_eq!(plan[10_012], format!("recreate {tip}"));
    assert_eq!(
        plan[10_011],
        format!("sign {}", context.rev_parse("HEAD~2"))
    );
    assert!(signing_token(&plan).len() < 1024);
    context.assert_unpublished(&tip);
}

#[test]
fn repository_check_reports_the_first_blocker_without_signing_or_writing() {
    let c = TestContext::new();
    let check = || engine(&c, &["check-repository"]);
    assert_refused(&check(), "no commit history");
    let file = c.repository.join("notes.txt");
    fs::write(&file, "initial").unwrap();
    c.git_ok(["add", "notes.txt"]);
    let head = c.commit("First draft", MATCHING, OTHER);
    let before = c.all_objects();
    let index = c.repository.join(".git/index");
    let staged = fs::read(&index).unwrap();
    fs::write(c.repository.join("untracked"), "leave alone").unwrap();
    assert_eq!(fields(check()), ["refs/heads/main", &head]);
    fs::write(&file, "in progress").unwrap();
    assert_refused(&check(), "commit or stash");
    let marker = c.repository.join(".git/MERGE_HEAD");
    fs::write(&marker, format!("{head}\n")).unwrap();
    assert_refused(&check(), "merge is in progress");
    fs::remove_file(marker).unwrap();
    assert_eq!(fs::read(&index).unwrap(), staged);
    assert_eq!(fs::read_to_string(&file).unwrap(), "in progress");
    fs::write(&file, "initial").unwrap();
    c.git_ok(["switch", "--detach"]);
    assert_refused(&check(), "detached HEAD");
    c.git_ok(["switch", "main"]);
    assert_eq!(fields(check()), ["refs/heads/main", &head]);
    assert_eq!(c.all_objects(), before);
    c.assert_unpublished(&head);
}

#[test]
fn tracked_files_report_is_read_only_and_independent_of_rewrite_readiness() {
    let c = TestContext::new();
    let list = || fields(engine(&c, &["tracked-files"]));
    let file = c.repository.join("both.txt");
    fs::write(&file, "first").unwrap();
    fs::write(c.repository.join("old name"), "rename me").unwrap();
    fs::write(c.repository.join("removed"), "later deleted").unwrap();
    c.git_ok(["add", "--all"]);
    let head = c.commit("first", MATCHING, MATCHING);
    fs::write(c.repository.join("untracked"), "ignored").unwrap();
    assert_eq!(list(), ["0"]);
    c.git_ok(["mv", "old name", "new name"]);
    fs::write(&file, "staged").unwrap();
    c.git_ok(["add", "both.txt"]);
    fs::write(&file, "in progress").unwrap();
    fs::remove_file(c.repository.join("removed")).unwrap();
    let before = c.all_objects();
    let index = c.repository.join(".git/index");
    let staged = fs::read(&index).unwrap();
    let marker = c.repository.join(".git/CHERRY_PICK_HEAD");
    fs::write(&marker, format!("{head}\n")).unwrap();
    assert_eq!(
        list(),
        [
            "0",
            "both",
            "Staged and unstaged modifications",
            r#""both.txt""#,
            "staged",
            "Staged rename",
            r#""old name" → "new name""#,
            "unstaged",
            "Unstaged deletion",
            r#""removed""#,
        ]
    );
    assert_refused(
        &engine(&c, &["check-repository"]),
        "cherry-pick is in progress",
    );
    fs::remove_file(marker).unwrap();
    assert_refused(&engine(&c, &["check-repository"]), "commit or stash");
    assert_eq!(fs::read(index).unwrap(), staged);
    assert_eq!(fs::read_to_string(&file).unwrap(), "in progress");
    assert_eq!(c.all_objects(), before);
    c.assert_unpublished(&head);
}

#[test]
fn reviewed_plan_is_bound_to_profile_branch_tip_and_counts() {
    let context = TestContext::configured("author");
    let old = context.commit("before preview", MATCHING, MATCHING);
    let preview = fields(engine(&context, &["preview"]));
    let token = signing_token(&preview);
    assert_eq!(preview[0], "refs/heads/main");
    assert_eq!(preview[1], old);
    assert_eq!(preview[6], "1");
    assert_eq!(&preview[12..], [format!("sign {old}")]);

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
    assert_eq!(
        &fresh[12..],
        [format!("sign {old}"), format!("recreate {newer}")]
    );
    let mut changed_counts = fresh.clone();
    changed_counts[6] = "0".into();
    assert_refused(
        &engine(&context, &["apply", &signing_token(&changed_counts)]),
        "Preview again",
    );
    context.assert_unpublished(&newer);
    let applied = fields(engine(&context, &["apply", &signing_token(&fresh)]));
    assert_eq!(&applied[..12], &fresh[..12]);
    let tip = &applied[12];
    let backup = &applied[13];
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
    let stored = stdout_text(&context.git_ok(["config", "--local", "--get", "autopen.profile"]));
    assert_eq!(profile[9], stored.trim_end().splitn(6, ':').nth(5).unwrap());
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
        .env_remove("AUTOPEN_TEST_SESSION")
        .env("AUTOPEN_TEST_REPO", &context.repository)
        .env("AUTOPEN_TEST_DATA", context.root.join("desktop-data"))
        .env("AUTOPEN_TEST_GPG", &context.gpg_program)
        .env("AUTOPEN_TEST_NAME", MATCH_NAME)
        .env("AUTOPEN_TEST_EMAIL", MATCH_EMAIL);
    command
}

#[cfg(feature = "desktop-smoke")]
#[test]
fn electron_pages_history_and_reverses_only_the_confirmed_rewrite() {
    let c = TestContext::new();
    let root = c.commit("Start the archive", MATCHING, MATCHING);
    let tree = c.rev_parse("HEAD^{tree}");
    let mut tip = root;
    for n in 1..=246 {
        tip = graph::fixture(&c, &tree, &[&tip], &format!("Archive revision {n}"));
    }
    c.git_ok(["update-ref", "refs/heads/main", &tip]);
    window(&c)
        .env("AUTOPEN_TEST_HISTORY", "restore")
        .env_remove("AUTOPEN_TEST_SCREENSHOT")
        .checked("exercise paged history, undo and redo");
    let edited = c.rev_parse("HEAD");
    assert_ne!(tip, edited);
    assert_eq!(c.rev_parse("refs/heads/review/after-edit"), edited);
    assert_eq!(c.rev_parse("HEAD^{tree}"), tree);
    assert!(c.raw_commit("HEAD").ends_with("\n\nReviewed archive\n"));
    assert_eq!(c.rev_parse("HEAD^"), c.rev_parse(&format!("{tip}^")));
    let backups = c.backup_refs();
    assert_eq!(backups.len(), 3);
    assert_eq!(backups.iter().filter(|item| item.1 == tip).count(), 2);
    assert_eq!(backups.iter().filter(|item| item.1 == edited).count(), 1);
    for stage in ["graph-save", "graph-resume", "graph-changed"] {
        if stage == "graph-changed" {
            c.git_ok(["tag", "changed-after-close", "HEAD"]);
        }
        window(&c)
            .env("AUTOPEN_TEST_SESSION", stage)
            .env("AUTOPEN_TEST_DATA", c.root.join("graph-session"))
            .env_remove("AUTOPEN_TEST_SCREENSHOT")
            .checked("restore a history view across restarts");
        assert_eq!(c.rev_parse("HEAD"), edited);
        assert_eq!(c.backup_refs(), backups);
    }
}

#[cfg(feature = "desktop-smoke")]
#[test]
fn electron_history_explores_compares_edits_and_verifies_ssh() {
    let mut c = TestContext::new();
    let project = c.root.join("cadence");
    std::fs::rename(&c.repository, &project).unwrap();
    c.repository = project;
    keys::generate_ssh(&c, "cadence");
    let external = keys::generate_ssh(&c, "external");
    let picked = c.root.join("team key");
    fs::rename(&external, &picked).unwrap();
    fs::rename(external.with_extension("pub"), picked.with_extension("pub")).unwrap();
    c.git_ok(["config", "--local", "user.name", "Mira Chen"]);
    c.git_ok(["config", "--local", "user.email", "mira@example.test"]);
    c.git_ok(["config", "--local", "user.signingkey", "~/.ssh/cadence.pub"]);
    c.git_ok(["config", "--local", "gpg.format", "ssh"]);
    fs::create_dir_all(c.repository.join("docs/nested")).unwrap();
    let lines = (1..=805).map(|n| format!("Line {n}\n")).collect::<String>();
    fs::write(c.repository.join("docs/nested/lines.txt"), lines).unwrap();
    c.git_ok(["add", "--", "docs/nested/lines.txt"]);
    let root=edits::commit_file(&c, "timeline.ts", b"export function ticks(start: number, end: number) {\n  const values = []\n  for (let n = start; n < end; n++) {\n    values.push(n)\n  }\n  return values\n}\n", "Initialize the desktop workspace");
    let tree = c.rev_parse("HEAD^{tree}");
    let build = |parents: &[&str], name: &str, day: u64, message: &str| {
        let person = format!(
            "{name} <{}@example.test>",
            name.split_whitespace().next().unwrap().to_ascii_lowercase()
        );
        let time = 1_795_800_000 + day * 36_000;
        let parents = parents
            .iter()
            .map(|id| format!("parent {id}\n"))
            .collect::<String>();
        c.write_commit_object(format!("tree {tree}\n{parents}author {person} {time} +0000\ncommitter {person} {time} +0000\n\n{message}\n").as_bytes())
    };
    let a = build(
        &[&root],
        "Mira Chen",
        1,
        "Load local audio sources on demand",
    );
    let b = build(&[&a], "Teo Martin", 2, "Use shared playback controls");
    let c1 = build(
        &[&a],
        "Nadia Iqbal",
        3,
        "Make the playhead keyboard accessible",
    );
    let d = build(&[&c1], "Nadia Iqbal", 4, "Add labels to playback controls");
    let e = build(
        &[&b, &d],
        "Mira Chen",
        5,
        "Merge accessibility improvements",
    );
    let f = build(&[&e], "Mira Chen", 6, "Restore the last open session");
    let g = build(&[&e], "Jules Kim", 7, "Draw a waveform for each track");
    let h = build(&[&f], "Teo Martin", 8, "Keep the selection while zooming");
    let i = build(&[&g], "Jules Kim", 9, "Cache waveform peaks between frames");
    let j = build(&[&g], "Anika Patel", 10, "Adjust contrast for muted tracks");
    let k = build(&[&i, &j], "Jules Kim", 11, "Merge waveform color tokens");
    let m = build(
        &[&h, &k],
        "Mira Chen",
        12,
        "Merge the waveform renderer\n\nInclude contrast fixes.",
    );
    let n = build(&[&m], "Nadia Iqbal", 13, "Preserve loop points on export");
    c.git_ok(["update-ref", "refs/heads/main", &n]);
    for (reference, oid) in [
        ("refs/heads/feature/waveforms", &k),
        ("refs/remotes/origin/main", &m),
        ("refs/heads/contrast", &j),
        ("refs/tags/v1.4.0", &f),
        ("refs/heads/keyboard", &d),
    ] {
        c.git_ok(["update-ref", reference, oid]);
    }
    fs::write(c.repository.join("timeline.ts"), b"export function ticks(start: number, end: number, step = 1) {\n  const values = []\n  if (step <= 0) return values\n\n  const first = Math.ceil(start / step) * step\n  for (let n = first; n <= end; n += step) {\n    values.push(n)\n  }\n  return values\n}\n").unwrap();
    // Keep a second file large enough to exercise paged patch navigation.
    let mut tests = String::from("expect(ticks(1, 8, 2)).toEqual([2, 4, 6, 8])\n");
    tests.push_str(&"// Test case\n".repeat(820));
    tests.push_str("// qol-tail-marker\n");
    tests.push_str(&"// More cases\n".repeat(2400));
    tests.push_str("// qol-final-marker\n");
    fs::write(c.repository.join("timeline.test.ts"), tests).unwrap();
    c.git_ok(["add", "."]);
    c.git(["commit","-m","Snap timeline ticks to the beat grid","-m","Keep markers aligned with the start of each bar, even when a selection begins between beats.\n\nRefs: #148"])
        .env("GIT_AUTHOR_DATE","1796304000 +0000").env("GIT_COMMITTER_DATE","1796304000 +0000")
        .checked("add timeline grid");
    let tip = c.rev_parse("HEAD");
    let final_tree = c.rev_parse("HEAD^{tree}");
    // Start each read workflow with its own session and check for unexpected
    // writes before another scenario can change the evidence.
    for (scenario, description) in [
        ("browse", "navigate the graph and compare refs"),
        ("find", "browse snapshots and trace lines"),
        ("batch", "preview batch edits and navigate the commit menu"),
        ("diff", "compare and search changed files"),
    ] {
        window(&c)
            .env("AUTOPEN_TEST_HISTORY", scenario)
            .env(
                "AUTOPEN_TEST_DATA",
                c.root.join(format!("{scenario}-session")),
            )
            .env_remove("AUTOPEN_TEST_SCREENSHOT")
            .checked(description);
        assert_eq!(c.rev_parse("HEAD"), tip);
        assert!(c.backup_refs().is_empty());
    }
    window(&c)
        .env("AUTOPEN_TEST_HISTORY", "write")
        .env("AUTOPEN_TEST_SSH_PUB", picked.with_extension("pub"))
        .env_remove("AUTOPEN_TEST_SCREENSHOT")
        .checked("run the history and SSH window workflow");
    c.assert_single_backup(&tip);
    assert_eq!(c.rev_parse("HEAD^{tree}"), final_tree);
    assert!(
        c.raw_commit("HEAD")
            .ends_with("Align beat markers with the timeline\n\nPreserve partial bars.\n")
    );
    assert_eq!(
        fields(engine(&c, &["verify", &c.rev_parse("HEAD")]))[0],
        "verified"
    );
    assert_eq!(c.rev_parse("review/starting-point"), tip);
}

#[cfg(feature = "desktop-smoke")]
#[test]
fn electron_rebinds_a_relocated_ssh_key_only_after_explicit_selection() {
    let c = TestContext::new();
    let original = c.commit("Saved profile", MATCHING, MATCHING);
    let file = keys::generate_ssh(&c, "original");
    let fingerprint = &keys::ssh_fields(&c, "ssh-file")[1];
    fields(keys::choose(&c, "configure", fingerprint, "ssh-file"));
    let moved = file.with_file_name("moved");
    fs::rename(&file, &moved).unwrap();
    fs::rename(file.with_extension("pub"), moved.with_extension("pub")).unwrap();
    window(&c)
        .env("AUTOPEN_TEST_HISTORY", "relocate")
        .env_remove("AUTOPEN_TEST_SCREENSHOT")
        .checked("select the rediscovered SSH key pair");
    assert_eq!(
        fields(keys::choose(&c, "test-sign", fingerprint, "ssh-keep")),
        ["verified"]
    );
    c.assert_unpublished(&original);
}

#[cfg(feature = "desktop-smoke")]
#[test]
fn electron_switches_between_matching_folder_names_without_reordering_recent_history() {
    let first = TestContext::new();
    let second = TestContext::new();
    let original = first.commit("First workspace", MATCHING, MATCHING);
    let other = second.commit("Second workspace", MATCHING, MATCHING);
    window(&first)
        .env("AUTOPEN_TEST_HISTORY", "folders")
        .env("AUTOPEN_TEST_OTHER", &second.repository)
        .env_remove("AUTOPEN_TEST_SCREENSHOT")
        .checked("pin, filter and switch repositories with the same folder name");
    first.assert_unpublished(&original);
    second.assert_unpublished(&other);
}

#[cfg(feature = "desktop-smoke")]
#[test]
fn electron_loads_ten_pages_without_publishing_partial_results() {
    let c = TestContext::new();
    signing_chain(&c, 2641, 0);
    let tip = c.rev_parse("HEAD");
    window(&c)
        .env("AUTOPEN_TEST_HISTORY", "ten-pages")
        .env_remove("AUTOPEN_TEST_SCREENSHOT")
        .checked("exercise atomic ten-page history loading");
    c.assert_unpublished(&tip);
}

#[cfg(feature = "desktop-smoke")]
#[test]
fn electron_window_controls_preserve_the_loaded_history() {
    let c = TestContext::configured("author");
    c.commit("Prepare the release notes", OTHER, OTHER);
    c.commit("Update the examples", MATCHING, MATCHING);
    let tip = c.commit("Review documentation", MATCHING, MATCHING);
    let objects = c.all_objects();
    window(&c)
        .env("AUTOPEN_TEST_HISTORY", "window")
        .env_remove("AUTOPEN_TEST_SCREENSHOT")
        .checked("exercise desktop window controls");
    assert_eq!(c.all_objects(), objects);
    c.assert_unpublished(&tip);
}

#[cfg(feature = "desktop-smoke")]
#[test]
fn electron_workspace_protects_drafts_and_review_state() {
    let c = TestContext::configured("author");
    for i in 0..27 {
        fs::write(c.repository.join(format!("file-{i}.txt")), "original").unwrap();
    }
    c.git_ok(["add", "--all"]);
    let original = c.commit("Workspace draft source", MATCHING, MATCHING);
    let objects = c.all_objects();
    window(&c)
        .env("AUTOPEN_TEST_HISTORY", "workspace")
        .env_remove("AUTOPEN_TEST_SCREENSHOT")
        .checked("navigate to guide topics and preserve draft and review state");
    assert_eq!(c.all_objects(), objects);
    c.assert_unpublished(&original);
}

#[cfg(feature = "desktop-smoke")]
#[test]
fn electron_recovers_drafts_without_restoring_a_review_or_changing_git() {
    let context = TestContext::configured("author");
    let slow = context.compile_fixture(
        "slow-git",
        "fn main() { std::thread::sleep(std::time::Duration::from_secs(3)); }",
        &[],
    );
    context.commit(
        "Earlier subject\n\nKeep the whole body.",
        MATCHING,
        MATCHING,
    );
    let original = context.commit("Draft source\n\nKeep this too.", MATCHING, MATCHING);
    let saved = || {
        context
            .git_ok(["config", "--get", "autopen.profile"])
            .stdout
    };
    let profile = saved();
    let exercise = |stage: &str| {
        let mut command = window(&context);
        if stage == "draft-profile" {
            // Exercise the alternate choice without consuming the original recovery copy.
            let other = context.root.join("profile-recovery");
            std::fs::create_dir(&other).unwrap();
            for entry in std::fs::read_dir(context.root.join("desktop-data")).unwrap() {
                let path = entry.unwrap().path();
                if path.ends_with("width")
                    || (path.extension().is_some_and(|ext| ext == "json")
                        && !path.ends_with("git-autopen-draft.json"))
                {
                    std::fs::copy(&path, other.join(path.file_name().unwrap())).unwrap();
                }
            }
            command.env("AUTOPEN_TEST_DATA", other);
        }
        let output = command
            .env_remove("AUTOPEN_TEST_SCREENSHOT")
            .env("AUTOPEN_TEST_SLOW_GIT", &slow)
            .env("AUTOPEN_TEST_SESSION", stage)
            .checked("recover unfinished history and profile drafts");
        assert!(stdout_text(&output).contains("Desktop workflow passed"));
        assert_eq!(saved(), profile);
        assert!(context.backup_refs().is_empty());
    };
    exercise("draft-crash");
    let newer = context.commit("A later change", MATCHING, MATCHING);
    exercise("draft-stale");
    exercise("draft-profile");
    assert_eq!(context.rev_parse("HEAD"), newer);
    context.git_ok(["update-ref", "refs/heads/main", &original, &newer]);
    exercise("draft-recover");
    exercise("draft-cleared");
    // A fetch can push the original selection past the first page of All branches.
    let tree = context.rev_parse("HEAD^{tree}");
    let mut fetched = original.clone();
    for n in 1..=240 {
        fetched = graph::fixture(&context, &tree, &[&fetched], &format!("Fetched {n}"));
    }
    context.git_ok(["update-ref", "refs/remotes/origin/topic", &fetched]);
    exercise("draft-relocated");
    exercise("draft-kept");
    exercise("draft-resume");
    assert_eq!(context.rev_parse("HEAD"), original);
}

#[cfg(feature = "desktop-smoke")]
#[test]
fn electron_remembers_update_permission_and_verifies_postponed_downloads() {
    let context = TestContext::configured("author");
    let original = context.commit("Keep working during downloads", MATCHING, MATCHING);
    for (folder, stages) in [
        ("permissions", &["import-consent", "import-restart"][..]),
        ("manual", &["decline", "declined"][..]),
        ("automatic", &["allow", "allowed", "postponed"][..]),
        (
            "switch",
            &["switch-stable", "switch-nightly", "switch-back"][..],
        ),
        ("withdraw", &["withdraw"][..]),
    ] {
        for stage in stages {
            let output = window(&context)
                .env("AUTOPEN_TEST_DATA", context.root.join(folder))
                .env_remove("AUTOPEN_TEST_SCREENSHOT")
                .env("AUTOPEN_TEST_SESSION", stage)
                .checked("check update consent, focus and installer retention");
            assert!(stdout_text(&output).contains("Desktop workflow passed"));
            assert_eq!(context.rev_parse("HEAD"), original);
            assert!(context.backup_refs().is_empty());
        }
    }
}

#[cfg(feature = "desktop-smoke")]
#[test]
fn electron_settings_and_profile_round_trip_across_restarts() {
    let context = TestContext::configured("author");
    let original = context.commit("Check session restoration", MATCHING, MATCHING);
    let saved_profile = || {
        context
            .git_ok(["config", "--local", "--get", "autopen.profile"])
            .stdout
    };
    let profile = saved_profile();
    for stage in ["configure", "reopen", "cleared"] {
        let output = window(&context)
            .env_remove("AUTOPEN_TEST_SCREENSHOT")
            .env("AUTOPEN_TEST_SESSION", stage)
            .checked("settings and workspace restoration in Electron");
        assert!(stdout_text(&output).contains("Desktop workflow passed"));
        assert_eq!(context.rev_parse("HEAD"), original);
        assert!(context.backup_refs().is_empty());
        assert_eq!(saved_profile(), profile);
    }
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
fn electron_checks_the_confirmed_publication_when_recovery_cleanup_fails() {
    let context = TestContext::new();
    let original = context.commit("Desktop smoke test", MATCHING, MATCHING);
    let output = window(&context)
        .env("AUTOPEN_TEST_HOLD_RECEIPT", "1")
        .checked("inspect the signed history after a locked recovery record");
    assert!(stdout_text(&output).contains("Desktop workflow passed"));
    context.assert_signed("HEAD");
    context.assert_single_backup(&original);
}

#[cfg(feature = "desktop-smoke")]
#[test]
fn electron_inspects_uncertain_publication_through_the_window() {
    let context = TestContext::configured("author");
    signing_chain(&context, 1, 50);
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
    let token = signing_token(&preview);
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
        let listing = fields(
            desktop(&context, directory)
                .args(["graph", id, "head", "topo", "", "", "0", ""])
                .run(),
        );
        assert_eq!(listing[0], tip);
        assert_eq!(listing[1], format!("refs/heads/{branch}"));
        assert_eq!(listing[3], (directory == &bare).to_string());
        let status = fields(
            desktop(&context, directory)
                .args(["tracked-files", id])
                .run(),
        );
        assert_eq!(status, [if directory == &bare { "bare" } else { "0" }]);
        let plan = fields(desktop(&context, directory).args(["preview", id]).run());
        assert_eq!(plan[0], format!("refs/heads/{branch}"));
        assert_eq!(plan[1], tip);
        let applied = fields(
            desktop(&context, directory)
                .args(["apply", id, &signing_token(&plan)])
                .arg(context.root.join(format!("receipt-{branch}")))
                .run(),
        );
        assert_ne!(applied[12], tip);
        assert_eq!(
            stdout_text(
                &context
                    .git_at(directory, ["rev-parse", "HEAD"])
                    .checked("read new tip")
            )
            .trim(),
            applied[12]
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
    let unsigned = context.commit("unsigned", MATCHING, MATCHING);
    let foreign =
        context.signed_commit_with_fingerprint("different key", MATCHING, MATCHING, &second);
    let tip = context.signed_commit("valid but parent changes", MATCHING, MATCHING);
    let before = context.all_objects();
    let plan = fields(engine(&context, &["preview"]));
    assert_eq!(&plan[3..10], ["3", "3", "1", "3", "0", "1", "1"]);
    assert_eq!(plan[10].len(), 64);
    assert_eq!(plan[10], plan[11]);
    assert_eq!(
        &plan[12..],
        [
            format!("sign {unsigned}"),
            format!("replace {foreign}"),
            format!("resign {tip}")
        ]
    );
    for index in [8, 9, 10, 11] {
        let mut altered = plan.clone();
        altered[index] = "0".repeat(plan[index].len());
        assert_refused(
            &engine(&context, &["apply", &signing_token(&altered)]),
            "Preview again",
        );
        context.assert_unpublished(&tip);
    }
    assert_eq!(context.all_objects(), before);
    let applied = fields(engine(&context, &["apply", &signing_token(&plan)]));
    assert_eq!(&applied[..12], &plan[..12]);
    for oid in context.commits_oldest_first() {
        context.assert_signed(&oid);
    }
    let again = fields(engine(&context, &["preview"]));
    assert_eq!(&again[5..10], ["3", "0", "0", "0", "0"]);
    assert_eq!(again.len(), 12);
}

#[test]
fn pending_record_blocks_publication_and_lost_acknowledgement_preserves_both_refs() {
    let context = TestContext::configured("author");
    let original = context.commit("pending", MATCHING, MATCHING);
    let plan = signing_token(&fields(engine(&context, &["preview"])));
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
