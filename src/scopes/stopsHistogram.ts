/**
 * Histogram on a log2 axis: every stop gets the same width, so shadows and
 * highlights of an HDR image are visible at once.
 */

import { LUMINANCE_COEFFICIENTS } from '../ui/components/ChannelSelect';
import { SRGB_TO_LINEAR } from '../ui/components/LuminanceVisualization';

/** Bins of one channel; the scope renderer draws exactly this many bars. */
export const STOPS_BINS = 256;

/** Widest range that is looked at, in stops around diffuse white (1.0). */
const LIMITS = { min: -24, max: 24 };
const FINE_BINS_PER_STOP = 64;
const FINE_BINS = (LIMITS.max - LIMITS.min) * FINE_BINS_PER_STOP;

/** Share of the values at either end that may fall outside the shown range. */
const OUTLIERS = 0.0005;
const MIN_RANGE_STOPS = 8;
/** Ranges of a multiple of 4 stops put the same number of fine bins in each bin. */
const RANGE_STEP_STOPS = (STOPS_BINS / FINE_BINS_PER_STOP) | 0;

export interface StopsHistogram {
  red: Uint32Array;
  green: Uint32Array;
  blue: Uint32Array;
  luminance: Uint32Array;
  /** Stops at the left and the right edge; 0 is diffuse white. */
  range: [number, number];
  pixelCount: number;
  /** Pixels with a luminance of zero or less: they have no place on the axis. */
  notPositive: number;
  /** Pixels with a luminance of `white` or more. */
  atWhite: number;
}

function fineBin(value: number): number {
  const bin = Math.floor((Math.log2(value) - LIMITS.min) * FINE_BINS_PER_STOP);
  return Math.min(FINE_BINS - 1, Math.max(0, bin));
}

/** Whole stops around all but the outliers; spare width goes to the shadows. */
function findRange(channels: Uint32Array[]): [number, number] {
  let total = 0;
  for (const bins of channels) for (const count of bins) total += count;
  if (total === 0) return [-6, 2];

  const edge = (fromTop: boolean): number => {
    let seen = 0;
    for (let n = 0; n < FINE_BINS; n++) {
      const at = fromTop ? FINE_BINS - 1 - n : n;
      for (const bins of channels) seen += bins[at] ?? 0;
      if (seen > total * OUTLIERS) return LIMITS.min + (fromTop ? at + 1 : at) / FINE_BINS_PER_STOP;
    }
    return fromTop ? LIMITS.max : LIMITS.min;
  };

  const high = Math.ceil(edge(true)) + 0; // no negative zero
  const width = Math.max(MIN_RANGE_STOPS, high - Math.floor(edge(false)));
  return [high - Math.ceil(width / RANGE_STEP_STOPS) * RANGE_STEP_STOPS, high];
}

/**
 * @param pixels RGBA, linear light as floats or 8-bit sRGB codes
 * @param white luminance from which a pixel counts as clipped
 */
export function calculateStopsHistogram(pixels: Float32Array | Uint8ClampedArray, white = 1): StopsHistogram {
  const isLinear = pixels instanceof Float32Array;
  const fine = Array.from({ length: 4 }, () => new Uint32Array(FINE_BINS));
  let notPositive = 0;
  let atWhite = 0;

  for (let i = 0; i < pixels.length; i += 4) {
    const rgb = [pixels[i] ?? 0, pixels[i + 1] ?? 0, pixels[i + 2] ?? 0];
    if (!isLinear) for (let c = 0; c < 3; c++) rgb[c] = SRGB_TO_LINEAR[rgb[c] ?? 0] ?? 0;
    const [r = 0, g = 0, b = 0] = rgb;
    const luma = LUMINANCE_COEFFICIENTS.r * r + LUMINANCE_COEFFICIENTS.g * g + LUMINANCE_COEFFICIENTS.b * b;
    const values = [r, g, b, luma];
    for (let c = 0; c < 4; c++) {
      const value = values[c] ?? 0;
      const bins = fine[c];
      // NaN fails both comparisons
      if (bins && value > 0 && value < Infinity) {
        const bin = fineBin(value);
        bins[bin] = (bins[bin] ?? 0) + 1;
      }
    }
    if (luma <= 0) notPositive++;
    else if (luma >= white) atWhite++;
  }

  const range = findRange(fine.slice(0, 3));
  const [low, high] = range;
  const perBin = ((high - low) * FINE_BINS_PER_STOP) / STOPS_BINS;
  const first = (low - LIMITS.min) * FINE_BINS_PER_STOP;
  const [red, green, blue, luminance] = fine.map((bins) => {
    const shown = new Uint32Array(STOPS_BINS);
    bins.forEach((count, at) => {
      if (count === 0) return;
      const bin = Math.min(STOPS_BINS - 1, Math.max(0, Math.floor((at - first) / perBin)));
      shown[bin] = (shown[bin] ?? 0) + count;
    });
    return shown;
  }) as [Uint32Array, Uint32Array, Uint32Array, Uint32Array];

  return { red, green, blue, luminance, range, pixelCount: pixels.length / 4, notPositive, atWhite };
}

export interface InvalidCounts {
  nan: number;
  infinite: number;
  negative: number;
}

/** Pixels of the whole image with a bad value in one of the color channels. */
export function countInvalidPixels(data: Float32Array, channels: number): InvalidCounts {
  const counts: InvalidCounts = { nan: 0, infinite: 0, negative: 0 };
  const isColor = channels >= 3;
  for (let i = 0; i + channels <= data.length; i += channels) {
    const r = data[i] as number;
    const g = isColor ? (data[i + 1] as number) : 0;
    const b = isColor ? (data[i + 2] as number) : 0;
    // Most pixels are fine: NaN fails the comparisons, infinity the last one
    if (r >= 0 && g >= 0 && b >= 0 && r < Infinity && g < Infinity && b < Infinity) continue;
    if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) counts.nan++;
    else if (Math.abs(r) === Infinity || Math.abs(g) === Infinity || Math.abs(b) === Infinity) counts.infinite++;
    else counts.negative++;
  }
  return counts;
}
