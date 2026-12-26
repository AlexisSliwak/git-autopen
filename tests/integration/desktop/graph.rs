use super::*;

#[test]
fn navigator_reads_only_local_snapshot_files_and_head_movements() {
    for format in ["sha1", "sha256"] {
        let c = TestContext::new_with_object_format(Some(format));
        assert!(fields(engine(&c, &["reflog"])).is_empty());
        let dir = c.repository.join("directory");
        fs::create_dir(&dir).unwrap();
        fs::write(dir.join("first file.txt"), "café\n<pre>").unwrap();
        fs::write(dir.join("binary"), b"bin\0ary").unwrap();
        let mut data = "a".repeat(256 * 1024 - 1);
        data.push_str("é!");
        fs::write(dir.join("big"), data).unwrap();
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink("first file.txt", dir.join("link")).unwrap();
            fs::write(dir.join("\tname\n"), "").unwrap();
        }
        c.git_ok(["add", "."]);
        let tip = c.commit("test navigation", MATCHING, MATCHING);
        let tree = c.rev_parse("HEAD^{tree}");
        let next = c.commit("next", MATCHING, MATCHING);
        let log = fields(engine(&c, &["reflog"]));
        assert_eq!(log[0], next);
        let (time, offset) = log[1].split_once(' ').unwrap();
        assert!(time.parse::<i64>().is_ok(), "{log:?}");
        assert_eq!(offset.len(), 5);
        assert!(offset.starts_with(['+', '-']) && offset[1..].bytes().all(|c| c.is_ascii_digit()));
        assert!(log[2].contains("next"));
        assert_eq!(log[3], tip);
        fs::write(dir.join("first file.txt"), "uncommitted").unwrap();
        let objects = c.all_objects();
        assert_eq!(
            fields(engine(&c, &["resolve", &tip[..8].to_ascii_uppercase()])),
            [tip.as_str()]
        );
        assert_refused(&engine(&c, &["resolve", "HEAD~1"]), "seven hexadecimal");
        assert_refused(&engine(&c, &["resolve", "--all"]), "seven hexadecimal");
        let listing = fields(engine(&c, &["tree", &tree]));
        let folder = listing[1..]
            .chunks_exact(5)
            .find(|f| f[3] == "directory")
            .unwrap();
        assert_eq!(folder[1], "tree");
        let files = fields(engine(&c, &["tree", &folder[2]]));
        let read = |name: &str| {
            let entry = files[1..].chunks_exact(5).find(|f| f[3] == name).unwrap();
            fields(engine(&c, &["blob", &entry[2]]))
        };
        assert_eq!(read("first file.txt"), ["11", "0", "0", "café\n<pre>"]);
        let blob = c.rev_parse("HEAD:directory/first file.txt");
        c.git_ok(["config", "diff.suspicious.textconv", "must-not-run"]);
        fs::create_dir_all(c.repository.join(".git/info")).unwrap();
        fs::write(
            c.repository.join(".git/info/attributes"),
            "*.txt diff=suspicious\n",
        )
        .unwrap();
        let blame = fields(engine(
            &c,
            &["blame", &next, &blob, "directory/first file.txt", "1"],
        ));
        assert_eq!(blame.len(), 8);
        assert_eq!(
            &blame[..4],
            [tip.as_str(), "1", MATCH_NAME, "test navigation"]
        );
        assert_eq!(blame[5], "2");
        assert_refused(
            &engine(&c, &["blame", &next, &blob, "../.git/config", "1"]),
            "committed snapshot",
        );
        assert_refused(
            &engine(&c, &["blame", &next, &blob, "directory/binary", "1"]),
            "does not match",
        );
        assert_refused(
            &engine(
                &c,
                &["blame", &next, &blob, "directory/first file.txt", "0"],
            ),
            "committed snapshot",
        );
        assert_eq!(read("binary"), ["7", "0", "1", ""]);
        let big = read("big");
        assert_eq!(&big[..3], ["262146", "1", "0"]);
        assert_eq!(big[3].len(), 256 * 1024 - 1);
        #[cfg(unix)]
        {
            assert_eq!(read("link")[3], "first file.txt");
            assert_eq!(read("\tname\n"), ["0", "0", "0", ""]);
        }
        assert_refused(&engine(&c, &["tree", &tip]), "not a tree");
        assert_refused(&engine(&c, &["blob", &tree]), "not a blob");
        assert_refused(&engine(&c, &["blob", "HEAD:.env"]), "invalid object ID");
        assert_eq!(objects, c.all_objects());
        assert_eq!(c.rev_parse("HEAD"), next);
    }
}

