/**
 * ViewerGLRenderer - Manages all WebGL/HDR rendering for the Viewer.
 *
 * Extracted from Viewer.ts to separate the WebGL rendering concern (GL canvas,
 * Renderer lifecycle, HDR/SDR WebGL render paths, RenderState construction,
 * GPU/CPU effect detection) from the monolithic Viewer class.
 *
 * The manager owns the GL canvas, Renderer instance, and worker proxy.
 * It does NOT own the 2D canvas, session, or color pipeline — those are
 * accessed via the GLRendererContext interface.
 */

import { Renderer } from '../../render/Renderer';
import { createRenderer } from '../../render/createRenderer';
import { RenderWorkerProxy } from '../../render/RenderWorkerProxy';
import { WebGPUHDRBlit } from '../../render/WebGPUHDRBlit';
import { Canvas2DHDRBlit } from '../../render/Canvas2DHDRBlit';
import type { RenderState } from '../../render/RenderState';
import {
  OUTPUT_ENCODING_DISPLAY,
  OUTPUT_ENCODING_EXTENDED_SRGB,
  OUTPUT_ENCODING_LINEAR,
  outputEncodingForCanvasColorSpace,
  type OutputEncodingCode,
} from '../../config/RenderConfig';
import type { SDRFrameSource } from '../../render/Renderer';
import { DEFAULT_BACKGROUND_PATTERN_STATE } from '../../core/types/background';
import type { IPImage } from '../../core/image/Image';
import type { TextureFilterMode } from '../../core/types/filter';
import {
  type DisplayCapabilities,
  DEFAULT_CAPABILITIES,
  isDefaultCDL,
  isDefaultCurves,
  buildAllCurveLUTs,
  isDisplayStateActive,
  DISPLAY_TRANSFER_CODES,
  isIdentityHueRotation,
} from '../../color/ColorProcessingFacade';
import type { Session } from '../../core/session/Session';
import type { ColorPipelineManager } from './ColorPipelineManager';
import type { TransformManager } from './TransformManager';
import type { FilterSettings } from './FilterControl';
import type { ChannelMode } from './ChannelSelect';
import type { BackgroundPatternState } from './BackgroundPatternControl';
import type { ColorWheels } from './ColorWheels';
import type { FalseColor } from './FalseColor';
import type { ZebraStripes } from './ZebraStripes';
import type { HSLQualifier } from './HSLQualifier';
import type { ColorAdjustments } from './ColorControls';
import type { ToneMappingState } from './ToneMappingControl';
import type { DeinterlaceParams } from '../../filters/Deinterlace';
import type { NoiseReductionParams } from '../../filters/NoiseReduction';
import { isNoiseReductionActive } from '../../filters/NoiseReduction';
import { type FilmEmulationParams, getFilmStock } from '../../filters/FilmEmulation';
import type { PerspectiveCorrectionParams } from '../../transform/PerspectiveCorrection';
import { isPerspectiveActive, computeInverseHomographyFloat32 } from '../../transform/PerspectiveCorrection';
import type { LuminanceVisualization } from './LuminanceVisualization';
import type { AutoExposureState, GamutMappingState, GamutIdentifier } from '../../core/types/effects';
import { DEFAULT_AUTO_EXPOSURE_STATE, DEFAULT_GAMUT_MAPPING_STATE } from '../../core/types/effects';
import { AutoExposureController } from '../../color/AutoExposureController';
import { sdrDisplayTransferFor } from '../../color/OCIODisplayLUT';
import { LuminanceAnalyzer } from '../../render/LuminanceAnalyzer';
import { PerfTrace } from '../../utils/PerfTrace';

import { Logger } from '../../utils/Logger';

const logger = new Logger('ViewerGLRenderer');

/** How long an idle main-thread export renderer is kept before it is disposed. */
const EXPORT_RENDERER_IDLE_MS = 10_000;

/** The frame an export renders: an IPImage (HDR/float path) or a display-encoded SDR source. */
export type ExportFrameInput = { kind: 'image'; image: IPImage } | { kind: 'sdr'; source: SDRFrameSource };

/** 'display': SDR display-encoded pixels. 'scene-linear': unclamped linear light for EXR. */
export type ExportFrameTarget = 'display' | 'scene-linear';

/** Pixels of the last frame that a blit path sent to its HDR canvas. */
export interface HDRBlitFrame {
  /** RGBA rows, bottom to top. */
  data: Float32Array;
  width: number;
  height: number;
  /** Signal that the values are in (`OUTPUT_ENCODING_*`). */
  encoding: OutputEncodingCode;
}

/** Pixels of an export render: RGBA float, rows top-to-bottom. */
export interface ExportedFrame {
  data: Float32Array;
  width: number;
  height: number;
  /** Color space the pixels are in (selects the output primaries). */
  colorSpace: 'srgb' | 'display-p3' | 'rec2020';
}

/**
 * Turn a viewer RenderState into a scene-referred one: keep grading and
 * LUTs, drop the display stages (tone mapping, display transfer, display
 * gamma/brightness) and the diagnostic overlays.
 */
export function neutralizeDisplayStages(state: RenderState): void {
  state.toneMappingState = { ...state.toneMappingState, enabled: false };
  state.displayColor = { ...state.displayColor, transferFunction: 0, displayGamma: 1, displayBrightness: 1 };
  state.falseColor = { ...state.falseColor, enabled: false };
  state.zebraStripes = { ...state.zebraStripes, enabled: false };
  if (state.luminanceVis) state.luminanceVis = { ...state.luminanceVis, mode: 'off' };
  state.channelMode = 'rgb';
}
/**
 * Context interface for the ViewerGLRenderer to access Viewer state
 * without tight coupling. The Viewer implements this interface.
 */
export interface GLRendererContext {
  getCanvasContainer(): HTMLElement;
  getImageCanvas(): HTMLCanvasElement;
  getPaintCanvas(): HTMLCanvasElement;
  getColorPipeline(): ColorPipelineManager;
  getTransformManager(): TransformManager;
  getFilterSettings(): FilterSettings;
  getChannelMode(): ChannelMode;
  getBackgroundPatternState(): BackgroundPatternState;
  getColorWheels(): ColorWheels;
  getFalseColor(): FalseColor;
  getZebraStripes(): ZebraStripes;
  getHSLQualifier(): HSLQualifier;
  getSession(): Session;
  applyColorFilters(): void;
  scheduleRender(): void;
  isInteractionActive(): boolean;
  isToneMappingEnabled(): boolean;
  getDeinterlaceParams(): DeinterlaceParams;
  getNoiseReductionParams(): NoiseReductionParams;
  getFilmEmulationParams(): FilmEmulationParams;
  getPerspectiveParams(): PerspectiveCorrectionParams;
  getGamutMappingState(): GamutMappingState;
  getLuminanceVisualization(): LuminanceVisualization;
  /** The worker renderer finished an async scope readback; scopes should re-read. */
  notifyScopeDataReady(): void;
}

/**
 * Renderer selection override from the page URL: `?renderer=worker` forces the
 * OffscreenCanvas worker (even in E2E test mode), `?renderer=main` forces the
 * main-thread Renderer. Anything else keeps the automatic choice.
 */
export function getRendererOverride(search: string): 'worker' | 'main' | null {
  const value = new URLSearchParams(search).get('renderer');
  return value === 'worker' || value === 'main' ? value : null;
}

// Deinterlace method → shader integer code
const DEINTERLACE_METHOD_CODES: Record<string, number> = { bob: 0, weave: 1, blend: 2 };
const DEINTERLACE_FIELD_ORDER_CODES: Record<string, number> = { tff: 0, bff: 1 };

// Cache for baked film LUT (256x1 RGBA texture data)
let _filmLUTCache: { stockId: string; data: Uint8Array } | null = null;

/**
 * Bake a 256x1 per-channel RGBA LUT from a film stock's tone curve.
 * Each texel i encodes: R = stock.toneCurve(i/255, 0, 0)[0]*255 etc.
 * The LUT captures the tone curve in isolation; saturation/grain are
 * applied via separate shader uniforms.
 */
function bakeFilmLUT(stockId: string): Uint8Array | null {
  if (_filmLUTCache && _filmLUTCache.stockId === stockId) {
    return _filmLUTCache.data;
  }
  const stock = getFilmStock(stockId as Parameters<typeof getFilmStock>[0]);
  if (!stock) return null;

  const data = new Uint8Array(256 * 4);
  for (let i = 0; i < 256; i++) {
    const v = i / 255;
    // Evaluate the tone curve for each channel independently
    // For per-channel curves, we pass the same value through each channel position
    const [cr, cg, cb] = stock.toneCurve(v, v, v);
    data[i * 4] = Math.round(Math.max(0, Math.min(1, cr)) * 255);
    data[i * 4 + 1] = Math.round(Math.max(0, Math.min(1, cg)) * 255);
    data[i * 4 + 2] = Math.round(Math.max(0, Math.min(1, cb)) * 255);
    data[i * 4 + 3] = 255;
  }
  _filmLUTCache = { stockId, data };
  return data;
}

/**
 * Whether viewer.frag.glsl decodes this image's transfer function to linear
 * light before the colour pipeline (mirrors the u_inputTransfer selection in
 * Renderer.renderImage). Other float sources keep their file values, which
 * the OCIO input space then describes.
 */
export function isInputLinearizedByShader(image: IPImage): boolean {
  const tf = image.metadata?.transferFunction;
  return tf === 'hlg' || tf === 'pq' || tf === 'smpte240m' || (!!image.videoFrame && tf === 'srgb');
}

export class ViewerGLRenderer {
  // WebGL canvas and renderer
  private _glCanvas: HTMLCanvasElement | null = null;
  // MED-55: cast to Renderer is temporary; widen RendererBackend in Phase 4a
  // so we can drop the legacy type. Today this field stores the concrete
  // Renderer (WebGL2) because most call sites invoke Renderer-only methods
  // (setLUT, setUserTransform, setLinearize, setOCIOShader, ensureImageTexture,
  // …) that aren't part of the RendererBackend interface yet.
  private _glRenderer: Renderer | null = null;
  // MED-55 P-pre-1: buffered-init pattern. createRenderer + initialize() returns
  // a usable WebGL2 renderer synchronously; initAsync() only matters when
  // KHR_parallel_shader_compile is in use (or on the WebGPU backend, gated by
  // feature flag — disabled by default in production). We expose the in-flight
  // initAsync promise so an opt-in caller could await readiness, while keeping
  // `ensureGLRenderer()` returning `Renderer | null` synchronously to preserve
  // the contract used by 3 sync render call sites and 24 setter passthroughs.
  //
  // KNOWN LIMITATION (MED-55 / WebGPU sync-render race):
  //   The sync render entry points (`renderHDRWithWebGL`, `renderTiledHDR`,
  //   `renderSDRWithWebGL`) assume `_glRenderer` returned by `ensureGLRenderer()`
  //   is fully usable. That contract is honored by the WebGL2 backend (its
  //   `initialize()` produces a working renderer before `initAsync()` resolves),
  //   but a future WebGPU backend creates the device asynchronously inside
  //   `initAsync()`. Sync renders dispatched before `_glRendererInitPromise`
  //   resolves on the WebGPU path will see a partially-constructed renderer
  //   and may render to a blank canvas.
  //
  //   The WebGPU pipeline backend is gated behind a feature flag whose default
  //   is `'disabled'`, so production never hits this race. TODO (Phase 4b, when
  //   the flag is flipped on): early-return at sync render entry points when
  //   `_glRendererInitPromise !== null` AND backend is `'webgpu'`, OR have the
  //   render entry points await readiness on first call before dispatching.
  private _glRendererInitPromise: Promise<Renderer | null> | null = null;
  private _hdrRenderActive = false;
  private _sdrWebGLRenderActive = false;

