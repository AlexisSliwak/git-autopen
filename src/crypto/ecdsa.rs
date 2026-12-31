//! FIPS 186-4 §6.4 ECDSA over P-256, P-384 and P-521. Variable-time arithmetic
//! for public verification inputs only.
use super::limbs::{
    add_assign, from_be, is_zero, less, montgomery, montgomery_constants, negated_inverse,
    sub_assign, wnaf,
};
use std::sync::OnceLock;

const BASE_WIDTH: usize = 7;
const KEY_WIDTH: usize = 6;
// The P-521 order has 521 bits, plus one position for a final carry.
const DIGITS: usize = 522;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Curve {
    P256,
    P384,
    P521,
}

impl Curve {
    pub(crate) const fn coordinate_bytes(self) -> usize {
        match self {
            Self::P256 => 32,
            Self::P384 => 48,
            Self::P521 => 66,
        }
    }
}

struct Field<const N: usize> {
    modulus: [u64; N],
    n0: u64,
    one: [u64; N],
    square: [u64; N],
}

impl<const N: usize> Field<N> {
    fn new(modulus: [u64; N]) -> Self {
        let n0 = negated_inverse(modulus[0]);
        let (one, square) = montgomery_constants(&modulus, n0);
        Self {
            modulus,
            n0,
            one: std::array::from_fn(|i| one[i]),
            square: std::array::from_fn(|i| square[i]),
        }
    }

    #[inline]
    fn mul(&self, a: &[u64; N], b: &[u64; N]) -> [u64; N] {
        let mut out = [0; N];
        montgomery(&mut out, a, b, &self.modulus, self.n0);
        out
    }

    fn sqr(&self, a: &[u64; N]) -> [u64; N] {
        self.mul(a, a)
    }

    #[inline]
    fn add(&self, a: &[u64; N], b: &[u64; N]) -> [u64; N] {
        let mut out = *a;
        if add_assign(&mut out, b) || !less(&out, &self.modulus) {
            sub_assign(&mut out, &self.modulus);
        }
        out
    }

    #[inline]
    fn sub(&self, a: &[u64; N], b: &[u64; N]) -> [u64; N] {
        let mut out = *a;
        if sub_assign(&mut out, b) {
            add_assign(&mut out, &self.modulus);
        }
        out
    }

    fn form(&self, a: &[u64; N]) -> [u64; N] {
        self.mul(a, &self.square)
    }

    // Fermat inversion with a four-bit window. Both moduli are prime.
    fn invert(&self, a: &[u64; N]) -> [u64; N] {
        let mut exponent = self.modulus;
        exponent[0] -= 2;
        let mut table = [self.one; 16];
        for i in 1..16 {
            table[i] = self.mul(&table[i - 1], a);
        }
        let mut power = self.one;
        for i in (0..N * 16).rev() {
            for _ in 0..4 {
                power = self.sqr(&power);
            }
            let digit = (exponent[i / 16] >> (i % 16 * 4)) & 15;
            if digit != 0 {
                power = self.mul(&power, &table[digit as usize]);
            }
        }
        power
    }
}

#[derive(Clone, Copy, Debug)]
struct Affine<const N: usize> {
    x: [u64; N],
    y: [u64; N],
}

// x = X/Z^2 and y = Y/Z^3 in Montgomery form. Z = 0 is the point at infinity.
#[derive(Clone, Copy)]
struct Jacobian<const N: usize> {
    x: [u64; N],
    y: [u64; N],
    z: [u64; N],
}

struct Group<const N: usize> {
    p: Field<N>,
    n: Field<N>,
    b: [u64; N],
    bytes: usize,
    base: Vec<Affine<N>>,
}

impl<const N: usize> Group<N> {
    fn new(curve: Curve, [p, n, b, x, y]: [[u64; N]; 5]) -> Self {
        let p = Field::new(p);
        let generator = Affine {
            x: p.form(&x),
            y: p.form(&y),
        };
        let mut group = Self {
            b: p.form(&b),
            p,
            n: Field::new(n),
            bytes: curve.coordinate_bytes(),
            base: Vec::new(),
        };
        group.base = group.odd_multiples(generator, 1 << (BASE_WIDTH - 2));
        group
    }

