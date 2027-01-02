/**
 * Renderer HDR Output Mode Tests
 *
 * Tests for HDR output mode support in the Renderer class.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { Renderer } from './Renderer';
import { IPImage } from '../core/image/Image';
import type { DisplayCapabilities } from '../color/DisplayCapabilities';
import { DEFAULT_CAPABILITIES } from '../color/DisplayCapabilities';
import {
  createMockRendererGL as createMockGL,
  initRendererWithMockGL,
  getLastUniform1i,
  getLastUniform1f,
} from '../../test/mocks';
import { OUTPUT_ENCODING_LINEAR } from '../config/RenderConfig';

/**
 * Create capabilities with specified HDR support.
 */
function makeCaps(overrides: Partial<DisplayCapabilities> = {}): DisplayCapabilities {
  return { ...DEFAULT_CAPABILITIES, ...overrides };
}

describe('Renderer HDR Output Mode', () => {
  let renderer: Renderer;

  beforeEach(() => {
    renderer = new Renderer();
  });

  it('REN-HDR-004: setHDROutputMode returns true for HLG when supported', () => {
    initRendererWithMockGL(renderer, { supportHLG: true });
    const caps = makeCaps({ webglHLG: true });

    const result = renderer.setHDROutputMode('hlg', caps);

    expect(result).toBe(true);
    expect(renderer.getHDROutputMode()).toBe('hlg');
  });

  it('REN-HDR-005: setHDROutputMode returns false for HLG when unsupported', () => {
    initRendererWithMockGL(renderer);
    const caps = makeCaps({ webglHLG: false });

    const result = renderer.setHDROutputMode('hlg', caps);

    expect(result).toBe(false);
    expect(renderer.getHDROutputMode()).toBe('sdr');
  });

  it('REN-HDR-006: setHDROutputMode returns true for PQ when supported', () => {
    initRendererWithMockGL(renderer, { supportPQ: true });
    const caps = makeCaps({ webglPQ: true });

    const result = renderer.setHDROutputMode('pq', caps);

    expect(result).toBe(true);
    expect(renderer.getHDROutputMode()).toBe('pq');
  });

  it('REN-HDR-007: setHDROutputMode returns false for PQ when unsupported', () => {
    initRendererWithMockGL(renderer);
    const caps = makeCaps({ webglPQ: false });

    const result = renderer.setHDROutputMode('pq', caps);

    expect(result).toBe(false);
    expect(renderer.getHDROutputMode()).toBe('sdr');
  });

  it('REN-HDR-008: setHDROutputMode SDR reverts to P3 when P3 supported', () => {
    const mockGL = initRendererWithMockGL(renderer, { supportP3: true, supportHLG: true });
    const caps = makeCaps({ webglP3: true, webglHLG: true });

    // First set to HLG
    renderer.setHDROutputMode('hlg', caps);
    expect(renderer.getHDROutputMode()).toBe('hlg');

    // Then revert to SDR
    const result = renderer.setHDROutputMode('sdr', caps);

    expect(result).toBe(true);
    expect(renderer.getHDROutputMode()).toBe('sdr');
    expect((mockGL as unknown as { drawingBufferColorSpace: string }).drawingBufferColorSpace).toBe('display-p3');
  });

  it('REN-HDR-009: setHDROutputMode SDR reverts to sRGB when P3 unsupported', () => {
    const mockGL = initRendererWithMockGL(renderer, { supportHLG: true });
    const caps = makeCaps({ webglP3: false, webglHLG: true });

    // First set to HLG
    renderer.setHDROutputMode('hlg', caps);

    // Then revert to SDR
    const result = renderer.setHDROutputMode('sdr', caps);

    expect(result).toBe(true);
    expect(renderer.getHDROutputMode()).toBe('sdr');
    expect((mockGL as unknown as { drawingBufferColorSpace: string }).drawingBufferColorSpace).toBe('srgb');
  });

  it('REN-HDR-010: setHDROutputMode returns false when gl is null', () => {
    // Do not initialize renderer - gl is null
    const caps = makeCaps({ webglHLG: true });

    const result = renderer.setHDROutputMode('hlg', caps);

    expect(result).toBe(false);
    expect(renderer.getHDROutputMode()).toBe('sdr');
  });

  it('REN-HDR-011: getHDROutputMode defaults to sdr', () => {
    expect(renderer.getHDROutputMode()).toBe('sdr');
  });

  it('REN-HDR-012: setHDROutputMode catches exceptions and returns false', () => {
    const canvas = document.createElement('canvas');
    const throwingGL = createMockGL();

    // Make drawingBufferColorSpace setter throw
    Object.defineProperty(throwingGL, 'drawingBufferColorSpace', {
      get: () => 'srgb',
      set: () => {
        throw new Error('Not supported');
      },
      configurable: true,
    });

    canvas.getContext = ((contextId: string) => {
      if (contextId === 'webgl2') return throwingGL;
      return null;
    }) as typeof canvas.getContext;

    renderer.initialize(canvas);
    const caps = makeCaps({ webglHLG: true });

    const result = renderer.setHDROutputMode('hlg', caps);

    expect(result).toBe(false);
    expect(renderer.getHDROutputMode()).toBe('sdr');
  });
});

describe('Renderer SDR Frame Rendering (Phase 1A)', () => {
  let renderer: Renderer;

  beforeEach(() => {
    renderer = new Renderer();
  });

  it('REN-SDR-001: renderSDRFrame returns null when not initialized', () => {
    const canvas = document.createElement('canvas');
    const result = renderer.renderSDRFrame(canvas);
    expect(result).toBeNull();
  });

  it('REN-SDR-002: renderSDRFrame returns canvas after successful render', () => {
    const mockGL = initRendererWithMockGL(renderer);
    // texImage2D is mocked, so upload won't fail
    const sourceCanvas = document.createElement('canvas');
    sourceCanvas.width = 100;
    sourceCanvas.height = 100;

    renderer.resize(100, 100);
    const result = renderer.renderSDRFrame(sourceCanvas);

    expect(result).toBeInstanceOf(HTMLCanvasElement);
    // Should have called texImage2D for the SDR texture upload
    expect(mockGL.texImage2D).toHaveBeenCalled();
    // Should have called drawArrays to render the quad
    expect(mockGL.drawArrays).toHaveBeenCalled();
  });

  it('REN-SDR-003: renderSDRFrame sets inputTransfer to 0 (sRGB)', () => {
    const mockGL = initRendererWithMockGL(renderer);
    const sourceCanvas = document.createElement('canvas');

    renderer.resize(100, 100);
    renderer.renderSDRFrame(sourceCanvas);

    // u_inputTransfer should be set to 0 (INPUT_TRANSFER_SRGB)
    expect(getLastUniform1i(mockGL, 'u_inputTransfer')).toBe(0);
  });

  it('REN-SDR-004: renderSDRFrame uses color adjustments', () => {
    const mockGL = initRendererWithMockGL(renderer);
    const sourceCanvas = document.createElement('canvas');

    renderer.setColorAdjustments({
      exposure: 2,
      gamma: 1.5,
      saturation: 0.5,
      contrast: 1.2,
      brightness: 0.1,
      temperature: 50,
      tint: -25,
      vibrance: 0,
      vibranceSkinProtection: true,
      clarity: 0,
      hueRotation: 0,
      highlights: 0,
      shadows: 0,
      whites: 0,
      blacks: 0,
    });

    renderer.resize(100, 100);
    renderer.renderSDRFrame(sourceCanvas);

    // Verify color adjustment uniforms were set with the specified values
    expect(getLastUniform1f(mockGL, 'u_saturation')).toBe(0.5);
    expect(getLastUniform1f(mockGL, 'u_brightness')).toBe(0.1);
  });

  it('REN-SDR-005: renderSDRFrame sets outputMode to 0 (SDR clamp)', () => {
    const mockGL = initRendererWithMockGL(renderer);
    const sourceCanvas = document.createElement('canvas');

    renderer.resize(100, 100);
    renderer.renderSDRFrame(sourceCanvas);

    // u_outputMode should be set to 0 (OUTPUT_MODE_SDR)
    expect(getLastUniform1i(mockGL, 'u_outputMode')).toBe(0);
  });

  it('REN-SDR-005a: on an HLG buffer, SDR frames are decoded from sRGB and HLG-encoded in BT.2020', () => {
    const mockGL = initRendererWithMockGL(renderer, { supportHLG: true });
    renderer.setHDROutputMode('hlg', makeCaps({ webglHLG: true }));

    renderer.resize(100, 100);
    renderer.renderSDRFrame(document.createElement('canvas'));

    expect(getLastUniform1i(mockGL, 'u_outputEncoding')).toBe(4); // OUTPUT_ENCODING_HLG
    expect(getLastUniform1i(mockGL, 'u_inputTransfer')).toBe(5); // INPUT_TRANSFER_SRGB_TO_LINEAR
    expect(getLastUniform1i(mockGL, 'u_outputPrimariesEnabled')).toBe(1);
    expect(getLastUniform1i(mockGL, 'u_inputPrimariesEnabled')).toBe(0);
    expect(getLastUniform1i(mockGL, 'u_outputMode')).toBe(0);
  });

  it('REN-SDR-005b: on a PQ buffer, SDR frames are PQ-encoded', () => {
    const mockGL = initRendererWithMockGL(renderer, { supportPQ: true });
    renderer.setHDROutputMode('pq', makeCaps({ webglPQ: true }));

    renderer.resize(100, 100);
    renderer.renderSDRFrame(document.createElement('canvas'));

    expect(getLastUniform1i(mockGL, 'u_outputEncoding')).toBe(3); // OUTPUT_ENCODING_PQ
    expect(getLastUniform1i(mockGL, 'u_inputTransfer')).toBe(5);
    expect(getLastUniform1i(mockGL, 'u_outputPrimariesEnabled')).toBe(1);
  });

  it('REN-SDR-005c: SDR and extended buffers keep the display-encoded path', () => {
    const mockGL = initRendererWithMockGL(renderer);
    renderer.resize(100, 100);
    renderer.renderSDRFrame(document.createElement('canvas'));
    expect(getLastUniform1i(mockGL, 'u_outputEncoding')).toBe(0); // OUTPUT_ENCODING_DISPLAY
    expect(getLastUniform1i(mockGL, 'u_inputTransfer')).toBe(0);

    renderer.setHDROutputMode('extended', makeCaps({ webglDrawingBufferStorage: true }));
    renderer.renderSDRFrame(document.createElement('canvas'));
    expect(getLastUniform1i(mockGL, 'u_outputEncoding')).toBe(0);
    expect(getLastUniform1i(mockGL, 'u_inputTransfer')).toBe(0);
  });

  it('REN-SDR-006: renderSDRFrame reuses SDR texture across calls', () => {
    const mockGL = initRendererWithMockGL(renderer);
    const sourceCanvas = document.createElement('canvas');
    const createTextureMock = mockGL.createTexture as unknown as ReturnType<typeof vi.fn>;

    renderer.resize(100, 100);
    renderer.renderSDRFrame(sourceCanvas);
    const firstCreateCount = createTextureMock.mock.calls.length;

    renderer.renderSDRFrame(sourceCanvas);
    const secondCreateCount = createTextureMock.mock.calls.length;

    // Should not create another texture on the second call
    expect(secondCreateCount).toBe(firstCreateCount);
  });

  it('REN-SDR-007: renderSDRFrame accepts HTMLImageElement', () => {
    initRendererWithMockGL(renderer);
    const img = document.createElement('img');

    renderer.resize(100, 100);
    const result = renderer.renderSDRFrame(img);

    expect(result).toBeInstanceOf(HTMLCanvasElement);
  });

  it('REN-SDR-008: renderSDRFrame accepts HTMLVideoElement', () => {
    initRendererWithMockGL(renderer);
    const video = document.createElement('video');

    renderer.resize(100, 100);
    const result = renderer.renderSDRFrame(video);

    expect(result).toBeInstanceOf(HTMLCanvasElement);
  });

  it('REN-SDR-009: getCanvasElement returns null when not initialized', () => {
    const result = renderer.getCanvasElement();
    expect(result).toBeNull();
  });

  it('REN-SDR-010: getCanvasElement returns canvas after initialization', () => {
    initRendererWithMockGL(renderer);
    const result = renderer.getCanvasElement();
    expect(result).toBeInstanceOf(HTMLCanvasElement);
  });

  it('REN-SDR-011: dispose cleans up SDR texture', () => {
    const mockGL = initRendererWithMockGL(renderer);
    const sourceCanvas = document.createElement('canvas');

    renderer.resize(100, 100);
    renderer.renderSDRFrame(sourceCanvas);

    renderer.dispose();

    // deleteTexture should have been called for the SDR texture
    expect(mockGL.deleteTexture).toHaveBeenCalled();
  });

  it('REN-SDR-012: renderSDRFrame binds curves LUT when curves enabled', () => {
    const mockGL = initRendererWithMockGL(renderer);
    const sourceCanvas = document.createElement('canvas');

    // Set up curves with a non-identity LUT
    const luts = {
      red: new Uint8Array(256),
      green: new Uint8Array(256),
      blue: new Uint8Array(256),
      master: new Uint8Array(256),
    };
    // Make it non-identity by changing one value
    for (let i = 0; i < 256; i++) {
      luts.red[i] = i;
      luts.green[i] = i;
      luts.blue[i] = i;
      luts.master[i] = i;
    }
    luts.red[128] = 200; // Non-identity
    renderer.setCurvesLUT(luts);

    renderer.resize(100, 100);
    renderer.renderSDRFrame(sourceCanvas);

    // u_curvesEnabled should be set to 1 (curves active)
    expect(getLastUniform1i(mockGL, 'u_curvesEnabled')).toBe(1);
    // activeTexture should have been called for curves LUT texture binding
    expect(mockGL.activeTexture).toHaveBeenCalled();
  });

  it('REN-SDR-013: renderSDRFrame applies tone mapping state', () => {
    const mockGL = initRendererWithMockGL(renderer);
    const sourceCanvas = document.createElement('canvas');

    renderer.setToneMappingState({
      enabled: true,
      operator: 'aces',
    });

    renderer.resize(100, 100);
    renderer.renderSDRFrame(sourceCanvas);

    // u_toneMappingOperator should be set to 3 (ACES code)
    expect(getLastUniform1i(mockGL, 'u_toneMappingOperator')).toBe(3);
  });

  it('REN-SDR-014: renderSDRFrame applies color inversion', () => {
    const mockGL = initRendererWithMockGL(renderer);
    const sourceCanvas = document.createElement('canvas');

    renderer.setColorInversion(true);

    renderer.resize(100, 100);
    renderer.renderSDRFrame(sourceCanvas);

    // u_invert should be set to 1 (inversion enabled)
    expect(getLastUniform1i(mockGL, 'u_invert')).toBe(1);
  });
});

