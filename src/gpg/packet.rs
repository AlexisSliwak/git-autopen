//! Public OpenPGP packet bytes only. The agent returns the signature MPIs.
use super::key::PublicKey;
use crate::crypto::{Sha1, Sha256, Sha512, base64_decode, base64_encode, crc24, ed25519_verify};

pub(super) struct Template {
    pub algorithm: u8,
    pub hash: u8,
    pub fingerprint: [u8; 20],
}

impl Template {
    // Accept just the ordinary GnuPG v4 detached signature. Leave other
    // versions and extra policy, expiration or notation subpackets to GnuPG.
    pub fn from_signature(armor: &[u8]) -> Option<Self> {
        let mut lines = std::str::from_utf8(armor).ok()?.lines();
        lines.find(|line| line.is_empty())?;
        let body: String = lines
            .take_while(|line| !line.starts_with(['=', '-']))
            .collect();
        let packet = base64_decode(&body).ok()?;
        let data = match packet.as_slice() {
            [0x88, n, data @ ..] if data.len() == usize::from(*n) => data,
            [0x89, hi, lo, data @ ..]
                if data.len() == usize::from(u16::from_be_bytes([*hi, *lo])) =>
            {
                data
            }
            _ => return None,
        };
        let [
            4,
            0,
            algorithm @ (1 | 19 | 22),
            hash @ (8 | 10),
            0,
            29,
            22,
            33,
            4,
            rest @ ..,
        ] = data
        else {
            return None;
        };
        let (fingerprint, rest) = rest.split_at_checked(20)?;
        let [5, 2, _, _, _, _, 0, 10, 9, 16, issuer @ ..] = rest else {
            return None;
        };
        if issuer.get(..8)? != &fingerprint[12..] || issuer.len() < 13 {
            return None;
        }
        Some(Self {
            algorithm: *algorithm,
            hash: *hash,
            fingerprint: fingerprint.try_into().ok()?,
        })
    }

    pub fn prepare(&self, payload: &[u8], time: u32) -> Pending {
        let mut header = vec![4, 0, self.algorithm, self.hash, 0, 29, 22, 33, 4];
        header.extend(self.fingerprint);
        header.extend([5, 2]);
        header.extend(time.to_be_bytes());

        let digest = signature_digest(self.hash, payload, &header);
        header.extend([0, 10, 9, 16]);
        header.extend_from_slice(&self.fingerprint[12..]);
        header.extend_from_slice(&digest[..2]);
        Pending {
            header,
            digest,
            algorithm: self.algorithm,
        }
    }
}

fn signature_digest(algorithm: u8, payload: &[u8], header: &[u8]) -> Vec<u8> {
    // RFC 4880 §5.2.4. Hash the payload without copying it into the header.
    let mut trailer = [4, 0xff, 0, 0, 0, 0];
    trailer[2..].copy_from_slice(&(header.len() as u32).to_be_bytes());
    if algorithm == 8 {
        let mut hash = Sha256::new();
        hash.update(payload);
        hash.update(header);
        hash.update(&trailer);
        hash.finalize().to_vec()
    } else {
        let mut hash = Sha512::new();
        hash.update(payload);
        hash.update(header);
        hash.update(&trailer);
        hash.finalize().to_vec()
    }
}

pub(super) struct Pending {
    header: Vec<u8>,
    pub digest: Vec<u8>,
    algorithm: u8,
}

impl Pending {
    pub fn finish(mut self, signature: &[u8]) -> Option<Vec<u8>> {
        append_signature(&mut self.header, self.algorithm, signature)?;
        let len = u16::try_from(self.header.len()).ok()?;
        let mut packet = vec![0x89];
        packet.extend(len.to_be_bytes());
        packet.extend(self.header);
        Some(armor(&packet))
    }
}

fn armor(packet: &[u8]) -> Vec<u8> {
    let mut out = b"-----BEGIN PGP SIGNATURE-----\n\n".to_vec();
    for line in base64_encode(packet, true).as_bytes().chunks(64) {
        out.extend_from_slice(line);
        out.push(b'\n');
    }
    out.push(b'=');
    out.extend(base64_encode(&crc24(packet).to_be_bytes()[1..], true).bytes());
    out.extend_from_slice(b"\n-----END PGP SIGNATURE-----\n");
    out
}

