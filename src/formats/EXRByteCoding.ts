/**
 * EXRByteCoding - the byte-level steps shared by several OpenEXR compressors:
 * zlib, run-length coding, and the byte predictor with interleaving.
 */

import { DecoderError } from '../core/errors';
import { Logger } from '../utils/Logger';

const logger = new Logger('EXRByteCoding');

/**
 * Inflate zlib/deflate compressed data.
 * Shared by ZIP, PXR24 and DWA decompression.
 *
 * Uses Node.js zlib.inflateSync when available (avoids stray Z_BUF_ERROR
 * from DecompressionStream in some Node.js versions), falls back to
 * DecompressionStream for browser environments.
 */
export async function inflateRaw(compressedData: Uint8Array): Promise<Uint8Array> {
  // Prefer Node.js synchronous inflate to avoid DecompressionStream Z_BUF_ERROR
  const nodeProcess = (globalThis as { process?: { versions?: { node?: string } } }).process;
  if (nodeProcess?.versions?.node) {
    try {
      // Dynamic import to keep browser bundle clean
      const zlib = await (Function('return import("node:zlib")')() as Promise<{
        inflateSync: (buf: Uint8Array) => Uint8Array;
      }>);
      return new Uint8Array(zlib.inflateSync(compressedData));
    } catch (error) {
      // Fall through to DecompressionStream
      logger.debug('Node zlib inflate failed; falling back to DecompressionStream', { error });
    }
  }

  if (typeof DecompressionStream === 'undefined') {
    throw new DecoderError('EXR', 'Decompression requires DecompressionStream support');
  }

  const ds = new DecompressionStream('deflate');
  const writer = ds.writable.getWriter();
  const reader = ds.readable.getReader();

  // Write compressed data - need to create a new Uint8Array to ensure ArrayBuffer type
  // On corrupt data the writes reject as well; the error reaches the caller through the reader.
  void Promise.allSettled([writer.write(new Uint8Array(compressedData)), writer.close()]);

  // Read decompressed data
  const chunks: Uint8Array[] = [];
  let totalLength = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    totalLength += value.length;
  }

  // Combine chunks
  const result = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.length;
  }

  return result;
}

/**
 * Undo the byte predictor and byte-interleaving applied by OpenEXR's ZIP and
 * RLE compressors (ImfZip.cpp `reconstruct` + `interleave`):
 *
 * 1. Predictor: `t[i] = t[i-1] + t[i] - 128` (mod 256).
 * 2. Interleave: the first ceil(n/2) bytes hold the even output bytes and the
 *    remaining bytes the odd ones.
 */
export function reconstructPredictor(data: Uint8Array): Uint8Array {
  const n = data.length;
  const t = new Uint8Array(data);
  for (let i = 1; i < n; i++) {
    t[i] = ((t[i - 1] ?? 0) + (t[i] ?? 0) - 128) & 0xff;
  }

  const out = new Uint8Array(n);
  const half = (n + 1) >> 1;
  let s1 = 0;
  let s2 = half;
  let o = 0;
  while (o < n) {
    out[o++] = t[s1++] ?? 0;
    if (o < n) out[o++] = t[s2++] ?? 0;
  }
  return out;
}

/**
 * Expand run-length encoded bytes (ImfRle.cpp `rleUncompress`). A negative
 * (signed) count byte introduces `-count` literal bytes; a non-negative count repeats the next byte
 * `count + 1` times.
 */
export function expandRLE(compressedData: Uint8Array, uncompressedSize: number): Uint8Array {
  const raw = new Uint8Array(uncompressedSize);
  let srcPos = 0;
  let dstPos = 0;

  while (srcPos < compressedData.length) {
    const count = ((compressedData[srcPos++] ?? 0) << 24) >> 24; // signed byte
    if (count < 0) {
      const n = -count;
      if (dstPos + n > uncompressedSize || srcPos + n > compressedData.length) {
        throw new DecoderError('EXR', 'RLE: literal run overflows block');
      }
      raw.set(compressedData.subarray(srcPos, srcPos + n), dstPos);
      srcPos += n;
      dstPos += n;
    } else {
      const n = count + 1;
      if (dstPos + n > uncompressedSize || srcPos >= compressedData.length) {
        throw new DecoderError('EXR', 'RLE: repeat run overflows block');
      }
      raw.fill(compressedData[srcPos++] ?? 0, dstPos, dstPos + n);
      dstPos += n;
    }
  }

  if (dstPos !== uncompressedSize) {
    throw new DecoderError('EXR', `RLE: decoded ${dstPos} bytes, expected ${uncompressedSize}`);
  }
  return raw;
}
