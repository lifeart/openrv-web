/**
 * Reduce an interleaved float image to 1/factor of its size by averaging
 * factor x factor blocks. The last row/column averages the pixels it has, so
 * sizes that are not a multiple of `factor` round up.
 */
export function downsampleFloatImage(
  data: Float32Array,
  width: number,
  height: number,
  channels: number,
  factor: number,
): { data: Float32Array; width: number; height: number } {
  if (factor <= 1) return { data, width, height };
  const outW = Math.ceil(width / factor);
  const outH = Math.ceil(height / factor);
  const out = new Float32Array(outW * outH * channels);

  for (let oy = 0; oy < outH; oy++) {
    const yEnd = Math.min((oy + 1) * factor, height);
    for (let ox = 0; ox < outW; ox++) {
      const xEnd = Math.min((ox + 1) * factor, width);
      const weight = 1 / ((yEnd - oy * factor) * (xEnd - ox * factor));
      for (let c = 0; c < channels; c++) {
        let sum = 0;
        for (let y = oy * factor; y < yEnd; y++) {
          for (let x = ox * factor; x < xEnd; x++) sum += data[(y * width + x) * channels + c] ?? 0;
        }
        out[(oy * outW + ox) * channels + c] = sum * weight;
      }
    }
  }
  return { data: out, width: outW, height: outH };
}
