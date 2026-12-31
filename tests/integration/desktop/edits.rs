use super::*;
use autopen_core::profile::encode_hex;
use std::io::Write;
use std::process::Stdio;

#[test]
fn undo_and_redo_restore_exact_objects_and_back_up_both_directions() {
    for format in ["sha1", "sha256"] {
        let c = TestContext::new_with_object_format(Some(format));
        let before = commit_file(&c, "note", b"unchanged", "original message");
        let patch = edit(&c, &[row(&before, "keep", "reword", "revised message")]);
        apply(&c, &patch);
        let after = c.rev_parse("HEAD");
        let original_backup = &fields(engine(&c, &["backups"]))[0];
        let objects = c.all_objects();
        let reverse = |current: &str, source: &str, target: &str| {
            let args = ["refs/heads/main", current, source, target];
            let preview = fields(engine(
                &c,
                &["reverse-preview", args[0], current, source, target],
            ));
            assert_eq!(preview, args);
            let backups = c.backup_refs();
            let record = c.root.join("undo-record");
            let applied = fields(
                request(&c, &["reverse-apply", args[0], current, source, target])
                    .arg(&record)
                    .run(),
            );
            assert_eq!(&applied[..4], args);
            assert_eq!(applied.len(), 5);
            assert_eq!(
                fs::read_to_string(&record).unwrap(),
                format!("refs/heads/main\0{current}\0{target}\0{}\0", applied[4])
            );
            fs::remove_file(record).unwrap();
            assert_eq!(c.backup_refs().len(), backups.len() + 1);
            assert_eq!(c.rev_parse(source), target);
            assert_eq!(c.rev_parse(&applied[4]), current);
            assert_eq!(c.rev_parse("HEAD"), target);
            assert_eq!(c.all_objects(), objects);
            assert!(c.git_ok(["status", "--porcelain"]).stdout.is_empty());
            applied[4].clone()
        };
        let redo_backup = reverse(&after, original_backup, &before);
        reverse(&before, &redo_backup, &after);
        assert_eq!(c.rev_parse(original_backup), before);
    }
}

#[test]
fn reversal_refuses_new_work_wrong_branches_changed_backups_and_different_trees() {
    let c = TestContext::new();
    let older = c.commit("older", MATCHING, MATCHING);
    let before = commit_file(&c, "file", b"content", "before");
    apply(&c, &edit(&c, &[row(&before, "keep", "reword", "after")]));
    let after = c.rev_parse("HEAD");
    let source = &fields(engine(&c, &["backups"]))[0];
    let receipt = c.root.join("reversal");
    let attempt = |reference: &str, target: &str, failure: &str| {
        let tip = c.rev_parse("HEAD");
        let backups = c.backup_refs();
        let output = request(
            &c,
            &[
                "reverse-apply",
                "refs/heads/main",
                &after,
                reference,
                target,
            ],
        )
        .arg(&receipt)
        .run();
        assert_refused(&output, failure);
        assert!(!receipt.exists());
        assert_eq!(c.rev_parse("HEAD"), tip);
        assert_eq!(c.backup_refs(), backups);
    };
    attempt("refs/heads/main", &before, "does not match");
    attempt(
        &format!("{source}\ncreate refs/heads/injected"),
        &before,
        "does not match",
    );
    attempt(source, &older, "backup changed");
    c.git_ok(["update-ref", source, &older]);
    attempt(source, &older, "file tree");
    c.git_ok(["update-ref", source, &before]);
    fs::write(c.repository.join("file"), "unsaved").unwrap();
    attempt(source, &before, "worktree or index changes");
    fs::write(c.repository.join("file"), "content").unwrap();
    c.git_ok(["switch", "-c", "sibling"]);
    attempt(source, &before, "branch or tip changed");
    c.git_ok(["switch", "main"]);
    c.commit("newer work", MATCHING, MATCHING);
    attempt(source, &before, "branch or tip changed");
}

#[test]
fn matching_siblings_cannot_be_accidentally_folded_into_one_object() {
    for both in [false, true] {
        let c = TestContext::new();
        let root = c.commit("root", MATCHING, MATCHING);
        let tree = c.rev_parse("HEAD^{tree}");
        let a = graph::fixture(&c, &tree, &[&root], "left");
        let b = graph::fixture(&c, &tree, &[&root], "right");
        let merge = graph::fixture(&c, &tree, &[&a, &b], "join");
        c.git_ok(["update-ref", "refs/heads/main", &merge]);
        let mut changes = vec![row(
            &a,
            "keep",
            "reword",
            if both { "shared" } else { "right" },
        )];
        if both {
            changes.push(row(&b, "keep", "reword", "shared"));
        }
        let changes = edit(&c, &changes);
        let token = fields(preview(&c, &changes));
        let result = send(&mut operation(&c, Some(&token[0])), &changes);
        assert_refused(&result, "collapse distinct commits");
        c.assert_unpublished(&merge);
        assert!(!c.root.join("edit-receipt").exists());
    }
}

