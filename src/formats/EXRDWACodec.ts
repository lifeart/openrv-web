/**
 * EXRDWACodec - DWAA and DWAB decompression for OpenEXR
 *
 * Follows OpenEXR's DWA decoder (OpenEXRCore internal_dwa*.h, BSD-3-Clause,
 * Copyright Contributors to the OpenEXR Project). DWAA packs 32 scanlines per
 * block and DWAB 256; the format inside a block is the same.
 *
 * Every channel is stored in one of three ways, chosen by channel name and type:
 *   - lossy DCT (R, G, B, Y, RY, BY): 8x8 cosine transform of gamma-encoded
 *     values. An R/G/B triple of one layer is stored as Y'CbCr.
 *   - RLE (A): byte planes, run-length coded, then zlib. Lossless.
 *   - unknown (everything else, e.g. Z or an object id): zlib. Lossless.
 *
 * Layout of a block:
 *   11 uint64 LE   version, sizes and counts (see DWABlockHeader)
 *   channel rules  version 2 only: which channel names use which scheme
 *   unknown data, AC coefficients, DC coefficients, RLE data
 */

import { DecoderError } from '../core/errors';
import { blockRowOffsets, EXRPixelType, type BlockChannel, type BlockContext } from './EXRBlockLayout';
import { expandRLE, inflateRaw, reconstructPredictor } from './EXRByteCoding';
import { floatToHalfBits, getHalfToFloatTable } from './EXRHalf';
import { hufUncompress } from './EXRHuffman';

// ---------------------------------------------------------------------------
// Block header
// ---------------------------------------------------------------------------

export interface DWABlockHeader {
  /** 0 and 1: fixed channel rules; 2: the rules are stored in the block. */
  version: number;
  unknownUncompressedSize: number;
  unknownCompressedSize: number;
  acCompressedSize: number;
  dcCompressedSize: number;
  rleCompressedSize: number;
  /** Size of the run-length coded bytes */
  rleUncompressedSize: number;
  /** Size of the bytes once the runs are expanded */
  rleRawSize: number;
  /** Number of 16-bit values in the AC and DC streams */
  totalAcUncompressedCount: number;
  totalDcUncompressedCount: number;
  acCompression: number;
}

const HEADER_FIELDS = 11;
const HEADER_SIZE = HEADER_FIELDS * 8;
const AC_STATIC_HUFFMAN = 0;
const AC_DEFLATE = 1;

export function parseDWABlockHeader(data: Uint8Array): { header: DWABlockHeader; dataOffset: number } {
  if (data.length < HEADER_SIZE) {
    throw new DecoderError('EXR', 'DWA block too small for header');
  }
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const field = (index: number): number => {
    const value = view.getUint32(index * 8 + 4, true) * 0x100000000 + view.getUint32(index * 8, true);
    if (!Number.isSafeInteger(value)) throw new DecoderError('EXR', 'DWA: invalid block header');
    return value;
  };

  const version = field(0);
  if (version > 2) {
    throw new DecoderError('EXR', `Unsupported DWA version: ${version}`);
  }
  return {
    header: {
      version,
      unknownUncompressedSize: field(1),
      unknownCompressedSize: field(2),
      acCompressedSize: field(3),
      dcCompressedSize: field(4),
      rleCompressedSize: field(5),
      rleUncompressedSize: field(6),
      rleRawSize: field(7),
      totalAcUncompressedCount: field(8),
      totalDcUncompressedCount: field(9),
      acCompression: field(10),
    },
    dataOffset: HEADER_SIZE,
  };
}

// ---------------------------------------------------------------------------
// Channel rules
// ---------------------------------------------------------------------------

enum DWAScheme {
  UNKNOWN = 0,
  LOSSY_DCT = 1,
  RLE = 2,
}

interface ChannelRule {
  /** Channel name without its layer */
  suffix: string;
  ignoreCase: boolean;
  scheme: DWAScheme;
  pixelType: EXRPixelType;
  /** Position in an R/G/B triple (0..2), or -1 */
  cscIndex: number;
}

