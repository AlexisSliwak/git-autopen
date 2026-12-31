//! Little-endian 64-bit limb arithmetic shared by the public verifiers.
//! Everything here is variable time and must only see public values.
use std::cmp::Ordering;

/// Parse a big-endian integer, or return `None` when it cannot fit.
pub(super) fn from_be(bytes: &[u8], out: &mut [u64]) -> Option<()> {
    let start = bytes.iter().position(|&byte| byte != 0);
    let bytes = &bytes[start.unwrap_or(bytes.len())..];
    if bytes.len() > out.len() * 8 {
        return None;
    }
    out.fill(0);
    for (i, &byte) in bytes.iter().rev().enumerate() {
        out[i / 8] |= u64::from(byte) << (i % 8 * 8);
    }
    Some(())
}

pub(super) fn less(a: &[u64], b: &[u64]) -> bool {
    a.iter().rev().cmp(b.iter().rev()) == Ordering::Less
}

pub(super) fn is_zero(a: &[u64]) -> bool {
    a.iter().all(|&limb| limb == 0)
}

#[inline(always)]
pub(super) fn add_assign(a: &mut [u64], b: &[u64]) -> bool {
    let mut carry = false;
    for (x, &y) in a.iter_mut().zip(b) {
        let (sum, first) = x.overflowing_add(y);
        let (sum, second) = sum.overflowing_add(u64::from(carry));
        *x = sum;
        carry = first | second;
    }
    carry
}

#[inline(always)]
pub(super) fn sub_assign(a: &mut [u64], b: &[u64]) -> bool {
    let mut borrow = false;
    for (x, &y) in a.iter_mut().zip(b) {
        let (difference, first) = x.overflowing_sub(y);
        let (difference, second) = difference.overflowing_sub(u64::from(borrow));
        *x = difference;
        borrow = first | second;
    }
    borrow
}

/// Double `a` modulo `m`, given `a < m`.
pub(super) fn double_mod(a: &mut [u64], m: &[u64]) {
    let mut carry = 0;
    for limb in a.iter_mut() {
        (*limb, carry) = ((*limb << 1) | carry, *limb >> 63);
    }
    if carry != 0 || !less(a, m) {
        sub_assign(a, m);
    }
}

/// `-m^-1 mod 2^64` for odd `m`. Newton's iteration doubles the correct bits.
pub(super) fn negated_inverse(m: u64) -> u64 {
    let mut inverse = m;
    for _ in 0..5 {
        inverse = inverse.wrapping_mul(2u64.wrapping_sub(m.wrapping_mul(inverse)));
    }
    inverse.wrapping_neg()
}

/// `R mod m` and `R^2 mod m`, where `R = 2^(64 * m.len())` and the top limb of
/// `m` is nonzero.
pub(super) fn montgomery_constants(m: &[u64], n0: u64) -> (Vec<u64>, Vec<u64>) {
    let limbs = m.len();
    let zeros = m[limbs - 1].leading_zeros();
    let mut one = vec![0; limbs];
    // The highest power of two below m, doubled until it reaches R.
    one[limbs - 1] = 1 << (63 - zeros);
    for _ in 0..=zeros {
        double_mod(&mut one, m);
    }
    // Squaring 2^limbs * R six times yields 2^(64 * limbs) * R = R^2.
    let mut square = one.clone();
    for _ in 0..limbs {
        double_mod(&mut square, m);
    }
    let mut next = vec![0; limbs];
    for _ in 0..6 {
        montgomery(&mut next, &square, &square, m, n0);
        std::mem::swap(&mut square, &mut next);
    }
    (one, square)
}