#[test]
fn cross_format_signatures_need_explicit_matching_replacement_and_descendant_renewal() {
    let c = TestContext::new();
    keys::generate_ssh(&c, "from-agent");
    let found = fields(engine(&c, &["discover-keys", "auto", ""]));
    let key = &found[7..]
        .chunks_exact(6)
        .find(|key| key[0] == "ssh-file")
        .unwrap()[1];
    let root = c.commit("base", MATCHING, MATCHING);
    let signed = c.signed_commit("OpenPGP", MATCHING, MATCHING);
    fields(keys::choose(&c, "configure", key, "ssh-file"));
    let first = row(&root, "keep", "prefix", "updated ");
    let change = edit(&c, std::slice::from_ref(&first));
    assert_refused(&preview(&c, &change), "invalidating an existing signature");
    assert_refused(
        &preview(&c, &edit(&c, &[row(&signed, "remove", "keep", "")])),
        "Cannot remove",
    );
    c.assert_unpublished(&signed);
    let replace = edit(&c, &[first, row(&signed, "sign", "keep", "")]);
    let plan = apply(&c, &replace);
    assert_eq!(&plan[9..13], ["1", "1", "0", "0"]);
    let ssh = c.rev_parse("HEAD");
    assert_eq!(fields(engine(&c, &["verify", &ssh]))[0], "verified");
    assert!(c.raw_commit("HEAD").contains("BEGIN SSH SIGNATURE"));
    let ancestor = c.rev_parse("HEAD^");
    let renewal = edit(&c, &[row(&ancestor, "keep", "append", "body")]);
    let plan = apply(&c, &renewal);
    assert_eq!(&plan[8..13], ["1", "1", "0", "1", "0"]);
    let renewed = c.rev_parse("HEAD");
    assert_eq!(fields(engine(&c, &["verify", &renewed]))[0], "verified");
    fields(keys::choose(&c, "configure", &c.fingerprint, "auto"));
    let edit_again = edit(&c, &[row(&renewed, "keep", "prefix", "new ")]);
    assert_refused(
        &preview(&c, &edit_again),
        "invalidating an existing signature",
    );
    let switch_back = edit(&c, &[row(&renewed, "sign", "keep", "")]);
    let plan = apply(&c, &switch_back);
    assert_eq!(plan[10], "1");
    c.assert_signed("HEAD");
    assert!(c.raw_commit("HEAD").contains("BEGIN PGP SIGNATURE"));
}

#[test]
fn a_selected_change_keeps_merge_parent_order_and_protects_embedded_tag_targets() {
    let c = TestContext::new();
    let root = c.commit("base", MATCHING, MATCHING);
    let tree = c.rev_parse("HEAD^{tree}");
    let left = graph::fixture(&c, &tree, &[&root], "left");
    let right = graph::fixture(&c, &tree, &[&root], "right");
    let other = graph::fixture(&c, &tree, &[&root], "third");
    let merge = graph::fixture(&c, &tree, &[&left, &right, &other], "all three");
    let tag = format!(
        "mergetag object {right}\n type commit\n tag locked\n tagger Test <t@e> 1 +0000\n \n signed tag\n -----BEGIN PGP SIGNATURE-----\n data\n -----END PGP SIGNATURE-----"
    );
    let raw = c
        .raw_commit(&merge)
        .replacen("\n\n", &format!("\n{tag}\n\n"), 1);
    let original = c.write_commit_object(raw.as_bytes());
    c.git_ok(["update-ref", "refs/heads/main", &original]);
    let change = edit(&c, &[row(&right, "keep", "reword", "edited")]);
    assert_refused(&preview(&c, &change), "signed merge tag");
    c.assert_unpublished(&original);
    let fix = edit(&c, &[row(&left, "keep", "reword", "edited")]);
    apply(&c, &fix);
    let rewritten = c.rev_parse("HEAD^1");
    assert_ne!(rewritten, left);
    assert_eq!(c.rev_parse("HEAD^2"), right);
    assert_eq!(c.rev_parse("HEAD^3"), other);
    assert_eq!(c.raw_commit("HEAD"), raw.replacen(&left, &rewritten, 1));
}

fn hex(text: &str) -> String {
    encode_hex(text.as_bytes())
}

fn row(oid: &str, sign: &str, method: &str, text: &str) -> Vec<String> {
    let mut fields = vec![String::new(); 12];
    fields[..4].clone_from_slice(&[
        oid.to_owned(),
        sign.to_owned(),
        method.to_owned(),
        hex(text),
    ]);
    fields
}

fn input(c: &TestContext, op: &str, message: &str, paths: &[&str], rows: &[Vec<String>]) -> String {
    let mut result = format!(
        "v1\t{}\t{}\t{op}\t{}\t{}\n",
        hex("refs/heads/main"),
        c.rev_parse("HEAD"),
        hex(message),
        paths
            .iter()
            .map(|path| hex(path))
            .collect::<Vec<_>>()
            .join(",")
    );
    for row in rows {
        result.push_str(&row.join("\t"));
        result.push('\n');
    }
    result
}

fn edit(c: &TestContext, rows: &[Vec<String>]) -> String {
    input(c, "edit", "", &[], rows)
}
fn structure(c: &TestContext, op: &str, ids: &[&str]) -> String {
    input(
        c,
        op,
        "",
        &[],
        &ids.iter()
            .map(|id| row(id, "keep", "keep", ""))
            .collect::<Vec<_>>(),
    )
}

fn operation(c: &TestContext, token: Option<&str>) -> Command {
    if let Some(token) = token {
        let mut command = request(c, &["edit-apply", token]);
        command.arg(c.root.join("edit-receipt"));
        command
    } else {
        request(c, &["edit-preview"])
    }
}

fn send(command: &mut Command, input: &str) -> Output {
    let mut child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(input.as_bytes())
        .unwrap();
    child.wait_with_output().unwrap()
}

fn preview(c: &TestContext, input: &str) -> Output {
    send(&mut operation(c, None), input)
}

#[test]
fn a_profile_swap_after_the_review_snapshot_cannot_choose_a_different_signer() {
    use autopen_core::profile::{Profile, Signer};

    let c = TestContext::configured("author");
    let tip = c.commit("reviewed", MATCHING, MATCHING);
    let input = edit(&c, &[row(&tip, "sign", "keep", "")]);
    let plan = fields(preview(&c, &input));
    // After returning Git's original profile, simulate another client saving
    // the same identity and fingerprint with a different GnuPG executable.
    let wrapper = c.compile_fixture(
        "swap-profile",
        r#"
        use std::{env, process::{Command, exit}};
        fn main() {
            let args: Vec<_> = env::args_os().skip(1).collect();
            if args[0] != "--no-lazy-fetch" {
                std::fs::write(env::var_os("UNREVIEWED_SIGNER").unwrap(), b"called").unwrap();
                exit(2);
            }
            let status = Command::new("git").args(&args).status().unwrap();
            if status.success() && args.iter().any(|arg| arg == "autopen.profile") {
                assert!(Command::new("git")
                    .args(["--no-lazy-fetch", "config", "--local", "autopen.profile"])
                    .arg(env::var_os("NEW_PROFILE").unwrap()).status().unwrap().success());
            }
            exit(status.code().unwrap_or(2));
        }
        "#,
        &[],
    );
    let original = stdout_text(&c.git_ok(["config", "--local", "--get", "autopen.profile"]));
    let mut other = Profile::decode(original.trim_end()).unwrap();
    other.signer = Signer::OpenPgp(wrapper.clone());
    let marker = c.root.join("unreviewed-signer");
    let result = send(
        operation(&c, Some(&plan[0]))
            .env("GIT_AUTOPEN_GIT", wrapper)
            .env("NEW_PROFILE", other.encode().unwrap())
            .env("UNREVIEWED_SIGNER", &marker),
        &input,
    );
    assert!(!marker.exists(), "invoked the unreviewed signer");
    assert_refused(&result, "signing profile changed during editing");
    c.assert_unpublished(&tip);
    assert!(!c.root.join("edit-receipt").exists());
}