describe('Renderer Phase 1B: New GPU Shader Effects', () => {
  let renderer: Renderer;

  beforeEach(() => {
    renderer = new Renderer();
  });

  it('REN-1B-001: setHighlightsShadows sets shader uniforms', () => {
    const mockGL = initRendererWithMockGL(renderer);
    const sourceCanvas = document.createElement('canvas');

    renderer.setHighlightsShadows({ highlights: 50, shadows: -30, whites: 20, blacks: -10 });
    renderer.resize(100, 100);
    renderer.renderSDRFrame(sourceCanvas);

    // u_hsEnabled should be set to 1 (non-zero values enable the effect)
    expect(getLastUniform1i(mockGL, 'u_hsEnabled')).toBe(1);
  });

  it('REN-1B-002: setVibrance sets shader uniforms', () => {
    const mockGL = initRendererWithMockGL(renderer);
    const sourceCanvas = document.createElement('canvas');

    renderer.setVibrance({ vibrance: 75, skinProtection: true });
    renderer.resize(100, 100);
    renderer.renderSDRFrame(sourceCanvas);

    // u_vibranceEnabled should be set to 1 (non-zero vibrance enables the effect)
    expect(getLastUniform1i(mockGL, 'u_vibranceEnabled')).toBe(1);
  });

  it('REN-1B-003: setClarity sets shader uniforms', () => {
    const mockGL = initRendererWithMockGL(renderer);
    const sourceCanvas = document.createElement('canvas');

    renderer.setClarity({ clarity: 50 });
    renderer.resize(100, 100);
    renderer.renderSDRFrame(sourceCanvas);

    // u_clarityEnabled should be set to 1 (non-zero clarity enables the effect)
    expect(getLastUniform1i(mockGL, 'u_clarityEnabled')).toBe(1);
  });

  it('REN-1B-004: setSharpen sets shader uniforms', () => {
    const mockGL = initRendererWithMockGL(renderer);
    const sourceCanvas = document.createElement('canvas');

    renderer.setSharpen({ amount: 60 });
    renderer.resize(100, 100);
    renderer.renderSDRFrame(sourceCanvas);

    // u_sharpenEnabled should be set to 1 (non-zero amount enables the effect)
    expect(getLastUniform1i(mockGL, 'u_sharpenEnabled')).toBe(1);
  });

  it('REN-1B-005: setHSLQualifier sets shader uniforms', () => {
    const mockGL = initRendererWithMockGL(renderer);
    const sourceCanvas = document.createElement('canvas');

    renderer.setHSLQualifier({
      enabled: true,
      hue: { center: 120, width: 60, softness: 30 },
      saturation: { center: 50, width: 80, softness: 20 },
      luminance: { center: 50, width: 100, softness: 10 },
      correction: { hueShift: 30, saturationScale: 1.5, luminanceScale: 0.8 },
      invert: false,
      mattePreview: false,
    });
    renderer.resize(100, 100);
    renderer.renderSDRFrame(sourceCanvas);

    // u_hslQualifierEnabled should be set to 1 (HSL qualifier enabled)
    expect(getLastUniform1i(mockGL, 'u_hslQualifierEnabled')).toBe(1);
  });

  it('REN-1B-006: setHighlightsShadows with zero values disables effect', () => {
    const mockGL = initRendererWithMockGL(renderer);
    const sourceCanvas = document.createElement('canvas');

    renderer.setHighlightsShadows({ highlights: 0, shadows: 0, whites: 0, blacks: 0 });
    renderer.resize(100, 100);
    renderer.renderSDRFrame(sourceCanvas);

    // u_hsEnabled should be set to 0 (all-zero values disable the effect)
    expect(getLastUniform1i(mockGL, 'u_hsEnabled')).toBe(0);
  });

  it('REN-1B-007: setVibrance with zero disables effect', () => {
    const mockGL = initRendererWithMockGL(renderer);
    const sourceCanvas = document.createElement('canvas');

    renderer.setVibrance({ vibrance: 0, skinProtection: true });
    renderer.resize(100, 100);
    renderer.renderSDRFrame(sourceCanvas);

    // u_vibranceEnabled should be set to 0 (zero vibrance disables the effect)
    expect(getLastUniform1i(mockGL, 'u_vibranceEnabled')).toBe(0);
  });

  it('REN-1B-008: setClarity with zero disables effect', () => {
    const mockGL = initRendererWithMockGL(renderer);
    const sourceCanvas = document.createElement('canvas');

    renderer.setClarity({ clarity: 0 });
    renderer.resize(100, 100);
    renderer.renderSDRFrame(sourceCanvas);

    // u_clarityEnabled should be set to 0 (zero clarity disables the effect)
    expect(getLastUniform1i(mockGL, 'u_clarityEnabled')).toBe(0);
  });

  it('REN-1B-009: setSharpen with zero disables effect', () => {
    const mockGL = initRendererWithMockGL(renderer);
    const sourceCanvas = document.createElement('canvas');

    renderer.setSharpen({ amount: 0 });
    renderer.resize(100, 100);
    renderer.renderSDRFrame(sourceCanvas);

    // u_sharpenEnabled should be set to 0 (zero amount disables the effect)
    expect(getLastUniform1i(mockGL, 'u_sharpenEnabled')).toBe(0);
  });

  it('REN-1B-010: setHSLQualifier with disabled state disables effect', () => {
    const mockGL = initRendererWithMockGL(renderer);
    const sourceCanvas = document.createElement('canvas');

    renderer.setHSLQualifier({
      enabled: false,
      hue: { center: 0, width: 30, softness: 20 },
      saturation: { center: 50, width: 100, softness: 10 },
      luminance: { center: 50, width: 100, softness: 10 },
      correction: { hueShift: 0, saturationScale: 1, luminanceScale: 1 },
      invert: false,
      mattePreview: false,
    });
    renderer.resize(100, 100);
    renderer.renderSDRFrame(sourceCanvas);

    // u_hslQualifierEnabled should be set to 0 (HSL qualifier disabled)
    expect(getLastUniform1i(mockGL, 'u_hslQualifierEnabled')).toBe(0);
  });

  it('REN-1B-011: all Phase 1B effects can be active simultaneously', () => {
    const mockGL = initRendererWithMockGL(renderer);
    const sourceCanvas = document.createElement('canvas');

    renderer.setHighlightsShadows({ highlights: 50, shadows: -30, whites: 20, blacks: -10 });
    renderer.setVibrance({ vibrance: 40, skinProtection: true });
    renderer.setClarity({ clarity: 30 });
    renderer.setSharpen({ amount: 50 });
    renderer.setHSLQualifier({
      enabled: true,
      hue: { center: 180, width: 45, softness: 25 },
      saturation: { center: 60, width: 70, softness: 15 },
      luminance: { center: 40, width: 90, softness: 5 },
      correction: { hueShift: -15, saturationScale: 1.2, luminanceScale: 0.9 },
      invert: true,
      mattePreview: false,
    });

    renderer.resize(100, 100);
    renderer.renderSDRFrame(sourceCanvas);

    // All Phase 1B effect enable uniforms should be set to 1
    expect(getLastUniform1i(mockGL, 'u_hsEnabled')).toBe(1);
    expect(getLastUniform1i(mockGL, 'u_vibranceEnabled')).toBe(1);
    expect(getLastUniform1i(mockGL, 'u_clarityEnabled')).toBe(1);
    expect(getLastUniform1i(mockGL, 'u_sharpenEnabled')).toBe(1);
    expect(getLastUniform1i(mockGL, 'u_hslQualifierEnabled')).toBe(1);
  });

  it('REN-1B-012: HSL qualifier matte preview mode works', () => {
    const mockGL = initRendererWithMockGL(renderer);
    const sourceCanvas = document.createElement('canvas');

    renderer.setHSLQualifier({
      enabled: true,
      hue: { center: 120, width: 60, softness: 30 },
      saturation: { center: 50, width: 80, softness: 20 },
      luminance: { center: 50, width: 100, softness: 10 },
      correction: { hueShift: 0, saturationScale: 1, luminanceScale: 1 },
      invert: false,
      mattePreview: true,
    });

    renderer.resize(100, 100);
    renderer.renderSDRFrame(sourceCanvas);

    // u_hslQualifierEnabled should be 1 and u_hslMattePreview should be 1
    expect(getLastUniform1i(mockGL, 'u_hslQualifierEnabled')).toBe(1);
    expect(getLastUniform1i(mockGL, 'u_hslMattePreview')).toBe(1);
  });

  it('REN-SDR-016: renderSDRFrame after PQ HDR frame resets _lastInputTransferCode to SRGB', () => {
    initRendererWithMockGL(renderer, { supportPQ: true });
    const sourceCanvas = document.createElement('canvas');

    renderer.resize(100, 100);

    // First, render a PQ HDR frame so _lastInputTransferCode becomes 2 (PQ).
    const hdrImage = new IPImage({
      width: 10,
      height: 10,
      channels: 4,
      dataType: 'uint8',
    });
    hdrImage.metadata.transferFunction = 'pq';
    renderer.renderImage(hdrImage);

    // Sanity check: cached input-transfer code should now be 2 (PQ).
    expect(renderer.getLastInputTransferCodeForTest()).toBe(2);

    // Now render an SDR frame and verify the cached code is reset to 0 (sRGB).
    renderer.renderSDRFrame(sourceCanvas);
    expect(renderer.getLastInputTransferCodeForTest()).toBe(0);
  });

  // REN-LIN-006 mirrors REN-SDR-016 with the linearization-pipeline naming
  // the code-review audit cites (MED-51 family). The Renderer/Color agent's
  // fix at Renderer.ts:2632 (`_lastInputTransferCode = INPUT_TRANSFER_SRGB`)
  // is what makes this assertion hold; if that line regresses, this test
  // — together with REN-SDR-016 — fails fast.
  it('REN-LIN-006: SDR frame after HDR frame resets _lastInputTransferCode to INPUT_TRANSFER_SRGB', () => {
    initRendererWithMockGL(renderer, { supportPQ: true });
    const sourceCanvas = document.createElement('canvas');

    renderer.resize(100, 100);

    const hdrImage = new IPImage({
      width: 10,
      height: 10,
      channels: 4,
      dataType: 'uint8',
    });
    hdrImage.metadata.transferFunction = 'pq';
    renderer.renderImage(hdrImage);
    // After PQ HDR: cached code should be INPUT_TRANSFER_PQ (2).
    expect(renderer.getLastInputTransferCodeForTest()).toBe(2);

    // After SDR: cached code must reset to INPUT_TRANSFER_SRGB (0).
    renderer.renderSDRFrame(sourceCanvas);
    expect(renderer.getLastInputTransferCodeForTest()).toBe(0);
  });
});

/**
 * Regression tests for double-gamma SDR brightness bug.
 *
 * Bug: SDR video content appeared too bright because renderSDRFrame() applied
 * display transfer (sRGB OETF) to already gamma-encoded SDR input via
 * u_displayTransfer = 1, causing double gamma encoding.
 *
 * Fix: renderSDRFrame() overrides u_displayTransfer to 0 after
 * setAllEffectUniforms(), so that SDR input bypasses the display transfer.
 * The HDR path (renderImage()) must NOT override u_displayTransfer.
 */
describe('Renderer SDR Display Transfer Override (regression)', () => {
  /**
   * Create a mock GL context that tracks the LAST value set for
   * u_displayTransfer via uniform1i.
   */
  function createDisplayTransferTrackingGL(): {
    gl: WebGL2RenderingContext;
    getDisplayTransferCalls: () => Array<number>;
  } {
    const locationToName = new Map<object, string>();
    const displayTransferCalls: Array<number> = [];
    const noop = () => {};

    const gl = {
      canvas: document.createElement('canvas'),
      drawingBufferColorSpace: 'srgb',
      getExtension: () => null,
      createProgram: () => ({}),
      attachShader: noop,
      linkProgram: noop,
      getProgramParameter: () => true,
      getProgramInfoLog: () => '',
      deleteShader: noop,
      createShader: () => ({}),
      shaderSource: noop,
      compileShader: noop,
      getShaderParameter: () => true,
      getShaderInfoLog: () => '',
      createVertexArray: () => ({}),
      bindVertexArray: noop,
      createBuffer: () => ({}),
      bindBuffer: noop,
      bufferData: noop,
      enableVertexAttribArray: noop,
      vertexAttribPointer: noop,
      getUniformLocation(_program: WebGLProgram, name: string) {
        const sentinel = { __uniformName: name };
        locationToName.set(sentinel, name);
        return sentinel;
      },
      getAttribLocation: () => 0,
      useProgram: noop,
      uniform1f: noop,
      uniform1i(location: object, value: number) {
        const name = locationToName.get(location);
        if (name === 'u_displayTransfer') {
          displayTransferCalls.push(value);
        }
      },
      uniform1fv: noop,
      uniform2fv: noop,
      uniform3fv: noop,
      uniform4fv: noop,
      uniform1iv: noop,
      uniform2iv: noop,
      uniform3iv: noop,
      uniform4iv: noop,
      uniformMatrix3fv: noop,
      uniformMatrix2fv: noop,
      uniformMatrix4fv: noop,
      activeTexture: noop,
      bindTexture: noop,
      drawArrays: noop,
      viewport: noop,
      clearColor: noop,
      clear: noop,
      createTexture: () => ({}),
      deleteTexture: noop,
      deleteVertexArray: noop,
      deleteBuffer: noop,
      deleteProgram: noop,
      texParameteri: noop,
      texImage2D: noop,
      texImage3D: noop,
      texStorage3D: noop,
      isContextLost: () => false,
      // Constants
      VERTEX_SHADER: 0x8b31,
      FRAGMENT_SHADER: 0x8b30,
      LINK_STATUS: 0x8b82,
      COMPILE_STATUS: 0x8b81,
      ARRAY_BUFFER: 0x8892,
      STATIC_DRAW: 0x88e4,
      FLOAT: 0x1406,
      TEXTURE_2D: 0x0de1,
      TEXTURE_3D: 0x806f,
      TEXTURE0: 0x84c0,
      TEXTURE1: 0x84c1,
      TEXTURE2: 0x84c2,
      TEXTURE3: 0x84c3,
      TRIANGLE_STRIP: 0x0005,
      COLOR_BUFFER_BIT: 0x4000,
      TEXTURE_WRAP_S: 0x2802,
      TEXTURE_WRAP_T: 0x2803,
      TEXTURE_WRAP_R: 0x8072,
      TEXTURE_MIN_FILTER: 0x2801,
      TEXTURE_MAG_FILTER: 0x2800,
      CLAMP_TO_EDGE: 0x812f,
      REPEAT: 0x2901,
      LINEAR: 0x2601,
      RGBA8: 0x8058,
      RGBA: 0x1908,
      UNSIGNED_BYTE: 0x1401,
      RGB32F: 0x8815,
      RGB: 0x1907,
    } as unknown as WebGL2RenderingContext;

    return { gl, getDisplayTransferCalls: () => displayTransferCalls };
  }

  /** Initialize a Renderer with the display-transfer tracking mock. */
  function initWithDisplayTransferTracking(renderer: Renderer): ReturnType<typeof createDisplayTransferTrackingGL> {
    const tracking = createDisplayTransferTrackingGL();
    const canvas = document.createElement('canvas');

    const originalGetContext = canvas.getContext.bind(canvas);
    canvas.getContext = ((contextId: string, _options?: unknown) => {
      if (contextId === 'webgl2') return tracking.gl;
      return originalGetContext(contextId, _options as CanvasRenderingContext2DSettings);
    }) as typeof canvas.getContext;

    renderer.initialize(canvas);
    return tracking;
  }

  it('REN-SDR-DT-001: renderSDRFrame sets u_displayTransfer to 0', () => {
    const renderer = new Renderer();
    const { getDisplayTransferCalls } = initWithDisplayTransferTracking(renderer);
    const sourceCanvas = document.createElement('canvas');

    renderer.resize(100, 100);
    renderer.renderSDRFrame(sourceCanvas);

    const calls = getDisplayTransferCalls();
    // The LAST value set for u_displayTransfer must be 0 (skip display transfer for SDR).
    // setAllEffectUniforms() sets it to this.displayTransferCode (default 1),
    // then the fix overrides it to 0.
    expect(calls.length).toBeGreaterThanOrEqual(1);
    expect(calls[calls.length - 1]).toBe(0);
  });

  it('REN-SDR-DT-002: renderSDRFrame overrides display transfer even when displayTransferCode is non-zero', () => {
    const renderer = new Renderer();
    const { getDisplayTransferCalls } = initWithDisplayTransferTracking(renderer);
    const sourceCanvas = document.createElement('canvas');

    // Set display color state with gamma 2.2 transfer (code 3)
    renderer.setDisplayColorState({
      transferFunction: 3,
      displayGamma: 1.0,
      displayBrightness: 1.0,
      customGamma: 2.2,
    });

    renderer.resize(100, 100);
    renderer.renderSDRFrame(sourceCanvas);

    const calls = getDisplayTransferCalls();
    // setAllEffectUniforms() sets u_displayTransfer to 3 (gamma 2.2),
    // but the SDR override must set it back to 0.
    expect(calls.length).toBeGreaterThanOrEqual(2);
    // First call from setAllEffectUniforms should be 3
    expect(calls[0]).toBe(3);
    // Last call (the override) must be 0
    expect(calls[calls.length - 1]).toBe(0);
  });

  it('REN-SDR-DT-003: renderImage (HDR path) uses displayTransferCode, does not override to 0', () => {
    const renderer = new Renderer();
    const { getDisplayTransferCalls } = initWithDisplayTransferTracking(renderer);

    // Set display color state with gamma 2.2 transfer (code 3)
    renderer.setDisplayColorState({
      transferFunction: 3,
      displayGamma: 1.0,
      displayBrightness: 1.0,
      customGamma: 2.2,
    });

    renderer.resize(100, 100);

    // Create a minimal IPImage for the HDR render path
    const image = new IPImage({
      width: 10,
      height: 10,
      channels: 4,
      dataType: 'uint8',
    });

    renderer.renderImage(image);

    const calls = getDisplayTransferCalls();
    // renderImage should NOT override u_displayTransfer to 0.
    // The last value should be 3 (from setAllEffectUniforms using displayTransferCode).
    expect(calls.length).toBeGreaterThanOrEqual(1);
    expect(calls[calls.length - 1]).toBe(3);
  });

  it('REN-SDR-DT-004: renderSDRFrame retains user-set u_displayGamma and u_displayBrightness values', () => {
    // Create a mock GL context that tracks uniform1f calls for displayGamma and displayBrightness
    function createDisplayUniformTrackingGL(): {
      gl: WebGL2RenderingContext;
      getUniform1fCalls: () => Map<string, number[]>;
    } {
      const locationToName = new Map<object, string>();
      const uniform1fCalls = new Map<string, number[]>();
      const noop = () => {};

      const gl = {
        canvas: document.createElement('canvas'),
        drawingBufferColorSpace: 'srgb',
        getExtension: () => null,
        createProgram: () => ({}),
        attachShader: noop,
        linkProgram: noop,
        getProgramParameter: () => true,
        getProgramInfoLog: () => '',
        deleteShader: noop,
        createShader: () => ({}),
        shaderSource: noop,
        compileShader: noop,
        getShaderParameter: () => true,
        getShaderInfoLog: () => '',
        createVertexArray: () => ({}),
        bindVertexArray: noop,
        createBuffer: () => ({}),
        bindBuffer: noop,
        bufferData: noop,
        enableVertexAttribArray: noop,
        vertexAttribPointer: noop,
        getUniformLocation(_program: WebGLProgram, name: string) {
          const sentinel = { __uniformName: name };
          locationToName.set(sentinel, name);
          return sentinel;
        },
        getAttribLocation: () => 0,
        useProgram: noop,
        uniform1f(location: object, value: number) {
          const name = locationToName.get(location);
          if (name === 'u_displayGamma' || name === 'u_displayBrightness') {
            if (!uniform1fCalls.has(name)) {
              uniform1fCalls.set(name, []);
            }
            uniform1fCalls.get(name)!.push(value);
          }
        },
        uniform1i: noop,
        uniform2fv: noop,
        uniform3fv: noop,
        uniform4fv: noop,
        uniform1iv: noop,
        uniform2iv: noop,
        uniform3iv: noop,
        uniform4iv: noop,
        uniformMatrix3fv: noop,
        uniformMatrix2fv: noop,
        uniformMatrix4fv: noop,
        activeTexture: noop,
        bindTexture: noop,
        pixelStorei: noop,
        createTexture: () => ({}),
        deleteTexture: noop,
        clear: noop,
        clearColor: noop,
        viewport: noop,
        drawArrays: noop,
        deleteBuffer: noop,
        deleteVertexArray: noop,
        deleteProgram: noop,
        texParameteri: noop,
        texImage2D: noop,
        texImage3D: noop,
        texStorage3D: noop,
        isContextLost: () => false,
        // Constants
        VERTEX_SHADER: 0x8b31,
        FRAGMENT_SHADER: 0x8b30,
        LINK_STATUS: 0x8b82,
        COMPILE_STATUS: 0x8b81,
        ARRAY_BUFFER: 0x8892,
        STATIC_DRAW: 0x88e4,
        FLOAT: 0x1406,
        TEXTURE_2D: 0x0de1,
        TEXTURE_3D: 0x806f,
        TEXTURE0: 0x84c0,
        TEXTURE1: 0x84c1,
        TEXTURE2: 0x84c2,
        TEXTURE3: 0x84c3,
        TRIANGLE_STRIP: 0x0005,
        COLOR_BUFFER_BIT: 0x4000,
        TEXTURE_WRAP_S: 0x2802,
        TEXTURE_WRAP_T: 0x2803,
        TEXTURE_WRAP_R: 0x8072,
        TEXTURE_MIN_FILTER: 0x2801,
        TEXTURE_MAG_FILTER: 0x2800,
        CLAMP_TO_EDGE: 0x812f,
        REPEAT: 0x2901,
        LINEAR: 0x2601,
        RGBA8: 0x8058,
        RGBA: 0x1908,
        UNSIGNED_BYTE: 0x1401,
        RGB32F: 0x8815,
        RGB: 0x1907,
      } as unknown as WebGL2RenderingContext;

      return { gl, getUniform1fCalls: () => uniform1fCalls };
    }

    const renderer = new Renderer();
    const { gl, getUniform1fCalls } = createDisplayUniformTrackingGL();
    const canvas = document.createElement('canvas');

    const originalGetContext = canvas.getContext.bind(canvas);
    canvas.getContext = ((contextId: string, _options?: unknown) => {
      if (contextId === 'webgl2') return gl;
      return originalGetContext(contextId, _options as CanvasRenderingContext2DSettings);
    }) as typeof canvas.getContext;

    renderer.initialize(canvas);

    // Set display color state with non-default displayGamma and displayBrightness
    renderer.setDisplayColorState({
      transferFunction: 0, // sRGB
      displayGamma: 1.5, // Non-default value
      displayBrightness: 1.2, // Non-default value
      customGamma: 2.2,
    });

    const sourceCanvas = document.createElement('canvas');
    renderer.resize(100, 100);
    renderer.renderSDRFrame(sourceCanvas);

    const calls = getUniform1fCalls();

    // Verify u_displayGamma was set with the user value (1.5), not overridden to 1.0
    const gammaVals = calls.get('u_displayGamma');
    expect(gammaVals).toBeDefined();
    expect(gammaVals!.length).toBeGreaterThanOrEqual(1);
    expect(gammaVals![gammaVals!.length - 1]).toBe(1.5);

    // Verify u_displayBrightness was set with the user value (1.2), not overridden to 1.0
    const brightnessVals = calls.get('u_displayBrightness');
    expect(brightnessVals).toBeDefined();
    expect(brightnessVals!.length).toBeGreaterThanOrEqual(1);
    expect(brightnessVals![brightnessVals!.length - 1]).toBe(1.2);
  });

  it('REN-SDR-DT-005: renderImage with HDR mode applies display transfer from state (unchanged)', () => {
    const renderer = new Renderer();
    const { getDisplayTransferCalls } = initWithDisplayTransferTracking(renderer);

    // Set display color state with rec709 transfer (code 2)
    renderer.setDisplayColorState({
      transferFunction: 2,
      displayGamma: 1.0,
      displayBrightness: 1.0,
      customGamma: 2.2,
    });

    renderer.resize(100, 100);

    // Create a minimal IPImage for the HDR render path
    const image = new IPImage({
      width: 10,
      height: 10,
      channels: 4,
      dataType: 'uint8',
    });

    renderer.renderImage(image);

    const calls = getDisplayTransferCalls();
    // renderImage should use the display transfer code from state (2), NOT override it.
    // The override happens at the ViewerGLRenderer layer via RenderState, not in Renderer.
    expect(calls.length).toBeGreaterThanOrEqual(1);
    expect(calls[calls.length - 1]).toBe(2);
  });
});