/// Set `t` to `a * b / R mod m`. One operand may be any value below `R` when
/// the other is below `m`. The result is always fully reduced.
#[inline(always)]
pub(super) fn montgomery(t: &mut [u64], a: &[u64], b: &[u64], m: &[u64], n0: u64) {
    let limbs = m.len();
    let (t, a, b) = (&mut t[..limbs], &a[..limbs], &b[..limbs]);
    t.fill(0);
    let mut high = 0;
    for &word in b {
        let mut carry = 0;
        for (limb, &x) in t.iter_mut().zip(a) {
            let v = u128::from(x) * u128::from(word) + u128::from(*limb) + u128::from(carry);
            *limb = v as u64;
            carry = (v >> 64) as u64;
        }
        let top = u128::from(high) + u128::from(carry);
        let q = t[0].wrapping_mul(n0);
        let mut carry = ((u128::from(q) * u128::from(m[0]) + u128::from(t[0])) >> 64) as u64;
        for j in 1..limbs {
            let v = u128::from(q) * u128::from(m[j]) + u128::from(t[j]) + u128::from(carry);
            t[j - 1] = v as u64;
            carry = (v >> 64) as u64;
        }
        let v = top + u128::from(carry);
        t[limbs - 1] = v as u64;
        high = (v >> 64) as u64;
    }
    if high != 0 || !less(t, m) {
        sub_assign(t, m);
    }
}

/// Signed sliding-window digits, least significant first. Each nonzero digit is
/// odd, below `2^(width - 1)` in magnitude and followed by `width - 1` zeros.
/// `LEN` must exceed the scalar's bit length by at least one.
pub(super) fn wnaf<const LEN: usize>(scalar: &[u64], width: usize) -> [i8; LEN] {
    let limb = |i: usize| scalar.get(i).copied().unwrap_or(0);
    let mut digits = [0; LEN];
    let size = 1i64 << width;
    let (mut position, mut carry) = (0, 0);
    while position < LEN {
        let (index, shift) = (position / 64, position % 64);
        let mut bits = limb(index) >> shift;
        if shift > 64 - width {
            bits |= limb(index + 1) << (64 - shift);
        }
        let window = carry + (bits as i64 & (size - 1));
        if window & 1 == 0 {
            position += 1;
            continue;
        }
        carry = i64::from(window >= size / 2);
        digits[position] = (window - carry * size) as i8;
        position += width;
    }
    digits
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn window_digits_reconstruct_the_scalar() {
        for scalar in [0u64, 1, 2, 15, 16, 0x8000_0000_0000_0001, u64::MAX] {
            for width in 2..=8 {
                let digits = wnaf::<66>(&[scalar], width);
                let mut value = 0i128;
                for &digit in digits.iter().rev() {
                    value = value * 2 + i128::from(digit);
                    assert!(digit == 0 || digit & 1 != 0);
                    assert!(i64::from(digit).abs() < 1 << (width - 1));
                }
                assert_eq!(value, i128::from(scalar), "width {width}");
                for (i, _) in digits.iter().enumerate().filter(|(_, d)| **d != 0) {
                    let end = digits.len().min(i + width);
                    assert!(digits[i + 1..end].iter().all(|&digit| digit == 0));
                }
            }
        }
    }

    #[test]
    fn montgomery_products_match_direct_arithmetic() {
        for m in [3u64, 0xffff_fffb, 0x8000_0000_0000_0001, u64::MAX] {
            let n0 = negated_inverse(m);
            assert_eq!(m.wrapping_mul(n0), u64::MAX);
            let (one, square) = montgomery_constants(&[m], n0);
            let radix = (1u128 << 64) % u128::from(m);
            assert_eq!(u128::from(one[0]), radix);
            assert_eq!(u128::from(square[0]), radix * radix % u128::from(m));
            for a in [0, 1, 2, m - 1, u64::MAX] {
                for b in [0, 1, m / 2, m - 1] {
                    let (mut form, mut out) = ([0], [0]);
                    // The first operand may exceed the modulus.
                    montgomery(&mut form, &[a], &square, &[m], n0);
                    montgomery(&mut out, &form, &[b], &[m], n0);
                    let expected = u128::from(a) * u128::from(b) % u128::from(m);
                    assert_eq!(u128::from(out[0]), expected);
                }
            }
        }
    }

    #[test]
    fn big_endian_input_is_bounded() {
        let mut out = [9; 2];
        assert!(from_be(&[1; 17], &mut out).is_none());
        from_be(&[], &mut out).unwrap();
        assert!(is_zero(&out));
        let mut bytes = vec![0; 20];
        bytes.extend(1..=16);
        from_be(&bytes, &mut out).unwrap();
        assert_eq!(out, [0x090a_0b0c_0d0e_0f10, 0x0102_0304_0506_0708]);
        assert!(less(&[u64::MAX, 0], &[0, 1]));
        assert!(!less(&[0, 1], &[0, 1]));
    }
}
