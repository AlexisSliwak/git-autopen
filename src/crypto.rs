//! Byte primitives for Git objects and public signature data. No key material
//! or signing operations belong here.

macro_rules! hasher {
    ($name:ident, $hash:ident, $word:ty, $init:expr, $words:literal, $block:literal, $length:ty, $out:literal, $compress:ident) => {
        #[derive(Clone)]
        pub(crate) struct $name {
            state: [$word; $words],
            buffer: [u8; $block],
            bytes: $length,
        }

        impl $name {
            pub(crate) fn new() -> Self {
                Self {
                    state: $init,
                    buffer: [0; $block],
                    bytes: 0,
                }
            }

            pub(crate) fn update(&mut self, mut data: &[u8]) {
                let used = self.bytes as usize % $block;
                self.bytes = self.bytes.wrapping_add(data.len() as $length);
                if used != 0 {
                    let n = data.len().min($block - used);
                    self.buffer[used..used + n].copy_from_slice(&data[..n]);
                    if used + n < $block {
                        return;
                    }
                    $compress(&mut self.state, &self.buffer);
                    data = &data[n..];
                }
                let mut chunks = data.chunks_exact($block);
                for block in &mut chunks {
                    $compress(&mut self.state, block);
                }
                let tail = chunks.remainder();
                self.buffer[..tail.len()].copy_from_slice(tail);
            }

            pub(crate) fn finalize(mut self) -> [u8; $out] {
                let bits = self.bytes.wrapping_mul(8).to_be_bytes();
                let used = self.bytes as usize % $block;
                let end = $block - bits.len();
                self.buffer[used] = 0x80;
                self.buffer[used + 1..].fill(0);
                if used >= end {
                    $compress(&mut self.state, &self.buffer);
                    self.buffer.fill(0);
                }
                self.buffer[end..].copy_from_slice(&bits);
                $compress(&mut self.state, &self.buffer);
                let mut digest = [0; $out];
                for (chunk, word) in digest.chunks_exact_mut(size_of::<$word>()).zip(self.state) {
                    chunk.copy_from_slice(&word.to_be_bytes());
                }
                digest
            }
        }

        // Some one-shot variants are used only by the interoperability tests.
        #[allow(dead_code)]
        pub(crate) fn $hash(data: &[u8]) -> [u8; $out] {
            let mut hash = $name::new();
            hash.update(data);
            hash.finalize()
        }
    };
}

hasher!(
    Sha1,
    sha1,
    u32,
    [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0],
    5,
    64,
    u64,
    20,
    compress1
);

fn compress1(state: &mut [u32; 5], block: &[u8]) {
    let mut w = [0u32; 80];
    for (word, bytes) in w.iter_mut().zip(block.chunks_exact(4)) {
        *word = u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]);
    }
    for i in 16..80 {
        w[i] = (w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]).rotate_left(1);
    }
    let [mut a, mut b, mut c, mut d, mut e] = *state;
    for (i, word) in w.into_iter().enumerate() {
        let (f, k) = match i {
            0..=19 => ((b & c) | (!b & d), 0x5a827999),
            20..=39 => (b ^ c ^ d, 0x6ed9eba1),
            40..=59 => ((b & c) | (b & d) | (c & d), 0x8f1bbcdc),
            _ => (b ^ c ^ d, 0xca62c1d6),
        };
        let t = a
            .rotate_left(5)
            .wrapping_add(f)
            .wrapping_add(e)
            .wrapping_add(k)
            .wrapping_add(word);
        [a, b, c, d, e] = [t, a, b.rotate_left(30), c, d];
    }
    for (word, v) in state.iter_mut().zip([a, b, c, d, e]) {
        *word = word.wrapping_add(v);
    }
}

