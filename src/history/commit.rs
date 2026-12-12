//! Lossless commit byte parsing and reconstruction; no subprocess or repository access.

use crate::profile::{MatchField, Profile};

#[derive(Debug)]
pub(super) struct CommitMetadata {
    pub(super) parents: Vec<String>,
    pub(super) identity_matches: bool,
    pub(super) has_signature: bool,
    pub(super) mergetag_targets: Vec<String>,
}

#[derive(Clone, Copy, Debug)]
struct HeaderBlock<'a> {
    name: Option<&'a [u8]>,
    value: &'a [u8],
    raw: &'a [u8],
}

pub(super) fn parse_metadata(raw: &[u8], profile: &Profile) -> Result<CommitMetadata, String> {
    let headers = &raw[..header_end(raw)?];
    let mut parents = Vec::new();
    let mut author = None;
    let mut committer = None;
    let mut has_signature = false;
    let mut mergetag_targets = Vec::new();
    let mut tree_count = 0;

    for header in parse_headers(headers) {
        let header = header?;
        match header.name.unwrap_or_default() {
            b"tree" => {
                reject_continuation(&header, "tree")?;
                validate_oid_bytes(header.value, "tree")?;
                tree_count += 1;
            }
            b"parent" => {
                reject_continuation(&header, "parent")?;
                parents.push(parse_oid_for_lookup(header.value, "parent")?);
            }
            b"author" | b"committer" => {
                let (label, slot) = if header.name == Some(b"author") {
                    ("author", &mut author)
                } else {
                    ("committer", &mut committer)
                };
                reject_continuation(&header, label)?;
                let identity = parse_identity(header.value, label)?;
                let matches = identity == (profile.name.as_bytes(), profile.email.as_bytes());
                if slot.replace(matches).is_some() {
                    return Err(format!("commit contains multiple {label} headers"));
                }
            }
            b"gpgsig" | b"gpgsig-sha256" => has_signature = true,
            b"mergetag" => {
                let target = header
                    .value
                    .strip_prefix(b"object ")
                    .ok_or_else(|| "commit merge tag has no object target".to_owned())?;
                mergetag_targets.push(parse_oid_for_lookup(target, "merge tag")?);
            }
            _ => {}
        }
    }
    if tree_count != 1 {
        return Err(format!(
            "commit contains {tree_count} tree headers instead of one"
        ));
    }
    if mergetag_targets
        .iter()
        .any(|target| !parents.contains(target))
    {
        return Err("commit merge tag does not refer to a parent".to_owned());
    }
    let author = author.ok_or("commit has no author header")?;
    let committer = committer.ok_or("commit has no committer header")?;
    Ok(CommitMetadata {
        parents,
        identity_matches: match profile.match_field {
            MatchField::Author => author,
            MatchField::Committer => committer,
            MatchField::Either => author || committer,
        },
        has_signature,
        mergetag_targets,
    })
}

pub(super) fn rewrite_commit<'a>(
    mut raw: Vec<u8>,
    new_parents: impl IntoIterator<Item = Option<&'a str>>,
) -> Result<Vec<u8>, String> {
    let tail_start = header_end(&raw)?;
    // Rebuild only headers. Most rewrites keep their width, so the message
    // remains in place instead of being copied into a second commit buffer.
    let mut rewritten = Vec::new();
    rewritten
        .try_reserve_exact(tail_start)
        .map_err(|error| format!("could not allocate rewritten commit headers: {error}"))?;
    let mut new_parents = new_parents.into_iter();
    for header in parse_headers(&raw[..tail_start]) {
        let header = header?;
        match header.name.unwrap_or_default() {
            b"gpgsig" | b"gpgsig-sha256" => {}
            b"parent" => {
                let parent = new_parents.next().ok_or_else(|| {
                    "rewritten commit has fewer parents than the original".to_owned()
                })?;
                if let Some(parent) =
                    parent.filter(|oid| !header.value.eq_ignore_ascii_case(oid.as_bytes()))
                {
                    rewritten.extend_from_slice(b"parent ");
                    rewritten.extend_from_slice(parent.as_bytes());
                    rewritten.push(b'\n');
                } else {
                    // An unchanged parent's original spelling is part of the signed payload.
                    rewritten.extend_from_slice(header.raw);
                }
            }
            _ => rewritten.extend_from_slice(header.raw),
        }
    }
    if new_parents.next().is_some() {
        return Err("rewritten commit has more parents than the original".to_owned());
    }
    // The replacement has an exact length. Reserve any growth up front and let
    // splice move the tail only when the header length actually changes.
    raw.try_reserve_exact(rewritten.len().saturating_sub(tail_start))
        .map_err(|error| format!("could not allocate rewritten commit: {error}"))?;
    raw.splice(..tail_start, rewritten);
    Ok(raw)
}

