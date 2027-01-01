/**
 * EXR DWA Codec Unit Tests
 *
 * Decoding of real files is covered in EXRLossyCodecs.reference.test.ts.
 */

import { describe, it, expect } from 'vitest';
import { EXRPixelType, type BlockChannel, type BlockContext } from './EXRBlockLayout';
import {
  decompressDWA,
  getDWAToLinearTable,
  inverseDCT8x8,
  parseDWABlockHeader,
  ZIGZAG_ORDER,
  type DWABlockHeader,
} from './EXRDWACodec';
import { floatToHalfBits, halfToFloat } from './EXRHalf';

const HEADER_KEYS: (keyof DWABlockHeader)[] = [
  'version',
  'unknownUncompressedSize',
  'unknownCompressedSize',
  'acCompressedSize',
  'dcCompressedSize',
  'rleCompressedSize',
  'rleUncompressedSize',
  'rleRawSize',
  'totalAcUncompressedCount',
  'totalDcUncompressedCount',
  'acCompression',
];

/** 11 little-endian uint64 values, as OpenEXR writes them. */
function makeHeader(fields: Partial<DWABlockHeader> = {}): Uint8Array {
  const bytes = new Uint8Array(88);
  const view = new DataView(bytes.buffer);
  HEADER_KEYS.forEach((key, i) => view.setBigUint64(i * 8, BigInt(fields[key] ?? 0), true));
  return bytes;
}

/** A zlib stream that stores `data` uncompressed. */
function storeZlib(data: Uint8Array): Uint8Array {
  let a = 1;
  let b = 0;
  for (const byte of data) {
    a = (a + byte) % 65521;
    b = (b + a) % 65521;
  }
  const n = data.length;
  return new Uint8Array([
    ...[0x78, 0x01, 0x01, n & 0xff, n >> 8, ~n & 0xff, (~n >> 8) & 0xff],
    ...data,
    ...[b >> 8, b & 0xff, a >> 8, a & 0xff],
  ]);
}

/** Undo `reconstructPredictor`: split even and odd bytes, then store differences. */
function applyPredictor(data: Uint8Array): Uint8Array {
  const split = new Uint8Array([...data.filter((_, i) => i % 2 === 0), ...data.filter((_, i) => i % 2 === 1)]);
  return split.map((v, i) => (i === 0 ? v : (v - (split[i - 1] ?? 0) + 128) & 0xff));
}

function bytesOf(values: number[]): Uint8Array {
  return new Uint8Array(new Uint16Array(values).buffer);
}

function channel(name: string, pixelType: EXRPixelType, nx: number, ny: number): BlockChannel {
  const size = pixelType === EXRPixelType.HALF ? 2 : 4;
  return { name, pixelType, size, xSampling: 1, ySampling: 1, nx, ny, pLinear: false };
}

function context(width: number, numLines: number, channels: [string, EXRPixelType][]): BlockContext {
  return {
    xMin: 0,
    width,
    y0: 0,
    numLines,
    channels: channels.map(([name, type]) => channel(name, type, width, numLines)),
  };
}

const { HALF, UINT } = EXRPixelType;