    fn decode(&self, encoded: &[u8]) -> Option<Affine<N>> {
        let (&4, coordinates) = encoded.split_first()? else {
            return None;
        };
        if coordinates.len() != 2 * self.bytes {
            return None;
        }
        let (mut x, mut y) = ([0; N], [0; N]);
        from_be(&coordinates[..self.bytes], &mut x)?;
        from_be(&coordinates[self.bytes..], &mut y)?;
        let p = &self.p;
        if !less(&x, &p.modulus) || !less(&y, &p.modulus) {
            return None;
        }
        let point = Affine {
            x: p.form(&x),
            y: p.form(&y),
        };
        // y^2 = x^3 - 3x + b. A valid point has the full prime order because
        // each curve has cofactor one.
        let cube = p.mul(&p.sqr(&point.x), &point.x);
        let triple = p.add(&p.add(&point.x, &point.x), &point.x);
        let right = p.add(&p.sub(&cube, &triple), &self.b);
        (p.sqr(&point.y) == right).then_some(point)
    }

    // [1, 3, 5, ...] multiples with one shared inversion.
    fn odd_multiples(&self, point: Affine<N>, count: usize) -> Vec<Affine<N>> {
        let p = &self.p;
        let first = Jacobian {
            x: point.x,
            y: point.y,
            z: p.one,
        };
        let double = self.double(&first);
        // Work on the isomorphic curve where 2P is affine. Every later sum is
        // then a mixed addition, and one extra factor of Z maps it back.
        let zz = p.sqr(&double.z);
        let step = Affine {
            x: double.x,
            y: double.y,
        };
        let mut multiples = vec![Jacobian {
            x: p.mul(&point.x, &zz),
            y: p.mul(&point.y, &p.mul(&zz, &double.z)),
            z: p.one,
        }];
        for i in 1..count {
            let next = self.add(&multiples[i - 1], &step.x, &step.y);
            multiples.push(next);
        }
        let mut products = Vec::with_capacity(count);
        let mut product = p.one;
        for multiple in &mut multiples {
            multiple.z = p.mul(&multiple.z, &double.z);
            products.push(product);
            product = p.mul(&product, &multiple.z);
        }
        let mut inverse = p.invert(&product);
        let mut table = vec![point; count];
        for i in (0..count).rev() {
            let z = p.mul(&inverse, &products[i]);
            inverse = p.mul(&inverse, &multiples[i].z);
            let zz = p.sqr(&z);
            table[i] = Affine {
                x: p.mul(&multiples[i].x, &zz),
                y: p.mul(&multiples[i].y, &p.mul(&zz, &z)),
            };
        }
        table
    }

    // dbl-2001-b for a = -3. Infinity and points with Y = 0 yield Z = 0.
    fn double(&self, point: &Jacobian<N>) -> Jacobian<N> {
        let p = &self.p;
        let delta = p.sqr(&point.z);
        let gamma = p.sqr(&point.y);
        let beta = p.mul(&point.x, &gamma);
        let alpha = p.mul(&p.sub(&point.x, &delta), &p.add(&point.x, &delta));
        let alpha = p.add(&p.add(&alpha, &alpha), &alpha);
        let beta4 = p.add(&beta, &beta);
        let beta4 = p.add(&beta4, &beta4);
        let x = p.sub(&p.sqr(&alpha), &p.add(&beta4, &beta4));
        let z = p.sub(&p.sub(&p.sqr(&p.add(&point.y, &point.z)), &gamma), &delta);
        let gamma2 = p.add(&gamma, &gamma);
        let gamma4 = p.sqr(&gamma2);
        let y = p.sub(&p.mul(&alpha, &p.sub(&beta4, &x)), &p.add(&gamma4, &gamma4));
        Jacobian { x, y, z }
    }