pub(super) fn signature_header_for_oid(oid: &str) -> Result<&'static [u8], String> {
    match oid.len() {
        40 => Ok(b"gpgsig"),
        64 => Ok(b"gpgsig-sha256"),
        length => Err(format!(
            "cannot select a commit signature header for a {length}-character object ID"
        )),
    }
}

pub(super) fn embed_signature(
    mut unsigned: Vec<u8>,
    signature: &[u8],
    signature_header: &[u8],
) -> Result<Vec<u8>, String> {
    let insert_at = header_end(&unsigned)?;
    if signature.is_empty() || signature.contains(&0) {
        return Err("GnuPG returned an invalid empty or NUL-containing signature".to_owned());
    }

    // Each armor continuation adds a space. Omitting these bytes from the
    // reservation can double the entire commit allocation for a large message.
    let continuation_spaces = signature[..signature.len() - 1]
        .iter()
        .filter(|&&byte| byte == b'\n')
        .count();
    let final_newline = usize::from(!signature.ends_with(b"\n"));
    let signed_len = [
        signature.len(),
        signature_header.len(),
        1,
        continuation_spaces,
        final_newline,
    ]
    .into_iter()
    .try_fold(unsigned.len(), usize::checked_add)
    .ok_or_else(|| "signed commit is too large".to_owned())?;
    let unsigned_len = unsigned.len();
    let header_len = signed_len - unsigned_len;
    unsigned
        .try_reserve_exact(header_len)
        .map_err(|error| format!("could not allocate signed commit: {error}"))?;
    // Retain ownership of the reconstructed payload instead of keeping a second
    // commit-sized buffer alive. Move the message once to open the header gap.
    unsigned.resize(signed_len, 0);
    unsigned.copy_within(insert_at..unsigned_len, insert_at + header_len);
    let mut cursor = insert_at;
    let mut append = |bytes: &[u8]| {
        let end = cursor + bytes.len();
        unsigned[cursor..end].copy_from_slice(bytes);
        cursor = end;
    };
    append(signature_header);
    for line in signature.split_inclusive(|&byte| byte == b'\n') {
        append(b" ");
        append(line);
    }
    if final_newline != 0 {
        append(b"\n");
    }
    Ok(unsigned)
}

// The tail includes the blank separator and all message bytes. Git also
// accepts a final newline-terminated header at EOF, which has an empty tail.
fn header_end(raw: &[u8]) -> Result<usize, String> {
    match raw.windows(2).position(|pair| pair == b"\n\n") {
        Some(separator) => Ok(separator + 1),
        None if raw.ends_with(b"\n") => Ok(raw.len()),
        None => Err("commit object has an unterminated header".to_owned()),
    }
}

fn parse_headers(header_bytes: &[u8]) -> impl Iterator<Item = Result<HeaderBlock<'_>, String>> {
    // A newline followed by a space belongs to the same folded header.
    header_bytes
        .chunk_by(|left, right| *left != b'\n' || *right == b' ')
        .map(|raw_header| {
            let first_line_end = raw_header
                .iter()
                .position(|byte| *byte == b'\n')
                .ok_or_else(|| "commit header is not newline terminated".to_owned())?;
            let first_line = &raw_header[..first_line_end];
            // Git recognizes typed headers only with a space after the name.
            // Other lines are opaque extensions, without interpreting them as structural fields.
            let (name, value) = match first_line.iter().position(|byte| *byte == b' ') {
                Some(0) => return Err("commit starts with a continuation header".to_owned()),
                Some(space) => (Some(&first_line[..space]), &first_line[space + 1..]),
                None => (None, &[][..]),
            };
            // Git excludes every gpgsig-prefixed block from its verified payload,
            // even unknown/bare forms. Preserving one as ordinary signed data would
            // produce a signature over different bytes than Git verifies.
            if first_line.starts_with(b"gpgsig")
                && !matches!(name, Some(b"gpgsig") | Some(b"gpgsig-sha256"))
            {
                return Err("commit contains an unsupported gpgsig-prefixed header".to_owned());
            }
            Ok(HeaderBlock {
                name,
                value,
                raw: raw_header,
            })
        })
}