/** The rules of versions 0 and 1, which do not store them. */
const LEGACY_RULES: readonly ChannelRule[] = (
  [
    ['r', DWAScheme.LOSSY_DCT, 0],
    ['red', DWAScheme.LOSSY_DCT, 0],
    ['g', DWAScheme.LOSSY_DCT, 1],
    ['grn', DWAScheme.LOSSY_DCT, 1],
    ['green', DWAScheme.LOSSY_DCT, 1],
    ['b', DWAScheme.LOSSY_DCT, 2],
    ['blu', DWAScheme.LOSSY_DCT, 2],
    ['blue', DWAScheme.LOSSY_DCT, 2],
    ['y', DWAScheme.LOSSY_DCT, -1],
    ['by', DWAScheme.LOSSY_DCT, -1],
    ['ry', DWAScheme.LOSSY_DCT, -1],
    ['a', DWAScheme.RLE, -1],
  ] as const
).flatMap(([suffix, scheme, cscIndex]) => {
  const types = [EXRPixelType.HALF, EXRPixelType.FLOAT];
  if (scheme === DWAScheme.RLE) types.push(EXRPixelType.UINT);
  return types.map((pixelType) => ({ suffix, ignoreCase: true, scheme, pixelType, cscIndex }));
});

/** Read the channel rules of a version 2 block. */
function readChannelRules(data: Uint8Array, offset: number): { rules: ChannelRule[]; end: number } {
  const corrupt = (): DecoderError => new DecoderError('EXR', 'DWA: invalid channel rules');
  if (offset + 2 > data.length) throw corrupt();
  const end = offset + ((data[offset] ?? 0) | ((data[offset + 1] ?? 0) << 8)); // the size includes itself
  if (end < offset + 2 || end > data.length) throw corrupt();

  const rules: ChannelRule[] = [];
  let pos = offset + 2;
  while (pos < end) {
    const nul = data.indexOf(0, pos);
    if (nul < 0 || nul + 3 > end) throw corrupt();
    const suffix = new TextDecoder().decode(data.subarray(pos, nul));
    const value = data[nul + 1] ?? 0;
    const pixelType = data[nul + 2] ?? 0;
    const cscIndex = (value >> 4) - 1;
    const scheme = (value >> 2) & 3;
    if (cscIndex > 2 || scheme > DWAScheme.RLE || pixelType > EXRPixelType.FLOAT) throw corrupt();
    rules.push({ suffix, ignoreCase: (value & 1) !== 0, scheme, pixelType, cscIndex });
    pos = nul + 3;
  }
  return { rules, end };
}

/** Pick the scheme of every channel and find the R/G/B triples stored as Y'CbCr. */
function classifyChannels(
  channels: BlockChannel[],
  rules: readonly ChannelRule[],
): { schemes: DWAScheme[]; triples: [number, number, number][] } {
  const schemes: DWAScheme[] = [];
  const layers = new Map<string, number[]>(); // layer prefix -> channel index of R, G, B

  channels.forEach((ch, c) => {
    const split = ch.name.lastIndexOf('.') + 1;
    const suffix = ch.name.slice(split);
    const prefix = ch.name.slice(0, split);
    const layer = layers.get(prefix) ?? [-1, -1, -1];
    layers.set(prefix, layer);

    let scheme = DWAScheme.UNKNOWN;
    for (const rule of rules) {
      const sameName = rule.ignoreCase ? suffix.toLowerCase() === rule.suffix.toLowerCase() : suffix === rule.suffix;
      if (!sameName || rule.pixelType !== ch.pixelType) continue;
      scheme = rule.scheme;
      if (rule.cscIndex >= 0) layer[rule.cscIndex] = c;
    }
    schemes.push(scheme);
  });

  const triples: [number, number, number][] = [];
  for (const [r = -1, g = -1, b = -1] of layers.values()) {
    const red = channels[r];
    const green = channels[g];
    const blue = channels[b];
    if (!red || !green || !blue) continue;
    const sameSampling = [green, blue].every((ch) => ch.xSampling === red.xSampling && ch.ySampling === red.ySampling);
    if (sameSampling) triples.push([r, g, b]);
  }
  return { schemes, triples };
}

// ---------------------------------------------------------------------------
// Lossy DCT channels
// ---------------------------------------------------------------------------

/** Zigzag scan: position of the i-th stored coefficient in the 8x8 block. */
export const ZIGZAG_ORDER: readonly number[] = [
  0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28,
  35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47,
  55, 62, 63,
];

const C1 = 0.5 * Math.cos(Math.PI / 16);
const C2 = 0.5 * Math.cos(Math.PI / 8);
const C3 = 0.5 * Math.cos((3 * Math.PI) / 16);
const C4 = 0.5 * Math.cos(Math.PI / 4);
const C5 = 0.5 * Math.cos((5 * Math.PI) / 16);
const C6 = 0.5 * Math.cos((3 * Math.PI) / 8);
const C7 = 0.5 * Math.cos((7 * Math.PI) / 16);