/**
 * Regression tests for WebGL texture sampler unit assignments.
 *
 * Bug: GL_INVALID_OPERATION: glDrawArrays: Two textures of different types
 * use the same sampler location.
 *
 * Root cause: sampler uniforms (u_lut3D, u_curvesLUT, u_falseColorLUT)
 * defaulted to texture unit 0 when their features were disabled, conflicting
 * with u_texture (sampler2D) also on unit 0.
 *
 * Fix: always call setUniformInt for every sampler uniform to assign unique
 * texture units, regardless of whether the associated feature is enabled.
 */
describe('Renderer Sampler Unit Assignment (regression)', () => {
  /** The four sampler uniforms that must each have a unique texture unit. */
  const SAMPLER_UNIFORMS = [
    'u_texture',
    'u_curvesLUT',
    'u_falseColorLUT',
    'u_lookLUT3D',
    'u_fileLUT3D',
    'u_displayLUT3D',
  ] as const;

  /**
   * Create a mock GL context that tracks uniform1i calls with named locations.
   *
   * getUniformLocation returns a sentinel object tagged with the uniform name,
   * so we can later map each uniform1i(location, unit) call back to the
   * uniform name that was being assigned.
   */
  function createTrackingMockGL(): {
    gl: WebGL2RenderingContext;
    getSamplerUnitAssignments: () => Map<string, number>;
  } {
    // Map from sentinel object -> uniform name
    const locationToName = new Map<object, string>();
    // All uniform1i calls recorded as [name, value]
    const uniform1iCalls: Array<[string, number]> = [];
    const noop = () => {};

    const gl = {
      canvas: document.createElement('canvas'),
      drawingBufferColorSpace: 'srgb',
      getExtension: () => null,
      createProgram: () => ({}),
      attachShader: noop,
      linkProgram: noop,
      getProgramParameter: () => true,
      getProgramInfoLog: () => '',
      deleteShader: noop,
      createShader: () => ({}),
      shaderSource: noop,
      compileShader: noop,
      getShaderParameter: () => true,
      getShaderInfoLog: () => '',
      createVertexArray: () => ({}),
      bindVertexArray: noop,
      createBuffer: () => ({}),
      bindBuffer: noop,
      bufferData: noop,
      enableVertexAttribArray: noop,
      vertexAttribPointer: noop,
      getUniformLocation(_program: WebGLProgram, name: string) {
        const sentinel = { __uniformName: name };
        locationToName.set(sentinel, name);
        return sentinel;
      },
      getAttribLocation: () => 0,
      useProgram: noop,
      uniform1f: noop,
      uniform1i(location: object, value: number) {
        const name = locationToName.get(location);
        if (name) {
          uniform1iCalls.push([name, value]);
        }
      },
      uniform1fv: noop,
      uniform2fv: noop,
      uniform3fv: noop,
      uniform4fv: noop,
      uniform1iv: noop,
      uniform2iv: noop,
      uniform3iv: noop,
      uniform4iv: noop,
      uniformMatrix3fv: noop,
      uniformMatrix2fv: noop,
      uniformMatrix4fv: noop,
      activeTexture: noop,
      bindTexture: noop,
      drawArrays: noop,
      viewport: noop,
      clearColor: noop,
      clear: noop,
      createTexture: () => ({}),
      deleteTexture: noop,
      deleteVertexArray: noop,
      deleteBuffer: noop,
      deleteProgram: noop,
      texParameteri: noop,
      texImage2D: noop,
      texImage3D: noop,
      texStorage3D: noop,
      isContextLost: () => false,
      // Constants
      VERTEX_SHADER: 0x8b31,
      FRAGMENT_SHADER: 0x8b30,
      LINK_STATUS: 0x8b82,
      COMPILE_STATUS: 0x8b81,
      ARRAY_BUFFER: 0x8892,
      STATIC_DRAW: 0x88e4,
      FLOAT: 0x1406,
      TEXTURE_2D: 0x0de1,
      TEXTURE_3D: 0x806f,
      TEXTURE0: 0x84c0,
      TEXTURE1: 0x84c1,
      TEXTURE2: 0x84c2,
      TEXTURE3: 0x84c3,
      TRIANGLE_STRIP: 0x0005,
      COLOR_BUFFER_BIT: 0x4000,
      TEXTURE_WRAP_S: 0x2802,
      TEXTURE_WRAP_T: 0x2803,
      TEXTURE_WRAP_R: 0x8072,
      TEXTURE_MIN_FILTER: 0x2801,
      TEXTURE_MAG_FILTER: 0x2800,
      CLAMP_TO_EDGE: 0x812f,
      REPEAT: 0x2901,
      LINEAR: 0x2601,
      RGBA8: 0x8058,
      RGBA: 0x1908,
      UNSIGNED_BYTE: 0x1401,
      RGB32F: 0x8815,
      RGB: 0x1907,
    } as unknown as WebGL2RenderingContext;

    /**
     * Extract sampler uniform assignments from recorded uniform1i calls.
     * Returns a Map from sampler uniform name to the LAST assigned texture unit.
     * (Last wins, since the code may set the same uniform multiple times.)
     */
    function getSamplerUnitAssignments(): Map<string, number> {
      const assignments = new Map<string, number>();
      for (const [name, value] of uniform1iCalls) {
        if (SAMPLER_UNIFORMS.includes(name as (typeof SAMPLER_UNIFORMS)[number])) {
          assignments.set(name, value);
        }
      }
      return assignments;
    }

    return { gl, getSamplerUnitAssignments };
  }

  /** Initialize a Renderer with our tracking mock GL. */
  function initWithTrackingGL(renderer: Renderer): ReturnType<typeof createTrackingMockGL> {
    const tracking = createTrackingMockGL();
    const canvas = document.createElement('canvas');

    const originalGetContext = canvas.getContext.bind(canvas);
    canvas.getContext = ((contextId: string, _options?: unknown) => {
      if (contextId === 'webgl2') return tracking.gl;
      return originalGetContext(contextId, _options as CanvasRenderingContext2DSettings);
    }) as typeof canvas.getContext;

    renderer.initialize(canvas);
    return tracking;
  }

  it('REN-SAM-001: all sampler uniforms are assigned to distinct texture units', () => {
    const renderer = new Renderer();
    const { getSamplerUnitAssignments } = initWithTrackingGL(renderer);
    const sourceCanvas = document.createElement('canvas');

    renderer.resize(100, 100);
    renderer.renderSDRFrame(sourceCanvas);

    const assignments = getSamplerUnitAssignments();

    // All four sampler uniforms must have been assigned
    for (const name of SAMPLER_UNIFORMS) {
      expect(assignments.has(name), `sampler uniform "${name}" must be assigned a texture unit`).toBe(true);
    }

    // All assigned texture units must be unique (no duplicates)
    const units = [...assignments.values()];
    const uniqueUnits = new Set(units);
    expect(
      uniqueUnits.size,
      `Expected ${units.length} unique texture units but found ${uniqueUnits.size}. ` +
        `Assignments: ${JSON.stringify(Object.fromEntries(assignments))}`,
    ).toBe(units.length);
  });

  it('REN-SAM-002: sampler units are always set even when features are disabled', () => {
    const renderer = new Renderer();
    const { getSamplerUnitAssignments } = initWithTrackingGL(renderer);
    const sourceCanvas = document.createElement('canvas');

    // Explicitly leave all features disabled (default state):
    // - curvesEnabled = false
    // - falseColorEnabled = false
    // - lut3DEnabled = false
    renderer.resize(100, 100);
    renderer.renderSDRFrame(sourceCanvas);

    const assignments = getSamplerUnitAssignments();

    // Even with all features disabled, every sampler uniform must be assigned
    expect(assignments.has('u_texture'), 'u_texture must be assigned when all features disabled').toBe(true);
    expect(assignments.has('u_curvesLUT'), 'u_curvesLUT must be assigned when curves disabled').toBe(true);
    expect(assignments.has('u_falseColorLUT'), 'u_falseColorLUT must be assigned when false color disabled').toBe(true);
    expect(assignments.has('u_lookLUT3D'), 'u_lookLUT3D must be assigned when Look LUT disabled').toBe(true);
    expect(assignments.has('u_fileLUT3D'), 'u_fileLUT3D must be assigned when File LUT disabled').toBe(true);
    expect(assignments.has('u_displayLUT3D'), 'u_displayLUT3D must be assigned when Display LUT disabled').toBe(true);
  });

  it('REN-SAM-003: sampler3D uniforms never share a unit with any sampler2D uniform', () => {
    const renderer = new Renderer();
    const { getSamplerUnitAssignments } = initWithTrackingGL(renderer);
    const sourceCanvas = document.createElement('canvas');

    renderer.resize(100, 100);
    renderer.renderSDRFrame(sourceCanvas);

    const assignments = getSamplerUnitAssignments();

    // All three sampler3D uniforms must not share units with sampler2D uniforms
    const sampler3DUniforms = ['u_lookLUT3D', 'u_fileLUT3D', 'u_displayLUT3D'] as const;
    const sampler2DUniforms = ['u_texture', 'u_curvesLUT', 'u_falseColorLUT'] as const;
    for (const lut3DName of sampler3DUniforms) {
      const lut3DUnit = assignments.get(lut3DName);
      expect(lut3DUnit, `${lut3DName} must have a texture unit assigned`).not.toBeUndefined();
      for (const name of sampler2DUniforms) {
        const unit = assignments.get(name);
        expect(unit, `${name} must have a texture unit assigned`).not.toBeUndefined();
        expect(
          unit,
          `${lut3DName} (sampler3D, unit ${lut3DUnit}) must not share a texture unit ` +
            `with ${name} (sampler2D, unit ${unit}). This causes GL_INVALID_OPERATION.`,
        ).not.toBe(lut3DUnit);
      }
    }
  });
});

// ============================================================================
// Extended HDR Mode Tests
// ============================================================================

describe('Renderer Extended HDR Mode', () => {
  let renderer: Renderer;

  beforeEach(() => {
    renderer = new Renderer();
  });

  it('REN-EXT-001: setHDROutputMode extended returns true with P3 support', () => {
    initRendererWithMockGL(renderer, { supportP3: true, supportDrawingBufferStorage: true });
    const caps = makeCaps({
      displayHDR: true,
      webglP3: true,
      webglDrawingBufferStorage: true,
      canvasExtendedHDR: true,
    });

    const result = renderer.setHDROutputMode('extended', caps);

    expect(result).toBe(true);
    expect(renderer.getHDROutputMode()).toBe('extended');
  });

  it('REN-EXT-002: setHDROutputMode extended sets display-p3 when P3 supported', () => {
    const mockGL = initRendererWithMockGL(renderer, { supportP3: true, supportDrawingBufferStorage: true });
    const caps = makeCaps({
      displayHDR: true,
      webglP3: true,
      webglDrawingBufferStorage: true,
      canvasExtendedHDR: true,
    });

    renderer.setHDROutputMode('extended', caps);

    expect((mockGL as unknown as { drawingBufferColorSpace: string }).drawingBufferColorSpace).toBe('display-p3');
  });

  it('REN-EXT-003: setHDROutputMode extended sets srgb when P3 not supported', () => {
    const mockGL = initRendererWithMockGL(renderer, { supportDrawingBufferStorage: true });
    const caps = makeCaps({
      displayHDR: true,
      webglP3: false,
      webglDrawingBufferStorage: true,
      canvasExtendedHDR: true,
    });

    renderer.setHDROutputMode('extended', caps);

    expect((mockGL as unknown as { drawingBufferColorSpace: string }).drawingBufferColorSpace).toBe('srgb');
  });

  it('REN-EXT-004: setHDROutputMode extended calls drawingBufferStorage', () => {
    const mockGL = initRendererWithMockGL(renderer, { supportP3: true, supportDrawingBufferStorage: true });
    const caps = makeCaps({
      displayHDR: true,
      webglP3: true,
      webglDrawingBufferStorage: true,
      canvasExtendedHDR: true,
    });

    renderer.setHDROutputMode('extended', caps);

    expect(mockGL.drawingBufferStorage).toHaveBeenCalled();
  });

  it('REN-EXT-005: setHDROutputMode extended works without drawingBufferStorage', () => {
    initRendererWithMockGL(renderer, { supportP3: true });
    const caps = makeCaps({
      displayHDR: true,
      webglP3: true,
      webglDrawingBufferStorage: false,
      canvasExtendedHDR: true,
    });

    const result = renderer.setHDROutputMode('extended', caps);

    expect(result).toBe(true);
    expect(renderer.getHDROutputMode()).toBe('extended');
  });

  it('REN-EXT-006: setHDROutputMode reverts from extended to sdr', () => {
    const mockGL = initRendererWithMockGL(renderer, { supportP3: true, supportDrawingBufferStorage: true });
    const caps = makeCaps({
      displayHDR: true,
      webglP3: true,
      webglDrawingBufferStorage: true,
      canvasExtendedHDR: true,
    });

    renderer.setHDROutputMode('extended', caps);
    expect(renderer.getHDROutputMode()).toBe('extended');

    renderer.setHDROutputMode('sdr', caps);
    expect(renderer.getHDROutputMode()).toBe('sdr');
    expect((mockGL as unknown as { drawingBufferColorSpace: string }).drawingBufferColorSpace).toBe('display-p3');
  });

  it('REN-EXT-007: setHDRHeadroom clamps to minimum 1.0', () => {
    const mockGL = initRendererWithMockGL(renderer);

    renderer.setHDRHeadroom(0.5);
    // Headroom should be clamped to 1.0 (minimum allowed value)
    expect(renderer.getHDRHeadroom()).toBe(1.0);

    // Render an SDR frame and verify u_hdrHeadroom is set to 1.0
    const sourceCanvas = document.createElement('canvas');
    renderer.resize(100, 100);
    renderer.renderSDRFrame(sourceCanvas);
    expect(getLastUniform1f(mockGL, 'u_hdrHeadroom')).toBe(1.0);
  });

  it('REN-EXT-008: setHDRHeadroom accepts values > 1.0', () => {
    initRendererWithMockGL(renderer);

    renderer.setHDRHeadroom(3.0);
    // Headroom should be stored as 3.0 (within valid range)
    expect(renderer.getHDRHeadroom()).toBe(3.0);
  });

  it('REN-EXT-008-NAN: setHDRHeadroom sanitizes NaN/Infinity to 1.0 (MED-52 round 2)', () => {
    initRendererWithMockGL(renderer);

    // Math.min/Math.max propagate NaN — without explicit Number.isFinite
    // sanitization, Renderer.setHDRHeadroom(NaN) would store NaN and the
    // GPU uniform upload would poison every tone mapping division.
    renderer.setHDRHeadroom(NaN);
    expect(renderer.getHDRHeadroom()).toBe(1.0);

    renderer.setHDRHeadroom(Infinity);
    expect(renderer.getHDRHeadroom()).toBe(1.0);

    renderer.setHDRHeadroom(-Infinity);
    expect(renderer.getHDRHeadroom()).toBe(1.0);
  });

  it('REN-EXT-008-CLAMP: setHDRHeadroom clamps to ceiling 100.0', () => {
    initRendererWithMockGL(renderer);
    renderer.setHDRHeadroom(1000);
    expect(renderer.getHDRHeadroom()).toBe(100.0);
    renderer.setHDRHeadroom(1e6);
    expect(renderer.getHDRHeadroom()).toBe(100.0);
  });

  it('REN-EXT-009: initialize auto-detects extended mode when HLG/PQ unavailable', () => {
    const mockGL = createMockGL({ supportP3: true, supportDrawingBufferStorage: true });
    const canvas = document.createElement('canvas');

    canvas.getContext = ((contextId: string) => {
      if (contextId === 'webgl2') return mockGL;
      return null;
    }) as typeof canvas.getContext;

    // Attach configureHighDynamicRange to canvas
    (canvas as unknown as { configureHighDynamicRange: (opts: unknown) => void }).configureHighDynamicRange = () => {};

    const caps = makeCaps({
      displayHDR: true,
      webglP3: true,
      webglHLG: false,
      webglPQ: false,
      webglDrawingBufferStorage: true,
      canvasExtendedHDR: true,
    });

    renderer.initialize(canvas, caps);

    expect(renderer.getHDROutputMode()).toBe('extended');
  });

  it('REN-EXT-010: initialize falls back to SDR when extended not available', () => {
    const mockGL = createMockGL({ supportP3: true });
    const canvas = document.createElement('canvas');

    canvas.getContext = ((contextId: string) => {
      if (contextId === 'webgl2') return mockGL;
      return null;
    }) as typeof canvas.getContext;

    const caps = makeCaps({
      displayHDR: true,
      webglP3: true,
      webglHLG: false,
      webglPQ: false,
      webglDrawingBufferStorage: false,
      canvasExtendedHDR: false,
    });

    renderer.initialize(canvas, caps);

    expect(renderer.getHDROutputMode()).toBe('sdr');
  });

  it('REN-EXT-011: resize re-allocates half-float buffer for extended mode', () => {
    const mockGL = createMockGL({ supportP3: true, supportDrawingBufferStorage: true });
    const canvas = document.createElement('canvas');

    canvas.getContext = ((contextId: string) => {
      if (contextId === 'webgl2') return mockGL;
      return null;
    }) as typeof canvas.getContext;
    (canvas as unknown as { configureHighDynamicRange: (opts: unknown) => void }).configureHighDynamicRange = () => {};

    const caps = makeCaps({
      displayHDR: true,
      webglP3: true,
      webglHLG: false,
      webglPQ: false,
      webglDrawingBufferStorage: true,
      canvasExtendedHDR: true,
    });

    renderer.initialize(canvas, caps);
    expect(renderer.getHDROutputMode()).toBe('extended');

    // drawingBufferStorage should have been called during init
    const storageMock = mockGL.drawingBufferStorage as unknown as ReturnType<typeof vi.fn>;
    const initCallCount = storageMock.mock.calls.length;

    // Resize should call drawingBufferStorage again
    renderer.resize(800, 600);

    expect(storageMock.mock.calls.length).toBe(initCallCount + 1);
    // The last call should have the new dimensions
    const lastCall = storageMock.mock.calls[storageMock.mock.calls.length - 1]!;
    expect(lastCall[1]).toBe(800);
    expect(lastCall[2]).toBe(600);
  });

  it('REN-EXT-012: configureHighDynamicRange called with mode extended', () => {
    const mockGL = createMockGL({ supportP3: true, supportDrawingBufferStorage: true });
    const canvas = document.createElement('canvas');

    canvas.getContext = ((contextId: string) => {
      if (contextId === 'webgl2') return mockGL;
      return null;
    }) as typeof canvas.getContext;

    const configureHDR = vi.fn();
    (canvas as unknown as { configureHighDynamicRange: typeof configureHDR }).configureHighDynamicRange = configureHDR;

    const caps = makeCaps({
      displayHDR: true,
      webglP3: true,
      webglHLG: false,
      webglPQ: false,
      webglDrawingBufferStorage: true,
      canvasExtendedHDR: true,
    });

    renderer.initialize(canvas, caps);

    expect(configureHDR).toHaveBeenCalledWith({ mode: 'extended' });
  });

  it('REN-EXT-013: dispose resets half-float backbuffer flag', () => {
    const mockGL = createMockGL({ supportP3: true, supportDrawingBufferStorage: true });
    const canvas = document.createElement('canvas');

    canvas.getContext = ((contextId: string) => {
      if (contextId === 'webgl2') return mockGL;
      return null;
    }) as typeof canvas.getContext;
    (canvas as unknown as { configureHighDynamicRange: (opts: unknown) => void }).configureHighDynamicRange = () => {};

    const caps = makeCaps({
      displayHDR: true,
      webglP3: true,
      webglHLG: false,
      webglPQ: false,
      webglDrawingBufferStorage: true,
      canvasExtendedHDR: true,
    });

    renderer.initialize(canvas, caps);
    expect(renderer.getHDROutputMode()).toBe('extended');

    renderer.dispose();
    // After dispose, getHDROutputMode should still return the last value
    // but the renderer should be in a clean state
    expect(renderer.getContext()).toBeNull();
  });
});