#[test]
fn editing_an_unsigned_tip_leaves_signed_ancestors_out_of_verification() {
    let c = crate::signing::configured_with_algorithm("rsa2048");
    crate::signing::write_gpg_options(&c, crate::signing::EXTERNAL_DIGEST);
    let base = c.signed_commit("signed ancestor", MATCHING, MATCHING);
    let tip = c.commit("unsigned tip", MATCHING, MATCHING);
    let trace = c.root.join("preview.trace");
    let mut preview = operation(&c, None);
    preview.env("GIT_TRACE", &trace);
    let request = edit(&c, &[row(&tip, "keep", "reword", "new message")]);
    let plan = fields(send(&mut preview, &request));
    assert_eq!(&plan[7..10], ["1", "0", "0"]);
    let log = fs::read_to_string(&trace).unwrap();
    assert!(log.contains("rev-list"));
    assert!(!log.contains("%G?"), "verified an unaffected ancestor");
    // The same signature must be checked when its own bytes may change.
    let edit_base = edit(&c, &[row(&base, "keep", "reword", "changed base")]);
    let plan = fields(send(&mut preview, &edit_base));
    assert_eq!(&plan[7..10], ["2", "1", "1"]);
    assert!(fs::read_to_string(trace).unwrap().contains("%G?"));
    c.assert_unpublished(&tip);
}

fn apply(c: &TestContext, input: &str) -> Vec<String> {
    let old_tip = c.rev_parse("HEAD");
    let tree = c.rev_parse("HEAD^{tree}");
    let old_objects = c.all_objects();
    let old_backups = c.backup_refs();
    let plan = fields(preview(c, input));
    assert_eq!(
        c.all_objects(),
        old_objects,
        "preview must not write objects"
    );
    assert_eq!(c.backup_refs(), old_backups);
    let result = fields(send(&mut operation(c, Some(&plan[0])), input));
    assert_eq!(&result[..14], &plan[..14]);
    assert_eq!(result[14], c.rev_parse("HEAD"));
    assert_eq!(c.rev_parse("HEAD^{tree}"), tree);
    assert_ne!(result[14], old_tip);
    assert_eq!(c.rev_parse(&result[15]), old_tip);
    let receipt = c.root.join("edit-receipt");
    assert_eq!(
        fs::read_to_string(&receipt).unwrap(),
        format!(
            "refs/heads/main\0{old_tip}\0{}\0{}\0",
            result[14], result[15]
        )
    );
    fs::remove_file(receipt).unwrap();
    assert!(c.git_ok(["status", "--porcelain"]).stdout.is_empty());
    plan
}

pub(super) fn commit_file(c: &TestContext, path: &str, value: &[u8], message: &str) -> String {
    let file = c.repository.join(path);
    fs::create_dir_all(file.parent().unwrap()).unwrap();
    fs::write(file, value).unwrap();
    c.git_ok(["add", "--", path]);
    c.commit(message, MATCHING, MATCHING)
}

#[test]
fn edits_bind_full_text_and_metadata_recreating_only_affected_descendants() {
    let c = TestContext::new();
    let base = c.commit("base", OTHER, MATCHING);
    let original = c.commit("old subject\n\nbody", MATCHING, OTHER);
    c.git_ok(["branch", "other", &original]);
    c.git_ok(["tag", "frozen", &original]);
    let tip = c.commit("child", OTHER, OTHER);
    let mut patch = row(&original, "keep", "replace", "New → title");
    patch[4] = hex("old subject");
    patch[5] = hex("Ada Lovelace");
    patch[6] = hex("ada@example.test");
    patch[7] = "1600000000 +0530".into();
    patch[10] = "~-90".into();
    patch[11] = hex("Co-authored-by: Alex <alex@example.test>");
    let request = edit(&c, &[patch.clone()]);
    let plan = fields(preview(&c, &request));
    assert_eq!(&plan[5..14], ["3", "1", "2", "1", "0", "0", "0", "0", "2"]);
    assert_eq!(
        &plan[14..18],
        [original.as_str(), "edit", "", "New → title"]
    );
    assert_eq!(plan[20], "old subject\n\nbody\n");
    assert!(plan[21].contains("Co-authored-by: Alex"));
    assert_eq!(&plan[24..26], [tip.as_str(), "descendant"]);
    let old_objects = c.all_objects();
    patch[3] = hex("different edit, same counts");
    assert_refused(
        &send(&mut operation(&c, Some(&plan[0])), &edit(&c, &[patch])),
        "Preview again",
    );
    assert_eq!(c.all_objects(), old_objects);
    c.assert_unpublished(&tip);
    apply(&c, &request);
    assert_eq!(c.rev_parse("other"), original);
    assert_eq!(c.rev_parse("frozen"), original);
    assert_eq!(c.rev_parse("HEAD^^"), base);
    let parent = c.raw_commit("HEAD^");
    assert!(parent.contains("author Ada Lovelace <ada@example.test> 1600000000 +0530\n"));
    assert!(parent.contains(
        "committer Other Contributor <other-contributor@example.test> 1699999911 +0000\n"
    ));
    assert!(
        parent.ends_with("\n\nNew → title\n\nbody\n\nCo-authored-by: Alex <alex@example.test>\n")
    );
    assert_eq!(
        c.raw_commit("HEAD"),
        c.raw_commit(&tip).replace(&original, &c.rev_parse("HEAD^"))
    );
}

