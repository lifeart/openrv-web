/**
 * EXRB44Codec - B44 and B44A decompression for OpenEXR
 *
 * Follows OpenEXR's B44 decoder (OpenEXRCore internal_b44.c, BSD-3-Clause,
 * Copyright Contributors to the OpenEXR Project).
 *
 * The block stores one plane after another, in channel order:
 *   - HALF planes as 4x4 pixel blocks, left to right, top to bottom. A block
 *     takes 14 bytes: the first value, a shift, and 15 six-bit differences.
 *     B44A may store a block of equal values in 3 bytes.
 *   - FLOAT and UINT planes uncompressed.
 */

import { DecoderError } from '../core/errors';
import { blockRowOffsets, EXRPixelType, type BlockContext } from './EXRBlockLayout';
import { floatToHalfBits, getHalfToFloatTable } from './EXRHalf';

const PACKED_BLOCK_SIZE = 14;
const FLAT_BLOCK_SIZE = 3;
/** A shift of 13 or more cannot occur in a 14-byte block: it marks a flat one. */
const FLAT_BLOCK_MARKER = 13 << 2;

/**
 * Undo the exponential curve that B44 applies to channels flagged `pLinear`:
 * `x = 8 * ln(y)` for every half value (OpenEXR's logTable).
 */
let logTable: Uint16Array | null = null;
function getLogTable(): Uint16Array {
  if (!logTable) {
    const half = getHalfToFloatTable();
    logTable = new Uint16Array(65536);
    for (let h = 0; h < 65536; h++) {
      const y = half[h] ?? 0;
      logTable[h] = Number.isFinite(y) && y >= 0 ? floatToHalfBits(8 * Math.log(y)) : 0;
    }
  }
  return logTable;
}

/** Map an ordered 16-bit integer back to half bits (negative values were stored inverted). */
function fromOrdered(t: number): number {
  return t & 0x8000 ? t & 0x7fff : ~t & 0xffff;
}

/** Unpack a 14-byte block into 16 half values, row by row. */
function unpackBlock(src: Uint8Array, pos: number, out: Uint16Array): void {
  const first = ((src[pos] ?? 0) << 8) | (src[pos + 1] ?? 0);
  const shift = (src[pos + 2] ?? 0) >> 2;
  const bias = 0x20 << shift;

  // 15 six-bit differences follow the shift, MSB first
  let bitPos = 22;
  const nextDiff = (): number => {
    const byte = pos + (bitPos >> 3);
    const word = ((src[byte] ?? 0) << 8) | (src[byte + 1] ?? 0);
    const bits = (word >> (10 - (bitPos & 7))) & 0x3f;
    bitPos += 6;
    return (bits << shift) - bias;
  };

  // The first column runs downwards, the other columns are relative to their left neighbour
  out[0] = first;
  for (let y = 1; y < 4; y++) out[y * 4] = (out[(y - 1) * 4] ?? 0) + nextDiff();
  for (let x = 1; x < 4; x++) {
    for (let y = 0; y < 4; y++) out[y * 4 + x] = (out[y * 4 + x - 1] ?? 0) + nextDiff();
  }
  for (let i = 0; i < 16; i++) out[i] = fromOrdered(out[i] ?? 0);
}

/**
 * Decompress a B44 or B44A block into the standard EXR scanline layout.
 */
export function decompressB44(packed: Uint8Array, uncompressedSize: number, ctx: BlockContext): Uint8Array {
  const result = new Uint8Array(uncompressedSize);
  const out = new DataView(result.buffer);
  const rowOffsets = blockRowOffsets(ctx);
  const block = new Uint16Array(16);
  let pos = 0;

  const need = (bytes: number): void => {
    if (pos + bytes > packed.length) throw new DecoderError('EXR', 'B44: truncated data');
  };

  ctx.channels.forEach((ch, c) => {
    const rows = rowOffsets[c] ?? [];

    if (ch.pixelType !== EXRPixelType.HALF) {
      const rowBytes = ch.nx * ch.size;
      need(rowBytes * rows.length);
      for (const row of rows) {
        result.set(packed.subarray(pos, pos + rowBytes), row);
        pos += rowBytes;
      }
      return;
    }

    const log = ch.pLinear ? getLogTable() : null;
    for (let y = 0; y < rows.length; y += 4) {
      const lines = Math.min(4, rows.length - y);
      for (let x = 0; x < ch.nx; x += 4) {
        need(FLAT_BLOCK_SIZE);
        if ((packed[pos + 2] ?? 0) >= FLAT_BLOCK_MARKER) {
          block.fill(fromOrdered(((packed[pos] ?? 0) << 8) | (packed[pos + 1] ?? 0)));
          pos += FLAT_BLOCK_SIZE;
        } else {
          need(PACKED_BLOCK_SIZE);
          unpackBlock(packed, pos, block);
          pos += PACKED_BLOCK_SIZE;
        }

        // Blocks at the right and bottom edge are padded: keep only the real pixels
        const columns = Math.min(4, ch.nx - x);
        for (let j = 0; j < lines; j++) {
          const dst = (rows[y + j] ?? 0) + x * 2;
          for (let i = 0; i < columns; i++) {
            const bits = block[j * 4 + i] ?? 0;
            out.setUint16(dst + i * 2, log ? (log[bits] ?? 0) : bits, true);
          }
        }
      }
    }
  });

  return result;
}
