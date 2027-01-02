import { describe, expect, it } from 'vitest';
import { calculateStopsHistogram, countInvalidPixels, STOPS_BINS } from './stopsHistogram';

function gray(...values: number[]): Float32Array {
  return Float32Array.from(values.flatMap((v) => [v, v, v, 1]));
}

/** Stop at the left edge of each bin that holds something. */
function filled(bins: Uint32Array, [low, high]: [number, number]): number[] {
  return [...bins].flatMap((count, bin) => (count > 0 ? [low + (bin * (high - low)) / STOPS_BINS] : []));
}

describe('calculateStopsHistogram', () => {
  it('STH-001: puts a value at its stop', () => {
    const { luminance, red, range } = calculateStopsHistogram(gray(1, 0.5, 8, 0.0625));
    for (const bins of [red, luminance]) {
      const stops = filled(bins, range);
      expect(stops).toHaveLength(4);
      [-4, -1, 0, 3].forEach((stop, i) => expect(Math.abs(stops[i]! - stop)).toBeLessThan(0.05));
    }
  });

  it('STH-002: the range holds the image in steps of 4 stops', () => {
    expect(calculateStopsHistogram(gray(0.5, 1.5)).range).toEqual([-7, 1]);
    const { range } = calculateStopsHistogram(gray(2 ** -12.5, 2 ** 9.2));
    expect(range).toEqual([-14, 10]);
  });

  it('STH-003: an even spread over the stops gives a flat histogram', () => {
    // 12 stops: any bin that took more source bins than its neighbour would stand out
    const count = 120_000;
    const pixels = gray(...Array.from({ length: count }, (_, i) => 2 ** (-10 + (12 * (i + 0.5)) / count)));
    const { luminance, range } = calculateStopsHistogram(pixels);
    expect(range).toEqual([-10, 2]);
    const inner = [...luminance].slice(1, -1);
    expect(Math.max(...inner) / Math.min(...inner)).toBeLessThan(1.02);
  });

  it('STH-004: single outliers do not stretch the range but are counted at the edge', () => {
    const pixels = gray(...new Array<number>(20_000).fill(0.5), 2 ** -20);
    const { range, luminance } = calculateStopsHistogram(pixels);
    expect(range).toEqual([-8, 0]);
    expect(luminance[0]).toBe(1);
  });

  it('STH-005: zero, negative and invalid values are not on the axis', () => {
    const pixels = gray(0, -1, NaN, Infinity, 1);
    const result = calculateStopsHistogram(pixels);
    expect(result.luminance.reduce((a, b) => a + b)).toBe(1);
    expect(result.notPositive).toBe(2);
    expect(result.atWhite).toBe(2); // 1 and infinity
    expect(result.pixelCount).toBe(5);
    expect(calculateStopsHistogram(gray(0, 0)).luminance.every((n) => n === 0)).toBe(true);
  });

  it('STH-006: 8-bit pixels are read as sRGB codes', () => {
    // sRGB 188 is half of the light of white
    const { luminance, range } = calculateStopsHistogram(Uint8ClampedArray.of(188, 188, 188, 255, 255, 255, 255, 255));
    const [half, white] = filled(luminance, range);
    expect(half).toBeCloseTo(-1, 1);
    expect(white).toBeCloseTo(0, 1);
  });
});

describe('countInvalidPixels', () => {
  it('STH-010: counts each pixel once, NaN first', () => {
    const data = Float32Array.of(NaN, -1, 0, 1, Infinity, 0, 0, 1, -Infinity, 0, 0, 1, -0.1, 0, 0, 1, 0, 0, 0, 1);
    expect(countInvalidPixels(data, 4)).toEqual({ nan: 1, infinite: 2, negative: 1 });
  });

  it('STH-011: leaves alpha out and reads images with fewer channels', () => {
    expect(countInvalidPixels(Float32Array.of(0, 0, 0, NaN), 4)).toEqual({ nan: 0, infinite: 0, negative: 0 });
    expect(countInvalidPixels(Float32Array.of(NaN, 1, -2, NaN), 2)).toEqual({ nan: 1, infinite: 0, negative: 1 });
    expect(countInvalidPixels(Float32Array.of(NaN, 1, -2), 3)).toEqual({ nan: 1, infinite: 0, negative: 0 });
  });
});