#[test]
fn adding_a_trailer_after_a_conventional_subject_and_appending_before_existing_credits() {
    let c = TestContext::new();
    let root = c.commit("fix: preserve selection", MATCHING, MATCHING);
    let trailer = "Co-authored-by: Pat Smith <pat@example.test>";
    let mut add = row(&root, "keep", "keep", "");
    add[11] = hex(trailer);
    apply(&c, &edit(&c, &[add]));
    assert!(
        c.raw_commit("HEAD")
            .ends_with(&format!("fix: preserve selection\n\n{trailer}\n"))
    );
    let mut append = row(&c.rev_parse("HEAD"), "keep", "append", "More detail.");
    append[11] = hex("Reviewed-by: Ada <ada@example.test>");
    apply(&c, &edit(&c, &[append]));
    let parsed = c.git_ok(["log", "-1", "--format=%(trailers:only)"]);
    assert_eq!(
        stdout_text(&parsed).trim(),
        format!("{trailer}\nReviewed-by: Ada <ada@example.test>")
    );
    assert!(
        c.raw_commit("HEAD")
            .contains("selection\n\nMore detail.\n\nCo-authored-by:")
    );
}

#[test]
fn author_correction_preserves_invalid_bytes_extension_headers_and_mixed_line_endings() {
    let c = TestContext::new();
    let base = c.commit("base", OTHER, OTHER);
    let tree = c.rev_parse("HEAD^{tree}");
    let mut raw = format!("tree {tree}\nparent {base}\nauthor Example <a@b> 100 +0000\ncommitter Other <c@d> 110 -0800\nencoding ISO-8859-1\nx-opaque field\n folded\n\n").into_bytes();
    raw.extend_from_slice(b"\xe9\r\ntext\n\xff");
    let old = c.write_commit_object(&raw);
    c.git_ok(["update-ref", "refs/heads/main", &old]);
    let invalid = edit(&c, &[row(&old, "keep", "reword", "bad")]);
    assert_refused(&preview(&c, &invalid), "legacy-encoded");
    let mut fix = row(&old, "keep", "keep", "");
    fix[5] = hex("Revised");
    fix[6] = hex("a@b");
    apply(&c, &edit(&c, &[fix]));
    let position = raw
        .windows(7)
        .position(|bytes| bytes == b"Example")
        .unwrap();
    raw[position..position + 7].copy_from_slice(b"Revised");
    assert_eq!(c.raw_commit_bytes("HEAD"), raw);
}

#[test]
fn selected_signatures_are_verified_protected_and_idempotent() {
    let c = TestContext::configured("committer");
    let root = c.commit("root", MATCHING, MATCHING);
    let skipped = c.commit("still unsigned", MATCHING, MATCHING);
    c.signed_commit("signed child", OTHER, MATCHING);
    let request = edit(&c, &[row(&root, "sign", "keep", "")]);
    let plan = apply(&c, &request);
    assert_eq!(&plan[7..14], ["3", "2", "2", "0", "1", "0", "3"]);
    c.assert_signed("HEAD");
    c.assert_unsigned("HEAD^");
    c.assert_signed("HEAD^^");
    assert_ne!(skipped, c.rev_parse("HEAD^"));
    let id = c.rev_parse("HEAD^^");
    let again = edit(&c, &[row(&id, "sign", "keep", "")]);
    let unchanged = fields(preview(&c, &again));
    assert_eq!(unchanged[7], "0");
    assert_refused(
        &send(&mut operation(&c, Some(&unchanged[0])), &again),
        "Preview again",
    );
    let strip = edit(&c, &[row(&id, "remove", "keep", "")]);
    let plan = apply(&c, &strip);
    assert_eq!(&plan[11..13], ["1", "1"]);
    c.assert_unsigned("HEAD^^");
    c.assert_signed("HEAD");
    let tip = c.rev_parse("HEAD");
    let mut identity = row(&tip, "keep", "keep", "");
    identity[8] = hex(OTHER_NAME);
    identity[9] = hex(OTHER_EMAIL);
    assert_refused(
        &preview(&c, &edit(&c, &[identity])),
        "invalidating an existing signature",
    );
}

#[test]
fn signed_nonmatching_descendants_and_stale_or_ambiguous_requests_cannot_be_published() {
    let c = TestContext::new();
    let old = c.commit("root", OTHER, OTHER);
    let request = edit(&c, &[row(&old, "keep", "prefix", "docs: ")]);
    let token = &fields(preview(&c, &request))[0];
    c.setup("author");
    assert_refused(
        &send(&mut operation(&c, Some(token)), &request),
        "Preview again",
    );
    let token = &fields(preview(&c, &request))[0];
    c.git_ok(["switch", "-c", "other"]);
    assert_refused(
        &send(&mut operation(&c, Some(token)), &request),
        "branch or tip changed",
    );
    c.git_ok(["switch", "main"]);
    let tip = c.signed_commit("must survive", OTHER, OTHER);
    assert_refused(
        &send(&mut operation(&c, Some(token)), &request),
        "branch or tip changed",
    );
    let objects = c.all_objects();
    assert_refused(
        &preview(&c, &edit(&c, &[row(&old, "keep", "reword", "unsafe")])),
        "invalidating",
    );
    assert_refused(
        &preview(&c, &edit(&c, &[row(&old, "sign", "keep", "")])),
        "does not match",
    );
    assert_refused(
        &preview(&c, &edit(&c, &[row(&tip, "remove", "keep", "")])),
        "Cannot remove",
    );
    let twice = row(&tip, "keep", "append", "something");
    assert_refused(
        &preview(&c, &edit(&c, &[twice.clone(), twice])),
        "more than once",
    );
    assert_refused(&preview(&c, "not a request"), "Invalid edit");
    assert_eq!(objects, c.all_objects());
    c.assert_unpublished(&tip);
}

