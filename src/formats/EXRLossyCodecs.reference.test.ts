/**
 * DWAA, DWAB, B44 and B44A against files written, and pixels decoded, by the
 * OpenEXR library itself.
 */

import { describe, it, expect } from 'vitest';
import { decodeEXR, EXRCompression } from './EXRDecoder';
import { getHalfToFloatTable } from './EXRHalf';
import { EXR_LOSSY_REFERENCE_FILES, type LossyReferenceFile } from '../../test/fixtures/exrLossyReferenceFiles';

function bytes(base64: string): ArrayBuffer {
  return Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)).buffer;
}

function referencePixels({ type, pixels }: LossyReferenceFile['channels'][string]): Float32Array {
  if (type === 'float32') return new Float32Array(bytes(pixels));
  const half = getHalfToFloatTable();
  return Float32Array.from(new Uint16Array(bytes(pixels)), (bits) => half[bits] ?? NaN);
}

/** Channels that DWA stores with loss: float rounding may differ from OpenEXR there by a step. */
function isLossyInDWA(channel: string): boolean {
  return /(^|\.)(R|G|B|Y|RY|BY)$/.test(channel);
}

const files = Object.entries(EXR_LOSSY_REFERENCE_FILES);

describe('EXR lossy codecs vs the OpenEXR library', () => {
  it('EXR-LOSSY-001: covers every lossy compression', async () => {
    const seen = new Set<EXRCompression>();
    for (const [, { file }] of files) seen.add((await decodeEXR(bytes(file))).header.compression);
    expect([...seen].sort()).toEqual([
      EXRCompression.B44,
      EXRCompression.B44A,
      EXRCompression.DWAA,
      EXRCompression.DWAB,
    ]);
  });

  for (const [name, { file, channels }] of files) {
    for (const [channel, reference] of Object.entries(channels)) {
      if (reference.type === 'uint32') continue; // not displayable
      it(`EXR-LOSSY-002: ${name}, channel ${channel}`, async () => {
        const { data, width, height, damage } = await decodeEXR(bytes(file), { channelRemapping: { red: channel } });
        expect(damage).toBeUndefined();
        const expected = referencePixels(reference);
        const isChroma = expected.length < width * height; // 2x2 subsampled
        expect(expected.length).toBe((width * height) / (isChroma ? 4 : 1));

        const tolerance = name.startsWith('dwa') && isLossyInDWA(channel) ? 0.006 : 0;
        let exact = 0;
        let worst = 0;
        for (let i = 0; i < expected.length; i++) {
          const x = isChroma ? (i % (width / 2)) * 2 : i % width;
          const y = isChroma ? Math.floor(i / (width / 2)) * 2 : Math.floor(i / width);
          const want = expected[i] ?? NaN;
          const got = data[(y * width + x) * 4] ?? NaN;
          if (got === want) exact++;
          else worst = Math.max(worst, Math.abs(got - want) / Math.max(Math.abs(want), 1e-3));
        }
        expect(worst).toBeLessThanOrEqual(tolerance);
        expect(exact / expected.length).toBeGreaterThan(0.98);
      });
    }
  }

  it('EXR-LOSSY-003: decodes at reduced size', async () => {
    const file = bytes(EXR_LOSSY_REFERENCE_FILES.dwaa_rgba_z_id?.file ?? '');
    const full = await decodeEXR(file);
    const reduced = await decodeEXR(file, { downscale: 2 });
    expect([reduced.width, reduced.height]).toEqual([Math.ceil(full.width / 2), Math.ceil(full.height / 2)]);
    const at = (x: number, y: number): number => full.data[(y * full.width + x) * 4] ?? NaN;
    expect(reduced.data[0]).toBeCloseTo((at(0, 0) + at(1, 0) + at(0, 1) + at(1, 1)) / 4, 5);
  });
});
