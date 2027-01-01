/**
 * EXRHalf - conversions between 16-bit half floats and JavaScript numbers,
 * shared by the EXR decoder, its codecs and the EXR writer.
 */

// Scratch for reading the bits of a float
const f32 = new Float32Array(1);
const u32 = new Uint32Array(f32.buffer);

/**
 * Convert a float to IEEE 754 half bits, rounding to nearest even.
 * Overflow becomes +/-Infinity; NaN stays NaN.
 */
export function floatToHalfBits(value: number): number {
  f32[0] = value;
  const x = u32[0] ?? 0;
  const sign = (x >>> 16) & 0x8000;
  const exp = (x >>> 23) & 0xff;
  const mant = x & 0x7fffff;

  if (exp === 0xff) {
    // Inf or NaN (keep a quiet-NaN bit so NaN does not become Inf)
    return sign | 0x7c00 | (mant ? 0x200 : 0);
  }
  const e = exp - 127 + 15;
  if (e >= 0x1f) return sign | 0x7c00; // overflow
  if (e <= 0) {
    // Subnormal half (or zero)
    if (e < -10) return sign;
    const m = mant | 0x800000;
    const shift = 14 - e;
    let half = m >>> shift;
    const rem = m & ((1 << shift) - 1);
    const halfway = 1 << (shift - 1);
    if (rem > halfway || (rem === halfway && (half & 1) !== 0)) half++;
    return sign | half;
  }
  let half = (e << 10) | (mant >>> 13);
  const rem = mant & 0x1fff;
  if (rem > 0x1000 || (rem === 0x1000 && (half & 1) !== 0)) half++; // may carry into exponent: still correct
  return sign | half;
}

/**
 * Convert half-precision float (16-bit) to single-precision float (32-bit)
 */
export function halfToFloat(h: number): number {
  const sign = (h & 0x8000) >> 15;
  const exponent = (h & 0x7c00) >> 10;
  const fraction = h & 0x03ff;

  if (exponent === 0) {
    if (fraction === 0) {
      // Zero
      return sign === 0 ? 0 : -0;
    }
    // Subnormal number
    const value = fraction / 1024;
    return sign === 0 ? value * Math.pow(2, -14) : -value * Math.pow(2, -14);
  }

  if (exponent === 31) {
    if (fraction === 0) {
      // Infinity
      return sign === 0 ? Infinity : -Infinity;
    }
    // NaN
    return NaN;
  }

  // Normalized number
  const value = 1 + fraction / 1024;
  const result = value * Math.pow(2, exponent - 15);
  return sign === 0 ? result : -result;
}

/** All 65536 half values as float32; a lookup is far faster than computing each sample. */
let halfToFloatTable: Float32Array | null = null;
export function getHalfToFloatTable(): Float32Array {
  if (!halfToFloatTable) {
    halfToFloatTable = new Float32Array(65536);
    for (let h = 0; h < 65536; h++) halfToFloatTable[h] = halfToFloat(h);
  }
  return halfToFloatTable;
}