#[test]
fn selected_ssh_signature_uses_same_profile_and_verification_as_bulk_signing() {
    let c = TestContext::new();
    keys::generate_ssh(&c, "editor");
    let discovery = fields(engine(&c, &["discover-keys", "auto", ""]));
    let key = &discovery[7..]
        .chunks_exact(6)
        .find(|entry| entry[0] == "ssh-file")
        .unwrap()[1];
    fields(keys::choose(&c, "configure", key, "ssh-file"));
    let root = c.commit("first", MATCHING, MATCHING);
    c.commit("second", MATCHING, MATCHING);
    let request = edit(&c, &[row(&root, "sign", "reword", "signed first")]);
    apply(&c, &request);
    assert_eq!(
        fields(engine(&c, &["verify", &c.rev_parse("HEAD^")])),
        ["verified", key]
    );
    c.assert_unsigned("HEAD");
}

#[test]
fn a_bad_signature_found_during_an_edit_never_publishes() {
    let c = TestContext::new();
    crate::signing::install_tampering_gpg(&c);
    for i in 0..4 {
        c.commit(&format!("commit {i}"), MATCHING, MATCHING);
    }
    let tip = c.rev_parse("HEAD");
    let rows: Vec<_> = c
        .commits_oldest_first()
        .iter()
        .map(|id| row(id, "sign", "keep", ""))
        .collect();
    let request = edit(&c, &rows);
    let plan = fields(send(
        operation(&c, None).env("AUTOPEN_REAL_GPG", &c.gpg_program),
        &request,
    ));
    for bad in ["1", "2", "4"] {
        let result = send(
            operation(&c, Some(&plan[0]))
                .env("AUTOPEN_REAL_GPG", &c.gpg_program)
                .env("AUTOPEN_TAMPER_LOG", c.root.join(format!("signed-{bad}")))
                .env("AUTOPEN_TAMPER_AT", bad),
            &request,
        );
        assert_refused(&result, "did not verify with the configured fingerprint");
        c.assert_unpublished(&tip);
        crate::signing::assert_no_unfinished_packs(&c);
        assert!(!c.root.join("edit-receipt").exists());
    }
    fields(send(
        operation(&c, Some(&plan[0])).env("AUTOPEN_REAL_GPG", &c.gpg_program),
        &request,
    ));
    c.assert_single_backup(&tip);
    for id in c.commits_oldest_first() {
        c.assert_signed(&id);
    }
}

// Add a surplus zero byte to r in the ECDSA signature of a commit. OpenSSH
// accepts it, but the engine leaves such encodings alone.
#[cfg(unix)]
fn with_padded_ecdsa_integer(raw: &str) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    const END: &str = "\n -----END SSH SIGNATURE-----";
    let start = raw.find("BEGIN SSH SIGNATURE-----\n ").unwrap() + 26;
    let end = raw.find(END).unwrap();
    let mut blob = Vec::new();
    let (mut bits, mut count) = (0u32, 0);
    for byte in raw[start..end].bytes() {
        if let Some(value) = ALPHABET.iter().position(|item| *item == byte) {
            bits = bits << 6 | value as u32;
            count += 6;
            if count >= 8 {
                count -= 8;
                blob.push((bits >> count) as u8);
                bits &= (1 << count) - 1;
            }
        }
    }
    // Skip the magic, version, key, namespace, reserved field and hash.
    let length =
        |blob: &[u8], at: usize| u32::from_be_bytes(blob[at..at + 4].try_into().unwrap()) as usize;
    let mut at = 10;
    for _ in 0..4 {
        at += 4 + length(&blob, at);
    }
    // The signature holds an algorithm name, then a string with r and s.
    let value = at + 8 + length(&blob, at + 4);
    let r = value + 4;
    for field in [at, value, r] {
        let longer = (length(&blob, field) + 1) as u32;
        blob[field..field + 4].copy_from_slice(&longer.to_be_bytes());
    }
    blob.insert(r + 4, 0);
    let mut encoded = String::new();
    for (index, chunk) in blob.chunks(3).enumerate() {
        if index % 16 == 0 && index != 0 {
            encoded.push_str("\n ");
        }
        let word = chunk
            .iter()
            .fold(0u32, |word, byte| word << 8 | u32::from(*byte))
            << (8 * (3 - chunk.len()));
        for position in 0..4 {
            encoded.push(if position <= chunk.len() {
                char::from(ALPHABET[(word >> (18 - 6 * position)) as usize & 63])
            } else {
                '='
            });
        }
    }
    format!("{}{encoded}{}", &raw[..start], &raw[end..])
}