fn parse_identity<'a>(value: &'a [u8], label: &str) -> Result<(&'a [u8], &'a [u8]), String> {
    let open = value
        .iter()
        .position(|byte| *byte == b'<')
        .ok_or_else(|| format!("commit {label} has no opening email delimiter"))?;
    if open == 0 || value[open - 1] != b' ' {
        return Err(format!(
            "commit {label} has no space before its email delimiter"
        ));
    }
    let close = value[open + 1..]
        .iter()
        .position(|byte| *byte == b'>')
        .map(|index| open + 1 + index)
        .ok_or_else(|| format!("commit {label} has no closing email delimiter"))?;
    if close + 1 >= value.len() || value[close + 1] != b' ' {
        return Err(format!("commit {label} has malformed timestamp metadata"));
    }
    let name = &value[..open - 1];
    let email = &value[open + 1..close];
    // Git permits explicitly empty historical names and emails when their
    // delimiters remain intact. Setup profiles stay stricter; matching is exact.
    if name
        .iter()
        .chain(email)
        .any(|byte| matches!(*byte, b'<' | b'>'))
    {
        return Err(format!("commit {label} has malformed identity delimiters"));
    }

    let timestamp_metadata = &value[close + 2..];
    let timestamp_end = timestamp_metadata
        .iter()
        .position(|byte| *byte == b' ')
        .ok_or_else(|| format!("commit {label} has malformed timestamp metadata"))?;
    let timestamp = &timestamp_metadata[..timestamp_end];
    let timezone = &timestamp_metadata[timestamp_end + 1..];
    if timestamp.is_empty()
        || !timestamp.iter().all(u8::is_ascii_digit)
        || (timestamp.len() > 1 && timestamp[0] == b'0')
        || std::str::from_utf8(timestamp)
            .ok()
            .and_then(|value| value.parse::<u64>().ok())
            .is_none()
    {
        return Err(format!("commit {label} has an invalid timestamp"));
    }
    if timezone.len() != 5
        || !matches!(timezone[0], b'+' | b'-')
        || !timezone[1..].iter().all(u8::is_ascii_digit)
    {
        return Err(format!("commit {label} has an invalid timezone"));
    }

    Ok((name, email))
}

fn reject_continuation(header: &HeaderBlock<'_>, label: &str) -> Result<(), String> {
    let without_final_newline = header.raw.strip_suffix(b"\n").unwrap_or(header.raw);
    if without_final_newline.contains(&b'\n') {
        return Err(format!(
            "commit {label} header must not contain continuation lines"
        ));
    }
    Ok(())
}

fn validate_oid_bytes(value: &[u8], label: &str) -> Result<(), String> {
    if !matches!(value.len(), 40 | 64) || !value.iter().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(format!("commit contains an invalid {label} object ID"));
    }
    Ok(())
}

