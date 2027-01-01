/**
 * Damaged and unfinished EXR files: the blocks that can be read are shown,
 * the rest is transparent black, and the result says how much is missing.
 */

import { describe, it, expect } from 'vitest';
import { decodeEXR, exrToIPImage, type EXRDecodeResult } from './EXRDecoder';
import { EXR_REFERENCE_FILES } from '../../test/fixtures/exrReferenceFiles';

function load(name: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(EXR_REFERENCE_FILES[name] ?? ''), (c) => c.charCodeAt(0));
}

/** Position of the offset table of a single-part file: right after the header. */
function offsetTableStart(file: Uint8Array): number {
  let pos = 8;
  while (file[pos] !== 0) {
    pos = file.indexOf(0, pos) + 1; // name
    pos = file.indexOf(0, pos) + 1; // type
    pos += 4 + new DataView(file.buffer).getInt32(pos, true);
  }
  return pos + 1;
}

/** File offsets of the chunks. */
function chunkOffsets(file: Uint8Array, count: number): number[] {
  const view = new DataView(file.buffer);
  const start = offsetTableStart(file);
  return Array.from({ length: count }, (_, i) => Number(view.getBigUint64(start + i * 8, true)));
}

function row(result: EXRDecodeResult, y: number): number[] {
  return Array.from(result.data.subarray(y * result.width * 4, (y + 1) * result.width * 4));
}

/** Rows from..to of `result` equal those of `whole`, or are empty. */
function expectRows(
  result: EXRDecodeResult,
  whole: EXRDecodeResult,
  from: number,
  to: number,
  kind: 'intact' | 'empty',
): void {
  for (let y = from; y < to; y++) {
    expect(row(result, y)).toEqual(kind === 'intact' ? row(whole, y) : new Array(result.width * 4).fill(0));
  }
}

describe('damaged EXR files', () => {
  // 10x37 ZIP: blocks of 16, 16 and 5 lines
  const H = 37;

  it('EXR-DMG-001: reports no damage for intact files', async () => {
    for (const name of ['rgb_zip_inc', 'rgb_piz_dec', 'tiled_zip', 'mp_zip', 'yc_zip_dec']) {
      const result = await decodeEXR(load(name).buffer);
      expect(result.damage).toBeUndefined();
      expect(exrToIPImage(result).metadata.attributes?.exrDamage).toBeUndefined();
    }
  });

  it('EXR-DMG-002: keeps the blocks before the cut in a truncated file', async () => {
    const file = load('rgb_zip_inc');
    const whole = await decodeEXR(file.buffer);
    const [, , third = 0] = chunkOffsets(file, 3);
    const result = await decodeEXR(file.slice(0, third + 20).buffer);
    expect(result.damage).toEqual({ missingBlocks: 1, totalBlocks: 3 });
    expectRows(result, whole, 0, 32, 'intact');
    expectRows(result, whole, 32, H, 'empty');
    expect(exrToIPImage(result).metadata.attributes?.exrDamage).toEqual(result.damage);
  });

  it('EXR-DMG-003: reads an unfinished file, whose offset table is still zero', async () => {
    const file = load('rgb_zip_inc');
    const whole = await decodeEXR(file.buffer);
    const [, , third = 0] = chunkOffsets(file, 3);
    file.fill(0, offsetTableStart(file), offsetTableStart(file) + 3 * 8);
    const result = await decodeEXR(file.slice(0, third).buffer);
    expect(result.damage).toEqual({ missingBlocks: 1, totalBlocks: 3 });
    expectRows(result, whole, 0, 32, 'intact');
  });

  it('EXR-DMG-004: skips one corrupt block in the middle', async () => {
    const file = load('rgb_zip_inc');
    const whole = await decodeEXR(file.buffer);
    const [, second = 0] = chunkOffsets(file, 3);
    file.fill(0xff, second + 8, second + 28); // zlib header and first bytes
    const result = await decodeEXR(file.buffer);
    expect(result.damage).toEqual({ missingBlocks: 1, totalBlocks: 3 });
    expectRows(result, whole, 0, 16, 'intact');
    expectRows(result, whole, 16, 32, 'empty');
    expectRows(result, whole, 32, H, 'intact');
  });

  it('EXR-DMG-005: puts the blocks of a DECREASING_Y file in the right place', async () => {
    const file = load('rgb_zip_dec');
    const whole = await decodeEXR(file.buffer);
    // The first line block is written last
    const [first = 0] = chunkOffsets(file, 3);
    const result = await decodeEXR(file.slice(0, first + 20).buffer);
    expect(result.damage).toEqual({ missingBlocks: 1, totalBlocks: 3 });
    expectRows(result, whole, 0, 16, 'empty');
    expectRows(result, whole, 16, H, 'intact');
  });

  it('EXR-DMG-006: does not darken reduced rows that lack some lines', async () => {
    const file = load('rgb_zip_inc');
    const [, , third = 0] = chunkOffsets(file, 3);
    const cut = file.slice(0, third + 20).buffer;
    // Rows of 5 lines: row 6 covers lines 30-34, of which 32-34 are missing
    const whole = await decodeEXR(file.buffer, { downscale: 5 });
    const result = await decodeEXR(cut, { downscale: 5 });
    expect(result.damage).toEqual({ missingBlocks: 1, totalBlocks: 3 });
    expect(result.height).toBe(8);
    expectRows(result, whole, 0, 6, 'intact');
    expectRows(result, whole, 6, 8, 'empty');
  });

  it('EXR-DMG-007: keeps the tiles before the cut', async () => {
    const file = load('tiled_zip'); // 45x37, 16x16 tiles: 3x3
    const whole = await decodeEXR(file.buffer);
    const offsets = chunkOffsets(file, 9);
    const result = await decodeEXR(file.slice(0, offsets[7]).buffer);
    expect(result.damage).toEqual({ missingBlocks: 2, totalBlocks: 9 });
    expectRows(result, whole, 0, 32, 'intact');
    const last = row(result, 36);
    expect(last.slice(0, 16 * 4)).toEqual(row(whole, 36).slice(0, 16 * 4));
    expect(last.slice(16 * 4)).toEqual(new Array(29 * 4).fill(0));
  });

  it('EXR-DMG-008: keeps what is left of a part in a multi-part file', async () => {
    const file = load('mp_zip');
    const whole = await decodeEXR(file.buffer, { partIndex: 1 });
    const result = await decodeEXR(file.slice(0, file.length - 40).buffer, { partIndex: 1 });
    expect(result.damage).toEqual({ missingBlocks: 1, totalBlocks: 3 });
    // DECREASING_Y: the top of the picture is at the end of the file
    expectRows(result, whole, 0, 16, 'empty');
    expectRows(result, whole, 16, H, 'intact');
  });

  it('EXR-DMG-009: still fails when nothing can be read', async () => {
    const file = load('rgb_zip_inc');
    const [first = 0] = chunkOffsets(file, 3);
    await expect(decodeEXR(file.slice(0, first + 12).buffer)).rejects.toThrow();
    for (const offset of chunkOffsets(file, 3)) file.fill(0xff, offset + 8, offset + 20);
    await expect(decodeEXR(file.buffer)).rejects.toThrow();
  });
});