#[cfg(unix)]
#[test]
fn ssh_verification_only_invokes_keygen_for_external_signatures_and_one_revocation_probe() {
    use std::os::unix::fs::PermissionsExt;
    for kind in ["ed25519", "rsa", "ecdsa"] {
        let c = TestContext::new();
        let dir = c.root.join(".ssh");
        fs::create_dir(&dir).unwrap();
        c.base_command("ssh-keygen", &c.root)
            .args(["-q", "-t", kind, "-N", "", "-f"])
            .arg(dir.join("key"))
            .checked("generate disposable SSH key");
        let discovery = fields(engine(&c, &["discover-keys", "auto", ""]));
        let pin = &discovery[7..]
            .chunks_exact(6)
            .find(|row| row[0] == "ssh-file")
            .unwrap()[1];
        fields(keys::choose(&c, "configure", pin, "ssh-file"));
        let pgp = c.signed_commit("different format", MATCHING, MATCHING);
        for i in 0..4 {
            c.commit(&format!("ssh {i}"), MATCHING, MATCHING);
        }
        c.apply().checked("sign SSH commits");
        let ids = c.commits_oldest_first();
        let raw = c.raw_commit(&ids[1]);
        let changed = c.write_commit_object(raw.replace("ssh 0", "changed").as_bytes());
        assert_ne!(changed, ids[1]);

        let wrapper = c.root.join("ssh-keygen");
        fs::write(
            &wrapper,
            r#"#!/bin/sh
echo "$*" >> "$HOME/keygen.log"
if [ "$1" = "-?" ]; then sleep 0.1; fi
exec "$REAL_KEYGEN" "$@"
"#,
        )
        .unwrap();
        fs::set_permissions(&wrapper, fs::Permissions::from_mode(0o700)).unwrap();
        let path = std::env::var_os("PATH").unwrap();
        let path = std::env::join_paths(
            std::iter::once(c.root.clone()).chain(std::env::split_paths(&path)),
        )
        .unwrap();
        let trace = c.root.join("verify.trace");
        let log_file = c.root.join("keygen.log");
        // Return each verdict and the ssh-keygen calls it took.
        let traced = |args: &[&str]| {
            let _ = fs::remove_file(&log_file);
            let result = fields(
                request(&c, args)
                    .env("GIT_TRACE", &trace)
                    .env("REAL_KEYGEN", find_on_path("ssh-keygen".as_ref()).unwrap())
                    .env("PATH", &path)
                    .run(),
            );
            let log = fs::read_to_string(&log_file).unwrap_or_default();
            assert!(!fs::read_to_string(&trace).unwrap().contains("%G?"));
            assert!(!log.contains("find-principals"));
            (result, log)
        };
        let verify = |ids: &[&str]| {
            let args = [&["verify"], ids].concat();
            let (result, log) = traced(&args);
            let verdicts: Vec<_> = result
                .chunks_exact(2)
                .map(|row| {
                    assert_eq!(&row[1], pin);
                    row[0].clone()
                })
                .collect();
            assert_eq!(verdicts.len(), ids.len());
            (verdicts, log)
        };
        let calls = |log: &str| {
            log.lines()
                .filter(|line| line.starts_with("-Y verify "))
                .map(str::to_owned)
                .collect::<Vec<_>>()
        };

        let mut args: Vec<&str> = vec![&pgp, &changed];
        args.extend(ids.iter().map(String::as_str));
        args.push(&ids[0]);
        let (verdicts, log) = verify(&args);
        for (i, verdict) in verdicts.iter().enumerate() {
            assert_eq!(verdict, if i < 2 { "unverified" } else { "verified" });
        }
        assert!(log.is_empty(), "{log}");

        // Only OpenSSH decides unusual encodings. Its workers share one
        // capability probe and one allowed signers file.
        if kind == "ecdsa" {
            let padded: Vec<_> = ids
                .iter()
                .map(|id| {
                    let raw = with_padded_ecdsa_integer(&c.raw_commit(id));
                    c.write_commit_object(raw.as_bytes())
                })
                .collect();
            let broken = c.raw_commit(&padded[1]).replace("ssh 0", "changed");
            let broken = c.write_commit_object(broken.as_bytes());
            let mut args: Vec<_> = padded.iter().map(String::as_str).collect();
            args.push(&broken);
            let (verdicts, log) = verify(&args);
            assert_eq!(verdicts[..5], ["verified"; 5]);
            assert_eq!(verdicts[5], "unverified");
            assert_eq!(log.lines().filter(|line| *line == "-?").count(), 1, "{log}");
            let calls = calls(&log);
            assert_eq!(calls.len(), 6, "{log}");
            let allowed = calls[0].split(" -I ").next().unwrap();
            assert!(calls.iter().all(
                |line| line.starts_with(allowed) && line.contains(" -I git-autopen -n git -s ")
            ));
        }

        // One check of the pinned key answers for every valid signature. An
        // invalid signature never needs it.
        let other = keys::generate_ssh(&c, "other");
        let everything: Vec<&str> = args.clone();
        for (file, verdict) in [
            (other.with_extension("pub"), "verified"),
            (dir.join("key.pub"), "unverified"),
            (dir.join("missing"), "unverified"),
        ] {
            c.git(["config", "gpg.ssh.revocationFile"])
                .arg(&file)
                .checked("select a revocation file");
            let (verdicts, log) = verify(&everything);
            assert_eq!(verdicts[..2], ["unverified", "unverified"]);
            assert!(verdicts[2..].iter().all(|item| item == verdict));
            let calls = calls(&log);
            assert_eq!(calls.len(), 1, "{log}");
            assert!(
                calls[0].ends_with(&format!(" -r {}", file.display())),
                "{log}"
            );
            assert!(verify(&[&pgp, &changed]).1.is_empty());
        }

        // Signing reuses the answer from the existing signatures.
        c.git(["config", "gpg.ssh.revocationFile"])
            .arg(other.with_extension("pub"))
            .checked("select a list without the signing key");
        fs::remove_file(c.root.join("publication")).ok();
        for i in 0..3 {
            c.commit(&format!("more ssh {i}"), MATCHING, MATCHING);
        }
        let token = signing_token(&fields(engine(&c, &["preview"])));
        let (_, log) = traced(&["apply", &token]);
        assert_eq!(calls(&log).len(), 1, "{log}");
        let ids = c.commits_oldest_first();
        assert_eq!(ids.len(), 8);
        let ids: Vec<_> = ids.iter().map(String::as_str).collect();
        assert!(verify(&ids).0.iter().all(|verdict| verdict == "verified"));
    }
}

#[test]
fn squash_fixup_and_empty_removal_keep_tip_tree_and_branch_backup() {
    for op in ["squash", "fixup"] {
        let c = TestContext::new();
        let a = commit_file(&c, "a.txt", b"one\n", "first");
        let b = commit_file(&c, "a.txt", b"two\n", "second");
        c.commit("keep tip", OTHER, OTHER);
        let plan = apply(&c, &structure(&c, op, &[&b, &a]));
        assert_eq!(plan[13], "2");
        let message = if op == "squash" {
            "first\n\nsecond\n"
        } else {
            "first\n"
        };
        assert!(c.raw_commit("HEAD^").ends_with(message));
        assert_eq!(c.commits_oldest_first().len(), 2);
        let tip = c.rev_parse("HEAD");
        let new_root = c.rev_parse("HEAD^");
        apply(&c, &structure(&c, "drop", &[&tip]));
        assert_eq!(c.rev_parse("HEAD"), new_root);
    }
}