fn parse_oid_for_lookup(value: &[u8], label: &str) -> Result<String, String> {
    validate_oid_bytes(value, label)?;
    let mut oid = String::from_utf8(value.to_vec())
        .map_err(|_| format!("commit {label} object ID is not valid ASCII"))?;
    oid.make_ascii_lowercase();
    Ok(oid)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    const TREE: &str = "1111111111111111111111111111111111111111";
    const PARENT: &str = "2222222222222222222222222222222222222222";
    const NEW_PARENT: &str = "3333333333333333333333333333333333333333";

    fn commit(extra: &[u8]) -> Vec<u8> {
        let mut raw = format!(
            "tree {TREE}\nparent {PARENT}\nauthor Match User <match@example.test> 1 +0000\n\
             committer Other User <other@example.test> 2 +0000\n"
        )
        .into_bytes();
        raw.extend_from_slice(extra);
        raw.extend_from_slice(b"\nsubject\n\nbody\xff\n");
        raw
    }

    fn profile(match_field: MatchField) -> Profile {
        Profile {
            name: "Match User".to_owned(),
            email: "match@example.test".to_owned(),
            fingerprint: "A".repeat(40),
            match_field,
            gpg_program: PathBuf::from("gpg"),
        }
    }

    fn inspect(raw: &[u8]) -> Result<CommitMetadata, String> {
        parse_metadata(raw, &profile(MatchField::Author))
    }

    #[test]
    fn parses_exact_author_and_committer_identities() {
        let raw = commit(&[]);
        for (field, expected) in [
            (MatchField::Author, true),
            (MatchField::Committer, false),
            (MatchField::Either, true),
        ] {
            assert_eq!(
                parse_metadata(&raw, &profile(field))
                    .unwrap()
                    .identity_matches,
                expected
            );
        }
        let mut wrong_name = profile(MatchField::Author);
        wrong_name.name = "match user".to_owned();
        assert!(!parse_metadata(&raw, &wrong_name).unwrap().identity_matches);
        let mut wrong_email = profile(MatchField::Author);
        wrong_email.email = "MATCH@example.test".to_owned();
        assert!(!parse_metadata(&raw, &wrong_email).unwrap().identity_matches);
    }

    fn assert_identity_modes(raw: &str, author: bool, committer: bool) {
        for (field, expected) in [
            (MatchField::Author, author),
            (MatchField::Committer, committer),
            (MatchField::Either, author || committer),
        ] {
            assert_eq!(
                parse_metadata(raw.as_bytes(), &profile(field))
                    .unwrap()
                    .identity_matches,
                expected,
                "{field:?} in {raw:?}"
            );
        }
        assert_eq!(
            rewrite_commit(raw.as_bytes().to_vec(), []).unwrap(),
            raw.as_bytes()
        );
    }

    #[test]
    fn empty_historical_emails_preserve_exact_identity_matching() {
        for (author_email, committer_email) in [
            ("", ""),
            ("", "match@example.test"),
            ("match@example.test", ""),
        ] {
            let raw = format!(
                "tree {TREE}\nauthor Match User <{author_email}> 1 +0000\ncommitter Match User <{committer_email}> 2 +0000\n\nmessage"
            );
            assert_identity_modes(&raw, !author_email.is_empty(), !committer_email.is_empty());
        }
    }

    #[test]
    fn empty_historical_names_preserve_exact_identity_matching() {
        for (author_name, committer_name) in [("", ""), ("", "Match User"), ("Match User", "")] {
            let raw = format!(
                "tree {TREE}\nauthor {author_name} <match@example.test> 1 +0000\ncommitter {committer_name} <match@example.test> 2 +0000\n\nmessage"
            );
            assert_identity_modes(&raw, !author_name.is_empty(), !committer_name.is_empty());
        }
    }

    #[test]
    fn object_id_case_is_normalized_for_lookup_but_preserved_in_unchanged_headers() {
        for width in [40, 64] {
            let first = "a".repeat(width);
            let second = "b".repeat(width);
            let changed = "c".repeat(width);
            let raw = format!(
                "tree {}\nparent {}\nparent {}\nauthor Match User <match@example.test> 1 +0000\ncommitter Other <other@example.test> 2 +0000\nmergetag object {}\n type commit\n tag preserved\n\nmessage",
                "D".repeat(width),
                first.to_ascii_uppercase(),
                second.to_ascii_uppercase(),
                second
            );
            let metadata = inspect(raw.as_bytes()).unwrap();
            assert_eq!(metadata.parents, [first.clone(), second.clone()]);
            assert_eq!(
                metadata.mergetag_targets.as_slice(),
                std::slice::from_ref(&second)
            );
            assert_eq!(
                rewrite_commit(
                    raw.as_bytes().to_vec(),
                    [Some(first.as_str()), Some(second.as_str())]
                )
                .unwrap(),
                raw.as_bytes()
            );
            assert_eq!(
                rewrite_commit(raw.as_bytes().to_vec(), [Some(changed.as_str()), None]).unwrap(),
                raw.replacen(
                    &format!("parent {}\n", first.to_ascii_uppercase()),
                    &format!("parent {changed}\n"),
                    1
                )
                .as_bytes()
            );
            let uppercase_tag = raw.replace(
                &format!("mergetag object {second}"),
                &format!("mergetag object {}", second.to_ascii_uppercase()),
            );
            assert_eq!(
                inspect(uppercase_tag.as_bytes()).unwrap().mergetag_targets,
                [second]
            );
        }
    }

    #[test]
    fn valueless_unknown_headers_are_opaque_and_preserved() {
        let raw = commit(b"x-flag\nx-folded\n continuation\nx-\xff\nx-tab\tflag\nx-cr\r\n");
        let metadata = inspect(&raw).unwrap();
        assert!(!metadata.has_signature);
        assert!(metadata.identity_matches);
        assert_eq!(rewrite_commit(raw.clone(), [None]).unwrap(), raw);
        let changed = rewrite_commit(raw.clone(), [Some(NEW_PARENT)]).unwrap();
        let expected_prefix = format!("tree {TREE}\nparent {NEW_PARENT}\n");
        let original_prefix = format!("tree {TREE}\nparent {PARENT}\n");
        assert!(changed.starts_with(expected_prefix.as_bytes()));
        assert_eq!(
            &changed[expected_prefix.len()..],
            &raw[original_prefix.len()..]
        );
        // Bare structural names cannot replace required typed fields.
        assert!(inspect(b"tree\nauthor\ncommitter\n\nmessage").is_err());
        assert!(inspect(b" continuation\n\nmessage").is_err());
    }

    #[test]
    fn unsupported_signature_prefixes_fail_closed() {
        for header in [
            b"gpgsig\n".as_slice(),
            b"gpgsig-sha256\n",
            b"gpgsig-custom metadata\n",
            b"gpgsignature metadata\n",
            b"gpgsig\n folded data\n",
            b"gpgsig\tmetadata\n",
        ] {
            let raw = commit(header);
            assert_eq!(
                inspect(&raw).unwrap_err(),
                "commit contains an unsupported gpgsig-prefixed header"
            );
            assert!(rewrite_commit(raw.clone(), [None]).is_err());
        }
    }

    #[test]
    fn rewrite_preserves_unknown_headers_and_non_utf8_messages() {
        let raw = commit(b"encoding ISO-8859-1\nx-custom exact bytes\n");
        let rewritten = rewrite_commit(raw.clone(), [Some(NEW_PARENT)]).unwrap();
        assert!(rewritten.starts_with(format!("tree {TREE}\nparent {NEW_PARENT}\n").as_bytes()));
        assert!(
            rewritten
                .windows(b"x-custom exact bytes\n".len())
                .any(|window| window == b"x-custom exact bytes\n")
        );
        assert!(rewritten.ends_with(b"subject\n\nbody\xff\n"));
    }

    #[test]
    fn rewrite_removes_old_signature_headers() {
        let raw = commit(
            b"gpgsig -----BEGIN PGP SIGNATURE-----\n folded\n\
              gpgsig-sha256 -----BEGIN PGP SIGNATURE-----\n folded-again\n",
        );
        let rewritten = rewrite_commit(raw.clone(), [Some(NEW_PARENT)]).unwrap();
        assert!(
            !rewritten
                .windows(b"gpgsig".len())
                .any(|window| window == b"gpgsig")
        );
    }

    #[test]
    fn rewrite_preserves_bytes_when_headers_grow_shrink_or_stay_the_same_size() {
        for (old_width, new_width) in [(40, 40), (64, 64), (40, 64), (64, 40)] {
            for signed in [false, true] {
                for message_size in [0, 1, 256 * 1024] {
                    let old_parent = "A".repeat(old_width);
                    let new_parent = "b".repeat(new_width);
                    let prefix = format!("tree {}\n", "1".repeat(old_width));
                    let identity = b"author A <a@example.test> 1 +0000\ncommitter C <c@example.test> 2 +0000\n";
                    let mut extension = b"x-large opaque\n ".to_vec();
                    extension.extend_from_slice(&vec![b'x'; 4096]);
                    extension.extend_from_slice(b"\xff\n");
                    let message: Vec<_> = (0..message_size).map(|index| index as u8).collect();
                    let mut raw = prefix.as_bytes().to_vec();
                    raw.extend_from_slice(format!("parent {old_parent}\n").as_bytes());
                    raw.extend_from_slice(identity);
                    if signed {
                        raw.extend_from_slice(
                            b"gpgsig old\n folded\n \n final\ngpgsig-sha256 other\n more\n",
                        );
                    }
                    raw.extend_from_slice(&extension);
                    raw.push(b'\n');
                    raw.extend_from_slice(&message);
                    let mut expected = prefix.as_bytes().to_vec();
                    expected.extend_from_slice(format!("parent {new_parent}\n").as_bytes());
                    expected.extend_from_slice(identity);
                    expected.extend_from_slice(&extension);
                    expected.push(b'\n');
                    expected.extend_from_slice(&message);
                    assert_eq!(
                        rewrite_commit(raw, [Some(new_parent.as_str())]).unwrap(),
                        expected
                    );
                }
            }
        }
    }

    #[test]
    fn rewrite_rejects_parent_count_mismatches_and_malformed_headers() {
        assert!(rewrite_commit(commit(&[]), []).is_err());
        assert!(rewrite_commit(commit(&[]), [None, Some(NEW_PARENT)]).is_err());
        assert!(rewrite_commit(b"no separator".to_vec(), []).is_err());
    }

    #[test]
    fn empty_message_forms_keep_their_original_separator() {
        let headers = format!(
            "tree {TREE}\nauthor A <a@example.test> 1 +0000\ncommitter C <c@example.test> 2 +0000\n"
        );
        for tail in ["", "\n"] {
            let raw = format!("{headers}{tail}").into_bytes();
            assert!(inspect(&raw).is_ok());
            let signed = embed_signature(raw.clone(), b"armor\n", b"gpgsig").unwrap();
            assert_eq!(signed, format!("{headers}gpgsig armor\n{tail}").as_bytes());
            assert_eq!(rewrite_commit(signed, []).unwrap(), raw);
        }
        let truncated = headers.trim_end_matches('\n').as_bytes();
        assert!(inspect(truncated).is_err());
        assert!(rewrite_commit(truncated.to_vec(), []).is_err());
        assert!(embed_signature(truncated.to_vec(), b"armor\n", b"gpgsig").is_err());
    }

    #[test]
    fn embeds_ascii_armor_as_a_git_multiline_header() {
        let unsigned = commit(&[]);
        let signature = b"-----BEGIN PGP SIGNATURE-----\n\nabc\n-----END PGP SIGNATURE-----\n";
        let signed = embed_signature(unsigned.clone(), signature, b"gpgsig").unwrap();
        assert!(
            signed
                .windows(
                    b"gpgsig -----BEGIN PGP SIGNATURE-----\n \n abc\n \
-----END PGP SIGNATURE-----\n\nsubject"
                        .len()
                )
                .any(|window| {
                    window
                        == b"gpgsig -----BEGIN PGP SIGNATURE-----\n \n abc\n \
-----END PGP SIGNATURE-----\n\nsubject"
                })
        );
    }

    #[test]
    fn signature_folding_preserves_bytes_with_or_without_final_newline() {
        let unsigned = commit(&[]);
        for signature in [
            b"first\n\nlast\n".as_slice(),
            b"first\n\nlast",
            b"single\n",
            b"single",
        ] {
            for header in [b"gpgsig".as_slice(), b"gpgsig-sha256"] {
                let signed = embed_signature(unsigned.clone(), signature, header).unwrap();
                assert_eq!(rewrite_commit(signed.clone(), [None]).unwrap(), unsigned);
                let folded = if signature.starts_with(b"first") {
                    b" first\n \n last\n".as_slice()
                } else {
                    b" single\n"
                };
                let mut expected = header.to_vec();
                expected.extend_from_slice(folded);
                assert!(
                    signed
                        .windows(expected.len())
                        .any(|window| window == expected)
                );
            }
        }
        assert!(embed_signature(unsigned.clone(), b"", b"gpgsig").is_err());
        assert!(embed_signature(unsigned.clone(), b"bad\0signature", b"gpgsig").is_err());
    }

    #[test]
    fn signature_insertion_preserves_empty_and_large_binary_messages() {
        let prefix = format!(
            "tree {TREE}\nauthor A <a@example.test> 1 +0000\ncommitter C <c@example.test> 2 +0000\n"
        );
        for message_size in [0, 1, 256 * 1024] {
            let message: Vec<_> = (0..message_size).map(|index| index as u8).collect();
            let mut unsigned = prefix.as_bytes().to_vec();
            unsigned.push(b'\n');
            unsigned.extend_from_slice(&message);
            for (signature, folded) in [
                (b"\n".as_slice(), b" \n".as_slice()),
                (b"first\n\nlast", b" first\n \n last\n"),
                (b"first\n\nlast\n", b" first\n \n last\n"),
            ] {
                for header in [b"gpgsig".as_slice(), b"gpgsig-sha256"] {
                    let mut expected = prefix.as_bytes().to_vec();
                    expected.extend_from_slice(header);
                    expected.extend_from_slice(folded);
                    expected.push(b'\n');
                    expected.extend_from_slice(&message);
                    assert_eq!(
                        embed_signature(unsigned.clone(), signature, header).unwrap(),
                        expected
                    );
                }
            }
        }
        assert!(embed_signature(b"no separator".to_vec(), b"signature", b"gpgsig").is_err());
    }

    #[test]
    fn selects_signature_header_from_object_id_width() {
        assert_eq!(
            signature_header_for_oid(&"a".repeat(40)).unwrap(),
            b"gpgsig"
        );
        assert_eq!(
            signature_header_for_oid(&"a".repeat(64)).unwrap(),
            b"gpgsig-sha256"
        );
        assert!(signature_header_for_oid(&"a".repeat(39)).is_err());
    }

    #[test]
    fn embeds_sha256_signature_header() {
        let unsigned = commit(&[]);
        let signature = b"-----BEGIN PGP SIGNATURE-----\nabc\n-----END PGP SIGNATURE-----\n";
        let signed = embed_signature(
            unsigned,
            signature,
            signature_header_for_oid(&"a".repeat(64)).unwrap(),
        )
        .unwrap();

        assert!(
            signed
                .windows(b"gpgsig-sha256 -----BEGIN PGP SIGNATURE-----\n".len())
                .any(|window| window == b"gpgsig-sha256 -----BEGIN PGP SIGNATURE-----\n")
        );
    }

    #[test]
    fn malformed_commits_fail_closed() {
        assert!(inspect(b"tree bad\n\nmessage").is_err());
        let duplicate = format!(
            "tree {TREE}\nauthor A <a@example.test> 1 +0000\n\
             author B <b@example.test> 1 +0000\n\
             committer C <c@example.test> 1 +0000\n\nmessage"
        );
        assert!(inspect(duplicate.as_bytes()).is_err());

        let valid_committer = "Committer <committer@example.test> 2 +0000";
        for author in [
            "Author <author@example.test>",
            "Author <author@example.test> ",
            "Author <author@example.test> not-a-date +0000",
            "Author <author@example.test> 01 +0000",
            "Author <author@example.test> 18446744073709551616 +0000",
            "Author <author@example.test> 1",
            "Author <author@example.test> 1 UTC",
            "Author <author@example.test> 1 +000",
            "Author <author@example.test> 1 +00000",
            "Author <author@example.test> 1 +0000 extra",
            "Author<author@example.test> 1 +0000",
            "Author <alias <author@example.test> 1 +0000",
        ] {
            let malformed =
                format!("tree {TREE}\nauthor {author}\ncommitter {valid_committer}\n\nmessage");
            assert!(
                inspect(malformed.as_bytes()).is_err(),
                "accepted malformed author {author:?}"
            );
        }

        let folded_headers = [
            format!(
                "tree {TREE}\n folded\nauthor A <a@example.test> 1 +0000\ncommitter C <c@example.test> 2 +0000\n\nmessage"
            ),
            format!(
                "tree {TREE}\nparent {PARENT}\n folded\nauthor A <a@example.test> 1 +0000\ncommitter C <c@example.test> 2 +0000\n\nmessage"
            ),
            format!(
                "tree {TREE}\nauthor A <a@example.test> 1 +0000\n folded\ncommitter C <c@example.test> 2 +0000\n\nmessage"
            ),
            format!(
                "tree {TREE}\nauthor A <a@example.test> 1 +0000\ncommitter C <c@example.test> 2 +0000\n folded\n\nmessage"
            ),
        ];
        for malformed in folded_headers {
            assert!(
                inspect(malformed.as_bytes()).is_err(),
                "accepted a folded structural header"
            );
        }

        assert!(parse_identity(b"A <a@example.test> 0 +0000", "author").is_ok());
        assert!(parse_identity(b"A <a@example.test> 1 -1234", "author").is_ok());
    }

    #[test]
    fn merge_tags_require_valid_parent_targets() {
        for header in [
            "mergetag bad\n".to_owned(),
            "mergetag object invalid\n".to_owned(),
            format!("mergetag object {TREE}\n"),
        ] {
            assert!(inspect(&commit(header.as_bytes())).is_err());
        }
        let raw = commit(format!("mergetag object {PARENT}\n type commit\n tag test\n").as_bytes());
        let metadata = inspect(&raw).unwrap();
        assert_eq!(metadata.mergetag_targets, [PARENT]);
    }
}