    // Mixed addition, including the cases an adversarial signature can reach.
    fn add(&self, point: &Jacobian<N>, x: &[u64; N], y: &[u64; N]) -> Jacobian<N> {
        let p = &self.p;
        if is_zero(&point.z) {
            return Jacobian {
                x: *x,
                y: *y,
                z: p.one,
            };
        }
        let zz = p.sqr(&point.z);
        let h = p.sub(&p.mul(x, &zz), &point.x);
        let r = p.sub(&p.mul(y, &p.mul(&zz, &point.z)), &point.y);
        if is_zero(&h) {
            return if is_zero(&r) {
                self.double(point)
            } else {
                self.infinity()
            };
        }
        let hh = p.sqr(&h);
        let hhh = p.mul(&hh, &h);
        let v = p.mul(&point.x, &hh);
        let x = p.sub(&p.sub(&p.sqr(&r), &hhh), &p.add(&v, &v));
        let y = p.sub(&p.mul(&r, &p.sub(&v, &x)), &p.mul(&point.y, &hhh));
        Jacobian {
            x,
            y,
            z: p.mul(&point.z, &h),
        }
    }

    fn infinity(&self) -> Jacobian<N> {
        Jacobian {
            x: self.p.one,
            y: self.p.one,
            z: [0; N],
        }
    }

    fn add_digit(&self, sum: &mut Jacobian<N>, table: &[Affine<N>], digit: i8) {
        if digit != 0 {
            let entry = &table[usize::from(digit.unsigned_abs() / 2)];
            *sum = if digit > 0 {
                self.add(sum, &entry.x, &entry.y)
            } else {
                self.add(sum, &entry.x, &self.p.sub(&[0; N], &entry.y))
            };
        }
    }

    // [u1]G + [u2]Q with a shared doubling chain.
    fn combine(&self, key: &[Affine<N>], u1: &[u64; N], u2: &[u64; N]) -> Jacobian<N> {
        let first = wnaf::<DIGITS>(u1, BASE_WIDTH);
        let second = wnaf::<DIGITS>(u2, KEY_WIDTH);
        let used = (0..DIGITS)
            .rev()
            .find(|&i| first[i] != 0 || second[i] != 0)
            .map_or(0, |i| i + 1);
        let mut sum = self.infinity();
        for i in (0..used).rev() {
            sum = self.double(&sum);
            self.add_digit(&mut sum, &self.base, first[i]);
            self.add_digit(&mut sum, key, second[i]);
        }
        sum
    }

    fn scalar(&self, bytes: &[u8]) -> Option<[u64; N]> {
        let mut value = [0; N];
        if bytes.len() > self.bytes {
            return None;
        }
        from_be(bytes, &mut value)?;
        (!is_zero(&value) && less(&value, &self.n.modulus)).then_some(value)
    }

    fn verify(&self, key: &[Affine<N>], digest: &[u8], r: &[u8], s: &[u8]) -> bool {
        let (Some(r), Some(s)) = (self.scalar(r), self.scalar(s)) else {
            return false;
        };
        // Take the leftmost bits up to the order's size. No supported digest
        // is longer than P-521, and the other orders end on a byte boundary.
        let digest = &digest[..digest.len().min(self.bytes)];
        let mut z = [0; N];
        if from_be(digest, &mut z).is_none() {
            return false;
        }
        // Multiplying a plain value by one in Montgomery form gives a plain
        // product, including when z itself exceeds the order.
        let w = self.n.invert(&self.n.form(&s));
        let sum = self.combine(key, &self.n.mul(&z, &w), &self.n.mul(&r, &w));
        if is_zero(&sum.z) {
            return false;
        }
        // Compare X/Z^2 mod n with r without inverting Z. The coordinate can
        // be either r or r + n when that is still below p.
        let p = &self.p;
        let zz = p.sqr(&sum.z);
        if p.mul(&p.form(&r), &zz) == sum.x {
            return true;
        }
        let mut high = r;
        !add_assign(&mut high, &self.n.modulus)
            && less(&high, &p.modulus)
            && p.mul(&p.form(&high), &zz) == sum.x
    }
}

