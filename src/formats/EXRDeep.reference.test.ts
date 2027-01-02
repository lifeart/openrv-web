/**
 * Deep scanline images against files written by the OpenEXR library.
 */

import { describe, it, expect } from 'vitest';
import { decodeEXR, type EXRDecodeOptions } from './EXRDecoder';
import { EXR_DEEP_EXPECTED, EXR_DEEP_FILES } from '../../test/fixtures/exrDeepReferenceFiles';

function bytes(base64: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
}

async function expectImage(
  file: keyof typeof EXR_DEEP_FILES,
  expected: keyof typeof EXR_DEEP_EXPECTED,
  options?: EXRDecodeOptions,
): Promise<void> {
  const result = await decodeEXR(bytes(EXR_DEEP_FILES[file]).buffer, options);
  expect([result.width, result.height]).toEqual([7, 5]);
  expect(result.damage).toBeUndefined();
  const want = new Float32Array(bytes(EXR_DEEP_EXPECTED[expected]).buffer);
  expect(result.data.length).toBe(want.length);
  want.forEach((v, i) => expect(result.data[i]).toBeCloseTo(v, 6));
}

describe('deep EXR vs the OpenEXR library', () => {
  for (const compression of ['no', 'rle', 'zips'] as const) {
    it(`EXR-DEEPREF-001: composites by depth, ${compression} compression`, async () => {
      await expectImage(compression, 'rgba');
    });
  }

  it('EXR-DEEPREF-002: composites a layer with the alpha of the file', async () => {
    await expectImage('zips', 'light', { layer: 'light' });
  });

  it('EXR-DEEPREF-003: shows the nearest sample when there is no alpha', async () => {
    await expectImage('no_alpha', 'noAlpha');
  });

  it('EXR-DEEPREF-004: reads a deep part of a multi-part file', async () => {
    await expectImage('multi_part', 'rgba', { partIndex: 1 });
  });

  it.each([
    ['Z', 'z'],
    ['id', 'id'],
  ] as const)('EXR-DEEPREF-006: layer %s holds the value of the nearest sample', async (layer, expected) => {
    await expectImage('zips', expected, { layer });
  });

  it('EXR-DEEPREF-005: keeps the lines before the cut in a truncated file', async () => {
    const file = bytes(EXR_DEEP_FILES.zips);
    const whole = await decodeEXR(file.buffer);
    const cut = await decodeEXR(file.slice(0, file.length - 10).buffer);
    expect(cut.damage).toEqual({ missingBlocks: 1, totalBlocks: 5 });
    const rows = 4 * 7 * 4;
    expect(cut.data.slice(0, rows)).toEqual(whole.data.slice(0, rows));
    expect(cut.data.slice(rows)).toEqual(new Float32Array(7 * 4));
  });
});