// FIPS 180-4 sections 4 and 6. SHA-256 and SHA-512 share the round
// structure but have different word widths, constants and rotations.
macro_rules! sha2_compression {
    ($name:ident, $word:ty, $k:ident, [$r0:literal,$r1:literal,$s0:literal], [$r2:literal,$r3:literal,$s1:literal], [$a0:literal,$a1:literal,$a2:literal], [$e0:literal,$e1:literal,$e2:literal]) => {
        fn $name(state: &mut [$word; 8], block: &[u8]) {
            let mut w = [0 as $word; $k.len()];
            for (word, chunk) in w.iter_mut().zip(block.chunks_exact(size_of::<$word>())) {
                let mut bytes = [0; size_of::<$word>()];
                bytes.copy_from_slice(chunk);
                *word = <$word>::from_be_bytes(bytes);
            }
            for i in 16..w.len() {
                let x = w[i - 15];
                let y = w[i - 2];
                let s0 = x.rotate_right($r0) ^ x.rotate_right($r1) ^ (x >> $s0);
                let s1 = y.rotate_right($r2) ^ y.rotate_right($r3) ^ (y >> $s1);
                w[i] = w[i - 16]
                    .wrapping_add(s0)
                    .wrapping_add(w[i - 7])
                    .wrapping_add(s1);
            }
            let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut h] = *state;
            for (word, k) in w.into_iter().zip($k) {
                let sum1 = e.rotate_right($e0) ^ e.rotate_right($e1) ^ e.rotate_right($e2);
                let ch = (e & f) ^ (!e & g);
                let t1 = h
                    .wrapping_add(sum1)
                    .wrapping_add(ch)
                    .wrapping_add(k)
                    .wrapping_add(word);
                let sum0 = a.rotate_right($a0) ^ a.rotate_right($a1) ^ a.rotate_right($a2);
                let maj = (a & b) ^ (a & c) ^ (b & c);
                let t2 = sum0.wrapping_add(maj);
                [a, b, c, d, e, f, g, h] =
                    [t1.wrapping_add(t2), a, b, c, d.wrapping_add(t1), e, f, g];
            }
            for (word, v) in state.iter_mut().zip([a, b, c, d, e, f, g, h]) {
                *word = word.wrapping_add(v);
            }
        }
    };
}