#[test]
fn stashes_include_older_entries_and_untracked_parents_without_applying_them() {
    let c = TestContext::new();
    c.git_ok(["config", "user.name", MATCH_NAME]);
    c.git_ok(["config", "user.email", MATCH_EMAIL]);
    assert!(fields(engine(&c, &["stashes"])).is_empty());
    let tip = edits::commit_file(&c, "sample", b"base\n", "base");
    for text in ["one", "two"] {
        fs::write(c.repository.join("sample"), text).unwrap();
        fs::write(c.repository.join("extra"), text).unwrap();
        c.git_ok(["stash", "push", "--include-untracked", "-m", text]);
    }
    let records = fields(engine(&c, &["stashes"]));
    assert_eq!(records.len(), 6);
    assert!(records[2].contains("two"));
    assert!(records[5].contains("one"));
    assert_eq!(records[3], c.rev_parse("stash@{1}"));
    let listing = graph(&c, &records[3]);
    assert_eq!(rows(&listing)[0][1].split_whitespace().count(), 3);
    assert_eq!(c.rev_parse("HEAD"), tip);
    assert!(c.git_ok(["status", "--porcelain"]).stdout.is_empty());
    assert_eq!(c.rev_parse("refs/stash"), records[0]);
}

#[test]
fn comparisons_distinguish_unrelated_ancestry_from_multiple_criss_cross_merge_bases() {
    let c = TestContext::new();
    let root = c.commit("root", MATCHING, MATCHING);
    let tree = c.rev_parse("HEAD^{tree}");
    let orphan = fixture(&c, &tree, &[], "orphan");
    let a = fixture(&c, &tree, &[&root], "a");
    let b = fixture(&c, &tree, &[&root], "b");
    let first = fixture(&c, &tree, &[&a, &b], "first");
    let second = fixture(&c, &tree, &[&b, &a], "second");
    let compare = |x: &str, y: &str| fields(engine(&c, &["relation", x, y]));
    assert_eq!(compare(&first, &orphan), ["4", "1"]);
    assert_eq!(compare(&root, &first), ["0", "3", root.as_str()]);
    let relation = compare(&first, &second);
    assert_eq!(&relation[..2], ["1", "1"]);
    assert_eq!(relation.len(), 4);
    assert!(relation[2..].contains(&a) && relation[2..].contains(&b));
    assert_refused(&engine(&c, &["relation", &tree, &root]), "not a commit");
}