/** Inverse DCT of 8 values that are `step` apart, in place. */
function inverseDCT8(d: Float32Array, at: number, step: number): void {
  const d0 = d[at] ?? 0;
  const d1 = d[at + step] ?? 0;
  const d2 = d[at + step * 2] ?? 0;
  const d3 = d[at + step * 3] ?? 0;
  const d4 = d[at + step * 4] ?? 0;
  const d5 = d[at + step * 5] ?? 0;
  const d6 = d[at + step * 6] ?? 0;
  const d7 = d[at + step * 7] ?? 0;

  const odd0 = C1 * d1 + C3 * d3 + C5 * d5 + C7 * d7;
  const odd1 = C3 * d1 - C7 * d3 - C1 * d5 - C5 * d7;
  const odd2 = C5 * d1 - C1 * d3 + C7 * d5 + C3 * d7;
  const odd3 = C7 * d1 - C5 * d3 + C3 * d5 - C1 * d7;

  const sum = C4 * (d0 + d4);
  const diff = C4 * (d0 - d4);
  const even26 = C2 * d2 + C6 * d6;
  const even62 = C6 * d2 - C2 * d6;
  const even0 = sum + even26;
  const even1 = diff + even62;
  const even2 = diff - even62;
  const even3 = sum - even26;

  d[at] = even0 + odd0;
  d[at + step] = even1 + odd1;
  d[at + step * 2] = even2 + odd2;
  d[at + step * 3] = even3 + odd3;
  d[at + step * 4] = even3 - odd3;
  d[at + step * 5] = even2 - odd2;
  d[at + step * 6] = even1 - odd1;
  d[at + step * 7] = even0 - odd0;
}

/** Inverse 8x8 DCT in place. Rows from `rows` on must be zero; they are skipped in the first pass. */
export function inverseDCT8x8(d: Float32Array, rows = 8): void {
  for (let row = 0; row < rows; row++) inverseDCT8(d, row * 8, 1);
  for (let col = 0; col < 8; col++) inverseDCT8(d, col, 8);
}

/**
 * DWA encodes values up to 1 with a 1/2.2 gamma and brighter ones with a log
 * curve that continues it. This table maps the encoded half values back to
 * linear half values (OpenEXR's dwaCompressorToLinear).
 */
let toLinearTable: Uint16Array | null = null;
export function getDWAToLinearTable(): Uint16Array {
  if (!toLinearTable) {
    const half = getHalfToFloatTable();
    const logBase = Math.pow(2.7182818, 2.2);
    toLinearTable = new Uint16Array(65536);
    for (let h = 0; h < 65536; h++) {
      const encoded = half[h] ?? 0;
      if (!Number.isFinite(encoded)) continue; // NaN and Inf become 0
      const magnitude = Math.abs(encoded);
      const linear = magnitude <= 1 ? Math.pow(magnitude, 2.2) : Math.pow(logBase, magnitude - 1);
      toLinearTable[h] = floatToHalfBits(encoded < 0 ? -linear : linear);
    }
  }
  return toLinearTable;
}

/** Read position in the AC and DC streams, shared by all lossy channels of a block. */
interface CoefficientStreams {
  ac: Uint16Array;
  acPos: number;
  dc: Uint16Array;
  dcPos: number;
}

/**
 * Read the AC coefficients of one 8x8 block into `coeffs` (already zeroed
 * apart from the DC value). 0xff00 ends the block, 0xffNN skips NN zeros.
 * Returns the zigzag index of the last stored coefficient, 0 if there is none.
 */
function readAcCoefficients(s: CoefficientStreams, half: Float32Array, coeffs: Float32Array): number {
  let last = 0;
  let index = 1;
  while (index < 64) {
    if (s.acPos >= s.ac.length) throw new DecoderError('EXR', 'DWA: truncated AC data');
    const value = s.ac[s.acPos++] ?? 0;
    if (value === 0xff00) break;
    if (value >> 8 === 0xff) {
      index += value & 0xff;
    } else {
      coeffs[ZIGZAG_ORDER[index] ?? 0] = half[value] ?? 0;
      last = index++;
    }
  }
  return last;
}