  // Phase 4: OffscreenCanvas worker proxy
  private _renderWorkerProxy: RenderWorkerProxy | null = null;
  private _isAsyncRenderer = false;
  /** The worker could not start, for example without WebGL2. It is not tried again. */
  private _renderWorkerFailed = false;

  // Display capabilities for wide color gamut / HDR support
  private _capabilities: DisplayCapabilities | undefined;

  // WebGPU HDR blit (hybrid path: WebGL2 FBO → readPixels → WebGPU HDR canvas)
  private _webgpuBlit: WebGPUHDRBlit | null = null;
  private _webgpuBlitInitializing = false;
  private _webgpuBlitFailed = false;

  // Canvas2D HDR blit (last-resort fallback: WebGL2 FBO → readPixels → Canvas2D HDR canvas)
  private _canvas2dBlit: Canvas2DHDRBlit | null = null;
  private _canvas2dBlitInitializing = false;
  private _canvas2dBlitFailed = false;

  // Render-skip cache: tracks last successfully rendered HDR frame so
  // redundant renders of the same image can be skipped when nothing changed.
  private _lastRenderedImage: WeakRef<IPImage> | null = null;
  private _lastRenderedWidth = 0;
  private _lastRenderedHeight = 0;

  // Last float frame used by HDR blit paths (WebGPU/Canvas2D).
  // Stored in WebGL readback row order (bottom-to-top).
  private _lastHDRBlitFrame: HDRBlitFrame | null = null;

  // Last known logical (CSS) dimensions — set by resizeIfActive() to avoid
  // rounding drift when computing CSS size from physical / DPR.
  private _logicalWidth = 0;
  private _logicalHeight = 0;

  // Which HDR presentation surface is currently visible.
  private _hdrPresentationTarget: 'gl' | 'webgpu' | 'canvas2d' | null = null;

  // Display HDR headroom (peak luminance / SDR white). Cached so it can be
  // applied even when the renderer is created later (lazy init).
  private _hdrHeadroom: number | null = null;

  private ctx: GLRendererContext;

  // Auto-exposure and scene analysis
  private _autoExposureController = new AutoExposureController();
  private _autoExposureState: AutoExposureState = { ...DEFAULT_AUTO_EXPOSURE_STATE };
  private _luminanceAnalyzer: LuminanceAnalyzer | null = null;
  private _luminanceFallbackWarned = false;
  private _gamutMappingState: GamutMappingState = { ...DEFAULT_GAMUT_MAPPING_STATE };

  // Last spherical projection forwarded to the renderer (replayed on the export renderer).
  private _sphericalProjection: { enabled: boolean; fov: number; aspect: number; yaw: number; pitch: number } | null =
    null;

  // Main-thread renderer used for export while the viewer renders in a worker.
  private _exportRenderer: Renderer | null = null;
  private _exportRendererReleaseTimer: ReturnType<typeof setTimeout> | null = null;

  get glCanvas(): HTMLCanvasElement | null {
    return this._glCanvas;
  }
  get glRenderer(): Renderer | null {
    return this._glRenderer;
  }
  get hdrRenderActive(): boolean {
    return this._hdrRenderActive;
  }
  get sdrWebGLRenderActive(): boolean {
    return this._sdrWebGLRenderActive;
  }
  get renderWorkerProxy(): RenderWorkerProxy | null {
    return this._renderWorkerProxy;
  }
  get isAsyncRenderer(): boolean {
    return this._isAsyncRenderer;
  }
  /**
   * MED-55 P-pre-1: opt-in handle for awaiting renderer initAsync() readiness.
   * Resolves to the Renderer once async init (parallel shader compile, or
   * future WebGPU adapter/device when the feature flag is enabled) completes.
   * Returns null if the sync initialize() failed or no renderer has been
   * created yet. Existing render call sites use sync access via
   * `ensureGLRenderer()` / `_glRenderer`; this getter exists for stage
   * registration and Phase 4a code that needs to wait for full readiness.
   */
  get glRendererReady(): Promise<Renderer | null> | null {
    return this._glRendererInitPromise;
  }
  get capabilities(): DisplayCapabilities | undefined {
    return this._capabilities;
  }
  /** True when the WebGPU HDR blit module is initialized and ready to display. */
  get isWebGPUBlitReady(): boolean {
    return this._webgpuBlit?.initialized === true;
  }
  /** True when the Canvas2D HDR blit module is initialized and ready to display. */
  get isCanvas2DBlitReady(): boolean {
    return this._canvas2dBlit?.initialized === true;
  }
  /** True when the WebGPU HDR blit initialization failed. */
  get webgpuBlitFailed(): boolean {
    return this._webgpuBlitFailed;
  }
  /** Get the last rendered IPImage (for scope readback). Returns null if GC'd or not yet rendered. */
  get lastRenderedImage(): IPImage | null {
    return this._lastRenderedImage?.deref() ?? null;
  }
  /** Last HDR blit float frame in WebGL row order (bottom-to-top). */
  get lastHDRBlitFrame(): HDRBlitFrame | null {
    return this._lastHDRBlitFrame;
  }

  /**
   * Invalidate the render cache so the next renderHDRWithWebGL/renderSDRWithWebGL
   * call performs a full redraw instead of skipping via the same-image optimization.
   * Used by advanced paint tools after modifying the GL texture in place.
   */
  invalidateRenderCache(): void {
    this._lastRenderedImage = null;
  }

  constructor(ctx: GLRendererContext, capabilities?: DisplayCapabilities) {
    this._capabilities = capabilities;
    this.ctx = ctx;
  }

  /** Set auto-exposure configuration. */
  setAutoExposure(state: AutoExposureState): void {
    this._autoExposureState = { ...state };
    if (!state.enabled) {
      this._autoExposureController.reset();
    }
  }

  /** Get current auto-exposure configuration. */
  getAutoExposure(): AutoExposureState {
    return { ...this._autoExposureState };
  }

  /** Set gamut mapping configuration. */
  setGamutMapping(state: GamutMappingState): void {
    this._gamutMappingState = { ...state };
  }

  /** Get current gamut mapping configuration. */
  getGamutMapping(): GamutMappingState {
    return { ...this._gamutMappingState };
  }

  /**
   * Auto-detect source gamut from image metadata and determine
   * target gamut from display capabilities.
   */
  private detectGamutMapping(image: IPImage, target?: 'srgb' | 'display-p3'): GamutMappingState {
    if (this._gamutMappingState.mode === 'off') {
      return this._gamutMappingState;
    }

    // Determine source gamut from image color primaries metadata.
    const primaries = image.metadata?.colorPrimaries;
    const sourceGamut: GamutIdentifier =
      primaries === 'bt2020' ? 'rec2020' : primaries === 'p3' ? 'display-p3' : 'srgb';
    const targetGamut: GamutIdentifier =
      target ??
      (this._capabilities?.displayGamut === 'p3' || this._capabilities?.displayGamut === 'rec2020'
        ? 'display-p3'
        : 'srgb');

    // No mapping needed if source matches target or source is already
    // within the target gamut (sRGB fits in any display gamut).
    if (sourceGamut === targetGamut || sourceGamut === 'srgb') {
      return { ...this._gamutMappingState, mode: 'off' };
    }

    return {
      mode: this._gamutMappingState.mode,
      sourceGamut,
      targetGamut,
    };
  }

  private getInputTransferCode(image: IPImage): number {
    const tf = image.metadata?.transferFunction;
    return tf === 'hlg' ? 1 : tf === 'pq' ? 2 : 0;
  }

  private applyHDRDisplayOverrides(state: RenderState): void {
    // HDR surfaces get their encoding from the renderer's output-encoding
    // stage, which replaces the SDR display transfer. Neutralize the display
    // transfer here as well so no path can double-encode the signal.
    // Preserve displayGamma and displayBrightness — these are user-facing
    // calibration knobs that should take effect on all output paths.
    state.displayColor = { ...state.displayColor, transferFunction: 0 };
  }

  private applySceneLuminanceAnalysis(renderer: Renderer, image: IPImage, state: RenderState): void {
    const needsLuminance = this._autoExposureState.enabled || state.toneMappingState.operator === 'drago';
    if (!needsLuminance) return;

    const glAccessor = renderer as unknown as { getContext?: () => WebGL2RenderingContext | null };
    if (typeof glAccessor.getContext !== 'function') return;
    const gl = glAccessor.getContext();
    if (!gl) return;

    if (!this._luminanceAnalyzer) {
      this._luminanceAnalyzer = new LuminanceAnalyzer(gl);
    }

    // When GPU float color buffers are unavailable, luminance analysis returns
    // fixed synthetic defaults. Warn once so the user knows adaptive features
    // are not truly scene-driven.
    if (!this._luminanceAnalyzer.isAvailable()) {
      if (!this._luminanceFallbackWarned) {
        const features: string[] = [];
        if (this._autoExposureState.enabled) features.push('auto-exposure');
        if (state.toneMappingState.operator === 'drago') features.push('Drago tone mapping');
        logger.warn(
          `ViewerGLRenderer: ${features.join(' and ')} using fallback luminance values ` +
            '(GPU does not support EXT_color_buffer_float for scene analysis)',
        );
        this._luminanceFallbackWarned = true;
      }
    }

    // Prefer explicit texture prep when available (sync Renderer), fallback to current binding.
    const textureProvider = renderer as unknown as { ensureImageTexture?: (img: IPImage) => WebGLTexture | null };
    const sourceTexture =
      typeof textureProvider.ensureImageTexture === 'function'
        ? textureProvider.ensureImageTexture(image)
        : (gl.getParameter(gl.TEXTURE_BINDING_2D) as WebGLTexture | null);
    if (!sourceTexture) return;

    const inputTransfer = this.getInputTransferCode(image);
    const stats = this._luminanceAnalyzer.computeLuminanceStats(sourceTexture, inputTransfer);

    if (this._autoExposureState.enabled) {
      this._autoExposureController.update(stats.avg, this._autoExposureState);
      const finalExposure = this._autoExposureController.currentExposure + state.colorAdjustments.exposure;
      state.colorAdjustments = { ...state.colorAdjustments, exposure: finalExposure };
    }

    // Drago requires scene luminance estimates; derive Lmax from linear average.
    if (state.toneMappingState.operator === 'drago') {
      const drMultiplier = inputTransfer === 2 ? 10 : inputTransfer === 1 ? 6 : 4;
      state.toneMappingState = {
        ...state.toneMappingState,
        dragoLwa: stats.avg,
        dragoLmax: stats.linearAvg * drMultiplier,
      };
    }
  }