sha2_compression!(
    compress256,
    u32,
    K256,
    [7, 18, 3],
    [17, 19, 10],
    [2, 13, 22],
    [6, 11, 25]
);
sha2_compression!(
    compress512,
    u64,
    K512,
    [1, 8, 7],
    [19, 61, 6],
    [28, 34, 39],
    [14, 18, 41]
);
const K256: [u32; 64] = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];
hasher!(
    Sha256,
    sha256,
    u32,
    [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
        0x5be0cd19
    ],
    8,
    64,
    u64,
    32,
    compress256
);
const K512: [u64; 80] = [
    0x428a2f98d728ae22,
    0x7137449123ef65cd,
    0xb5c0fbcfec4d3b2f,
    0xe9b5dba58189dbbc,
    0x3956c25bf348b538,
    0x59f111f1b605d019,
    0x923f82a4af194f9b,
    0xab1c5ed5da6d8118,
    0xd807aa98a3030242,
    0x12835b0145706fbe,
    0x243185be4ee4b28c,
    0x550c7dc3d5ffb4e2,
    0x72be5d74f27b896f,
    0x80deb1fe3b1696b1,
    0x9bdc06a725c71235,
    0xc19bf174cf692694,
    0xe49b69c19ef14ad2,
    0xefbe4786384f25e3,
    0x0fc19dc68b8cd5b5,
    0x240ca1cc77ac9c65,
    0x2de92c6f592b0275,
    0x4a7484aa6ea6e483,
    0x5cb0a9dcbd41fbd4,
    0x76f988da831153b5,
    0x983e5152ee66dfab,
    0xa831c66d2db43210,
    0xb00327c898fb213f,
    0xbf597fc7beef0ee4,
    0xc6e00bf33da88fc2,
    0xd5a79147930aa725,
    0x06ca6351e003826f,
    0x142929670a0e6e70,
    0x27b70a8546d22ffc,
    0x2e1b21385c26c926,
    0x4d2c6dfc5ac42aed,
    0x53380d139d95b3df,
    0x650a73548baf63de,
    0x766a0abb3c77b2a8,
    0x81c2c92e47edaee6,
    0x92722c851482353b,
    0xa2bfe8a14cf10364,
    0xa81a664bbc423001,
    0xc24b8b70d0f89791,
    0xc76c51a30654be30,
    0xd192e819d6ef5218,
    0xd69906245565a910,
    0xf40e35855771202a,
    0x106aa07032bbd1b8,
    0x19a4c116b8d2d0c8,
    0x1e376c085141ab53,
    0x2748774cdf8eeb99,
    0x34b0bcb5e19b48a8,
    0x391c0cb3c5c95a63,
    0x4ed8aa4ae3418acb,
    0x5b9cca4f7763e373,
    0x682e6ff3d6b2b8a3,
    0x748f82ee5defb2fc,
    0x78a5636f43172f60,
    0x84c87814a1f0ab72,
    0x8cc702081a6439ec,
    0x90befffa23631e28,
    0xa4506cebde82bde9,
    0xbef9a3f7b2c67915,
    0xc67178f2e372532b,
    0xca273eceea26619c,
    0xd186b8c721c0c207,
    0xeada7dd6cde0eb1e,
    0xf57d4f7fee6ed178,
    0x06f067aa72176fba,
    0x0a637dc5a2c898a6,
    0x113f9804bef90dae,
    0x1b710b35131c471b,
    0x28db77f523047d84,
    0x32caab7b40c72493,
    0x3c9ebe0a15c9bebc,
    0x431d67c49c100d4c,
    0x4cc5d4becb3e42b6,
    0x597f299cfc657e2a,
    0x5fcb6fab3ad6faec,
    0x6c44198c4a475817,
];
hasher!(
    Sha512,
    sha512,
    u64,
    [
        0x6a09e667f3bcc908,
        0xbb67ae8584caa73b,
        0x3c6ef372fe94f82b,
        0xa54ff53a5f1d36f1,
        0x510e527fade682d1,
        0x9b05688c2b3e6c1f,
        0x1f83d9abfb41bd6b,
        0x5be0cd19137e2179
    ],
    8,
    128,
    u128,
    64,
    compress512
);

// FIPS 180-4 §5.3.4. SHA-384 truncates SHA-512 with a different initial state.
hasher!(
    Sha384,
    sha384,
    u64,
    [
        0xcbbb9d5dc1059ed8,
        0x629a292a367cd507,
        0x9159015a3070dd17,
        0x152fecd8f70e5939,
        0x67332667ffc00b31,
        0x8eb44a8768581511,
        0xdb0c2e0d64f98fa7,
        0x47b5481dbefa4fa4
    ],
    8,
    128,
    u128,
    48,
    compress512
);

pub(crate) fn hex(bytes: &[u8]) -> String {
    const DIGITS: &[u8; 16] = b"0123456789abcdef";
    let mut result = String::with_capacity(bytes.len() * 2);
    for &byte in bytes {
        result.push(DIGITS[(byte >> 4) as usize] as char);
        result.push(DIGITS[(byte & 15) as usize] as char);
    }
    result
}

pub(crate) fn git_object_id(kind: &[u8], content: &[u8], sha256: bool) -> String {
    let size = content.len().to_string();
    let parts = [kind, b" ", size.as_bytes(), b"\0", content];
    if sha256 {
        let mut h = Sha256::new();
        for part in parts {
            h.update(part);
        }
        hex(&h.finalize())
    } else {
        let mut h = Sha1::new();
        for part in parts {
            h.update(part);
        }
        hex(&h.finalize())
    }
}