/** Number of leading rows that can hold a coefficient when the last one has zigzag index `last`. */
function usedRows(last: number): number {
  if (last < 2) return 1;
  if (last < 3) return 2;
  if (last < 9) return 3;
  if (last < 10) return 4;
  if (last < 20) return 5;
  if (last < 21) return 6;
  if (last < 35) return 7;
  return 8;
}

interface LossyChannel {
  channel: BlockChannel;
  /** Byte offset of every line in the output */
  rows: number[];
}

/**
 * Decode one lossy channel, or an R/G/B triple stored as Y'CbCr.
 * `toLinear` maps encoded to linear half bits; null keeps the values as they are.
 */
function decodeLossyChannels(
  components: LossyChannel[],
  streams: CoefficientStreams,
  toLinear: Uint16Array | null,
  out: DataView,
): void {
  const first = components[0];
  if (!first) return;
  const width = first.channel.nx;
  const height = first.rows.length;
  const blocksX = Math.ceil(width / 8);
  const blocksY = Math.ceil(height / 8);
  const blockCount = blocksX * blocksY;
  // DC values are grouped by component
  const dcStart = streams.dcPos;
  streams.dcPos += blockCount * components.length;
  if (streams.dcPos > streams.dc.length) throw new DecoderError('EXR', 'DWA: truncated DC data');

  const half = getHalfToFloatTable();
  const pixels = components.map(() => new Float32Array(64));
  const isTriple = components.length === 3;

  for (let by = 0; by < blocksY; by++) {
    const lines = Math.min(8, height - by * 8);
    for (let bx = 0; bx < blocksX; bx++) {
      const columns = Math.min(8, width - bx * 8);

      pixels.forEach((d, comp) => {
        d.fill(0);
        const dc = half[streams.dc[dcStart + comp * blockCount + by * blocksX + bx] ?? 0] ?? 0;
        d[0] = dc;
        const last = readAcCoefficients(streams, half, d);
        if (last === 0) d.fill(dc / 8);
        else inverseDCT8x8(d, usedRows(last));
      });

      const [p0, p1, p2] = pixels;
      if (isTriple && p0 && p1 && p2) {
        // Y'CbCr (Rec.709) to R'G'B'
        for (let i = 0; i < 64; i++) {
          const y = p0[i] ?? 0;
          const cb = p1[i] ?? 0;
          const cr = p2[i] ?? 0;
          p0[i] = y + 1.5747 * cr;
          p1[i] = y - 0.1873 * cb - 0.4682 * cr;
          p2[i] = y + 1.8556 * cb;
        }
      }

      components.forEach(({ channel, rows }, comp) => {
        const d = pixels[comp];
        if (!d) return;
        for (let j = 0; j < lines; j++) {
          const row = (rows[by * 8 + j] ?? 0) + bx * 8 * channel.size;
          for (let i = 0; i < columns; i++) {
            const encoded = floatToHalfBits(d[j * 8 + i] ?? 0);
            const bits = toLinear ? (toLinear[encoded] ?? 0) : encoded;
            if (channel.size === 2) out.setUint16(row + i * 2, bits, true);
            else out.setFloat32(row + i * 4, half[bits] ?? 0, true);
          }
        }
      });
    }
  }
}

// ---------------------------------------------------------------------------
// Decompression
// ---------------------------------------------------------------------------

/** View little-endian bytes as 16-bit values. */
function toUint16(bytes: Uint8Array): Uint16Array {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const values = new Uint16Array(bytes.byteLength >> 1);
  for (let i = 0; i < values.length; i++) values[i] = view.getUint16(i * 2, true);
  return values;
}

/** Inflate a zlib stream and check its size. */
async function inflateExact(data: Uint8Array, size: number, what: string): Promise<Uint8Array> {
  if (size === 0) return new Uint8Array(0);
  const result = await inflateRaw(data);
  if (result.length !== size) {
    throw new DecoderError('EXR', `DWA: ${what} inflated to ${result.length} bytes, expected ${size}`);
  }
  return result;
}

/**
 * Decompress a DWAA or DWAB block into the standard EXR scanline layout.
 */
