use std::fs;

use crate::support::*;

#[test]
fn unsupported_signature_headers_fail_before_writing_objects() {
    let context = TestContext::configured("author");
    let mut old_tip = context.commit("unchanged base", OTHER, OTHER);
    let tree = context.rev_parse("HEAD^{tree}");
    for header in [
        "gpgsig\n",
        "gpgsig-sha256\n",
        "gpgsig-custom metadata\n",
        "gpgsignature metadata\n",
        "gpgsig\n folded data\n",
        "gpgsig\tmetadata\n",
    ] {
        let raw = format!(
            "tree {tree}\nauthor {MATCH_NAME} <{MATCH_EMAIL}> 1 +0000\ncommitter {OTHER_NAME} <{OTHER_EMAIL}> 2 +0000\n{header}\nambiguous signature header\n"
        );
        let tip = context.write_commit_object(raw.as_bytes());
        context.git_ok(["update-ref", "refs/heads/main", &tip, &old_tip]);
        old_tip = tip.clone();
        context.git_ok(["fsck", "--strict", "--no-dangling"]);
        let objects = context.all_objects();
        for args in [&["sign-history"][..], &["sign-history", "--apply"]] {
            assert_refused(
                &context.autopen(args).run(),
                "unsupported gpgsig-prefixed header",
            );
            assert_eq!(context.all_objects(), objects);
            context.assert_unpublished(&tip);
        }
    }
}

#[test]
fn valueless_unknown_headers_survive_signing_and_descendant_rewrites() {
    let context = TestContext::configured("author");
    let base = context.commit("unchanged base", OTHER, OTHER);
    let tree = context.rev_parse("HEAD^{tree}");
    let extra = b"x-flag\nx-folded\n continued value\nx-\xff\nx-tab\tflag\nx-cr\r\n";
    let mut matching_raw = format!("tree {tree}\nparent {base}\nauthor {MATCH_NAME} <{MATCH_EMAIL}> 1 +0000\ncommitter {OTHER_NAME} <{OTHER_EMAIL}> 2 +0000\n").into_bytes();
    matching_raw.extend_from_slice(extra);
    matching_raw.extend_from_slice(b"\nmatching raw commit\n");
    let matching = context.write_commit_object(&matching_raw);
    let mut descendant_raw = format!("tree {tree}\nparent {matching}\nauthor {OTHER_NAME} <{OTHER_EMAIL}> 1 +0000\ncommitter {OTHER_NAME} <{OTHER_EMAIL}> 2 +0000\n").into_bytes();
    descendant_raw.extend_from_slice(extra);
    descendant_raw.extend_from_slice(b"\nnonmatching descendant\n");
    let old_tip = context.write_commit_object(&descendant_raw);
    context.git_ok(["update-ref", "refs/heads/main", &old_tip, &base]);
    context.git_ok(["fsck", "--strict", "--no-dangling"]);
    let objects = context.all_objects();
    context
        .preview()
        .checked("preview valueless unknown headers");
    assert_eq!(context.all_objects(), objects);
    context.apply().checked("rewrite valueless unknown headers");
    let new_tip = context.rev_parse("HEAD");
    let new_matching = context.rev_parse("HEAD^");
    let (status, fingerprint) = context.signature_details(&new_matching);
    assert!(matches!(status.as_str(), "G" | "U"));
    assert_eq!(fingerprint, context.fingerprint);
    let descendant = context.raw_commit_bytes(&new_tip);
    assert!(
        !descendant
            .split(|&byte| byte == b'\n')
            .any(|line| line.starts_with(b"gpgsig ") || line.starts_with(b"gpgsig-sha256 "))
    );
    let mut expected_descendant = descendant_raw;
    let old_parent = format!("parent {matching}\n");
    let parent_at = expected_descendant
        .windows(old_parent.len())
        .position(|window| window == old_parent.as_bytes())
        .unwrap();
    expected_descendant[parent_at..parent_at + old_parent.len()]
        .copy_from_slice(format!("parent {new_matching}\n").as_bytes());
    assert_eq!(descendant, expected_descendant);
    let signed = context.raw_commit_bytes(&new_matching);
    assert!(
        signed
            .split(|&byte| byte == b'\n')
            .any(|line| line.starts_with(b"gpgsig "))
    );
    assert!(
        signed.starts_with(&matching_raw[..matching_raw.len() - b"\nmatching raw commit\n".len()])
    );
    assert_eq!(context.rev_parse("HEAD^^"), base);
    context.apply().checked("reuse valueless unknown headers");
    assert_eq!(context.rev_parse("HEAD"), new_tip);
    context.assert_single_backup(&old_tip);
}