describe('EXRDWACodec', () => {
  describe('inverseDCT8x8', () => {
    /** The textbook definition, used as the reference. */
    function slowInverse(coeffs: Float32Array): number[] {
      const scale = (k: number): number => (k === 0 ? Math.SQRT1_2 : 1) / 2;
      const wave = (x: number, k: number): number => scale(k) * Math.cos(((2 * x + 1) * k * Math.PI) / 16);
      return Array.from({ length: 64 }, (_, i) => {
        let sum = 0;
        coeffs.forEach((c, k) => (sum += c * wave(i >> 3, k >> 3) * wave(i & 7, k & 7)));
        return sum;
      });
    }

    it('DWAB-001: matches the definition of the inverse DCT', () => {
      const coeffs = new Float32Array(64).map((_, i) => Math.sin(i * 1.7) * 3);
      const expected = slowInverse(coeffs);
      inverseDCT8x8(coeffs);
      coeffs.forEach((v, i) => expect(v).toBeCloseTo(expected[i] ?? NaN, 4));
    });

    it('DWAB-001b: gives the same result when empty rows are skipped', () => {
      const all = new Float32Array(64);
      for (let i = 0; i < 24; i++) all[i] = Math.cos(i);
      const skipped = all.slice();
      inverseDCT8x8(all);
      inverseDCT8x8(skipped, 3);
      expect(skipped).toEqual(all);
    });

    it('DWAB-002: ZIGZAG_ORDER walks the block along its diagonals', () => {
      expect(new Set(ZIGZAG_ORDER).size).toBe(64);
      for (let i = 1; i < 64; i++) {
        const [a, b] = [ZIGZAG_ORDER[i - 1] ?? 0, ZIGZAG_ORDER[i] ?? 0];
        const diagonalStep = (b >> 3) + (b & 7) - (a >> 3) - (a & 7);
        expect([0, 1]).toContain(diagonalStep);
      }
    });
  });

  describe('getDWAToLinearTable', () => {
    const toLinear = (v: number): number => halfToFloat(getDWAToLinearTable()[floatToHalfBits(v)] ?? 0);

    it('DWAB-003: is a 2.2 gamma up to 1 and exponential above', () => {
      expect(toLinear(0)).toBe(0);
      expect(toLinear(0.5)).toBeCloseTo(0.5 ** 2.2, 3);
      expect(toLinear(1)).toBe(1);
      expect(toLinear(2)).toBeCloseTo(Math.exp(2.2), 1);
    });

    it('DWAB-003b: keeps the sign and turns NaN and infinity into 0', () => {
      expect(toLinear(-0.5)).toBe(-toLinear(0.5));
      expect(toLinear(NaN)).toBe(0);
      expect(toLinear(Infinity)).toBe(0);
    });
  });

  describe('parseDWABlockHeader', () => {
    it('DWAB-004: reads all 11 fields as little-endian integers', () => {
      const fields = Object.fromEntries(HEADER_KEYS.map((key, i) => [key, i === 0 ? 2 : i * 1000]));
      const { header, dataOffset } = parseDWABlockHeader(makeHeader(fields));
      expect(header).toEqual(fields);
      expect(dataOffset).toBe(88);
    });

    it('DWAB-004b: accepts versions 0 to 2 and rejects later ones', () => {
      for (const version of [0, 1, 2]) {
        expect(parseDWABlockHeader(makeHeader({ version })).header.version).toBe(version);
      }
      expect(() => parseDWABlockHeader(makeHeader({ version: 3 }))).toThrow('Unsupported DWA version: 3');
    });

    it('DWAB-004c: rejects a block that is too small or has absurd sizes', () => {
      expect(() => parseDWABlockHeader(new Uint8Array(50))).toThrow('too small');
      const huge = makeHeader();
      huge.fill(0xff, 24, 32);
      expect(() => parseDWABlockHeader(huge)).toThrow('invalid block header');
    });
  });

  describe('decompressDWA', () => {
    /** An 8x8 image of R, G and B, each flat: one DC value per channel, no AC values. */
    function flatRGBBlock(version: number, rules: Uint8Array, dc: [number, number, number]): Uint8Array {
      const acPacked = storeZlib(bytesOf([0xff00, 0xff00, 0xff00]));
      const dcPacked = storeZlib(applyPredictor(bytesOf(dc.map((v) => floatToHalfBits(v * 8)))));
      const header = makeHeader({
        version,
        acCompressedSize: acPacked.length,
        dcCompressedSize: dcPacked.length,
        totalAcUncompressedCount: 3,
        totalDcUncompressedCount: 3,
        acCompression: 1,
      });
      return new Uint8Array([...header, ...rules, ...acPacked, ...dcPacked]);
    }

    const noRules = new Uint8Array(0);

    /** First pixel of every channel of an 8x8 block. */
    async function firstPixel(block: Uint8Array, names: string[]): Promise<number[]> {
      const ctx = context(
        8,
        8,
        names.map((n) => [n, HALF]),
      );
      const out = new DataView((await decompressDWA(block, 8 * 8 * 2 * names.length, ctx)).buffer);
      return names.map((_, c) => halfToFloat(out.getUint16(c * 16, true)));
    }

    it('DWAB-005: version 1 uses the built-in rules, whatever the case of the names', async () => {
      // Y' = 0.5 without chroma is a grey of 0.5 ^ 2.2
      const block = flatRGBBlock(1, noRules, [0.5, 0, 0]);
      for (const names of [
        ['B', 'G', 'R'],
        ['blue', 'Green', 'RED'],
      ]) {
        for (const v of await firstPixel(block, names)) expect(v).toBeCloseTo(0.5 ** 2.2, 3);
      }
    });

    it('DWAB-005b: converts chroma to R, G and B in the right channels', async () => {
      const [cb, cr] = [0.1, 0.05];
      const [b = 0, g = 0, r = 0] = await firstPixel(flatRGBBlock(1, noRules, [0.5, cb, cr]), ['B', 'G', 'R']);
      expect(r).toBeCloseTo((0.5 + 1.5747 * cr) ** 2.2, 3);
      expect(g).toBeCloseTo((0.5 - 0.1873 * cb - 0.4682 * cr) ** 2.2, 3);
      expect(b).toBeCloseTo((0.5 + 1.8556 * cb) ** 2.2, 3);
    });

    it('DWAB-005c: version 2 uses the rules stored in the block', async () => {
      // "P", "Q" and "S" as lossy channels outside a triple: each has its own DC value
      const text = new TextEncoder();
      const rules = ['P', 'Q', 'S'].flatMap((name) => [...text.encode(name), 0, 1 << 2, HALF]);
      const stored = new Uint8Array([rules.length + 2, 0, ...rules]);
      const values = await firstPixel(flatRGBBlock(2, stored, [0.5, 0.25, 0.75]), ['P', 'Q', 'S']);
      [0.5, 0.25, 0.75].forEach((v, i) => expect(values[i]).toBeCloseTo(v ** 2.2, 3));
    });

    it('DWAB-005d: does not mix channels of different layers into one triple', async () => {
      const values = await firstPixel(flatRGBBlock(1, noRules, [0.5, 0.25, 0.75]), ['a.R', 'b.G', 'c.B']);
      [0.5, 0.25, 0.75].forEach((v, i) => expect(values[i]).toBeCloseTo(v ** 2.2, 3));
    });

    it('DWAB-006: copies channels without a rule unchanged', async () => {
      const ids = new Uint8Array(new Uint32Array([1, 70000, 3, 4_000_000_000]).buffer);
      const packed = storeZlib(ids);
      const header = makeHeader({
        version: 1,
        unknownCompressedSize: packed.length,
        unknownUncompressedSize: ids.length,
      });
      const block = new Uint8Array([...header, ...packed]);
      expect(await decompressDWA(block, ids.length, context(2, 2, [['id', UINT]]))).toEqual(ids);
    });

    it('DWAB-006b: rejects blocks whose parts do not fit', async () => {
      const ctx = context(8, 8, [['Y', HALF]]);
      await expect(decompressDWA(makeHeader({ version: 1, acCompressedSize: 10000 }), 128, ctx)).rejects.toThrow(
        'sub-block sizes exceed',
      );
      await expect(decompressDWA(makeHeader({ version: 1, rleRawSize: 2 ** 40 }), 128, ctx)).rejects.toThrow(
        'do not fit the image',
      );
      // No DC value for the only 8x8 block
      await expect(decompressDWA(makeHeader({ version: 1 }), 128, ctx)).rejects.toThrow('truncated DC data');
    });

    it('DWAB-006c: rejects broken channel rules', async () => {
      const ctx = context(8, 8, [['Y', HALF]]);
      for (const rules of [[], [1, 0], [40, 0, 82], [5, 0, 82, 82, 82], [6, 0, 82, 0, 0xff, 1]]) {
        const block = new Uint8Array([...makeHeader({ version: 2 }), ...rules]);
        await expect(decompressDWA(block, 128, ctx)).rejects.toThrow('invalid channel rules');
      }
    });
  });
});