#[test]
fn graph_keeps_real_parent_ids_at_shallow_boundaries_and_peels_nested_tags() {
    let c = TestContext::new();
    let root = c.commit("root", MATCHING, MATCHING);
    let last = c.commit("last", MATCHING, MATCHING);
    for (name, target) in [("inner", last.as_str()), ("outer", "inner")] {
        c.git_ok([
            "-c",
            "user.name=Local",
            "-c",
            "user.email=l@e",
            "tag",
            "-a",
            "-m",
            "tag",
            name,
            target,
        ]);
    }
    fs::write(c.repository.join(".git/shallow"), format!("{last}\n")).unwrap();
    let listing = graph(&c, "head");
    assert_eq!(listing[2], "true");
    assert!(
        listing
            .windows(3)
            .any(|r| r == ["refs/tags/outer", &last, "annotated"])
    );
    assert_eq!(rows(&listing).len(), 1);
    assert_eq!(rows(&listing)[0][1], root);
    assert!(rows(&listing)[0][11].contains("shallow"));
    let filtered = fields(engine(
        &c,
        &["graph", "head", "topo", "grep", "last", "0", ""],
    ));
    assert!(rows(&filtered)[0][11].contains("shallow"));
    let linked = c.root.join("shallow worktree");
    c.git(["worktree", "add", "--detach"])
        .arg(&linked)
        .checked("add shallow worktree");
    let id = &open(&c, &linked)[0];
    let from_linked = fields(
        desktop(&c, &linked)
            .args(["graph", id, "head", "topo", "", "", "0", ""])
            .run(),
    );
    assert!(rows(&from_linked)[0][11].contains("shallow"));
    let tip = c.commit("newest", MATCHING, MATCHING);
    let filtered = fields(engine(
        &c,
        &["graph", "head", "topo", "grep", "newest", "0", ""],
    ));
    assert_eq!(rows(&filtered)[0][0], tip);
    assert!(!rows(&filtered)[0][11].contains("shallow"));
    let page = graph(&c, "head");
    fs::write(c.repository.join(".git/shallow"), format!("{root}\n")).unwrap();
    assert_refused(
        &engine(&c, &["graph", "head", "topo", "", "", "1", &page[4]]),
        "Refresh the graph",
    );
    assert_eq!(rows(&graph(&c, "head")).len(), 3);
}

fn graph(c: &TestContext, scope: &str) -> Vec<String> {
    fields(engine(c, &["graph", scope, "topo", "", "", "0", ""]))
}

fn rows(data: &[String]) -> Vec<&[String]> {
    let start = 7 + 3 * data[6].parse::<usize>().unwrap();
    assert_eq!((data.len() - start) % 13, 0);
    data[start..].chunks_exact(13).collect()
}

pub(super) fn fixture(c: &TestContext, tree: &str, parents: &[&str], message: &str) -> String {
    let parents = parents
        .iter()
        .map(|id| format!("parent {id}\n"))
        .collect::<String>();
    c.write_commit_object(format!("tree {tree}\n{parents}author {MATCH_NAME} <{MATCH_EMAIL}> 1700000000 +0530\ncommitter {OTHER_NAME} <{OTHER_EMAIL}> 1700000001 -0400\n\n{message}\n").as_bytes())
}

