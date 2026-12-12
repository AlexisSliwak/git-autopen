//! Parse GnuPG key metadata without process or filesystem access.

use crate::profile::normalize_fingerprint;

#[derive(Debug)]
struct KeyRecord {
    valid: bool,
    secret_available: bool,
    signing: bool,
    aggregate_signing: bool,
    fingerprint: Option<String>,
}

#[derive(Debug)]
struct KeyBundle {
    primary: KeyRecord,
    subkeys: Vec<KeyRecord>,
    identities: Vec<String>,
}

pub(super) fn descriptions(listing: &[u8]) -> Result<Vec<super::Description>, String> {
    let mut keys = Vec::new();
    for bundle in parse_listing(listing)? {
        let issue = if !bundle.primary.valid {
            "Revoked, expired or disabled"
        } else if !(bundle.primary.aggregate_signing || bundle.primary.signing) {
            "No signing capability"
        } else if !has_signing_material(&bundle) {
            "Signing material unavailable"
        } else {
            ""
        };
        keys.push(super::Description {
            fingerprint: bundle
                .primary
                .fingerprint
                .ok_or("Missing primary fingerprint")?,
            identities: bundle.identities,
            signing_subkeys: bundle
                .subkeys
                .into_iter()
                .filter(|key| key.signing && key.valid && key.secret_available)
                .filter_map(|key| key.fingerprint)
                .collect(),
            issue,
        });
    }
    Ok(keys)
}

fn uid(bytes: &[u8]) -> String {
    let mut decoded = Vec::new();
    let mut input = bytes;
    while let Some((&byte, rest)) = input.split_first() {
        input = rest;
        if byte == b'\\' && input.starts_with(b"x") && input.len() >= 3 {
            if let Some(value) = std::str::from_utf8(&input[1..3])
                .ok()
                .and_then(|s| u8::from_str_radix(s, 16).ok())
            {
                decoded.push(value);
                input = &input[3..];
                continue;
            }
        }
        decoded.push(byte);
    }
    String::from_utf8_lossy(&decoded)
        .chars()
        .filter(|c| !c.is_control())
        .take(512)
        .collect()
}

pub(super) fn validate_listing(listing: &[u8], requested: &str) -> Result<(), String> {
    let bundles = parse_listing(listing)?;
    let requested = normalize_fingerprint(requested)?;
    let mut matches = bundles
        .into_iter()
        .filter(|bundle| bundle.primary.fingerprint.as_deref() == Some(&requested));

    let Some(bundle) = matches.next() else {
        return Err(format!(
            "no secret primary key exactly matches fingerprint {requested}"
        ));
    };
    if matches.next().is_some() {
        return Err(format!(
            "multiple secret primary keys match fingerprint {requested}"
        ));
    }
    if !bundle.primary.valid {
        return Err(format!(
            "secret key {requested} is revoked, expired, or disabled"
        ));
    }
    if !(bundle.primary.aggregate_signing || bundle.primary.signing) {
        return Err(format!("secret key {requested} has no signing capability"));
    }
    if !has_signing_material(&bundle) {
        return Err(format!(
            "secret key {requested} has no usable secret signing key material"
        ));
    }
    Ok(())
}

pub(super) fn usable_fingerprints(listing: &[u8]) -> Result<Vec<String>, String> {
    Ok(parse_listing(listing)?
        .into_iter()
        .filter(|bundle| {
            bundle.primary.valid
                && (bundle.primary.aggregate_signing || bundle.primary.signing)
                && has_signing_material(bundle)
        })
        .filter_map(|bundle| bundle.primary.fingerprint)
        .collect())
}

fn has_signing_material(bundle: &KeyBundle) -> bool {
    std::iter::once(&bundle.primary)
        .chain(&bundle.subkeys)
        .any(|record| record.valid && record.secret_available && record.signing)
}

