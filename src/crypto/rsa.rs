//! RFC 8017 §8.2.2 RSASSA-PKCS1-v1_5. Variable-time arithmetic for public
//! verification inputs only.
use super::limbs::{from_be, less, montgomery, montgomery_constants, negated_inverse};

const MIN_BITS: usize = 1024;
const MAX_BITS: usize = 8192;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum RsaHash {
    Sha256,
    Sha384,
    Sha512,
}

impl RsaHash {
    // RFC 8017 §9.2, note 1. Only the explicit NULL parameter is accepted.
    fn digest_info(self) -> [u8; 19] {
        let (id, length) = match self {
            Self::Sha256 => (1, 32),
            Self::Sha384 => (2, 48),
            Self::Sha512 => (3, 64),
        };
        [
            0x30,
            17 + length,
            0x30,
            0x0d,
            6,
            9,
            0x60,
            0x86,
            0x48,
            1,
            0x65,
            3,
            4,
            2,
            id,
            5,
            0,
            4,
            length,
        ]
    }
}

#[derive(Clone, Debug)]
pub(crate) struct PreparedRsaKey {
    modulus: Vec<u64>,
    n0: u64,
    square: Vec<u64>,
    exponent: u64,
    bytes: usize,
}

impl PreparedRsaKey {
    /// Accept a big-endian public key within the supported range. Leave other
    /// sizes and exponents to GnuPG or OpenSSH.
    pub(crate) fn new(modulus: &[u8], exponent: &[u8]) -> Option<Self> {
        let start = modulus.iter().position(|&byte| byte != 0)?;
        let modulus = &modulus[start..];
        let bits = modulus.len() * 8 - modulus[0].leading_zeros() as usize;
        if !(MIN_BITS..=MAX_BITS).contains(&bits) {
            return None;
        }
        let mut limbs = vec![0; bits.div_ceil(64)];
        from_be(modulus, &mut limbs)?;
        let mut public = [0];
        from_be(exponent, &mut public)?;
        let [exponent] = public;
        if limbs[0] & 1 == 0 || exponent < 3 || exponent & 1 == 0 {
            return None;
        }
        let n0 = negated_inverse(limbs[0]);
        let (_, square) = montgomery_constants(&limbs, n0);
        Some(Self {
            bytes: modulus.len(),
            modulus: limbs,
            n0,
            square,
            exponent,
        })
    }

    /// OpenPGP MPIs and SSH strings can both omit leading zero bytes. A longer
    /// signature or one outside the modulus is never valid.
    pub(crate) fn verify_pkcs1v15(&self, hash: RsaHash, digest: &[u8], signature: &[u8]) -> bool {
        let info = hash.digest_info();
        if digest.len() != usize::from(info[18]) || signature.len() > self.bytes {
            return false;
        }
        let limbs = self.modulus.len();
        let mut value = vec![0; limbs];
        if from_be(signature, &mut value).is_none() || !less(&value, &self.modulus) {
            return false;
        }

        // Binary exponentiation in Montgomery form. The final multiplication
        // by the plain signature removes the last radix factor for odd e.
        let mut form = vec![0; limbs];
        self.multiply(&mut form, &value, &self.square);
        let mut power = form.clone();
        let mut next = vec![0; limbs];
        for i in (1..self.exponent.ilog2()).rev() {
            self.multiply(&mut next, &power, &power);
            if (self.exponent >> i) & 1 == 0 {
                std::mem::swap(&mut power, &mut next);
            } else {
                self.multiply(&mut power, &next, &form);
            }
        }
        self.multiply(&mut next, &power, &power);
        self.multiply(&mut power, &next, &value);

        // Rebuild the one valid encoding instead of parsing attacker input.
        // The supported key sizes always leave at least eight 0xff bytes.
        let mut encoded = vec![0xff; self.bytes];
        let tail = self.bytes - info.len() - digest.len();
        encoded[..2].copy_from_slice(&[0, 1]);
        encoded[tail - 1] = 0;
        encoded[tail..tail + info.len()].copy_from_slice(&info);
        encoded[tail + info.len()..].copy_from_slice(digest);
        from_be(&encoded, &mut next).is_some() && power == next
    }

    fn multiply(&self, out: &mut [u64], a: &[u64], b: &[u64]) {
        montgomery(out, a, b, &self.modulus, self.n0);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // An odd number with exactly `bits` significant bits.
    fn modulus(bits: usize) -> Vec<u8> {
        let mut value = vec![0; bits.div_ceil(8)];
        value[0] = 1 << ((bits - 1) % 8);
        *value.last_mut().unwrap() |= 1;
        value
    }

    #[test]
    fn unsupported_sizes_and_exponents_have_no_prepared_key() {
        for (bits, supported) in [
            (1023, false),
            (1024, true),
            (1025, true),
            (4095, true),
            (8192, true),
            (8193, false),
        ] {
            let key = PreparedRsaKey::new(&modulus(bits), &[1, 0, 1]);
            assert_eq!(key.is_some(), supported, "{bits}");
        }
        let good = modulus(2048);
        assert!(PreparedRsaKey::new(&[&[0, 0], &good[..]].concat(), &[0, 3]).is_some());
        let mut even = good.clone();
        *even.last_mut().unwrap() ^= 1;
        assert!(PreparedRsaKey::new(&even, &[3]).is_none());
        for empty in [&[][..], &[0], &[0; 256]] {
            assert!(PreparedRsaKey::new(empty, &[3]).is_none());
        }
        for (exponent, supported) in [
            (&[][..], false),
            (&[0], false),
            (&[1], false),
            (&[2], false),
            (&[3], true),
            (&[4], false),
            (&[1, 0, 0], false),
            (&[0xff; 8], true),
            (&[1, 0, 0, 0, 0, 0, 0, 0, 1], false),
        ] {
            let key = PreparedRsaKey::new(&good, exponent);
            assert_eq!(key.is_some(), supported, "{exponent:?}");
        }
    }

    #[test]
    fn signatures_outside_the_modulus_and_wrong_digest_sizes_are_rejected() {
        let n = modulus(1024);
        let key = PreparedRsaKey::new(&n, &[3]).unwrap();
        let mut below = n.clone();
        *below.last_mut().unwrap() ^= 1;
        for signature in [
            &[][..],
            &[0; 128],
            &[1],
            &below,
            &n,
            &[0xff; 128],
            &[0; 129],
        ] {
            assert!(!key.verify_pkcs1v15(RsaHash::Sha256, &[0; 32], signature));
        }
        for (hash, digest) in [
            (RsaHash::Sha256, &[0; 48][..]),
            (RsaHash::Sha384, &[0; 32]),
            (RsaHash::Sha512, &[0; 63]),
            (RsaHash::Sha512, &[]),
        ] {
            assert!(!key.verify_pkcs1v15(hash, digest, &below));
        }
    }
}
