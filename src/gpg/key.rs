//! Parse GnuPG key metadata without process or filesystem access.

use crate::crypto::{PreparedEcdsaKey, PreparedEd25519Key, PreparedRsaKey};
use crate::profile::normalize_fingerprint;

#[derive(Debug)]
struct KeyRecord {
    valid: bool,
    secret_available: bool,
    signing: bool,
    aggregate_signing: bool,
    fingerprint: Option<String>,
    algorithm: Option<u8>,
    curve: String,
    grip: Option<String>,
    agent_available: bool,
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
    signing_bundle(listing, requested).map(drop)
}

fn signing_bundle(listing: &[u8], requested: &str) -> Result<KeyBundle, String> {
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
    Ok(bundle)
}

pub(super) fn signing_grip(
    listing: &[u8],
    primary: &str,
    signer: &str,
    algorithm: u8,
    hash: u8,
) -> Option<String> {
    let bundle = signing_bundle(listing, primary).ok()?;
    let mut matches = std::iter::once(bundle.primary)
        .chain(bundle.subkeys)
        .filter(|key| key.fingerprint.as_deref() == Some(signer));
    let key = matches.next()?;
    if matches.next().is_some()
        || !key.valid
        || !key.signing
        || !key.agent_available
        || key.algorithm != Some(algorithm)
    {
        return None;
    }
    match (algorithm, key.curve.as_str(), hash) {
        (1, _, 8..=10)
        | (22, "ed25519", 8 | 10)
        | (19, "nistp256" | "secp256k1", 8 | 10)
        | (19, "nistp384", 9 | 10)
        | (19, "nistp521", 10) => key.grip,
        _ => None,
    }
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
            b"grp" => {
                if let Some(bundle) = bundles.last_mut() {
                    let key = bundle.subkeys.last_mut().unwrap_or(&mut bundle.primary);
                    let grip = fields()?.nth(8).unwrap_or_default();
                    if key.fingerprint.is_none()
                        || key.grip.is_some()
                        || grip.len() != 40
                        || !grip.bytes().all(|b| b.is_ascii_hexdigit())
                    {
                        key.agent_available = false;
                    } else {
                        key.grip = Some(grip.to_owned());
                    }
                }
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
    let algorithm = fields.nth(1).and_then(|algo| algo.parse().ok());
    let capabilities = fields.nth(7).unwrap_or_default();
    let secret_marker = fields.nth(2).unwrap_or_default();
    let curve = fields.nth(1).unwrap_or_default().to_owned();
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
        algorithm,
        curve,
        grip: None,
        // Agent signing needs positive evidence of local material or a card serial.
        agent_available: secret_marker == "+"
            || (!secret_marker.is_empty() && secret_marker.bytes().all(|b| b.is_ascii_hexdigit())),
    }
}

/// Prepared public material from an export that matched the listed fingerprint.
#[derive(Debug)]
pub(super) enum PublicKeyMaterial {
    /// `None` is a noncanonical or small-order point. No signature can match.
    Ed25519(Option<PreparedEd25519Key>),
    Rsa(PreparedRsaKey),
    Ecdsa(PreparedEcdsaKey),
}

pub(super) struct PublicKey {
    pub fingerprint: [u8; 20],
    pub created: u64,
    pub expires: Option<u64>,
    pub valid: bool,
    pub signing: bool,
    /// `None` leaves this key's signatures to GnuPG.
    pub material: Option<PublicKeyMaterial>,
}