fn p256() -> &'static Group<4> {
    static GROUP: OnceLock<Group<4>> = OnceLock::new();
    GROUP.get_or_init(|| {
        Group::new(
            Curve::P256,
            [
                [
                    0xffffffffffffffff,
                    0x00000000ffffffff,
                    0x0000000000000000,
                    0xffffffff00000001,
                ],
                [
                    0xf3b9cac2fc632551,
                    0xbce6faada7179e84,
                    0xffffffffffffffff,
                    0xffffffff00000000,
                ],
                [
                    0x3bce3c3e27d2604b,
                    0x651d06b0cc53b0f6,
                    0xb3ebbd55769886bc,
                    0x5ac635d8aa3a93e7,
                ],
                [
                    0xf4a13945d898c296,
                    0x77037d812deb33a0,
                    0xf8bce6e563a440f2,
                    0x6b17d1f2e12c4247,
                ],
                [
                    0xcbb6406837bf51f5,
                    0x2bce33576b315ece,
                    0x8ee7eb4a7c0f9e16,
                    0x4fe342e2fe1a7f9b,
                ],
            ],
        )
    })
}

fn p384() -> &'static Group<6> {
    static GROUP: OnceLock<Group<6>> = OnceLock::new();
    GROUP.get_or_init(|| {
        Group::new(
            Curve::P384,
            [
                [
                    0x00000000ffffffff,
                    0xffffffff00000000,
                    0xfffffffffffffffe,
                    0xffffffffffffffff,
                    0xffffffffffffffff,
                    0xffffffffffffffff,
                ],
                [
                    0xecec196accc52973,
                    0x581a0db248b0a77a,
                    0xc7634d81f4372ddf,
                    0xffffffffffffffff,
                    0xffffffffffffffff,
                    0xffffffffffffffff,
                ],
                [
                    0x2a85c8edd3ec2aef,
                    0xc656398d8a2ed19d,
                    0x0314088f5013875a,
                    0x181d9c6efe814112,
                    0x988e056be3f82d19,
                    0xb3312fa7e23ee7e4,
                ],
                [
                    0x3a545e3872760ab7,
                    0x5502f25dbf55296c,
                    0x59f741e082542a38,
                    0x6e1d3b628ba79b98,
                    0x8eb1c71ef320ad74,
                    0xaa87ca22be8b0537,
                ],
                [
                    0x7a431d7c90ea0e5f,
                    0x0a60b1ce1d7e819d,
                    0xe9da3113b5f0b8c0,
                    0xf8f41dbd289a147c,
                    0x5d9e98bf9292dc29,
                    0x3617de4a96262c6f,
                ],
            ],
        )
    })
}

fn p521() -> &'static Group<9> {
    static GROUP: OnceLock<Group<9>> = OnceLock::new();
    GROUP.get_or_init(|| {
        Group::new(
            Curve::P521,
            [
                [
                    0xffffffffffffffff,
                    0xffffffffffffffff,
                    0xffffffffffffffff,
                    0xffffffffffffffff,
                    0xffffffffffffffff,
                    0xffffffffffffffff,
                    0xffffffffffffffff,
                    0xffffffffffffffff,
                    0x00000000000001ff,
                ],
                [
                    0xbb6fb71e91386409,
                    0x3bb5c9b8899c47ae,
                    0x7fcc0148f709a5d0,
                    0x51868783bf2f966b,
                    0xfffffffffffffffa,
                    0xffffffffffffffff,
                    0xffffffffffffffff,
                    0xffffffffffffffff,
                    0x00000000000001ff,
                ],
                [
                    0xef451fd46b503f00,
                    0x3573df883d2c34f1,
                    0x1652c0bd3bb1bf07,
                    0x56193951ec7e937b,
                    0xb8b489918ef109e1,
                    0xa2da725b99b315f3,
                    0x929a21a0b68540ee,
                    0x953eb9618e1c9a1f,
                    0x0000000000000051,
                ],
                [
                    0xf97e7e31c2e5bd66,
                    0x3348b3c1856a429b,
                    0xfe1dc127a2ffa8de,
                    0xa14b5e77efe75928,
                    0xf828af606b4d3dba,
                    0x9c648139053fb521,
                    0x9e3ecb662395b442,
                    0x858e06b70404e9cd,
                    0x00000000000000c6,
                ],
                [
                    0x88be94769fd16650,
                    0x353c7086a272c240,
                    0xc550b9013fad0761,
                    0x97ee72995ef42640,
                    0x17afbd17273e662c,
                    0x98f54449579b4468,
                    0x5c8a5fb42c7d1bd9,
                    0x39296a789a3bc004,
                    0x0000000000000118,
                ],
            ],
        )
    })
}