// ============================================================================
// DisplayCapabilities Extended HDR Tests
// ============================================================================

describe('DisplayCapabilities Extended HDR', () => {
  it('DC-EXT-001: DEFAULT_CAPABILITIES has new extended HDR fields', () => {
    expect(DEFAULT_CAPABILITIES.webglDrawingBufferStorage).toBe(false);
    expect(DEFAULT_CAPABILITIES.canvasExtendedHDR).toBe(false);
  });

  it('DC-EXT-002: activeHDRMode includes extended as valid value', () => {
    const caps: DisplayCapabilities = {
      ...DEFAULT_CAPABILITIES,
      displayHDR: true,
      webglDrawingBufferStorage: true,
      canvasExtendedHDR: true,
      activeHDRMode: 'extended',
    };
    expect(caps.activeHDRMode).toBe('extended');
  });
});

// ============================================================================
// Shader u_hdrHeadroom Tests
// ============================================================================

describe('Renderer HDR Headroom Uniform', () => {
  /**
   * Create a mock GL context that tracks u_hdrHeadroom uniform1f calls.
   */
  function createHeadroomTrackingGL(): {
    gl: WebGL2RenderingContext;
    getHeadroomCalls: () => number[];
  } {
    const locationToName = new Map<object, string>();
    const headroomCalls: number[] = [];
    const noop = () => {};

    const gl = {
      canvas: document.createElement('canvas'),
      drawingBufferColorSpace: 'srgb',
      getExtension: () => null,
      createProgram: () => ({}),
      attachShader: noop,
      linkProgram: noop,
      getProgramParameter: () => true,
      getProgramInfoLog: () => '',
      deleteShader: noop,
      createShader: () => ({}),
      shaderSource: noop,
      compileShader: noop,
      getShaderParameter: () => true,
      getShaderInfoLog: () => '',
      createVertexArray: () => ({}),
      bindVertexArray: noop,
      createBuffer: () => ({}),
      bindBuffer: noop,
      bufferData: noop,
      enableVertexAttribArray: noop,
      vertexAttribPointer: noop,
      getUniformLocation(_program: WebGLProgram, name: string) {
        const sentinel = { __uniformName: name };
        locationToName.set(sentinel, name);
        return sentinel;
      },
      getAttribLocation: () => 0,
      useProgram: noop,
      uniform1f(location: object, value: number) {
        const name = locationToName.get(location);
        if (name === 'u_hdrHeadroom') {
          headroomCalls.push(value);
        }
      },
      uniform1i: noop,
      uniform2fv: noop,
      uniform3fv: noop,
      uniform4fv: noop,
      uniform1iv: noop,
      uniform2iv: noop,
      uniform3iv: noop,
      uniform4iv: noop,
      uniformMatrix3fv: noop,
      uniformMatrix2fv: noop,
      uniformMatrix4fv: noop,
      activeTexture: noop,
      bindTexture: noop,
      drawArrays: noop,
      viewport: noop,
      clearColor: noop,
      clear: noop,
      createTexture: () => ({}),
      deleteTexture: noop,
      deleteVertexArray: noop,
      deleteBuffer: noop,
      deleteProgram: noop,
      texParameteri: noop,
      texImage2D: noop,
      texImage3D: noop,
      isContextLost: () => false,
      // Constants
      VERTEX_SHADER: 0x8b31,
      FRAGMENT_SHADER: 0x8b30,
      LINK_STATUS: 0x8b82,
      COMPILE_STATUS: 0x8b81,
      ARRAY_BUFFER: 0x8892,
      STATIC_DRAW: 0x88e4,
      FLOAT: 0x1406,
      TEXTURE_2D: 0x0de1,
      TEXTURE_3D: 0x806f,
      TEXTURE0: 0x84c0,
      TEXTURE1: 0x84c1,
      TEXTURE2: 0x84c2,
      TEXTURE3: 0x84c3,
      TRIANGLE_STRIP: 0x0005,
      COLOR_BUFFER_BIT: 0x4000,
      TEXTURE_WRAP_S: 0x2802,
      TEXTURE_WRAP_T: 0x2803,
      TEXTURE_WRAP_R: 0x8072,
      TEXTURE_MIN_FILTER: 0x2801,
      TEXTURE_MAG_FILTER: 0x2800,
      CLAMP_TO_EDGE: 0x812f,
      REPEAT: 0x2901,
      LINEAR: 0x2601,
      RGBA8: 0x8058,
      RGBA: 0x1908,
      UNSIGNED_BYTE: 0x1401,
      R32F: 0x822e,
      RG32F: 0x8230,
      RGB32F: 0x8815,
      RGBA32F: 0x8814,
      RED: 0x1903,
      RG: 0x8227,
      RGB: 0x1907,
    } as unknown as WebGL2RenderingContext;

    return { gl, getHeadroomCalls: () => headroomCalls };
  }

  it('REN-HDR-HEAD-001: renderImage sets u_hdrHeadroom to 1.0 for SDR mode', () => {
    const renderer = new Renderer();
    const { gl, getHeadroomCalls } = createHeadroomTrackingGL();
    const canvas = document.createElement('canvas');

    const originalGetContext = canvas.getContext.bind(canvas);
    canvas.getContext = ((contextId: string, _options?: unknown) => {
      if (contextId === 'webgl2') return gl;
      return originalGetContext(contextId, _options as CanvasRenderingContext2DSettings);
    }) as typeof canvas.getContext;

    renderer.initialize(canvas);
    renderer.resize(100, 100);

    const image = new IPImage({ width: 10, height: 10, channels: 4, dataType: 'uint8' });
    renderer.renderImage(image);

    const calls = getHeadroomCalls();
    expect(calls.length).toBeGreaterThanOrEqual(1);
    expect(calls[calls.length - 1]).toBe(1.0);
  });

  it('REN-HDR-HEAD-002: renderImage uses custom headroom for HDR mode', () => {
    const renderer = new Renderer();
    const { gl, getHeadroomCalls } = createHeadroomTrackingGL();
    const canvas = document.createElement('canvas');

    // Support HLG so we can enter HDR mode
    let currentColorSpace = 'srgb';
    Object.defineProperty(gl, 'drawingBufferColorSpace', {
      get: () => currentColorSpace,
      set: (v: string) => {
        currentColorSpace = v;
      },
      configurable: true,
      enumerable: true,
    });

    const originalGetContext = canvas.getContext.bind(canvas);
    canvas.getContext = ((contextId: string, _options?: unknown) => {
      if (contextId === 'webgl2') return gl;
      return originalGetContext(contextId, _options as CanvasRenderingContext2DSettings);
    }) as typeof canvas.getContext;

    renderer.initialize(canvas);
    renderer.resize(100, 100);

    // Set to HLG mode
    const caps = makeCaps({ webglHLG: true });
    renderer.setHDROutputMode('hlg', caps);
    renderer.setHDRHeadroom(3.0);

    const image = new IPImage({ width: 10, height: 10, channels: 4, dataType: 'uint8' });
    renderer.renderImage(image);

    const calls = getHeadroomCalls();
    expect(calls.length).toBeGreaterThanOrEqual(1);
    expect(calls[calls.length - 1]).toBe(3.0);
  });

  it('REN-HDR-HEAD-003: renderSDRFrame always sets headroom to 1.0', () => {
    const renderer = new Renderer();
    const { gl, getHeadroomCalls } = createHeadroomTrackingGL();
    const canvas = document.createElement('canvas');

    const originalGetContext = canvas.getContext.bind(canvas);
    canvas.getContext = ((contextId: string, _options?: unknown) => {
      if (contextId === 'webgl2') return gl;
      return originalGetContext(contextId, _options as CanvasRenderingContext2DSettings);
    }) as typeof canvas.getContext;

    renderer.initialize(canvas);
    renderer.resize(100, 100);

    // Set a high headroom (simulating previous HDR renderImage call)
    renderer.setHDRHeadroom(5.0);

    // Render an SDR frame — should force headroom to 1.0
    const img = document.createElement('img');
    renderer.renderSDRFrame(img);

    const calls = getHeadroomCalls();
    expect(calls.length).toBeGreaterThanOrEqual(1);
    expect(calls[calls.length - 1]).toBe(1.0);
  });
});

// ===========================================================================
// renderImageToFloat (RGBA16F FBO → readPixels(FLOAT) → Float32Array)
// ===========================================================================

describe('Renderer renderImageToFloat', () => {
  let renderer: Renderer;

  beforeEach(() => {
    renderer = new Renderer();
  });

  /**
   * Create a mock GL that supports EXT_color_buffer_float, RGBA16F FBO,
   * and gl.readPixels(FLOAT). Extends the standard mock with FBO operations.
   */
  function createFBOCapableGL() {
    const mockGL = createMockGL();

    // Add missing constants and methods for FBO operations
    const extendedGL = mockGL as unknown as Record<string, unknown>;
    extendedGL.FRAMEBUFFER = 0x8d40;
    extendedGL.COLOR_ATTACHMENT0 = 0x8ce0;
    extendedGL.FRAMEBUFFER_COMPLETE = 0x8cd5;
    extendedGL.NO_ERROR = 0;
    extendedGL.VIEWPORT = 0x0ba2;
    extendedGL.TEXTURE_3D = 0x806f;
    extendedGL.TEXTURE_WRAP_R = 0x8072;
    extendedGL.RGBA32F = 0x8814;
    extendedGL.RGB32F = 0x8815;
    extendedGL.R32F = 0x822e;
    extendedGL.RG32F = 0x8230;
    extendedGL.RED = 0x1903;
    extendedGL.RG = 0x8227;
    extendedGL.RGB = 0x1907;
    extendedGL.TEXTURE1 = 0x84c1;
    extendedGL.TEXTURE2 = 0x84c2;
    extendedGL.TEXTURE3 = 0x84c3;

    // FBO methods (asserted on in tests)
    extendedGL.createFramebuffer = vi.fn(() => ({}));
    extendedGL.bindFramebuffer = vi.fn();
    extendedGL.framebufferTexture2D = vi.fn();
    extendedGL.checkFramebufferStatus = vi.fn(() => 0x8cd5); // FRAMEBUFFER_COMPLETE
    extendedGL.deleteFramebuffer = vi.fn();
    // Stubs (not asserted on)
    extendedGL.texImage3D = () => {};
    extendedGL.uniform2fv = () => {};
    extendedGL.uniform3fv = () => {};
    extendedGL.uniformMatrix3fv = () => {};

    // readPixels for float data (fills with a pattern) - asserted on
    extendedGL.readPixels = vi.fn(
      (
        _x: number,
        _y: number,
        _w: number,
        _h: number,
        _fmt: number,
        _type: number,
        pixels: Float32Array | Uint8Array,
      ) => {
        if (pixels instanceof Float32Array) {
          for (let i = 0; i < pixels.length; i += 4) {
            pixels[i] = 0.5; // R
            pixels[i + 1] = 1.5; // G (HDR value > 1.0)
            pixels[i + 2] = 0.3; // B
            pixels[i + 3] = 1.0; // A
          }
        }
      },
    );

    // getParameter returns viewport for VIEWPORT queries (not asserted as mock)
    extendedGL.getParameter = (param: number) => {
      if (param === 0x0ba2) return new Int32Array([0, 0, 100, 100]); // VIEWPORT
      return null;
    };

    // getError returns NO_ERROR (not asserted as mock)
    extendedGL.getError = () => 0;

    // EXT_color_buffer_float support (asserted via .mock.calls)
    extendedGL.getExtension = vi.fn((name: string) => {
      if (name === 'EXT_color_buffer_float') return {};
      if (name === 'OES_texture_float_linear') return {};
      return null;
    });

    return mockGL;
  }

  function initWithFBOCapableGL(): WebGL2RenderingContext {
    const mockGL = createFBOCapableGL();
    const canvas = document.createElement('canvas');
    const originalGetContext = canvas.getContext.bind(canvas);
    canvas.getContext = ((contextId: string, _options?: unknown) => {
      if (contextId === 'webgl2') return mockGL;
      return originalGetContext(contextId, _options as CanvasRenderingContext2DSettings);
    }) as typeof canvas.getContext;
    renderer.initialize(canvas);
    return mockGL;
  }

  it('REN-FBO-001: returns null when renderer is not initialized', () => {
    const image = new IPImage({ width: 10, height: 10, channels: 4, dataType: 'uint8' });
    const result = renderer.renderImageToFloat(image, 10, 10);
    expect(result).toBeNull();
  });

  it('REN-FBO-002: returns null when EXT_color_buffer_float is unavailable', () => {
    const mockGL = createFBOCapableGL();
    // Override getExtension to not return EXT_color_buffer_float
    (mockGL as unknown as Record<string, unknown>).getExtension = () => null;

    const canvas = document.createElement('canvas');
    canvas.getContext = ((contextId: string) => {
      if (contextId === 'webgl2') return mockGL;
      return null;
    }) as typeof canvas.getContext;
    renderer.initialize(canvas);

    const image = new IPImage({ width: 10, height: 10, channels: 4, dataType: 'uint8' });
    const result = renderer.renderImageToFloat(image, 10, 10);
    expect(result).toBeNull();
  });

  it('REN-FBO-003: returns Float32Array on success', () => {
    initWithFBOCapableGL();

    const image = new IPImage({ width: 4, height: 4, channels: 4, dataType: 'uint8' });
    const result = renderer.renderImageToFloat(image, 4, 4);

    expect(result).toBeInstanceOf(Float32Array);
    expect(result!.length).toBe(4 * 4 * 4); // width * height * RGBA
  });

  it('REN-FBO-004: preserves HDR values > 1.0 in output', () => {
    initWithFBOCapableGL();

    const image = new IPImage({ width: 2, height: 2, channels: 4, dataType: 'uint8' });
    const result = renderer.renderImageToFloat(image, 2, 2);

    expect(result).not.toBeNull();
    // readPixels mock fills G channel with 1.5 (HDR value)
    expect(result![1]).toBe(1.5);
  });

  it('REN-FBO-005: creates RGBA16F FBO', () => {
    const mockGL = initWithFBOCapableGL();

    const image = new IPImage({ width: 4, height: 4, channels: 4, dataType: 'uint8' });
    renderer.renderImageToFloat(image, 4, 4);

    expect((mockGL as unknown as Record<string, ReturnType<typeof vi.fn>>).createFramebuffer).toHaveBeenCalled();
    expect((mockGL as unknown as Record<string, ReturnType<typeof vi.fn>>).framebufferTexture2D).toHaveBeenCalled();
    expect((mockGL as unknown as Record<string, ReturnType<typeof vi.fn>>).checkFramebufferStatus).toHaveBeenCalled();
  });

  it('REN-FBO-006: binds FBO during render and unbinds after', () => {
    const mockGL = initWithFBOCapableGL();
    const bindFramebuffer = (mockGL as unknown as { bindFramebuffer: ReturnType<typeof vi.fn> }).bindFramebuffer;

    const image = new IPImage({ width: 4, height: 4, channels: 4, dataType: 'uint8' });
    renderer.renderImageToFloat(image, 4, 4);

    const calls = bindFramebuffer.mock.calls;
    // First call: bind FBO (non-null)
    expect(calls.some((c: unknown[]) => c[0] === 0x8d40 && c[1] !== null)).toBe(true);
    // Last call: unbind FBO (null)
    const lastCall = calls[calls.length - 1] as unknown[];
    expect(lastCall[0]).toBe(0x8d40); // FRAMEBUFFER
    expect(lastCall[1]).toBeNull();
  });

  it('REN-FBO-007: restores previous viewport after render', () => {
    const mockGL = initWithFBOCapableGL();
    const viewport = (mockGL as unknown as { viewport: ReturnType<typeof vi.fn> }).viewport;

    const image = new IPImage({ width: 8, height: 6, channels: 4, dataType: 'uint8' });
    renderer.renderImageToFloat(image, 8, 6);

    const calls = viewport.mock.calls;
    // Should have at least 2 viewport calls: one for FBO render, one for restore
    expect(calls.length).toBeGreaterThanOrEqual(2);
    // Last viewport call should restore original viewport [0, 0, 100, 100]
    const lastCall = calls[calls.length - 1] as number[];
    expect(lastCall).toEqual([0, 0, 100, 100]);
  });

  it('REN-FBO-008: calls readPixels with FLOAT type', () => {
    const mockGL = initWithFBOCapableGL();
    const readPixels = (mockGL as unknown as Record<string, ReturnType<typeof vi.fn>>).readPixels;

    const image = new IPImage({ width: 4, height: 4, channels: 4, dataType: 'uint8' });
    renderer.renderImageToFloat(image, 4, 4);

    expect(readPixels).toHaveBeenCalledWith(
      0,
      0,
      4,
      4,
      0x1908, // RGBA
      0x1406, // FLOAT
      expect.any(Float32Array),
    );
  });

  it('REN-FBO-009: returns null when readPixels fails (GL error)', () => {
    const mockGL = initWithFBOCapableGL();
    // Make getError return a non-zero error code after readPixels
    (mockGL as unknown as Record<string, unknown>).getError = () => 0x0500; // GL_INVALID_ENUM

    const image = new IPImage({ width: 4, height: 4, channels: 4, dataType: 'uint8' });
    const result = renderer.renderImageToFloat(image, 4, 4);

    expect(result).toBeNull();
  });

  it('REN-FBO-010: reuses FBO when dimensions unchanged', () => {
    const mockGL = initWithFBOCapableGL();
    const createFramebuffer = (mockGL as unknown as Record<string, ReturnType<typeof vi.fn>>).createFramebuffer;

    const image = new IPImage({ width: 4, height: 4, channels: 4, dataType: 'uint8' });
    renderer.renderImageToFloat(image, 4, 4);
    renderer.renderImageToFloat(image, 4, 4);

    // FBO should only be created once
    expect(createFramebuffer).toHaveBeenCalledTimes(1);
  });

  it('REN-FBO-011: recreates FBO when dimensions change', () => {
    const mockGL = initWithFBOCapableGL();
    const createFramebuffer = (mockGL as unknown as Record<string, ReturnType<typeof vi.fn>>).createFramebuffer;
    const deleteFramebuffer = (mockGL as unknown as Record<string, ReturnType<typeof vi.fn>>).deleteFramebuffer;

    const image = new IPImage({ width: 4, height: 4, channels: 4, dataType: 'uint8' });
    renderer.renderImageToFloat(image, 4, 4);
    renderer.renderImageToFloat(image, 8, 8);

    // FBO should be created twice
    expect(createFramebuffer).toHaveBeenCalledTimes(2);
    // Old FBO should be deleted
    expect(deleteFramebuffer).toHaveBeenCalled();
  });

  it('REN-FBO-012: reuses readback buffer when dimensions unchanged', () => {
    initWithFBOCapableGL();

    const image = new IPImage({ width: 4, height: 4, channels: 4, dataType: 'uint8' });
    const result1 = renderer.renderImageToFloat(image, 4, 4);
    const result2 = renderer.renderImageToFloat(image, 4, 4);

    // Same buffer reference should be returned
    expect(result1).toBe(result2);
  });

  it('REN-FBO-012a: shrinking to the interaction size reuses the larger readback buffer', () => {
    initWithFBOCapableGL();

    const image = new IPImage({ width: 4, height: 4, channels: 4, dataType: 'uint8' });
    const full = renderer.renderImageToFloat(image, 8, 8)!;
    const reduced = renderer.renderImageToFloat(image, 4, 4)!;
    const fullAgain = renderer.renderImageToFloat(image, 8, 8)!;

    expect(reduced.length).toBe(4 * 4 * 4);
    expect(reduced.buffer).toBe(full.buffer);
    expect(fullAgain).toBe(full);
  });

  it('REN-FBO-013: allocates new readback buffer when dimensions change', () => {
    initWithFBOCapableGL();

    const image = new IPImage({ width: 4, height: 4, channels: 4, dataType: 'uint8' });
    const result1 = renderer.renderImageToFloat(image, 4, 4);
    const result2 = renderer.renderImageToFloat(image, 8, 8);

    expect(result1!.length).toBe(4 * 4 * 4);
    expect(result2!.length).toBe(8 * 8 * 4);
    // Different buffer since dimensions changed
    expect(result1).not.toBe(result2);
  });

  it('REN-FBO-014: caches EXT_color_buffer_float check across calls', () => {
    const mockGL = initWithFBOCapableGL();
    const getExtension = (mockGL as unknown as { getExtension: ReturnType<typeof vi.fn> }).getExtension;

    // Count calls BEFORE renderImageToFloat (initialize also calls getExtension)
    const callsBefore = getExtension.mock.calls.filter((c: unknown[]) => c[0] === 'EXT_color_buffer_float').length;

    const image = new IPImage({ width: 4, height: 4, channels: 4, dataType: 'uint8' });
    renderer.renderImageToFloat(image, 4, 4);
    renderer.renderImageToFloat(image, 4, 4);

    // renderImageToFloat should only add ONE getExtension('EXT_color_buffer_float') call
    // (cached after first check), regardless of how many calls initialize() made
    const callsAfter = getExtension.mock.calls.filter((c: unknown[]) => c[0] === 'EXT_color_buffer_float').length;
    expect(callsAfter - callsBefore).toBe(1);
  });

  it('REN-FBO-015: returns null when FBO creation fails', () => {
    const mockGL = initWithFBOCapableGL();
    // Make checkFramebufferStatus return incomplete
    (mockGL as unknown as Record<string, unknown>).checkFramebufferStatus = () => 0; // not FRAMEBUFFER_COMPLETE

    const image = new IPImage({ width: 4, height: 4, channels: 4, dataType: 'uint8' });
    const result = renderer.renderImageToFloat(image, 4, 4);

    expect(result).toBeNull();
  });

  it('REN-FBO-016: dispose cleans up FBO resources', () => {
    const mockGL = initWithFBOCapableGL();
    const deleteFramebuffer = (mockGL as unknown as Record<string, ReturnType<typeof vi.fn>>).deleteFramebuffer;
    const deleteTexture = mockGL.deleteTexture as ReturnType<typeof vi.fn>;

    const image = new IPImage({ width: 4, height: 4, channels: 4, dataType: 'uint8' });
    renderer.renderImageToFloat(image, 4, 4);

    renderer.dispose();

    expect(deleteFramebuffer).toHaveBeenCalled();
    expect(deleteTexture).toHaveBeenCalled();
  });

  it('REN-FBO-017: calls renderImage during FBO render', () => {
    const mockGL = initWithFBOCapableGL();
    const drawArrays = mockGL.drawArrays as ReturnType<typeof vi.fn>;

    const image = new IPImage({ width: 4, height: 4, channels: 4, dataType: 'uint8' });
    renderer.renderImageToFloat(image, 4, 4);

    // renderImage should have drawn the quad (TRIANGLE_STRIP)
    expect(drawArrays).toHaveBeenCalled();
  });
});