pub(crate) fn base64_encode(bytes: &[u8], pad: bool) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let mut data = [0; 4];
        data[1..=chunk.len()].copy_from_slice(chunk);
        let n = u32::from_be_bytes(data);
        for (i, shift) in [18, 12, 6, 0].into_iter().enumerate() {
            if i <= chunk.len() {
                out.push(ALPHABET[((n >> shift) & 63) as usize] as char);
            } else if pad {
                out.push('=');
            }
        }
    }
    out
}

pub(crate) fn base64_decode(input: &str) -> Result<Vec<u8>, String> {
    let data = input.trim_end_matches('=');
    let padding = input.len() - data.len();
    if data.len() % 4 == 1 || padding > 2 || (padding != 0 && input.len() % 4 != 0) {
        return Err("Invalid base64 padding.".into());
    }
    let mut out = Vec::with_capacity(data.len() / 4 * 3 + 2);
    let mut bits = 0;
    let mut buffer = 0u16;
    for byte in data.bytes() {
        let n = match byte {
            b'A'..=b'Z' => byte - b'A',
            b'a'..=b'z' => byte - b'a' + 26,
            b'0'..=b'9' => byte - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => return Err("Invalid base64 character.".into()),
        };
        buffer = (buffer << 6) | u16::from(n);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((buffer >> bits) as u8);
            buffer &= (1 << bits) - 1;
        }
    }
    if buffer != 0 {
        return Err("Nonzero base64 padding bits.".into());
    }
    Ok(out)
}

pub(crate) fn crc24(bytes: &[u8]) -> u32 {
    let mut crc = 0xb704ce;
    for &byte in bytes {
        crc ^= u32::from(byte) << 16;
        for _ in 0..8 {
            crc <<= 1;
            if crc & 0x1000000 != 0 {
                crc ^= 0x1864cfb;
            }
        }
    }
    crc
}

pub(crate) fn adler32(bytes: &[u8]) -> u32 {
    let (mut a, mut b) = (1u32, 0u32);
    // 5552 bytes is the largest safe interval between reductions for u32.
    for chunk in bytes.chunks(5552) {
        for &byte in chunk {
            a += u32::from(byte);
            b += a;
        }
        a %= 65521;
        b %= 65521;
    }
    b << 16 | a
}

// Emit stored blocks by reference so even an unrestricted commit message
// never needs a second full-size allocation for its pack representation.
pub(crate) fn zlib_stored<E>(
    bytes: &[u8],
    mut emit: impl FnMut(&[u8]) -> Result<(), E>,
) -> Result<(), E> {
    let mut rest = bytes;
    emit(&[0x78, 1])?;
    loop {
        let (block, tail) = rest.split_at(rest.len().min(u16::MAX as usize));
        let [lo, hi] = (block.len() as u16).to_le_bytes();
        emit(&[u8::from(tail.is_empty()), lo, hi, !lo, !hi])?;
        emit(block)?;
        if tail.is_empty() {
            break;
        }
        rest = tail;
    }
    emit(&adler32(bytes).to_be_bytes())
}

// Verification is independent of the external signers and Git's policy checks.
// These modules accept public keys, digests and signatures only.
mod ecdsa;
mod ed25519;
mod limbs;
mod rsa;
pub(crate) use ecdsa::{Curve, PreparedEcdsaKey};
pub(crate) use ed25519::PreparedEd25519Key;
pub(crate) use rsa::{PreparedRsaKey, RsaHash};