#[test]
fn structural_edits_refuse_side_children_merges_signed_members_and_nonempty_removal() {
    let c = TestContext::new();
    let root = c.commit("base", MATCHING, MATCHING);
    let a = commit_file(&c, "a", b"file\n", "new file");
    let b = c.commit("second", MATCHING, MATCHING);
    let tree = c.rev_parse("HEAD^{tree}");
    let side = graph::fixture(&c, &tree, &[&a], "another child");
    let merge = graph::fixture(&c, &tree, &[&b, &side], "merge");
    c.git_ok(["update-ref", "refs/heads/main", &merge]);
    let objects = c.all_objects();
    for (op, ids, error) in [
        ("drop", vec![a.as_str()], "Only empty"),
        ("fixup", vec![&a, &b], "Another child"),
        ("squash", vec![&b, &merge], "without merges"),
        ("squash", vec![&root, &b], "without merges"),
    ] {
        assert_refused(&preview(&c, &structure(&c, op, &ids)), error);
    }
    let outside = graph::fixture(&c, &tree, &[], "not on this branch");
    assert_refused(
        &preview(&c, &edit(&c, &[row(&outside, "keep", "prefix", "change")])),
        "outside",
    );
    assert_eq!(c.all_objects().len(), objects.len() + 1);
    let signed = c.signed_commit("protected", MATCHING, MATCHING);
    assert_refused(
        &preview(&c, &structure(&c, "drop", &[&signed])),
        "signature",
    );
    c.assert_unpublished(&signed);
}

#[test]
fn split_and_reorder_rebuild_nested_binary_trees_on_both_object_formats() {
    for format in ["sha1", "sha256"] {
        let c = TestContext::new_with_object_format(Some(format));
        fs::create_dir(c.repository.join("lib")).unwrap();
        fs::write(c.repository.join("lib/image"), b"\0\xffbytes").unwrap();
        fs::write(c.repository.join("lib.txt"), b"beside folder\n").unwrap();
        fs::write(c.repository.join("lib/note"), b"notes\n").unwrap();
        c.git_ok(["add", "."]);
        let original = c.commit("documentation", MATCHING, MATCHING);
        let first = input(
            &c,
            "split",
            "image only",
            &["lib/image"],
            &[row(&original, "keep", "keep", "")],
        );
        apply(&c, &first);
        assert_eq!(c.commits_oldest_first().len(), 2);
        assert!(c.raw_commit("HEAD^").ends_with("\n\nimage only\n"));
        assert_eq!(
            stdout_text(&c.git_ok(["ls-tree", "--name-only", "-r", "HEAD^"])).trim(),
            "lib/image"
        );
        let order = structure(
            &c,
            "reorder",
            &[&c.rev_parse("HEAD"), &c.rev_parse("HEAD^")],
        );
        apply(&c, &order);
        assert!(c.raw_commit("HEAD^").ends_with("\n\ndocumentation\n"));
        assert!(c.raw_commit("HEAD").ends_with("\n\nimage only\n"));
        let names = stdout_text(&c.git_ok(["ls-tree", "--name-only", "-r", "HEAD^"]));
        assert_eq!(names.lines().collect::<Vec<_>>(), ["lib.txt", "lib/note"]);
        c.git_ok(["fsck", "--full"]);
    }
}

#[test]
fn reordering_a_wide_tree_matches_the_trees_git_writes() {
    for format in ["sha1", "sha256"] {
        let c = TestContext::new_with_object_format(Some(format));
        // These names sort differently as files and as directories.
        for dir in ["a", "a/b", "a-b", "a0", "z/deep/er"] {
            fs::create_dir_all(c.repository.join(dir)).unwrap();
            for i in 0..60 {
                fs::write(
                    c.repository.join(dir).join(format!("f{i}")),
                    format!("{dir} {i}"),
                )
                .unwrap();
            }
        }
        for name in ["a.txt", "a.b", "b", "z.txt", "z0"] {
            fs::write(c.repository.join(name), name).unwrap();
        }
        c.git_ok(["add", "."]);
        c.commit("base", MATCHING, MATCHING);
        let steps: [(&str, &[(&str, &str)]); 5] = [
            ("edit nested", &[("a/b/f1", "changed"), ("a/f2", "changed")]),
            (
                "add names",
                &[("a.a", "new"), ("a/b.c", "new"), ("a1/x", "new")],
            ),
            ("edit another", &[("z/deep/er/f3", "changed")]),
            ("remove", &[("a0/f4", ""), ("b", "")]),
            (
                "file becomes a directory",
                &[("z0", ""), ("z0/inside", "new")],
            ),
        ];
        let mut ids = Vec::new();
        for (message, changes) in steps {
            for (path, value) in changes {
                let file = c.repository.join(path);
                if value.is_empty() {
                    fs::remove_file(file).unwrap();
                } else {
                    fs::create_dir_all(file.parent().unwrap()).unwrap();
                    fs::write(file, value).unwrap();
                }
            }
            c.git_ok(["add", "--all"]);
            ids.push(c.commit(message, MATCHING, MATCHING));
        }
        ids.reverse();
        let order = structure(
            &c,
            "reorder",
            &ids.iter().map(String::as_str).collect::<Vec<_>>(),
        );
        apply(&c, &order);
        c.git_ok(["fsck", "--full", "--strict"]);
        // Replay the same order with Git and compare every tree.
        c.git_ok(["checkout", "-q", "--detach", &format!("{}^", ids[4])]);
        for (position, id) in ids.iter().enumerate() {
            c.git(["cherry-pick", id])
                .env("GIT_COMMITTER_NAME", OTHER_NAME)
                .env("GIT_COMMITTER_EMAIL", OTHER_EMAIL)
                .checked("replay a commit");
            let rebuilt = format!("main~{}^{{tree}}", ids.len() - 1 - position);
            assert_eq!(c.rev_parse(&rebuilt), c.rev_parse("HEAD^{tree}"), "{id}");
        }
    }
}

#[test]
fn conflicting_reorder_and_incomplete_split_leave_objects_untouched() {
    let c = TestContext::new();
    let a = commit_file(&c, "one", b"abc\n", "first");
    let b = commit_file(&c, "one", b"xyz\n", "second");
    let objects = c.all_objects();
    assert_refused(
        &preview(&c, &structure(&c, "reorder", &[&b, &a])),
        "Conflicting changes",
    );
    for (path, expected) in [
        ("one", "in each commit"),
        ("two", "no independent"),
        ("../one", "valid changed path"),
    ] {
        let data = input(&c, "split", "part", &[path], &[row(&b, "keep", "keep", "")]);
        assert_refused(&preview(&c, &data), expected);
    }
    assert_eq!(objects, c.all_objects());
    c.assert_unpublished(&b);
}

