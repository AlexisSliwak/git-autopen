//! RFC 8032 §5.1. Variable-time arithmetic for public verification inputs only.
use super::Sha512;
use super::limbs::wnaf;
use std::sync::OnceLock;

const MASK: u64 = (1 << 51) - 1;
const P: [u64; 5] = [MASK - 18, MASK, MASK, MASK, MASK];
const BASE_WIDTH: usize = 8;
const KEY_WIDTH: usize = 5;

// Little-endian radix-2^51 limbs. Products, differences and decoded values
// stay below 2^52 per limb. Sums stay below 2^54, the largest input accepted by
// multiplication and subtraction. 2^255 = 19 modulo p folds the high terms.
#[derive(Clone, Copy, Debug)]
struct F([u64; 5]);

const ZERO: F = F([0; 5]);
const ONE: F = F([1, 0, 0, 0, 0]);
const D: F = F([
    929955233495203,
    466365720129213,
    1662059464998953,
    2033849074728123,
    1442794654840575,
]);
const SQRT_MINUS_ONE: F = F([
    1718705420411056,
    234908883556509,
    2233514472574048,
    2117202627021982,
    765476049583133,
]);

#[inline(always)]
fn wide(a: u64, b: u64) -> u128 {
    u128::from(a) * u128::from(b)
}

impl F {
    // Decode the low 255 bits. Return None for an encoding of p or above.
    fn decode(bytes: &[u8; 32]) -> Option<Self> {
        let load = |at: usize| {
            let mut word = [0; 8];
            word.copy_from_slice(&bytes[at..at + 8]);
            u64::from_le_bytes(word)
        };
        let limbs = [
            load(0) & MASK,
            (load(6) >> 3) & MASK,
            (load(12) >> 6) & MASK,
            (load(19) >> 1) & MASK,
            (load(24) >> 12) & MASK,
        ];
        limbs.iter().rev().lt(P.iter().rev()).then_some(Self(limbs))
    }

    fn canonical(self) -> [u64; 5] {
        // After one carry pass the value is below 2p, so the quotient is the
        // carry out of value + 19.
        let mut v = Self::carry(self.0).0;
        let mut quotient = (v[0] + 19) >> 51;
        for limb in &v[1..] {
            quotient = (limb + quotient) >> 51;
        }
        v[0] += 19 * quotient;
        for i in 0..4 {
            v[i + 1] += v[i] >> 51;
            v[i] &= MASK;
        }
        v[4] &= MASK;
        v
    }

    fn encode(self) -> [u8; 32] {
        let v = self.canonical();
        let words = [
            v[0] | v[1] << 51,
            v[1] >> 13 | v[2] << 38,
            v[2] >> 26 | v[3] << 25,
            v[3] >> 39 | v[4] << 12,
        ];
        let mut out = [0; 32];
        for (chunk, word) in out.chunks_exact_mut(8).zip(words) {
            chunk.copy_from_slice(&word.to_le_bytes());
        }
        out
    }

    fn equals(self, rhs: Self) -> bool {
        self.canonical() == rhs.canonical()
    }

    #[inline(always)]
    fn carry(v: [u64; 5]) -> Self {
        Self([
            (v[0] & MASK) + 19 * (v[4] >> 51),
            (v[1] & MASK) + (v[0] >> 51),
            (v[2] & MASK) + (v[1] >> 51),
            (v[3] & MASK) + (v[2] >> 51),
            (v[4] & MASK) + (v[3] >> 51),
        ])
    }

    #[inline(always)]
    fn reduce(mut v: [u128; 5]) -> Self {
        let mut limbs = [0; 5];
        for i in 0..4 {
            v[i + 1] += v[i] >> 51;
            limbs[i] = v[i] as u64 & MASK;
        }
        limbs[4] = v[4] as u64 & MASK;
        // Inputs below 2^54 keep this fold below 2^64.
        limbs[0] += 19 * (v[4] >> 51) as u64;
        limbs[1] += limbs[0] >> 51;
        limbs[0] &= MASK;
        Self(limbs)
    }

