/**
 * Marks for NaN, infinity and negative source values, on a real GPU.
 *
 * Runs the full viewer.frag.glsl with the other stages set to identity. The
 * bad values have to be recognized after the real texture upload, and a single
 * bad texel has to stay visible when the image is shown smaller than it is.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createTestGL, compileShader, linkProgram, createFullscreenQuad } from './helpers/webgl2';
import { readPixelsGL } from './helpers/pixels';
import { setupIdentityPipeline } from './helpers/pipeline';

import viewerVertSrc from '../shaders/viewer.vert.glsl?raw';
import viewerFragSrc from '../shaders/viewer.frag.glsl?raw';

const MAGENTA = [255, 0, 255, 255];
const YELLOW = [255, 255, 0, 255];
const CYAN = [0, 255, 255, 255];

type Texel = [number, number, number];
const GRAY: Texel = [0.5, 0.5, 0.5];

describe('Invalid pixel marks (real GPU)', () => {
  let gl: WebGL2RenderingContext;
  let program: WebGLProgram;
  let quad: ReturnType<typeof createFullscreenQuad>;

  function setup(viewSize: number): void {
    ({ gl } = createTestGL(viewSize, viewSize));
    const vert = compileShader(gl, gl.VERTEX_SHADER, viewerVertSrc);
    const frag = compileShader(gl, gl.FRAGMENT_SHADER, viewerFragSrc);
    program = linkProgram(gl, vert, frag);
    gl.deleteShader(vert);
    gl.deleteShader(frag);
    quad = createFullscreenQuad(gl);
  }

  beforeEach(() => setup(4));

  afterEach(() => {
    quad.dispose();
    gl.deleteProgram(program);
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  });

  /** Draw a square image and return the 4x4 view, one RGBA array per pixel, first row at v = 0. */
  function render(
    imageSize: number,
    texels: Map<number, Texel>,
    marks: { invalid?: boolean; negative?: boolean; scope?: boolean },
    internalFormat: 'RGBA32F' | 'RGBA16F' = 'RGBA32F',
  ): number[][] {
    const data = new Float32Array(imageSize * imageSize * 4);
    for (let i = 0; i < imageSize * imageSize; i++) data.set([...(texels.get(i) ?? GRAY), 1], i * 4);

    setupIdentityPipeline(gl, program);
    const flag = (name: string, on: boolean | undefined) =>
      gl.uniform1i(gl.getUniformLocation(program, name), on ? 1 : 0);
    flag('u_zebraEnabled', true);
    flag('u_invalidPixelsEnabled', marks.invalid);
    flag('u_negativePixelsEnabled', marks.negative);
    flag('u_scopeAnalysis', marks.scope);

    const texture = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    for (const filter of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) {
      gl.texParameteri(gl.TEXTURE_2D, filter, gl.NEAREST);
    }
    for (const wrap of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) {
      gl.texParameteri(gl.TEXTURE_2D, wrap, gl.CLAMP_TO_EDGE);
    }
    gl.texImage2D(gl.TEXTURE_2D, 0, gl[internalFormat], imageSize, imageSize, 0, gl.RGBA, gl.FLOAT, data);

    gl.viewport(0, 0, 4, 4);
    quad.draw();
    const pixels = readPixelsGL(gl, 0, 0, 4, 4);
    gl.deleteTexture(texture);

    return Array.from({ length: 16 }, (_, i) => Array.from(pixels.subarray(i * 4, i * 4 + 4)));
  }

  /** Indexes of the view pixels that have the color. */
  const where = (view: number[][], color: number[]) =>
    view.flatMap((pixel, i) => (pixel.every((v, c) => v === color[c]) ? [i] : []));

  const bad = new Map<number, Texel>([
    [0, [NaN, 0.5, 0.5]],
    [1, [0.5, NaN, 0.5]],
    [2, [0.5, 0.5, NaN]],
    [4, [Infinity, 0.5, 0.5]],
    [5, [0.5, 0.5, -Infinity]],
    [8, [-0.25, 0.5, 0.5]],
    [9, [0.5, -1e-4, 0.5]],
    [10, [-0, 0, 0]],
    [11, [65504, 1, 1]],
    [12, [NaN, -1, Infinity]],
  ]);

  for (const format of ['RGBA32F', 'RGBA16F'] as const) {
    it(`GPU-INV-001: marks each kind of value in its color (${format})`, () => {
      const view = render(4, bad, { invalid: true, negative: true }, format);
      // The quad may be drawn with v flipped, so compare rows in image order
      const rows = where(view, MAGENTA).includes(0) ? [0, 1, 2, 3] : [3, 2, 1, 0];
      const image = rows.flatMap((row) => view.slice(row * 4, row * 4 + 4));

      expect(where(image, MAGENTA)).toEqual([0, 1, 2, 12]);
      expect(where(image, YELLOW)).toEqual([4, 5]);
      // Minus zero and large finite values are valid
      expect(where(image, CYAN)).toEqual([8, 9]);
    });
  }

  it('GPU-INV-002: each checkbox turns on only its own marks', () => {
    const invalidOnly = render(4, bad, { invalid: true });
    expect(where(invalidOnly, MAGENTA)).toHaveLength(4);
    expect(where(invalidOnly, YELLOW)).toHaveLength(2);
    expect(where(invalidOnly, CYAN)).toHaveLength(0);

    const negativeOnly = render(4, bad, { negative: true });
    expect(where(negativeOnly, MAGENTA)).toHaveLength(0);
    expect(where(negativeOnly, YELLOW)).toHaveLength(0);
    // Includes the texel that is NaN, -1 and infinity at once
    expect(where(negativeOnly, CYAN)).toHaveLength(3);
  });

  it('GPU-INV-003: one bad texel stays visible when the image is shown 8 times smaller', () => {
    for (const at of [0, 31, 32 * 13 + 21, 32 * 31 + 31]) {
      const view = render(32, new Map([[at, [NaN, 0, 0] as Texel]]), { invalid: true });
      expect(where(view, MAGENTA), `texel ${at}`).toHaveLength(1);
    }
  });

  it('GPU-INV-004: a good image has no marks', () => {
    const view = render(32, new Map(), { invalid: true, negative: true });
    for (const color of [MAGENTA, YELLOW, CYAN]) expect(where(view, color)).toHaveLength(0);
  });

  it('GPU-INV-005: scopes measure the image without the marks', () => {
    const view = render(4, new Map([[5, [-0.25, 0.5, 0.5] as Texel]]), { negative: true, scope: true });
    expect(where(view, CYAN)).toHaveLength(0);
  });
});
