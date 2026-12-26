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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fips_180_4_vectors_and_incremental_padding() {
        let million = vec![b'a'; 1_000_000];
        for (input,h1,h256) in [
(b"".as_slice(), "da39a3ee5e6b4b0d3255bfef95601890afd80709", "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"),
(b"abc".as_slice(), "a9993e364706816aba3e25717850c26c9cd0d89d", "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"),
(b"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq".as_slice(), "84983e441c3bd26ebaae4aa1f95129e5e54670f1", "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1"),
(b"abcdefghbcdefghicdefghijdefghijkefghijklfghijklmghijklmnhijklmnoijklmnopjklmnopqklmnopqrlmnopqrsmnopqrstnopqrstu".as_slice(), "a49b2446a02c645bf419f995b67091253a04a259", "cf5b16a778af8380036ce59e7b0492370b249b11e8f07a51afac45037afee9d1"),
(&million, "34aa973cd4c4daa4f61eeb2bdbad27316534016f", "cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0"),
        ] {
            assert_eq!(hex(&sha1(input)),h1);
            assert_eq!(hex(&sha256(input)),h256);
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
    fn zlib_stored_boundaries() {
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
}
