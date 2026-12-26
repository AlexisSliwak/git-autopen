//! RFC 8032 §5.1. Variable-time arithmetic for public verification inputs only.
use super::Sha512;

const MASK: u64 = (1 << 51) - 1;
const P: [u64; 5] = [MASK - 18, MASK, MASK, MASK, MASK];

// Canonical little-endian radix-2^51 limbs. Products including the folded
// terms fit in u128 because 2^255 = 19 modulo p.
#[derive(Clone, Copy, PartialEq, Eq)]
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

impl F {
    fn reduce(mut v: [u128; 5]) -> Self {
        // A product needs one wide pass, then at most two carry chains.
        loop {
            for i in 0..4 {
                v[i + 1] += v[i] >> 51;
                v[i] &= u128::from(MASK);
            }
            let carry = v[4] >> 51;
            if carry == 0 {
                break;
            }
            v[4] &= u128::from(MASK);
            v[0] += 19 * carry;
        }
        let mut limbs = v.map(|x| x as u64);
        if limbs[1..] == P[1..] && limbs[0] >= P[0] {
            limbs = [limbs[0] - P[0], 0, 0, 0, 0];
        }
        Self(limbs)
    }

    fn square(self) -> Self {
        self * self
    }

    fn sqrt_ratio(u: Self, v: Self) -> Option<Self> {
        // x = uv^3 (uv^7)^((p-5)/8), with exponent 2^252 - 3.
        let v3 = v.square() * v;
        let base = u * v3 * v3 * v;
        let mut power = ONE;
        for i in (0..252).rev() {
            power = power.square();
            if i != 1 {
                power = power * base;
            }
        }
        let x = u * v3 * power;
        let check = v * x.square();
        if check == u {
            Some(x)
        } else if check == ZERO - u {
            Some(x * SQRT_MINUS_ONE)
        } else {
            None
        }
    }
}

impl std::ops::Add for F {
    type Output = Self;
    fn add(self, rhs: Self) -> Self {
        Self::reduce(std::array::from_fn(|i| u128::from(self.0[i] + rhs.0[i])))
    }
}
impl std::ops::Sub for F {
    type Output = Self;
    fn sub(self, rhs: Self) -> Self {
        Self::reduce(std::array::from_fn(|i| {
            u128::from(self.0[i] + 2 * P[i] - rhs.0[i])
        }))
    }
}
impl std::ops::Mul for F {
    type Output = Self;
    fn mul(self, rhs: Self) -> Self {
        let mut v = [0; 5];
        for (i, x) in self.0.into_iter().enumerate() {
            for (j, y) in rhs.0.into_iter().enumerate() {
                let product = u128::from(x) * u128::from(y);
                if i + j < 5 {
                    v[i + j] += product;
                } else {
                    v[i + j - 5] += 19 * product;
                }
            }
        }
        Self::reduce(v)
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
const IDENTITY: Point = Point {
    x: ZERO,
    y: ONE,
    z: ONE,
    t: ZERO,
};

impl Point {
    fn decode(bytes: &[u8; 32]) -> Option<Self> {
        let sign = bytes[31] >> 7;
        let mut limbs = [0; 5];
        for i in 0..255 {
            limbs[i / 51] |= u64::from((bytes[i / 8] >> (i % 8)) & 1) << (i % 51);
        }
        if limbs.iter().rev().ge(P.iter().rev()) {
            return None;
        }
        let y = F(limbs);
        let yy = y.square();
        let mut x = F::sqrt_ratio(yy - ONE, D * yy + ONE)?;
        if x == ZERO && sign != 0 {
            return None;
        }
        if x.0[0] & 1 != u64::from(sign) {
            x = ZERO - x;
        }
        Some(Self {
            x,
            y,
            z: ONE,
            t: x * y,
        })
    }

    fn add(self, rhs: Self) -> Self {
        let a = (self.y - self.x) * (rhs.y - rhs.x);
        let b = (self.y + self.x) * (rhs.y + rhs.x);
        let c = self.t * rhs.t * (D + D);
        let zz = self.z * rhs.z;
        let d = zz + zz;
        let (e, f, g, h) = (b - a, d - c, d + c, b + a);
        Self {
            x: e * f,
            y: g * h,
            z: f * g,
            t: e * h,
        }
    }

    fn double(self) -> Self {
        let a = self.x.square();
        let b = self.y.square();
        let zz = self.z.square();
        let e = (self.x + self.y).square() - a - b;
        let g = b - a;
        let f = g - (zz + zz);
        let h = ZERO - a - b;
        Self {
            x: e * f,
            y: g * h,
            z: f * g,
            t: e * h,
        }
    }

    fn equals(self, rhs: Self) -> bool {
        self.x * rhs.z == rhs.x * self.z && self.y * rhs.z == rhs.y * self.z
    }

    fn small_order(self) -> bool {
        self.double().double().double().equals(IDENTITY)
    }
}

const L: [u8; 32] = [
    0xed, 0xd3, 0xf5, 0x5c, 0x1a, 0x63, 0x12, 0x58, 0xd6, 0x9c, 0xf7, 0xa2, 0xde, 0xf9, 0xde, 0x14,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x10,
];

fn reduce_scalar(hash: [u8; 64]) -> [u8; 32] {
    let mut k = [0u8; 32];
    for i in (0..512).rev() {
        let mut carry = (hash[i / 8] >> (i % 8)) & 1;
        for byte in &mut k {
            (*byte, carry) = ((*byte << 1) | carry, *byte >> 7);
        }
        // Previously k < L, so one subtraction suffices.
        if k.iter().rev().ge(L.iter().rev()) {
            let mut borrow = 0i16;
            for (byte, l) in k.iter_mut().zip(L) {
                let value = i16::from(*byte) - i16::from(l) - borrow;
                *byte = value as u8;
                borrow = i16::from(value < 0);
            }
        }
    }
    k
}

pub(super) fn verify(public_key: &[u8; 32], message: &[u8], signature: &[u8; 64]) -> bool {
    let (r_bytes, s) = signature.split_at(32);
    if s.iter().rev().ge(L.iter().rev()) {
        return false;
    }
    let mut base = [0x66; 32];
    base[0] = 0x58;
    let Ok(r_encoded) = r_bytes.try_into() else {
        return false;
    };
    let (Some(a), Some(r), Some(b)) = (
        Point::decode(public_key),
        Point::decode(r_encoded),
        Point::decode(&base),
    ) else {
        return false;
    };
    if a.small_order() || r.small_order() {
        return false;
    }
    let mut hash = Sha512::new();
    hash.update(r_bytes);
    hash.update(public_key);
    hash.update(message);
    let k = reduce_scalar(hash.finalize());

    // Compute [s]B - [k]A with a shared doubling chain.
    let neg_a = Point {
        x: ZERO - a.x,
        t: ZERO - a.t,
        ..a
    };
    let table = [IDENTITY, b, neg_a, b.add(neg_a)];
    let mut sum = IDENTITY;
    for i in (0..253).rev() {
        sum = sum.double();
        let index = ((s[i / 8] >> (i % 8)) & 1) | (((k[i / 8] >> (i % 8)) & 1) << 1);
        if index != 0 {
            sum = sum.add(table[index as usize]);
        }
    }
    sum.equals(r)
}

#[cfg(test)]
mod tests {
    use super::*;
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
}