    #[inline(always)]
    fn square(self) -> Self {
        let a = self.0;
        let (a0, a1) = (2 * a[0], 2 * a[1]);
        let (a3, a4) = (19 * a[3], 19 * a[4]);
        Self::reduce([
            wide(a[0], a[0]) + 2 * (wide(a[1], a4) + wide(a[2], a3)),
            wide(a0, a[1]) + wide(a[3], a3) + 2 * wide(a[2], a4),
            wide(a0, a[2]) + wide(a[1], a[1]) + 2 * wide(a[3], a4),
            wide(a0, a[3]) + wide(a1, a[2]) + wide(a[4], a4),
            wide(a0, a[4]) + wide(a1, a[3]) + wide(a[2], a[2]),
        ])
    }

    fn square_times(self, count: usize) -> Self {
        (0..count).fold(self, |value, _| value.square())
    }

    // Shared start of both addition chains: (x^(2^250 - 1), x^11).
    fn power_250(self) -> (Self, Self) {
        let x2 = self.square();
        let x9 = x2.square_times(2) * self;
        let x11 = x9 * x2;
        let x5 = x11.square() * x9;
        let x10 = x5.square_times(5) * x5;
        let x20 = x10.square_times(10) * x10;
        let x40 = x20.square_times(20) * x20;
        let x50 = x40.square_times(10) * x10;
        let x100 = x50.square_times(50) * x50;
        let x200 = x100.square_times(100) * x100;
        (x200.square_times(50) * x50, x11)
    }

    // x^(p - 2) = x^(2^255 - 21).
    fn invert(self) -> Self {
        let (power, x11) = self.power_250();
        power.square_times(5) * x11
    }

    // x^((p - 5) / 8) = x^(2^252 - 3).
    fn power_22523(self) -> Self {
        self.power_250().0.square_times(2) * self
    }

    fn sqrt_ratio(u: Self, v: Self) -> Option<Self> {
        // x = uv^3 (uv^7)^((p-5)/8).
        let v3 = v.square() * v;
        let x = u * v3 * (u * v3.square() * v).power_22523();
        let check = v * x.square();
        if check.equals(u) {
            Some(x)
        } else if check.equals(ZERO - u) {
            Some(x * SQRT_MINUS_ONE)
        } else {
            None
        }
    }
}

impl std::ops::Add for F {
    type Output = Self;
    #[inline(always)]
    fn add(self, rhs: Self) -> Self {
        let (a, b) = (self.0, rhs.0);
        Self([
            a[0] + b[0],
            a[1] + b[1],
            a[2] + b[2],
            a[3] + b[3],
            a[4] + b[4],
        ])
    }
}
impl std::ops::Sub for F {
    type Output = Self;
    #[inline(always)]
    fn sub(self, rhs: Self) -> Self {
        // Adding 16p keeps every limb nonnegative before the carry.
        let (a, b) = (self.0, rhs.0);
        Self::carry([
            a[0] + 16 * P[0] - b[0],
            a[1] + 16 * P[1] - b[1],
            a[2] + 16 * P[2] - b[2],
            a[3] + 16 * P[3] - b[3],
            a[4] + 16 * P[4] - b[4],
        ])
    }
}
impl std::ops::Mul for F {
    type Output = Self;
    #[inline(always)]
    fn mul(self, rhs: Self) -> Self {
        let (a, b) = (self.0, rhs.0);
        let (b1, b2, b3, b4) = (19 * b[1], 19 * b[2], 19 * b[3], 19 * b[4]);
        Self::reduce([
            wide(a[0], b[0]) + wide(a[1], b4) + wide(a[2], b3) + wide(a[3], b2) + wide(a[4], b1),
            wide(a[0], b[1]) + wide(a[1], b[0]) + wide(a[2], b4) + wide(a[3], b3) + wide(a[4], b2),
            wide(a[0], b[2])
                + wide(a[1], b[1])
                + wide(a[2], b[0])
                + wide(a[3], b4)
                + wide(a[4], b3),
            wide(a[0], b[3])
                + wide(a[1], b[2])
                + wide(a[2], b[1])
                + wide(a[3], b[0])
                + wide(a[4], b4),
            wide(a[0], b[4])
                + wide(a[1], b[3])
                + wide(a[2], b[2])
                + wide(a[3], b[1])
                + wide(a[4], b[0]),
        ])
    }
}

// Extended Edwards coordinates, x=X/Z, y=Y/Z, XY=ZT.
#[derive(Clone, Copy)]
struct Point {
    x: F,
    y: F,
    z: F,
    t: F,
}