// =============================================================================
// renderImageToFloatAsync (PBO double-buffered async readback)
// =============================================================================

describe('Renderer renderImageToFloatAsync', () => {
  let renderer: Renderer;

  beforeEach(() => {
    renderer = new Renderer();
  });

  /**
   * Extend the FBO-capable GL mock with PBO and fence sync support.
   */
  function createPBOCapableGL() {
    const mockGL = createMockGL();
    const extendedGL = mockGL as unknown as Record<string, unknown>;

    // FBO constants & methods
    extendedGL.FRAMEBUFFER = 0x8d40;
    extendedGL.COLOR_ATTACHMENT0 = 0x8ce0;
    extendedGL.FRAMEBUFFER_COMPLETE = 0x8cd5;
    extendedGL.NO_ERROR = 0;
    extendedGL.VIEWPORT = 0x0ba2;
    extendedGL.TEXTURE_3D = 0x806f;
    extendedGL.TEXTURE_WRAP_R = 0x8072;
    extendedGL.RGBA32F = 0x8814;
    extendedGL.RGB32F = 0x8815;
    extendedGL.R32F = 0x822e;
    extendedGL.RG32F = 0x8230;
    extendedGL.RED = 0x1903;
    extendedGL.RG = 0x8227;
    extendedGL.RGB = 0x1907;
    extendedGL.TEXTURE1 = 0x84c1;
    extendedGL.TEXTURE2 = 0x84c2;
    extendedGL.TEXTURE3 = 0x84c3;

    // FBO methods (bindFramebuffer/viewport asserted on in tests)
    extendedGL.createFramebuffer = vi.fn(() => ({}));
    extendedGL.bindFramebuffer = vi.fn();
    extendedGL.framebufferTexture2D = vi.fn();
    extendedGL.checkFramebufferStatus = vi.fn(() => 0x8cd5);
    extendedGL.deleteFramebuffer = vi.fn();
    // Stubs (not asserted on)
    extendedGL.texImage3D = () => {};
    extendedGL.uniform2fv = () => {};
    extendedGL.uniform3fv = () => {};
    extendedGL.uniformMatrix3fv = () => {};
    extendedGL.getError = () => 0;

    // PBO constants
    extendedGL.PIXEL_PACK_BUFFER = 0x88eb;
    extendedGL.DYNAMIC_READ = 0x88e9;
    extendedGL.SYNC_GPU_COMMANDS_COMPLETE = 0x9117;
    extendedGL.SYNC_STATUS = 0x9114;
    extendedGL.SIGNALED = 0x9119;
    extendedGL.UNSIGNALED = 0x9118;
    extendedGL.SYNC_FLUSH_COMMANDS_BIT = 0x00000001;
    extendedGL.ALREADY_SIGNALED = 0x911a;
    extendedGL.TIMEOUT_EXPIRED = 0x911b;

    // PBO / fence methods (asserted on in tests)
    let fenceCounter = 0;
    const fenceSignaled = new Map<number, boolean>();

    extendedGL.fenceSync = vi.fn(() => {
      const id = ++fenceCounter;
      fenceSignaled.set(id, false);
      return id;
    });
    extendedGL.deleteSync = vi.fn((sync: number) => {
      fenceSignaled.delete(sync);
    });
    extendedGL.getSyncParameter = vi.fn((_sync: number, _pname: number) => {
      return fenceSignaled.get(_sync) ? 0x9119 /* SIGNALED */ : 0x9118 /* UNSIGNALED */;
    });
    extendedGL.clientWaitSync = vi.fn();
    extendedGL.flush = vi.fn();
    extendedGL.getBufferSubData = vi.fn((_target: number, _srcOffset: number, dst: Float32Array) => {
      // Fill with recognizable PBO pattern
      for (let i = 0; i < dst.length; i += 4) {
        dst[i] = 0.7; // R
        dst[i + 1] = 2.0; // G (HDR)
        dst[i + 2] = 0.1; // B
        dst[i + 3] = 1.0; // A
      }
    });

    // readPixels fills Float32Array with FBO pattern (different from PBO pattern) - asserted on
    extendedGL.readPixels = vi.fn(
      (_x: number, _y: number, _w: number, _h: number, _fmt: number, _type: number, pixels: Float32Array | number) => {
        if (pixels instanceof Float32Array) {
          for (let i = 0; i < pixels.length; i += 4) {
            pixels[i] = 0.5; // R
            pixels[i + 1] = 1.5; // G (HDR)
            pixels[i + 2] = 0.3; // B
            pixels[i + 3] = 1.0; // A
          }
        }
        // When pixels is 0 (PBO offset), it's an async PBO write — nothing to fill
      },
    );

    // Not asserted as mock
    extendedGL.getParameter = (param: number) => {
      if (param === 0x0ba2) return new Int32Array([0, 0, 100, 100]);
      return null;
    };

    // EXT_color_buffer_float support (not asserted in PBO tests)
    extendedGL.getExtension = (name: string) => {
      if (name === 'EXT_color_buffer_float') return {};
      if (name === 'OES_texture_float_linear') return {};
      return null;
    };

    // Helper to signal specific fences
    (mockGL as unknown as { _signalFence: (id: number) => void })._signalFence = (id: number) => {
      fenceSignaled.set(id, true);
    };
    (mockGL as unknown as { _signalAllFences: () => void })._signalAllFences = () => {
      for (const [id] of fenceSignaled) {
        fenceSignaled.set(id, true);
      }
    };
    (mockGL as unknown as { _getFenceMap: () => Map<number, boolean> })._getFenceMap = () => fenceSignaled;

    return mockGL;
  }

  function initWithPBOCapableGL() {
    const mockGL = createPBOCapableGL();
    const canvas = document.createElement('canvas');
    const originalGetContext = canvas.getContext.bind(canvas);
    canvas.getContext = ((contextId: string, _options?: unknown) => {
      if (contextId === 'webgl2') return mockGL;
      return originalGetContext(contextId, _options as CanvasRenderingContext2DSettings);
    }) as typeof canvas.getContext;
    renderer.initialize(canvas);
    return mockGL;
  }

  it('REN-PBO-001: returns null when renderer is not initialized', () => {
    const image = new IPImage({ width: 10, height: 10, channels: 4, dataType: 'uint8' });
    const result = renderer.renderImageToFloatAsync(image, 10, 10);
    expect(result).toBeNull();
  });

  it('REN-PBO-002: returns null when EXT_color_buffer_float is unavailable', () => {
    const mockGL = createPBOCapableGL();
    (mockGL as unknown as Record<string, unknown>).getExtension = () => null;

    const canvas = document.createElement('canvas');
    canvas.getContext = ((contextId: string) => {
      if (contextId === 'webgl2') return mockGL;
      return null;
    }) as typeof canvas.getContext;
    renderer.initialize(canvas);

    const image = new IPImage({ width: 10, height: 10, channels: 4, dataType: 'uint8' });
    const result = renderer.renderImageToFloatAsync(image, 10, 10);
    expect(result).toBeNull();
  });

  it('REN-PBO-003: first frame returns Float32Array via sync readPixels from FBO', () => {
    initWithPBOCapableGL();

    const image = new IPImage({ width: 4, height: 4, channels: 4, dataType: 'uint8' });
    const result = renderer.renderImageToFloatAsync(image, 4, 4);

    expect(result).toBeInstanceOf(Float32Array);
    expect(result!.length).toBe(4 * 4 * 4);
    // First frame uses sync readPixels → FBO pattern (R=0.5, G=1.5)
    expect(result![0]).toBe(0.5);
    expect(result![1]).toBe(1.5);
  });

  it('REN-PBO-004: first frame does NOT call getBufferSubData (no PBO read)', () => {
    const mockGL = initWithPBOCapableGL();
    const getBufferSubData = (mockGL as unknown as Record<string, ReturnType<typeof vi.fn>>).getBufferSubData;

    const image = new IPImage({ width: 4, height: 4, channels: 4, dataType: 'uint8' });
    renderer.renderImageToFloatAsync(image, 4, 4);

    expect(getBufferSubData).not.toHaveBeenCalled();
  });

  it('REN-PBO-005: first frame issues async readPixels into PBO + fenceSync + flush', () => {
    const mockGL = initWithPBOCapableGL();
    const bindBuffer = (mockGL as unknown as Record<string, ReturnType<typeof vi.fn>>).bindBuffer;
    const readPixels = (mockGL as unknown as Record<string, ReturnType<typeof vi.fn>>).readPixels;
    const fenceSync = (mockGL as unknown as Record<string, ReturnType<typeof vi.fn>>).fenceSync;
    const flush = (mockGL as unknown as Record<string, ReturnType<typeof vi.fn>>).flush;

    const image = new IPImage({ width: 4, height: 4, channels: 4, dataType: 'uint8' });
    renderer.renderImageToFloatAsync(image, 4, 4);

    // Should have bound PIXEL_PACK_BUFFER for async readPixels
    const pboBindCalls = bindBuffer!.mock.calls.filter((c: unknown[]) => c[0] === 0x88eb);
    expect(pboBindCalls.length).toBeGreaterThanOrEqual(2); // bind + unbind

    // readPixels called with offset 0 (PBO write) — the last arg is 0 not Float32Array
    const pboReadCalls = readPixels!.mock.calls.filter((c: unknown[]) => c[6] === 0);
    expect(pboReadCalls.length).toBe(1);

    // fenceSync and flush called
    expect(fenceSync).toHaveBeenCalled();
    expect(flush).toHaveBeenCalled();
  });

  it('REN-PBO-006: second frame returns cached data when fence not signaled', () => {
    initWithPBOCapableGL();
    // Fences default to UNSIGNALED

    const image = new IPImage({ width: 4, height: 4, channels: 4, dataType: 'uint8' });
    const result1 = renderer.renderImageToFloatAsync(image, 4, 4);
    const result2 = renderer.renderImageToFloatAsync(image, 4, 4);

    // Both return valid data (same buffer reference)
    expect(result1).toBe(result2);
    // Data is from first frame's sync readPixels (FBO pattern)
    expect(result2![0]).toBe(0.5);
    expect(result2![1]).toBe(1.5);
  });

  it('REN-PBO-007: reads PBO data when fence is signaled', () => {
    const mockGL = initWithPBOCapableGL();
    const helpers = mockGL as unknown as { _signalAllFences: () => void };

    const image = new IPImage({ width: 4, height: 4, channels: 4, dataType: 'uint8' });

    // Frame 1: sync readPixels from FBO, PBO write started
    renderer.renderImageToFloatAsync(image, 4, 4);

    // Signal all fences (simulates GPU completing async readPixels)
    helpers._signalAllFences();

    // Frame 2: should read from PBO (signaled fence)
    const result = renderer.renderImageToFloatAsync(image, 4, 4);

    expect(result).not.toBeNull();
    // PBO data pattern: R=0.7, G=2.0 (from getBufferSubData mock)
    // Use toBeCloseTo for Float32 precision (0.7 → 0.699999988...)
    expect(result![0]).toBeCloseTo(0.7, 5);
    expect(result![1]).toBeCloseTo(2.0, 5);
  });

  it('REN-PBO-008: deletes fence after reading signaled PBO', () => {
    const mockGL = initWithPBOCapableGL();
    const deleteSync = (mockGL as unknown as Record<string, ReturnType<typeof vi.fn>>).deleteSync;
    const helpers = mockGL as unknown as { _signalAllFences: () => void };

    const image = new IPImage({ width: 4, height: 4, channels: 4, dataType: 'uint8' });
    renderer.renderImageToFloatAsync(image, 4, 4);

    helpers._signalAllFences();
    renderer.renderImageToFloatAsync(image, 4, 4);

    // Fence from frame 1 should be deleted after being consumed
    expect(deleteSync).toHaveBeenCalled();
  });

  it('REN-PBO-009: does NOT call clientWaitSync (uses getSyncParameter polling)', () => {
    const mockGL = initWithPBOCapableGL();
    const clientWaitSync = (mockGL as unknown as Record<string, ReturnType<typeof vi.fn>>).clientWaitSync;
    const getSyncParameter = (mockGL as unknown as Record<string, ReturnType<typeof vi.fn>>).getSyncParameter;
    const helpers = mockGL as unknown as { _signalAllFences: () => void };

    const image = new IPImage({ width: 4, height: 4, channels: 4, dataType: 'uint8' });
    renderer.renderImageToFloatAsync(image, 4, 4);
    helpers._signalAllFences();
    renderer.renderImageToFloatAsync(image, 4, 4);

    // getSyncParameter should be used for polling, not clientWaitSync
    expect(getSyncParameter).toHaveBeenCalled();
    expect(clientWaitSync).not.toHaveBeenCalled();
  });

  it('REN-PBO-010: creates two PBOs with DYNAMIC_READ usage', () => {
    const mockGL = initWithPBOCapableGL();
    const bufferData = (mockGL as unknown as Record<string, ReturnType<typeof vi.fn>>).bufferData;

    const image = new IPImage({ width: 4, height: 4, channels: 4, dataType: 'uint8' });
    renderer.renderImageToFloatAsync(image, 4, 4);

    // Two PBOs created with PIXEL_PACK_BUFFER + DYNAMIC_READ
    const pboAllocCalls = bufferData!.mock.calls.filter((c: unknown[]) => c[0] === 0x88eb && c[2] === 0x88e9);
    expect(pboAllocCalls.length).toBe(2);
  });

  it('REN-PBO-011: only writes to idle PBO (no pending fence)', () => {
    const mockGL = initWithPBOCapableGL();
    const fenceSync = (mockGL as unknown as Record<string, ReturnType<typeof vi.fn>>).fenceSync;
    // Fences stay UNSIGNALED — both PBOs become "pending"

    const image = new IPImage({ width: 4, height: 4, channels: 4, dataType: 'uint8' });

    // Frame 1: writes PBO[0], fence created
    renderer.renderImageToFloatAsync(image, 4, 4);
    expect(fenceSync).toHaveBeenCalledTimes(1);

    // Frame 2: PBO[0] has fence (unsignaled), writes PBO[1]
    renderer.renderImageToFloatAsync(image, 4, 4);
    expect(fenceSync).toHaveBeenCalledTimes(2);

    // Frame 3: both PBOs have fences (unsignaled) — no PBO write
    renderer.renderImageToFloatAsync(image, 4, 4);
    expect(fenceSync).toHaveBeenCalledTimes(2); // no new fence
  });

  it('REN-PBO-012: unbinds FBO and restores viewport after render', () => {
    const mockGL = initWithPBOCapableGL();
    const bindFramebuffer = (mockGL as unknown as Record<string, ReturnType<typeof vi.fn>>).bindFramebuffer;
    const viewport = (mockGL as unknown as Record<string, ReturnType<typeof vi.fn>>).viewport;

    const image = new IPImage({ width: 8, height: 6, channels: 4, dataType: 'uint8' });
    renderer.renderImageToFloatAsync(image, 8, 6);

    // Last bindFramebuffer should unbind (null)
    const lastBind = bindFramebuffer!.mock.calls[bindFramebuffer!.mock.calls.length - 1] as unknown[];
    expect(lastBind[1]).toBeNull();

    // Last viewport should restore original [0, 0, 100, 100]
    const lastViewport = viewport!.mock.calls[viewport!.mock.calls.length - 1] as number[];
    expect(lastViewport).toEqual([0, 0, 100, 100]);
  });

  it('REN-PBO-013a: interaction-size readbacks reuse the full-size pixel storage', () => {
    initWithPBOCapableGL();

    const image = new IPImage({ width: 4, height: 4, channels: 4, dataType: 'uint8' });
    const full = renderer.renderImageToFloatAsync(image, 8, 8)!;
    const reduced = renderer.renderImageToFloatAsync(image, 4, 4)!;
    const fullAgain = renderer.renderImageToFloatAsync(image, 8, 8)!;

    expect(reduced.length).toBe(4 * 4 * 4);
    expect(reduced.buffer).toBe(full.buffer);
    expect(fullAgain).toBe(full);
  });

  it('REN-PBO-013: reuses cached pixel buffer when dimensions unchanged', () => {
    initWithPBOCapableGL();

    const image = new IPImage({ width: 4, height: 4, channels: 4, dataType: 'uint8' });
    const result1 = renderer.renderImageToFloatAsync(image, 4, 4);
    const result2 = renderer.renderImageToFloatAsync(image, 4, 4);

    expect(result1).toBe(result2); // Same Float32Array reference
  });

  it('REN-PBO-014: disposes PBOs when dimensions change', () => {
    const mockGL = initWithPBOCapableGL();
    const deleteBuffer = mockGL.deleteBuffer as ReturnType<typeof vi.fn>;

    const image = new IPImage({ width: 4, height: 4, channels: 4, dataType: 'uint8' });
    renderer.renderImageToFloatAsync(image, 4, 4);

    const deletesBefore = deleteBuffer.mock.calls.length;
    renderer.renderImageToFloatAsync(image, 8, 8);

    // Old PBOs should be deleted
    expect(deleteBuffer.mock.calls.length).toBeGreaterThan(deletesBefore);
  });

  it('REN-PBO-015: dispose cleans up PBOs and fences', () => {
    const mockGL = initWithPBOCapableGL();
    const deleteBuffer = mockGL.deleteBuffer as ReturnType<typeof vi.fn>;
    const deleteSync = (mockGL as unknown as Record<string, ReturnType<typeof vi.fn>>).deleteSync;

    const image = new IPImage({ width: 4, height: 4, channels: 4, dataType: 'uint8' });
    renderer.renderImageToFloatAsync(image, 4, 4);

    renderer.dispose();

    expect(deleteBuffer).toHaveBeenCalled();
    expect(deleteSync).toHaveBeenCalled();
  });

  it('REN-PBO-016: falls back to sync renderImageToFloat when PBO creation fails', () => {
    const mockGL = initWithPBOCapableGL();
    // Make createBuffer fail
    (mockGL as unknown as Record<string, unknown>).createBuffer = () => null;

    // Reset the renderer to force PBO re-creation
    renderer.dispose();
    renderer = new Renderer();
    const canvas = document.createElement('canvas');
    const originalGetContext = canvas.getContext.bind(canvas);
    canvas.getContext = ((contextId: string, _options?: unknown) => {
      if (contextId === 'webgl2') return mockGL;
      return originalGetContext(contextId, _options as CanvasRenderingContext2DSettings);
    }) as typeof canvas.getContext;
    renderer.initialize(canvas);

    const image = new IPImage({ width: 4, height: 4, channels: 4, dataType: 'uint8' });
    const result = renderer.renderImageToFloatAsync(image, 4, 4);

    // Should still return data via sync fallback
    expect(result).toBeInstanceOf(Float32Array);
    expect(result![0]).toBe(0.5); // FBO pattern from sync readPixels
  });

  it('REN-PBO-017: steady-state reads PBO data every frame when fences signal', () => {
    const mockGL = initWithPBOCapableGL();
    const helpers = mockGL as unknown as { _signalAllFences: () => void };
    const getBufferSubData = (mockGL as unknown as Record<string, ReturnType<typeof vi.fn>>).getBufferSubData;

    const image = new IPImage({ width: 4, height: 4, channels: 4, dataType: 'uint8' });

    // Frame 1: sync readPixels (first frame)
    renderer.renderImageToFloatAsync(image, 4, 4);
    expect(getBufferSubData).not.toHaveBeenCalled();

    // Signal fences, then frame 2
    helpers._signalAllFences();
    renderer.renderImageToFloatAsync(image, 4, 4);
    expect(getBufferSubData).toHaveBeenCalledTimes(1);

    // Signal fences, then frame 3
    helpers._signalAllFences();
    renderer.renderImageToFloatAsync(image, 4, 4);
    expect(getBufferSubData).toHaveBeenCalledTimes(2);
  });

  it('REN-PBO-018: returns null when FBO creation fails', () => {
    const mockGL = initWithPBOCapableGL();
    (mockGL as unknown as Record<string, unknown>).checkFramebufferStatus = () => 0; // not FRAMEBUFFER_COMPLETE

    // Force FBO re-creation
    renderer.dispose();
    renderer = new Renderer();
    const canvas = document.createElement('canvas');
    canvas.getContext = ((contextId: string) => {
      if (contextId === 'webgl2') return mockGL;
      return null;
    }) as typeof canvas.getContext;
    renderer.initialize(canvas);

    const image = new IPImage({ width: 4, height: 4, channels: 4, dataType: 'uint8' });
    const result = renderer.renderImageToFloatAsync(image, 4, 4);

    expect(result).toBeNull();
  });
});