// Canonical S-expression atoms are length-prefixed binary data. Parentheses
// and NULs inside a value are ordinary bytes, never delimiters.
fn component<'a>(input: &mut &'a [u8], prefix: &[u8]) -> Option<&'a [u8]> {
    let rest = input.strip_prefix(prefix)?;
    let colon = rest.iter().position(|b| *b == b':')?;
    let digits = &rest[..colon];
    if digits.first()? == &b'0' || !digits.iter().all(u8::is_ascii_digit) {
        return None;
    }
    let len = std::str::from_utf8(digits).ok()?.parse().ok()?;
    let (value, rest) = rest[colon + 1..].split_at_checked(len)?;
    *input = rest.strip_prefix(b")")?;
    Some(value)
}

fn append_signature(out: &mut Vec<u8>, algorithm: u8, signature: &[u8]) -> Option<()> {
    let rest = signature.strip_prefix(b"(7:sig-val(")?;
    let mut fields = match algorithm {
        1 => rest.strip_prefix(b"3:rsa")?,
        19 => rest.strip_prefix(b"5:ecdsa")?,
        22 => rest.strip_prefix(b"5:eddsa")?,
        _ => return None,
    };
    let mut append = |prefix: &[u8]| {
        let value = component(&mut fields, prefix)?;
        if (algorithm == 22 && value.len() != 32)
            || value.len() > 2048
            || value.iter().all(|b| *b == 0)
        {
            return None;
        }
        mpi(out, value);
        Some(())
    };
    if algorithm != 1 {
        append(b"(1:r")?;
    }
    append(b"(1:s")?;
    (fields == b"))").then_some(())
}

// MPI lengths count significant bits, including for Ed25519's opaque octets.
fn mpi(out: &mut Vec<u8>, value: &[u8]) {
    let first = value.iter().position(|b| *b != 0).unwrap_or(value.len());
    let value = &value[first..];
    let bits = value.len() * 8 - value.first().map_or(0, |b| b.leading_zeros() as usize);
    out.extend((bits as u16).to_be_bytes());
    out.extend_from_slice(value);
}

fn take<'a>(input: &mut &'a [u8], len: usize) -> Option<&'a [u8]> {
    let (bytes, rest) = input.split_at_checked(len)?;
    *input = rest;
    Some(bytes)
}

fn short(input: &mut &[u8]) -> Option<usize> {
    Some(usize::from(u16::from_be_bytes(
        take(input, 2)?.try_into().ok()?,
    )))
}

fn long(input: &mut &[u8]) -> Option<usize> {
    Some(u32::from_be_bytes(take(input, 4)?.try_into().ok()?) as usize)
}

// Partial body lengths are legal for some packets but not signature subpackets.
fn length(input: &mut &[u8], subpacket: bool) -> Option<usize> {
    match take(input, 1)?[0] {
        n @ 0..=191 => Some(usize::from(n)),
        255 => long(input),
        n if n < 224 || subpacket => {
            Some(192 + (usize::from(n) - 192) * 256 + usize::from(take(input, 1)?[0]))
        }
        _ => None,
    }
}

fn packet<'a>(input: &mut &'a [u8]) -> Option<(u8, &'a [u8])> {
    let first = take(input, 1)?[0];
    let (tag, size) = match first {
        0xc0.. => (first & 63, length(input, false)?),
        0x80.. => (
            (first >> 2) & 15,
            match first & 3 {
                0 => usize::from(take(input, 1)?[0]),
                1 => short(input)?,
                2 => long(input)?,
                _ => return None,
            },
        ),
        _ => return None,
    };
    Some((tag, take(input, size)?))
}