fn parse_listing(listing: &[u8]) -> Result<Vec<KeyBundle>, String> {
    let mut bundles = Vec::new();
    for line in listing.split(|byte| *byte == b'\n') {
        let line = line.strip_suffix(b"\r").unwrap_or(line);
        let mut record = line.splitn(2, |byte| *byte == b':');
        let tag = record.next().unwrap_or_default();
        let raw_fields = record.next().unwrap_or_default();
        // A legacy user ID can contain arbitrary bytes; only decode fields we consume.
        let fields = || {
            std::str::from_utf8(raw_fields)
                .map(|text| text.split(':'))
                .map_err(|_| "GnuPG returned a non-UTF-8 key record")
        };
        match tag {
            b"sec" => {
                bundles.push(KeyBundle {
                    primary: parse_key_record(fields()?),
                    subkeys: Vec::new(),
                    identities: Vec::new(),
                });
            }
            b"uid" => {
                let mut fields = raw_fields.split(|byte| *byte == b':');
                if matches!(fields.next(), Some(b"r" | b"e" | b"d" | b"i")) {
                    continue;
                }
                if let (Some(bundle), Some(raw)) = (bundles.last_mut(), fields.nth(7)) {
                    let value = uid(raw);
                    if !value.is_empty() && bundle.identities.len() < 32 {
                        bundle.identities.push(value);
                    }
                }
            }
            b"ssb" => {
                let bundle = bundles
                    .last_mut()
                    .ok_or("GnuPG returned a secret subkey without a primary key")?;
                bundle.subkeys.push(parse_key_record(fields()?));
            }
            b"fpr" => {
                let Some(raw_fingerprint) = fields()?.nth(8) else {
                    return Err(
                        "GnuPG returned a fingerprint record without a fingerprint".to_owned()
                    );
                };
                let fingerprint = normalize_fingerprint(raw_fingerprint).map_err(|_| {
                    "GnuPG returned a malformed fingerprint in machine output".to_owned()
                })?;
                // Fingerprints belong to the most recent sec/ssb record, exactly once.
                let record = bundles
                    .last_mut()
                    .map(|bundle| bundle.subkeys.last_mut().unwrap_or(&mut bundle.primary))
                    .filter(|record| record.fingerprint.is_none())
                    .ok_or("GnuPG returned a fingerprint without a preceding secret key record")?;
                record.fingerprint = Some(fingerprint);
            }
            _ => {}
        }
    }

    for bundle in &bundles {
        if bundle.primary.fingerprint.is_none() {
            return Err("GnuPG returned a secret key without a primary fingerprint".to_owned());
        }
        if bundle
            .subkeys
            .iter()
            .any(|subkey| subkey.fingerprint.is_none())
        {
            return Err("GnuPG returned a secret subkey without a fingerprint".to_owned());
        }
    }
    Ok(bundles)
}