  private applyAutomaticColorPrimaries(
    renderer: Renderer,
    image: IPImage,
    targetColorSpace?: 'srgb' | 'display-p3' | 'rec2020',
  ): void {
    // Skip when OCIO is active — OCIO handles its own color space transforms.
    if (renderer.isOCIOWasmActive()) {
      renderer.setColorPrimaries(undefined, 'srgb');
      return;
    }

    // Output primaries follow the color space of the surface the pixels are
    // written to (drawing buffer or blit canvas), not the display gamut: the
    // browser converts that color space to the display itself.
    const outputColorSpace = targetColorSpace ?? this.getDrawingBufferColorSpace(renderer);

    // OCIO float stage: the OCIO input space defines the source primaries, so
    // no input normalization. Its output is display-linear BT.709, which the
    // output conversion takes to the surface like any other content.
    if (this.isOCIOFloatStageActive()) {
      renderer.setColorPrimaries(undefined, outputColorSpace);
      return;
    }

    const chromaticities = image.metadata?.chromaticities;
    if (chromaticities) {
      // Primaries without a named value: the renderer derives the matrix.
      renderer.setColorPrimaries(image.metadata?.colorPrimaries, outputColorSpace, chromaticities);
    } else {
      renderer.setColorPrimaries(image.metadata?.colorPrimaries, outputColorSpace);
    }
  }

  /**
   * Whether OCIO runs inside the GL float pipeline for HDR / float sources
   * (OCIO on and a float bake available; see OCIODisplayLUT.ts).
   */
  isOCIOFloatStageActive(): boolean {
    return this.ctx.getColorPipeline().ocioGPUAvailable;
  }

  /**
   * Install (or clear) the OCIO float stage on the renderer for an HDR render
   * and adapt the display transfer to it. Must run before applyRenderState().
   *
   * @param image The image being rendered: whether the shader linearises it
   *   (PQ / HLG / sRGB-curve input) picks the bake variant.
   * @param sdrSurface True when the output encoding is the SDR display
   *   transfer (u_outputEncoding 0). The display transfer is then set to the
   *   OCIO display's own transfer so the view's signal is reproduced; HDR
   *   surfaces encode the display-linear OCIO output themselves.
   */
  private applyOCIOFloatStage(renderer: Renderer, image: IPImage, state: RenderState, sdrSurface: boolean): void {
    const stage = renderer as Partial<Pick<Renderer, 'setOCIOLUT'>>;
    if (typeof stage.setOCIOLUT !== 'function') return;
    const ocio = this.isOCIOFloatStageActive()
      ? this.ctx.getColorPipeline().getOCIOLinearDisplayLUT(isInputLinearizedByShader(image))
      : null;
    if (!ocio) {
      renderer.setOCIOLUT(null);
      return;
    }
    renderer.setOCIOLUT({ data: ocio.lut.data, size: ocio.lut.size, shaper: ocio.shaper });
    if (sdrSurface) {
      const transfer = sdrDisplayTransferFor(ocio.displayTransfer);
      state.displayColor = {
        ...state.displayColor,
        transferFunction: DISPLAY_TRANSFER_CODES[transfer.transferFunction],
        customGamma: transfer.customGamma ?? state.displayColor.customGamma,
      };
    }
  }

  /**
   * Color space of the GL drawing buffer. Uses the renderer's own report when
   * available and otherwise mirrors Renderer.initialize(): rec2100 buffers for
   * HLG/PQ, display-p3 whenever WebGL accepts it, sRGB otherwise.
   */
  private getDrawingBufferColorSpace(renderer: Renderer): 'srgb' | 'display-p3' | 'rec2020' {
    const reporter = renderer as Partial<Pick<Renderer, 'getOutputColorSpace'>>;
    if (typeof reporter.getOutputColorSpace === 'function') {
      return reporter.getOutputColorSpace();
    }
    const hdrMode = renderer.getHDROutputMode();
    if (hdrMode === 'hlg' || hdrMode === 'pq') return 'rec2020';
    return this._capabilities?.webglP3 ? 'display-p3' : 'srgb';
  }

  /**
   * Create the initial GL canvas element and append it to the canvas container.
   * Called once during Viewer construction.
   */
  createGLCanvas(): HTMLCanvasElement {
    this._glCanvas = document.createElement('canvas');
    this._glCanvas.dataset.testid = 'viewer-gl-canvas';
    this._glCanvas.style.cssText = 'position:absolute;top:0;left:0;display:none;';
    return this._glCanvas;
  }

  /**
   * Ensure a GL renderer exists (sync or async worker).
   * Returns the renderer or null if creation fails.
   *
   * When WebGPU HDR blit is ready, skips the worker proxy path and creates a
   * sync main-thread renderer directly. This is needed because
   * renderImageToFloat() (FBO readback) only works on the sync Renderer.
   */
  ensureGLRenderer(): Renderer | null {
    if (this._glRenderer) return this._glRenderer;
    if (!this._glCanvas) return null;

    // Phase 4: Try OffscreenCanvas worker first for main-thread isolation.
    // Only attempt once — if worker proxy already failed, skip directly to sync renderer.
    // Skip worker path when WebGPU HDR blit is ready (blit needs FBO readback via sync Renderer)
    // or when in E2E test mode (tests need main-thread access to sample pixels).
    const override = typeof window !== 'undefined' ? getRendererOverride(window.location.search) : null;
    const isTest = typeof window !== 'undefined' && !!window.__OPENRV_TEST__;
    // The OCIO float stage (HDR / float sources with OCIO on) is only
    // installed on the sync Renderer, like the blits' FBO readback.
    const skipWorker =
      this._renderWorkerFailed ||
      this._webgpuBlit?.initialized === true ||
      this._canvas2dBlit?.initialized === true ||
      this.isOCIOFloatStageActive() ||
      override === 'main' ||
      (isTest && override !== 'worker');
    if (!skipWorker && !this._renderWorkerProxy && !this._isAsyncRenderer) {
      try {
        if (
          typeof OffscreenCanvas !== 'undefined' &&
          'transferControlToOffscreen' in this._glCanvas &&
          typeof Worker !== 'undefined'
        ) {
          const proxy = new RenderWorkerProxy();
          proxy.initialize(this._glCanvas, this._capabilities);
          // initAsync runs in background — the proxy buffers messages until ready
          proxy
            .initAsync()
            .then(() => {
              console.log(`[Viewer] Render worker initialized, HDR output: ${proxy.getHDROutputMode()}`);
            })
            .catch((err) => {
              // Disposing the proxy rejects its init too; a newer renderer is in place then
              if (this._renderWorkerProxy !== proxy) return;
              logger.warn('[Viewer] Render worker init failed, falling back to sync:', err);
              this._renderWorkerFailed = true;
              this.fallbackToSyncRenderer();
              // The picture went to the worker and was never drawn
              if (this._hdrRenderActive) this.deactivateHDRMode();
              if (this._sdrWebGLRenderActive) this.deactivateSDRWebGLMode();
              this.ctx.scheduleRender();
            });

          // Set up context loss/restore callbacks
          proxy.setOnContextLost(() => {
            logger.warn('[Viewer] Worker WebGL context lost');
            if (this._hdrRenderActive) {
              this.deactivateHDRMode();
            }
            if (this._sdrWebGLRenderActive) {
              this.deactivateSDRWebGLMode();
            }
          });
          proxy.setOnContextRestored(() => {
            console.log('[Viewer] Worker WebGL context restored');
          });
          proxy.setOnScopeDataReady(() => this.ctx.notifyScopeDataReady());

          this._renderWorkerProxy = proxy;
          this._isAsyncRenderer = true;
          // glCanvas has been transferred — we cannot create a sync renderer on it anymore.
          // The proxy acts as the renderer for state setters.
          // For RendererBackend compatibility, create a facade Renderer that delegates.
          // For now, we use the proxy as a "renderer" by wrapping it.
          this._glRenderer = proxy as unknown as Renderer;
          if (this._hdrHeadroom !== null) {
            proxy.setHDRHeadroom(this._hdrHeadroom);
          }
          return this._glRenderer;
        }
      } catch (e) {
        logger.warn('[Viewer] OffscreenCanvas worker setup failed, using sync renderer:', e);
        // Fall through to sync renderer. Need a fresh canvas since transferControlToOffscreen
        // may have been called (irreversible). Recreate glCanvas.
        this.recreateGLCanvas();
      }
    }

    // Sync renderer fallback (tier 2)
    try {
      // MED-55 P-pre-1: route construction through createRenderer() so backend
      // selection (WebGL2 vs WebGPU) lives at one capability gate. With the
      // WebGPU stage pipeline feature flag disabled (default), this returns a
      // plain Renderer (WebGL2) — no behavior change.
      // The cast to Renderer is temporary; Phase 4a will widen RendererBackend
      // to cover the Renderer-only methods consumed by Viewer setters and
      // call sites (setLUT, setUserTransform, setLinearize, setOutOfRange,
      // setColorPrimaries, setChannelSwizzle, setOCIOShader, setSphericalProjection,
      // ensureImageTexture, isContextLost, …).
      const renderer = createRenderer(this._capabilities ?? DEFAULT_CAPABILITIES) as Renderer;
      // initialize() sets drawingBufferColorSpace to rec2100-hlg/pq immediately
      // after context creation (before shaders/buffers) when displayHDR is true.
      renderer.initialize(this._glCanvas, this._capabilities);
      const hdrMode = renderer.getHDROutputMode();
      console.log(`[Viewer] WebGL renderer initialized (sync), HDR output: ${hdrMode}`);
      this._glRenderer = renderer;
      if (this._hdrHeadroom !== null) {
        renderer.setHDRHeadroom(this._hdrHeadroom);
      }
      // Buffered-init: kick off initAsync() in the background. WebGL2 is usable
      // immediately after initialize() (initAsync only awaits parallel shader
      // compile when KHR_parallel_shader_compile is present). For WebGPU,
      // initAsync awaits adapter/device — but the WebGPU path is gated by the
      // feature flag (disabled by default), so production uses the WebGL2 path.
      // Sync call sites can keep using `_glRenderer`; opt-in async callers can
      // `await this._glRendererInitPromise` (via the `glRendererReady` getter).
      // We swallow rejections after logging to avoid an unhandled-rejection
      // warning, matching the existing worker-proxy fire-and-forget pattern.
      const compiling = !renderer.isShaderReady();
      this._glRendererInitPromise = renderer
        .initAsync()
        .then(() => {
          // Until its shaders are compiled the renderer draws nothing, so a picture
          // shown meanwhile is black and would stay so until the next change.
          if (compiling && this._glRenderer === renderer) {
            this.invalidateRenderCache();
            this.ctx.scheduleRender();
          }
          return renderer;
        })
        .catch((err) => {
          logger.warn('[Viewer] WebGL renderer initAsync failed:', err);
          return renderer;
        });
      return renderer;
    } catch (e) {
      logger.warn('[Viewer] WebGL renderer init failed:', e);
      return null;
    }
  }

  /**
   * Fall back from async worker renderer to synchronous main-thread renderer.
   * Used when the worker fails to initialize or crashes.
   */
  fallbackToSyncRenderer(): void {
    console.log('[Viewer] fallbackToSyncRenderer called');
    if (this._renderWorkerProxy) {
      this._renderWorkerProxy.dispose();
      this._renderWorkerProxy = null;
    }
    this._isAsyncRenderer = false;
    this._glRenderer = null;
    // MED-55 P-pre-1: clear stale init promise so the next ensureGLRenderer()
    // creates a fresh one for the new sync renderer.
    this._glRendererInitPromise = null;

    // Recreate glCanvas since the original was transferred
    this.recreateGLCanvas();
  }