pub(super) fn attach_public_keys(keys: &mut [PublicKey], mut data: &[u8]) -> Option<()> {
    let mut saw_primary = false;
    while !data.is_empty() {
        let (tag, body) = packet(&mut data)?;
        if !matches!(tag, 6 | 14) {
            continue;
        }
        if (tag == 6 && saw_primary) || (tag == 14 && !saw_primary) || body.first()? != &4 {
            return None;
        }
        saw_primary = true;
        let mut hash = Sha1::new();
        hash.update(&[0x99]);
        hash.update(&u16::try_from(body.len()).ok()?.to_be_bytes());
        hash.update(body);
        let fingerprint = hash.finalize();
        if tag == 6 && keys.first()?.fingerprint != fingerprint {
            return None;
        }
        let key = keys.iter_mut().find(|key| key.fingerprint == fingerprint)?;
        if !key.valid || !key.signing {
            continue;
        }
        let created = u32::from_be_bytes(body.get(1..5)?.try_into().ok()?);
        if u64::from(created) != key.created {
            return None;
        }
        // Legacy EdDSA, Ed25519 OID, 263-bit MPI including the 0x40 prefix.
        let point = body
            .get(5..)?
            .strip_prefix(&[22, 9, 0x2b, 6, 1, 4, 1, 0xda, 0x47, 0x0f, 1, 1, 7, 0x40])?;
        key.ed25519 = Some(point.try_into().ok()?);
    }
    saw_primary.then_some(())
}

const BEGIN: &str = "-----BEGIN PGP SIGNATURE-----";
const END: &str = "-----END PGP SIGNATURE-----";

fn decode_armor(armor: &[u8]) -> Option<Vec<u8>> {
    let mut lines = std::str::from_utf8(armor).ok()?.lines();
    if lines.next()? != BEGIN || lines.next_back()? != END {
        return None;
    }
    loop {
        let line = lines.next()?;
        if line.is_empty() {
            break;
        }
        let (name, _) = line.split_once(": ")?;
        if name.is_empty() || !name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') {
            return None;
        }
    }
    // Some Git-compatible signatures omit the optional armor checksum.
    let crc = lines.clone().next_back()?.strip_prefix('=');
    if crc.is_some() {
        lines.next_back();
    }
    let mut encoded = String::new();
    for line in lines {
        if line.is_empty() {
            return None;
        }
        encoded.push_str(line);
    }
    if encoded.is_empty() || encoded.len() % 4 != 0 {
        return None;
    }
    let bytes = base64_decode(&encoded).ok()?;
    if let Some(crc) = crc {
        if crc.len() != 4 || base64_decode(crc).ok()? != crc24(&bytes).to_be_bytes()[1..] {
            return None;
        }
    }
    Some(bytes)
}

#[derive(Default)]
struct SignatureInfo<'a> {
    created: Option<u64>,
    lifetime: Option<u64>,
    issuer: Option<&'a [u8]>,
    fingerprint: Option<&'a [u8]>,
}

impl<'a> SignatureInfo<'a> {
    fn parse(&mut self, input: &mut &'a [u8], hashed: bool) -> Option<()> {
        let size = short(input)?;
        let mut data = take(input, size)?;
        while !data.is_empty() {
            let size = length(&mut data, true)?;
            let (&kind, value) = take(&mut data, size)?.split_first()?;
            match kind & 127 {
                2 | 3 => {
                    let slot = if kind & 127 == 2 {
                        &mut self.created
                    } else {
                        &mut self.lifetime
                    };
                    if !hashed || slot.is_some() {
                        return None;
                    }
                    *slot = Some(u64::from(u32::from_be_bytes(value.try_into().ok()?)));
                }
                16 => {
                    if value.len() != 8 || self.issuer.replace(value).is_some() {
                        return None;
                    }
                }
                33 => {
                    if value.len() != 21
                        || value[0] != 4
                        || self.fingerprint.replace(&value[1..]).is_some()
                    {
                        return None;
                    }
                }
                _ if kind & 128 != 0 => return None,
                _ => {}
            }
        }
        Some(())
    }
}