#[test]
fn graph_handles_unborn_detached_disconnected_octopus_and_annotated_tag_refs() {
    let c = TestContext::new();
    let unborn = graph(&c, "head");
    assert_eq!(&unborn[..4], ["", "refs/heads/main", "false", "false"]);
    assert!(rows(&unborn).is_empty());
    let first = c.commit("root", MATCHING, MATCHING);
    let tree = c.rev_parse("HEAD^{tree}");
    let other = fixture(&c, &tree, &[], "disconnected");
    let left = fixture(&c, &tree, &[&first], "left");
    let right = fixture(&c, &tree, &[&first], "right");
    let third = fixture(&c, &tree, &[&first], "third");
    let octopus = fixture(
        &c,
        &tree,
        &[&left, &right, &third],
        "octopus\n\nMerge all three.",
    );
    c.git_ok(["update-ref", "refs/heads/main", &octopus]);
    c.git_ok(["update-ref", "refs/remotes/origin/other", &other]);
    c.git_ok(["update-ref", "refs/tags/v1", &right]);
    c.git_ok([
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.test",
        "tag",
        "-a",
        "-m",
        "release",
        "v2",
        &octopus,
    ]);
    c.git_ok(["tag", "not-a-commit", &tree]);
    let objects = c.all_objects();
    let head = graph(&c, "head");
    assert_eq!(rows(&head).len(), 5);
    assert_eq!(rows(&head)[0][1], format!("{left} {right} {third}"));
    assert_eq!(rows(&head)[0][5], "1700000000 +0530");
    assert_eq!(rows(&head)[0][8], "1700000001 -0400");
    assert_eq!(rows(&head)[0][12], "octopus");
    assert_eq!(
        fields(engine(&c, &["detail", &octopus]))[12],
        "octopus\n\nMerge all three.\n"
    );
    assert!(
        head.windows(3)
            .any(|r| r == ["refs/tags/v2", octopus.as_str(), "annotated"])
    );
    assert!(
        head.windows(3)
            .any(|r| r == ["refs/tags/v1", right.as_str(), "tag"])
    );
    assert!(
        head.windows(3)
            .any(|r| r == ["refs/remotes/origin/other", other.as_str(), "remote"])
    );
    assert_eq!(rows(&graph(&c, "all")).len(), 6);
    let first_parent = fields(engine(&c, &["graph", "head", "first", "", "", "0", ""]));
    assert_eq!(rows(&first_parent).len(), 3);
    let found = fields(engine(
        &c,
        &["graph", "head", "date", "grep", "ALL THREE.", "0", ""],
    ));
    assert_eq!(rows(&found).len(), 1);
    assert_eq!(rows(&found)[0][1], rows(&head)[0][1]);
    assert_eq!(rows(&graph(&c, &right)).len(), 2);
    c.git_ok(["switch", "--detach", &third]);
    let detached = graph(&c, "head");
    assert_eq!(detached[0], third);
    assert_eq!(detached[1], "");
    assert_eq!(objects, c.all_objects());
    fields(engine(&c, &["branch", &first, "from/history"]));
    assert_eq!(c.rev_parse("from/history"), first);
    assert_eq!(
        fields(engine(&c, &["branch-tip", "from/history"])),
        [first.as_str()]
    );
    c.git_ok(["tag", "history", &third]);
    assert_refused(&engine(&c, &["branch-tip", "history"]), "Could not confirm");
    for invalid in ["-D", "HEAD", "../main", "main~1", "@{-1}"] {
        assert_refused(&engine(&c, &["branch-tip", invalid]), "branch name");
    }
    assert_eq!(c.rev_parse("HEAD"), third);
    assert_refused(
        &engine(&c, &["branch", &third, "from/history"]),
        "Could not create",
    );
    assert_refused(
        &engine(&c, &["branch", "--help", "bad"]),
        "invalid object ID",
    );
    assert_refused(
        &engine(&c, &["branch", &third, "-D"]),
        "valid new branch name",
    );
}

#[test]
fn diff_is_literal_handles_root_binary_renames_and_does_not_execute_external_helpers() {
    let c = TestContext::new_with_object_format(Some("sha256"));
    fs::write(c.repository.join("before.txt"), "hello\nworld\n").unwrap();
    fs::write(c.repository.join("binary"), b"hello\0world").unwrap();
    c.git_ok(["add", "."]);
    let root = c.commit("first", MATCHING, MATCHING);
    c.git_ok(["config", "diff.external", "not-a-valid-helper"]);
    c.git_ok(["config", "diff.suspicious.textconv", "not-a-valid-helper"]);
    fs::create_dir_all(c.repository.join(".git/info")).unwrap();
    fs::write(
        c.repository.join(".git/info/attributes"),
        "*.txt diff=suspicious\n",
    )
    .unwrap();
    c.git_ok(["mv", "before.txt", "after file.txt"]);
    let tip = c.commit("rename", MATCHING, MATCHING);
    let objects = c.all_objects();
    let diff = fields(engine(&c, &["diff", "", &root, "exact", "3"]));
    assert_eq!(diff[0], "0");
    assert!(diff[1].contains("+hello\n+world\n"), "{diff:?}");
    assert!(diff[1].contains("Binary files"));
    assert_eq!(
        &diff[2..],
        ["2", "0", "", "before.txt", "-", "-", "", "binary"]
    );
    let rename = fields(engine(&c, &["diff", &root, &tip, "ignore", "10"]));
    assert_eq!(&rename[2..], ["0", "0", "before.txt", "after file.txt"]);
    let path = fields(engine(
        &c,
        &["graph", "head", "topo", "path", "after file.txt", "0", ""],
    ));
    assert_eq!(rows(&path).len(), 1);
    assert_eq!(rows(&path)[0][0], tip);
    let followed = fields(engine(
        &c,
        &["graph", "head", "topo", "follow", "after file.txt", "0", ""],
    ));
    assert_eq!(
        rows(&followed)
            .iter()
            .map(|row| &row[0])
            .collect::<Vec<_>>(),
        [&tip, &root]
    );
    assert_refused(
        &engine(&c, &["graph", "head", "topo", "follow", "../", "0", ""]),
        "inside this repository",
    );
    assert_refused(
        &engine(&c, &["graph", "head", "topo", "path", "../", "0", ""]),
        "inside this repository",
    );
    assert_refused(
        &engine(&c, &["diff", "", &tip, "exact", "3"]),
        "Choose a parent",
    );
    assert_eq!(objects, c.all_objects());
    assert_eq!(
        fields(engine(&c, &["diff", &tip, &tip, "exact", "0"])),
        ["0", ""]
    );
}