// =============================================================================
// Detached ImageBitmap guard in renderSDRFrame
// =============================================================================

describe('Renderer detached ImageBitmap guard', () => {
  let renderer: Renderer;

  beforeEach(() => {
    renderer = new Renderer();
  });

  it('REN-GUARD-001: renderSDRFrame returns null for detached ImageBitmap (width=0)', () => {
    initRendererWithMockGL(renderer);
    renderer.resize(100, 100);

    // Simulate a detached ImageBitmap (closed bitmap has width/height = 0)
    const detachedBitmap = {
      width: 0,
      height: 100,
      close() {},
    };

    // Make it pass the instanceof check
    if (typeof ImageBitmap !== 'undefined') {
      Object.setPrototypeOf(detachedBitmap, ImageBitmap.prototype);
      const result = renderer.renderSDRFrame(detachedBitmap as unknown as ImageBitmap);
      expect(result).toBeNull();
    }
  });

  it('REN-GUARD-002: renderSDRFrame returns null for detached ImageBitmap (height=0)', () => {
    initRendererWithMockGL(renderer);
    renderer.resize(100, 100);

    const detachedBitmap = {
      width: 100,
      height: 0,
      close() {},
    };

    if (typeof ImageBitmap !== 'undefined') {
      Object.setPrototypeOf(detachedBitmap, ImageBitmap.prototype);
      const result = renderer.renderSDRFrame(detachedBitmap as unknown as ImageBitmap);
      expect(result).toBeNull();
    }
  });

  it('REN-GUARD-003: renderSDRFrame returns null for detached ImageBitmap (both 0)', () => {
    initRendererWithMockGL(renderer);
    renderer.resize(100, 100);

    const detachedBitmap = {
      width: 0,
      height: 0,
      close() {},
    };

    if (typeof ImageBitmap !== 'undefined') {
      Object.setPrototypeOf(detachedBitmap, ImageBitmap.prototype);
      const result = renderer.renderSDRFrame(detachedBitmap as unknown as ImageBitmap);
      expect(result).toBeNull();
    }
  });

  it('REN-GUARD-004: renderSDRFrame succeeds for non-ImageBitmap with zero dimensions', () => {
    initRendererWithMockGL(renderer);
    renderer.resize(100, 100);

    // A regular canvas with zero dimensions should still attempt rendering (not guarded)
    const canvas = document.createElement('canvas');
    canvas.width = 0;
    canvas.height = 0;

    const result = renderer.renderSDRFrame(canvas);
    // Should not be null — the guard only applies to ImageBitmap
    expect(result).toBeInstanceOf(HTMLCanvasElement);
  });
});

// =============================================================================
// Texture rotation uniform (u_texRotationMatrix) in renderImage
// =============================================================================

describe('Renderer texture rotation (u_texRotationMatrix)', () => {
  /**
   * Create a mock GL that tracks uniformMatrix2fv calls by name.
   * getUniformLocation returns the uniform name for easy tracking.
   */
  function createRotationTrackingGL() {
    const matrixCalls: Array<{ name: string; value: Float32Array }> = [];
    const gl = createMockGL();

    // Override getUniformLocation to return name-tagged objects
    (gl.getUniformLocation as ReturnType<typeof vi.fn>).mockImplementation((_program: unknown, name: string) => ({
      __name: name,
    }));

    // Track uniformMatrix2fv calls with their location name
    gl.uniformMatrix2fv = vi
      .fn()
      .mockImplementation((location: { __name: string } | null, _transpose: boolean, value: Float32Array) => {
        if (location && '__name' in location) {
          matrixCalls.push({ name: location.__name, value: new Float32Array(value) });
        }
      });

    return { gl, matrixCalls };
  }

  function initWithTrackingGL(renderer: Renderer): ReturnType<typeof createRotationTrackingGL> {
    const tracking = createRotationTrackingGL();
    const canvas = document.createElement('canvas');
    const originalGetContext = canvas.getContext.bind(canvas);
    canvas.getContext = ((contextId: string, _options?: unknown) => {
      if (contextId === 'webgl2') return tracking.gl;
      return originalGetContext(contextId, _options as CanvasRenderingContext2DSettings);
    }) as typeof canvas.getContext;
    renderer.initialize(canvas);
    return tracking;
  }

  /** Identity rotation matrix (0 degrees): [1, 0, 0, 1] */
  function expectIdentityMatrix(mat: Float32Array): void {
    expect(mat[0]).toBeCloseTo(1, 5);
    expect(mat[1]).toBeCloseTo(0, 5);
    expect(mat[2]).toBeCloseTo(0, 5);
    expect(mat[3]).toBeCloseTo(1, 5);
  }

  it('REN-ROT-001: renderImage sets identity rotation matrix when no videoRotation', () => {
    const renderer = new Renderer();
    const { matrixCalls } = initWithTrackingGL(renderer);
    renderer.resize(100, 100);

    const image = new IPImage({ width: 10, height: 10, channels: 4, dataType: 'uint8' });
    renderer.renderImage(image);

    const rotationCalls = matrixCalls.filter((c) => c.name === 'u_texRotationMatrix');
    expect(rotationCalls.length).toBeGreaterThanOrEqual(1);
    expectIdentityMatrix(rotationCalls[rotationCalls.length - 1]!.value);
  });

  it('REN-ROT-002: renderImage sets 90° rotation matrix for videoRotation=90', () => {
    const renderer = new Renderer();
    const { matrixCalls } = initWithTrackingGL(renderer);
    renderer.resize(100, 100);

    const image = new IPImage({
      width: 10,
      height: 10,
      channels: 4,
      dataType: 'uint8',
      metadata: { attributes: { videoRotation: 90 } },
    });
    renderer.renderImage(image);

    const rotationCalls = matrixCalls.filter((c) => c.name === 'u_texRotationMatrix');
    expect(rotationCalls.length).toBeGreaterThanOrEqual(1);
    const mat = rotationCalls[rotationCalls.length - 1]!.value;
    // 90° CW: cos(-90°)=0, sin(-90°)=-1 → [0, -1, 1, 0]
    expect(mat[0]).toBeCloseTo(0, 5);
    expect(mat[1]).toBeCloseTo(-1, 5);
    expect(mat[2]).toBeCloseTo(1, 5);
    expect(mat[3]).toBeCloseTo(0, 5);
  });

  it('REN-ROT-003: renderImage sets 180° rotation matrix for videoRotation=180', () => {
    const renderer = new Renderer();
    const { matrixCalls } = initWithTrackingGL(renderer);
    renderer.resize(100, 100);

    const image = new IPImage({
      width: 10,
      height: 10,
      channels: 4,
      dataType: 'uint8',
      metadata: { attributes: { videoRotation: 180 } },
    });
    renderer.renderImage(image);

    const rotationCalls = matrixCalls.filter((c) => c.name === 'u_texRotationMatrix');
    expect(rotationCalls.length).toBeGreaterThanOrEqual(1);
    const mat = rotationCalls[rotationCalls.length - 1]!.value;
    // 180°: cos(-180°)=-1, sin(-180°)=0 → [-1, 0, 0, -1]
    expect(mat[0]).toBeCloseTo(-1, 5);
    expect(mat[1]).toBeCloseTo(0, 5);
    expect(mat[2]).toBeCloseTo(0, 5);
    expect(mat[3]).toBeCloseTo(-1, 5);
  });

  it('REN-ROT-004: renderImage sets 270° rotation matrix for videoRotation=270', () => {
    const renderer = new Renderer();
    const { matrixCalls } = initWithTrackingGL(renderer);
    renderer.resize(100, 100);

    const image = new IPImage({
      width: 10,
      height: 10,
      channels: 4,
      dataType: 'uint8',
      metadata: { attributes: { videoRotation: 270 } },
    });
    renderer.renderImage(image);

    const rotationCalls = matrixCalls.filter((c) => c.name === 'u_texRotationMatrix');
    expect(rotationCalls.length).toBeGreaterThanOrEqual(1);
    const mat = rotationCalls[rotationCalls.length - 1]!.value;
    // 270° CW: cos(-270°)=0, sin(-270°)=1 → [0, 1, -1, 0]
    expect(mat[0]).toBeCloseTo(0, 5);
    expect(mat[1]).toBeCloseTo(1, 5);
    expect(mat[2]).toBeCloseTo(-1, 5);
    expect(mat[3]).toBeCloseTo(0, 5);
  });

  it('REN-ROT-005: renderSDRFrame sets identity rotation matrix (no rotation for SDR)', () => {
    const renderer = new Renderer();
    const { matrixCalls } = initWithTrackingGL(renderer);
    renderer.resize(100, 100);

    const sourceCanvas = document.createElement('canvas');
    renderer.renderSDRFrame(sourceCanvas);

    const rotationCalls = matrixCalls.filter((c) => c.name === 'u_texRotationMatrix');
    expect(rotationCalls.length).toBeGreaterThanOrEqual(1);
    expectIdentityMatrix(rotationCalls[rotationCalls.length - 1]!.value);
  });

  it('REN-ROT-006: renderImage wraps rotation at 360° (identity)', () => {
    const renderer = new Renderer();
    const { matrixCalls } = initWithTrackingGL(renderer);
    renderer.resize(100, 100);

    const image = new IPImage({
      width: 10,
      height: 10,
      channels: 4,
      dataType: 'uint8',
      metadata: { attributes: { videoRotation: 360 } },
    });
    renderer.renderImage(image);

    const rotationCalls = matrixCalls.filter((c) => c.name === 'u_texRotationMatrix');
    expect(rotationCalls.length).toBeGreaterThanOrEqual(1);
    // 360° normalizes to 0° → identity matrix
    expectIdentityMatrix(rotationCalls[rotationCalls.length - 1]!.value);
  });

  it('REN-ROT-007: setUserTransform accepts arbitrary angle', () => {
    const renderer = new Renderer();
    const { matrixCalls } = initWithTrackingGL(renderer);
    renderer.resize(100, 100);

    renderer.setUserTransform(45, false, false);
    const image = new IPImage({ width: 10, height: 10, channels: 4, dataType: 'uint8' });
    renderer.renderImage(image);

    const rotationCalls = matrixCalls.filter((c) => c.name === 'u_texRotationMatrix');
    expect(rotationCalls.length).toBeGreaterThanOrEqual(1);
    const mat = rotationCalls[rotationCalls.length - 1]!.value;
    // 45° CW: cos(-45°)=sqrt(2)/2, sin(-45°)=-sqrt(2)/2
    const s2 = Math.SQRT2 / 2;
    expect(mat[0]).toBeCloseTo(s2, 5);
    expect(mat[1]).toBeCloseTo(-s2, 5);
    expect(mat[2]).toBeCloseTo(s2, 5);
    expect(mat[3]).toBeCloseTo(s2, 5);
  });

  it('REN-ROT-008: user rotation combines with video rotation', () => {
    const renderer = new Renderer();
    const { matrixCalls } = initWithTrackingGL(renderer);
    renderer.resize(100, 100);

    renderer.setUserTransform(90, false, false);
    const image = new IPImage({
      width: 10,
      height: 10,
      channels: 4,
      dataType: 'uint8',
      metadata: { attributes: { videoRotation: 90 } },
    });
    renderer.renderImage(image);

    const rotationCalls = matrixCalls.filter((c) => c.name === 'u_texRotationMatrix');
    expect(rotationCalls.length).toBeGreaterThanOrEqual(1);
    const mat = rotationCalls[rotationCalls.length - 1]!.value;
    // 90 + 90 = 180° → [-1, 0, 0, -1]
    expect(mat[0]).toBeCloseTo(-1, 5);
    expect(mat[1]).toBeCloseTo(0, 5);
    expect(mat[2]).toBeCloseTo(0, 5);
    expect(mat[3]).toBeCloseTo(-1, 5);
  });
});

describe('Renderer scope tone mapping neutralization', () => {
  function prepareScopeReadbackGL(renderer: Renderer) {
    const gl = initRendererWithMockGL(renderer);
    const FRAMEBUFFER = 0x8d40;
    const VIEWPORT = 0x0ba2;
    const NO_ERROR = 0;

    const glExt = gl as unknown as Record<string, unknown>;
    glExt.FRAMEBUFFER ??= FRAMEBUFFER;
    glExt.VIEWPORT ??= VIEWPORT;
    glExt.RGBA ??= 0x1908;
    glExt.FLOAT ??= 0x1406;
    glExt.NO_ERROR ??= NO_ERROR;
    glExt.bindFramebuffer = () => {};
    glExt.getParameter = (p: number) => (p === VIEWPORT ? new Int32Array([0, 0, 4, 4]) : 0);
    glExt.readPixels = (
      _x: number,
      _y: number,
      _w: number,
      _h: number,
      _format: number,
      _type: number,
      pixels: Float32Array,
    ) => {
      if (pixels instanceof Float32Array) {
        pixels.fill(0.5);
      }
    };
    glExt.getError = () => NO_ERROR;
  }

  /** Stub renderImage and record the render state a scope readback renders with. */
  function captureScopeRenderState(renderer: Renderer) {
    const internals = renderer as any;
    const stateManager = internals.stateManager;
    const seen: Array<{ scopeAnalysis: boolean; encoding: number | null; toneMapping: unknown }> = [];
    internals.renderImage = () => {
      seen.push({
        scopeAnalysis: internals._scopeAnalysis,
        encoding: internals._readbackEncoding,
        toneMapping: stateManager.getToneMappingState(),
      });
    };
    return seen;
  }

  // The scope readback used to switch tone mapping off only on HDR displays, so
  // on an SDR display the scopes measured tone-mapped data. Tone mapping is now
  // skipped in the shader (u_scopeAnalysis) on every display, and the tone
  // mapping state itself is never touched.
  for (const mode of ['hlg', 'sdr'] as const) {
    it(`REN-SCOPE-TM-${mode}: scope readback renders in scope analysis mode with tone mapping state untouched (${mode} display)`, () => {
      const renderer = new Renderer();
      prepareScopeReadbackGL(renderer);

      const stateManager = (renderer as any).stateManager;
      stateManager.setToneMappingState({ enabled: true, operator: 'aces' });
      const toneSpy = vi.spyOn(stateManager, 'setToneMappingState');
      const displaySpy = vi.spyOn(stateManager, 'setDisplayColorState');
      (renderer as any).hdrOutputMode = mode;
      const seen = captureScopeRenderState(renderer);

      const result = (renderer as any).renderImageToFloatSync(
        {} as IPImage,
        2,
        2,
        {} as WebGLFramebuffer,
      ) as Float32Array | null;

      expect(result).not.toBeNull();
      expect(seen).toHaveLength(1);
      expect(seen[0]!.scopeAnalysis).toBe(true);
      expect(seen[0]!.encoding).toBe(OUTPUT_ENCODING_LINEAR);
      expect(seen[0]!.toneMapping).toEqual(expect.objectContaining({ enabled: true, operator: 'aces' }));
      expect(toneSpy).not.toHaveBeenCalled();
      expect(displaySpy).not.toHaveBeenCalled();
      // Restored after the readback
      expect((renderer as any)._scopeAnalysis).toBe(false);
      expect((renderer as any)._readbackEncoding).toBeNull();
      expect((renderer as any).hdrOutputMode).toBe(mode);
    });
  }

  it('REN-SCOPE-TM-003: the shader gets u_scopeAnalysis=1 for scope readbacks and 0 for display renders', () => {
    const renderer = new Renderer();
    prepareScopeReadbackGL(renderer);
    const mockGL = (renderer as any).gl as WebGL2RenderingContext;
    renderer.setToneMappingState({ enabled: true, operator: 'aces' });
    const image = new IPImage({ width: 2, height: 2, channels: 4, dataType: 'float32' });

    (renderer as any).renderImageToFloatSync(image, 2, 2, {} as WebGLFramebuffer);
    expect(getLastUniform1i(mockGL, 'u_scopeAnalysis')).toBe(1);
    expect(getLastUniform1i(mockGL, 'u_outputEncoding')).toBe(OUTPUT_ENCODING_LINEAR);

    renderer.renderImage(image);
    expect(getLastUniform1i(mockGL, 'u_scopeAnalysis')).toBe(0);
    expect(getLastUniform1i(mockGL, 'u_toneMappingOperator')).toBe(3);
  });

  it('REN-SCOPE-TM-004: renderSDRFrame is never a scope analysis render', () => {
    const renderer = new Renderer();
    const mockGL = initRendererWithMockGL(renderer);
    renderer.resize(4, 4);
    renderer.renderSDRFrame(document.createElement('canvas'));
    expect(getLastUniform1i(mockGL, 'u_scopeAnalysis')).toBe(0);
  });
});