// Without T, for the doublings between additions.
#[derive(Clone, Copy)]
struct Projective {
    x: F,
    y: F,
    z: F,
}
const IDENTITY: Projective = Projective {
    x: ZERO,
    y: ONE,
    z: ONE,
};

// x=X/Z, y=Y/T. The cheapest shape for formulas to return.
struct Completed {
    x: F,
    y: F,
    z: F,
    t: F,
}

impl Completed {
    #[inline(always)]
    fn projective(&self) -> Projective {
        Projective {
            x: self.x * self.t,
            y: self.y * self.z,
            z: self.z * self.t,
        }
    }

    #[inline(always)]
    fn extended(&self) -> Point {
        Point {
            x: self.x * self.t,
            y: self.y * self.z,
            z: self.z * self.t,
            t: self.x * self.y,
        }
    }
}

// Niels form with a projective Z: (Y+X, Y-X, Z, 2dT).
#[derive(Clone, Copy, Debug)]
struct Cached {
    sum: F,
    difference: F,
    z: F,
    t: F,
}

// Affine Niels form: (y+x, y-x, 2dxy).
#[derive(Clone, Copy)]
struct Niels {
    sum: F,
    difference: F,
    t: F,
}

impl Projective {
    #[inline(always)]
    fn double(&self) -> Completed {
        let xx = self.x.square();
        let yy = self.y.square();
        let zz = self.z.square();
        let y = yy + xx;
        let z = yy - xx;
        Completed {
            x: (self.x + self.y).square() - y,
            y,
            z,
            t: zz + zz - z,
        }
    }

    // The eight-torsion points are exactly those that vanish after three
    // doublings.
    fn small_order(&self) -> bool {
        let point = self.double().projective().double().projective();
        let point = point.double().projective();
        point.x.equals(ZERO) && point.y.equals(point.z)
    }

    fn encode(&self) -> [u8; 32] {
        let inverse = self.z.invert();
        let mut out = (self.y * inverse).encode();
        // x and -x differ in parity, and x = 0 always has a clear sign bit.
        out[31] |= ((self.x * inverse).canonical()[0] as u8 & 1) << 7;
        out
    }
}

impl Point {
    fn decode(bytes: &[u8; 32]) -> Option<Self> {
        let sign = bytes[31] >> 7;
        let y = F::decode(bytes)?;
        let yy = y.square();
        let mut x = F::sqrt_ratio(yy - ONE, D * yy + ONE)?;
        let limbs = x.canonical();
        if limbs == ZERO.0 && sign != 0 {
            return None;
        }
        if limbs[0] & 1 != u64::from(sign) {
            x = ZERO - x;
        }
        Some(Self {
            x,
            y,
            z: ONE,
            t: x * y,
        })
    }

    fn projective(&self) -> Projective {
        Projective {
            x: self.x,
            y: self.y,
            z: self.z,
        }
    }

    fn negated(self) -> Self {
        Self {
            x: ZERO - self.x,
            t: ZERO - self.t,
            ..self
        }
    }

    fn cached(&self) -> Cached {
        Cached {
            sum: self.y + self.x,
            difference: self.y - self.x,
            z: self.z,
            t: self.t * (D + D),
        }
    }

    fn niels(&self) -> Niels {
        let inverse = self.z.invert();
        let (x, y) = (self.x * inverse, self.y * inverse);
        Niels {
            sum: y + x,
            difference: y - x,
            t: x * y * (D + D),
        }
    }

    // Subtraction swaps the two sums and negates 2dT.
    #[inline(always)]
    fn combine(&self, sum: F, difference: F, t: F, zz: F, negative: bool) -> Completed {
        let (sum, difference) = if negative {
            (difference, sum)
        } else {
            (sum, difference)
        };
        let a = (self.y + self.x) * sum;
        let b = (self.y - self.x) * difference;
        let c = t * self.t;
        let d = zz + zz;
        let (z, t) = if negative {
            (d - c, d + c)
        } else {
            (d + c, d - c)
        };
        Completed {
            x: a - b,
            y: a + b,
            z,
            t,
        }
    }

    #[inline(always)]
    fn add_cached(&self, rhs: &Cached, negative: bool) -> Completed {
        self.combine(rhs.sum, rhs.difference, rhs.t, self.z * rhs.z, negative)
    }