#[test]
fn uppercase_parent_ids_preserve_unchanged_merge_headers() {
    let context = TestContext::configured("author");
    let base = context.commit("unchanged base", OTHER, OTHER);
    let matching = context.commit("matching side", MATCHING, MATCHING);
    let tree = context.rev_parse("HEAD^{tree}").to_ascii_uppercase();
    let identity = format!(
        "author {OTHER_NAME} <{OTHER_EMAIL}> 1 +0000\ncommitter {OTHER_NAME} <{OTHER_EMAIL}> 2 +0000\n"
    );
    let side_raw = format!(
        "tree {tree}\nparent {}\n{identity}\nunchanged side\n",
        base.to_ascii_uppercase()
    );
    let side = context.write_commit_object(side_raw.as_bytes());
    let matching_upper = matching.to_ascii_uppercase();
    let side_upper = side.to_ascii_uppercase();
    let merge_raw = format!(
        "tree {tree}\nparent {matching_upper}\nparent {side_upper}\n{identity}\nmixed uppercase merge\n"
    );
    let old_tip = context.write_commit_object(merge_raw.as_bytes());
    context.git_ok(["update-ref", "refs/heads/main", &old_tip, &matching]);
    context.git_ok(["fsck", "--strict", "--no-dangling"]);
    let objects = context.all_objects();
    context.preview().checked("preview uppercase parent IDs");
    assert_eq!(context.all_objects(), objects);
    context.apply().checked("rewrite uppercase parent IDs");
    let new_tip = context.rev_parse("HEAD");
    let new_matching = context.rev_parse("HEAD^1");
    assert_ne!(new_matching, matching);
    context.assert_signed(&new_matching);
    assert_eq!(context.rev_parse("HEAD^2"), side);
    assert_eq!(context.raw_commit(&side), side_raw);
    assert_eq!(
        context.raw_commit(&new_tip),
        merge_raw.replacen(
            &format!("parent {matching_upper}\n"),
            &format!("parent {new_matching}\n"),
            1
        )
    );
    context.apply().checked("reuse uppercase parent IDs");
    assert_eq!(context.rev_parse("HEAD"), new_tip);
    context.assert_single_backup(&old_tip);
}

#[test]
fn nonmatching_empty_names_are_preserved_when_rewriting_descendants() {
    let context = TestContext::configured("author");
    let parent = context.commit("matching root", MATCHING, MATCHING);
    let tree = context.rev_parse("HEAD^{tree}");
    let raw = format!(
        "tree {tree}\nparent {parent}\nauthor  <{OTHER_EMAIL}> 1 +0000\ncommitter  <{OTHER_EMAIL}> 2 +0000\n\nunnamed historical contributor\n"
    );
    let old_tip = context.write_commit_object(raw.as_bytes());
    context.git_ok(["update-ref", "refs/heads/main", &old_tip, &parent]);
    context.git_ok(["fsck", "--strict", "--no-dangling"]);
    assert_empty_identity_rewrite(&context, &old_tip, &parent, &raw);
}

#[test]
fn nonmatching_empty_email_is_preserved_when_rewriting_descendants() {
    let context = TestContext::configured("author");
    context.commit("matching root", MATCHING, MATCHING);
    let old_tip = context.commit("empty email", (OTHER_NAME, ""), (OTHER_NAME, ""));
    let old_raw = context.raw_commit(&old_tip);
    let old_parent = context.rev_parse("HEAD^");
    assert_empty_identity_rewrite(&context, &old_tip, &old_parent, &old_raw);
}