// ==========================================================================
// T1.5: LUT 3D Texture Tests
// ==========================================================================

describe('Renderer LUT 3D Texture (T1.5)', () => {
  let renderer: Renderer;

  beforeEach(() => {
    renderer = new Renderer();
  });

  it('RENDER-LUT-001: setLUT with 65^3 data is accepted without error', () => {
    initRendererWithMockGL(renderer);
    const size = 65;
    const lutData = new Float32Array(size * size * size * 3);
    // Fill with identity ramp
    for (let b = 0; b < size; b++) {
      for (let g = 0; g < size; g++) {
        for (let r = 0; r < size; r++) {
          const idx = (b * size * size + g * size + r) * 3;
          lutData[idx] = r / (size - 1);
          lutData[idx + 1] = g / (size - 1);
          lutData[idx + 2] = b / (size - 1);
        }
      }
    }

    expect(() => renderer.setLUT(lutData, size, 1.0)).not.toThrow();
  });

  it('RENDER-LUT-002: setLUT triggers 3D texture upload on next render', () => {
    const mockGL = initRendererWithMockGL(renderer);
    const size = 17;
    const lutData = new Float32Array(size * size * size * 3);

    renderer.setLUT(lutData, size, 1.0);
    renderer.resize(100, 100);

    const sourceCanvas = document.createElement('canvas');
    renderer.renderSDRFrame(sourceCanvas);

    // texImage3D should have been called for the 3D LUT texture upload
    expect(mockGL.texImage3D).toHaveBeenCalled();
  });

  it('RENDER-LUT-003: setLUT with null clears LUT state', () => {
    initRendererWithMockGL(renderer);
    const size = 17;
    const lutData = new Float32Array(size * size * size * 3);

    renderer.setLUT(lutData, size, 1.0);
    expect(() => renderer.setLUT(null, 0, 0)).not.toThrow();
  });
});

describe('Renderer Premult/Unpremult Control', () => {
  let renderer: Renderer;

  beforeEach(() => {
    renderer = new Renderer();
  });

  it('PREMULT-REN-001: setPremultMode(0) sets mode to off (default)', () => {
    initRendererWithMockGL(renderer);
    renderer.setPremultMode(0);
    expect(renderer.getPremultMode()).toBe(0);
  });

  it('PREMULT-REN-002: setPremultMode(1) sets mode to premultiply', () => {
    initRendererWithMockGL(renderer);
    renderer.setPremultMode(1);
    expect(renderer.getPremultMode()).toBe(1);
  });

  it('PREMULT-REN-003: setPremultMode(2) sets mode to unpremultiply', () => {
    initRendererWithMockGL(renderer);
    renderer.setPremultMode(2);
    expect(renderer.getPremultMode()).toBe(2);
  });

  it('PREMULT-REN-004: default premult mode is 0 (off)', () => {
    initRendererWithMockGL(renderer);
    expect(renderer.getPremultMode()).toBe(0);
  });

  it('PREMULT-REN-005: setPremultMode applies during renderSDRFrame', () => {
    initRendererWithMockGL(renderer);
    const sourceCanvas = document.createElement('canvas');

    renderer.setPremultMode(1);
    renderer.resize(100, 100);
    const result = renderer.renderSDRFrame(sourceCanvas);

    expect(result).toBeInstanceOf(HTMLCanvasElement);
  });

  it('PREMULT-REN-006: setPremultMode(2) with unpremult applies during renderSDRFrame', () => {
    initRendererWithMockGL(renderer);
    const sourceCanvas = document.createElement('canvas');

    renderer.setPremultMode(2);
    renderer.resize(100, 100);
    const result = renderer.renderSDRFrame(sourceCanvas);

    expect(result).toBeInstanceOf(HTMLCanvasElement);
  });

  it('PREMULT-REN-007: setPremultMode clamps invalid value to 0', () => {
    initRendererWithMockGL(renderer);
    renderer.setPremultMode(99);
    expect(renderer.getPremultMode()).toBe(0);
  });

  it('PREMULT-REN-008: setPremultMode clamps negative value to 0', () => {
    initRendererWithMockGL(renderer);
    renderer.setPremultMode(-1);
    expect(renderer.getPremultMode()).toBe(0);
  });
});

describe('Renderer Dither + Quantize Visualization', () => {
  let renderer: Renderer;

  beforeEach(() => {
    renderer = new Renderer();
  });

  it('DITHER-REN-001: setDitherMode/getDitherMode round-trip', () => {
    initRendererWithMockGL(renderer);
    renderer.setDitherMode(1);
    expect(renderer.getDitherMode()).toBe(1);

    renderer.setDitherMode(2);
    expect(renderer.getDitherMode()).toBe(2);

    renderer.setDitherMode(0);
    expect(renderer.getDitherMode()).toBe(0);
  });

  it('DITHER-REN-002: setQuantizeBits/getQuantizeBits round-trip', () => {
    initRendererWithMockGL(renderer);
    renderer.setQuantizeBits(8);
    expect(renderer.getQuantizeBits()).toBe(8);

    renderer.setQuantizeBits(4);
    expect(renderer.getQuantizeBits()).toBe(4);

    renderer.setQuantizeBits(16);
    expect(renderer.getQuantizeBits()).toBe(16);

    renderer.setQuantizeBits(0);
    expect(renderer.getQuantizeBits()).toBe(0);
  });

  it('DITHER-REN-003: default values are 0', () => {
    initRendererWithMockGL(renderer);
    expect(renderer.getDitherMode()).toBe(0);
    expect(renderer.getQuantizeBits()).toBe(0);
  });

  it('DITHER-REN-004: invalid values are clamped', () => {
    initRendererWithMockGL(renderer);

    // ditherMode clamps to 0-2
    renderer.setDitherMode(-1);
    expect(renderer.getDitherMode()).toBe(0);

    renderer.setDitherMode(3);
    expect(renderer.getDitherMode()).toBe(2);

    // quantizeBits clamps: 0=off, 1->2, >16->16, negative->0
    renderer.setQuantizeBits(1);
    expect(renderer.getQuantizeBits()).toBe(2);

    renderer.setQuantizeBits(17);
    expect(renderer.getQuantizeBits()).toBe(16);

    renderer.setQuantizeBits(-5);
    expect(renderer.getQuantizeBits()).toBe(0);
  });
});

// ==========================================================================
// Spherical 360 texture wrap mode
// ==========================================================================

