/**
 * EXRBlockLayout - how the samples of one EXR block (scanline block or tile)
 * are laid out once decompressed: for each line, for each channel present on
 * that line, `nx` little-endian samples. Shared by the decoder and its codecs.
 */

// Channel pixel types
export enum EXRPixelType {
  UINT = 0,
  HALF = 1,
  FLOAT = 2,
}

/** Floor division (OpenEXR `divp`). */
export function divp(a: number, b: number): number {
  return Math.floor(a / b);
}

/** Modulo with the sign of the divisor (OpenEXR `modp`). */
export function modp(a: number, b: number): number {
  return ((a % b) + b) % b;
}

/** Number of samples of a channel with sampling `s` in the inclusive range [a, b] (OpenEXR `numSamples`). */
export function numSamples(s: number, a: number, b: number): number {
  const a1 = divp(a, s);
  const b1 = divp(b, s);
  return b1 - a1 + (a1 * s < a ? 0 : 1);
}

/** Per-channel layout of one decoded block (scanline block or tile). */
export interface BlockChannel {
  /** Full channel name, e.g. "diffuse.R" */
  name: string;
  pixelType: EXRPixelType;
  /** Bytes per sample */
  size: number;
  xSampling: number;
  ySampling: number;
  /** Samples per line inside the block */
  nx: number;
  /** Lines of this channel inside the block */
  ny: number;
  /** The file's `pLinear` flag: the values are already perceptually uniform (lossy codecs skip or add a log curve) */
  pLinear: boolean;
}

/** Geometry of one block, used by all codecs to size and lay out decompressed data. */
export interface BlockContext {
  /** Absolute x of the first pixel column */
  xMin: number;
  /** Pixel width of the block */
  width: number;
  /** Absolute y of the first line */
  y0: number;
  /** Number of lines in the block */
  numLines: number;
  channels: BlockChannel[];
}

/** Uncompressed byte size of a block in standard EXR scanline layout. */
export function blockByteSize(ctx: BlockContext): number {
  let total = 0;
  for (let line = 0; line < ctx.numLines; line++) {
    const y = ctx.y0 + line;
    for (const ch of ctx.channels) {
      if (modp(y, ch.ySampling) === 0) total += ch.nx * ch.size;
    }
  }
  return total;
}

/**
 * Byte offset of every line of every channel in the decompressed block:
 * `offsets[channel][line of that channel]`.
 */
export function blockRowOffsets(ctx: BlockContext): number[][] {
  const offsets: number[][] = ctx.channels.map(() => []);
  let pos = 0;
  for (let line = 0; line < ctx.numLines; line++) {
    const y = ctx.y0 + line;
    ctx.channels.forEach((ch, c) => {
      if (modp(y, ch.ySampling) !== 0) return;
      offsets[c]?.push(pos);
      pos += ch.nx * ch.size;
    });
  }
  return offsets;
}
