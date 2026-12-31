//! Public OpenPGP packet bytes only. The agent returns the signature MPIs.
use super::key::{PublicKey, PublicKeyMaterial};
use crate::crypto::{
    Curve, PreparedEcdsaKey, PreparedEd25519Key, PreparedRsaKey, RsaHash, Sha1, Sha256, Sha384,
    Sha512, base64_decode, base64_encode, crc24,
};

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
            hash @ 8..=10,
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
    macro_rules! digest {
        ($hash:ident) => {{
            let mut hash = $hash::new();
            hash.update(payload);
            hash.update(header);
            hash.update(&trailer);
            hash.finalize().to_vec()
        }};
    }
    // Callers accept only the SHA-2 identifiers 8, 9 and 10.
    match algorithm {
        8 => digest!(Sha256),
        9 => digest!(Sha384),
        _ => digest!(Sha512),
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
        // An unfamiliar algorithm, curve or size leaves only this key to GnuPG.
        key.material = public_material(body.get(5..)?);
    }
    saw_primary.then_some(())
}

fn public_material(body: &[u8]) -> Option<PublicKeyMaterial> {
    let (&algorithm, mut rest) = body.split_first()?;
    if algorithm == 1 {
        let modulus = mpi_bytes(&mut rest, MAX_MPI_BITS)?;
        let exponent = mpi_bytes(&mut rest, MAX_MPI_BITS)?;
        if !rest.is_empty() {
            return None;
        }
        return PreparedRsaKey::new(modulus, exponent).map(PublicKeyMaterial::Rsa);
    }
    let size = usize::from(take(&mut rest, 1)?[0]);
    let curve = take(&mut rest, size)?;
    // The nonzero format prefix fixes the MPI width, so leading zero bytes of
    // a coordinate are never stripped.
    let point = mpi_bytes(&mut rest, MAX_MPI_BITS)?;
    if !rest.is_empty() {
        return None;
    }
    match (algorithm, curve) {
        // Legacy EdDSA with the Ed25519 OID and a 0x40 prefix.
        (22, [0x2b, 6, 1, 4, 1, 0xda, 0x47, 0x0f, 1]) => {
            let point = point.strip_prefix(&[0x40])?.try_into().ok()?;
            Some(PublicKeyMaterial::Ed25519(PreparedEd25519Key::new(point)))
        }
        (19, _) => {
            let curve = match curve {
                [0x2a, 0x86, 0x48, 0xce, 0x3d, 3, 1, 7] => Curve::P256,
                [0x2b, 0x81, 4, 0, 0x22] => Curve::P384,
                [0x2b, 0x81, 4, 0, 0x23] => Curve::P521,
                _ => return None,
            };
            PreparedEcdsaKey::new(curve, point).map(PublicKeyMaterial::Ecdsa)
        }
        _ => None,
    }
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

const MAX_MPI_BITS: usize = 8192;

// Read the significant bytes of a positive MPI with an exact bit length.
fn mpi_bytes<'a>(input: &mut &'a [u8], max_bits: usize) -> Option<&'a [u8]> {
    let bits = short(input)?;
    if !(1..=max_bits).contains(&bits) {
        return None;
    }
    let bytes = take(input, bits.div_ceil(8))?;
    (bytes.len() * 8 - bytes[0].leading_zeros() as usize == bits).then_some(bytes)
}

fn read_mpi(input: &mut &[u8], out: &mut [u8; 32]) -> Option<()> {
    let bytes = mpi_bytes(input, 256)?;
    out[32 - bytes.len()..].copy_from_slice(bytes);
    Some(())
}

fn verify_ed25519(key: Option<&PreparedEd25519Key>, digest: &[u8], mut values: &[u8]) -> bool {
    let (mut r, mut s) = ([0; 32], [0; 32]);
    if read_mpi(&mut values, &mut r).is_none()
        || read_mpi(&mut values, &mut s).is_none()
        || !values.is_empty()
    {
        return false;
    }
    let mut signature = [0; 64];
    signature[..32].copy_from_slice(&r);
    signature[32..].copy_from_slice(&s);
    key.is_some_and(|key| key.verify(digest, &signature))
}