fn assert_empty_identity_rewrite(context: &TestContext, old_tip: &str, parent: &str, raw: &str) {
    let objects = context.all_objects();
    context
        .preview()
        .checked("preview empty historical identity");
    assert_eq!(context.all_objects(), objects);
    assert_eq!(context.rev_parse("HEAD"), old_tip);
    context.apply().checked("rewrite empty historical identity");
    let new_tip = context.rev_parse("HEAD");
    let new_parent = context.rev_parse("HEAD^");
    assert_ne!(new_parent, parent);
    assert_eq!(
        context.raw_commit(&new_tip),
        raw.replacen(
            &format!("parent {parent}\n"),
            &format!("parent {new_parent}\n"),
            1
        )
    );
    context.assert_signed(&new_parent);
    context.assert_unsigned(&new_tip);
    assert_eq!(context.backup_refs()[0].1, old_tip);
    context.apply().checked("reuse empty historical identity");
    assert_eq!(context.rev_parse("HEAD"), new_tip);
    context.assert_single_backup(old_tip);
}

#[test]
fn untracked_object_id_paths_do_not_block_history() {
    let context = TestContext::configured("author");
    let signed = context.signed_commit("signed root", MATCHING, MATCHING);
    let tip = context.commit("unsigned child", MATCHING, MATCHING);
    for oid in [&signed, &tip] {
        fs::write(context.repository.join(oid), b"untracked content").unwrap();
    }
    let objects = context.all_objects();
    context
        .preview()
        .checked("preview with object ID filenames");
    assert_eq!(context.all_objects(), objects);
    context.apply().checked("apply with object ID filenames");
    let rewritten = context.rev_parse("HEAD");
    assert_ne!(rewritten, tip);
    fs::write(
        context.repository.join(&rewritten),
        b"untracked rewritten ID",
    )
    .unwrap();
    let second = context
        .apply()
        .checked("reuse signatures with object ID filenames");
    assert!(stdout_text(&second).contains("No history changes are needed"));
    assert_eq!(context.rev_parse("HEAD"), rewritten);
    assert_eq!(context.backup_refs()[0].1, tip);
    for oid in [&signed, &tip] {
        assert_eq!(
            fs::read(context.repository.join(oid)).unwrap(),
            b"untracked content"
        );
    }
}

#[test]
fn preview_apply_and_second_run_cover_complete_linear_history() {
    let context = TestContext::configured("author");

    context.commit("matching root", MATCHING, MATCHING);
    context.commit("unmatched middle", OTHER, OTHER);
    context.commit("matching tip", MATCHING, OTHER);
    let old_tip = context.rev_parse("HEAD");
    let old_snapshot = context.history_snapshot();
    let old_objects = context.all_objects();
    fs::write(
        context.repository.join("untracked-preview-note.txt"),
        "untracked files are outside commit history\n",
    )
    .expect("write untracked preview file");

    let preview = context.preview().checked("preview historical signing");
    let preview_text = stdout_text(&preview);
    assert!(preview_text.contains("Matching commits to sign: 2"));
    assert!(preview_text.contains("Unsigned descendants to recreate: 1"));
    assert!(preview_text.contains("Preview only"));
    context.assert_unpublished(&old_tip);
    assert_eq!(context.all_objects(), old_objects, "preview wrote objects");

    let apply = context.apply().checked("apply historical signing");
    assert!(stdout_text(&apply).contains("History rewritten successfully"));
    let new_tip = context.rev_parse("HEAD");
    assert_ne!(new_tip, old_tip);
    assert_eq!(context.history_snapshot(), old_snapshot);
    let commits = context.commits_oldest_first();
    assert_eq!(commits.len(), 3);
    context.assert_signed(&commits[0]);
    context.assert_unsigned(&commits[1]);
    context.assert_signed(&commits[2]);

    context.assert_single_backup(&old_tip);
    let status = context.git_ok(["status", "--porcelain=v1", "--untracked-files=no"]);
    assert!(status.stdout.is_empty());

    let applied_objects = context.all_objects();
    let second = context.apply().checked("reapply already-signed history");
    assert!(stdout_text(&second).contains("No history changes are needed"));
    assert_eq!(context.rev_parse("HEAD"), new_tip);
    assert_eq!(context.backup_refs().len(), 1);
    assert_eq!(
        context.all_objects(),
        applied_objects,
        "no-op apply wrote objects"
    );
}