  /**
   * Recreate the GL canvas element (needed after transferControlToOffscreen fails
   * or worker dies, since the transfer is irreversible).
   */
  recreateGLCanvas(): void {
    if (this._glCanvas && this._glCanvas.parentNode) {
      const parent = this._glCanvas.parentNode;
      const nextSibling = this._glCanvas.nextSibling;
      parent.removeChild(this._glCanvas);
      this._glCanvas = document.createElement('canvas');
      this._glCanvas.dataset.testid = 'viewer-gl-canvas';
      this._glCanvas.style.cssText = 'position:absolute;top:0;left:0;display:none;';
      if (nextSibling) {
        parent.insertBefore(this._glCanvas, nextSibling);
      } else {
        parent.appendChild(this._glCanvas);
      }
    }
  }

  /**
   * Build a RenderState object aggregating all current state for the
   * Renderer. The returned object can be modified (e.g. HDR overrides) before
   * being passed to renderer.applyRenderState().
   */
  buildRenderState(): RenderState {
    const colorPipeline = this.ctx.getColorPipeline();
    const adj = colorPipeline.colorAdjustments;
    const lut = colorPipeline.currentLUT;

    // Start with false color state from FalseColor component
    let falseColorState = {
      enabled: this.ctx.getFalseColor().isEnabled(),
      lut: this.ctx.getFalseColor().getColorLUT(),
    };

    // Luminance vis: override false color LUT for HSV/Random modes
    const lumVis = this.ctx.getLuminanceVisualization();
    const lumVisMode = lumVis.getMode();
    if (lumVisMode === 'hsv') {
      falseColorState = { enabled: true, lut: lumVis.getHsvLUT() };
    } else if (lumVisMode === 'random-color') {
      falseColorState = { enabled: true, lut: lumVis.buildRandomLUT256() };
    }

    // Contour state for GPU processing
    const lumVisState = lumVis.getState();
    const luminanceVisRenderState = {
      mode: (lumVisMode === 'false-color' ? 'off' : lumVisMode) as 'off' | 'hsv' | 'random-color' | 'contour' | 'log2',
      contourLevels: lumVisState.contourLevels,
      contourDesaturate: lumVisState.contourDesaturate,
      contourLineColor: [
        lumVisState.contourLineColor[0] / 255,
        lumVisState.contourLineColor[1] / 255,
        lumVisState.contourLineColor[2] / 255,
      ] as [number, number, number],
      log2Min: lumVisState.log2Min,
      log2Max: lumVisState.log2Max,
    };

    return {
      colorAdjustments: adj,
      colorInversion: colorPipeline.colorInversionEnabled,
      toneMappingState: colorPipeline.toneMappingState,
      backgroundPattern: this.ctx.getBackgroundPatternState(),
      cdl: colorPipeline.cdlValues,
      curvesLUT: isDefaultCurves(colorPipeline.curvesData) ? null : buildAllCurveLUTs(colorPipeline.curvesData),
      colorWheels: this.ctx.getColorWheels().getState(),
      falseColor: falseColorState,
      zebraStripes: this.ctx.getZebraStripes().getState(),
      channelMode: this.ctx.getChannelMode(),
      lut:
        lut && colorPipeline.lutIntensity > 0
          ? { data: lut.data, size: lut.size, intensity: colorPipeline.lutIntensity }
          : { data: null, size: 0, intensity: 0 },
      displayColor: {
        transferFunction: DISPLAY_TRANSFER_CODES[colorPipeline.displayColorState.transferFunction],
        displayGamma: colorPipeline.displayColorState.displayGamma,
        displayBrightness: colorPipeline.displayColorState.displayBrightness,
        customGamma: colorPipeline.displayColorState.customGamma,
      },
      highlightsShadows: { highlights: adj.highlights, shadows: adj.shadows, whites: adj.whites, blacks: adj.blacks },
      vibrance: { amount: adj.vibrance, skinProtection: adj.vibranceSkinProtection },
      clarity: adj.clarity,
      sharpen: this.ctx.getFilterSettings().sharpen,
      hslQualifier: this.ctx.getHSLQualifier().getState(),
      deinterlace: this.buildDeinterlaceState(),
      filmEmulation: this.buildFilmEmulationState(),
      perspective: this.buildPerspectiveState(),
      gamutMapping: this.ctx.getGamutMappingState(),
      luminanceVis: luminanceVisRenderState,
    };
  }

  private buildDeinterlaceState(): RenderState['deinterlace'] {
    const di = this.ctx.getDeinterlaceParams();
    return {
      enabled: di.enabled,
      method: DEINTERLACE_METHOD_CODES[di.method] ?? 1,
      fieldOrder: DEINTERLACE_FIELD_ORDER_CODES[di.fieldOrder] ?? 0,
    };
  }

  private buildFilmEmulationState(): RenderState['filmEmulation'] {
    const fe = this.ctx.getFilmEmulationParams();
    if (!fe.enabled || fe.intensity <= 0) {
      return { enabled: false, intensity: 0, saturation: 1, grainIntensity: 0, grainSeed: 0, lutData: null };
    }
    const stock = getFilmStock(fe.stock as Parameters<typeof getFilmStock>[0]);
    if (!stock) {
      return { enabled: false, intensity: 0, saturation: 1, grainIntensity: 0, grainSeed: 0, lutData: null };
    }
    const lutData = bakeFilmLUT(fe.stock) ?? null;
    const intensity = Math.max(0, Math.min(1, fe.intensity / 100));
    const grainIntensity = Math.max(0, Math.min(1, fe.grainIntensity / 100)) * stock.grainAmount;
    return {
      enabled: true,
      intensity,
      saturation: stock.saturation,
      grainIntensity,
      grainSeed: fe.grainSeed,
      lutData,
    };
  }