// GnuPG refuses digests shorter than the curve order. SHA-512 is the longest
// digest it can offer P-521.
fn ecdsa_accepts(curve: Curve, digest: &[u8]) -> bool {
    digest.len() >= curve.coordinate_bytes().min(64)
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
    let [4, 0, algorithm @ (1 | 19 | 22), hash @ 8..=10, tail @ ..] = body else {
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
    // Unsupported combinations and unusual RSA or ECDSA framing stay with
    // GnuPG, which has always decided them.
    let material = key.material.as_ref()?;
    let digest = signature_digest(*hash, payload, header);
    let prefix_matches = take(&mut rest, 2)? == &digest[..2];
    match (algorithm, material) {
        (22, PublicKeyMaterial::Ed25519(key)) if *hash != 9 => {
            Some(prefix_matches && verify_ed25519(key.as_ref(), &digest, rest))
        }
        (1, PublicKeyMaterial::Rsa(key)) => {
            let s = mpi_bytes(&mut rest, MAX_MPI_BITS)?;
            if !rest.is_empty() {
                return None;
            }
            let hash = match hash {
                8 => RsaHash::Sha256,
                9 => RsaHash::Sha384,
                _ => RsaHash::Sha512,
            };
            Some(prefix_matches && key.verify_pkcs1v15(hash, &digest, s))
        }
        (19, PublicKeyMaterial::Ecdsa(key)) => {
            let r = mpi_bytes(&mut rest, MAX_MPI_BITS)?;
            let s = mpi_bytes(&mut rest, MAX_MPI_BITS)?;
            if !rest.is_empty() || !ecdsa_accepts(key.curve(), &digest) {
                return None;
            }
            Some(prefix_matches && key.verify(&digest, r, s))
        }
        _ => None,
    }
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

    struct Vector {
        name: &'static str,
        keys: Vec<PublicKey>,
        export: Vec<u8>,
        // Digest and signing algorithm IDs with the binary packet.
        signatures: Vec<(u8, u8, Vec<u8>)>,
    }

    fn vectors() -> Vec<Vector> {
        let mut vectors: Vec<Vector> = Vec::new();
        let mut name = "";
        let mut listing = String::new();
        for line in include_str!("vectors.txt").lines() {
            let Some((kind, value)) = line.split_once(' ') else {
                continue;
            };
            match kind {
                "#" => name = value,
                "list" => {
                    listing.push_str(value);
                    listing.push('\n');
                }
                "export" => {
                    let primary = listing.lines().nth(1).unwrap();
                    let primary = primary.rsplit(':').nth(1).unwrap();
                    vectors.push(Vector {
                        name,
                        keys: super::super::key::public_keys(listing.as_bytes(), primary).unwrap(),
                        export: base64_decode(value).unwrap(),
                        signatures: Vec::new(),
                    });
                    listing.clear();
                }
                _ => {
                    let (algorithm, packet) = value.split_once(' ').unwrap();
                    vectors.last_mut().unwrap().signatures.push((
                        kind.parse().unwrap(),
                        algorithm.parse().unwrap(),
                        base64_decode(packet).unwrap(),
                    ));
                }
            }
        }
        for vector in &mut vectors {
            attach_public_keys(&mut vector.keys, &vector.export).unwrap();
        }
        vectors
    }

    fn check(vector: &Vector, packet: &[u8], payload: &[u8]) -> Option<bool> {
        verify(
            || Some(&vector.keys),
            &armor(packet),
            payload,
            TIME + 200_000,
        )
    }

    #[test]
    fn verifies_gnupg_rsa_and_ecdsa_signatures_with_every_supported_digest() {
        let vectors = vectors();
        assert_eq!(vectors.len(), 5);
        for (index, vector) in vectors[..4].iter().enumerate() {
            let name = vector.name;
            for (hash, algorithm, packet) in &vector.signatures {
                // SHA-224 stays with GnuPG.
                let known = *hash != 11;
                let body = if packet[0] == 0x88 { 2 } else { 3 };
                assert_eq!(packet[body + 2..body + 4], [*algorithm, *hash]);
                assert_eq!(
                    check(vector, packet, b"message"),
                    known.then_some(true),
                    "{name} {hash}"
                );
                assert_eq!(
                    check(vector, packet, b"changed"),
                    known.then_some(false),
                    "{name} {hash}"
                );
                for (other, vector) in vectors.iter().enumerate() {
                    if other != index {
                        let expected = known.then_some(false);
                        assert_eq!(check(vector, packet, b"message"), expected);
                    }
                }
                // No changed bit that the signature covers may verify. The
                // unhashed issuer hint is outside the signature.
                let end = decode_info(packet);
                let unhashed = end - 12..end;
                for bit in (0..packet.len() * 8).step_by(13) {
                    if unhashed.contains(&(bit / 8)) {
                        continue;
                    }
                    let mut bad = packet.clone();
                    bad[bit / 8] ^= 1 << (bit % 8);
                    assert_ne!(check(vector, &bad, b"message"), Some(true), "{name} {bit}");
                }
            }
        }
        assert_eq!(
            vectors
                .iter()
                .map(|vector| vector.signatures.len())
                .collect::<Vec<_>>(),
            [4, 3, 2, 1, 3]
        );
    }

    #[test]
    fn an_unsupported_signing_subkey_does_not_affect_its_siblings() {
        let vectors = vectors();
        let mixed = &vectors[4];
        let usable: Vec<_> = mixed
            .keys
            .iter()
            .map(|key| (key.valid, key.signing, key.material.is_some()))
            .collect();
        assert_eq!(
            usable,
            [
                (true, false, false), // Certification only, but valid.
                (true, true, false),  // secp256k1
                (true, true, false),  // brainpoolP256r1
                (true, true, true),   // RSA
                (true, false, false), // Curve25519 encryption
            ]
        );
        for (_, algorithm, packet) in &mixed.signatures {
            let known = *algorithm == 1;
            for (payload, valid) in [(b"message", true), (b"changed", false)] {
                assert_eq!(
                    check(mixed, packet, payload),
                    known.then_some(valid),
                    "{algorithm}"
                );
            }
        }
    }

    #[test]
    fn only_the_strict_rsa_and_ecdsa_framing_is_decided_here() {
        for vector in &vectors()[..4] {
            for (hash, algorithm, packet) in &vector.signatures {
                if *hash == 11 {
                    continue;
                }
                let info = decode_info(packet);
                let (head, values) = packet.split_at(info);
                let reframe = |values: &[u8]| {
                    let body = [&head[head.len() - info_len(packet)..], values].concat();
                    let mut out = vec![0x89];
                    out.extend((body.len() as u16).to_be_bytes());
                    out.extend(body);
                    out
                };
                assert_eq!(check(vector, &reframe(values), b"message"), Some(true));
                let mut prefix = values.to_vec();
                prefix[0] ^= 1;
                assert_eq!(check(vector, &reframe(&prefix), b"message"), Some(false));
                // Trailing data, missing values and wrong bit counts.
                let mut width = values.to_vec();
                width[3] ^= 0x80;
                for bad in [
                    [values, &[0]].concat(),
                    values[..values.len() - 1].to_vec(),
                    values[..2].to_vec(),
                    values[..1].to_vec(),
                    width,
                    [&values[..2], &[0, 0]].concat(),
                ] {
                    assert_eq!(check(vector, &reframe(&bad), b"message"), None);
                }
                if *algorithm == 19 {
                    // Zero has no MPI with a nonzero bit count, so use one.
                    let one = [&values[..2], &[0, 1, 1, 0, 1, 1]].concat();
                    assert_eq!(check(vector, &reframe(&one), b"message"), Some(false));
                }
            }
        }
    }

    // Length of the packet body before the two digest bytes.
    fn info_len(packet: &[u8]) -> usize {
        let body = if packet[0] == 0x88 {
            &packet[2..]
        } else {
            &packet[3..]
        };
        let hashed = 6 + usize::from(u16::from_be_bytes([body[4], body[5]]));
        hashed + 2 + usize::from(u16::from_be_bytes([body[hashed], body[hashed + 1]]))
    }

    fn decode_info(packet: &[u8]) -> usize {
        info_len(packet) + if packet[0] == 0x88 { 2 } else { 3 }
    }

    #[test]
    fn a_digest_too_short_for_the_curve_is_left_to_gnupg() {
        for (curve, accepted) in [
            (Curve::P256, [true, true, true]),
            (Curve::P384, [false, true, true]),
            (Curve::P521, [false, false, true]),
        ] {
            assert_eq!(
                [32, 48, 64].map(|n| ecdsa_accepts(curve, &vec![0; n])),
                accepted
            );
        }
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