export async function decompressDWA(
  packed: Uint8Array,
  uncompressedSize: number,
  ctx: BlockContext,
): Promise<Uint8Array> {
  const { header, dataOffset } = parseDWABlockHeader(packed);
  let pos = dataOffset;
  let rules = LEGACY_RULES;
  if (header.version >= 2) {
    const stored = readChannelRules(packed, pos);
    rules = stored.rules;
    pos = stored.end;
  }

  const take = (size: number): Uint8Array => {
    if (pos + size > packed.length) throw new DecoderError('EXR', 'DWA sub-block sizes exceed compressed data');
    const part = packed.subarray(pos, pos + size);
    pos += size;
    return part;
  };
  const unknownPacked = take(header.unknownCompressedSize);
  const acPacked = take(header.acCompressedSize);
  const dcPacked = take(header.dcCompressedSize);
  const rlePacked = take(header.rleCompressedSize);

  // The sizes come from the file: refuse ones that this block cannot need before allocating.
  // Lossy channels hold at most 64 values per 8x8 block, and a block covers at least one pixel.
  const maxValues = ctx.channels.reduce((n, ch) => n + Math.ceil(ch.nx / 8) * Math.ceil(ch.ny / 8) * 64, 0);
  if (
    header.unknownUncompressedSize > uncompressedSize ||
    header.rleRawSize > uncompressedSize ||
    header.totalAcUncompressedCount > maxValues ||
    header.totalDcUncompressedCount > maxValues
  ) {
    throw new DecoderError('EXR', 'DWA: block header sizes do not fit the image');
  }

  const unknown = await inflateExact(unknownPacked, header.unknownUncompressedSize, 'channel data');

  const acCount = header.totalAcUncompressedCount;
  let ac: Uint16Array;
  if (acCount === 0) ac = new Uint16Array(0);
  else if (header.acCompression === AC_STATIC_HUFFMAN) ac = hufUncompress(acPacked, acCount);
  else if (header.acCompression === AC_DEFLATE) ac = toUint16(await inflateExact(acPacked, acCount * 2, 'AC data'));
  else throw new DecoderError('EXR', `DWA: unknown AC compression ${header.acCompression}`);

  const dcBytes = await inflateExact(dcPacked, header.totalDcUncompressedCount * 2, 'DC data');
  const dc = toUint16(reconstructPredictor(dcBytes));

  const rle = expandRLE(
    await inflateExact(rlePacked, header.rleUncompressedSize, 'run-length data'),
    header.rleRawSize,
  );

  const result = new Uint8Array(uncompressedSize);
  const out = new DataView(result.buffer);
  const rowOffsets = blockRowOffsets(ctx);
  const { schemes, triples } = classifyChannels(ctx.channels, rules);
  const streams: CoefficientStreams = { ac, acPos: 0, dc, dcPos: 0 };
  const lossyChannel = (index: number): LossyChannel => {
    const channel = ctx.channels[index];
    if (!channel || schemes[index] !== DWAScheme.LOSSY_DCT) {
      throw new DecoderError('EXR', 'DWA: invalid channel rules');
    }
    return { channel, rows: rowOffsets[index] ?? [] };
  };

  // R/G/B triples come first in the coefficient streams, then the other channels in file order
  const done = new Set<number>();
  for (const triple of triples) {
    decodeLossyChannels(triple.map(lossyChannel), streams, getDWAToLinearTable(), out);
    triple.forEach((index) => done.add(index));
  }

  let unknownPos = 0;
  let rlePos = 0;
  ctx.channels.forEach((ch, c) => {
    if (done.has(c)) return;
    const rows = rowOffsets[c] ?? [];
    const rowBytes = ch.nx * ch.size;

    switch (schemes[c]) {
      case DWAScheme.LOSSY_DCT:
        decodeLossyChannels([lossyChannel(c)], streams, ch.pLinear ? null : getDWAToLinearTable(), out);
        break;

      case DWAScheme.RLE: {
        // One plane per byte of the sample
        const planeSize = ch.nx * rows.length;
        if (rlePos + planeSize * ch.size > rle.length) throw new DecoderError('EXR', 'DWA: truncated run-length data');
        for (let byte = 0; byte < ch.size; byte++) {
          for (const row of rows) {
            for (let x = 0; x < ch.nx; x++) result[row + x * ch.size + byte] = rle[rlePos++] ?? 0;
          }
        }
        break;
      }

      default:
        if (unknownPos + rowBytes * rows.length > unknown.length) {
          throw new DecoderError('EXR', 'DWA: truncated channel data');
        }
        for (const row of rows) {
          result.set(unknown.subarray(unknownPos, unknownPos + rowBytes), row);
          unknownPos += rowBytes;
        }
    }
  });

  return result;
}