  private buildPerspectiveState(): RenderState['perspective'] {
    const pc = this.ctx.getPerspectiveParams();
    if (!isPerspectiveActive(pc)) {
      return { enabled: false, invH: new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]), quality: 0 };
    }
    return {
      enabled: true,
      invH: computeInverseHomographyFloat32(pc),
      quality: pc.quality === 'bicubic' ? 1 : 0,
    };
  }

  /**
   * Render an HDR IPImage through the WebGL shader pipeline.
   * Returns true if rendering succeeded, false if fallback is needed.
   *
   * When the WebGL2 backend has no native HDR output (no HLG/PQ/extended) but
   * WebGPU HDR is available, uses the hybrid blit path:
   *   WebGL2 FBO (RGBA16F) → readPixels(FLOAT) → WebGPU HDR canvas
   */
  renderHDRWithWebGL(image: IPImage, displayWidth: number, displayHeight: number): boolean {
    const blitReady = this._webgpuBlit?.initialized === true;

    // If the blit is ready or OCIO runs in the float pipeline, but the current
    // renderer is a worker proxy, we must switch to sync: both need state the
    // worker does not have (FBO readback, the OCIO LUT). Do this BEFORE
    // ensureGLRenderer().
    if ((blitReady || this.isOCIOFloatStageActive()) && this._isAsyncRenderer && this._glRenderer) {
      this.fallbackToSyncRenderer();
    }

    const renderer = this.ensureGLRenderer();
    if (!renderer || !this._glCanvas) return false;

    const isHDROutput = renderer.getHDROutputMode() !== 'sdr';
    const hasFloatReadback = typeof renderer.renderImageToFloat === 'function';

    // Debug: log HDR rendering path decision (once per image change)
    if (this._lastRenderedImage?.deref() !== image) {
      const fmt = image.metadata?.attributes?.formatName ?? image.metadata?.transferFunction ?? 'unknown';
      const cp = image.metadata?.colorPrimaries ?? 'unset';
      const tf = image.metadata?.transferFunction ?? 'unset';
      const cs = image.metadata?.colorSpace ?? 'unset';
      const peak =
        image.dataType === 'float32'
          ? (() => {
              const arr = image.getTypedArray() as Float32Array;
              let max = 0;
              for (let i = 0; i < Math.min(arr.length, 200000); i++) max = Math.max(max, arr[i]!);
              return max.toFixed(3);
            })()
          : 'N/A';
      console.log(
        `[HDR Render] format=${fmt} tf=${tf} cp=${cp} cs=${cs} peak=${peak} ` +
          `hdrOutput=${renderer.getHDROutputMode()} blitReady=${this._webgpuBlit?.initialized === true} ` +
          `hasFloatReadback=${hasFloatReadback} size=${image.width}x${image.height} dtype=${image.dataType}`,
      );
    }

    // The blit paths stay active during interaction (zoom, pan, scrub). The
    // caller already passes the reduced interaction resolution, so the float
    // readback shrinks with it; switching to the SDR GL canvas instead would
    // make the picture flicker between HDR and SDR on every gesture.

    // Try WebGPU HDR blit path when WebGL2 has no native HDR output
    if (!isHDROutput && this._webgpuBlit?.initialized && hasFloatReadback) {
      return this.renderHDRWithWebGPUBlit(renderer, image, displayWidth, displayHeight);
    }

    // Try Canvas2D HDR blit path as last resort when WebGPU blit is not available
    if (!isHDROutput && this._canvas2dBlit?.initialized && hasFloatReadback) {
      return this.renderHDRWithCanvas2DBlit(renderer, image, displayWidth, displayHeight);
    }

    // Standard WebGL2 HDR path (HLG/PQ/extended) or SDR fallback
    this._lastHDRBlitFrame = null;
    const presentationChanged = this._hdrPresentationTarget !== 'gl';

    // Resize canvas buffer if needed. displayWidth/Height may be quality-reduced
    // during interaction (50% of physical) — the browser upscales via CSS sizing.
    if (this._glCanvas.width !== displayWidth || this._glCanvas.height !== displayHeight) {
      renderer.resize(displayWidth, displayHeight);
      // CSS always uses full logical dims (set by resizeIfActive), not reduced render dims
      if (this._glCanvas instanceof HTMLCanvasElement) {
        const dpr = window.devicePixelRatio || 1;
        const cssW = this._logicalWidth || Math.round(displayWidth / dpr);
        const cssH = this._logicalHeight || Math.round(displayHeight / dpr);
        this._glCanvas.style.width = `${cssW}px`;
        this._glCanvas.style.height = `${cssH}px`;
      }
    }

    // Build render state and apply HDR-specific overrides
    PerfTrace.begin('buildRenderState');
    const state = this.buildRenderState();
    if (isHDROutput) {
      // NOTE: Native WebGL2 HDR output (rec2100-hlg/pq or extended float16).
      // The renderer encodes for the drawing buffer itself (u_outputEncoding:
      // HLG, PQ or extended sRGB). Applying the user's SDR display transfer
      // (sRGB, Rec.709, gamma, etc.) as well would double-encode the signal.
      // displayGamma and displayBrightness are preserved as user-facing
      // calibration knobs that apply as relative adjustments on all paths.
      this.applyHDRDisplayOverrides(state);
      // Preserve user tone mapping for all HDR sources (including HLG/PQ).
      // Input transfer is decoded to linear in the shader before tone mapping.
    }

    // Scene luminance analysis: needed for Drago and auto-exposure.
    this.applySceneLuminanceAnalysis(renderer, image, state);

    // Gamut mapping: only auto-detect when user hasn't explicitly configured it
    if (!state.gamutMapping || state.gamutMapping.mode === 'off') {
      state.gamutMapping = this.detectGamutMapping(image);
    }

    // Automatic color primaries conversion (separate from creative gamut mapping)
    this.applyAutomaticColorPrimaries(renderer, image);
    this.applyOCIOFloatStage(renderer, image, state, !isHDROutput);

    PerfTrace.end('buildRenderState');

    // Debug: log render state applied to HDR path (once per image change)
    if (this._lastRenderedImage?.deref() !== image) {
      console.log(
        `[HDR Render] state: isHDROutput=${isHDROutput}` +
          ` toneMapping=${state.toneMappingState.enabled ? state.toneMappingState.operator : 'OFF'}` +
          ` displayTransfer=${state.displayColor.transferFunction}` +
          ` displayGamma=${state.displayColor.displayGamma}` +
          ` displayBrightness=${state.displayColor.displayBrightness}` +
          ` exposure=${state.colorAdjustments.exposure}` +
          ` gamma=${state.colorAdjustments.gamma}` +
          ` gamutMapping=${state.gamutMapping?.mode ?? 'none'}`,
      );
    }

    PerfTrace.begin('applyRenderState');
    renderer.applyRenderState(state);
    PerfTrace.end('applyRenderState');

    // Apply user rotation/flip via shader uniforms (replaces CSS transform)
    this.applyUserTransformToRenderer();

    // Skip re-render if same image, same dimensions, and no state changes.
    // The canvas already shows the correct content from the last render.
    const sameImage = this._lastRenderedImage?.deref() === image;
    const sameDims = displayWidth === this._lastRenderedWidth && displayHeight === this._lastRenderedHeight;
    if (!presentationChanged && sameImage && sameDims && !renderer.hasPendingStateChanges()) {
      this.activateGLHDRCanvas();
      PerfTrace.count('hdr.renderSkipped');
      return true;
    }

    // Render
    PerfTrace.begin('renderer.clear+render');
    renderer.clear(0, 0, 0, 1);
    renderer.renderImage(image, 0, 0, 1, 1);
    PerfTrace.end('renderer.clear+render');

    this.activateGLHDRCanvas();
    this._lastRenderedImage = new WeakRef(image);
    this._lastRenderedWidth = displayWidth;
    this._lastRenderedHeight = displayHeight;
    return true;
  }

  /**
   * Render multiple images in a tiled layout through the WebGL shader pipeline.
   *
   * Each tile is rendered into its own viewport region using gl.viewport()
   * and gl.scissor(). This is used for quad view and other multi-source
   * layout modes.
   *
   * @param tiles - Array of { image, viewport } entries to render
   * @param displayWidth - Total canvas width in pixels
   * @param displayHeight - Total canvas height in pixels
   * @returns true if rendering succeeded
   */
  renderTiledHDR(
    tiles: {
      image: import('../../core/image/Image').IPImage;
      viewport: import('../../nodes/groups/LayoutGroupNode').TileViewport;
    }[],
    displayWidth: number,
    displayHeight: number,
  ): boolean {
    if (this.isOCIOFloatStageActive() && this._isAsyncRenderer && this._glRenderer) {
      this.fallbackToSyncRenderer();
    }
    const renderer = this.ensureGLRenderer();
    if (!renderer || !this._glCanvas || tiles.length === 0) return false;

    // Activate WebGL canvas
    if (!this._hdrRenderActive) {
      this._glCanvas.style.display = 'block';
      this.hideWebGPUBlitCanvas();
      this.hideCanvas2DBlitCanvas();
      this.ctx.getImageCanvas().style.visibility = 'hidden';
      this._hdrRenderActive = true;
    }

    // Resize canvas buffer if needed
    if (this._glCanvas.width !== displayWidth || this._glCanvas.height !== displayHeight) {
      renderer.resize(displayWidth, displayHeight);
      if (this._glCanvas instanceof HTMLCanvasElement) {
        const dpr = window.devicePixelRatio || 1;
        const cssW = this._logicalWidth || Math.round(displayWidth / dpr);
        const cssH = this._logicalHeight || Math.round(displayHeight / dpr);
        this._glCanvas.style.width = `${cssW}px`;
        this._glCanvas.style.height = `${cssH}px`;
      }
    }

    // Build render state
    PerfTrace.begin('buildRenderState');
    const state = this.buildRenderState();
    const firstImage = tiles[0]!.image;
    const isHDROutput = renderer.getHDROutputMode() !== 'sdr';
    if (isHDROutput) {
      this.applyHDRDisplayOverrides(state);
    }
    this.applySceneLuminanceAnalysis(renderer, firstImage, state);
    if (!state.gamutMapping || state.gamutMapping.mode === 'off') {
      state.gamutMapping = this.detectGamutMapping(firstImage);
    }
    this.applyAutomaticColorPrimaries(renderer, firstImage);
    this.applyOCIOFloatStage(renderer, firstImage, state, !isHDROutput);
    PerfTrace.end('buildRenderState');

    PerfTrace.begin('applyRenderState');
    renderer.applyRenderState(state);
    PerfTrace.end('applyRenderState');

    // Apply user rotation/flip
    this.applyUserTransformToRenderer();

    // Render tiled
    PerfTrace.begin('renderer.clear+renderTiled');
    renderer.clear(0, 0, 0, 1);
    renderer.renderTiledImages(tiles);
    PerfTrace.end('renderer.clear+renderTiled');

    this._lastRenderedImage = null; // Invalidate single-image cache
    this._lastRenderedWidth = displayWidth;
    this._lastRenderedHeight = displayHeight;
    this._lastHDRBlitFrame = null;
    return true;
  }

  /**
   * Hybrid WebGL2 → WebGPU HDR blit render path.
   * Renders via WebGL2 FBO, reads float pixels, uploads to WebGPU HDR canvas.
   */
  private renderHDRWithWebGPUBlit(
    renderer: Renderer,
    image: IPImage,
    displayWidth: number,
    displayHeight: number,
  ): boolean {
    const presentationChanged = this._hdrPresentationTarget !== 'webgpu';

    // Ensure GL canvas is sized for FBO rendering (it stays hidden)
    if (this._glCanvas!.width !== displayWidth || this._glCanvas!.height !== displayHeight) {
      renderer.resize(displayWidth, displayHeight);
    }

    // Build render state with minimal HDR overrides. The shader encodes for
    // the WebGPU canvas itself (extended-range sRGB, see the readback below);
    // the user's SDR display transfer (sRGB, Rec.709, gamma) is not applied.
    // displayGamma and displayBrightness are preserved as user-facing
    // calibration knobs that apply as relative adjustments on all paths.
    PerfTrace.begin('blit.buildRenderState');
    const state = this.buildRenderState();
    this.applyHDRDisplayOverrides(state);

    // Preserve user tone mapping for all HDR sources (including HLG/PQ).
    // Input transfer is decoded to linear in the shader before tone mapping.
    this.applySceneLuminanceAnalysis(renderer, image, state);

    // Gamut mapping: only auto-detect when user hasn't explicitly configured it
    if (!state.gamutMapping || state.gamutMapping.mode === 'off') {
      state.gamutMapping = this.detectGamutMapping(image);
    }

    // Primaries follow the blit canvas color space ('srgb' or 'display-p3').
    const blit = this._webgpuBlit;
    this.applyAutomaticColorPrimaries(renderer, image, blit?.colorSpace === 'display-p3' ? 'display-p3' : 'srgb');
    // OCIO applies inside the float pipeline the blit reads back from.
    this.applyOCIOFloatStage(renderer, image, state, false);

    // Debug: log blit render state (once per image change)
    if (this._lastRenderedImage?.deref() !== image) {
      console.log(
        `[HDR Blit] state:` +
          ` toneMapping=${state.toneMappingState.enabled ? state.toneMappingState.operator : 'OFF'}` +
          ` displayTransfer=${state.displayColor.transferFunction}` +
          ` exposure=${state.colorAdjustments.exposure}` +
          ` gamma=${state.colorAdjustments.gamma}` +
          ` gamutMapping=${state.gamutMapping?.mode ?? 'none'}`,
      );
    }

    renderer.applyRenderState(state);
    PerfTrace.end('blit.buildRenderState');

    // Apply user rotation/flip via shader uniforms (replaces CSS transform)
    this.applyUserTransformToRenderer();

    // Skip re-render if same image, same dimensions, and no state changes.
    const sameImage = this._lastRenderedImage?.deref() === image;
    const sameDims = displayWidth === this._lastRenderedWidth && displayHeight === this._lastRenderedHeight;
    const hasPending = renderer.hasPendingStateChanges();
    if (!presentationChanged && sameImage && sameDims && !hasPending) {
      this.activateWebGPUHDRCanvas();
      PerfTrace.count('blit.renderSkipped');
      return true;
    }
    // Render to RGBA16F FBO and read float pixels.
    // Use sync readback when shader state changed (hasPending=true) so the user
    // sees immediate visual feedback after operator/setting changes. Use async
    // PBO readback (1-frame lag) only for continuous playback where the 16ms
    // latency is imperceptible but avoiding the 8-25ms GPU sync stall matters.
    PerfTrace.begin('blit.FBO+readPixels');
    const hasAsyncReadback = typeof renderer.renderImageToFloatAsync === 'function';
    const useAsync = hasAsyncReadback && !hasPending;
    const pixels = useAsync
      ? renderer.renderImageToFloatAsync!(image, displayWidth, displayHeight, OUTPUT_ENCODING_EXTENDED_SRGB)
      : renderer.renderImageToFloat!(image, displayWidth, displayHeight, OUTPUT_ENCODING_EXTENDED_SRGB);
    PerfTrace.end('blit.FBO+readPixels');
    if (!pixels) return false;

    this._lastHDRBlitFrame = {
      data: pixels,
      width: displayWidth,
      height: displayHeight,
      encoding: OUTPUT_ENCODING_EXTENDED_SRGB,
    };

    // Upload to WebGPU HDR canvas
    PerfTrace.begin('blit.webgpuUpload');
    this._webgpuBlit!.uploadAndDisplay(pixels, displayWidth, displayHeight);
    PerfTrace.end('blit.webgpuUpload');

    this._lastRenderedImage = new WeakRef(image);
    this._lastRenderedWidth = displayWidth;
    this._lastRenderedHeight = displayHeight;

    // Show WebGPU canvas, hide GL canvas and Canvas2D blit canvas
    const blitCanvas = this._webgpuBlit!.getCanvas();
    this.activateWebGPUHDRCanvas();

    // Apply CSS sizing to match logical (CSS) dimensions — without this,
    // the canvas at physical pixel size appears too large on retina displays.
    const dpr = window.devicePixelRatio || 1;
    const cssW = this._logicalWidth || Math.round(displayWidth / dpr);
    const cssH = this._logicalHeight || Math.round(displayHeight / dpr);
    blitCanvas.style.width = `${cssW}px`;
    blitCanvas.style.height = `${cssH}px`;

    return true;
  }

  /**
   * Hybrid WebGL2 → Canvas2D HDR blit render path.
   * Renders via WebGL2 FBO, reads float pixels, uploads to Canvas2D HDR canvas.
   * Last-resort fallback when WebGPU blit is not available.
   */
  private renderHDRWithCanvas2DBlit(
    renderer: Renderer,
    image: IPImage,
    displayWidth: number,
    displayHeight: number,
  ): boolean {
    const presentationChanged = this._hdrPresentationTarget !== 'canvas2d';

    // Ensure GL canvas is sized for FBO rendering (it stays hidden)
    if (this._glCanvas!.width !== displayWidth || this._glCanvas!.height !== displayHeight) {
      renderer.resize(displayWidth, displayHeight);
    }

    // Build render state with minimal HDR overrides. The shader encodes for
    // the Canvas2D color space (see the readback below); the user's SDR display
    // transfer is not applied.
    // displayGamma and displayBrightness are preserved as user-facing
    // calibration knobs that apply as relative adjustments on all paths.
    PerfTrace.begin('canvas2dBlit.buildRenderState');
    const state = this.buildRenderState();
    this.applyHDRDisplayOverrides(state);

    // Preserve user tone mapping for all HDR sources (including HLG/PQ).
    // Input transfer is decoded to linear in the shader before tone mapping.
    this.applySceneLuminanceAnalysis(renderer, image, state);

    // Gamut mapping: only auto-detect when user hasn't explicitly configured it
    if (!state.gamutMapping || state.gamutMapping.mode === 'off') {
      state.gamutMapping = this.detectGamutMapping(image);
    }

    // Encoding and primaries follow the Canvas2D color space: 'srgb-linear'
    // takes linear sRGB-primaries light, 'rec2100-hlg' takes an HLG signal on
    // BT.2020 primaries.
    const canvas2dColorSpace = this._canvas2dBlit?.colorSpace ?? 'srgb-linear';
    const canvas2dEncoding = outputEncodingForCanvasColorSpace(canvas2dColorSpace);
    this.applyAutomaticColorPrimaries(renderer, image, canvas2dColorSpace.startsWith('rec2100') ? 'rec2020' : 'srgb');
    // OCIO applies inside the float pipeline the blit reads back from.
    this.applyOCIOFloatStage(renderer, image, state, false);

    // Debug: log canvas2d blit render state (once per image change)
    if (this._lastRenderedImage?.deref() !== image) {
      console.log(
        `[Canvas2D Blit] state:` +
          ` toneMapping=${state.toneMappingState.enabled ? state.toneMappingState.operator : 'OFF'}` +
          ` displayTransfer=${state.displayColor.transferFunction}` +
          ` exposure=${state.colorAdjustments.exposure}` +
          ` gamma=${state.colorAdjustments.gamma}` +
          ` gamutMapping=${state.gamutMapping?.mode ?? 'none'}`,
      );
    }

    renderer.applyRenderState(state);
    PerfTrace.end('canvas2dBlit.buildRenderState');

    // Apply user rotation/flip via shader uniforms (replaces CSS transform)
    this.applyUserTransformToRenderer();

    // Skip re-render if same image, same dimensions, and no state changes.
    const sameImage = this._lastRenderedImage?.deref() === image;
    const sameDims = displayWidth === this._lastRenderedWidth && displayHeight === this._lastRenderedHeight;
    const hasPending = renderer.hasPendingStateChanges();
    if (!presentationChanged && sameImage && sameDims && !hasPending) {
      this.activateCanvas2DHDRCanvas();
      PerfTrace.count('canvas2dBlit.renderSkipped');
      return true;
    }

    // Render to RGBA16F FBO and read float pixels.
    // Use sync readback when shader state changed (hasPending=true) so the user
    // sees immediate visual feedback after operator/setting changes. Use async
    // PBO readback (1-frame lag) only for continuous playback.
    PerfTrace.begin('canvas2dBlit.FBO+readPixels');
    const hasAsyncReadback = typeof renderer.renderImageToFloatAsync === 'function';
    const useAsync = hasAsyncReadback && !hasPending;
    const pixels = useAsync
      ? renderer.renderImageToFloatAsync!(image, displayWidth, displayHeight, canvas2dEncoding)
      : renderer.renderImageToFloat!(image, displayWidth, displayHeight, canvas2dEncoding);
    PerfTrace.end('canvas2dBlit.FBO+readPixels');
    if (!pixels) return false;

    this._lastHDRBlitFrame = {
      data: pixels,
      width: displayWidth,
      height: displayHeight,
      encoding: canvas2dEncoding,
    };

    // Upload to Canvas2D HDR canvas
    PerfTrace.begin('canvas2dBlit.putImageData');
    this._canvas2dBlit!.uploadAndDisplay(pixels, displayWidth, displayHeight);
    PerfTrace.end('canvas2dBlit.putImageData');

    this._lastRenderedImage = new WeakRef(image);
    this._lastRenderedWidth = displayWidth;
    this._lastRenderedHeight = displayHeight;

    // Show Canvas2D canvas, hide GL canvas
    const blitCanvas = this._canvas2dBlit!.getCanvas();
    this.activateCanvas2DHDRCanvas();

    // Apply CSS sizing to match logical (CSS) dimensions
    const dpr = window.devicePixelRatio || 1;
    const cssW = this._logicalWidth || Math.round(displayWidth / dpr);
    const cssH = this._logicalHeight || Math.round(displayHeight / dpr);
    blitCanvas.style.width = `${cssW}px`;
    blitCanvas.style.height = `${cssH}px`;

    return true;
  }

  private activateGLHDRCanvas(): void {
    if (!this._glCanvas) return;
    this._glCanvas.style.display = 'block';
    this.hideWebGPUBlitCanvas();
    this.hideCanvas2DBlitCanvas();
    this.ctx.getImageCanvas().style.visibility = 'hidden';
    this._hdrRenderActive = true;
    this._hdrPresentationTarget = 'gl';
  }

  private activateWebGPUHDRCanvas(): void {
    if (!this._glCanvas || !this._webgpuBlit) return;
    this._glCanvas.style.display = 'none';
    this._webgpuBlit.getCanvas().style.display = 'block';
    this.hideCanvas2DBlitCanvas();
    this.ctx.getImageCanvas().style.visibility = 'hidden';
    this._hdrRenderActive = true;
    this._hdrPresentationTarget = 'webgpu';
  }

  private activateCanvas2DHDRCanvas(): void {
    if (!this._glCanvas || !this._canvas2dBlit) return;
    this._glCanvas.style.display = 'none';
    this._canvas2dBlit.getCanvas().style.display = 'block';
    this.hideWebGPUBlitCanvas();
    this.ctx.getImageCanvas().style.visibility = 'hidden';
    this._hdrRenderActive = true;
    this._hdrPresentationTarget = 'canvas2d';
  }

  /**
   * Apply user rotation/flip transform via shader uniforms on the renderer.
   * This replaces the old CSS transform approach, ensuring the GL buffer
   * contains the correctly rotated/flipped pixels (no CSS layout issues).
   */
  private applyUserTransformToRenderer(): void {
    const renderer = this._glRenderer;
    if (!renderer || typeof (renderer as Renderer).setUserTransform !== 'function') return;
    const { rotation, flipH, flipV } = this.ctx.getTransformManager().transform;
    (renderer as Renderer).setUserTransform(rotation, flipH, flipV);
  }

  /**
   * Initialize the WebGPU HDR blit module lazily.
   * Called when HDR content is detected and WebGPU HDR is available but WebGL2
   * has no native HDR output.
   */
  async initWebGPUHDRBlit(): Promise<void> {
    if (this._webgpuBlit || this._webgpuBlitInitializing || this._webgpuBlitFailed) return;
    this._webgpuBlitInitializing = true;

    try {
      const blit = new WebGPUHDRBlit();
      // Present in display-p3 on wide-gamut displays so P3/2020 content is not
      // clipped to sRGB primaries; the shader matches primaries to blit.colorSpace.
      const wideGamut = this._capabilities?.displayGamut === 'p3' || this._capabilities?.displayGamut === 'rec2020';
      await blit.initialize({ colorSpace: wideGamut ? 'display-p3' : 'srgb' });
      this._webgpuBlit = blit;

      // Insert WebGPU canvas before the paint canvas so annotations overlay it
      const container = this.ctx.getCanvasContainer();
      const paintCanvas = this.ctx.getPaintCanvas();
      container.insertBefore(blit.getCanvas(), paintCanvas);

      console.log('[Viewer] WebGPU HDR blit initialized');

      // If there's already a worker proxy renderer, switch to sync now
      // so the next render uses the blit path with renderImageToFloat.
      if (this._isAsyncRenderer) {
        console.log('[Viewer] Blit ready, switching from worker to sync renderer');
        this.fallbackToSyncRenderer();
      }

      // Trigger a re-render so the current HDR content (if any) is re-rendered
      // through the blit path.
      this.ctx.scheduleRender();
    } catch (e) {
      logger.warn('[Viewer] WebGPU HDR blit init failed:', e);
      this._webgpuBlitFailed = true;
    } finally {
      this._webgpuBlitInitializing = false;
    }
  }

  /**
   * Initialize the Canvas2D HDR blit module lazily.
   * Called as a last-resort fallback when both WebGL2 native HDR and WebGPU
   * HDR blit are unavailable but the display supports HDR.
   */
  async initCanvas2DHDRBlit(): Promise<void> {
    if (this._canvas2dBlit || this._canvas2dBlitInitializing || this._canvas2dBlitFailed) return;
    this._canvas2dBlitInitializing = true;

    try {
      const blit = new Canvas2DHDRBlit();
      blit.initialize();
      this._canvas2dBlit = blit;

      // Insert Canvas2D canvas before the paint canvas so annotations overlay it
      const container = this.ctx.getCanvasContainer();
      const paintCanvas = this.ctx.getPaintCanvas();
      container.insertBefore(blit.getCanvas(), paintCanvas);

      console.log('[Viewer] Canvas2D HDR blit initialized');

      // If there's already a worker proxy renderer, switch to sync now
      // so the next render uses the blit path with renderImageToFloat.
      if (this._isAsyncRenderer) {
        console.log('[Viewer] Canvas2D blit ready, switching from worker to sync renderer');
        this.fallbackToSyncRenderer();
      }

      // Trigger a re-render so the current HDR content (if any) is re-rendered
      // through the blit path.
      this.ctx.scheduleRender();
    } catch (e) {
      logger.warn('[Viewer] Canvas2D HDR blit init failed:', e);
      this._canvas2dBlitFailed = true;
    } finally {
      this._canvas2dBlitInitializing = false;
    }
  }

  /** Hide the WebGPU blit canvas if it exists. */
  private hideWebGPUBlitCanvas(): void {
    if (this._webgpuBlit) {
      this._webgpuBlit.getCanvas().style.display = 'none';
    }
  }

  /** Hide the Canvas2D blit canvas if it exists. */
  private hideCanvas2DBlitCanvas(): void {
    if (this._canvas2dBlit) {
      this._canvas2dBlit.getCanvas().style.display = 'none';
    }
  }

  /**
   * Free the GPU texture of an image that is no longer shown. The worker
   * renderer uploads copies and frees their textures itself.
   */
  releaseImageTexture(image: IPImage): void {
    if (!this._isAsyncRenderer) this._glRenderer?.releaseImageTexture(image);
  }

  /**
   * Deactivate HDR WebGL rendering mode, restoring the 2D canvas.
   */
  deactivateHDRMode(): void {
    if (!this._glCanvas) return;
    this._glCanvas.style.display = 'none';
    this._glCanvas.style.transform = ''; // Clear any stale CSS transform
    this.hideWebGPUBlitCanvas();
    this.hideCanvas2DBlitCanvas();
    this.ctx.getImageCanvas().style.visibility = 'visible';
    this._hdrRenderActive = false;
    this._hdrPresentationTarget = null;
    this._lastRenderedImage = null; // Invalidate render cache
    this._lastHDRBlitFrame = null;
  }

  /**
   * Deactivate SDR WebGL rendering mode, restoring the 2D canvas and CSS filters.
   */
  deactivateSDRWebGLMode(): void {
    if (!this._glCanvas) return;
    this._glCanvas.style.display = 'none';
    this._glCanvas.style.transform = ''; // Clear any stale CSS transform
    this.ctx.getImageCanvas().style.visibility = 'visible';
    this._sdrWebGLRenderActive = false;
    this._lastHDRBlitFrame = null;
    // Restore CSS filters for the 2D canvas path
    this.ctx.applyColorFilters();
  }

  /**
   * Check if any GPU-supported shader effects are active that justify routing
   * SDR content through the WebGL pipeline instead of the 2D canvas path.
   *
   * Effects supported in the GPU shader:
   * - exposure, gamma, saturation, contrast, brightness, temperature, tint
   * - hue rotation, tone mapping, color inversion, channel isolation
   * - CDL, curves, color wheels, false color, zebra stripes, 3D LUT
   * - display color management, background pattern
   * - highlights/shadows/whites/blacks, vibrance, clarity, sharpen
   * - HSL qualifier (secondary color correction)
   */
  hasGPUShaderEffectsActive(): boolean {
    const colorPipeline = this.ctx.getColorPipeline();
    const adj = colorPipeline.colorAdjustments;
    // Basic color adjustments
    if (adj.exposure !== 0) return true;
    if (adj.gamma !== 1) return true;
    if (adj.saturation !== 1) return true;
    if (adj.contrast !== 1) return true;
    if (adj.brightness !== 0) return true;
    if (adj.temperature !== 0) return true;
    if (adj.tint !== 0) return true;
    if (!isIdentityHueRotation(adj.hueRotation)) return true;

    // Tone mapping
    if (this.ctx.isToneMappingEnabled()) return true;

    // Color inversion
    if (colorPipeline.colorInversionEnabled) return true;

    // Channel isolation
    if (this.ctx.getChannelMode() !== 'rgb') return true;

    // CDL
    if (!isDefaultCDL(colorPipeline.cdlValues)) return true;

    // Curves
    if (!isDefaultCurves(colorPipeline.curvesData)) return true;

    // Color wheels
    if (this.ctx.getColorWheels().hasAdjustments()) return true;

    // False color
    if (this.ctx.getFalseColor().isEnabled()) return true;

    // Zebra stripes
    if (this.ctx.getZebraStripes().isEnabled()) return true;

    // 3D LUT
    if (colorPipeline.currentLUT && colorPipeline.lutIntensity > 0) return true;

    // Display color management
    if (isDisplayStateActive(colorPipeline.displayColorState)) return true;

    // Phase 1B: New GPU shader effects
    // Highlights/shadows/whites/blacks
    if (adj.highlights !== 0 || adj.shadows !== 0 || adj.whites !== 0 || adj.blacks !== 0) return true;
    // Vibrance
    if (adj.vibrance !== 0) return true;
    // Clarity
    if (adj.clarity !== 0) return true;
    // Sharpen
    if (this.ctx.getFilterSettings().sharpen > 0) return true;
    // HSL qualifier
    if (this.ctx.getHSLQualifier().isEnabled()) return true;

    // Deinterlace
    const di = this.ctx.getDeinterlaceParams();
    if (di.enabled && di.method !== 'weave') return true;

    // Film emulation
    const fe = this.ctx.getFilmEmulationParams();
    if (fe.enabled && fe.intensity > 0) return true;

    // Perspective correction
    if (isPerspectiveActive(this.ctx.getPerspectiveParams())) return true;

    // Gamut mapping
    const gm = this.ctx.getGamutMappingState();
    if (gm.mode !== 'off' && gm.sourceGamut !== gm.targetGamut) return true;

    return false;
  }

  /**
   * Check if any CPU-only effects are active that are not in the GPU shader.
   * When these are active, the SDR path must fall back to the 2D canvas + pixel
   * processing pipeline to get correct results.
   *
   * After Phase 1B, the only remaining CPU-only effect is blur (applied via CSS
   * filter which doesn't work with the GL canvas).
   */
  hasCPUOnlyEffectsActive(): boolean {
    // Blur (applied via CSS filter which doesn't work with the GL canvas)
    if (this.ctx.getFilterSettings().blur > 0) return true;
    // Noise reduction currently runs in the CPU 2D pipeline.
    if (isNoiseReductionActive(this.ctx.getNoiseReductionParams())) return true;
    return false;
  }

  /**
   * Check if deinterlace or film emulation are active.
   * These effects have both CPU and GPU (shader) implementations.
   * The GPU shader handles them for the HDR path; this helper is used
   * by the SDR path to decide whether to route through GPU rendering.
   */
  hasDeinterlaceOrFilmEmulationActive(): boolean {
    const di = this.ctx.getDeinterlaceParams();
    if (di.enabled && di.method !== 'weave') return true;
    const fe = this.ctx.getFilmEmulationParams();
    if (fe.enabled && fe.intensity > 0) return true;
    return false;
  }

  /**
   * Render an SDR source through the WebGL shader pipeline for GPU-accelerated
   * effects processing. This avoids the slow CPU pixel processing path for
   * effects that are supported in the fragment shader.
   *
   * Returns true if the SDR content was rendered via WebGL, false if the caller
   * should fall back to the 2D canvas path.
   */
  renderSDRWithWebGL(
    source: HTMLVideoElement | HTMLCanvasElement | OffscreenCanvas | HTMLImageElement | ImageBitmap,
    displayWidth: number,
    displayHeight: number,
  ): boolean {
    const renderer = this.ensureGLRenderer();
    if (!renderer || !this._glCanvas) return false;

    // Activate WebGL canvas (show GL canvas, hide 2D canvas)
    if (!this._sdrWebGLRenderActive) {
      this._glCanvas.style.display = 'block';
      this.ctx.getImageCanvas().style.visibility = 'hidden';
      this._sdrWebGLRenderActive = true;
      this.ctx.applyColorFilters();
    }

    // Resize canvas buffer if needed. displayWidth/Height may be quality-reduced
    // during interaction (50% of physical) — the browser upscales via CSS sizing.
    if (this._glCanvas.width !== displayWidth || this._glCanvas.height !== displayHeight) {
      renderer.resize(displayWidth, displayHeight);
      // CSS always uses full logical dims (set by resizeIfActive), not reduced render dims
      if (this._glCanvas instanceof HTMLCanvasElement) {
        const dpr = window.devicePixelRatio || 1;
        const cssW = this._logicalWidth || Math.round(displayWidth / dpr);
        const cssH = this._logicalHeight || Math.round(displayHeight / dpr);
        this._glCanvas.style.width = `${cssW}px`;
        this._glCanvas.style.height = `${cssH}px`;
      }
    }

    // Sync all render state (SDR: use as configured, no overrides)
    renderer.applyRenderState(this.buildRenderState());

    // SDR sources get OCIO on the canvas path (the viewer never routes them
    // here while OCIO is on); drop a float-stage LUT left by an HDR source.
    if (typeof (renderer as Partial<Renderer>).setOCIOLUT === 'function') {
      renderer.setOCIOLUT(null);
    }

    // SDR frames are display-encoded sRGB: the primaries matrices left over
    // from an HDR source (e.g. BT.2020 -> 709, 709 -> P3) must not touch them.
    // Gamut conversion for a P3 drawing buffer happens at texture upload.
    // A rec2100 buffer is the exception: renderSDRFrame linearizes SDR frames
    // there and needs the 709 -> 2020 matrix (it sets it itself; matching it
    // here keeps the primaries uniforms from being re-dirtied every frame).
    if (typeof (renderer as Partial<Renderer>).setColorPrimaries === 'function') {
      const rec2100 = this.getDrawingBufferColorSpace(renderer) === 'rec2020';
      renderer.setColorPrimaries(undefined, rec2100 ? 'rec2020' : 'srgb');
    }

    // Apply user rotation/flip via shader uniforms (replaces CSS transform)
    this.applyUserTransformToRenderer();

    // Render
    renderer.clear(0, 0, 0, 1);
    const result = renderer.renderSDRFrame(source);

    if (!result) {
      // WebGL rendering failed - deactivate and let caller fall back to 2D canvas
      this.deactivateSDRWebGLMode();
      return false;
    }

    return true;
  }

  /**
   * Render one frame through the viewer's shader pipeline for export, at an
   * explicit size (the source resolution, after rotation) instead of the
   * display size.
   *
   * - `target: 'display'` gives SDR display-encoded pixels in [0,1] in
   *   `outputColorSpace` (OUTPUT_ENCODING_DISPLAY with the SDR clamp): the
   *   grading, LUTs, tone mapping and display transfer of the SDR viewer.
   * - `target: 'scene-linear'` gives unclamped linear light (1.0 = SDR
   *   reference white) for EXR: the grading and LUTs, without tone mapping,
   *   display transfer/gamma/brightness or diagnostic overlays. Primaries
   *   follow the source gamut (BT.2020, P3 or BT.709).
   *
   * The background pattern is never baked in, so alpha survives.
   *
   * When the viewer renders on the main thread its own Renderer is used, so
   * the export sees exactly the state the screen sees. When the viewer uses
   * the worker renderer (or no GL renderer yet) a main-thread Renderer is
   * created for export, given the same RenderState, and kept for a short
   * while so sequence exports do not recompile the shader per frame.
   *
   * Returns null when no GL path is available; callers fall back to the
   * 2D-canvas export.
   */
  async renderFrameForExport(
    input: ExportFrameInput,
    width: number,
    height: number,
    target: ExportFrameTarget,
    outputColorSpace: 'srgb' | 'display-p3' = 'srgb',
  ): Promise<ExportedFrame | null> {
    const renderer = await this.getExportRenderer();
    if (!renderer) return null;
    const usesViewerRenderer = renderer === this._glRenderer;
    const image = input.kind === 'image' ? input.image : null;

    // A main-thread export renderer has its own GL context: the image's cached
    // texture handle (if any) belongs to another context and must neither be
    // bound there nor be replaced by one from the export context.
    const savedTexture =
      !usesViewerRenderer && image ? { texture: image.texture, dirty: image.textureNeedsUpdate } : null;
    if (savedTexture && image) {
      image.texture = null;
      image.textureNeedsUpdate = true;
    }

    let data: Float32Array | null;
    let colorSpace: ExportedFrame['colorSpace'] = outputColorSpace;
    try {
      const state = this.buildRenderState();
      // A viewing aid: exports keep their alpha instead of the viewer backdrop.
      state.backgroundPattern = { ...DEFAULT_BACKGROUND_PATTERN_STATE };
      if (target === 'scene-linear') {
        neutralizeDisplayStages(state);
        const primaries = image?.metadata?.colorPrimaries;
        colorSpace = primaries === 'bt2020' ? 'rec2020' : primaries === 'p3' ? 'display-p3' : 'srgb';
      } else if (image && (!state.gamutMapping || state.gamutMapping.mode === 'off')) {
        state.gamutMapping = this.detectGamutMapping(image, outputColorSpace);
      }
      if (image) {
        this.applySceneLuminanceForExport(renderer, image, state, usesViewerRenderer);
      }

      renderer.applyRenderState(state);
      const { rotation, flipH, flipV } = this.ctx.getTransformManager().transform;
      renderer.setUserTransform(rotation, flipH, flipV);
      if (!usesViewerRenderer) {
        renderer.setTextureFilterMode(this._glRenderer?.getTextureFilterMode() ?? 'linear');
        if (this._sphericalProjection) renderer.setSphericalProjection(this._sphericalProjection);
        renderer.setHDRHeadroom(this._hdrHeadroom ?? 1);
      }

      const source = input.kind === 'image' ? input.image : input.source;
      data = renderer.renderFrameForExport(source, width, height, {
        encoding: target === 'scene-linear' ? OUTPUT_ENCODING_LINEAR : OUTPUT_ENCODING_DISPLAY,
        outputMode: target === 'scene-linear' ? 'hdr' : 'sdr',
        outputColorSpace: colorSpace,
      });
    } finally {
      if (savedTexture && image) {
        renderer.releaseImageTexture(image);
        image.texture = savedTexture.texture;
        image.textureNeedsUpdate = savedTexture.dirty;
      }
      if (usesViewerRenderer) {
        // The export left its state and primaries on the viewer's renderer;
        // make the next frame re-apply the viewer state and redraw.
        this.invalidateRenderCache();
        this.ctx.scheduleRender();
      } else {
        this.scheduleExportRendererRelease();
      }
    }
    return data ? { data, width, height, colorSpace } : null;
  }

  /** The renderer export draws with: the viewer's sync Renderer, or a main-thread one. */
  private async getExportRenderer(): Promise<Renderer | null> {
    const viewerRenderer = this._glRenderer;
    if (viewerRenderer && !this._isAsyncRenderer && typeof viewerRenderer.renderFrameForExport === 'function') {
      if (viewerRenderer.isContextLost()) return null;
      return viewerRenderer;
    }
    if (this._exportRenderer) return this._exportRenderer;
    if (typeof document === 'undefined') return null;
    try {
      const renderer = createRenderer(DEFAULT_CAPABILITIES) as Renderer;
      if (typeof renderer.renderFrameForExport !== 'function') {
        // Only the WebGL2 Renderer implements the export render.
        renderer.dispose();
        return null;
      }
      renderer.initialize(document.createElement('canvas'), DEFAULT_CAPABILITIES);
      await renderer.initAsync();
      if (this._exportRenderer) {
        // A concurrent export created one first; keep a single instance.
        renderer.dispose();
        return this._exportRenderer;
      }
      this._exportRenderer = renderer;
      return renderer;
    } catch (e) {
      logger.warn('Export renderer init failed; falling back to the 2D export path:', e);
      return null;
    }
  }

  private scheduleExportRendererRelease(): void {
    if (this._exportRendererReleaseTimer !== null) clearTimeout(this._exportRendererReleaseTimer);
    this._exportRendererReleaseTimer = setTimeout(() => this.releaseExportRenderer(), EXPORT_RENDERER_IDLE_MS);
  }

  /** Dispose the main-thread export renderer, if one was created. */
  releaseExportRenderer(): void {
    if (this._exportRendererReleaseTimer !== null) {
      clearTimeout(this._exportRendererReleaseTimer);
      this._exportRendererReleaseTimer = null;
    }
    this._exportRenderer?.dispose();
    this._exportRenderer = null;
  }

  /**
   * Auto-exposure and Drago inputs for an export render. Auto-exposure uses
   * the exposure the viewer has adapted to (no temporal update); Drago gets
   * scene statistics of the exported image.
   */
  private applySceneLuminanceForExport(
    renderer: Renderer,
    image: IPImage,
    state: RenderState,
    usesViewerRenderer: boolean,
  ): void {
    if (this._autoExposureState.enabled) {
      const exposure = this._autoExposureController.currentExposure + state.colorAdjustments.exposure;
      state.colorAdjustments = { ...state.colorAdjustments, exposure };
    }
    if (!state.toneMappingState.enabled || state.toneMappingState.operator !== 'drago') return;

    const gl = renderer.getContext();
    if (!gl) return;
    const analyzer = usesViewerRenderer
      ? (this._luminanceAnalyzer ??= new LuminanceAnalyzer(gl))
      : new LuminanceAnalyzer(gl);
    try {
      const texture = renderer.ensureImageTexture(image);
      if (!texture) return;
      const inputTransfer = this.getInputTransferCode(image);
      const stats = analyzer.computeLuminanceStats(texture, inputTransfer);
      const drMultiplier = inputTransfer === 2 ? 10 : inputTransfer === 1 ? 6 : 4;
      state.toneMappingState = {
        ...state.toneMappingState,
        dragoLwa: stats.avg,
        dragoLmax: stats.linearAvg * drMultiplier,
      };
    } finally {
      if (!usesViewerRenderer) analyzer.dispose();
    }
  }

  /**
   * Resize the GL canvas/renderer if HDR or SDR WebGL mode is active.
   * Called from Viewer.setCanvasSize() with physical (DPR-scaled) dimensions.
   * logicalWidth/logicalHeight are the exact CSS display dimensions (avoids
   * rounding drift from physical / DPR back-computation).
   */
  resizeIfActive(width: number, height: number, logicalWidth?: number, logicalHeight?: number): void {
    // Store logical dims for use in render methods
    if (logicalWidth !== undefined && logicalHeight !== undefined) {
      this._logicalWidth = logicalWidth;
      this._logicalHeight = logicalHeight;
    }
    if (this._glCanvas && (this._hdrRenderActive || this._sdrWebGLRenderActive) && this._glRenderer) {
      this._glRenderer.resize(width, height);
      // Use exact logical dims when provided, fall back to physical / DPR
      const dpr = window.devicePixelRatio || 1;
      const cssW = logicalWidth ?? Math.round(width / dpr);
      const cssH = logicalHeight ?? Math.round(height / dpr);
      if (this._glCanvas instanceof HTMLCanvasElement) {
        this._glCanvas.style.width = `${cssW}px`;
        this._glCanvas.style.height = `${cssH}px`;
      }
      // Also resize blit canvases if active (HDR blit path)
      if (this._webgpuBlit?.initialized && this._hdrRenderActive) {
        const blitCanvas = this._webgpuBlit.getCanvas();
        blitCanvas.style.width = `${cssW}px`;
        blitCanvas.style.height = `${cssH}px`;
      }
      if (this._canvas2dBlit?.initialized && this._hdrRenderActive) {
        const blitCanvas = this._canvas2dBlit.getCanvas();
        blitCanvas.style.width = `${cssW}px`;
        blitCanvas.style.height = `${cssH}px`;
      }
    }
  }

  /**
   * Return the GPU's MAX_TEXTURE_SIZE, or a safe default if no GL context exists.
   */
  getMaxTextureSize(): number {
    if (this._glRenderer) {
      const gl = (this._glRenderer as any).gl;
      if (gl) return gl.getParameter(gl.MAX_TEXTURE_SIZE) || 16384;
    }
    return 16384;
  }

  // =========================================================================
  // Delegation methods — forward to the underlying Renderer when available.
  // These let Viewer.ts avoid reaching through two layers of indirection.
  // =========================================================================

  setColorAdjustments(adj: ColorAdjustments): void {
    this._glRenderer?.setColorAdjustments(adj);
  }

  setColorInversion(inv: boolean): void {
    this._glRenderer?.setColorInversion(inv);
  }

  setPremultMode(mode: number): void {
    this._glRenderer?.setPremultMode(mode);
  }

  setFilterMode(mode: TextureFilterMode): void {
    this._glRenderer?.setTextureFilterMode(mode);
  }

  getFilterMode(): TextureFilterMode {
    return this._glRenderer?.getTextureFilterMode() ?? 'linear';
  }

  setSphericalProjection(state: { enabled: boolean; fov: number; aspect: number; yaw: number; pitch: number }): void {
    this._sphericalProjection = { ...state };
    this._glRenderer?.setSphericalProjection(state);
  }

  setToneMappingState(state: ToneMappingState): void {
    this._glRenderer?.setToneMappingState(state);
  }

  setDisplayColorState(state: {
    transferFunction: number;
    displayGamma: number;
    displayBrightness: number;
    customGamma: number;
  }): void {
    this._glRenderer?.setDisplayColorState(state);
  }

  setHDRHeadroom(headroom: number): void {
    if (!Number.isFinite(headroom) || headroom <= 0) return;
    this._hdrHeadroom = headroom;
    this._glRenderer?.setHDRHeadroom(headroom);
  }

  setLinearize(state: import('../../core/types/color').LinearizeState): void {
    this._glRenderer?.setLinearize(state);
  }

  setOutOfRange(mode: number): void {
    this._glRenderer?.setOutOfRange(mode);
  }

  setChannelSwizzle(swizzle: import('../../core/types/color').ChannelSwizzle): void {
    this._glRenderer?.setChannelSwizzle(swizzle);
  }

  /**
   * Dispose all GL resources (renderer, worker proxy, WebGPU blit, canvas reference).
   */
  dispose(): void {
    this.releaseExportRenderer();

    // Cleanup render worker proxy (Phase 4)
    if (this._renderWorkerProxy) {
      this._renderWorkerProxy.dispose();
      this._renderWorkerProxy = null;
      this._isAsyncRenderer = false;
      this._glRenderer = null; // Same object as proxy; already disposed above
    }

    // Cleanup WebGL HDR renderer
    if (this._glRenderer) {
      this._glRenderer.dispose();
      this._glRenderer = null;
    }
    // MED-55 P-pre-1: drop any in-flight init promise reference so the GC
    // can reclaim the disposed renderer captured by the .then closure.
    this._glRendererInitPromise = null;

    // Cleanup WebGPU HDR blit
    if (this._webgpuBlit) {
      this._webgpuBlit.dispose();
      this._webgpuBlit = null;
    }

    // Cleanup Canvas2D HDR blit
    if (this._canvas2dBlit) {
      this._canvas2dBlit.dispose();
      this._canvas2dBlit = null;
    }

    // Cleanup luminance analyzer
    if (this._luminanceAnalyzer) {
      this._luminanceAnalyzer.dispose();
      this._luminanceAnalyzer = null;
    }

    this._autoExposureController.reset();
    this._glCanvas = null;
    this._hdrPresentationTarget = null;
    this._lastRenderedImage = null;
    this._lastHDRBlitFrame = null;
  }
}
