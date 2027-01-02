/**
 * Log2 view on a real GPU: the full viewer.frag.glsl with the other stages at identity.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createTestGL, compileShader, linkProgram, createFullscreenQuad } from './helpers/webgl2';
import { readPixelsGL } from './helpers/pixels';
import { createSolidTexture } from './helpers/textures';
import { setupIdentityPipeline } from './helpers/pipeline';

import viewerVertSrc from '../shaders/viewer.vert.glsl?raw';
import viewerFragSrc from '../shaders/viewer.frag.glsl?raw';

const srgbToLinear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);

describe('Log2 view (real GPU)', () => {
  let gl: WebGL2RenderingContext;
  let program: WebGLProgram;
  let quad: ReturnType<typeof createFullscreenQuad>;

  beforeEach(() => {
    ({ gl } = createTestGL(1, 1));
    const vert = compileShader(gl, gl.VERTEX_SHADER, viewerVertSrc);
    const frag = compileShader(gl, gl.FRAGMENT_SHADER, viewerFragSrc);
    program = linkProgram(gl, vert, frag);
    gl.deleteShader(vert);
    gl.deleteShader(frag);
    quad = createFullscreenQuad(gl);
  });

  afterEach(() => {
    quad.dispose();
    gl.deleteProgram(program);
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  });

  /** Show one pixel with the range -8 to +8 stops and return its R, G, B as 0..1. */
  function show(rgb: [number, number, number], ints: Record<string, number> = {}): number[] {
    setupIdentityPipeline(gl, program);
    gl.uniform2f(gl.getUniformLocation(program, 'u_log2Range'), -8, 8);
    for (const [name, value] of Object.entries({ u_log2Enabled: 1, ...ints })) {
      gl.uniform1i(gl.getUniformLocation(program, name), value);
    }
    const { texture, dispose } = createSolidTexture(gl, ...rgb, 1, 'float32');
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    quad.draw();
    const pixel = readPixelsGL(gl, 0, 0, 1, 1);
    dispose();
    return Array.from(pixel.subarray(0, 3), (v) => v / 255);
  }

  function expectClose(actual: number[], expected: number[]): void {
    expected.forEach((value, i) => expect(Math.abs(actual[i]! - value), `channel ${i}`).toBeLessThan(0.006));
  }

  it('GPU-LOG2-001: every stop is the same step', () => {
    expectClose(show([1, 2 ** 4, 2 ** -4]), [0.5, 0.75, 0.25]);
  });

  it('GPU-LOG2-002: values outside the range, zero and negative values stay black or white', () => {
    expectClose(show([2 ** 12, 2 ** -12, 0]), [1, 0, 0]);
    expectClose(show([-3, -0.001, 2 ** 8]), [0, 0, 1]);
  });

  it('GPU-LOG2-003: an sRGB-encoded source is linearized first', () => {
    const level = (Math.log2(srgbToLinear(0.5)) + 8) / 16;
    expectClose(show([0.5, 0.5, 0.5], { u_displayReferred: 1 }), [level, level, level]);
  });

  it('GPU-LOG2-004: luminance is taken before the logarithm', () => {
    const level = (Math.log2(0.2126 * 16 + 0.7152 + 0.0722) + 8) / 16;
    expectClose(show([16, 1, 1], { u_channelMode: 5 }), [level, level, level]);
  });

  it('GPU-LOG2-005: a linear surface gets the light of the same gray', () => {
    const light = srgbToLinear(0.75);
    expectClose(show([16, 16, 16], { u_outputEncoding: 1 }), [light, light, light]);
  });

  it('GPU-LOG2-006: scopes measure the image, not the view', () => {
    expectClose(show([0.25, 0.5, 1], { u_scopeAnalysis: 1 }), [0.25, 0.5, 1]);
  });
});
