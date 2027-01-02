/**
 * HTJ2K compression in files written by the OpenEXR library.
 */

import { describe, it, expect } from 'vitest';
import { decodeEXR, EXRCompression } from './EXRDecoder';
import { decompressHT } from './EXRHTCodec';
import { EXRPixelType, type BlockContext } from './EXRBlockLayout';
import { EXR_HT_FILES } from '../../test/fixtures/exrHTReferenceFiles';

const W = 21;
const H = 40;

const load = (name: keyof typeof EXR_HT_FILES): ArrayBuffer =>
  Uint8Array.from(atob(EXR_HT_FILES[name]), (c) => c.charCodeAt(0)).buffer;

/** Channel number k, as written by the script. */
const value = (k: number, x: number, y: number) => (((x * 7 + y * 3 + k * 5) % 23) - 8) * 2 ** (k - 3);

/** The image with these channel numbers, or null for 1, in R, G, B and A. */
function image(...channels: [number, number, number, number | null] | [number, number, null, null]): Float32Array {
  const out = new Float32Array(W * H * 4);
  for (let i = 0; i < out.length; i++) {
    const k = channels[i % 4];
    const pixel = i >> 2;
    out[i] = k === null || k === undefined ? 1 : value(k, pixel % W, Math.floor(pixel / W));
  }
  return out;
}

describe('EXR HTJ2K compression vs files from the OpenEXR library', () => {
  it.each([
    ['rgba32', EXRCompression.HTJ2K32],
    ['rgba256', EXRCompression.HTJ2K256],
    ['tiled', EXRCompression.HTJ2K32],
  ] as const)('EXR-HT-001: %s is read without loss', async (name, compression) => {
    const result = await decodeEXR(load(name));

    expect(result.header.compression).toBe(compression);
    expect([result.width, result.height]).toEqual([W, H]);
    expect(result.data).toEqual(image(0, 1, 2, 3));
  });

  it('EXR-HT-002: NaN, infinity and the largest half survive', async () => {
    const { data } = await decodeEXR(load('special'));
    expect([0, 4, 8, 12, 16].map((i) => data[i])).toEqual([NaN, Infinity, -Infinity, 65504, value(0, 4, 0)]);
  });

  it('EXR-HT-003: channels that share no color transform are kept apart', async () => {
    const { data } = await decodeEXR(load('motion'));
    const expected = image(0, 1, null, null);
    for (let i = 0; i < data.length; i += 4) {
      expect([data[i], data[i + 1]]).toEqual([expected[i], expected[i + 1]]);
    }
  });

  it('EXR-HT-004: a 32-bit channel does not get in the way of the image, but cannot be shown', async () => {
    const { data } = await decodeEXR(load('depth'));
    expect(data).toEqual(image(0, 1, 2, 3));

    await expect(decodeEXR(load('depth'), { layer: 'Z' })).rejects.toThrow(/Cannot show Z: .*only 16-bit channels/);
  });

  describe('damaged chunks', () => {
    const half = { pixelType: EXRPixelType.HALF, size: 2, xSampling: 1, ySampling: 1, nx: 4, ny: 4, pLinear: false };
    const ctx: BlockContext = { xMin: 0, width: 4, y0: 0, numLines: 4, channels: [{ name: 'Y', ...half }] };
    const header = [0x48, 0x54, 0, 0, 0, 4, 0, 1, 0, 0];

    it.each([
      ['no header', [1, 2, 3], 'missing chunk header'],
      ['another magic number', [0, 0, ...header.slice(2), 1], 'missing chunk header'],
      ['another number of channels', [0x48, 0x54, 0, 0, 0, 6, 0, 2, 0, 0, 0, 1, 9], '2 components for 1 channels'],
      ['a header longer than the chunk', [0x48, 0x54, 0, 0, 1, 0, 0, 1, 0, 0, 9], 'bad chunk header size'],
      ['a channel that is not there', [0x48, 0x54, 0, 0, 0, 4, 0, 1, 0, 7, 9], 'bad channel map'],
      ['no codestream', [...header, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16], 'HTJ2K:'],
    ])('EXR-HT-005: %s is an error', async (_name, bytes, message) => {
      await expect(decompressHT(new Uint8Array(bytes), 32, ctx)).rejects.toThrow(message);
    });
  });
});