    #[inline(always)]
    fn add_niels(&self, rhs: &Niels, negative: bool) -> Completed {
        self.combine(rhs.sum, rhs.difference, rhs.t, self.z, negative)
    }

    // [1, 3, 5, ...] multiples.
    fn odd_multiples<const N: usize>(self) -> [Self; N] {
        let double = self.projective().double().extended().cached();
        let mut multiples = [self; N];
        for i in 1..N {
            multiples[i] = multiples[i - 1].add_cached(&double, false).extended();
        }
        multiples
    }
}

// The generator from RFC 8032 §5.1, with y = 4/5 and an even x.
const BASE: Point = Point {
    x: F([
        1738742601995546,
        1146398526822698,
        2070867633025821,
        562264141797630,
        587772402128613,
    ]),
    y: F([
        1801439850948184,
        1351079888211148,
        450359962737049,
        900719925474099,
        1801439850948198,
    ]),
    z: ONE,
    t: F([
        1841354044333475,
        16398895984059,
        755974180946558,
        900171276175154,
        1821297809914039,
    ]),
};

fn base_multiples() -> &'static [Niels; 64] {
    static TABLE: OnceLock<[Niels; 64]> = OnceLock::new();
    TABLE.get_or_init(|| BASE.odd_multiples::<64>().map(|point| point.niels()))
}

const L: [u8; 32] = [
    0xed, 0xd3, 0xf5, 0x5c, 0x1a, 0x63, 0x12, 0x58, 0xd6, 0x9c, 0xf7, 0xa2, 0xde, 0xf9, 0xde, 0x14,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x10,
];

// Reduce a little-endian hash modulo L in signed radix-2^21 limbs, where limb
// 12 has weight 2^252 = -(L - 2^252).
fn reduce_scalar(hash: &[u8; 64]) -> [u8; 32] {
    const FOLD: [i64; 6] = [666643, 470296, 654183, -997805, 136657, -683901];
    const LIMB: i64 = 1 << 21;
    fn fold(s: &mut [i64; 24], i: usize) {
        for (j, factor) in FOLD.into_iter().enumerate() {
            s[i - 12 + j] += s[i] * factor;
        }
        s[i] = 0;
    }
    // Rounded carries keep limbs within 2^20 of zero between folds.
    fn balance(s: &mut [i64; 24], range: std::ops::Range<usize>) {
        for start in [range.start, range.start + 1] {
            for i in (start..range.end).step_by(2) {
                let carry = (s[i] + LIMB / 2) >> 21;
                s[i + 1] += carry;
                s[i] -= carry * LIMB;
            }
        }
    }
    fn carry(s: &mut [i64; 24], end: usize) {
        for i in 0..end {
            s[i + 1] += s[i] >> 21;
            s[i] &= LIMB - 1;
        }
    }

    let mut s: [i64; 24] = std::array::from_fn(|i| {
        let bit = i * 21;
        let mut word = [0; 8];
        let bytes = &hash[bit / 8..(bit / 8 + 8).min(64)];
        word[..bytes.len()].copy_from_slice(bytes);
        let value = u64::from_le_bytes(word) >> (bit % 8);
        // The last limb keeps the remaining 29 bits.
        (if i == 23 {
            value
        } else {
            value & (LIMB as u64 - 1)
        }) as i64
    });
    for i in (18..24).rev() {
        fold(&mut s, i);
    }
    balance(&mut s, 6..17);
    for i in (12..18).rev() {
        fold(&mut s, i);
    }
    balance(&mut s, 0..12);
    fold(&mut s, 12);
    carry(&mut s, 12);
    fold(&mut s, 12);
    carry(&mut s, 11);

    let mut out = [0; 32];
    for (i, limb) in s[..12].iter().enumerate() {
        let bit = i * 21;
        for (byte, value) in out[bit / 8..]
            .iter_mut()
            .zip(((*limb as u64) << (bit % 8)).to_le_bytes())
        {
            *byte |= value;
        }
    }
    out
}

fn words(bytes: &[u8]) -> [u64; 4] {
    let mut words = [0; 4];
    for (word, chunk) in words.iter_mut().zip(bytes.chunks_exact(8)) {
        let mut value = [0; 8];
        value.copy_from_slice(chunk);
        *word = u64::from_le_bytes(value);
    }
    words
}

