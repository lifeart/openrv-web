import { describe, it, expect } from 'vitest';
import { downsampleFloatImage } from './downsampleFloatImage';

describe('downsampleFloatImage', () => {
  it('DFI-001: averages blocks and rounds uneven sizes up', () => {
    // prettier-ignore
    const data = new Float32Array([
      1, 3, 10,
      5, 7, 20,
      2, 4, 30,
    ]);
    const result = downsampleFloatImage(data, 3, 3, 1, 2);
    expect(result).toEqual({ width: 2, height: 2, data: new Float32Array([4, 15, 3, 30]) });
  });

  it('DFI-002: keeps channels apart and values above 1.0', () => {
    const data = new Float32Array([8, 0, 0, 1, 24, 2, 0, 1]);
    expect(downsampleFloatImage(data, 2, 1, 4, 2).data).toEqual(new Float32Array([16, 1, 0, 1]));
  });

  it('DFI-003: factor 1 returns the input untouched', () => {
    const data = new Float32Array(4);
    expect(downsampleFloatImage(data, 1, 1, 4, 1).data).toBe(data);
  });
});
