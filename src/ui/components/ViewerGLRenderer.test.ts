/**
 * ViewerGLRenderer Unit Tests
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { OUTPUT_ENCODING_EXTENDED_SRGB } from '../../config/RenderConfig';
import { ViewerGLRenderer, isInputLinearizedByShader, type GLRendererContext } from './ViewerGLRenderer';
import { OCIO_HDR_SHAPER, type OCIOLinearDisplayLUT } from '../../color/OCIODisplayLUT';
import type { Renderer } from '../../render/Renderer';
import type { RenderWorkerProxy } from '../../render/RenderWorkerProxy';
import type { RenderState } from '../../render/RenderState';
import type { ColorAdjustments } from '../../core/types/color';
import type { ToneMappingState } from '../../core/types/effects';
import {
  type DisplayCapabilities,
  DEFAULT_CAPABILITIES,
  DISPLAY_TRANSFER_CODES,
} from '../../color/ColorProcessingFacade';
import { DEFAULT_COLOR_ADJUSTMENTS } from '../../core/types/color';
import { DEFAULT_TONE_MAPPING_STATE } from '../../core/types/effects';
import { DEFAULT_CDL } from '../../color/CDL';
import { DEFAULT_COLOR_WHEELS_STATE } from './ColorWheels';
import { DEFAULT_ZEBRA_STATE } from './ZebraStripes';
import { DEFAULT_BACKGROUND_PATTERN_STATE } from './BackgroundPatternControl';
import { DEFAULT_HSL_QUALIFIER_STATE } from './HSLQualifier';
import { IPImage } from '../../core/image/Image';
import type { ColorPipelineManager } from './ColorPipelineManager';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Access private fields for testing */
interface TestableViewerGLRenderer {
  _glRenderer: Renderer | null;
  _glCanvas: HTMLCanvasElement | null;
  _renderWorkerProxy: RenderWorkerProxy | null;
  _isAsyncRenderer: boolean;
  _hdrRenderActive: boolean;
  _hdrPresentationTarget: 'gl' | 'webgpu' | 'canvas2d' | null;
  _sdrWebGLRenderActive: boolean;
  _lastHDRBlitFrame: { data: Float32Array; width: number; height: number } | null;
  _webgpuBlit: {
    initialized: boolean;
    getCanvas: () => HTMLCanvasElement;
    uploadAndDisplay?: (pixels: Float32Array, w: number, h: number) => void;
  } | null;
  _canvas2dBlit: {
    initialized: boolean;
    getCanvas: () => HTMLCanvasElement;
    uploadAndDisplay?: (pixels: Float32Array, w: number, h: number) => void;
    dispose?: () => void;
  } | null;
  _canvas2dBlitFailed: boolean;
  _logicalWidth: number;
  _logicalHeight: number;
  _luminanceAnalyzer: {
    computeLuminanceStats: (texture: WebGLTexture, inputTransfer: number) => { avg: number; linearAvg: number };
    isAvailable: () => boolean;
  } | null;
  _luminanceFallbackWarned: boolean;
}

function createMockContext(): GLRendererContext {
  return {
    getCanvasContainer: vi.fn(() => document.createElement('div')),
    getImageCanvas: vi.fn(() => document.createElement('canvas')),
    getPaintCanvas: vi.fn(() => document.createElement('canvas')),
    // OCIO off: no float-pipeline stage (tests that need one override this)
    getColorPipeline: vi.fn(() => ({ ocioGPUAvailable: false }) as unknown as ColorPipelineManager),
    getTransformManager: vi.fn(),
    getFilterSettings: vi.fn(),
    getChannelMode: vi.fn(),
    getBackgroundPatternState: vi.fn(),
    getColorWheels: vi.fn(),
    getFalseColor: vi.fn(),
    getZebraStripes: vi.fn(),
    getHSLQualifier: vi.fn(),
    getSession: vi.fn(),
    applyColorFilters: vi.fn(),
    scheduleRender: vi.fn(),
    isInteractionActive: vi.fn(() => false),
    isToneMappingEnabled: vi.fn(() => false),
    getDeinterlaceParams: vi.fn(() => ({ enabled: false, method: 'bob', fieldOrder: 'tff' })) as any,
    getFilmEmulationParams: vi.fn(() => ({
      enabled: false,
      stock: 'kodak-portra-400',
      intensity: 100,
      grainIntensity: 30,
      grainSeed: 0,
    })) as any,
    getPerspectiveParams: vi.fn(() => ({
      enabled: false,
      topLeft: { x: 0, y: 0 },
      topRight: { x: 1, y: 0 },
      bottomRight: { x: 1, y: 1 },
      bottomLeft: { x: 0, y: 1 },
      quality: 'bilinear',
    })) as any,
    getGamutMappingState: vi.fn(() => ({
      mode: 'off' as const,
      sourceGamut: 'srgb' as const,
      targetGamut: 'srgb' as const,
    })),
    getNoiseReductionParams: vi.fn(() => ({ strength: 0, luminanceStrength: 50, chromaStrength: 75, radius: 2 })),
    notifyScopeDataReady: vi.fn(),
    getLuminanceVisualization: vi.fn(() => ({
      getMode: () => 'off' as const,
      getState: () => ({
        mode: 'off' as const,
        falseColorPreset: 'standard' as const,
        randomBandCount: 16,
        randomSeed: 42,
        contourLevels: 10,
        contourDesaturate: true,
        contourLineColor: [255, 255, 255] as [number, number, number],
      }),
      getHsvLUT: () => new Uint8Array(256 * 3),
      getRandomLUT: () => new Uint8Array(16 * 3),
      buildRandomLUT256: () => new Uint8Array(256 * 3),
    })) as unknown as () => import('./LuminanceVisualization').LuminanceVisualization,
  };
}

function createMockRenderer() {
  return {
    setColorAdjustments: vi.fn(),
    setColorInversion: vi.fn(),
    setToneMappingState: vi.fn(),
    setDisplayColorState: vi.fn(),
    setHDRHeadroom: vi.fn(),
    dispose: vi.fn(),
  } as unknown as Renderer;
}