fn parse_key_record(mut fields: std::str::Split<'_, char>) -> KeyRecord {
    // The record tag (field 1) was consumed. GnuPG numbers validity,
    // capabilities, and secret-key availability as fields 2, 12, and 15.
    let validity = fields.next().unwrap_or_default();
    let capabilities = fields.nth(9).unwrap_or_default();
    let secret_marker = fields.nth(2).unwrap_or_default();
    let unusable_validity = matches!(
        validity.as_bytes().first().copied(),
        Some(b'i' | b'd' | b'r' | b'e')
    );

    KeyRecord {
        valid: !unusable_validity && !capabilities.contains('D'),
        secret_available: secret_marker != "#",
        signing: capabilities.contains('s'),
        aggregate_signing: capabilities.contains('S'),
        fingerprint: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const PRIMARY: &str = "0123456789012345678901234567890123456789";
    const SUBKEY: &str = "ABCDEF0123456789ABCDEF0123456789ABCDEF01";
    const OTHER_PRIMARY: &str = "1111111111111111111111111111111111111111";
    const EXPIRED_SUBKEY: &str = "2222222222222222222222222222222222222222";
    const DISABLED_SUBKEY: &str = "3333333333333333333333333333333333333333";
    const STUB_SUBKEY: &str = "4444444444444444444444444444444444444444";
    const FALLBACK_SUBKEY: &str = "5555555555555555555555555555555555555555";

    fn primary_line(validity: &str, capabilities: &str, marker: &str) -> String {
        format!("sec:{validity}:255:22:KEY:0:0::u:::{capabilities}:::{marker}::ed25519::0:")
    }

    fn subkey_line(validity: &str, capabilities: &str, marker: &str) -> String {
        format!("ssb:{validity}:255:22:SUB:0:0:::::{capabilities}:::{marker}::ed25519::0:")
    }

    fn fingerprint_line(fingerprint: &str) -> String {
        format!("fpr:::::::::{fingerprint}:")
    }

    fn primary(validity: &str, capabilities: &str, marker: &str, fingerprint: &str) -> String {
        format!(
            "{}\n{}\n",
            primary_line(validity, capabilities, marker),
            fingerprint_line(fingerprint)
        )
    }

    fn subkey(validity: &str, capabilities: &str, marker: &str, fingerprint: &str) -> String {
        format!(
            "{}\n{}\n",
            subkey_line(validity, capabilities, marker),
            fingerprint_line(fingerprint)
        )
    }

    #[test]
    fn descriptions_preserve_valid_aliases_and_skip_revoked_or_expired_user_ids() {
        let listing = format!(
            "{}uid:u::::::::Zo\\xc3\\xab\\x3a One <one@example.org>:\nuid:r::::::::Revoked:\nuid:e::::::::Old:\nuid:u::::::::Two\\x0a <two@example.org>:\n{}{}",
            primary("u", "cSC", "#", PRIMARY),
            subkey("u", "s", "+", SUBKEY),
            primary("r", "sS", "+", OTHER_PRIMARY)
        );
        let keys = descriptions(listing.as_bytes()).unwrap();
        assert_eq!(keys.len(), 2);
        assert_eq!(
            keys[0].identities,
            ["Zoë: One <one@example.org>", "Two <two@example.org>"]
        );
        assert_eq!(keys[0].signing_subkeys, [SUBKEY]);
        assert_eq!(keys[0].issue, "");
        assert!(keys[1].issue.contains("Revoked"));
    }

    #[test]

    fn accepts_usable_primary_signing_key() {
        let listing = format!(
            "{}uid:u::::::::Autopen Test <autopen@example.test>:\n",
            primary("u", "scSC", "+", PRIMARY)
        );
        assert!(validate_listing(listing.as_bytes(), PRIMARY).is_ok());
    }

    #[test]
    fn accepts_certification_primary_with_signing_subkey() {
        let listing = [
            primary("u", "cSC", "+", PRIMARY),
            subkey("u", "s", "+", SUBKEY),
        ]
        .concat();
        assert!(validate_listing(listing.as_bytes(), PRIMARY).is_ok());
    }

    #[test]
    fn accepts_offline_primary_with_usable_secret_signing_subkey() {
        let listing = [
            primary("u", "cSC", "#", PRIMARY),
            subkey("u", "s", "+", SUBKEY),
        ]
        .concat();
        assert!(validate_listing(listing.as_bytes(), PRIMARY).is_ok());
    }

    #[test]
    fn rejects_stubs_expired_keys_and_keys_without_signing_capability() {
        let stub = primary("u", "scSC", "#", PRIMARY);
        assert!(validate_listing(stub.as_bytes(), PRIMARY).is_err());

        let expired = primary("e", "scSC", "+", PRIMARY);
        assert!(validate_listing(expired.as_bytes(), PRIMARY).is_err());

        let encryption = primary("u", "ecEC", "+", PRIMARY);
        assert!(validate_listing(encryption.as_bytes(), PRIMARY).is_err());
    }

    #[test]
    fn requires_exact_primary_fingerprint() {
        let listing = [
            primary("u", "cSC", "+", PRIMARY),
            subkey("u", "s", "+", SUBKEY),
        ]
        .concat();
        assert!(validate_listing(listing.as_bytes(), SUBKEY).is_err());
    }

    #[test]
    fn ignores_unknown_records_but_rejects_missing_fingerprint() {
        let with_unknown = format!(
            "tru::1:::::::\n{}grp:::::::::opaque:\n",
            primary("u", "scSC", "+", PRIMARY)
        );
        assert!(validate_listing(with_unknown.as_bytes(), PRIMARY).is_ok());
        assert!(parse_listing(primary_line("u", "scSC", "+").as_bytes()).is_err());
    }

    #[test]
    fn accepts_non_utf8_user_ids_but_rejects_non_utf8_key_metadata() {
        let mut listing = primary("u", "scSC", "+", PRIMARY).into_bytes();
        listing.extend_from_slice(b"uid:u::::::::User \xff <user@example.test>:\r\n");
        assert!(validate_listing(&listing, PRIMARY).is_ok());
        listing.extend_from_slice(b"fpr:::::::::\xff:\r\n");
        assert!(parse_listing(&listing).unwrap_err().contains("non-UTF-8"));
    }

    #[test]
    fn selects_exact_primary_from_multiple_bundles_and_rejects_duplicate_matches() {
        let listing = [
            primary("e", "scSC", "+", OTHER_PRIMARY),
            primary("u", "cSC", "#", PRIMARY),
            subkey("u", "s", "+", SUBKEY),
        ]
        .concat();
        assert!(validate_listing(listing.as_bytes(), PRIMARY).is_ok());
        assert!(validate_listing(listing.as_bytes(), OTHER_PRIMARY).is_err());

        let duplicate = format!("{listing}{}", primary("u", "scSC", "+", PRIMARY));
        let error = validate_listing(duplicate.as_bytes(), PRIMARY).unwrap_err();
        assert!(error.contains("multiple secret primary keys match"));
    }

    #[test]
    fn rejects_disabled_and_expired_signing_subkeys() {
        for (validity, capabilities, fingerprint) in
            [("e", "s", EXPIRED_SUBKEY), ("u", "sD", DISABLED_SUBKEY)]
        {
            let listing = [
                primary("u", "cSC", "#", PRIMARY),
                subkey(validity, capabilities, "+", fingerprint),
            ]
            .concat();
            let error = validate_listing(listing.as_bytes(), PRIMARY).unwrap_err();
            assert!(error.contains("no usable secret signing key material"));
        }
    }

    #[test]
    fn rejects_aggregate_signing_without_a_usable_secret_signer() {
        let listing = [
            primary("u", "cSC", "#", PRIMARY),
            subkey("u", "e", "+", SUBKEY),
        ]
        .concat();
        let error = validate_listing(listing.as_bytes(), PRIMARY).unwrap_err();
        assert!(error.contains("no usable secret signing key material"));
    }

    #[test]
    fn rejects_orphan_misordered_and_malformed_fingerprint_records() {
        let valid_primary = primary("u", "scSC", "+", PRIMARY);
        let cases = [
            format!("{}\n{valid_primary}", fingerprint_line(SUBKEY)),
            format!(
                "{}\n{}\n{}\n{}\n",
                primary_line("u", "cSC", "#"),
                subkey_line("u", "s", "+"),
                fingerprint_line(SUBKEY),
                fingerprint_line(PRIMARY)
            ),
            primary("u", "scSC", "+", "not-a-fingerprint"),
            format!("{}\nfpr::::\n", primary_line("u", "scSC", "+")),
            format!("{valid_primary}{}\n", subkey_line("u", "s", "+")),
            format!("{valid_primary}{}\n", fingerprint_line(OTHER_PRIMARY)),
        ];
        for listing in cases {
            assert!(
                parse_listing(listing.as_bytes()).is_err(),
                "malformed fingerprint ordering should fail closed:\n{listing}"
            );
        }
    }

    #[test]
    fn accepts_a_valid_fallback_signer_among_unusable_subkeys() {
        let listing = [
            primary("u", "cSC", "#", PRIMARY),
            subkey("e", "s", "+", EXPIRED_SUBKEY),
            subkey("u", "sD", "+", DISABLED_SUBKEY),
            subkey("u", "s", "#", STUB_SUBKEY),
            subkey("u", "s", "+", FALLBACK_SUBKEY),
        ]
        .concat();
        assert!(validate_listing(listing.as_bytes(), PRIMARY).is_ok());
    }
}