/// A canonical public key outside the small subgroup, with odd multiples of
/// its negation ready for verification.
#[derive(Clone, Debug)]
pub(crate) struct PreparedEd25519Key {
    encoded: [u8; 32],
    negated: Box<[Cached; 8]>,
}

impl PreparedEd25519Key {
    pub(crate) fn new(encoded: &[u8; 32]) -> Option<Self> {
        let point = Point::decode(encoded)?;
        if point.projective().small_order() {
            return None;
        }
        Some(Self {
            encoded: *encoded,
            negated: Box::new(
                point
                    .negated()
                    .odd_multiples::<8>()
                    .map(|point| point.cached()),
            ),
        })
    }

    pub(crate) fn verify(&self, message: &[u8], signature: &[u8; 64]) -> bool {
        let mut encoded = [0; 32];
        encoded.copy_from_slice(&signature[..32]);
        let s = &signature[32..];
        if s.iter().rev().ge(L.iter().rev()) || F::decode(&encoded).is_none() {
            return false;
        }
        let mut hash = Sha512::new();
        hash.update(&encoded);
        hash.update(&self.encoded);
        hash.update(message);
        let k = reduce_scalar(&hash.finalize());

        // [s]B - [k]A has to encode to exactly R. Computed encodings are
        // canonical, so no noncanonical or invalid R can match.
        let sum = self.combine(&words(s), &words(&k));
        !sum.small_order() && sum.encode() == encoded
    }