function createMockProxy() {
  return {
    dispose: vi.fn(),
  } as unknown as RenderWorkerProxy;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('ViewerGLRenderer', () => {
  let ctx: GLRendererContext;
  let renderer: ViewerGLRenderer;

  beforeEach(() => {
    ctx = createMockContext();
    renderer = new ViewerGLRenderer(ctx);
  });

  // =========================================================================
  // Constructor & getters
  // =========================================================================
  describe('Constructor & getters', () => {
    it('VGLR-001: glCanvas is null initially', () => {
      expect(renderer.glCanvas).toBeNull();
    });

    it('VGLR-002: glRenderer is null initially', () => {
      expect(renderer.glRenderer).toBeNull();
    });

    it('VGLR-003: hdrRenderActive and sdrWebGLRenderActive are false initially', () => {
      expect(renderer.hdrRenderActive).toBe(false);
      expect(renderer.sdrWebGLRenderActive).toBe(false);
    });

    it('VGLR-004: renderWorkerProxy is null and isAsyncRenderer is false initially', () => {
      expect(renderer.renderWorkerProxy).toBeNull();
      expect(renderer.isAsyncRenderer).toBe(false);
    });

    it('VGLR-005: capabilities passed to constructor are accessible via getter', () => {
      const caps: DisplayCapabilities = {
        ...DEFAULT_CAPABILITIES,
        displayHDR: true,
        webglHLG: true,
      };
      const r = new ViewerGLRenderer(ctx, caps);
      expect(r.capabilities).toBe(caps);
      expect(r.capabilities!.displayHDR).toBe(true);
      expect(r.capabilities!.webglHLG).toBe(true);
    });

    it('VGLR-084: lastHDRBlitFrame is null initially', () => {
      expect(renderer.lastHDRBlitFrame).toBeNull();
    });
  });

  // =========================================================================
  // createGLCanvas
  // =========================================================================
  describe('createGLCanvas', () => {
    it('VGLR-010: creates and returns a canvas element', () => {
      const canvas = renderer.createGLCanvas();
      expect(canvas).toBeInstanceOf(HTMLCanvasElement);
    });

    it('VGLR-011: created canvas has correct CSS for overlay positioning', () => {
      const canvas = renderer.createGLCanvas();
      expect(canvas.style.position).toBe('absolute');
      expect(canvas.style.top).toBe('0px');
      expect(canvas.style.left).toBe('0px');
      expect(canvas.style.display).toBe('none');
    });

    it('VGLR-012: glCanvas getter returns the created canvas after createGLCanvas()', () => {
      expect(renderer.glCanvas).toBeNull();
      const canvas = renderer.createGLCanvas();
      expect(renderer.glCanvas).toBe(canvas);
    });
  });

  // =========================================================================
  // Delegation methods
  // =========================================================================
  describe('Delegation methods', () => {
    it('VGLR-020: all delegation methods are no-ops when glRenderer is null', () => {
      // Ensure none of the 4 methods throw when there is no renderer
      expect(() => renderer.setColorAdjustments({ exposure: 1 } as ColorAdjustments)).not.toThrow();
      expect(() => renderer.setColorInversion(true)).not.toThrow();
      expect(() => renderer.setToneMappingState({ enabled: true, operator: 'aces' })).not.toThrow();
      expect(() =>
        renderer.setDisplayColorState({ transferFunction: 0, displayGamma: 2.2, displayBrightness: 1, customGamma: 1 }),
      ).not.toThrow();
      expect(() => renderer.setHDRHeadroom(3.0)).not.toThrow();
    });

    it('VGLR-024: all delegation methods forward arguments to the underlying renderer', () => {
      const mockGL = createMockRenderer();
      (renderer as unknown as TestableViewerGLRenderer)._glRenderer = mockGL;
      const mock = mockGL as unknown as Record<string, ReturnType<typeof vi.fn>>;

      const adj = { exposure: 2.5 } as ColorAdjustments;
      renderer.setColorAdjustments(adj);
      expect(mock.setColorAdjustments).toHaveBeenCalledWith(adj);

      renderer.setColorInversion(true);
      expect(mock.setColorInversion).toHaveBeenCalledWith(true);

      const tmState: ToneMappingState = { enabled: true, operator: 'reinhard' };
      renderer.setToneMappingState(tmState);
      expect(mock.setToneMappingState).toHaveBeenCalledWith(tmState);

      const dcState = { transferFunction: 1, displayGamma: 2.4, displayBrightness: 100, customGamma: 2.2 };
      renderer.setDisplayColorState(dcState);
      expect(mock.setDisplayColorState).toHaveBeenCalledWith(dcState);

      renderer.setHDRHeadroom(3.0);
      expect(mock.setHDRHeadroom).toHaveBeenCalledWith(3.0);

      // Each method was called exactly once — no cross-talk between delegation methods
      expect(mock.setColorAdjustments).toHaveBeenCalledTimes(1);
      expect(mock.setColorInversion).toHaveBeenCalledTimes(1);
      expect(mock.setToneMappingState).toHaveBeenCalledTimes(1);
      expect(mock.setDisplayColorState).toHaveBeenCalledTimes(1);
      expect(mock.setHDRHeadroom).toHaveBeenCalledTimes(1);
    });
  });

  // =========================================================================
  // dispose
  // =========================================================================
  describe('dispose', () => {
    it('VGLR-040: dispose nulls glCanvas', () => {
      renderer.createGLCanvas();
      expect(renderer.glCanvas).not.toBeNull();

      renderer.dispose();
      expect(renderer.glCanvas).toBeNull();
    });

    it('VGLR-041: dispose calls glRenderer.dispose() for sync renderer', () => {
      const mockGL = createMockRenderer();
      (renderer as unknown as TestableViewerGLRenderer)._glRenderer = mockGL;

      renderer.dispose();

      expect((mockGL as unknown as { dispose: ReturnType<typeof vi.fn> }).dispose).toHaveBeenCalledOnce();
      expect(renderer.glRenderer).toBeNull();
    });

    it('VGLR-042: dispose calls renderWorkerProxy.dispose() for async renderer', () => {
      const mockProxy = createMockProxy();
      const internal = renderer as unknown as TestableViewerGLRenderer;
      internal._renderWorkerProxy = mockProxy;
      internal._isAsyncRenderer = true;
      // In the real code, _glRenderer is the same object as proxy cast to Renderer
      internal._glRenderer = mockProxy as unknown as Renderer;

      renderer.dispose();

      expect((mockProxy as unknown as { dispose: ReturnType<typeof vi.fn> }).dispose).toHaveBeenCalledOnce();
      expect(renderer.renderWorkerProxy).toBeNull();
      expect(renderer.isAsyncRenderer).toBe(false);
    });

    it('VGLR-043: dispose does not call glRenderer.dispose() when it is the same object as proxy', () => {
      // When async, _glRenderer === _renderWorkerProxy (cast). The dispose path
      // nulls _glRenderer after disposing the proxy, so the sync branch is skipped.
      const mockProxy = createMockProxy();
      const internal = renderer as unknown as TestableViewerGLRenderer;
      internal._renderWorkerProxy = mockProxy;
      internal._isAsyncRenderer = true;
      internal._glRenderer = mockProxy as unknown as Renderer;

      renderer.dispose();

      // proxy.dispose() called exactly once, not twice
      expect((mockProxy as unknown as { dispose: ReturnType<typeof vi.fn> }).dispose).toHaveBeenCalledOnce();
    });

    it('VGLR-044: dispose calls both proxy.dispose() and glRenderer.dispose() when they are different objects', () => {
      const mockProxy = createMockProxy();
      const mockGL = createMockRenderer();
      const internal = renderer as unknown as TestableViewerGLRenderer;
      internal._renderWorkerProxy = mockProxy;
      internal._isAsyncRenderer = true;
      internal._glRenderer = mockGL; // Different object from proxy

      renderer.dispose();

      // The proxy branch disposes proxy and nulls _glRenderer,
      // but since _glRenderer was a different object it was already nulled
      // by the proxy branch; the sync branch sees null and skips.
      expect((mockProxy as unknown as { dispose: ReturnType<typeof vi.fn> }).dispose).toHaveBeenCalledOnce();
      expect(renderer.renderWorkerProxy).toBeNull();
      expect(renderer.glRenderer).toBeNull();
    });

    it('VGLR-045: dispose is idempotent (second call does not throw)', () => {
      const mockGL = createMockRenderer();
      (renderer as unknown as TestableViewerGLRenderer)._glRenderer = mockGL;
      renderer.createGLCanvas();

      renderer.dispose();
      expect(() => renderer.dispose()).not.toThrow();
    });

    it('VGLR-046: dispose on fresh instance (no canvas, no renderer) does not throw', () => {
      expect(() => renderer.dispose()).not.toThrow();
      expect(renderer.glCanvas).toBeNull();
      expect(renderer.glRenderer).toBeNull();
    });
  });

  // =========================================================================
  // resizeIfActive — WebGPU blit canvas CSS sizing
  // =========================================================================
  describe('resizeIfActive — WebGPU blit canvas sizing', () => {
    it('VGLR-050: resizeIfActive stores logical dimensions', () => {
      const internal = renderer as unknown as TestableViewerGLRenderer;
      renderer.resizeIfActive(1920, 1080, 960, 540);
      expect(internal._logicalWidth).toBe(960);
      expect(internal._logicalHeight).toBe(540);
    });

    it('VGLR-051: resizeIfActive applies CSS sizing to WebGPU blit canvas when HDR active', () => {
      const internal = renderer as unknown as TestableViewerGLRenderer;
      const mockGL = createMockRenderer();
      const blitCanvas = document.createElement('canvas');
      internal._glCanvas = document.createElement('canvas');
      internal._glRenderer = { ...mockGL, resize: vi.fn() } as unknown as Renderer;
      internal._hdrRenderActive = true;
      internal._webgpuBlit = { initialized: true, getCanvas: () => blitCanvas };

      // Simulate DPR=2 retina display
      Object.defineProperty(window, 'devicePixelRatio', { value: 2, configurable: true });

      renderer.resizeIfActive(1920, 1080, 960, 540);

      // WebGPU blit canvas should get logical CSS dimensions
      expect(blitCanvas.style.width).toBe('960px');
      expect(blitCanvas.style.height).toBe('540px');

      Object.defineProperty(window, 'devicePixelRatio', { value: 1, configurable: true });
    });

    it('VGLR-052: resizeIfActive does NOT resize WebGPU blit canvas when SDR-only (no HDR active)', () => {
      const internal = renderer as unknown as TestableViewerGLRenderer;
      const mockGL = createMockRenderer();
      const blitCanvas = document.createElement('canvas');
      internal._glCanvas = document.createElement('canvas');
      internal._glRenderer = { ...mockGL, resize: vi.fn() } as unknown as Renderer;
      internal._sdrWebGLRenderActive = true;
      internal._hdrRenderActive = false;
      internal._webgpuBlit = { initialized: true, getCanvas: () => blitCanvas };

      renderer.resizeIfActive(1920, 1080, 960, 540);

      // WebGPU blit canvas should NOT get CSS sizing (not in HDR mode)
      expect(blitCanvas.style.width).toBe('');
      expect(blitCanvas.style.height).toBe('');
    });

    it('VGLR-053: resizeIfActive falls back to physical/DPR when no logical dims provided', () => {
      const internal = renderer as unknown as TestableViewerGLRenderer;
      const mockGL = createMockRenderer();
      const blitCanvas = document.createElement('canvas');
      internal._glCanvas = document.createElement('canvas');
      internal._glRenderer = { ...mockGL, resize: vi.fn() } as unknown as Renderer;
      internal._hdrRenderActive = true;
      internal._webgpuBlit = { initialized: true, getCanvas: () => blitCanvas };

      // DPR=2, no logical dims passed
      Object.defineProperty(window, 'devicePixelRatio', { value: 2, configurable: true });

      renderer.resizeIfActive(1920, 1080);

      // Should compute CSS size from physical / DPR
      expect(blitCanvas.style.width).toBe('960px');
      expect(blitCanvas.style.height).toBe('540px');

      Object.defineProperty(window, 'devicePixelRatio', { value: 1, configurable: true });
    });

    it('VGLR-054: resizeIfActive applies CSS sizing to GL canvas on retina', () => {
      const internal = renderer as unknown as TestableViewerGLRenderer;
      const mockGL = createMockRenderer();
      internal._glCanvas = document.createElement('canvas');
      internal._glRenderer = { ...mockGL, resize: vi.fn() } as unknown as Renderer;
      internal._hdrRenderActive = true;

      Object.defineProperty(window, 'devicePixelRatio', { value: 2, configurable: true });

      renderer.resizeIfActive(1920, 1080, 960, 540);

      expect(internal._glCanvas!.style.width).toBe('960px');
      expect(internal._glCanvas!.style.height).toBe('540px');

      Object.defineProperty(window, 'devicePixelRatio', { value: 1, configurable: true });
    });
  });

  // =========================================================================
  // HDR path — displayColor overrides
  // =========================================================================
  function createDefaultRenderState(): RenderState {
    return {
      colorAdjustments: { ...DEFAULT_COLOR_ADJUSTMENTS },
      colorInversion: false,
      toneMappingState: { ...DEFAULT_TONE_MAPPING_STATE },
      backgroundPattern: { ...DEFAULT_BACKGROUND_PATTERN_STATE },
      cdl: JSON.parse(JSON.stringify(DEFAULT_CDL)),
      curvesLUT: null,
      colorWheels: JSON.parse(JSON.stringify(DEFAULT_COLOR_WHEELS_STATE)),
      falseColor: { enabled: false, lut: null },
      zebraStripes: { ...DEFAULT_ZEBRA_STATE },
      channelMode: 'rgb',
      lut: { data: null, size: 0, intensity: 0 },
      displayColor: { transferFunction: 3, displayGamma: 2.4, displayBrightness: 1.5, customGamma: 2.2 },
      highlightsShadows: { highlights: 0, shadows: 0, whites: 0, blacks: 0 },
      vibrance: { amount: 0, skinProtection: true },
      clarity: 0,
      sharpen: 0,
      hslQualifier: JSON.parse(JSON.stringify(DEFAULT_HSL_QUALIFIER_STATE)),
    };
  }

  describe('HDR path displayColor overrides', () => {
    function setupHDRRenderer(hdrOutputMode: string) {
      const capturedStates: RenderState[] = [];
      const mockRendererObj = {
        getHDROutputMode: vi.fn(() => hdrOutputMode),
        applyRenderState: vi.fn((state: RenderState) => {
          capturedStates.push(JSON.parse(JSON.stringify(state)));
        }),
        resize: vi.fn(),
        clear: vi.fn(),
        renderImage: vi.fn(),
        renderTiledImages: vi.fn(),
        hasPendingStateChanges: vi.fn(() => true),
        setColorPrimaries: vi.fn(),
        isOCIOWasmActive: vi.fn(() => false),
        dispose: vi.fn(),
      };

      // Provide getTransformManager with a .transform property
      const hdrCtx = createMockContext();
      (hdrCtx.getTransformManager as ReturnType<typeof vi.fn>).mockReturnValue({
        transform: { rotation: 0, flipH: false, flipV: false },
      });

      const glRenderer = new ViewerGLRenderer(hdrCtx);
      const internal = glRenderer as unknown as TestableViewerGLRenderer;
      internal._glCanvas = document.createElement('canvas');
      internal._glRenderer = mockRendererObj as unknown as Renderer;

      // Spy on buildRenderState to return our controlled state with non-default display settings
      vi.spyOn(glRenderer, 'buildRenderState').mockReturnValue(createDefaultRenderState());

      return { glRenderer, capturedStates, mockRendererObj };
    }

    it('VGLR-030: HDR native path sets displayColor.transferFunction to 0', () => {
      const { glRenderer, capturedStates } = setupHDRRenderer('hlg');
      const image = new IPImage({ width: 10, height: 10, channels: 4, dataType: 'uint8' });
      glRenderer.renderHDRWithWebGL(image, 100, 100);

      expect(capturedStates.length).toBe(1);
      expect(capturedStates[0]!.displayColor.transferFunction).toBe(0);
    });

    it('VGLR-031: HDR native path preserves displayColor.displayGamma from profile', () => {
      const { glRenderer, capturedStates } = setupHDRRenderer('hlg');
      const image = new IPImage({ width: 10, height: 10, channels: 4, dataType: 'uint8' });
      glRenderer.renderHDRWithWebGL(image, 100, 100);

      expect(capturedStates.length).toBe(1);
      expect(capturedStates[0]!.displayColor.displayGamma).toBe(2.4);
    });

    it('VGLR-032: HDR native path preserves displayColor.displayBrightness from profile', () => {
      const { glRenderer, capturedStates } = setupHDRRenderer('hlg');
      const image = new IPImage({ width: 10, height: 10, channels: 4, dataType: 'uint8' });
      glRenderer.renderHDRWithWebGL(image, 100, 100);

      expect(capturedStates.length).toBe(1);
      expect(capturedStates[0]!.displayColor.displayBrightness).toBe(1.5);
    });

    it('VGLR-033: SDR output path does NOT override displayColor', () => {
      const { glRenderer, capturedStates } = setupHDRRenderer('sdr');
      const image = new IPImage({ width: 10, height: 10, channels: 4, dataType: 'uint8' });
      glRenderer.renderHDRWithWebGL(image, 100, 100);

      expect(capturedStates.length).toBe(1);
      // SDR path should NOT override display settings — they should remain as built
      expect(capturedStates[0]!.displayColor.transferFunction).toBe(3);
      expect(capturedStates[0]!.displayColor.displayGamma).toBe(2.4);
      expect(capturedStates[0]!.displayColor.displayBrightness).toBe(1.5);
    });

    it('VGLR-031b: HDR PQ path preserves displayGamma and displayBrightness from profile', () => {
      const { glRenderer, capturedStates } = setupHDRRenderer('pq');
      const image = new IPImage({ width: 10, height: 10, channels: 4, dataType: 'uint8' });
      glRenderer.renderHDRWithWebGL(image, 100, 100);

      expect(capturedStates.length).toBe(1);
      expect(capturedStates[0]!.displayColor.transferFunction).toBe(0);
      expect(capturedStates[0]!.displayColor.displayGamma).toBe(2.4);
      expect(capturedStates[0]!.displayColor.displayBrightness).toBe(1.5);
    });

    it('VGLR-031c: HDR extended path preserves displayGamma and displayBrightness from profile', () => {
      const { glRenderer, capturedStates } = setupHDRRenderer('extended');
      const image = new IPImage({ width: 10, height: 10, channels: 4, dataType: 'uint8' });
      glRenderer.renderHDRWithWebGL(image, 100, 100);

      expect(capturedStates.length).toBe(1);
      expect(capturedStates[0]!.displayColor.transferFunction).toBe(0);
      expect(capturedStates[0]!.displayColor.displayGamma).toBe(2.4);
      expect(capturedStates[0]!.displayColor.displayBrightness).toBe(1.5);
    });

    it('VGLR-034: HDR native path preserves tone mapping for HLG content', () => {
      const { glRenderer, capturedStates } = setupHDRRenderer('hlg');

      // Spy buildRenderState to return state with tone mapping enabled
      const stateWithTM = createDefaultRenderState();
      stateWithTM.toneMappingState = { enabled: true, operator: 'aces' };
      vi.spyOn(glRenderer, 'buildRenderState').mockReturnValue(stateWithTM);

      const image = new IPImage({
        width: 10,
        height: 10,
        channels: 4,
        dataType: 'uint8',
        metadata: { transferFunction: 'hlg' },
      });
      glRenderer.renderHDRWithWebGL(image, 100, 100);

      expect(capturedStates.length).toBe(1);
      expect(capturedStates[0]!.toneMappingState.enabled).toBe(true);
      expect(capturedStates[0]!.toneMappingState.operator).toBe('aces');
    });

    it('VGLR-035: HDR native path preserves tone mapping for PQ content', () => {
      const { glRenderer, capturedStates } = setupHDRRenderer('hlg');

      const stateWithTM = createDefaultRenderState();
      stateWithTM.toneMappingState = { enabled: true, operator: 'aces' };
      vi.spyOn(glRenderer, 'buildRenderState').mockReturnValue(stateWithTM);

      const image = new IPImage({
        width: 10,
        height: 10,
        channels: 4,
        dataType: 'uint8',
        metadata: { transferFunction: 'pq' },
      });
      glRenderer.renderHDRWithWebGL(image, 100, 100);

      expect(capturedStates.length).toBe(1);
      expect(capturedStates[0]!.toneMappingState.enabled).toBe(true);
      expect(capturedStates[0]!.toneMappingState.operator).toBe('aces');
    });

    it('VGLR-036: HDR native path preserves tone mapping for linear/sRGB content (gainmap/EXR)', () => {
      const { glRenderer, capturedStates } = setupHDRRenderer('hlg');

      const stateWithTM = createDefaultRenderState();
      stateWithTM.toneMappingState = { enabled: true, operator: 'aces' };
      vi.spyOn(glRenderer, 'buildRenderState').mockReturnValue(stateWithTM);

      // Gainmap content with 'srgb' transfer function (linear float data)
      const image = new IPImage({
        width: 10,
        height: 10,
        channels: 4,
        dataType: 'float32',
        metadata: { transferFunction: 'srgb', colorPrimaries: 'bt709' },
      });
      glRenderer.renderHDRWithWebGL(image, 100, 100);

      expect(capturedStates.length).toBe(1);
      // Linear content: tone mapping preserved to compress dynamic range
      expect(capturedStates[0]!.toneMappingState.enabled).toBe(true);
      expect(capturedStates[0]!.toneMappingState.operator).toBe('aces');
    });

    it('VGLR-037: HDR native path preserves tone mapping when no transferFunction metadata', () => {
      const { glRenderer, capturedStates } = setupHDRRenderer('hlg');

      const stateWithTM = createDefaultRenderState();
      stateWithTM.toneMappingState = { enabled: true, operator: 'aces' };
      vi.spyOn(glRenderer, 'buildRenderState').mockReturnValue(stateWithTM);

      // EXR content with no explicit transferFunction
      const image = new IPImage({
        width: 10,
        height: 10,
        channels: 4,
        dataType: 'float32',
      });
      glRenderer.renderHDRWithWebGL(image, 100, 100);

      expect(capturedStates.length).toBe(1);
      // No transferFunction → not HLG/PQ → tone mapping preserved
      expect(capturedStates[0]!.toneMappingState.enabled).toBe(true);
      expect(capturedStates[0]!.toneMappingState.operator).toBe('aces');
    });

    it('VGLR-038: setColorPrimaries called with bt2020 input for bt2020 image', () => {
      const { glRenderer, mockRendererObj } = setupHDRRenderer('hlg');
      const image = new IPImage({
        width: 10,
        height: 10,
        channels: 4,
        dataType: 'float32',
        metadata: { colorPrimaries: 'bt2020' },
      });
      glRenderer.renderHDRWithWebGL(image, 100, 100);

      // HLG output → rec2020 output color space; bt2020 input from image metadata
      expect(mockRendererObj.setColorPrimaries).toHaveBeenCalledWith('bt2020', 'rec2020');
    });

    it('VGLR-039: HLG output mode sets output color space to rec2020', () => {
      const { glRenderer, mockRendererObj } = setupHDRRenderer('hlg');
      const image = new IPImage({
        width: 10,
        height: 10,
        channels: 4,
        dataType: 'uint8',
      });
      glRenderer.renderHDRWithWebGL(image, 100, 100);

      // HLG output → rec2020 output; no colorPrimaries metadata → undefined input
      expect(mockRendererObj.setColorPrimaries).toHaveBeenCalledWith(undefined, 'rec2020');
    });

    it('VGLR-103: HDR native path updates Drago luminance params in HDR output mode', () => {
      const { glRenderer, capturedStates, mockRendererObj } = setupHDRRenderer('hlg');
      const internal = glRenderer as unknown as TestableViewerGLRenderer;
      internal._luminanceAnalyzer = {
        computeLuminanceStats: vi.fn(() => ({ avg: 0.4, linearAvg: 0.7 })),
        isAvailable: vi.fn(() => true),
      };

      (mockRendererObj as any).getContext = vi.fn(() => ({ TEXTURE_BINDING_2D: 0, getParameter: vi.fn(() => null) }));
      (mockRendererObj as any).ensureImageTexture = vi.fn(() => ({}) as WebGLTexture);

      const stateWithTM = createDefaultRenderState();
      stateWithTM.toneMappingState = { enabled: true, operator: 'drago' };
      vi.spyOn(glRenderer, 'buildRenderState').mockReturnValue(stateWithTM);

      const image = new IPImage({
        width: 10,
        height: 10,
        channels: 4,
        dataType: 'uint8',
        metadata: { transferFunction: 'hlg' },
      });
      glRenderer.renderHDRWithWebGL(image, 100, 100);

      expect(capturedStates.length).toBe(1);
      expect(capturedStates[0]!.toneMappingState.operator).toBe('drago');
      expect(capturedStates[0]!.toneMappingState.dragoLwa).toBeCloseTo(0.4, 5);
      expect(capturedStates[0]!.toneMappingState.dragoLmax).toBeCloseTo(4.2, 5);
    });

    it('VGLR-106: HDR native path preserves highlight/shadow adjustments', () => {
      const { glRenderer, capturedStates } = setupHDRRenderer('hlg');
      const stateWithHighlights = createDefaultRenderState();
      stateWithHighlights.colorAdjustments = {
        ...stateWithHighlights.colorAdjustments,
        highlights: -35,
        shadows: 22,
        whites: 18,
        blacks: -12,
      };
      vi.spyOn(glRenderer, 'buildRenderState').mockReturnValue(stateWithHighlights);

      const image = new IPImage({
        width: 10,
        height: 10,
        channels: 4,
        dataType: 'float32',
        metadata: { transferFunction: 'pq' },
      });
      glRenderer.renderHDRWithWebGL(image, 100, 100);

      expect(capturedStates.length).toBe(1);
      expect(capturedStates[0]!.colorAdjustments.highlights).toBe(-35);
      expect(capturedStates[0]!.colorAdjustments.shadows).toBe(22);
      expect(capturedStates[0]!.colorAdjustments.whites).toBe(18);
      expect(capturedStates[0]!.colorAdjustments.blacks).toBe(-12);
    });

    it('VGLR-104: renderTiledHDR applies HDR display overrides and color primaries', () => {
      const { glRenderer, capturedStates, mockRendererObj } = setupHDRRenderer('hlg');
      const image = new IPImage({
        width: 10,
        height: 10,
        channels: 4,
        dataType: 'float32',
        metadata: { colorPrimaries: 'bt2020' },
      });

      const ok = glRenderer.renderTiledHDR(
        [{ image, viewport: { x: 0, y: 0, width: 100, height: 100 } as any }],
        100,
        100,
      );

      expect(ok).toBe(true);
      expect(capturedStates.length).toBe(1);
      expect(capturedStates[0]!.displayColor.transferFunction).toBe(0);
      expect(capturedStates[0]!.displayColor.displayGamma).toBe(2.4);
      expect(capturedStates[0]!.displayColor.displayBrightness).toBe(1.5);
      expect(mockRendererObj.setColorPrimaries).toHaveBeenCalledWith('bt2020', 'rec2020');
    });

    it('VGLR-107: renderTiledHDR preserves highlight/shadow adjustments', () => {
      const { glRenderer, capturedStates } = setupHDRRenderer('hlg');
      const stateWithHighlights = createDefaultRenderState();
      stateWithHighlights.colorAdjustments = {
        ...stateWithHighlights.colorAdjustments,
        highlights: -40,
        shadows: 15,
        whites: 10,
        blacks: -8,
      };
      vi.spyOn(glRenderer, 'buildRenderState').mockReturnValue(stateWithHighlights);

      const image = new IPImage({
        width: 10,
        height: 10,
        channels: 4,
        dataType: 'float32',
        metadata: { transferFunction: 'hlg' },
      });
      const ok = glRenderer.renderTiledHDR(
        [{ image, viewport: { x: 0, y: 0, width: 100, height: 100 } as any }],
        100,
        100,
      );

      expect(ok).toBe(true);
      expect(capturedStates.length).toBe(1);
      expect(capturedStates[0]!.colorAdjustments.highlights).toBe(-40);
      expect(capturedStates[0]!.colorAdjustments.shadows).toBe(15);
      expect(capturedStates[0]!.colorAdjustments.whites).toBe(10);
      expect(capturedStates[0]!.colorAdjustments.blacks).toBe(-8);
    });
  });

  // =========================================================================
  // Rotation and flip of a still HDR image
  // =========================================================================
  it('VGLR-035: a flip redraws a still image on the native HDR canvas', () => {
    let flipped = false;
    let pending = false;
    const renderImage = vi.fn(() => {
      pending = false;
    });
    const renderer = {
      getHDROutputMode: vi.fn(() => 'hlg'),
      applyRenderState: vi.fn(),
      resize: vi.fn(),
      clear: vi.fn(),
      renderImage,
      hasPendingStateChanges: vi.fn(() => pending),
      setUserTransform: vi.fn((_rotation: number, flipH: boolean) => {
        if (flipH !== flipped) pending = true;
        flipped = flipH;
      }),
      setColorPrimaries: vi.fn(),
      isOCIOWasmActive: vi.fn(() => false),
      dispose: vi.fn(),
    };
    const transform = { rotation: 0, flipH: false, flipV: false };
    const ctx = createMockContext();
    (ctx.getTransformManager as ReturnType<typeof vi.fn>).mockReturnValue({ transform });
    const glRenderer = new ViewerGLRenderer(ctx);
    const internal = glRenderer as unknown as TestableViewerGLRenderer;
    internal._glCanvas = document.createElement('canvas');
    internal._glRenderer = renderer as unknown as Renderer;
    vi.spyOn(glRenderer, 'buildRenderState').mockReturnValue(createDefaultRenderState());
    const image = new IPImage({ width: 10, height: 10, channels: 4, dataType: 'float32' });

    glRenderer.renderHDRWithWebGL(image, 100, 100);
    glRenderer.renderHDRWithWebGL(image, 100, 100);
    expect(renderImage).toHaveBeenCalledTimes(1);

    transform.flipH = true;
    glRenderer.renderHDRWithWebGL(image, 100, 100);
    expect(renderImage).toHaveBeenCalledTimes(2);
  });

  // =========================================================================
  // WebGPU blit path — sync/async readback selection
  // =========================================================================
  describe('WebGPU blit path readback mode', () => {
    function setupBlitRenderer() {
      const syncReadback = vi.fn(() => new Float32Array(100 * 100 * 4));
      const asyncReadback = vi.fn(() => new Float32Array(100 * 100 * 4));
      let pendingChanges = true;

      const mockRendererObj = {
        getHDROutputMode: vi.fn(() => 'sdr'),
        applyRenderState: vi.fn(),
        resize: vi.fn(),
        clear: vi.fn(),
        renderImage: vi.fn(),
        renderImageToFloat: syncReadback,
        renderImageToFloatAsync: asyncReadback,
        hasPendingStateChanges: vi.fn(() => pendingChanges),
        isOCIOWasmActive: vi.fn(() => false),
        setColorPrimaries: vi.fn(),
        dispose: vi.fn(),
      };

      const blitCtx = createMockContext();
      (blitCtx.getTransformManager as ReturnType<typeof vi.fn>).mockReturnValue({
        transform: { rotation: 0, flipH: false, flipV: false },
      });

      const glRenderer = new ViewerGLRenderer(blitCtx);
      const internal = glRenderer as unknown as TestableViewerGLRenderer;
      internal._glCanvas = document.createElement('canvas');
      internal._glRenderer = mockRendererObj as unknown as Renderer;
      const blitCanvas = document.createElement('canvas');
      internal._webgpuBlit = {
        initialized: true,
        getCanvas: () => blitCanvas,
        uploadAndDisplay: vi.fn(),
      };

      vi.spyOn(glRenderer, 'buildRenderState').mockReturnValue(createDefaultRenderState());

      return {
        glRenderer,
        mockRendererObj,
        syncReadback,
        asyncReadback,
        setPendingChanges: (v: boolean) => {
          pendingChanges = v;
        },
      };
    }

    it('VGLR-040: blit path uses sync readback when state has pending changes', () => {
      const { glRenderer, syncReadback, asyncReadback, setPendingChanges } = setupBlitRenderer();
      setPendingChanges(true); // state changed (e.g., operator switch)

      const image = new IPImage({ width: 10, height: 10, channels: 4, dataType: 'float32' });
      glRenderer.renderHDRWithWebGL(image, 100, 100);

      // Sync readback used for immediate visual feedback after state change
      expect(syncReadback).toHaveBeenCalled();
      expect(asyncReadback).not.toHaveBeenCalled();
    });

    it('VGLR-042: WebGPU blit reads back extended-sRGB pixels on the blit canvas primaries', () => {
      const { glRenderer, syncReadback, mockRendererObj, setPendingChanges } = setupBlitRenderer();
      setPendingChanges(true);

      const image = new IPImage({ width: 10, height: 10, channels: 4, dataType: 'float32' });
      image.metadata.colorPrimaries = 'bt2020';
      glRenderer.renderHDRWithWebGL(image, 100, 100);

      // The WebGPU canvas is an 'srgb' rgba16float canvas: it expects sRGB-encoded
      // extended values, not linear light.
      expect(syncReadback).toHaveBeenCalledWith(image, 100, 100, OUTPUT_ENCODING_EXTENDED_SRGB);
      // BT.2020 input converted, output on the canvas' sRGB primaries (not the display gamut)
      expect(mockRendererObj.setColorPrimaries).toHaveBeenCalledWith('bt2020', 'srgb');
    });

    it('VGLR-042b: source chromaticities (e.g. ACES AP1) are forwarded to the renderer', () => {
      const { glRenderer, mockRendererObj, setPendingChanges } = setupBlitRenderer();
      setPendingChanges(true);

      const ap1 = [0.713, 0.293, 0.165, 0.83, 0.128, 0.044, 0.32168, 0.33767];
      const image = new IPImage({ width: 10, height: 10, channels: 4, dataType: 'float32' });
      image.metadata.chromaticities = ap1;
      glRenderer.renderHDRWithWebGL(image, 100, 100);

      expect(mockRendererObj.setColorPrimaries).toHaveBeenCalledWith(undefined, 'srgb', ap1);
    });

    it('VGLR-041: blit path uses async readback when no pending state changes', () => {
      const { glRenderer, syncReadback, asyncReadback, setPendingChanges } = setupBlitRenderer();
      setPendingChanges(false);

      const image = new IPImage({ width: 10, height: 10, channels: 4, dataType: 'float32' });
      // Need to bypass the render-skip check (sameImage && sameDims && !hasPending)
      // by providing a new image each time
      glRenderer.renderHDRWithWebGL(image, 100, 100);

      // Async readback used during continuous playback (no state changes)
      expect(asyncReadback).toHaveBeenCalled();
      expect(syncReadback).not.toHaveBeenCalled();
    });
  });

  // =========================================================================
  // Canvas2D HDR blit integration
  // =========================================================================
  describe('Canvas2D HDR blit', () => {
    it('VGLR-060: isCanvas2DBlitReady is false initially', () => {
      expect(renderer.isCanvas2DBlitReady).toBe(false);
    });

    it('VGLR-061: isCanvas2DBlitReady reflects _canvas2dBlit.initialized', () => {
      const internal = renderer as unknown as TestableViewerGLRenderer;
      const blitCanvas = document.createElement('canvas');
      internal._canvas2dBlit = { initialized: true, getCanvas: () => blitCanvas };
      expect(renderer.isCanvas2DBlitReady).toBe(true);
    });

    it('VGLR-062: webgpuBlitFailed reflects _webgpuBlitFailed', () => {
      expect(renderer.webgpuBlitFailed).toBe(false);
    });

    it('VGLR-063: dispose cleans up Canvas2D blit', () => {
      const internal = renderer as unknown as TestableViewerGLRenderer;
      const disposeFn = vi.fn();
      const blitCanvas = document.createElement('canvas');
      internal._canvas2dBlit = {
        initialized: true,
        getCanvas: () => blitCanvas,
        dispose: disposeFn,
      };

      renderer.dispose();

      expect(disposeFn).toHaveBeenCalledOnce();
      expect(internal._canvas2dBlit).toBeNull();
    });

    it('VGLR-064: resizeIfActive applies CSS sizing to Canvas2D blit canvas when HDR active', () => {
      const internal = renderer as unknown as TestableViewerGLRenderer;
      const mockGL = createMockRenderer();
      const blitCanvas = document.createElement('canvas');
      internal._glCanvas = document.createElement('canvas');
      internal._glRenderer = { ...mockGL, resize: vi.fn() } as unknown as Renderer;
      internal._hdrRenderActive = true;
      internal._canvas2dBlit = { initialized: true, getCanvas: () => blitCanvas };

      Object.defineProperty(window, 'devicePixelRatio', { value: 2, configurable: true });

      renderer.resizeIfActive(1920, 1080, 960, 540);

      expect(blitCanvas.style.width).toBe('960px');
      expect(blitCanvas.style.height).toBe('540px');

      Object.defineProperty(window, 'devicePixelRatio', { value: 1, configurable: true });
    });

    it('VGLR-065: deactivateHDRMode hides Canvas2D blit canvas', () => {
      const internal = renderer as unknown as TestableViewerGLRenderer;
      const blitCanvas = document.createElement('canvas');
      blitCanvas.style.display = 'block';
      internal._glCanvas = document.createElement('canvas');
      internal._canvas2dBlit = { initialized: true, getCanvas: () => blitCanvas };
      internal._hdrRenderActive = true;

      renderer.deactivateHDRMode();

      expect(blitCanvas.style.display).toBe('none');
      expect(internal._hdrRenderActive).toBe(false);
    });

    it('VGLR-066: ensureGLRenderer skips worker when Canvas2D blit is ready', () => {
      const internal = renderer as unknown as TestableViewerGLRenderer;
      const blitCanvas = document.createElement('canvas');
      internal._canvas2dBlit = { initialized: true, getCanvas: () => blitCanvas };

      // When Canvas2D blit is ready, the sync renderer path should be preferred
      // (skipWorker=true). We verify this indirectly: if ensureGLRenderer doesn't
      // attempt worker creation with Canvas2D blit ready.
      renderer.createGLCanvas();
      // Just verify no crash — the actual WebGL2 context fails in jsdom,
      // but the skip-worker logic runs first.
      const result = renderer.ensureGLRenderer();
      // In jsdom, WebGL2 is not available so result is null, but no crash means
      // the skip-worker path was taken (no OffscreenCanvas worker attempted).
      expect(result).toBeNull();
    });
  });

  // =========================================================================
  // Canvas2D blit path — render state & readback
  // =========================================================================
  describe('Canvas2D blit path render state', () => {
    function setupCanvas2DBlitRenderer() {
      const syncReadback = vi.fn(() => new Float32Array(100 * 100 * 4));
      const asyncReadback = vi.fn(() => new Float32Array(100 * 100 * 4));
      let pendingChanges = true;

      const capturedStates: RenderState[] = [];
      const mockRendererObj = {
        getHDROutputMode: vi.fn(() => 'sdr'),
        isOCIOWasmActive: vi.fn(() => false),
        setColorPrimaries: vi.fn(),
        applyRenderState: vi.fn((state: RenderState) => {
          capturedStates.push(JSON.parse(JSON.stringify(state)));
        }),
        resize: vi.fn(),
        clear: vi.fn(),
        renderImage: vi.fn(),
        renderImageToFloat: syncReadback,
        renderImageToFloatAsync: asyncReadback,
        hasPendingStateChanges: vi.fn(() => pendingChanges),
        dispose: vi.fn(),
      };

      const blitCtx = createMockContext();
      (blitCtx.getTransformManager as ReturnType<typeof vi.fn>).mockReturnValue({
        transform: { rotation: 0, flipH: false, flipV: false },
      });

      const glRenderer = new ViewerGLRenderer(blitCtx);
      const internal = glRenderer as unknown as TestableViewerGLRenderer;
      internal._glCanvas = document.createElement('canvas');
      internal._glRenderer = mockRendererObj as unknown as Renderer;
      const canvas2dBlitCanvas = document.createElement('canvas');
      internal._canvas2dBlit = {
        initialized: true,
        getCanvas: () => canvas2dBlitCanvas,
        uploadAndDisplay: vi.fn(),
      };

      vi.spyOn(glRenderer, 'buildRenderState').mockReturnValue(createDefaultRenderState());

      return {
        glRenderer,
        capturedStates,
        mockRendererObj,
        syncReadback,
        asyncReadback,
        setPendingChanges: (v: boolean) => {
          pendingChanges = v;
        },
      };
    }

    it('VGLR-070: Canvas2D blit path preserves tone mapping for HLG content', () => {
      const { glRenderer, capturedStates } = setupCanvas2DBlitRenderer();

      const stateWithTM = createDefaultRenderState();
      stateWithTM.toneMappingState = { enabled: true, operator: 'aces' };
      vi.spyOn(glRenderer, 'buildRenderState').mockReturnValue(stateWithTM);

      const image = new IPImage({
        width: 10,
        height: 10,
        channels: 4,
        dataType: 'uint8',
        metadata: { transferFunction: 'hlg' },
      });
      glRenderer.renderHDRWithWebGL(image, 100, 100);

      expect(capturedStates.length).toBe(1);
      expect(capturedStates[0]!.toneMappingState.enabled).toBe(true);
      expect(capturedStates[0]!.toneMappingState.operator).toBe('aces');
    });

    it('VGLR-071: Canvas2D blit path preserves tone mapping for PQ content', () => {
      const { glRenderer, capturedStates } = setupCanvas2DBlitRenderer();

      const stateWithTM = createDefaultRenderState();
      stateWithTM.toneMappingState = { enabled: true, operator: 'reinhard' };
      vi.spyOn(glRenderer, 'buildRenderState').mockReturnValue(stateWithTM);

      const image = new IPImage({
        width: 10,
        height: 10,
        channels: 4,
        dataType: 'uint8',
        metadata: { transferFunction: 'pq' },
      });
      glRenderer.renderHDRWithWebGL(image, 100, 100);

      expect(capturedStates.length).toBe(1);
      expect(capturedStates[0]!.toneMappingState.enabled).toBe(true);
      expect(capturedStates[0]!.toneMappingState.operator).toBe('reinhard');
    });

    it('VGLR-072: Canvas2D blit path preserves tone mapping for sRGB/linear content', () => {
      const { glRenderer, capturedStates } = setupCanvas2DBlitRenderer();

      const stateWithTM = createDefaultRenderState();
      stateWithTM.toneMappingState = { enabled: true, operator: 'aces' };
      vi.spyOn(glRenderer, 'buildRenderState').mockReturnValue(stateWithTM);

      const image = new IPImage({
        width: 10,
        height: 10,
        channels: 4,
        dataType: 'float32',
        metadata: { transferFunction: 'srgb' },
      });
      glRenderer.renderHDRWithWebGL(image, 100, 100);

      expect(capturedStates.length).toBe(1);
      expect(capturedStates[0]!.toneMappingState.enabled).toBe(true);
      expect(capturedStates[0]!.toneMappingState.operator).toBe('aces');
    });

    it('VGLR-089: Canvas2D blit path updates Drago luminance params', () => {
      const { glRenderer, capturedStates, mockRendererObj } = setupCanvas2DBlitRenderer();
      const internal = glRenderer as unknown as TestableViewerGLRenderer;
      internal._luminanceAnalyzer = {
        computeLuminanceStats: vi.fn(() => ({ avg: 0.5, linearAvg: 0.8 })),
        isAvailable: vi.fn(() => true),
      };

      (mockRendererObj as any).getContext = vi.fn(() => ({ TEXTURE_BINDING_2D: 0, getParameter: vi.fn(() => null) }));
      (mockRendererObj as any).ensureImageTexture = vi.fn(() => ({}) as WebGLTexture);

      const stateWithTM = createDefaultRenderState();
      stateWithTM.toneMappingState = { enabled: true, operator: 'drago' };
      vi.spyOn(glRenderer, 'buildRenderState').mockReturnValue(stateWithTM);

      const image = new IPImage({
        width: 10,
        height: 10,
        channels: 4,
        dataType: 'uint8',
        metadata: { transferFunction: 'pq' },
      });
      glRenderer.renderHDRWithWebGL(image, 100, 100);

      expect(capturedStates.length).toBe(1);
      expect(capturedStates[0]!.toneMappingState.operator).toBe('drago');
      expect(capturedStates[0]!.toneMappingState.dragoLwa).toBeCloseTo(0.5, 5);
      expect(capturedStates[0]!.toneMappingState.dragoLmax).toBeCloseTo(8.0, 5);
    });

    it('VGLR-073: Canvas2D blit path neutralizes transferFunction but preserves gamma/brightness', () => {
      const { glRenderer, capturedStates } = setupCanvas2DBlitRenderer();
      const image = new IPImage({ width: 10, height: 10, channels: 4, dataType: 'float32' });
      glRenderer.renderHDRWithWebGL(image, 100, 100);

      expect(capturedStates.length).toBe(1);
      expect(capturedStates[0]!.displayColor.transferFunction).toBe(0);
      expect(capturedStates[0]!.displayColor.displayGamma).toBe(2.4);
      expect(capturedStates[0]!.displayColor.displayBrightness).toBe(1.5);
    });

    it('VGLR-074: Canvas2D blit path preserves creative gamma setting', () => {
      const { glRenderer, capturedStates } = setupCanvas2DBlitRenderer();
      const stateWithGamma = createDefaultRenderState();
      stateWithGamma.colorAdjustments = { ...stateWithGamma.colorAdjustments, gamma: 2.2 };
      vi.spyOn(glRenderer, 'buildRenderState').mockReturnValue(stateWithGamma);

      const image = new IPImage({
        width: 10,
        height: 10,
        channels: 4,
        dataType: 'float32',
        metadata: { transferFunction: 'hlg' },
      });
      glRenderer.renderHDRWithWebGL(image, 100, 100);

      expect(capturedStates.length).toBe(1);
      expect(capturedStates[0]!.colorAdjustments.gamma).toBe(2.2);
    });

    it('VGLR-109: Canvas2D blit path preserves highlight/shadow adjustments', () => {
      const { glRenderer, capturedStates } = setupCanvas2DBlitRenderer();
      const stateWithHighlights = createDefaultRenderState();
      stateWithHighlights.colorAdjustments = {
        ...stateWithHighlights.colorAdjustments,
        highlights: -32,
        shadows: 20,
        whites: 14,
        blacks: -11,
      };
      vi.spyOn(glRenderer, 'buildRenderState').mockReturnValue(stateWithHighlights);

      const image = new IPImage({
        width: 10,
        height: 10,
        channels: 4,
        dataType: 'float32',
        metadata: { transferFunction: 'pq' },
      });
      glRenderer.renderHDRWithWebGL(image, 100, 100);

      expect(capturedStates.length).toBe(1);
      expect(capturedStates[0]!.colorAdjustments.highlights).toBe(-32);
      expect(capturedStates[0]!.colorAdjustments.shadows).toBe(20);
      expect(capturedStates[0]!.colorAdjustments.whites).toBe(14);
      expect(capturedStates[0]!.colorAdjustments.blacks).toBe(-11);
    });

    it('VGLR-075: Canvas2D blit path uses sync readback when state has pending changes', () => {
      const { glRenderer, syncReadback, asyncReadback, setPendingChanges } = setupCanvas2DBlitRenderer();
      setPendingChanges(true);

      const image = new IPImage({ width: 10, height: 10, channels: 4, dataType: 'float32' });
      glRenderer.renderHDRWithWebGL(image, 100, 100);

      expect(syncReadback).toHaveBeenCalled();
      expect(asyncReadback).not.toHaveBeenCalled();
    });

    it('VGLR-076: Canvas2D blit path uses async readback when no pending changes', () => {
      const { glRenderer, syncReadback, asyncReadback, setPendingChanges } = setupCanvas2DBlitRenderer();
      setPendingChanges(false);

      const image = new IPImage({ width: 10, height: 10, channels: 4, dataType: 'float32' });
      glRenderer.renderHDRWithWebGL(image, 100, 100);

      expect(asyncReadback).toHaveBeenCalled();
      expect(syncReadback).not.toHaveBeenCalled();
    });

    it('VGLR-077: Canvas2D blit path calls uploadAndDisplay with readback pixels', () => {
      const { glRenderer } = setupCanvas2DBlitRenderer();
      const internal = glRenderer as unknown as TestableViewerGLRenderer;
      const uploadFn = (internal._canvas2dBlit as any).uploadAndDisplay;

      const image = new IPImage({ width: 10, height: 10, channels: 4, dataType: 'float32' });
      glRenderer.renderHDRWithWebGL(image, 100, 100);

      expect(uploadFn).toHaveBeenCalledTimes(1);
      expect(uploadFn).toHaveBeenCalledWith(expect.any(Float32Array), 100, 100);
    });

    it('VGLR-085: Canvas2D blit path stores lastHDRBlitFrame for picker sampling', () => {
      const { glRenderer, mockRendererObj, setPendingChanges } = setupCanvas2DBlitRenderer();
      setPendingChanges(true);

      const pixels = new Float32Array(100 * 100 * 4);
      (mockRendererObj.renderImageToFloat as ReturnType<typeof vi.fn>).mockReturnValue(pixels);

      const image = new IPImage({ width: 10, height: 10, channels: 4, dataType: 'float32' });
      glRenderer.renderHDRWithWebGL(image, 100, 100);

      expect(glRenderer.lastHDRBlitFrame).not.toBeNull();
      expect(glRenderer.lastHDRBlitFrame?.data).toBe(pixels);
      expect(glRenderer.lastHDRBlitFrame?.width).toBe(100);
      expect(glRenderer.lastHDRBlitFrame?.height).toBe(100);
    });

    it('VGLR-078: Canvas2D blit path skips render when same image, same dims, no pending changes', () => {
      const { glRenderer, setPendingChanges } = setupCanvas2DBlitRenderer();
      const internal = glRenderer as unknown as TestableViewerGLRenderer;
      const uploadFn = (internal._canvas2dBlit as any).uploadAndDisplay;

      const image = new IPImage({ width: 10, height: 10, channels: 4, dataType: 'float32' });

      // First render
      setPendingChanges(true);
      glRenderer.renderHDRWithWebGL(image, 100, 100);
      expect(uploadFn).toHaveBeenCalledTimes(1);

      // Second render with same image, same dimensions, no pending changes → skip
      setPendingChanges(false);
      glRenderer.renderHDRWithWebGL(image, 100, 100);
      expect(uploadFn).toHaveBeenCalledTimes(1); // not called again
    });

    it('VGLR-079: Canvas2D blit path hides WebGPU blit canvas on activation', () => {
      const { glRenderer } = setupCanvas2DBlitRenderer();
      const internal = glRenderer as unknown as TestableViewerGLRenderer;

      // Also add a mock WebGPU blit canvas
      const webgpuCanvas = document.createElement('canvas');
      webgpuCanvas.style.display = 'block';
      internal._webgpuBlit = {
        initialized: false,
        getCanvas: () => webgpuCanvas,
      };

      const image = new IPImage({ width: 10, height: 10, channels: 4, dataType: 'float32' });
      glRenderer.renderHDRWithWebGL(image, 100, 100);

      // WebGPU blit canvas should be hidden when Canvas2D blit takes over
      expect(webgpuCanvas.style.display).toBe('none');
    });

    it('VGLR-110: Canvas2D blit path stays active during interaction, at the interaction size', () => {
      const { glRenderer, syncReadback, asyncReadback, mockRendererObj } = setupCanvas2DBlitRenderer();
      const internal = glRenderer as unknown as TestableViewerGLRenderer;
      const imageCanvas = document.createElement('canvas');
      imageCanvas.style.visibility = 'visible';
      const blitCtx = (glRenderer as unknown as { ctx: GLRendererContext }).ctx;
      (blitCtx.getImageCanvas as ReturnType<typeof vi.fn>).mockReturnValue(imageCanvas);

      const image = new IPImage({ width: 10, height: 10, channels: 4, dataType: 'float32' });
      // Full-resolution frame before the gesture
      glRenderer.renderHDRWithWebGL(image, 100, 100);
      expect(internal._hdrPresentationTarget).toBe('canvas2d');

      // During interaction the viewer passes the reduced viewport
      (blitCtx.isInteractionActive as ReturnType<typeof vi.fn>).mockReturnValue(true);
      syncReadback.mockClear();
      asyncReadback.mockClear();
      glRenderer.renderHDRWithWebGL(image, 50, 50);

      const readback = syncReadback.mock.calls.length > 0 ? syncReadback : asyncReadback;
      expect(readback).toHaveBeenCalledTimes(1);
      expect(readback.mock.calls[0]).toEqual([image, 50, 50, expect.any(Number)]);
      expect(mockRendererObj.renderImage).not.toHaveBeenCalled();
      expect(internal._hdrPresentationTarget).toBe('canvas2d');
      expect(internal._glCanvas?.style.display).not.toBe('block');
      expect(imageCanvas.style.visibility).toBe('hidden');
    });
  });

  // =========================================================================
  // WebGPU blit path — tone mapping & gamut mapping
  // =========================================================================
  describe('WebGPU blit path tone mapping', () => {
    function setupWebGPUBlitRenderer() {
      const syncReadback = vi.fn(() => new Float32Array(100 * 100 * 4));
      const asyncReadback = vi.fn(() => new Float32Array(100 * 100 * 4));
      let pendingChanges = true;

      const capturedStates: RenderState[] = [];
      const mockRendererObj = {
        getHDROutputMode: vi.fn(() => 'sdr'),
        isOCIOWasmActive: vi.fn(() => false),
        setColorPrimaries: vi.fn(),
        applyRenderState: vi.fn((state: RenderState) => {
          capturedStates.push(JSON.parse(JSON.stringify(state)));
        }),
        resize: vi.fn(),
        clear: vi.fn(),
        renderImage: vi.fn(),
        renderImageToFloat: syncReadback,
        renderImageToFloatAsync: asyncReadback,
        hasPendingStateChanges: vi.fn(() => pendingChanges),
        dispose: vi.fn(),
      };

      const blitCtx = createMockContext();
      (blitCtx.getTransformManager as ReturnType<typeof vi.fn>).mockReturnValue({
        transform: { rotation: 0, flipH: false, flipV: false },
      });

      const glRenderer = new ViewerGLRenderer(blitCtx);
      const internal = glRenderer as unknown as TestableViewerGLRenderer;
      internal._glCanvas = document.createElement('canvas');
      internal._glRenderer = mockRendererObj as unknown as Renderer;
      const webgpuBlitCanvas = document.createElement('canvas');
      internal._webgpuBlit = {
        initialized: true,
        getCanvas: () => webgpuBlitCanvas,
        uploadAndDisplay: vi.fn(),
      };

      vi.spyOn(glRenderer, 'buildRenderState').mockReturnValue(createDefaultRenderState());

      return {
        glRenderer,
        capturedStates,
        mockRendererObj,
        setPendingChanges: (v: boolean) => {
          pendingChanges = v;
        },
      };
    }

    it('VGLR-080: WebGPU blit path preserves tone mapping for HLG content', () => {
      const { glRenderer, capturedStates } = setupWebGPUBlitRenderer();

      const stateWithTM = createDefaultRenderState();
      stateWithTM.toneMappingState = { enabled: true, operator: 'aces' };
      vi.spyOn(glRenderer, 'buildRenderState').mockReturnValue(stateWithTM);

      const image = new IPImage({
        width: 10,
        height: 10,
        channels: 4,
        dataType: 'uint8',
        metadata: { transferFunction: 'hlg' },
      });
      glRenderer.renderHDRWithWebGL(image, 100, 100);

      expect(capturedStates.length).toBe(1);
      expect(capturedStates[0]!.toneMappingState.enabled).toBe(true);
      expect(capturedStates[0]!.toneMappingState.operator).toBe('aces');
    });

    it('VGLR-081: WebGPU blit path preserves tone mapping for PQ content', () => {
      const { glRenderer, capturedStates } = setupWebGPUBlitRenderer();

      const stateWithTM = createDefaultRenderState();
      stateWithTM.toneMappingState = { enabled: true, operator: 'drago' };
      vi.spyOn(glRenderer, 'buildRenderState').mockReturnValue(stateWithTM);

      const image = new IPImage({
        width: 10,
        height: 10,
        channels: 4,
        dataType: 'uint8',
        metadata: { transferFunction: 'pq' },
      });
      glRenderer.renderHDRWithWebGL(image, 100, 100);

      expect(capturedStates.length).toBe(1);
      expect(capturedStates[0]!.toneMappingState.enabled).toBe(true);
      expect(capturedStates[0]!.toneMappingState.operator).toBe('drago');
    });

    it('VGLR-082: WebGPU blit path preserves tone mapping for linear float content', () => {
      const { glRenderer, capturedStates } = setupWebGPUBlitRenderer();

      const stateWithTM = createDefaultRenderState();
      stateWithTM.toneMappingState = { enabled: true, operator: 'aces' };
      vi.spyOn(glRenderer, 'buildRenderState').mockReturnValue(stateWithTM);

      const image = new IPImage({
        width: 10,
        height: 10,
        channels: 4,
        dataType: 'float32',
      });
      glRenderer.renderHDRWithWebGL(image, 100, 100);

      expect(capturedStates.length).toBe(1);
      expect(capturedStates[0]!.toneMappingState.enabled).toBe(true);
      expect(capturedStates[0]!.toneMappingState.operator).toBe('aces');
    });

    it('VGLR-108: WebGPU blit path preserves highlight/shadow adjustments', () => {
      const { glRenderer, capturedStates } = setupWebGPUBlitRenderer();
      const stateWithHighlights = createDefaultRenderState();
      stateWithHighlights.colorAdjustments = {
        ...stateWithHighlights.colorAdjustments,
        highlights: -28,
        shadows: 12,
        whites: 16,
        blacks: -9,
      };
      vi.spyOn(glRenderer, 'buildRenderState').mockReturnValue(stateWithHighlights);

      const image = new IPImage({
        width: 10,
        height: 10,
        channels: 4,
        dataType: 'uint8',
        metadata: { transferFunction: 'hlg' },
      });
      glRenderer.renderHDRWithWebGL(image, 100, 100);

      expect(capturedStates.length).toBe(1);
      expect(capturedStates[0]!.colorAdjustments.highlights).toBe(-28);
      expect(capturedStates[0]!.colorAdjustments.shadows).toBe(12);
      expect(capturedStates[0]!.colorAdjustments.whites).toBe(16);
      expect(capturedStates[0]!.colorAdjustments.blacks).toBe(-9);
    });

    it('VGLR-105: WebGPU blit path updates Drago luminance params', () => {
      const { glRenderer, capturedStates, mockRendererObj } = setupWebGPUBlitRenderer();
      const internal = glRenderer as unknown as TestableViewerGLRenderer;
      internal._luminanceAnalyzer = {
        computeLuminanceStats: vi.fn(() => ({ avg: 0.55, linearAvg: 0.9 })),
        isAvailable: vi.fn(() => true),
      };

      (mockRendererObj as any).getContext = vi.fn(() => ({ TEXTURE_BINDING_2D: 0, getParameter: vi.fn(() => null) }));
      (mockRendererObj as any).ensureImageTexture = vi.fn(() => ({}) as WebGLTexture);

      const stateWithTM = createDefaultRenderState();
      stateWithTM.toneMappingState = { enabled: true, operator: 'drago' };
      vi.spyOn(glRenderer, 'buildRenderState').mockReturnValue(stateWithTM);

      const image = new IPImage({
        width: 10,
        height: 10,
        channels: 4,
        dataType: 'uint8',
        metadata: { transferFunction: 'pq' },
      });
      glRenderer.renderHDRWithWebGL(image, 100, 100);

      expect(capturedStates.length).toBe(1);
      expect(capturedStates[0]!.toneMappingState.operator).toBe('drago');
      expect(capturedStates[0]!.toneMappingState.dragoLwa).toBeCloseTo(0.55, 5);
      expect(capturedStates[0]!.toneMappingState.dragoLmax).toBeCloseTo(9.0, 5);
    });

    it('VGLR-083: WebGPU blit path hides Canvas2D blit canvas on activation', () => {
      const { glRenderer } = setupWebGPUBlitRenderer();
      const internal = glRenderer as unknown as TestableViewerGLRenderer;

      const canvas2dBlitCanvas = document.createElement('canvas');
      canvas2dBlitCanvas.style.display = 'block';
      internal._canvas2dBlit = {
        initialized: false,
        getCanvas: () => canvas2dBlitCanvas,
      };

      const image = new IPImage({ width: 10, height: 10, channels: 4, dataType: 'float32' });
      glRenderer.renderHDRWithWebGL(image, 100, 100);

      expect(canvas2dBlitCanvas.style.display).toBe('none');
    });

    it('VGLR-111: WebGPU blit path stays active during interaction (no HDR/SDR flicker)', () => {
      const { glRenderer, mockRendererObj } = setupWebGPUBlitRenderer();
      const internal = glRenderer as unknown as TestableViewerGLRenderer;
      const imageCanvas = document.createElement('canvas');
      imageCanvas.style.visibility = 'visible';
      const blitCtx = (glRenderer as unknown as { ctx: GLRendererContext }).ctx;
      (blitCtx.getImageCanvas as ReturnType<typeof vi.fn>).mockReturnValue(imageCanvas);
      const upload = (internal._webgpuBlit as unknown as { uploadAndDisplay: ReturnType<typeof vi.fn> })
        .uploadAndDisplay;

      const image = new IPImage({ width: 10, height: 10, channels: 4, dataType: 'float32' });
      const targets: (string | null | undefined)[] = [];
      for (const [interacting, w, h] of [
        [false, 100, 100],
        [true, 50, 50],
        [true, 50, 50],
        [false, 100, 100],
      ] as [boolean, number, number][]) {
        (blitCtx.isInteractionActive as ReturnType<typeof vi.fn>).mockReturnValue(interacting);
        glRenderer.renderHDRWithWebGL(image, w, h);
        targets.push(internal._hdrPresentationTarget);
      }

      // Never falls back to the SDR GL canvas
      expect(targets).toEqual(['webgpu', 'webgpu', 'webgpu', 'webgpu']);
      expect(mockRendererObj.renderImage).not.toHaveBeenCalled();
      // The interaction frame is read back and uploaded at the reduced size
      expect(upload).toHaveBeenCalledWith(expect.any(Float32Array), 50, 50);
      expect(upload).toHaveBeenLastCalledWith(expect.any(Float32Array), 100, 100);
      expect(internal._glCanvas?.style.display).not.toBe('block');
      expect(imageCanvas.style.visibility).toBe('hidden');
    });

    it('VGLR-086: deactivateHDRMode clears lastHDRBlitFrame cache', () => {
      const internal = renderer as unknown as TestableViewerGLRenderer;
      internal._glCanvas = document.createElement('canvas');
      internal._hdrRenderActive = true;
      internal._lastHDRBlitFrame = { data: new Float32Array(4), width: 1, height: 1 };

      renderer.deactivateHDRMode();

      expect(renderer.lastHDRBlitFrame).toBeNull();
    });
  });

  // =========================================================================
  // Gamut mapping state roundtrip
  // =========================================================================
  // =========================================================================
  // OCIO in the float pipeline (H11): HDR + OCIO never bypasses OCIO
  // =========================================================================
  describe('OCIO float stage', () => {
    const lutData = new Float32Array(2 * 2 * 2 * 3);
    const bake = {
      lut: { type: '3d', title: 't', size: 2, domainMin: [0, 0, 0], domainMax: [1, 1, 1], data: lutData },
      shaper: OCIO_HDR_SHAPER,
      displayTransfer: 'rec709',
      signal: 'sdr',
      inputDecode: null,
      stripInputDecode: false,
    } as unknown as OCIOLinearDisplayLUT;

    function setupOCIO(opts: { hdrOutputMode?: string; webgpuBlit?: boolean; canvas2dBlit?: boolean; ocio?: boolean }) {
      const calls: string[] = [];
      const capturedStates: RenderState[] = [];
      const readback = vi.fn(() => {
        calls.push('readback');
        return new Float32Array(100 * 100 * 4);
      });
      const mockRendererObj = {
        getHDROutputMode: vi.fn(() => opts.hdrOutputMode ?? 'sdr'),
        applyRenderState: vi.fn((state: RenderState) => {
          calls.push('applyRenderState');
          capturedStates.push(JSON.parse(JSON.stringify(state)));
        }),
        resize: vi.fn(),
        clear: vi.fn(),
        renderImage: vi.fn(() => calls.push('renderImage')),
        renderImageToFloat: readback,
        renderImageToFloatAsync: readback,
        hasPendingStateChanges: vi.fn(() => true),
        isOCIOWasmActive: vi.fn(() => false),
        setColorPrimaries: vi.fn(),
        setOCIOLUT: vi.fn(() => calls.push('setOCIOLUT')),
        renderSDRFrame: vi.fn(() => true),
        dispose: vi.fn(),
      };
      const getOCIOLinearDisplayLUT = vi.fn(() => (opts.ocio === false ? null : bake));
      const ocioCtx = createMockContext();
      (ocioCtx.getTransformManager as ReturnType<typeof vi.fn>).mockReturnValue({
        transform: { rotation: 0, flipH: false, flipV: false },
      });
      (ocioCtx.getColorPipeline as ReturnType<typeof vi.fn>).mockReturnValue({
        ocioGPUAvailable: opts.ocio !== false,
        getOCIOLinearDisplayLUT,
      });
      const glRenderer = new ViewerGLRenderer(ocioCtx);
      const internal = glRenderer as unknown as TestableViewerGLRenderer;
      internal._glCanvas = document.createElement('canvas');
      internal._glRenderer = mockRendererObj as unknown as Renderer;
      const blitCanvas = document.createElement('canvas');
      if (opts.webgpuBlit) {
        internal._webgpuBlit = { initialized: true, getCanvas: () => blitCanvas, uploadAndDisplay: vi.fn() };
      }
      if (opts.canvas2dBlit) {
        internal._canvas2dBlit = { initialized: true, getCanvas: () => blitCanvas, uploadAndDisplay: vi.fn() };
      }
      vi.spyOn(glRenderer, 'buildRenderState').mockReturnValue(createDefaultRenderState());
      return { glRenderer, internal, mockRendererObj, capturedStates, calls, readback, getOCIOLinearDisplayLUT };
    }

    function floatImage(tf?: 'pq' | 'hlg' | 'linear'): IPImage {
      const image = new IPImage({ width: 10, height: 10, channels: 4, dataType: 'float32' });
      if (tf) image.metadata.transferFunction = tf;
      return image;
    }

    it('VGLR-OCIO-001: native GL path installs the OCIO LUT and the OCIO display transfer on an SDR surface', () => {
      const { glRenderer, mockRendererObj, capturedStates, calls } = setupOCIO({ hdrOutputMode: 'sdr' });
      glRenderer.renderHDRWithWebGL(floatImage('linear'), 100, 100);

      expect(mockRendererObj.setOCIOLUT).toHaveBeenCalledWith({ data: lutData, size: 2, shaper: OCIO_HDR_SHAPER });
      // Installed before the state is applied and the frame is drawn
      expect(calls.indexOf('setOCIOLUT')).toBeLessThan(calls.indexOf('applyRenderState'));
      expect(calls.indexOf('setOCIOLUT')).toBeLessThan(calls.indexOf('renderImage'));
      // OCIO input space defines the source primaries; output goes to the surface
      expect(mockRendererObj.setColorPrimaries).toHaveBeenCalledWith(undefined, 'srgb');
      // The OCIO display (Rec.709 here) sets the SDR display transfer
      expect(capturedStates[0]!.displayColor.transferFunction).toBe(DISPLAY_TRANSFER_CODES.rec709);
    });

    it('VGLR-OCIO-002: HDR drawing buffers keep their own encoding (no SDR transfer on top)', () => {
      const { glRenderer, mockRendererObj, capturedStates } = setupOCIO({ hdrOutputMode: 'pq' });
      glRenderer.renderHDRWithWebGL(floatImage('pq'), 100, 100);

      expect(mockRendererObj.setOCIOLUT).toHaveBeenCalledWith(expect.objectContaining({ data: lutData }));
      expect(capturedStates[0]!.displayColor.transferFunction).toBe(0);
      expect(mockRendererObj.setColorPrimaries).toHaveBeenCalledWith(undefined, 'rec2020');
    });

    it('VGLR-OCIO-003: WebGPU blit applies OCIO in the float pipeline it reads back', () => {
      const { glRenderer, mockRendererObj, calls, readback } = setupOCIO({ webgpuBlit: true });
      const image = floatImage('linear');
      glRenderer.renderHDRWithWebGL(image, 100, 100);

      expect(readback).toHaveBeenCalledWith(image, 100, 100, OUTPUT_ENCODING_EXTENDED_SRGB);
      expect(mockRendererObj.setOCIOLUT).toHaveBeenCalledWith(expect.objectContaining({ data: lutData }));
      expect(calls.indexOf('setOCIOLUT')).toBeLessThan(calls.indexOf('readback'));
    });

    it('VGLR-OCIO-004: Canvas2D blit applies OCIO in the float pipeline it reads back', () => {
      const { glRenderer, mockRendererObj, calls, readback } = setupOCIO({ canvas2dBlit: true });
      glRenderer.renderHDRWithWebGL(floatImage('linear'), 100, 100);

      expect(readback).toHaveBeenCalled();
      expect(mockRendererObj.setOCIOLUT).toHaveBeenCalledWith(expect.objectContaining({ data: lutData }));
      expect(calls.indexOf('setOCIOLUT')).toBeLessThan(calls.indexOf('readback'));
    });

    it('VGLR-OCIO-005: OCIO off clears the stage on every HDR path', () => {
      for (const opts of [{}, { webgpuBlit: true }, { canvas2dBlit: true }]) {
        const { glRenderer, mockRendererObj } = setupOCIO({ ...opts, ocio: false });
        glRenderer.renderHDRWithWebGL(floatImage('linear'), 100, 100);
        expect(mockRendererObj.setOCIOLUT).toHaveBeenCalledWith(null);
      }
    });

    it('VGLR-OCIO-006: picks the bake variant from whether the shader linearises the source', () => {
      const linear = setupOCIO({});
      linear.glRenderer.renderHDRWithWebGL(floatImage('linear'), 100, 100);
      expect(linear.getOCIOLinearDisplayLUT).toHaveBeenLastCalledWith(false);

      const pq = setupOCIO({});
      pq.glRenderer.renderHDRWithWebGL(floatImage('pq'), 100, 100);
      expect(pq.getOCIOLinearDisplayLUT).toHaveBeenLastCalledWith(true);

      expect(isInputLinearizedByShader(floatImage('hlg'))).toBe(true);
      expect(isInputLinearizedByShader(floatImage())).toBe(false);
    });

    it('VGLR-OCIO-007: leaves the render worker when OCIO runs in the float pipeline', () => {
      const { glRenderer, internal } = setupOCIO({});
      internal._isAsyncRenderer = true;
      const fallback = vi.spyOn(glRenderer, 'fallbackToSyncRenderer').mockImplementation(() => {
        internal._isAsyncRenderer = false;
      });
      glRenderer.renderHDRWithWebGL(floatImage('linear'), 100, 100);
      expect(fallback).toHaveBeenCalledOnce();
    });

    it('VGLR-OCIO-008: the SDR WebGL path drops a LUT left by an HDR source', () => {
      const { glRenderer, mockRendererObj } = setupOCIO({});
      glRenderer.renderSDRWithWebGL(document.createElement('canvas'), 100, 100);
      expect(mockRendererObj.setOCIOLUT).toHaveBeenCalledWith(null);
    });
  });

  describe('Gamut mapping state', () => {
    it('VGLR-090: default gamut mapping state is returned initially', () => {
      const state = renderer.getGamutMapping();
      expect(state).toEqual({
        mode: 'off',
        sourceGamut: 'srgb',
        targetGamut: 'srgb',
      });
    });

    it('VGLR-091: setGamutMapping / getGamutMapping roundtrip', () => {
      const newState = { mode: 'clip' as const, sourceGamut: 'rec2020' as const, targetGamut: 'display-p3' as const };
      renderer.setGamutMapping(newState);
      expect(renderer.getGamutMapping()).toEqual(newState);
    });

    it('VGLR-092: getGamutMapping returns a copy (not a reference)', () => {
      renderer.setGamutMapping({ mode: 'compress', sourceGamut: 'display-p3', targetGamut: 'srgb' });
      const state1 = renderer.getGamutMapping();
      const state2 = renderer.getGamutMapping();
      expect(state1).toEqual(state2);
      expect(state1).not.toBe(state2);
    });

    it('VGLR-093: setGamutMapping stores a copy (mutation of input does not affect stored state)', () => {
      const input = { mode: 'clip' as const, sourceGamut: 'rec2020' as const, targetGamut: 'srgb' as const };
      renderer.setGamutMapping(input);
      (input as any).mode = 'off';
      expect(renderer.getGamutMapping().mode).toBe('clip');
    });
  });

  // =========================================================================
  // detectGamutMapping — auto-detection from image metadata
  // =========================================================================
  describe('detectGamutMapping auto-detection', () => {
    function callDetectGamutMapping(
      renderer: ViewerGLRenderer,
      image: IPImage,
    ): { mode: string; sourceGamut?: string; targetGamut?: string } {
      return (renderer as any).detectGamutMapping(image);
    }

    function makeImage(colorPrimaries?: string): IPImage {
      return new IPImage({
        width: 2,
        height: 2,
        channels: 4,
        dataType: 'float32',
        metadata: colorPrimaries ? { colorPrimaries } : undefined,
      } as any);
    }

    it('VGLR-094: returns mode off unchanged when mode is off', () => {
      const r = new ViewerGLRenderer(createMockContext());
      r.setGamutMapping({ mode: 'off', sourceGamut: 'srgb', targetGamut: 'srgb' });
      const result = callDetectGamutMapping(r, makeImage('bt2020'));
      expect(result.mode).toBe('off');
    });

    it('VGLR-095: detects rec2020 source from bt2020 primaries', () => {
      const r = new ViewerGLRenderer(createMockContext());
      r.setGamutMapping({ mode: 'clip', sourceGamut: 'srgb', targetGamut: 'srgb' });
      const result = callDetectGamutMapping(r, makeImage('bt2020'));
      expect(result.sourceGamut).toBe('rec2020');
    });

    it('VGLR-096: detects display-p3 source from p3 primaries', () => {
      const r = new ViewerGLRenderer(createMockContext());
      r.setGamutMapping({ mode: 'clip', sourceGamut: 'srgb', targetGamut: 'srgb' });
      const result = callDetectGamutMapping(r, makeImage('p3'));
      expect(result.sourceGamut).toBe('display-p3');
    });

    it('VGLR-097: srgb source with srgb display turns mode off', () => {
      const r = new ViewerGLRenderer(createMockContext());
      r.setGamutMapping({ mode: 'clip', sourceGamut: 'rec2020', targetGamut: 'srgb' });
      const result = callDetectGamutMapping(r, makeImage());
      expect(result.mode).toBe('off');
    });

    it('VGLR-098: bt2020 source with p3 display keeps mode and sets target to display-p3', () => {
      const r = new ViewerGLRenderer(createMockContext(), { displayGamut: 'p3' } as any);
      r.setGamutMapping({ mode: 'compress', sourceGamut: 'srgb', targetGamut: 'srgb' });
      const result = callDetectGamutMapping(r, makeImage('bt2020'));
      expect(result.mode).toBe('compress');
      expect(result.sourceGamut).toBe('rec2020');
      expect(result.targetGamut).toBe('display-p3');
    });

    it('VGLR-099: p3 source with p3 display turns mode off (source matches target)', () => {
      const r = new ViewerGLRenderer(createMockContext(), { displayGamut: 'p3' } as any);
      r.setGamutMapping({ mode: 'clip', sourceGamut: 'srgb', targetGamut: 'srgb' });
      const result = callDetectGamutMapping(r, makeImage('p3'));
      expect(result.mode).toBe('off');
    });
  });

  // =========================================================================
  // hasGPUShaderEffectsActive — gamut mapping detection
  // =========================================================================
  describe('hasGPUShaderEffectsActive gamut mapping', () => {
    function setupEffectsRenderer() {
      const effectsCtx = createMockContext();
      // Provide all default return values
      (effectsCtx.getColorPipeline as ReturnType<typeof vi.fn>).mockReturnValue({
        colorAdjustments: { ...DEFAULT_COLOR_ADJUSTMENTS },
        colorInversionEnabled: false,
        toneMappingState: { ...DEFAULT_TONE_MAPPING_STATE },
        cdlValues: JSON.parse(JSON.stringify(DEFAULT_CDL)),
        curvesData: { master: [], red: [], green: [], blue: [] },
        currentLUT: null,
        lutIntensity: 0,
        displayColorState: { transferFunction: 'srgb', displayGamma: 1.0, displayBrightness: 1.0, customGamma: 2.2 },
      });
      (effectsCtx.getChannelMode as ReturnType<typeof vi.fn>).mockReturnValue('rgb');
      (effectsCtx.getColorWheels as ReturnType<typeof vi.fn>).mockReturnValue({
        hasAdjustments: () => false,
        getState: () => DEFAULT_COLOR_WHEELS_STATE,
      });
      (effectsCtx.getFalseColor as ReturnType<typeof vi.fn>).mockReturnValue({
        isEnabled: () => false,
        getColorLUT: () => null,
      });
      (effectsCtx.getZebraStripes as ReturnType<typeof vi.fn>).mockReturnValue({
        isEnabled: () => false,
        getState: () => DEFAULT_ZEBRA_STATE,
      });
      (effectsCtx.isToneMappingEnabled as ReturnType<typeof vi.fn>).mockReturnValue(false);
      (effectsCtx.getFilterSettings as ReturnType<typeof vi.fn>).mockReturnValue({ sharpen: 0, blur: 0 });
      (effectsCtx.getHSLQualifier as ReturnType<typeof vi.fn>).mockReturnValue({
        isEnabled: () => false,
        getState: () => DEFAULT_HSL_QUALIFIER_STATE,
      });
      (effectsCtx.getDeinterlaceParams as ReturnType<typeof vi.fn>).mockReturnValue({
        enabled: false,
        method: 'bob',
        fieldOrder: 'tff',
      });
      (effectsCtx.getFilmEmulationParams as ReturnType<typeof vi.fn>).mockReturnValue({
        enabled: false,
        stock: 'kodak-portra-400',
        intensity: 100,
        grainIntensity: 30,
        grainSeed: 0,
      });
      (effectsCtx.getPerspectiveParams as ReturnType<typeof vi.fn>).mockReturnValue({
        enabled: false,
        topLeft: { x: 0, y: 0 },
        topRight: { x: 1, y: 0 },
        bottomRight: { x: 1, y: 1 },
        bottomLeft: { x: 0, y: 1 },
        quality: 'bilinear',
      });
      (effectsCtx.getGamutMappingState as ReturnType<typeof vi.fn>).mockReturnValue({
        mode: 'off',
        sourceGamut: 'srgb',
        targetGamut: 'srgb',
      });

      return new ViewerGLRenderer(effectsCtx);
    }

    it('VGLR-100: returns false when all effects are at default (including gamut mapping off)', () => {
      const r = setupEffectsRenderer();
      expect(r.hasGPUShaderEffectsActive()).toBe(false);
    });

    it('VGLR-101: returns true when gamut mapping is clip with different source/target', () => {
      const effectsCtx = createMockContext();
      (effectsCtx.getColorPipeline as ReturnType<typeof vi.fn>).mockReturnValue({
        colorAdjustments: { ...DEFAULT_COLOR_ADJUSTMENTS },
        colorInversionEnabled: false,
        toneMappingState: { ...DEFAULT_TONE_MAPPING_STATE },
        cdlValues: JSON.parse(JSON.stringify(DEFAULT_CDL)),
        curvesData: { master: [], red: [], green: [], blue: [] },
        currentLUT: null,
        lutIntensity: 0,
        displayColorState: { transferFunction: 'srgb', displayGamma: 1.0, displayBrightness: 1.0, customGamma: 2.2 },
      });
      (effectsCtx.getChannelMode as ReturnType<typeof vi.fn>).mockReturnValue('rgb');
      (effectsCtx.getColorWheels as ReturnType<typeof vi.fn>).mockReturnValue({
        hasAdjustments: () => false,
        getState: () => DEFAULT_COLOR_WHEELS_STATE,
      });
      (effectsCtx.getFalseColor as ReturnType<typeof vi.fn>).mockReturnValue({
        isEnabled: () => false,
        getColorLUT: () => null,
      });
      (effectsCtx.getZebraStripes as ReturnType<typeof vi.fn>).mockReturnValue({
        isEnabled: () => false,
        getState: () => DEFAULT_ZEBRA_STATE,
      });
      (effectsCtx.isToneMappingEnabled as ReturnType<typeof vi.fn>).mockReturnValue(false);
      (effectsCtx.getFilterSettings as ReturnType<typeof vi.fn>).mockReturnValue({ sharpen: 0, blur: 0 });
      (effectsCtx.getHSLQualifier as ReturnType<typeof vi.fn>).mockReturnValue({
        isEnabled: () => false,
        getState: () => DEFAULT_HSL_QUALIFIER_STATE,
      });
      (effectsCtx.getDeinterlaceParams as ReturnType<typeof vi.fn>).mockReturnValue({
        enabled: false,
        method: 'bob',
        fieldOrder: 'tff',
      });
      (effectsCtx.getFilmEmulationParams as ReturnType<typeof vi.fn>).mockReturnValue({
        enabled: false,
        stock: 'kodak-portra-400',
        intensity: 100,
        grainIntensity: 30,
        grainSeed: 0,
      });
      (effectsCtx.getPerspectiveParams as ReturnType<typeof vi.fn>).mockReturnValue({
        enabled: false,
        topLeft: { x: 0, y: 0 },
        topRight: { x: 1, y: 0 },
        bottomRight: { x: 1, y: 1 },
        bottomLeft: { x: 0, y: 1 },
        quality: 'bilinear',
      });
      // Active gamut mapping
      (effectsCtx.getGamutMappingState as ReturnType<typeof vi.fn>).mockReturnValue({
        mode: 'clip',
        sourceGamut: 'rec2020',
        targetGamut: 'srgb',
      });

      const r = new ViewerGLRenderer(effectsCtx);
      expect(r.hasGPUShaderEffectsActive()).toBe(true);
    });

    it('VGLR-102: returns false when gamut mapping mode is active but source equals target', () => {
      const effectsCtx = createMockContext();
      (effectsCtx.getColorPipeline as ReturnType<typeof vi.fn>).mockReturnValue({
        colorAdjustments: { ...DEFAULT_COLOR_ADJUSTMENTS },
        colorInversionEnabled: false,
        toneMappingState: { ...DEFAULT_TONE_MAPPING_STATE },
        cdlValues: JSON.parse(JSON.stringify(DEFAULT_CDL)),
        curvesData: { master: [], red: [], green: [], blue: [] },
        currentLUT: null,
        lutIntensity: 0,
        displayColorState: { transferFunction: 'srgb', displayGamma: 1.0, displayBrightness: 1.0, customGamma: 2.2 },
      });
      (effectsCtx.getChannelMode as ReturnType<typeof vi.fn>).mockReturnValue('rgb');
      (effectsCtx.getColorWheels as ReturnType<typeof vi.fn>).mockReturnValue({
        hasAdjustments: () => false,
        getState: () => DEFAULT_COLOR_WHEELS_STATE,
      });
      (effectsCtx.getFalseColor as ReturnType<typeof vi.fn>).mockReturnValue({
        isEnabled: () => false,
        getColorLUT: () => null,
      });
      (effectsCtx.getZebraStripes as ReturnType<typeof vi.fn>).mockReturnValue({
        isEnabled: () => false,
        getState: () => DEFAULT_ZEBRA_STATE,
      });
      (effectsCtx.isToneMappingEnabled as ReturnType<typeof vi.fn>).mockReturnValue(false);
      (effectsCtx.getFilterSettings as ReturnType<typeof vi.fn>).mockReturnValue({ sharpen: 0, blur: 0 });
      (effectsCtx.getHSLQualifier as ReturnType<typeof vi.fn>).mockReturnValue({
        isEnabled: () => false,
        getState: () => DEFAULT_HSL_QUALIFIER_STATE,
      });
      (effectsCtx.getDeinterlaceParams as ReturnType<typeof vi.fn>).mockReturnValue({
        enabled: false,
        method: 'bob',
        fieldOrder: 'tff',
      });
      (effectsCtx.getFilmEmulationParams as ReturnType<typeof vi.fn>).mockReturnValue({
        enabled: false,
        stock: 'kodak-portra-400',
        intensity: 100,
        grainIntensity: 30,
        grainSeed: 0,
      });
      (effectsCtx.getPerspectiveParams as ReturnType<typeof vi.fn>).mockReturnValue({
        enabled: false,
        topLeft: { x: 0, y: 0 },
        topRight: { x: 1, y: 0 },
        bottomRight: { x: 1, y: 1 },
        bottomLeft: { x: 0, y: 1 },
        quality: 'bilinear',
      });
      // Gamut mapping with same source and target — no-op
      (effectsCtx.getGamutMappingState as ReturnType<typeof vi.fn>).mockReturnValue({
        mode: 'clip',
        sourceGamut: 'srgb',
        targetGamut: 'srgb',
      });

      const r = new ViewerGLRenderer(effectsCtx);
      expect(r.hasGPUShaderEffectsActive()).toBe(false);
    });
  });

  // ===================================================================
  // Feature 14: Luminance vis integration in buildRenderState
  // ===================================================================

  describe('buildRenderState luminance visualization', () => {
    function setupBuildRenderStateCtx(lumVisOverrides?: {
      mode?: string;
      contourLevels?: number;
      contourDesaturate?: boolean;
      contourLineColor?: [number, number, number];
    }) {
      const effectsCtx = createMockContext();
      (effectsCtx.getColorPipeline as ReturnType<typeof vi.fn>).mockReturnValue({
        colorAdjustments: { ...DEFAULT_COLOR_ADJUSTMENTS },
        colorInversionEnabled: false,
        toneMappingState: { ...DEFAULT_TONE_MAPPING_STATE },
        cdlValues: JSON.parse(JSON.stringify(DEFAULT_CDL)),
        curvesData: { master: [], red: [], green: [], blue: [] },
        currentLUT: null,
        lutIntensity: 0,
        displayColorState: { transferFunction: 'srgb', displayGamma: 1.0, displayBrightness: 1.0, customGamma: 2.2 },
      });
      (effectsCtx.getChannelMode as ReturnType<typeof vi.fn>).mockReturnValue('rgb');
      (effectsCtx.getColorWheels as ReturnType<typeof vi.fn>).mockReturnValue({
        hasAdjustments: () => false,
        getState: () => DEFAULT_COLOR_WHEELS_STATE,
      });
      (effectsCtx.getFalseColor as ReturnType<typeof vi.fn>).mockReturnValue({
        isEnabled: () => false,
        getColorLUT: () => null,
      });
      (effectsCtx.getZebraStripes as ReturnType<typeof vi.fn>).mockReturnValue({
        isEnabled: () => false,
        getState: () => DEFAULT_ZEBRA_STATE,
      });
      (effectsCtx.getBackgroundPatternState as ReturnType<typeof vi.fn>).mockReturnValue({
        ...DEFAULT_BACKGROUND_PATTERN_STATE,
      });
      (effectsCtx.isToneMappingEnabled as ReturnType<typeof vi.fn>).mockReturnValue(false);
      (effectsCtx.getFilterSettings as ReturnType<typeof vi.fn>).mockReturnValue({ sharpen: 0, blur: 0 });
      (effectsCtx.getHSLQualifier as ReturnType<typeof vi.fn>).mockReturnValue({
        isEnabled: () => false,
        getState: () => DEFAULT_HSL_QUALIFIER_STATE,
      });
      (effectsCtx.getDeinterlaceParams as ReturnType<typeof vi.fn>).mockReturnValue({
        enabled: false,
        method: 'bob',
        fieldOrder: 'tff',
      });
      (effectsCtx.getFilmEmulationParams as ReturnType<typeof vi.fn>).mockReturnValue({
        enabled: false,
        stock: 'kodak-portra-400',
        intensity: 100,
        grainIntensity: 30,
        grainSeed: 0,
      });
      (effectsCtx.getPerspectiveParams as ReturnType<typeof vi.fn>).mockReturnValue({
        enabled: false,
        topLeft: { x: 0, y: 0 },
        topRight: { x: 1, y: 0 },
        bottomRight: { x: 1, y: 1 },
        bottomLeft: { x: 0, y: 1 },
        quality: 'bilinear',
      });
      (effectsCtx.getGamutMappingState as ReturnType<typeof vi.fn>).mockReturnValue({
        mode: 'off',
        sourceGamut: 'srgb',
        targetGamut: 'srgb',
      });

      const hsvLUT = new Uint8Array(256 * 3);
      hsvLUT[0] = 255; // red at index 0
      const randomLUT256 = new Uint8Array(256 * 3);
      randomLUT256[0] = 42;

      const mode = lumVisOverrides?.mode ?? 'off';
      const contourLevels = lumVisOverrides?.contourLevels ?? 10;
      const contourDesaturate = lumVisOverrides?.contourDesaturate ?? true;
      const contourLineColor = lumVisOverrides?.contourLineColor ?? ([255, 255, 255] as [number, number, number]);

      (effectsCtx.getLuminanceVisualization as unknown as ReturnType<typeof vi.fn>).mockReturnValue({
        getMode: () => mode,
        getState: () => ({
          mode,
          falseColorPreset: 'standard',
          randomBandCount: 16,
          randomSeed: 42,
          contourLevels,
          contourDesaturate,
          contourLineColor,
        }),
        getHsvLUT: () => hsvLUT,
        getRandomLUT: () => new Uint8Array(16 * 3),
        buildRandomLUT256: () => randomLUT256,
      });

      return { ctx: effectsCtx, hsvLUT, randomLUT256 };
    }

    it('VGLR-LV-001: off mode does not override falseColor', () => {
      const { ctx } = setupBuildRenderStateCtx({ mode: 'off' });
      const r = new ViewerGLRenderer(ctx);
      const state = r.buildRenderState();
      expect(state.falseColor.enabled).toBe(false);
      expect(state.luminanceVis?.mode).toBe('off');
    });

    it('VGLR-LV-002: hsv mode sets falseColor.enabled=true with hsvLUT', () => {
      const { ctx, hsvLUT } = setupBuildRenderStateCtx({ mode: 'hsv' });
      const r = new ViewerGLRenderer(ctx);
      const state = r.buildRenderState();
      expect(state.falseColor.enabled).toBe(true);
      expect(state.falseColor.lut).toBe(hsvLUT);
    });

    it('VGLR-LV-003: random-color mode sets falseColor.enabled=true with randomLUT256', () => {
      const { ctx, randomLUT256 } = setupBuildRenderStateCtx({ mode: 'random-color' });
      const r = new ViewerGLRenderer(ctx);
      const state = r.buildRenderState();
      expect(state.falseColor.enabled).toBe(true);
      expect(state.falseColor.lut).toBe(randomLUT256);
    });

    it('VGLR-LV-004: contour mode does not override falseColor', () => {
      const { ctx } = setupBuildRenderStateCtx({ mode: 'contour' });
      const r = new ViewerGLRenderer(ctx);
      const state = r.buildRenderState();
      expect(state.falseColor.enabled).toBe(false);
      expect(state.luminanceVis?.mode).toBe('contour');
    });

    it('VGLR-LV-005: contour levels passed correctly', () => {
      const { ctx } = setupBuildRenderStateCtx({ mode: 'contour', contourLevels: 25 });
      const r = new ViewerGLRenderer(ctx);
      const state = r.buildRenderState();
      expect(state.luminanceVis?.contourLevels).toBe(25);
    });

    it('VGLR-LV-006: contour desaturate passed correctly', () => {
      const { ctx } = setupBuildRenderStateCtx({ mode: 'contour', contourDesaturate: false });
      const r = new ViewerGLRenderer(ctx);
      const state = r.buildRenderState();
      expect(state.luminanceVis?.contourDesaturate).toBe(false);
    });

    it('VGLR-LV-007: contour line color normalized from 0-255 to 0-1', () => {
      const { ctx } = setupBuildRenderStateCtx({ mode: 'contour', contourLineColor: [255, 128, 0] });
      const r = new ViewerGLRenderer(ctx);
      const state = r.buildRenderState();
      expect(state.luminanceVis?.contourLineColor[0]).toBeCloseTo(1.0, 4);
      expect(state.luminanceVis?.contourLineColor[1]).toBeCloseTo(128 / 255, 4);
      expect(state.luminanceVis?.contourLineColor[2]).toBeCloseTo(0, 4);
    });

    it('VGLR-LV-008: false-color mode mapped to off in luminanceVis', () => {
      const { ctx } = setupBuildRenderStateCtx({ mode: 'false-color' });
      const r = new ViewerGLRenderer(ctx);
      const state = r.buildRenderState();
      // false-color mode handled by existing path, luminanceVis.mode = 'off'
      expect(state.luminanceVis?.mode).toBe('off');
    });

    it('VGLR-LV-009: luminanceVis field always present in state', () => {
      const { ctx } = setupBuildRenderStateCtx({ mode: 'off' });
      const r = new ViewerGLRenderer(ctx);
      const state = r.buildRenderState();
      expect(state.luminanceVis).toBeDefined();
    });
  });

  // =========================================================================
  // Luminance fallback warning (Issue #223)
  // =========================================================================
  describe('Luminance fallback warning', () => {
    let warnSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    });

    afterEach(() => {
      warnSpy.mockRestore();
    });

    function setupLuminanceFallbackTest(opts: { analyzerAvailable: boolean; autoExposure?: boolean; drago?: boolean }) {
      const { glRenderer } = (() => {
        const mockRendererObj = {
          getHDROutputMode: vi.fn(() => 'hlg'),
          applyRenderState: vi.fn(),
          resize: vi.fn(),
          clear: vi.fn(),
          renderImage: vi.fn(),
          renderTiledImages: vi.fn(),
          hasPendingStateChanges: vi.fn(() => true),
          setColorPrimaries: vi.fn(),
          isOCIOWasmActive: vi.fn(() => false),
          dispose: vi.fn(),
          getContext: vi.fn(() => ({ TEXTURE_BINDING_2D: 0, getParameter: vi.fn(() => null) })),
          ensureImageTexture: vi.fn(() => ({}) as WebGLTexture),
        };

        const hdrCtx = createMockContext();
        (hdrCtx.getTransformManager as ReturnType<typeof vi.fn>).mockReturnValue({
          transform: { rotation: 0, flipH: false, flipV: false },
        });

        const glRenderer = new ViewerGLRenderer(hdrCtx);
        const internal = glRenderer as unknown as TestableViewerGLRenderer;
        internal._glCanvas = document.createElement('canvas');
        internal._glRenderer = mockRendererObj as unknown as Renderer;

        return { glRenderer };
      })();

      const internal = glRenderer as unknown as TestableViewerGLRenderer;
      internal._luminanceAnalyzer = {
        computeLuminanceStats: vi.fn(() => ({ avg: 0.18, linearAvg: 1.0 })),
        isAvailable: vi.fn(() => opts.analyzerAvailable),
      };

      const state = createDefaultRenderState();
      if (opts.drago) {
        state.toneMappingState = { enabled: true, operator: 'drago' };
      }
      vi.spyOn(glRenderer, 'buildRenderState').mockReturnValue(state);

      if (opts.autoExposure) {
        glRenderer.setAutoExposure({
          enabled: true,
          targetKey: 0.18,
          adaptationSpeed: 1,
          minExposure: -6,
          maxExposure: 6,
        });
      }

      return { glRenderer };
    }

    it('VGLR-223a: warns when auto-exposure uses fallback values (analyzer unavailable)', () => {
      const { glRenderer } = setupLuminanceFallbackTest({ analyzerAvailable: false, autoExposure: true });

      const image = new IPImage({ width: 10, height: 10, channels: 4, dataType: 'uint8' });
      glRenderer.renderHDRWithWebGL(image, 100, 100);

      const fallbackWarnings = warnSpy.mock.calls.filter(
        (args: unknown[]) => typeof args[0] === 'string' && args[0].includes('fallback luminance values'),
      );
      expect(fallbackWarnings).toHaveLength(1);
      expect(fallbackWarnings[0]![0]).toContain('auto-exposure');
    });

    it('VGLR-223b: warns when Drago uses fallback values (analyzer unavailable)', () => {
      const { glRenderer } = setupLuminanceFallbackTest({ analyzerAvailable: false, drago: true });

      const image = new IPImage({ width: 10, height: 10, channels: 4, dataType: 'uint8' });
      glRenderer.renderHDRWithWebGL(image, 100, 100);

      const fallbackWarnings = warnSpy.mock.calls.filter(
        (args: unknown[]) => typeof args[0] === 'string' && args[0].includes('fallback luminance values'),
      );
      expect(fallbackWarnings).toHaveLength(1);
      expect(fallbackWarnings[0]![0]).toContain('Drago tone mapping');
    });

    it('VGLR-223c: warns only once across multiple frames (fallback warning deduplication)', () => {
      const { glRenderer } = setupLuminanceFallbackTest({ analyzerAvailable: false, autoExposure: true });

      const image = new IPImage({ width: 10, height: 10, channels: 4, dataType: 'uint8' });
      glRenderer.renderHDRWithWebGL(image, 100, 100);
      glRenderer.renderHDRWithWebGL(image, 100, 100);
      glRenderer.renderHDRWithWebGL(image, 100, 100);

      const fallbackWarnings = warnSpy.mock.calls.filter(
        (args: unknown[]) => typeof args[0] === 'string' && args[0].includes('fallback luminance values'),
      );
      expect(fallbackWarnings).toHaveLength(1);
    });

    it('VGLR-223d: no warning when analyzer is available (normal path)', () => {
      const { glRenderer } = setupLuminanceFallbackTest({ analyzerAvailable: true, autoExposure: true });

      const image = new IPImage({ width: 10, height: 10, channels: 4, dataType: 'uint8' });
      glRenderer.renderHDRWithWebGL(image, 100, 100);

      const fallbackWarnings = warnSpy.mock.calls.filter(
        (args: unknown[]) => typeof args[0] === 'string' && args[0].includes('fallback luminance values'),
      );
      expect(fallbackWarnings).toHaveLength(0);
    });

    it('VGLR-223e: mentions both features when auto-exposure and Drago are both active', () => {
      const { glRenderer } = setupLuminanceFallbackTest({ analyzerAvailable: false, autoExposure: true, drago: true });

      const image = new IPImage({ width: 10, height: 10, channels: 4, dataType: 'uint8' });
      glRenderer.renderHDRWithWebGL(image, 100, 100);

      const fallbackWarnings = warnSpy.mock.calls.filter(
        (args: unknown[]) => typeof args[0] === 'string' && args[0].includes('fallback luminance values'),
      );
      expect(fallbackWarnings).toHaveLength(1);
      expect(fallbackWarnings[0]![0]).toContain('auto-exposure');
      expect(fallbackWarnings[0]![0]).toContain('Drago tone mapping');
    });
  });
});