#[derive(Clone, Debug)]
enum Table {
    P256(Vec<Affine<4>>),
    P384(Vec<Affine<6>>),
    P521(Vec<Affine<9>>),
}

#[derive(Clone, Debug)]
pub(crate) struct PreparedEcdsaKey(Table);

impl PreparedEcdsaKey {
    /// Accept only an uncompressed SEC 1 point on the selected curve.
    pub(crate) fn new(curve: Curve, point: &[u8]) -> Option<Self> {
        fn table<const N: usize>(group: &Group<N>, point: &[u8]) -> Option<Vec<Affine<N>>> {
            Some(group.odd_multiples(group.decode(point)?, 1 << (KEY_WIDTH - 2)))
        }
        Some(Self(match curve {
            Curve::P256 => Table::P256(table(p256(), point)?),
            Curve::P384 => Table::P384(table(p384(), point)?),
            Curve::P521 => Table::P521(table(p521(), point)?),
        }))
    }

    pub(crate) fn curve(&self) -> Curve {
        match self.0 {
            Table::P256(_) => Curve::P256,
            Table::P384(_) => Curve::P384,
            Table::P521(_) => Curve::P521,
        }
    }

    /// Verify big-endian `r` and `s` no longer than one coordinate.
    pub(crate) fn verify(&self, digest: &[u8], r: &[u8], s: &[u8]) -> bool {
        match &self.0 {
            Table::P256(key) => p256().verify(key, digest, r, s),
            Table::P384(key) => p384().verify(key, digest, r, s),
            Table::P521(key) => p521().verify(key, digest, r, s),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hex(value: &str) -> Vec<u8> {
        crate::profile::decode_hex(value, "test vector").unwrap()
    }

    // Big-endian a + b, or a - b, for values of equal width.
    fn combine(a: &[u8], b: &[u8], subtract: bool) -> Vec<u8> {
        let mut carry = u16::from(subtract);
        let mut out = vec![0; a.len()];
        for i in (0..a.len()).rev() {
            let b = if subtract { !b[i] } else { b[i] };
            carry += u16::from(a[i]) + u16::from(b);
            out[i] = carry as u8;
            carry >>= 8;
        }
        assert_eq!(carry, u16::from(subtract));
        out
    }

    #[test]
    fn points_and_scalars_must_be_canonical_and_in_range() {
        // Computed separately. The tiny x leaves room for x + p in its width.
        for (curve, x, y, p, n, digest, r, s) in [
            (
                Curve::P256,
                5,
                "459243b9aa581806fe913bce99817ade11ca503c64d9a3c533415c083248fbcc",
                "ffffffff00000001000000000000000000000000ffffffffffffffffffffffff",
                "ffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551",
                "8487fc46f9c065dcf5d725e6f6c3b38cbc7922064ad7d68c9b7c04f50ac7dfb0",
                "002721582192eb1e1fa47ea99b08c5d93da43564dc76cba6591dc5e67b5dd0c4",
                "208b94f57a2ce6c648720462f83869d80a15beeacc78ab2513f5a5a84ff7e568",
            ),
            (
                Curve::P384,
                2,
                "732152442fb6ee5c3e6ce1d920c059bc623563814d79042b903ce60f1d4487fccd450a86da03f3e6ed525d02017bfdb3",
                "fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffeffffffff0000000000000000ffffffff",
                "ffffffffffffffffffffffffffffffffffffffffffffffffc7634d81f4372ddf581a0db248b0a77aecec196accc52973",
                "b0df67577cdd1ec0eb577778f9cce70bf8101d125d71edde784e3773cb99478e5d115f8ef412c8c89a10beb446e53a96",
                "00521aacc0766b6930fea715e6cf8baea466ee0f27c13add88cd0ace3cf48fa5a56d3fe29a762b051cbabe3da37e80d8",
                "dcd40b5bfb815bc2fded6a0d6b8e3ea863947ba170ec85684553b46c3767d40d501b73beb8fb97c62100e1ce18f425dd",
            ),
            (
                Curve::P521,
                1,
                "0010e59be93c4f269c0269c79e2afd65d6aeaa9b701eacc194fb3ee03df47849bf550ec636ebee0ddd4a16f1cd9406605af38f584567770e3f272d688c832e843564",
                "01ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
                "01fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffa51868783bf2f966b7fcc0148f709a5d03bb5c9b8899c47aebb6fb71e91386409",
                "96069eb74ce2ba5fbcbd9806decdf4f3e6d7bde3cd09ba4cc57fff098fdbba933c6810235685b14f0c5abe3653b0b53b2be2fb7da5029adf351f4c37b806a469",
                "00a4baf3c9fa53263465788bf1ee8d3f691269cdfec25091fbf8676e8e8a13734e4a1984d9d6521e62bf4d92fd1793906aeca7f4afbe3faf30602f5b5ed33cf5bdc9",
                "00827664ef06098f21f0904d6e9a4475a9d4154b032d15406d0439c09d8973833951a8f9028e583d2912e725c4bc1d70b0b1df48f0ee67055d2e1c903558b2d62ca0",
            ),
        ] {
            let width = curve.coordinate_bytes();
            let [y, p, n, digest, r, s] = [y, p, n, digest, r, s].map(hex);
            let mut small = vec![0; width];
            small[width - 1] = x;
            let point = |prefix: u8, x: &[u8], y: &[u8]| [&[prefix], x, y].concat();
            let encoded = point(4, &small, &y);
            let key = PreparedEcdsaKey::new(curve, &encoded).unwrap();
            assert_eq!(key.curve(), curve);

            let mut wrong = y.clone();
            wrong[width - 1] ^= 1;
            for bad in [
                Vec::new(),
                vec![0],
                encoded[1..].to_vec(),
                encoded[..2 * width].to_vec(),
                point(4, &small, &[&y[..], &[0]].concat()),
                point(2, &small, &[]),
                point(3, &small, &[]),
                point(0, &small, &y),
                point(6, &small, &y),
                point(4, &small, &wrong),
                point(4, &combine(&small, &p, false), &y),
                point(4, &vec![0; width], &vec![0; width]),
                point(4, &p, &y),
            ] {
                assert!(PreparedEcdsaKey::new(curve, &bad).is_none(), "{bad:02x?}");
            }
            for other in [Curve::P256, Curve::P384, Curve::P521] {
                let accepted = PreparedEcdsaKey::new(other, &encoded).is_some();
                assert_eq!(accepted, other == curve);
            }

            assert!(key.verify(&digest, &r, &s));
            // Both s and n - s satisfy the equation. Neither GnuPG nor OpenSSH
            // requires the lower one.
            assert!(key.verify(&digest, &r, &combine(&n, &s, true)));
            let first = r.iter().position(|byte| *byte != 0).unwrap();
            assert!(first > 0 && key.verify(&digest, &r[first..], &s));
            if digest.len() == width {
                let longer = [&digest[..], b"ignored"].concat();
                assert!(key.verify(&longer, &r, &s));
            }
            let mut changed = digest.clone();
            changed[digest.len() - 1] ^= 1;
            assert!(!key.verify(&changed, &r, &s));
            assert!(!key.verify(&digest[..digest.len() - 1], &r, &s));
            assert!(!key.verify(&digest, &s, &r));
            let zero = vec![0; width];
            let long = |value: &[u8]| [&[0], value].concat();
            for (r, s) in [
                (&zero, &s),
                (&r, &zero),
                (&n, &s),
                (&r, &n),
                (&p, &s),
                (&vec![0xff; width], &s),
                (&Vec::new(), &s),
                (&r, &Vec::new()),
                (&long(&r), &s),
                (&r, &long(&s)),
                (&r[..width - 1].to_vec(), &s),
                (&r, &s[..width - 1].to_vec()),
            ] {
                assert!(!key.verify(&digest, r, s), "{r:02x?} {s:02x?}");
            }
        }
    }
}