#[test]
fn sparse_rewrite_after_an_unchanged_batch_preserves_both_merge_parents() {
    let context = TestContext::configured("author");
    let mut import = String::new();
    for index in 1..=129 {
        import.push_str(&format!(
            "commit refs/heads/main\nmark :{index}\ncommitter {OTHER_NAME} <{OTHER_EMAIL}> 1700000000 +0000\ndata 1\nx\n"
        ));
        if index > 1 {
            import.push_str(&format!("from :{}\n", index - 1));
        }
        import.push('\n');
    }
    import.push_str("done\n");
    context
        .git(["fast-import", "--quiet", "--done"])
        .checked_with_input(import.as_bytes(), "import unchanged prefix");
    let unchanged = context.rev_parse("HEAD");
    let matching = context.commit("sign only this commit", MATCHING, OTHER);
    let tree = context.rev_parse("HEAD^{tree}");
    let merge = |second_parent: &str| {
        format!(
            "tree {tree}\nparent {unchanged}\nparent {second_parent}\nauthor {OTHER_NAME} <{OTHER_EMAIL}> 1 +0000\ncommitter {OTHER_NAME} <{OTHER_EMAIL}> 1 +0000\n\nmerge\n"
        )
    };
    let old_tip = context.write_commit_object(merge(&matching).as_bytes());
    context.git_ok(["update-ref", "refs/heads/main", &old_tip, &matching]);
    let objects = context.all_objects();
    let preview = context.preview().checked("preview sparse rewrite");
    for expected in [
        "Reachable commits: 131",
        "Matching commits to sign: 1",
        "Unsigned descendants to recreate: 1",
    ] {
        assert!(stdout_text(&preview).contains(expected));
    }
    assert_eq!(context.all_objects(), objects);
    context.apply().checked("apply sparse rewrite");
    let new_tip = context.rev_parse("HEAD");
    let signed = context.rev_parse("HEAD^2");
    context.assert_signed(&signed);
    assert_eq!(context.rev_parse("HEAD^2^"), unchanged);
    assert_eq!(context.raw_commit(&new_tip), merge(&signed));
    context.apply().checked("repeat sparse rewrite");
    assert_eq!(context.rev_parse("HEAD"), new_tip);
    context.assert_single_backup(&old_tip);
}

#[test]
fn sha256_history_uses_the_native_signature_header_and_is_idempotent() {
    let context = TestContext::new_with_object_format(Some("sha256"));
    context.setup("author");
    let old_tip = context.commit("matching sha256 commit", MATCHING, MATCHING);
    assert_eq!(old_tip.len(), 64);
    let old_snapshot = context.history_snapshot();

    let preview = context
        .preview()
        .checked("preview SHA-256 historical signing");
    assert!(stdout_text(&preview).contains("Matching commits to sign: 1"));
    assert_eq!(context.rev_parse("HEAD"), old_tip);

    context.apply().checked("apply SHA-256 historical signing");
    let new_tip = context.rev_parse("HEAD");
    assert_eq!(new_tip.len(), 64);
    assert_ne!(new_tip, old_tip);
    assert_eq!(context.history_snapshot(), old_snapshot);
    let raw = context.raw_commit(&new_tip);
    assert!(raw.lines().any(|line| line.starts_with("gpgsig-sha256 ")));
    assert!(!raw.lines().any(|line| line.starts_with("gpgsig ")));
    context.assert_signed(&new_tip);
    context.assert_single_backup(&old_tip);

    let second = context
        .apply()
        .checked("reapply SHA-256 historical signing");
    assert!(stdout_text(&second).contains("No history changes are needed"));
    assert_eq!(context.rev_parse("HEAD"), new_tip);
    assert_eq!(context.backup_refs().len(), 1);
}