#[cfg(test)]
pub(crate) fn ed25519_verify(public_key: &[u8; 32], message: &[u8], signature: &[u8; 64]) -> bool {
    PreparedEd25519Key::new(public_key).is_some_and(|key| key.verify(message, signature))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fips_180_4_vectors_and_incremental_padding() {
        let million = vec![b'a'; 1_000_000];
        for (input,h1,h256,h512) in [
(b"".as_slice(), "da39a3ee5e6b4b0d3255bfef95601890afd80709", "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", "cf83e1357eefb8bdf1542850d66d8007d620e4050b5715dc83f4a921d36ce9ce47d0d13c5d85f2b0ff8318d2877eec2f63b931bd47417a81a538327af927da3e"),
(b"abc".as_slice(), "a9993e364706816aba3e25717850c26c9cd0d89d", "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", "ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f"),
(b"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq".as_slice(), "84983e441c3bd26ebaae4aa1f95129e5e54670f1", "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1", "204a8fc6dda82f0a0ced7beb8e08a41657c16ef468b228a8279be331a703c33596fd15c13b1b07f9aa1d3bea57789ca031ad85c7a71dd70354ec631238ca3445"),
(b"abcdefghbcdefghicdefghijdefghijkefghijklfghijklmghijklmnhijklmnoijklmnopjklmnopqklmnopqrlmnopqrsmnopqrstnopqrstu".as_slice(), "a49b2446a02c645bf419f995b67091253a04a259", "cf5b16a778af8380036ce59e7b0492370b249b11e8f07a51afac45037afee9d1", "8e959b75dae313da8cf4f72814fc143f8f7779c6eb9f7fa17299aeadb6889018501d289e4900f7e4331b99dec4b5433ac7d329eeb6dd26545e96e55b874be909"),
(&million, "34aa973cd4c4daa4f61eeb2bdbad27316534016f", "cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0", "e718483d0ce769644e2e42c7bc15b4638e1f98b13b2044285632a803afa973ebde0ff244877ea60a4cb0432ce577c31beb009c5c2c49aa2e4eadb217ad8cc09b"),
        ] {
            assert_eq!(hex(&sha1(input)),h1);
            assert_eq!(hex(&sha256(input)),h256);
            assert_eq!(hex(&sha512(input)),h512);
        }
        for (input, expected) in [
            (b"".as_slice(), "38b060a751ac96384cd9327eb1b1e36a21fdb71114be07434c0cc7bf63f6e1da274edebfe76f65fbd51ad2f14898b95b"),
            (b"abc", "cb00753f45a35e8bb5a03d699ac65007272c32ab0eded1631a8b605a43ff5bed8086072ba1e7cc2358baeca134c825a7"),
            (b"abcdefghbcdefghicdefghijdefghijkefghijklfghijklmghijklmnhijklmnoijklmnopjklmnopqklmnopqrlmnopqrsmnopqrstnopqrstu", "09330c33f71147e83d192fc782cd1b4753111b173b3b05d22fa08086e3b0f712fcc7c71a557e2db966c3e9fa91746039"),
            (&million, "9d0e1809716474cb086e834e310a4a1ced149e9c00f248527972cec5704c2a5b07b8b3dc38ecc4ebae97ddd87f3d8985"),
        ] {
            assert_eq!(hex(&sha384(input)), expected);
        }
        for length in [0, 1, 55, 56, 63, 64, 65, 111, 112, 127, 128, 129, 257] {
            let input = &million[..length];
            for split in 0..=length {
                macro_rules! split_hash {
                    ($name:ident, $hash:ident) => {{
                        let mut h = $name::new();
                        h.update(&input[..split]);
                        h.update(&[]);
                        h.update(&input[split..]);
                        assert_eq!(h.finalize(), $hash(input));
                    }};
                }
                split_hash!(Sha1, sha1);
                split_hash!(Sha256, sha256);
                split_hash!(Sha384, sha384);
                split_hash!(Sha512, sha512);
            }
        }
    }

    #[test]
    fn git_headers_include_decimal_size_and_nul() {
        assert_eq!(
            git_object_id(b"blob", b"", false),
            "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391"
        );
        assert_eq!(
            git_object_id(b"tree", b"", false),
            "4b825dc642cb6eb9a060e54bf8d69288fbee4904"
        );
        assert_eq!(
            git_object_id(b"commit", b"0123456789", true),
            hex(&sha256(b"commit 10\x000123456789"))
        );
    }

    #[test]
    fn rfc4648_vectors_and_malformed_encodings() {
        for (n, encoded) in [
            "", "Zg==", "Zm8=", "Zm9v", "Zm9vYg==", "Zm9vYmE=", "Zm9vYmFy",
        ]
        .iter()
        .enumerate()
        {
            let input = &b"foobar"[..n];
            for pad in [true, false] {
                let text = if pad {
                    *encoded
                } else {
                    encoded.trim_end_matches('=')
                };
                assert_eq!(base64_encode(input, pad), text);
                assert_eq!(base64_decode(text).unwrap(), input);
            }
        }
        assert_eq!(base64_decode("+///").unwrap(), [251, 255, 255]);
        for bad in [
            "=", "a", "A===", "aa=", "a===", "Zg===", "AA=A", "AA==AA==", "AB", "AA_", "AB==",
            "AAB=", "a b\n", "é",
        ] {
            assert!(base64_decode(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn openpgp_crc_and_zlib_stored_boundaries() {
        assert_eq!(crc24(b""), 0xb704ce);
        assert_eq!(crc24(b"123456789"), 0x21cf02);
        assert_eq!(adler32(b"Wikipedia"), 0x11e60398);
        for size in [0, 1, 5552, 65534, 65535, 65536, 131070, 131071] {
            let input = vec![255; size];
            let mut out = vec![42];
            zlib_stored(&input, |chunk| {
                assert!(chunk.len() <= 65535);
                out.extend_from_slice(chunk);
                Ok::<_, ()>(())
            })
            .unwrap();
            assert_eq!(&out[..3], &[42, 0x78, 1]);
            let mut data = &out[3..];
            let mut remaining = size;
            loop {
                let len = remaining.min(65535);
                assert_eq!(data[0], u8::from(len == remaining));
                assert_eq!(&data[1..3], &(len as u16).to_le_bytes());
                assert_eq!(&data[3..5], &(!(len as u16)).to_le_bytes());
                assert_eq!(&data[5..5 + len], &input[..len]);
                data = &data[5 + len..];
                remaining -= len;
                if remaining == 0 {
                    break;
                }
            }
            assert_eq!(data, &adler32(&input).to_be_bytes());
        }
        let mut emitted = 0;
        let result = zlib_stored(&vec![1; 131071], |_| {
            emitted += 1;
            if emitted == 3 { Err("closed") } else { Ok(()) }
        });
        assert_eq!(result, Err("closed"));
        assert_eq!(emitted, 3);
    }

    fn field(value: &str) -> Vec<u8> {
        if value == "-" {
            return Vec::new();
        }
        crate::profile::decode_hex(value, "test vector").unwrap()
    }

    fn digest(hash: &str, message: &[u8]) -> Vec<u8> {
        match hash {
            "SHA-256" => sha256(message).to_vec(),
            "SHA-384" => sha384(message).to_vec(),
            _ => sha512(message).to_vec(),
        }
    }

    type Check = Box<dyn Fn(&[u8], &[u8]) -> bool>;

    fn checker(fields: &[&str]) -> Check {
        let (hash, public) = (fields[1].to_owned(), field(fields[2]));
        let curve = match fields[0] {
            "P-256" => Curve::P256,
            "P-384" => Curve::P384,
            "P-521" => Curve::P521,
            "RSA" => {
                let key = PreparedRsaKey::new(&public, &field(fields[3])).unwrap();
                let algorithm = match fields[1] {
                    "SHA-256" => RsaHash::Sha256,
                    "SHA-384" => RsaHash::Sha384,
                    _ => RsaHash::Sha512,
                };
                return Box::new(move |message, signature| {
                    key.verify_pkcs1v15(algorithm, &digest(&hash, message), signature)
                });
            }
            _ => {
                let key = PreparedEd25519Key::new(&public.try_into().unwrap()).unwrap();
                return Box::new(move |message, signature| {
                    signature
                        .try_into()
                        .is_ok_and(|signature| key.verify(message, signature))
                });
            }
        };
        let key = PreparedEcdsaKey::new(curve, &public).unwrap();
        Box::new(move |message, signature| {
            let (r, s) = signature.split_at(signature.len() / 2);
            key.verify(&digest(&hash, message), r, s)
        })
    }

    #[test]
    fn published_and_crafted_signature_vectors() {
        let mut check = None;
        let (mut valid, mut invalid) = (0, 0);
        for line in include_str!("crypto/vectors.txt").lines() {
            let fields: Vec<_> = line.split(' ').collect();
            match fields[0] {
                "" | "#" => {}
                "key" => check = Some(checker(&fields[1..])),
                expected => {
                    let check = check.as_ref().unwrap();
                    let (message, mut signature) = (field(fields[1]), field(fields[2]));
                    let accepted = check(&message, &signature);
                    assert_eq!(accepted, expected == "valid", "{line}");
                    if !accepted {
                        invalid += 1;
                        continue;
                    }
                    valid += 1;
                    assert!(!check(b"another message", &signature), "{line}");
                    let last = signature.len() - 1;
                    for index in [0, last / 2, last / 2 + 1, last] {
                        signature[index] ^= 1;
                        assert!(!check(&message, &signature), "byte {index}: {line}");
                        signature[index] ^= 1;
                    }
                }
            }
        }
        assert!(
            valid >= 40 && invalid >= 80,
            "{valid} valid, {invalid} invalid"
        );
    }

    #[test]
    fn rfc8032_section_7_1_and_mutations() {
        let decode = |s| crate::profile::decode_hex(s, "test vector").unwrap();
        for (key, msg, sig) in [
            (
                "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a",
                "",
                "e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e06522490155\
                5fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b",
            ),
            (
                "3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c",
                "72",
                "92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da\
                085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00",
            ),
            (
                "fc51cd8e6218a1a38da47ed00230f0580816ed13ba3303ac5deb911548908025",
                "af82",
                "6291d657deec24024827e69c3abe01a30ce548a284743a445e3680d7db5ac3ac\
                18ff9b538d16f290ae67f760984dc6594a7c15e9716ed28dc027beceea1ec40a",
            ),
            (
                "278117fc144c72340f67d0f2316e8386ceffbf2b2428c9c51fef7c597f1d426e",
                "08b8b2b733424243760fe426a4b54908632110a66c2f6591eabd3345e3e4eb98\
                fa6e264bf09efe12ee50f8f54e9f77b1e355f6c50544e23fb1433ddf73be84d8\
                79de7c0046dc4996d9e773f4bc9efe5738829adb26c81b37c93a1b270b20329d\
                658675fc6ea534e0810a4432826bf58c941efb65d57a338bbd2e26640f89ffbc\
                1a858efcb8550ee3a5e1998bd177e93a7363c344fe6b199ee5d02e82d522c4fe\
                ba15452f80288a821a579116ec6dad2b3b310da903401aa62100ab5d1a36553e\
                06203b33890cc9b832f79ef80560ccb9a39ce767967ed628c6ad573cb116dbef\
                efd75499da96bd68a8a97b928a8bbc103b6621fcde2beca1231d206be6cd9ec7\
                aff6f6c94fcd7204ed3455c68c83f4a41da4af2b74ef5c53f1d8ac70bdcb7ed1\
                85ce81bd84359d44254d95629e9855a94a7c1958d1f8ada5d0532ed8a5aa3fb2\
                d17ba70eb6248e594e1a2297acbbb39d502f1a8c6eb6f1ce22b3de1a1f40cc24\
                554119a831a9aad6079cad88425de6bde1a9187ebb6092cf67bf2b13fd65f270\
                88d78b7e883c8759d2c4f5c65adb7553878ad575f9fad878e80a0c9ba63bcbcc\
                2732e69485bbc9c90bfbd62481d9089beccf80cfe2df16a2cf65bd92dd597b07\
                07e0917af48bbb75fed413d238f5555a7a569d80c3414a8d0859dc65a46128ba\
                b27af87a71314f318c782b23ebfe808b82b0ce26401d2e22f04d83d1255dc51a\
                ddd3b75a2b1ae0784504df543af8969be3ea7082ff7fc9888c144da2af58429e\
                c96031dbcad3dad9af0dcbaaaf268cb8fcffead94f3c7ca495e056a9b47acdb7\
                51fb73e666c6c655ade8297297d07ad1ba5e43f1bca32301651339e22904cc8c\
                42f58c30c04aafdb038dda0847dd988dcda6f3bfd15c4b4c4525004aa06eeff8\
                ca61783aacec57fb3d1f92b0fe2fd1a85f6724517b65e614ad6808d6f6ee34df\
                f7310fdc82aebfd904b01e1dc54b2927094b2db68d6f903b68401adebf5a7e08\
                d78ff4ef5d63653a65040cf9bfd4aca7984a74d37145986780fc0b16ac451649\
                de6188a7dbdf191f64b5fc5e2ab47b57f7f7276cd419c17a3ca8e1b939ae49e4\
                88acba6b965610b5480109c8b17b80e1b7b750dfc7598d5d5011fd2dcc5600a3\
                2ef5b52a1ecc820e308aa342721aac0943bf6686b64b2579376504ccc493d97e\
                6aed3fb0f9cd71a43dd497f01f17c0e2cb3797aa2a2f256656168e6c496afc5f\
                b93246f6b1116398a346f1a641f3b041e989f7914f90cc2c7fff357876e506b5\
                0d334ba77c225bc307ba537152f3f1610e4eafe595f6d9d90d11faa933a15ef1\
                369546868a7f3a45a96768d40fd9d03412c091c6315cf4fde7cb68606937380d\
                b2eaaa707b4c4185c32eddcdd306705e4dc1ffc872eeee475a64dfac86aba41c\
                0618983f8741c5ef68d3a101e8a3b8cac60c905c15fc910840b94c00a0b9d0",
                "0aab4c900501b3e24d7cdf4663326a3a87df5e4843b2cbdb67cbf6e460fec350\
                aa5371b1508f9f4528ecea23c436d94b5e8fcd4f681e30a6ac00a9704a188a03",
            ),
            (
                "ec172b93ad5e563bf4932c70e1245034c35467ef2efd4d64ebf819683467e2bf",
                "ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a\
                2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f",
                "dc2a4459e7369633a52b1bf277839a00201009a3efbf3ecb69bea2186c26b589\
                09351fc9ac90b3ecfdfbc7c66431e0303dca179c138ac17ad9bef1177331a704",
            ),
        ] {
            let mut key: [u8; 32] = decode(key).try_into().unwrap();
            let mut msg = decode(msg);
            let mut sig: [u8; 64] = decode(sig).try_into().unwrap();
            assert!(ed25519_verify(&key, &msg, &sig), "length {}", msg.len());
            key[0] ^= 1;
            assert!(!ed25519_verify(&key, &msg, &sig));
            key[0] ^= 1;
            msg.push(0);
            assert!(!ed25519_verify(&key, &msg, &sig));
            msg.pop();
            for index in [0, 31, 32, 63] {
                sig[index] ^= 1;
                assert!(!ed25519_verify(&key, &msg, &sig));
                sig[index] ^= 1;
            }
            let order = decode("edd3f55c1a631258d69cf7a2def9de1400000000000000000000000000000010");
            let mut carry = 0u16;
            for (byte, l) in sig[32..].iter_mut().zip(&order) {
                let value = u16::from(*byte) + u16::from(*l) + carry;
                *byte = value as u8;
                carry = value >> 8;
            }
            assert!(!ed25519_verify(&key, &msg, &sig));
            sig[32..].copy_from_slice(&order);
            assert!(!ed25519_verify(&key, &msg, &sig));
        }
    }
}