    // Both scalars are below L and fit in 253 bits.
    fn combine(&self, s: &[u64; 4], k: &[u64; 4]) -> Projective {
        let base = base_multiples();
        let first = wnaf::<256>(s, BASE_WIDTH);
        let second = wnaf::<256>(k, KEY_WIDTH);
        let mut sum = IDENTITY;
        let used = (0..256)
            .rev()
            .find(|&i| first[i] != 0 || second[i] != 0)
            .map_or(0, |i| i + 1);
        for i in (0..used).rev() {
            let mut next = sum.double();
            if first[i] != 0 {
                let entry = &base[usize::from(first[i].unsigned_abs() / 2)];
                next = next.extended().add_niels(entry, first[i] < 0);
            }
            if second[i] != 0 {
                let entry = &self.negated[usize::from(second[i].unsigned_abs() / 2)];
                next = next.extended().add_cached(entry, second[i] < 0);
            }
            sum = next.projective();
        }
        sum
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn verify(public_key: &[u8; 32], message: &[u8], signature: &[u8; 64]) -> bool {
        PreparedEd25519Key::new(public_key).is_some_and(|key| key.verify(message, signature))
    }

    #[test]
    fn reject_noncanonical_points_and_small_order_inputs() {
        let mut y = [0xff; 32];
        y[31] = 0x7f;
        for low in 0xed..=0xff {
            y[0] = low;
            assert!(Point::decode(&y).is_none());
        }
        let mut identity = [0; 32];
        identity[0] = 1;
        let mut sig = [0; 64];
        sig[..32].copy_from_slice(&identity);
        assert!(!verify(&identity, b"", &sig));
        identity[31] = 0x80;
        assert!(Point::decode(&identity).is_none());
        let mut minus_one = [0xff; 32];
        minus_one[0] = 0xec;
        assert!(Point::decode(&minus_one).is_none());
    }

    #[test]
    fn prepared_keys_exclude_every_small_order_point() {
        let decode = |hex: &str| -> [u8; 32] {
            crate::profile::decode_hex(hex, "test vector")
                .unwrap()
                .try_into()
                .unwrap()
        };
        // The eight canonical encodings of the torsion subgroup.
        for hex in [
            "0100000000000000000000000000000000000000000000000000000000000000",
            "ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
            "0000000000000000000000000000000000000000000000000000000000000000",
            "0000000000000000000000000000000000000000000000000000000000000080",
            "26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05",
            "26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc85",
            "c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a",
            "c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac03fa",
        ] {
            let encoded = decode(hex);
            let point = Point::decode(&encoded).unwrap();
            assert!(point.projective().small_order(), "{hex}");
            assert_eq!(point.projective().encode(), encoded);
            assert!(PreparedEd25519Key::new(&encoded).is_none(), "{hex}");
        }
        // y = 2 is not on the curve.
        let mut invalid = [0; 32];
        invalid[0] = 2;
        assert!(PreparedEd25519Key::new(&invalid).is_none());
        // RFC 8032 §5.1: the base point has y = 4/5 and an even x.
        let mut base = [0x66; 32];
        base[0] = 0x58;
        assert_eq!(BASE.projective().encode(), base);
        let point = Point::decode(&base).unwrap();
        assert!(point.x.equals(BASE.x) && point.y.equals(BASE.y));
        assert!(PreparedEd25519Key::new(&base).is_some());
    }

    #[test]
    fn small_order_and_noncanonical_nonces_never_verify() {
        // The key is [1]B, so s = k makes [s]B - [k]A the identity.
        let base = BASE.projective().encode();
        let key = PreparedEd25519Key::new(&base).unwrap();
        let mut identity = [0; 32];
        identity[0] = 1;
        let mut noncanonical = [0xff; 32];
        (noncanonical[0], noncanonical[31]) = (0xee, 0x7f);
        for nonce in [identity, noncanonical] {
            let mut hash = Sha512::new();
            hash.update(&nonce);
            hash.update(&base);
            hash.update(b"message");
            let mut signature = [0; 64];
            signature[..32].copy_from_slice(&nonce);
            signature[32..].copy_from_slice(&reduce_scalar(&hash.finalize()));
            assert!(!key.verify(b"message", &signature));
        }
        // The same construction with R = [r]B is an ordinary valid signature.
        let nonce = key.combine(&[7, 0, 0, 0], &[0; 4]).encode();
        let mut hash = Sha512::new();
        hash.update(&nonce);
        hash.update(&base);
        hash.update(b"message");
        let mut signature = [0; 64];
        signature[..32].copy_from_slice(&nonce);
        let mut wide = [0; 64];
        let mut carry = 7;
        for (out, byte) in wide.iter_mut().zip(reduce_scalar(&hash.finalize())) {
            carry += u16::from(byte);
            *out = carry as u8;
            carry >>= 8;
        }
        signature[32..].copy_from_slice(&reduce_scalar(&wide));
        assert!(key.verify(b"message", &signature));
    }

    // Shift and subtract, one bit at a time.
    fn reference_reduction(hash: &[u8; 64]) -> [u8; 32] {
        let mut value = [0u8; 32];
        for bit in (0..512).rev() {
            let mut carry = (hash[bit / 8] >> (bit % 8)) & 1;
            for byte in &mut value {
                let next = *byte >> 7;
                *byte = *byte << 1 | carry;
                carry = next;
            }
            if value.iter().rev().ge(L.iter().rev()) {
                let mut borrow = 0;
                for (byte, order) in value.iter_mut().zip(L) {
                    let next = i16::from(*byte) - i16::from(order) - borrow;
                    *byte = next as u8;
                    borrow = i16::from(next < 0);
                }
            }
        }
        value
    }

    #[test]
    fn scalar_reduction_agrees_with_long_division_at_every_boundary() {
        let wide = |low: &[u8; 32], high: &[u8; 32]| -> [u8; 64] {
            std::array::from_fn(|i| if i < 32 { low[i] } else { high[i - 32] })
        };
        let mut before = L;
        before[0] -= 1;
        let mut after = L;
        after[0] += 1;
        let one = std::array::from_fn(|i| u8::from(i == 0));
        assert_eq!(reduce_scalar(&[0; 64]), [0; 32]);
        assert_eq!(reduce_scalar(&wide(&before, &[0; 32])), before);
        assert_eq!(reduce_scalar(&wide(&L, &[0; 32])), [0; 32]);
        assert_eq!(reduce_scalar(&wide(&after, &[0; 32])), one);
        assert_eq!(reduce_scalar(&wide(&[0; 32], &L)), [0; 32]);
        let mut cases = vec![[0xff; 64], [0x80; 64], [0x7f; 64]];
        for low in [before, L, after, [0; 32], [0xff; 32]] {
            for high in [before, L, after, [0; 32], [0xff; 32]] {
                cases.push(wide(&low, &high));
            }
        }
        for bit in 0..512 {
            let mut power = [0; 64];
            power[bit / 8] = 1 << (bit % 8);
            cases.push(power);
        }
        let mut seed = [7; 64];
        for _ in 0..200 {
            seed = crate::crypto::sha512(&seed);
            cases.push(seed);
        }
        for case in cases {
            assert_eq!(reduce_scalar(&case), reference_reduction(&case), "{case:?}");
        }
    }
}