fn read_mpi(input: &mut &[u8], out: &mut [u8]) -> Option<()> {
    let bits = short(input)?;
    if !(1..=256).contains(&bits) {
        return None;
    }
    let bytes = take(input, bits.div_ceil(8))?;
    if bytes.len() * 8 - bytes[0].leading_zeros() as usize != bits {
        return None;
    }
    out[32 - bytes.len()..].copy_from_slice(bytes);
    Some(())
}

// None delegates unfamiliar packets, policy and clock decisions to Git/GnuPG.
pub(super) fn verify<'a>(
    load_keys: impl FnOnce() -> Option<&'a [PublicKey]>,
    armor: &[u8],
    payload: &[u8],
    now: u64,
) -> Option<bool> {
    let Some(bytes) = decode_armor(armor) else {
        return Some(false);
    };
    let mut packets = bytes.as_slice();
    let (tag, body) = packet(&mut packets)?;
    let [4, 0, 22, hash @ (8 | 10), tail @ ..] = body else {
        return None;
    };
    let mut rest = tail;
    if tag != 2 || !packets.is_empty() {
        return None;
    }
    let mut info = SignatureInfo::default();
    info.parse(&mut rest, true)?;
    let header = &body[..body.len() - rest.len()];
    info.parse(&mut rest, false)?;
    let created = info.created?;
    if created > now || info.lifetime.is_some_and(|n| n != 0 && created + n <= now) {
        return None;
    }
    let keys = load_keys()?;
    let primary = keys.first()?;
    if !primary.valid {
        return Some(false);
    }
    let key = if let Some(fingerprint) = info.fingerprint {
        if info.issuer.is_some_and(|id| id != &fingerprint[12..]) {
            return None;
        }
        let Some(key) = keys.iter().find(|k| k.fingerprint == fingerprint) else {
            return Some(false);
        };
        key
    } else {
        let id = info.issuer?;
        let mut candidates = keys.iter().filter(|k| &k.fingerprint[12..] == id);
        let key = candidates.next()?;
        if candidates.next().is_some() {
            return None;
        }
        key
    };
    if !key.valid {
        return Some(false);
    }
    if [primary, key]
        .iter()
        .any(|k| created < k.created || k.expires.is_some_and(|end| now >= end))
    {
        return None;
    }
    let public = key.ed25519.as_ref()?;
    let digest = signature_digest(*hash, payload, header);
    if take(&mut rest, 2)? != &digest[..2] {
        return Some(false);
    }
    let mut signature = [0; 64];
    if read_mpi(&mut rest, &mut signature[..32]).is_none()
        || read_mpi(&mut rest, &mut signature[32..]).is_none()
        || !rest.is_empty()
    {
        return Some(false);
    }
    Some(ed25519_verify(public, &digest, &signature))
}

#[cfg(test)]
mod tests {
    use super::*;

    // GnuPG 2.4 detached binary signature over "message" from a disposable key.
    const SIGNATURE: &[u8] = b"-----BEGIN PGP SIGNATURE-----\n\niHUEABYKAB0WIQSGUF5BJzh5uEXE9oiONLrdcalbaQUCay9BTAAKCRCONLrdcalb\naaOaAQDs2P2Mm4iQ0mdttgKfYY05+gKXTtFR9/yf7aosYUndOwEAwUTZIt7N/Wq1\nOMHmI6aAKGHyI65QT0xAKef5sSlqtQI=\n=tP7l\n-----END PGP SIGNATURE-----\n";
    const TIME: u64 = 1798259020;
    fn fixture() -> Vec<PublicKey> {
        let primary = "86505E41273879B845C4F6888E34BADD71A95B69";
        let listing = format!(
            "pub:u:255:22:8E34BADD71A95B69:{TIME}:1798345420::u:::scSC:::::ed25519:::0:\nfpr:::::::::{primary}:\n"
        );
        let mut keys = super::super::key::public_keys(listing.as_bytes(), primary).unwrap();
        let mut export = base64_decode(
            "mDMEay9BTBYJKwYBBAHaRw8BAQdArdYCoPUcHnJF3+8/z20wg97tjyiBkT9E3EMLop5ZpSs=",
        )
        .unwrap();
        export[52] ^= 1;
        assert!(attach_public_keys(&mut keys, &export).is_none());
        export[52] ^= 1;
        attach_public_keys(&mut keys, &export).unwrap();
        keys
    }

