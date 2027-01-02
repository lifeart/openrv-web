/**
 * GPULUTChain on a real GPU: what the File, Look and Display LUTs of the LUT
 * pipeline do to the pixels of the viewer canvas.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { GPULUTChain } from '../GPULUTChain';
import type { LUT3D } from '../../LUTLoader';

const W = 4;
const H = 4;

/** A 2x2x2 cube in .cube order (red index fastest). */
function makeLUT(fn: (r: number, g: number, b: number) => [number, number, number]): LUT3D {
  const data: number[] = [];
  for (let b = 0; b < 2; b++) for (let g = 0; g < 2; g++) for (let r = 0; r < 2; r++) data.push(...fn(r, g, b));
  return {
    type: '3d',
    title: 'test',
    size: 2,
    domainMin: [0, 0, 0],
    domainMax: [1, 1, 1],
    data: new Float32Array(data),
  };
}

const IDENTITY = makeLUT((r, g, b) => [r, g, b]);
const HALF = makeLUT((r, g, b) => [r / 2, g / 2, b / 2]);
const SWAP_RED_BLUE = makeLUT((r, g, b) => [b, g, r]);

describe('GPULUTChain (real GPU)', () => {
  let gl: WebGL2RenderingContext;
  let chain: GPULUTChain;

  /** Run the chain over a canvas of one color and return a pixel of the result. */
  function apply(setStages: (chain: GPULUTChain) => void): number[] {
    gl = document.createElement('canvas').getContext('webgl2', { premultipliedAlpha: false })!;
    chain = new GPULUTChain(gl);
    setStages(chain);

    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = 'rgb(200, 100, 40)';
    ctx.fillRect(0, 0, W, H);
    chain.applyToCanvas(ctx, W, H);
    return Array.from(ctx.getImageData(1, 1, 1, 1).data);
  }

  function expectPixel(actual: number[], expected: number[]): void {
    expected.forEach((value, i) => expect(Math.abs(actual[i]! - value), `channel ${i} of ${actual}`).toBeLessThan(2));
  }

  afterEach(() => {
    chain.dispose();
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  });

  it('GCHAIN-GPU-001: an identity LUT leaves the picture as it is', () => {
    expectPixel(
      apply((c) => c.setFileLUT(IDENTITY)),
      [200, 100, 40, 255],
    );
  });

  it.each(['File', 'Look', 'Display'] as const)('GCHAIN-GPU-002: the %s LUT changes the picture', (stage) => {
    expectPixel(
      apply((c) => c[`set${stage}LUT`](HALF)),
      [100, 50, 20, 255],
    );
  });

  it('GCHAIN-GPU-003: the stages add up', () => {
    expectPixel(
      apply((c) => {
        c.setFileLUT(HALF);
        c.setLookLUT(HALF);
        c.setDisplayLUT(SWAP_RED_BLUE);
      }),
      [10, 25, 50, 255],
    );
  });
});