#[test]
fn merge_topology_and_final_tree_survive_rewrite() {
    let context = TestContext::configured("author");
    fs::write(context.repository.join("base.txt"), "base\n").expect("write base file");
    context.git_ok(["add", "base.txt"]);
    let base = context.commit("matching base", MATCHING, MATCHING);

    context.git_ok(["checkout", "-b", "feature"]);
    fs::write(context.repository.join("feature.txt"), "feature\n").expect("write feature");
    context.git_ok(["add", "feature.txt"]);
    let feature_tip = context.commit("feature commit", OTHER, OTHER);
    context.git_ok(["tag", "feature-point", &feature_tip]);
    context.git_ok(["update-ref", "refs/remotes/origin/feature", &feature_tip]);

    context.git_ok(["checkout", "main"]);
    fs::write(context.repository.join("main.txt"), "main\n").expect("write main");
    context.git_ok(["add", "main.txt"]);
    let main_tip = context.commit("main commit", OTHER, OTHER);
    context.git_ok([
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
    ]);
    let old_tree = context.rev_parse("HEAD^{tree}");
    let original_merge = context.raw_commit(&context.rev_parse("HEAD"));
    let original_main = context.raw_commit(&main_tip);
    let original_feature = context.raw_commit(&feature_tip);

    context.apply().checked("rewrite merge history");
    assert_eq!(context.rev_parse("HEAD^{tree}"), old_tree);
    assert_eq!(context.rev_parse("refs/heads/feature"), feature_tip);
    assert_eq!(context.rev_parse("refs/tags/feature-point"), feature_tip);
    assert_eq!(
        context.rev_parse("refs/remotes/origin/feature"),
        feature_tip
    );
    let parents = context.git_ok(["show", "-s", "--format=%P", "HEAD"]);
    let parent_text = stdout_text(&parents);
    let rewritten_parents: Vec<_> = parent_text.split_whitespace().collect();
    assert_eq!(rewritten_parents.len(), 2);
    let rewritten_base = context.rev_parse("HEAD^1^");
    assert_eq!(context.rev_parse("HEAD^2^"), rewritten_base);
    for (rewritten, original) in rewritten_parents
        .iter()
        .zip([original_main, original_feature])
    {
        assert_eq!(
            context.raw_commit(rewritten),
            original.replacen(
                &format!("parent {base}\n"),
                &format!("parent {rewritten_base}\n"),
                1
            ),
            "merge parent order and descendant bytes must survive"
        );
    }
    assert_eq!(
        context.raw_commit(&context.rev_parse("HEAD")),
        original_merge
            .replacen(
                &format!("parent {main_tip}\n"),
                &format!("parent {}\n", rewritten_parents[0]),
                1
            )
            .replacen(
                &format!("parent {feature_tip}\n"),
                &format!("parent {}\n", rewritten_parents[1]),
                1
            )
    );
    let commits = context.commits_oldest_first();
    assert_eq!(commits.len(), 4);
    context.assert_signed(&commits[0]);
    for oid in &commits[1..] {
        context.assert_unsigned(oid);
    }
}

#[test]
fn malformed_history_reports_the_original_commit_without_writing_objects() {
    let context = TestContext::configured("author");
    let original = context.commit("root", MATCHING, MATCHING);
    let malformed = context
        .raw_commit(&original)
        .replace("1700000000", "invalid-date");
    let broken = context.write_commit_fixture(malformed.as_bytes(), true);
    context.git_ok(["update-ref", "refs/heads/main", &broken, &original]);
    let objects = context.all_objects();
    let result = context.apply().run();
    assert_eq!(result.status.code(), Some(2));
    let error = String::from_utf8_lossy(&result.stderr);
    assert!(
        error.contains(&broken),
        "missing original commit ID: {error}"
    );
    assert!(error.contains("invalid timestamp"));
    assert!(result.stdout.is_empty());
    context.assert_unpublished(&broken);
    assert_eq!(context.all_objects(), objects);
}