#[test]
fn code_search_finds_literal_additions_and_removals_without_diff_helpers() {
    let c = TestContext::new();
    let file = c.repository.join("query.txt");
    let put = |content: &str, message: &str| {
        fs::write(&file, content).unwrap();
        c.git_ok(["add", "query.txt"]);
        c.commit(message, MATCHING, MATCHING)
    };
    let start = put("const [a*] = true;\n", "first");
    put("const [a*] = false;\n--help\n", "keep the expression");
    let end = put("const a = false;\n--help\n", "remove it");
    fs::create_dir_all(c.repository.join(".git/info")).unwrap();
    fs::write(
        c.repository.join(".git/info/attributes"),
        "*.txt diff=custom\n",
    )
    .unwrap();
    c.git_ok(["config", "diff.external", "must-not-run"]);
    c.git_ok(["config", "diff.custom.textconv", "must-not-run"]);
    let objects = c.all_objects();
    let search = |query: &str| {
        let list = fields(engine(
            &c,
            &["graph", "head", "topo", "code", query, "0", ""],
        ));
        rows(&list)
            .iter()
            .map(|row| row[0].to_string())
            .collect::<Vec<_>>()
    };
    assert_eq!(search("[a*]"), [end, start]);
    assert_eq!(search("--help"), [c.rev_parse("HEAD^")]);
    assert_eq!(search(" a "), [c.rev_parse("HEAD")]);
    assert!(search("[A*]").is_empty());
    assert!(search("no such code").is_empty());
    assert_eq!(objects, c.all_objects());
}

#[test]
fn graph_pages_reject_changed_snapshots_and_bound_untrusted_commit_messages() {
    let c = TestContext::new();
    let root = c.commit("base", MATCHING, MATCHING);
    let tree = c.rev_parse("HEAD^{tree}");
    let mut last = root.clone();
    for i in 0..240 {
        last = fixture(&c, &tree, &[&last], &format!("commit {i}"));
    }
    let mut raw = c.raw_commit_bytes(&last);
    raw.extend_from_slice(b"non-utf8:\xff\0field\n");
    raw.resize(1_100_000, b'x');
    let huge = c.write_commit_fixture(&raw, true);
    c.git_ok(["update-ref", "refs/heads/main", &huge]);
    let page = graph(&c, "head");
    assert_eq!(page[5], "1");
    assert_eq!(rows(&page).len(), 240);
    assert!(rows(&page)[0][11].contains("truncated"));
    let detail = fields(engine(&c, &["detail", &huge]));
    assert_eq!(detail.len(), 13);
    assert!(detail[11].contains("lossy"));
    assert!(detail[11].contains("truncated"));
    let second = || engine(&c, &["graph", "head", "topo", "", "", "240", &page[4]]);
    let next = fields(second());
    assert_eq!(rows(&next).len(), 1);
    assert_eq!(rows(&next)[0][0], root);
    c.git_ok(["branch", "changed", &root]);
    assert_refused(&second(), "Refresh the graph");
    assert_refused(
        &engine(&c, &["graph", "--all", "date", "", "", "0", ""]),
        "invalid object ID",
    );
}