describe('Renderer spherical 360 texture wrap', () => {
  function createWrapTrackingGL() {
    const texParamCalls: Array<{ target: number; pname: number; param: number }> = [];
    const gl = createMockGL();

    (gl.texParameteri as ReturnType<typeof vi.fn>).mockImplementation(
      (target: number, pname: number, param: number) => {
        texParamCalls.push({ target, pname, param });
      },
    );

    return { gl, texParamCalls };
  }

  function initWithWrapTracking(renderer: Renderer) {
    const tracking = createWrapTrackingGL();
    const canvas = document.createElement('canvas');
    const originalGetContext = canvas.getContext.bind(canvas);
    canvas.getContext = ((contextId: string, _options?: unknown) => {
      if (contextId === 'webgl2') return tracking.gl;
      return originalGetContext(contextId, _options as CanvasRenderingContext2DSettings);
    }) as typeof canvas.getContext;
    renderer.initialize(canvas);
    return tracking;
  }

  it('REN-SPHERE-001: renderImage sets REPEAT wrap on WRAP_S when spherical is enabled', () => {
    const renderer = new Renderer();
    const { gl, texParamCalls } = initWithWrapTracking(renderer);
    renderer.resize(100, 100);

    renderer.setSphericalProjection({ enabled: true, fov: 1.57, aspect: 1, yaw: 0, pitch: 0 });

    texParamCalls.length = 0; // clear init calls

    const image = new IPImage({ width: 10, height: 10, channels: 4, dataType: 'uint8' });
    renderer.renderImage(image);

    // Should have set REPEAT on WRAP_S during render
    const repeatCalls = texParamCalls.filter((c) => c.pname === gl.TEXTURE_WRAP_S && c.param === gl.REPEAT);
    expect(repeatCalls.length).toBeGreaterThanOrEqual(1);

    // Should have restored CLAMP_TO_EDGE on WRAP_S after render
    const restoreCalls = texParamCalls.filter((c) => c.pname === gl.TEXTURE_WRAP_S && c.param === gl.CLAMP_TO_EDGE);
    // The restore call comes after the REPEAT call
    const lastRepeatIdx = texParamCalls.lastIndexOf(repeatCalls[repeatCalls.length - 1]!);
    const lastRestoreIdx = texParamCalls.lastIndexOf(restoreCalls[restoreCalls.length - 1]!);
    expect(lastRestoreIdx).toBeGreaterThan(lastRepeatIdx);
  });

  it('REN-SPHERE-002: renderImage does NOT set REPEAT when spherical is disabled', () => {
    const renderer = new Renderer();
    const { gl, texParamCalls } = initWithWrapTracking(renderer);
    renderer.resize(100, 100);

    // Spherical is disabled by default
    texParamCalls.length = 0;

    const image = new IPImage({ width: 10, height: 10, channels: 4, dataType: 'uint8' });
    renderer.renderImage(image);

    const repeatCalls = texParamCalls.filter((c) => c.pname === gl.TEXTURE_WRAP_S && c.param === gl.REPEAT);
    expect(repeatCalls.length).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// GC Pressure Optimization Tests (Tasks 1, 4, 5)
// ---------------------------------------------------------------------------

/**
 * Create a mock GL that supports mipmap generation for float textures.
 *
 * The standard `createMockRendererGL` mock only returns non-null for
 * `KHR_parallel_shader_compile`. The RGB-to-RGBA padding path requires
 * `_mipmapSupported = true`, which needs `OES_texture_float_linear` and
 * `EXT_color_buffer_float` extensions plus a `generateMipmap` method.
 */
function initRendererWithMipmapGL(renderer: Renderer): WebGL2RenderingContext {
  const mockGL = createMockGL();

  // Override getExtension to also return non-null for float-texture extensions
  (mockGL.getExtension as ReturnType<typeof vi.fn>).mockImplementation((name: string) => {
    if (name === 'KHR_parallel_shader_compile') return {};
    if (name === 'OES_texture_float_linear') return {};
    if (name === 'EXT_color_buffer_float') return {};
    return null;
  });

  // Add generateMipmap (required for _mipmapSupported check and actual mipmap generation)
  (mockGL as any).generateMipmap = vi.fn();

  // Add missing GL constants for float texture formats
  (mockGL as any).FLOAT = 0x1406;
  (mockGL as any).R32F = 0x822e;
  (mockGL as any).RG32F = 0x8230;
  (mockGL as any).RGB32F = 0x8815;
  (mockGL as any).RGBA32F = 0x8814;
  (mockGL as any).RED = 0x1903;
  (mockGL as any).RG = 0x8227;
  (mockGL as any).RGB = 0x1907;
  (mockGL as any).LINEAR_MIPMAP_LINEAR = 0x2703;

  const canvas = document.createElement('canvas');
  const originalGetContext = canvas.getContext.bind(canvas);
  canvas.getContext = vi.fn((contextId: string, _options?: unknown) => {
    if (contextId === 'webgl2') return mockGL;
    return originalGetContext(contextId, _options as CanvasRenderingContext2DSettings);
  }) as typeof canvas.getContext;

  renderer.initialize(canvas);
  return mockGL;
}

describe('GC Pressure: RGB-to-RGBA buffer pooling', () => {
  let renderer: Renderer;

  beforeEach(() => {
    renderer = new Renderer();
  });

  it('REN-PAD-001: 3-channel float image renders correctly with pooled RGBA buffer', () => {
    const mockGL = initRendererWithMipmapGL(renderer);
    renderer.resize(100, 100);

    // Create a 3-channel float32 image (triggers canPadToRGBA)
    const img = new IPImage({ width: 2, height: 2, channels: 3, dataType: 'float32' });
    const src = img.getTypedArray() as Float32Array;
    // Set test pixel values (12 values for 2x2 RGB)
    src[0] = 0.1;
    src[1] = 0.2;
    src[2] = 0.3;
    src[3] = 0.4;
    src[4] = 0.5;
    src[5] = 0.6;
    src[6] = 0.7;
    src[7] = 0.8;
    src[8] = 0.9;
    src[9] = 1.0;
    src[10] = 0.0;
    src[11] = 0.5;
    img.textureNeedsUpdate = true;

    renderer.renderImage(img);

    // texImage2D should have been called with RGBA data (4 channels, padded from 3)
    const texCalls = (mockGL.texImage2D as ReturnType<typeof vi.fn>).mock.calls;
    const lastCall = texCalls[texCalls.length - 1];
    const uploadedData = lastCall?.[lastCall.length - 1] as Float32Array;

    expect(uploadedData).toBeInstanceOf(Float32Array);
    // 2x2 image with 4 channels = 16 values
    expect(uploadedData.length).toBe(16);
    // Verify first pixel: RGB preserved, alpha padded to 1.0
    // Use toBeCloseTo because Float32Array has limited precision (~7 decimal digits)
    expect(uploadedData[0]).toBeCloseTo(0.1, 5); // R
    expect(uploadedData[1]).toBeCloseTo(0.2, 5); // G
    expect(uploadedData[2]).toBeCloseTo(0.3, 5); // B
    expect(uploadedData[3]).toBe(1.0); // A (padded, exact)
    // Verify last pixel
    expect(uploadedData[12]).toBe(1.0); // R (exact)
    expect(uploadedData[13]).toBe(0.0); // G (exact)
    expect(uploadedData[14]).toBeCloseTo(0.5, 5); // B
    expect(uploadedData[15]).toBe(1.0); // A (padded, exact)
  });

  it('REN-PAD-002: pooled buffer is reused for same-dimension images', () => {
    initRendererWithMipmapGL(renderer);
    renderer.resize(100, 100);

    const img1 = new IPImage({ width: 10, height: 10, channels: 3, dataType: 'float32' });
    img1.textureNeedsUpdate = true;
    renderer.renderImage(img1);

    // Capture the internal buffer reference after first render
    const bufBefore = (renderer as any).rgbaPadBuffer;
    expect(bufBefore).toBeInstanceOf(Float32Array);

    const img2 = new IPImage({ width: 10, height: 10, channels: 3, dataType: 'float32' });
    img2.textureNeedsUpdate = true;
    renderer.renderImage(img2);

    const bufAfter = (renderer as any).rgbaPadBuffer;
    // Same buffer reference should be reused (no new allocation)
    expect(bufAfter).toBe(bufBefore);
  });

  it('REN-PAD-003: buffer is reallocated when dimensions change', () => {
    initRendererWithMipmapGL(renderer);
    renderer.resize(100, 100);

    const img1 = new IPImage({ width: 10, height: 10, channels: 3, dataType: 'float32' });
    img1.textureNeedsUpdate = true;
    renderer.renderImage(img1);
    const buf1 = (renderer as any).rgbaPadBuffer;
    expect(buf1).toBeInstanceOf(Float32Array);
    expect(buf1.length).toBe(10 * 10 * 4);

    const img2 = new IPImage({ width: 20, height: 20, channels: 3, dataType: 'float32' });
    img2.textureNeedsUpdate = true;
    renderer.renderImage(img2);
    const buf2 = (renderer as any).rgbaPadBuffer;

    // Different dimensions mean a new buffer was allocated
    expect(buf2).not.toBe(buf1);
    expect(buf2.length).toBe(20 * 20 * 4);
  });

  it('REN-PAD-004: 4-channel float image does NOT use RGBA pad buffer', () => {
    initRendererWithMipmapGL(renderer);
    renderer.resize(100, 100);

    const img = new IPImage({ width: 10, height: 10, channels: 4, dataType: 'float32' });
    img.textureNeedsUpdate = true;
    renderer.renderImage(img);

    // rgbaPadBufferSize should remain 0 (never allocated for 4-channel images)
    expect((renderer as any).rgbaPadBufferSize).toBe(0);
  });
});

describe('GC Pressure: Cached TextureCallbacks', () => {
  let renderer: Renderer;

  beforeEach(() => {
    renderer = new Renderer();
  });

  it('REN-TC-001: createTextureCallbacks returns same object on second call', () => {
    initRendererWithMockGL(renderer);
    renderer.resize(100, 100);

    const cb1 = (renderer as any).createTextureCallbacks();
    const cb2 = (renderer as any).createTextureCallbacks();
    expect(cb2).toBe(cb1);
  });

  it('REN-TC-002: dispose nulls cachedTextureCallbacks', () => {
    initRendererWithMockGL(renderer);
    renderer.resize(100, 100);

    // Force creation of cached callbacks
    (renderer as any).createTextureCallbacks();
    expect((renderer as any).cachedTextureCallbacks).not.toBeNull();

    renderer.dispose();
    expect((renderer as any).cachedTextureCallbacks).toBeNull();
  });

  it('REN-TC-003: initialize resets cachedTextureCallbacks', () => {
    initRendererWithMockGL(renderer);

    // Force creation of cached callbacks
    (renderer as any).createTextureCallbacks();
    expect((renderer as any).cachedTextureCallbacks).not.toBeNull();

    // Re-initialize should null out the cached callbacks
    initRendererWithMockGL(renderer);
    expect((renderer as any).cachedTextureCallbacks).toBeNull();
  });
});

describe('GC Pressure: Pre-allocated offset/scale buffers', () => {
  let renderer: Renderer;

  beforeEach(() => {
    renderer = new Renderer();
  });

  it('REN-UB-001: u_offset and u_scale are set with Float32Array via uniform2fv', () => {
    const mockGL = initRendererWithMockGL(renderer);
    renderer.resize(100, 100);

    const img = new IPImage({ width: 10, height: 10, channels: 4, dataType: 'uint8' });
    img.textureNeedsUpdate = true;
    renderer.renderImage(img, 0.5, 0.5, 2.0, 2.0);

    // uniform2fv should have been called for u_offset and u_scale
    const calls = (mockGL.uniform2fv as ReturnType<typeof vi.fn>).mock.calls as Array<
      [{ __uniformName?: string }, Float32Array]
    >;

    const offsetCall = calls.find((c) => c[0]?.__uniformName === 'u_offset');
    const scaleCall = calls.find((c) => c[0]?.__uniformName === 'u_scale');

    expect(offsetCall).toBeDefined();
    expect(offsetCall![1]).toBeInstanceOf(Float32Array);
    expect(offsetCall![1][0]).toBe(0.5);
    expect(offsetCall![1][1]).toBe(0.5);

    expect(scaleCall).toBeDefined();
    expect(scaleCall![1]).toBeInstanceOf(Float32Array);
    expect(scaleCall![1][0]).toBe(2.0);
    expect(scaleCall![1][1]).toBe(2.0);
  });

  it('REN-UB-002: offset/scale buffers are pre-allocated (not created per frame)', () => {
    initRendererWithMockGL(renderer);
    renderer.resize(100, 100);

    // Access the internal buffers before any render
    const offsetBuf = (renderer as any).offsetBuffer;
    const scaleBuf = (renderer as any).scaleBuffer;
    expect(offsetBuf).toBeInstanceOf(Float32Array);
    expect(scaleBuf).toBeInstanceOf(Float32Array);
    expect(offsetBuf.length).toBe(2);
    expect(scaleBuf.length).toBe(2);

    // Render with specific values
    const img = new IPImage({ width: 10, height: 10, channels: 4, dataType: 'uint8' });
    img.textureNeedsUpdate = true;
    renderer.renderImage(img, 1.0, 2.0, 3.0, 4.0);

    // Same buffer references should be reused (not new allocations)
    expect((renderer as any).offsetBuffer).toBe(offsetBuf);
    expect((renderer as any).scaleBuffer).toBe(scaleBuf);

    // Values should have been written into the existing buffers
    expect(offsetBuf[0]).toBe(1.0);
    expect(offsetBuf[1]).toBe(2.0);
    expect(scaleBuf[0]).toBe(3.0);
    expect(scaleBuf[1]).toBe(4.0);
  });

  // =========================================================================
  // Issue #148: SDR fallback when HDR VideoFrame texture upload fails
  // =========================================================================
  it('REN-VF-148: SDR fallback is used when VideoFrame texImage2D fails and OffscreenCanvas is available', () => {
    const renderer = new Renderer();
    const gl = initRendererWithMockGL(renderer, { supportHLG: true });

    // Override texImage2D to throw when a VideoFrame-like source is passed
    (gl as any).texImage2D = vi.fn(function (...args: unknown[]) {
      if (args.length === 6 && args[5] && typeof args[5] === 'object' && 'close' in (args[5] as object)) {
        throw new Error('VideoFrame not supported');
      }
    });

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    // Mock _extractSDRFromVideoFrame to return valid SDR pixel data
    const sdrData = new Uint8Array(10 * 10 * 4);
    sdrData.fill(128); // grey pixels
    (renderer as any)._extractSDRFromVideoFrame = vi.fn(() => sdrData);

    const mockFrame = { close: vi.fn(), format: 'RGBA' };
    const img = new IPImage({
      width: 10,
      height: 10,
      channels: 4,
      dataType: 'float32',
      metadata: { transferFunction: 'hlg', colorPrimaries: 'bt2020' },
    });
    img.managedVideoFrame = { frame: mockFrame, release: vi.fn() } as any;

    (renderer as any).updateTexture(img);

    // SDR fallback should have overridden the image data
    expect(img.dataType).toBe('uint8');
    expect(img.channels).toBe(4);
    expect(new Uint8Array(img.data)).toEqual(sdrData);
    // HDR metadata should be cleared
    expect(img.metadata.transferFunction).toBeUndefined();
    expect(img.metadata.colorPrimaries).toBeUndefined();
    // Texture should NOT be the shared VideoFrame texture (it was nulled,
    // then the typed-array path created a fresh one via gl.createTexture)
    expect(img.texture).not.toBe((renderer as any)._videoFrameTexture);
    // VideoFrame should have been released
    expect(img.managedVideoFrame).toBeNull();
    // Warning should mention SDR fallback
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('falling back to SDR'));
    warnSpy.mockRestore();
  });

  it('REN-VF-148-B: blank frame when SDR fallback also fails', () => {
    const renderer = new Renderer();
    const gl = initRendererWithMockGL(renderer, { supportHLG: true });

    (gl as any).texImage2D = vi.fn(function (...args: unknown[]) {
      if (args.length === 6 && args[5] && typeof args[5] === 'object' && 'close' in (args[5] as object)) {
        throw new Error('VideoFrame not supported');
      }
    });

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    // Mock _extractSDRFromVideoFrame to return null (OffscreenCanvas unavailable)
    (renderer as any)._extractSDRFromVideoFrame = vi.fn(() => null);

    const mockRelease = vi.fn();
    const mockFrame = { close: vi.fn(), format: 'RGBA' };
    const img = new IPImage({ width: 10, height: 10, channels: 4, dataType: 'uint8' });
    img.managedVideoFrame = { frame: mockFrame, release: mockRelease } as any;

    (renderer as any).updateTexture(img);

    // VideoFrame should have been released
    expect(mockRelease).toHaveBeenCalled();
    expect(img.managedVideoFrame).toBeNull();
    // Warning should mention blank frame
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('frame will appear blank'));
    warnSpy.mockRestore();
  });

  it('REN-VF-148-C: _extractSDRFromVideoFrame returns pixel data when OffscreenCanvas works', () => {
    const renderer = new Renderer();
    initRendererWithMockGL(renderer);

    // Create mock pixel data
    const mockImageData = { data: new Uint8ClampedArray(4 * 4 * 4) }; // 4x4 RGBA
    mockImageData.data.fill(200);

    // Mock OffscreenCanvas at global level using a class so `new` works correctly
    const mockCtx = {
      drawImage: vi.fn(),
      getImageData: vi.fn(() => mockImageData),
    };
    const OriginalOffscreenCanvas = globalThis.OffscreenCanvas;
    globalThis.OffscreenCanvas = class MockOffscreenCanvas {
      constructor(_w: number, _h: number) {}
      getContext() {
        return mockCtx;
      }
    } as any;

    try {
      const mockVideoFrame = { close: vi.fn(), format: 'RGBA' };
      const result = (renderer as any)._extractSDRFromVideoFrame(mockVideoFrame, 4, 4);

      expect(result).toBeInstanceOf(Uint8Array);
      expect(result!.length).toBe(4 * 4 * 4);
      expect(result![0]).toBe(200);
      expect(mockCtx.drawImage).toHaveBeenCalledWith(mockVideoFrame, 0, 0, 4, 4);
    } finally {
      if (OriginalOffscreenCanvas) {
        globalThis.OffscreenCanvas = OriginalOffscreenCanvas;
      } else {
        delete (globalThis as any).OffscreenCanvas;
      }
    }
  });

  it('REN-VF-148-D: _extractSDRFromVideoFrame returns null when OffscreenCanvas is unavailable', () => {
    const renderer = new Renderer();
    initRendererWithMockGL(renderer);

    // Ensure OffscreenCanvas is not available
    const OriginalOffscreenCanvas = globalThis.OffscreenCanvas;
    delete (globalThis as any).OffscreenCanvas;

    try {
      const mockVideoFrame = { close: vi.fn(), format: 'RGBA' };
      const result = (renderer as any)._extractSDRFromVideoFrame(mockVideoFrame, 4, 4);
      expect(result).toBeNull();
    } finally {
      if (OriginalOffscreenCanvas) {
        globalThis.OffscreenCanvas = OriginalOffscreenCanvas;
      }
    }
  });
});

// ---------------------------------------------------------------------------
// renderTiledImages – GL state save/restore (MED-01 regression)
// ---------------------------------------------------------------------------
describe('Renderer renderTiledImages GL state restore', () => {
  function setupTiledRenderer() {
    const renderer = new Renderer();
    const mockGL = initRendererWithMockGL(renderer);

    // Create a minimal tile with a mock image
    const image = new IPImage({ width: 2, height: 2, channels: 4, dataType: 'uint8' });
    const tiles = [{ image, viewport: { x: 0, y: 0, width: 100, height: 100 } }];

    return { renderer, mockGL, tiles };
  }

  it('MED-01-A: restores scissor test disabled state when it was disabled before', () => {
    const { renderer, mockGL, tiles } = setupTiledRenderer();

    // Scissor test is disabled before the call (default mock behavior)
    (mockGL.isEnabled as ReturnType<typeof vi.fn>).mockReturnValue(false);

    renderer.renderTiledImages(tiles);

    // Should have called disable(SCISSOR_TEST) to restore the disabled state
    expect(mockGL.disable).toHaveBeenCalledWith(mockGL.SCISSOR_TEST);
  });

  it('MED-01-B: preserves scissor test enabled state when it was enabled before', () => {
    const { renderer, mockGL, tiles } = setupTiledRenderer();

    // Scissor test is enabled before the call
    (mockGL.isEnabled as ReturnType<typeof vi.fn>).mockReturnValue(true);

    renderer.renderTiledImages(tiles);

    // Should NOT have called disable(SCISSOR_TEST) since it was already enabled
    const disableCalls = (mockGL.disable as ReturnType<typeof vi.fn>).mock.calls;
    const scissorDisableCalls = disableCalls.filter((call: unknown[]) => call[0] === mockGL.SCISSOR_TEST);
    expect(scissorDisableCalls.length).toBe(0);
  });

  it('MED-01-C: restores previous scissor rect after rendering', () => {
    const { renderer, mockGL, tiles } = setupTiledRenderer();

    const prevScissorBox = new Int32Array([10, 20, 300, 400]);
    (mockGL.getParameter as ReturnType<typeof vi.fn>).mockImplementation((pname: number) => {
      if (pname === mockGL.VIEWPORT) return new Int32Array([0, 0, 800, 600]);
      if (pname === (mockGL as any).SCISSOR_BOX) return prevScissorBox;
      return null;
    });

    renderer.renderTiledImages(tiles);

    // The last scissor call should restore the previous scissor rect
    const scissorCalls = (mockGL.scissor as ReturnType<typeof vi.fn>).mock.calls;
    const lastScissorCall = scissorCalls[scissorCalls.length - 1];
    expect(lastScissorCall).toEqual([10, 20, 300, 400]);
  });

  it('MED-01-D: restores previous viewport after rendering', () => {
    const { renderer, mockGL, tiles } = setupTiledRenderer();

    const prevViewport = new Int32Array([50, 60, 1024, 768]);
    (mockGL.getParameter as ReturnType<typeof vi.fn>).mockImplementation((pname: number) => {
      if (pname === mockGL.VIEWPORT) return prevViewport;
      if (pname === (mockGL as any).SCISSOR_BOX) return new Int32Array([0, 0, 800, 600]);
      return null;
    });

    renderer.renderTiledImages(tiles);

    // The last viewport call should restore the previous viewport
    const viewportCalls = (mockGL.viewport as ReturnType<typeof vi.fn>).mock.calls;
    const lastViewportCall = viewportCalls[viewportCalls.length - 1];
    expect(lastViewportCall).toEqual([50, 60, 1024, 768]);
  });
});

/**
 * MED-51 PR-1 Phase 4 — Renderer last-input-transfer accessor.
 *
 * `getLastInputTransferCodeForTest()` exposes the most recent
 * `u_inputTransfer` uniform value bound during a render call so that the
 * LUT output color-space cascade can be verified end-to-end without
 * spying on individual `setUniformInt` calls. The accessor is `@internal`
 * — test-only.
 */
describe('Renderer last-input-transfer accessor (MED-51)', () => {
  it('REN-LIN-002: renderImage with transferFunction "pq" sets INPUT_TRANSFER_PQ (code 2)', () => {
    const renderer = new Renderer();
    initRendererWithMockGL(renderer);
    renderer.resize(10, 10);

    const image = new IPImage({
      width: 10,
      height: 10,
      channels: 4,
      dataType: 'uint8',
      metadata: { transferFunction: 'pq' },
    });
    renderer.renderImage(image);

    expect(renderer.getLastInputTransferCodeForTest()).toBe(2);
  });

  it('REN-LIN-003: renderImage with transferFunction "linear" maps to INPUT_TRANSFER_SRGB (code 0, identity)', () => {
    const renderer = new Renderer();
    initRendererWithMockGL(renderer);
    renderer.resize(10, 10);

    const image = new IPImage({
      width: 10,
      height: 10,
      channels: 4,
      dataType: 'uint8',
      metadata: { transferFunction: 'linear' },
    });
    renderer.renderImage(image);

    // Linear is treated as identity by the shader's INPUT_TRANSFER_SRGB path.
    expect(renderer.getLastInputTransferCodeForTest()).toBe(0);
  });

  it('REN-LIN-004: with no transferFunction set, accessor returns the default (sRGB code 0)', () => {
    const renderer = new Renderer();
    // Pre-render: default initial value is sRGB (0).
    expect(renderer.getLastInputTransferCodeForTest()).toBe(0);

    initRendererWithMockGL(renderer);
    renderer.resize(10, 10);

    const image = new IPImage({
      width: 10,
      height: 10,
      channels: 4,
      dataType: 'uint8',
      // No metadata.transferFunction — falls through to default sRGB.
    });
    renderer.renderImage(image);

    expect(renderer.getLastInputTransferCodeForTest()).toBe(0);
  });

  it('REN-LIN-005: renderImage with transferFunction "hlg" sets INPUT_TRANSFER_HLG (code 1)', () => {
    const renderer = new Renderer();
    initRendererWithMockGL(renderer);
    renderer.resize(10, 10);

    const image = new IPImage({
      width: 10,
      height: 10,
      channels: 4,
      dataType: 'uint8',
      metadata: { transferFunction: 'hlg' },
    });
    renderer.renderImage(image);

    expect(renderer.getLastInputTransferCodeForTest()).toBe(1);
  });
});

describe('Renderer HDR output encoding contract', () => {
  let renderer: Renderer;

  beforeEach(() => {
    renderer = new Renderer();
  });

  function hdrImage(tf: 'pq' | 'hlg' = 'pq'): IPImage {
    const img = new IPImage({ width: 4, height: 4, channels: 4, dataType: 'float32' });
    img.metadata.transferFunction = tf;
    return img;
  }

  it('REN-ENC-001: SDR drawing buffer keeps the display-transfer encoding', () => {
    const gl = initRendererWithMockGL(renderer);
    renderer.renderImage(hdrImage());
    expect(renderer.getLastOutputEncodingCodeForTest()).toBe(0);
    expect(getLastUniform1i(gl, 'u_outputEncoding')).toBe(0);
  });

  it('REN-ENC-002: extended float16 buffer encodes extended sRGB', () => {
    initRendererWithMockGL(renderer, { supportP3: true, supportDrawingBufferStorage: true });
    renderer.setHDROutputMode(
      'extended',
      makeCaps({ displayHDR: true, webglP3: true, webglDrawingBufferStorage: true, canvasExtendedHDR: true }),
    );
    renderer.renderImage(hdrImage());
    expect(renderer.getLastOutputEncodingCodeForTest()).toBe(2);
  });

  it('REN-ENC-003: rec2100-hlg buffer encodes HLG, rec2100-pq encodes PQ', () => {
    initRendererWithMockGL(renderer, { supportHLG: true, supportPQ: true });
    const caps = makeCaps({ displayHDR: true, webglHLG: true, webglPQ: true });
    renderer.setHDROutputMode('hlg', caps);
    renderer.renderImage(hdrImage());
    expect(renderer.getLastOutputEncodingCodeForTest()).toBe(4);
    renderer.setHDROutputMode('pq', caps);
    renderer.renderImage(hdrImage());
    expect(renderer.getLastOutputEncodingCodeForTest()).toBe(3);
  });

  it('REN-ENC-004: float readback uses the requested encoding and restores the buffer encoding', () => {
    initRendererWithMockGL(renderer);
    const gl = renderer.getGL() as unknown as Record<string, unknown>;
    gl.getExtension = vi.fn(() => ({}));
    gl.readPixels = vi.fn();
    gl.getError = vi.fn(() => 0);
    gl.bindFramebuffer = vi.fn();
    gl.NO_ERROR = 0;
    const internals = renderer as unknown as { ensureHDRFBO: () => void; hdrFBO: unknown };
    internals.ensureHDRFBO = vi.fn(() => {
      internals.hdrFBO = {};
    });

    renderer.renderImageToFloat(hdrImage(), 4, 4, 2);
    expect(renderer.getLastOutputEncodingCodeForTest()).toBe(2);
    renderer.renderImageToFloat(hdrImage(), 4, 4);
    expect(renderer.getLastOutputEncodingCodeForTest()).toBe(1); // linear by default

    // Back on the (SDR) drawing buffer
    renderer.renderImage(hdrImage());
    expect(renderer.getLastOutputEncodingCodeForTest()).toBe(0);
  });

  it('REN-ENC-005: output color space follows the drawing buffer, not the display gamut', () => {
    initRendererWithMockGL(renderer);
    expect(renderer.getOutputColorSpace()).toBe('srgb');

    const p3 = new Renderer();
    initRendererWithMockGL(p3, { supportP3: true });
    p3.setHDROutputMode('sdr', makeCaps({ webglP3: true }));
    (p3.getGL() as unknown as { drawingBufferColorSpace: string }).drawingBufferColorSpace = 'display-p3';
    expect(p3.getOutputColorSpace()).toBe('display-p3');

    const hlg = new Renderer();
    initRendererWithMockGL(hlg, { supportHLG: true });
    hlg.setHDROutputMode('hlg', makeCaps({ displayHDR: true, webglHLG: true }));
    expect(hlg.getOutputColorSpace()).toBe('rec2020');
  });

  it('REN-ENC-006: HDR VideoFrames upload raw signal values (no browser color conversion)', () => {
    const gl = initRendererWithMockGL(renderer, { supportHLG: true });
    const img = hdrImage('pq');
    img.managedVideoFrame = { frame: { close: vi.fn() }, release: vi.fn() } as unknown as IPImage['managedVideoFrame'];
    (renderer as unknown as { updateTexture: (i: IPImage) => void }).updateTexture(img);

    const calls = (gl.pixelStorei as ReturnType<typeof vi.fn>).mock.calls;
    expect(calls[0]).toEqual([gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE]);
    // Restored for every other upload path
    expect(calls[calls.length - 1]).toEqual([gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.BROWSER_DEFAULT_WEBGL]);
  });

  it('REN-ENC-007: resized VideoFrames labelled sRGB-curve decode with the sRGB EOTF', () => {
    initRendererWithMockGL(renderer, { supportHLG: true });
    const img = new IPImage({ width: 4, height: 4, channels: 4, dataType: 'float32' });
    img.metadata.transferFunction = 'srgb';
    img.metadata.colorPrimaries = 'p3';
    img.managedVideoFrame = { frame: { close: vi.fn() }, release: vi.fn() } as unknown as IPImage['managedVideoFrame'];
    renderer.renderImage(img);
    expect(renderer.getLastInputTransferCodeForTest()).toBe(5);
  });

  it('REN-ENC-008: switching the output mode (HLG to PQ) asks for a redraw of a still image', () => {
    initRendererWithMockGL(renderer, { supportHLG: true, supportPQ: true });
    const caps = makeCaps({ displayHDR: true, webglHLG: true, webglPQ: true });
    renderer.setHDROutputMode('hlg', caps);
    renderer.renderImage(hdrImage());
    expect(renderer.hasPendingStateChanges()).toBe(false);

    // No shader state changes between HLG and PQ, but the frame is encoded for HLG.
    renderer.setHDROutputMode('pq', caps);
    expect(renderer.hasPendingStateChanges()).toBe(true);
    renderer.renderImage(hdrImage());
    expect(renderer.hasPendingStateChanges()).toBe(false);

    // Re-selecting the same mode is not a change.
    renderer.setHDROutputMode('pq', caps);
    expect(renderer.hasPendingStateChanges()).toBe(false);
  });

  it('REN-ENC-009: a new headroom asks for a redraw; the same headroom does not', () => {
    initRendererWithMockGL(renderer);
    renderer.renderImage(hdrImage());
    renderer.setHDRHeadroom(1);
    expect(renderer.hasPendingStateChanges()).toBe(false);
    renderer.setHDRHeadroom(600 / 203);
    expect(renderer.hasPendingStateChanges()).toBe(true);
    renderer.renderImage(hdrImage());
    renderer.setHDRHeadroom(600 / 203);
    expect(renderer.hasPendingStateChanges()).toBe(false);
  });

  it('REN-ENC-010: a rotation or a flip asks for a redraw of a still image', () => {
    initRendererWithMockGL(renderer);
    renderer.renderImage(hdrImage());
    for (const [rotation, flipH, flipV] of [
      [90, false, false],
      [90, true, false],
      [90, true, true],
    ] as const) {
      renderer.setUserTransform(rotation, flipH, flipV);
      expect(renderer.hasPendingStateChanges()).toBe(true);
      renderer.renderImage(hdrImage());
      renderer.setUserTransform(rotation, flipH, flipV);
      expect(renderer.hasPendingStateChanges()).toBe(false);
    }
  });
});