#[test]
fn large_non_utf8_commit_preserves_every_unsigned_byte() {
    let context = TestContext::configured("author");
    let parent = context.commit("unmatched root", OTHER, OTHER);
    let tree = context.rev_parse("HEAD^{tree}");
    let mut original = format!(
        "tree {tree}\nparent {parent}\nauthor {MATCH_NAME} <{MATCH_EMAIL}> 1700000000 -0700\ncommitter Other"
    ).into_bytes();
    original.extend_from_slice(b"\xff <other@example.test> 1700000001 +1234\nencoding ISO-8859-1\nx-custom exact\n folded\n\nlarge message\xff\n");
    original.extend_from_slice(&vec![b'x'; 2 * 1024 * 1024]);
    original.extend_from_slice(b"\nno final newline\xff");
    let old_tip = context.write_commit_object(&original);
    context.git_ok(["update-ref", "refs/heads/main", &old_tip, &parent]);
    let before = context.all_objects();
    context.preview().checked("preview byte fixture");
    assert_eq!(context.all_objects(), before);
    context.apply().checked("sign large byte fixture");
    let new_tip = context.rev_parse("HEAD");
    let signed = context.raw_commit_bytes(&new_tip);
    let signature_start = signed
        .windows(b"\ngpgsig ".len())
        .position(|window| window == b"\ngpgsig ")
        .unwrap()
        + 1;
    let mut signature_end = signature_start;
    loop {
        signature_end += signed[signature_end..]
            .iter()
            .position(|byte| *byte == b'\n')
            .unwrap()
            + 1;
        if signed[signature_end] != b' ' {
            break;
        }
    }
    let unsigned: Vec<_> = signed[..signature_start]
        .iter()
        .chain(&signed[signature_end..])
        .copied()
        .collect();
    assert_eq!(
        unsigned, original,
        "changed bytes outside the signature header"
    );
    let (status, fingerprint) = context.signature_details(&new_tip);
    assert!(matches!(status.as_str(), "G" | "U"));
    assert_eq!(fingerprint, context.fingerprint);
    assert_eq!(context.rev_parse("HEAD^"), parent);
}

#[test]
fn header_only_commits_preserve_eof_when_signed_or_reparented() {
    let context = TestContext::configured("author");
    let base = context.commit("unchanged base", OTHER, OTHER);
    let tree = context.rev_parse("HEAD^{tree}");
    let matching = format!(
        "tree {tree}\nparent {base}\nauthor {MATCH_NAME} <{MATCH_EMAIL}> 1 +0000\ncommitter {OTHER_NAME} <{OTHER_EMAIL}> 2 +0000\nx-opaque folded\n continuation\n"
    );
    let parent = context.write_commit_object(matching.as_bytes());
    let descendant = |parent: &str| {
        format!(
            "tree {tree}\nparent {parent}\nauthor {OTHER_NAME} <{OTHER_EMAIL}> 1 +0000\ncommitter {OTHER_NAME} <{OTHER_EMAIL}> 2 +0000\n"
        )
    };
    let old_tip = context.write_commit_object(descendant(&parent).as_bytes());
    context.git_ok(["update-ref", "refs/heads/main", &old_tip, &base]);
    context.git_ok(["fsck", "--strict", "--no-dangling"]);

    let before = context.all_objects();
    context.preview().checked("preview header-only commits");
    assert_eq!(context.all_objects(), before);
    assert_eq!(context.rev_parse("HEAD"), old_tip);
    context.apply().checked("rewrite header-only commits");
    let new_parent = context.rev_parse("HEAD^");
    context.assert_signed(&new_parent);
    let signed = context.raw_commit_bytes(&new_parent);
    let signature = signed.strip_prefix(matching.as_bytes()).unwrap();
    assert!(signature.starts_with(b"gpgsig "));
    assert!(
        signature.ends_with(b"-----END PGP SIGNATURE-----\n")
            || signature.ends_with(b"-----END PGP SIGNATURE-----\r\n")
    );
    assert_eq!(
        context.raw_commit_bytes("HEAD"),
        descendant(&new_parent).as_bytes()
    );
    let new_tip = context.rev_parse("HEAD");
    context.apply().checked("reuse header-only commits");
    assert_eq!(context.rev_parse("HEAD"), new_tip);
    context.assert_single_backup(&old_tip);
}