    #[test]
    fn verifies_only_the_listed_key_and_signed_bytes_in_their_time_window() {
        let mut keys = fixture();
        assert_eq!(
            verify(|| Some(&keys), SIGNATURE, b"message", TIME),
            Some(true)
        );
        assert_eq!(
            verify(|| Some(&keys), SIGNATURE, b"changed", TIME),
            Some(false)
        );
        assert_eq!(
            verify(|| Some(&keys), SIGNATURE, b"message", TIME - 1),
            None
        );
        assert_eq!(
            verify(|| Some(&keys), SIGNATURE, b"message", TIME + 86400),
            None
        );
        keys[0].created += 1;
        assert_eq!(verify(|| Some(&keys), SIGNATURE, b"message", TIME), None);
        keys[0].created -= 1;
        keys[0].valid = false;
        assert_eq!(
            verify(|| Some(&keys), SIGNATURE, b"message", TIME),
            Some(false)
        );
        keys[0].valid = true;
        keys[0].fingerprint[0] ^= 1;
        assert_eq!(
            verify(|| Some(&keys), SIGNATURE, b"message", TIME),
            Some(false)
        );
    }

    #[test]
    fn checks_armor_packet_boundaries_and_critical_subpackets() {
        let keys = fixture();
        let check = |bytes: &[u8]| verify(|| Some(&keys), bytes, b"message", TIME);
        let raw = decode_armor(SIGNATURE).unwrap();
        for i in 0..SIGNATURE.len() - 1 {
            assert_ne!(check(&SIGNATURE[..i]), Some(true));
        }
        let no_crc = std::str::from_utf8(SIGNATURE)
            .unwrap()
            .replace("=tP7l\n", "");
        assert_eq!(check(no_crc.as_bytes()), Some(true));
        assert_eq!(
            verify(|| Some(&keys), no_crc.as_bytes(), b"changed", TIME),
            Some(false)
        );
        let mut bad_crc = SIGNATURE.to_vec();
        let crc = bad_crc.windows(5).position(|v| v == b"=tP7l").unwrap();
        bad_crc[crc + 1] = b'A';
        assert_eq!(check(&bad_crc), Some(false));
        assert_eq!(check(&armor(&raw.repeat(2))), None);
        for (offset, value) in [
            (2, 5),
            (3, 1),
            (4, 1),
            (5, 9),
            (9, 0x80 | 20),
            (32, 5),
            (40, 0x80 | 20),
            (41, 0),
        ] {
            let mut changed = raw.clone();
            changed[offset] = value;
            assert_eq!(check(&armor(&changed)), None, "offset {offset}");
        }
        let mut expired = raw.clone();
        expired[1] += 6;
        expired[7] += 6;
        expired.splice(37..37, [5, 3, 0, 0, 0, 1]);
        assert_eq!(
            verify(|| Some(&keys), &armor(&expired), b"message", TIME + 1),
            None
        );
        let mut trailing = raw.clone();
        trailing[1] += 1;
        trailing.push(0);
        assert_eq!(check(&armor(&trailing)), Some(false));
        let mut signature = raw;
        *signature.last_mut().unwrap() ^= 1;
        assert_eq!(check(&armor(&signature)), Some(false));
    }

    #[test]
    fn mpi_reader_restores_leading_zero_octets_and_rejects_invalid_widths() {
        let mut out = [0; 32];
        read_mpi(&mut &b"\0\x09\x01\x80"[..], &mut out).unwrap();
        assert_eq!(out[..30], [0; 30]);
        assert_eq!(out[30..], [1, 128]);
        for bad in [&b"\0\0"[..], b"\x01\x01", b"\0\x08\x01", b"\0\x09\x01"] {
            assert!(read_mpi(&mut &bad[..], &mut out).is_none());
        }
    }