#[test]
fn tip_edit_skips_the_range_walk_but_reviews_the_full_reachable_count() {
    let c = TestContext::new();
    let mut tip = c.commit("root", MATCHING, MATCHING);
    let tree = c.rev_parse("HEAD^{tree}");
    for n in 1..300 {
        tip = graph::fixture(&c, &tree, &[&tip], &format!("commit {n}"));
    }
    c.git_ok(["update-ref", "refs/heads/main", &tip]);
    let parent = c.rev_parse("HEAD^");
    let input = edit(&c, &[row(&tip, "keep", "reword", "changed")]);
    let trace = c.root.join("walk.trace");
    let plan = fields(send(operation(&c, None).env("GIT_TRACE", &trace), &input));
    assert_eq!(&plan[5..9], ["300", "1", "1", "0"]);
    let binding = format!("{tip}\0edit\0\0{}\0\0{input}", plan[1..14].join("\0"));
    let bytes = c.root.join("review");
    fs::write(&bytes, binding).unwrap();
    let digest = c
        .git(["hash-object", "--no-filters"])
        .arg(bytes)
        .checked("compute review token");
    assert_eq!(plan[0], stdout_text(&digest).trim());
    let log = fs::read_to_string(trace).unwrap();
    assert!(log.contains(&format!("rev-list --count {tip} --")), "{log}");
    assert_eq!(log.matches("rev-list --reverse").count(), 0, "{log}");
    let earlier = edit(&c, &[row(&parent, "keep", "reword", "earlier")]);
    let trace = c.root.join("ancestor.trace");
    let ancestor = fields(send(operation(&c, None).env("GIT_TRACE", &trace), &earlier));
    assert_eq!(&ancestor[5..9], ["300", "1", "2", "1"]);
    let log = fs::read_to_string(trace).unwrap();
    let base = c.rev_parse("HEAD~2");
    let range = format!("--ancestry-path={parent} {tip} --not {base} --");
    assert!(log.contains(&range), "{log}");
    assert_eq!(log.matches("rev-list --reverse").count(), 1);
    assert_eq!(plan, apply(&c, &input));
    assert_eq!(c.rev_parse("HEAD^"), parent);
}

#[test]
fn bounded_edits_reject_unreachable_children_and_include_both_sides_of_a_merge() {
    let c = TestContext::new();
    c.commit("root", MATCHING, MATCHING);
    let base = c.commit("shared", MATCHING, MATCHING);
    let tree = c.rev_parse("HEAD^{tree}");
    let left = graph::fixture(&c, &tree, &[&base], "left");
    let right = graph::fixture(&c, &tree, &[&base], "right");
    let other = graph::fixture(&c, &tree, &[&left], "outside");
    let merge = graph::fixture(&c, &tree, &[&left, &right], "join");
    c.git_ok(["update-ref", "refs/heads/main", &merge]);
    let change = |id: &str| row(id, "keep", "prefix", "new ");
    for rows in [
        vec![change(&other)],
        vec![change(&left), change(&other)],
        vec![change(&"f".repeat(40))],
    ] {
        assert_refused(
            &preview(&c, &edit(&c, &rows)),
            "outside the checked-out branch",
        );
    }
    let plan = apply(&c, &edit(&c, &[change(&left), change(&right)]));
    assert_eq!(&plan[5..9], ["5", "2", "3", "1"]);
    assert_eq!(c.rev_parse("HEAD^1^"), base);
    assert_eq!(c.rev_parse("HEAD^2^"), base);
}

#[test]
fn repacking_before_publication_cannot_break_a_split() {
    let c = TestContext::new();
    fs::write(c.repository.join("left"), "one").unwrap();
    fs::write(c.repository.join("right"), "two").unwrap();
    c.git_ok(["add", "."]);
    let tip = c.commit("combined", MATCHING, MATCHING);
    let input = input(
        &c,
        "split",
        "first",
        &["left"],
        &[row(&tip, "keep", "keep", "")],
    );
    let plan = fields(preview(&c, &input));
    let wrapper = c.compile_fixture(
        "git-write-repack",
        include_str!("../../support/git_write_fault.rs"),
        &[],
    );
    let trace = c.root.join("repack-trace");
    let result = send(
        operation(&c, Some(&plan[0]))
            .env("GIT_AUTOPEN_GIT", wrapper)
            .env("AUTOPEN_WRITE_FAULT", "repack")
            .env("AUTOPEN_WRITE_TRACE", &trace),
        &input,
    );
    assert_success(&result, "split with concurrent maintenance");
    assert_eq!(fs::read_to_string(trace).unwrap(), "writer started\n");
    assert_ne!(c.rev_parse("HEAD"), tip);
    c.assert_single_backup(&tip);
    c.git_ok(["fsck", "--no-progress", "--strict"]);
    assert_eq!(c.git_ok(["show", "HEAD^:left"]).stdout, b"one");
}

#[test]
fn retrying_a_rewrite_never_removes_another_writers_pack_marker() {
    let c = TestContext::new();
    let original = c.commit("original", MATCHING, MATCHING);
    let input = edit(&c, &[row(&original, "keep", "reword", "edited")]);
    let plan = apply(&c, &input);
    let backups = c.backup_refs();
    let packs = c.repository.join(".git/objects/pack");
    let pack = fs::read_dir(&packs)
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .find(|path| path.extension().is_some_and(|ext| ext == "pack"))
        .unwrap();
    let marker = pack.with_extension("keep");
    assert!(!marker.exists());
    fs::write(&marker, "maintenance in progress\n").unwrap();
    c.git_ok(["update-ref", "HEAD", &original]);
    let result = send(&mut operation(&c, Some(&plan[0])), &input);
    assert_refused(&result, "already protected");
    assert_eq!(
        fs::read_to_string(marker).unwrap(),
        "maintenance in progress\n"
    );
    assert_eq!(c.rev_parse("HEAD"), original);
    assert_eq!(c.backup_refs(), backups);
    assert!(!c.root.join("edit-receipt").exists());
}