// Require an unambiguous v4 certificate. Never interpret public records as
// evidence of secret key availability in the setup or signing paths.
pub(super) fn public_keys(listing: &[u8], primary: &str) -> Option<Vec<PublicKey>> {
    let mut keys = Vec::new();
    let mut pending = None;
    for line in listing.split(|&b| b == b'\n') {
        let mut fields = line
            .strip_suffix(b"\r")
            .unwrap_or(line)
            .split(|&b| b == b':');
        match fields.next()? {
            tag @ (b"pub" | b"sub") => {
                if pending.is_some() || (tag == b"pub") != keys.is_empty() {
                    return None;
                }
                let text = std::str::from_utf8(line).ok()?;
                let record = parse_key_record(text.split_once(':')?.1.split(':'));
                let created = std::str::from_utf8(fields.nth(4)?)
                    .ok()?
                    .parse::<u64>()
                    .ok()?;
                let expires = match fields.next()? {
                    b"" | b"0" => None,
                    value => Some(std::str::from_utf8(value).ok()?.parse::<u64>().ok()?),
                };
                pending = Some(PublicKey {
                    fingerprint: [0; 20],
                    created,
                    expires,
                    valid: record.valid
                        && (tag == b"sub" || record.aggregate_signing || record.signing),
                    signing: record.signing && matches!(record.algorithm, Some(1 | 19 | 22)),
                    material: None,
                });
            }
            b"fpr" => {
                let mut key = pending.take()?;
                let hex = std::str::from_utf8(fields.nth(8)?).ok()?;
                if hex.len() != 40 || (keys.is_empty() && !hex.eq_ignore_ascii_case(primary)) {
                    return None;
                }
                key.fingerprint = crate::profile::decode_hex(hex, "fingerprint")
                    .ok()?
                    .try_into()
                    .ok()?;
                if keys
                    .iter()
                    .any(|other: &PublicKey| other.fingerprint == key.fingerprint)
                {
                    return None;
                }
                keys.push(key);
            }
            _ => {}
        }
    }
    (pending.is_none() && !keys.is_empty()).then_some(keys)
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

    #[test]
    fn public_listing_requires_exact_primary_and_usable_signing_records() {
        let listing = format!(
            "pub:u:255:22:KEY:100:200::u:::cS:\nfpr:::::::::{PRIMARY}:\nsub:u:255:22:SUB:120::::::s:\nfpr:::::::::{SUBKEY}:\n"
        );
        let keys = public_keys(listing.as_bytes(), PRIMARY).unwrap();
        assert!(keys[0].valid && !keys[0].signing);
        assert!(keys[1].valid && keys[1].signing);
        assert_eq!((keys[0].created, keys[0].expires), (100, Some(200)));
        assert_eq!((keys[1].created, keys[1].expires), (120, None));
        assert!(public_keys(listing.as_bytes(), SUBKEY).is_none());
        for malformed in [
            listing.repeat(2),
            listing.replace("120", "bad"),
            listing.replace(SUBKEY, PRIMARY),
            listing.replace("200", "-1"),
        ] {
            assert!(public_keys(malformed.as_bytes(), PRIMARY).is_none());
        }
        for bad in ["i", "r", "e", "d"] {
            let changed = listing.replace(":u:255", &format!(":{bad}:255"));
            assert!(
                public_keys(changed.as_bytes(), PRIMARY)
                    .unwrap()
                    .iter()
                    .all(|key| !key.valid)
            );
        }
        for bad in ["c", "scSD"] {
            let changed = listing.replace("cS", bad);
            assert!(!public_keys(changed.as_bytes(), PRIMARY).unwrap()[0].valid);
        }
    }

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
    fn grip_is_bound_to_the_exact_usable_signer_under_the_selected_primary() {
        let grip = format!("grp:::::::::{FALLBACK_SUBKEY}:\n");
        let primary = primary("u", "scSC", "+", PRIMARY);
        let lookup = |text: &str| signing_grip(text.as_bytes(), PRIMARY, SUBKEY, 22, 10);
        for marker in ["+", "D276000124010000"] {
            let good = format!("{primary}{}{grip}", subkey("u", "s", marker, SUBKEY));
            assert_eq!(lookup(&good).as_deref(), Some(FALLBACK_SUBKEY));
            assert!(signing_grip(good.as_bytes(), PRIMARY, SUBKEY, 1, 10).is_none());
            assert!(signing_grip(good.as_bytes(), PRIMARY, SUBKEY, 22, 9).is_none());
            assert!(signing_grip(good.as_bytes(), PRIMARY, SUBKEY, 22, 11).is_none());
            assert!(lookup(&format!("{good}{grip}")).is_none());
            assert!(lookup(&good.replace(FALLBACK_SUBKEY, "not-hex")).is_none());
            assert!(lookup(&good.replace(PRIMARY, OTHER_PRIMARY)).is_none());
        }
        for (v, c, m) in [
            ("r", "s", "+"),
            ("u", "sD", "+"),
            ("e", "s", "+"),
            ("u", "e", "+"),
            ("u", "s", "#"),
            ("u", "s", ""),
        ] {
            assert!(lookup(&format!("{primary}{}{grip}", subkey(v, c, m, SUBKEY))).is_none());
        }
    }

    #[test]
    fn agent_reuse_is_limited_to_hashes_that_fit_the_key() {
        for (algorithm, curve, hashes) in [
            (1, "", &[8, 9, 10][..]),
            (22, "ed25519", &[8, 10]),
            (19, "nistp256", &[8, 10]),
            (19, "secp256k1", &[8, 10]),
            (19, "nistp384", &[9, 10]),
            (19, "nistp521", &[10]),
            (19, "brainpoolP256r1", &[]),
            (22, "ed448", &[]),
            (17, "", &[]),
        ] {
            let listing = format!(
                "sec:u:255:{algorithm}:KEY:0:0::u:::scSC:::+::{curve}::0:\nfpr:::::::::{PRIMARY}:\ngrp:::::::::{FALLBACK_SUBKEY}:\n"
            );
            for hash in [1, 2, 8, 9, 10, 11] {
                let grip = signing_grip(listing.as_bytes(), PRIMARY, PRIMARY, algorithm, hash);
                assert_eq!(
                    grip.is_some(),
                    hashes.contains(&hash),
                    "{algorithm} {curve} {hash}"
                );
            }
        }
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