    #[test]
    fn mpi_counts_significant_bits() {
        for (value, expected) in [
            (&[][..], &[0, 0][..]),
            (&[0, 0], &[0, 0]),
            (&[0, 0, 1], &[0, 1, 1]),
            (&[0, 128], &[0, 8, 128]),
            (&[0, 1, 0], &[0, 9, 1, 0]),
            (&[255, 254], &[0, 16, 255, 254]),
        ] {
            let mut out = vec![];
            mpi(&mut out, value);
            assert_eq!(out, expected);
        }
    }

    #[test]
    fn agent_components_are_binary_and_algorithm_specific() {
        let mut out = vec![];
        append_signature(&mut out, 1, b"(7:sig-val(3:rsa(1:s3:\0\x80))))").unwrap();
        assert_eq!(out, [0, 16, 128, b')']);
        out.clear();
        append_signature(
            &mut out,
            19,
            b"(7:sig-val(5:ecdsa(1:r1:\x01)(1:s2:\x00\x02)))",
        )
        .unwrap();
        assert_eq!(out, [0, 1, 1, 0, 2, 2]);
        out.clear();
        let mut ed = b"(7:sig-val(5:eddsa(1:r32:".to_vec();
        ed.extend([0; 31]);
        ed.extend(b"\x01)(1:s32:");
        ed.extend([0; 30]);
        ed.extend(b"\x80\0)))");
        append_signature(&mut out, 22, &ed).unwrap();
        assert_eq!(out, [0, 1, 1, 0, 16, 128, 0]);
        for i in 0..ed.len() {
            assert!(append_signature(&mut vec![], 22, &ed[..i]).is_none());
        }
        for bad in [
            &b"(7:sig-val(3:rsa(1:r1:a)))"[..],
            b"(7:sig-val(3:rsa(1:s01:a)))",
            b"(7:sig-val(3:rsa(1:s9999999999999999999999999:a)))",
            b"(7:sig-val(3:rsa(1:s1:\0)))",
            b"(7:sig-val(3:rsa(1:s1:a)))x",
            b"(7:sig-val(3:rsa(1:s1:a)(1:s1:b)))",
            &ed,
        ] {
            assert!(append_signature(&mut vec![], 1, bad).is_none());
        }
    }

    #[test]
    fn binary_v4_packet_has_the_expected_digest_issuer_and_crc() {
        let template = Template {
            algorithm: 1,
            hash: 8,
            fingerprint: std::array::from_fn(|i| i as u8),
        };
        let pending = template.prepare(b"abc", 0x01020304);
        assert_eq!(
            crate::crypto::hex(&pending.digest),
            "ef4e7d86a3bf2b4a17d3143f91536f6dabfa4cb7f38d0a4fd378a6a5fda99f64"
        );
        let result = pending.finish(b"(7:sig-val(3:rsa(1:s1:\x03)))").unwrap();
        assert_eq!(
            Template::from_signature(&result).unwrap().fingerprint,
            template.fingerprint
        );
        let text = std::str::from_utf8(&result).unwrap();
        let lines: Vec<_> = text.lines().collect();
        assert_eq!(lines[2].len(), 64);
        let mut bytes = base64_decode(&lines[2..4].concat()).unwrap();
        assert_eq!(&bytes[..9], &[0x89, 0, 52, 4, 0, 1, 8, 0, 29]);
        assert_eq!(
            &bytes[38..],
            &[
                0, 10, 9, 16, 12, 13, 14, 15, 16, 17, 18, 19, 0xef, 0x4e, 0, 2, 3
            ]
        );
        for i in [3, 4, 5, 6, 8, 10, 11, 33, 40, 42] {
            bytes[i] ^= 0x80;
            assert!(Template::from_signature(&armor(&bytes)).is_none());
            bytes[i] ^= 0x80;
        }
        assert_eq!(
            armor(b"123456789"),
            b"-----BEGIN PGP SIGNATURE-----\n\nMTIzNDU2Nzg5\n=Ic8C\n-----END PGP SIGNATURE-----\n"
        );
    }
}
