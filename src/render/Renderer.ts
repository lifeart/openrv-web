import { type IPImage, type DataType, type ColorPrimaries } from '../core/image/Image';
import { ShaderProgram } from './ShaderProgram';
import { getRotationMatrix2x2, normalizeAngle } from '../utils/rotation';
import type {
  ColorAdjustments,
  ColorWheelsState,
  ChannelMode,
  HSLQualifierState,
  LinearizeState,
  ChannelSwizzle,
} from '../core/types/color';
import type {
  ToneMappingState,
  ZebraState,
  HighlightsShadowsState,
  VibranceState,
  ClarityState,
  SharpenState,
  FalseColorState,
  GamutMappingState,
} from '../core/types/effects';
import type { BackgroundPatternState } from '../core/types/background';
import type { TextureFilterMode } from '../core/types/filter';
import type { DisplayCapabilities } from '../color/DisplayCapabilities';
import type { RendererBackend, TextureHandle } from './RendererBackend';
import type { TileViewport } from '../nodes/groups/LayoutGroupNode';
import type { CDLValues } from '../color/CDL';
import type { CurveLUTs } from '../color/ColorCurves';
import type { RenderState, DisplayColorConfig } from './RenderState';
import type { OCIOPipelineResult } from '../color/wasm/OCIOWasmPipeline';
import { Logger } from '../utils/Logger';
import { RenderError } from '../core/errors';
import { ShaderStateManager } from './ShaderStateManager';
import { PerfTrace } from '../utils/PerfTrace';
import vertexShaderSource from './shaders/viewer.vert.glsl?raw';
import fragmentShaderSource from './shaders/viewer.frag.glsl?raw';
import type { TextureCallbacks } from './ShaderStateManager';
import type { StateAccessor } from './StateAccessor';
import {
  INPUT_TRANSFER_SRGB,
  INPUT_TRANSFER_HLG,
  INPUT_TRANSFER_PQ,
  INPUT_TRANSFER_SMPTE240M,
  INPUT_TRANSFER_SRGB_TO_LINEAR,
  OUTPUT_MODE_SDR,
  OUTPUT_MODE_HDR,
  OUTPUT_ENCODING_DISPLAY,
  OUTPUT_ENCODING_LINEAR,
  outputEncodingForHDRMode,
  type OutputEncodingCode,
  DISPLAY_TRANSFER_LINEAR,
  LUT_1D_SIZE,
  RGBA_CHANNELS,
  RGB_CHANNELS,
} from '../config/RenderConfig';

const log = new Logger('Renderer');

/** Determine if an image requires RGBA16F scope FBO (HDR) or can use RGBA8 (SDR). */
export function isHDRContent(image: IPImage): boolean {
  if (image.dataType === 'float32' || image.dataType === 'uint16') return true;
  if (image.videoFrame) return true;
  const tf = image.metadata?.transferFunction;
  if (tf === 'hlg' || tf === 'pq' || tf === 'smpte240m') return true;
  return false;
}

/** Display-encoded sources the SDR render path accepts. */
export type SDRFrameSource = HTMLVideoElement | HTMLCanvasElement | OffscreenCanvas | HTMLImageElement | ImageBitmap;

/**
 * Target of an export render (see Renderer.renderFrameForExport).
 *
 * - `outputMode: 'sdr'` matches the SDR viewer: values are clamped to [0,1]
 *   and tone mapping targets a headroom of 1.0.
 * - `outputMode: 'hdr'` keeps values above 1.0 and uses the renderer's HDR
 *   headroom, as the HDR viewer and float readbacks do.
 */
export interface ExportRenderTarget {
  /** Final encode (`OUTPUT_ENCODING_*`), e.g. DISPLAY for 8-bit files, LINEAR for EXR. */
  encoding: OutputEncodingCode;
  outputMode: 'sdr' | 'hdr';
  /** Color space of the exported pixels; selects the output primaries. */
  outputColorSpace: 'srgb' | 'display-p3' | 'rec2020';
}

// Re-export TONE_MAPPING_OPERATOR_CODES for backward compatibility
export { TONE_MAPPING_OPERATOR_CODES } from './ShaderStateManager';

// Re-export the interface and types so existing consumers can import from here
export type {
  RendererBackend,
  RendererLifecycle,
  RendererColorPipeline,
  RendererEffects,
  RendererHDR,
  TextureHandle,
} from './RendererBackend';

/**
 * WebGL2-based renderer backend.
 *
 * This is the original Renderer class, now implementing the RendererBackend
 * interface. State management is delegated to ShaderStateManager, while GPU
 * resource management (textures, VAO, shaders) remains here.
 * Also exported as WebGL2Backend for clarity in backend selection.
 */
export class Renderer implements RendererBackend {
  // --- Centralized state management ---
  private stateManager: StateAccessor = new ShaderStateManager();

  // --- GPU resources ---
  private gl: WebGL2RenderingContext | null = null;
  private canvas: HTMLCanvasElement | OffscreenCanvas | null = null;

  // HDR output mode (not part of shader state — controls drawingBufferColorSpace)
  private hdrOutputMode: 'sdr' | 'hlg' | 'pq' | 'extended' = 'sdr';
  // Set when the output mode, the headroom or the user rotation/flip changes.
  // None of them goes through the ShaderStateManager dirty flags, so without
  // this a still image would keep the previous frame (e.g. HLG pixels in a PQ
  // buffer, or the picture before the flip).
  private outputConfigChanged = false;

  // Whether a half-float (RGBA16F) drawing buffer is active via drawingBufferStorage
  private usingHalfFloatBackbuffer = false;

  // Output encoding forced while rendering into an offscreen FBO for readback
  // (scopes, HDR blits). null = derive from hdrOutputMode for the drawing buffer.
  private _readbackEncoding: OutputEncodingCode | null = null;

  // True while rendering a scope readback (u_scopeAnalysis). See beginScopeReadback.
  private _scopeAnalysis = false;

  // Last `u_outputEncoding` code bound during a render call (test-only).
  private _lastOutputEncodingCode: OutputEncodingCode = OUTPUT_ENCODING_DISPLAY;

  // Context loss tracking — when true, all GL calls are skipped until restored
  private _contextLost = false;

  // Bound event handlers for context loss/restore (stored for removeEventListener in dispose)
  private _onContextLost: ((e: Event) => void) | null = null;
  private _onContextRestored: (() => void) | null = null;

  // HDR headroom: ratio of display peak luminance to SDR white (1.0 = SDR)
  private hdrHeadroom = 1.0;

  // Shaders
  private displayShader: ShaderProgram | null = null;

  // KHR_parallel_shader_compile extension object (null when not available)
  private parallelCompileExt: object | null = null;

  // Quad geometry
  private quadVAO: WebGLVertexArrayObject | null = null;
  private quadVBO: WebGLBuffer | null = null;

  // Current texture
  private currentTexture: WebGLTexture | null = null;

  // --- GPU texture objects (lifecycle managed here, data comes from stateManager) ---
  private curvesLUTTexture: WebGLTexture | null = null;
  private falseColorLUTTexture: WebGLTexture | null = null;
  private lut3DTexture: WebGLTexture | null = null;
  private fileLUT3DTexture: WebGLTexture | null = null;
  private displayLUT3DTexture: WebGLTexture | null = null;
  private ocioLUT3DTexture: WebGLTexture | null = null;
  private filmLUTTexture: WebGLTexture | null = null;
  private inlineLUTTexture: WebGLTexture | null = null;

  // --- Pre-allocated temp buffers for LUT conversions ---
  private falseColorRGBABuffer: Uint8Array | null = null;
  private lut3DRGBABuffer: Float32Array | null = null;
  private lut3DRGBABufferSize = 0; // tracks the LUT size the buffer was allocated for
  private fileLUT3DRGBABuffer: Float32Array | null = null;
  private fileLUT3DRGBABufferSize = 0;
  private displayLUT3DRGBABuffer: Float32Array | null = null;
  private displayLUT3DRGBABufferSize = 0;
  private ocioLUT3DRGBABuffer: Float32Array | null = null;
  private inlineLUTDeinterleavedBuffer: Float32Array | null = null;
  private inlineLUTDeinterleavedBufferSize = 0; // tracks (lutSize * channels) for cache invalidation

  // --- Pooled RGB-to-RGBA padding buffer (avoids per-frame Float32Array allocation) ---
  private rgbaPadBuffer: Float32Array | null = null;
  private rgbaPadBufferSize = 0;

  // --- Cached TextureCallbacks (avoids per-frame closure allocation) ---
  private cachedTextureCallbacks: TextureCallbacks | null = null;
  private canvasSizeCache = { width: 0, height: 0 };

  // --- Pre-allocated uniform buffers for u_offset / u_scale ---
  private readonly offsetBuffer = new Float32Array(2);
  private readonly scaleBuffer = new Float32Array(2);

  // --- OCIO WASM shader integration ---
  // When OCIO WASM is active, the baked 3D LUT from the WASM processor is
  // uploaded through the Look LUT (u_lookLUT3D) uniform path. The OCIO shader code
  // and uniform metadata are stored here for future shader injection support.
  private ocioWasmActive = false;
  // OCIO float-pipeline stage (setOCIOLUT), used for HDR / float sources.
  private ocioLUTActive = false;
  private ocioShaderCode: string | null = null;
  private ocioFunctionName: string | null = null;
  private ocioUniforms: Array<{ name: string; type: string; isSampler: boolean }> | null = null;

  // --- RGBA16F FBO for renderImageToFloat (WebGPU HDR blit path) ---
  private hdrFBO: WebGLFramebuffer | null = null;
  private hdrFBOTexture: WebGLTexture | null = null;
  private hdrFBOWidth = 0;
  private hdrFBOHeight = 0;
  private hasColorBufferFloat: boolean | null = null; // cached extension check
  private hdrReadbackBuffer: Float32Array | null = null; // reused across frames

  // --- PBO async readback (double-buffered) ---
  // Two PBOs alternate each frame: one receives async readPixels while
  // the other's data (from the previous frame) is returned immediately.
  // This eliminates the synchronous GPU stall from readPixels.
  private hdrPBOs: [WebGLBuffer | null, WebGLBuffer | null] = [null, null];
  private hdrPBOFences: [WebGLSync | null, WebGLSync | null] = [null, null];
  private hdrPBOWidth = 0;
  private hdrPBOHeight = 0;
  private hdrPBOCachedPixels: Float32Array | null = null; // data from previous frame
  private hdrPBOPixelStore: Float32Array | null = null; // grow-only backing for hdrPBOCachedPixels
  private hdrPBOReady = false; // true after first frame has been captured

  // --- Dedicated FBO/PBO for scope readback (separate from display blit path) ---
  // Scope analysis renders at reduced resolution (320×180 / 640×360), so using
  // the display path's FBO/PBO would cause dimension ping-ponging and data corruption.
  private scopeFBO: WebGLFramebuffer | null = null;
  private scopeFBOTexture: WebGLTexture | null = null;
  private scopeFBOWidth = 0;
  private scopeFBOHeight = 0;
  private scopePBOs: [WebGLBuffer | null, WebGLBuffer | null] = [null, null];
  private scopePBOFences: [WebGLSync | null, WebGLSync | null] = [null, null];
  private scopePBOWidth = 0;
  private scopePBOHeight = 0;
  private scopePBOCachedPixels: Float32Array | null = null;
  private scopePBOCachedPixelsUint8: Uint8Array | null = null;
  private scopePBOReady = false;
  private scopeTempRow: Float32Array | null = null; // cached Y-flip temp buffer
  private scopeFBOFormat: 'rgba16f' | 'rgba8' = 'rgba16f';
  private scopePBOFormat: 'rgba16f' | 'rgba8' = 'rgba16f';

  // Mipmap support for float textures (requires OES_texture_float_linear + EXT_color_buffer_float)
  private _mipmapSupported = false;

  // Texture filter mode for the primary image texture (nearest for pixel-accurate QC, linear for smooth)
  private _textureFilterMode: TextureFilterMode = 'linear';

  // Track which textures have mipmaps generated, so we can restore LINEAR_MIPMAP_LINEAR correctly
  private _mipmappedTextures: Set<WebGLTexture> = new Set();

  // Whether the current SDR texture has mipmaps generated (only for HTMLImageElement sources)
  private _sdrTextureMipmapped = false;

  // Shared texture for VideoFrame uploads (HDR video path).
  // Reused across frames to avoid allocating one GPU texture per cached IPImage
  // (which would consume width×height×8 bytes × cacheSize, often exceeding VRAM).
  private _videoFrameTexture: WebGLTexture | null = null;

  // Track gl.unpackColorSpace to avoid toggling it every frame.
  // During HDR playback, every frame is a VideoFrame needing 'display-p3',
  // so resetting to 'srgb' after each upload just to set it back next frame
  // wastes ~0.5ms per frame in try/catch overhead.
  private _currentUnpackColorSpace: string = 'srgb';

  // User-applied transform (rotation/flip from TransformControl)
  private _userRotation: number = 0;
  private _userFlipH = false;
  private _userFlipV = false;

  // Last `u_inputTransfer` code bound during a render call (test-only).
  // Tracked so MED-51 cascade behavior can be verified end-to-end without
  // having to mock-and-spy on individual uniform calls.
  private _lastInputTransferCode: number = INPUT_TRANSFER_SRGB;

  /** Expose the underlying WebGL2 context for direct readback (e.g. scope canvas capture). */
  getGL(): WebGL2RenderingContext | null {
    return this.gl;
  }

  initialize(canvas: HTMLCanvasElement | OffscreenCanvas, capabilities?: DisplayCapabilities): void {
    this.cachedTextureCallbacks = null;
    this.canvas = canvas;

    // For HDR displays, request preserveDrawingBuffer so readPixels works after compositing.
    // Also enable for E2E tests to allow canvas state sampling (getCanvasBrightness).
    const isTest = typeof window !== 'undefined' && (window as any).__OPENRV_TEST__;
    const wantHDR = capabilities?.displayHDR === true || !!isTest;
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: wantHDR,
    });

    if (!gl) {
      throw new RenderError('WebGL2 not supported');
    }

    this.gl = gl as WebGL2RenderingContext;

    // Set drawingBufferColorSpace IMMEDIATELY after getContext, before any
    // shader compilation or buffer creation. Chrome may lock the color space
    // once GL state is created. The reference example sets it right away.
    if (wantHDR && 'drawingBufferColorSpace' in gl) {
      const gl2 = gl as WebGL2RenderingContext;
      // Try HLG first, then PQ
      try {
        gl2.drawingBufferColorSpace = 'rec2100-hlg';
        if (gl2.drawingBufferColorSpace === 'rec2100-hlg') {
          this.hdrOutputMode = 'hlg';
          log.info('HDR output: rec2100-hlg');
        } else {
          gl2.drawingBufferColorSpace = 'rec2100-pq';
          if (gl2.drawingBufferColorSpace === 'rec2100-pq') {
            this.hdrOutputMode = 'pq';
            log.info('HDR output: rec2100-pq');
          } else if (
            capabilities?.displayHDR &&
            capabilities?.webglDrawingBufferStorage &&
            capabilities?.canvasExtendedHDR
          ) {
            // Extended HDR: use display-p3 (or srgb) + half-float backbuffer + extended mode
            gl2.drawingBufferColorSpace = capabilities?.webglP3 ? 'display-p3' : 'srgb';
            this.hdrOutputMode = 'extended';
            log.info(`HDR output: extended (drawingBufferColorSpace='${gl2.drawingBufferColorSpace}')`);
          } else {
            // Fall back to P3
            if (capabilities?.webglP3) {
              gl2.drawingBufferColorSpace = 'display-p3';
            }
            log.info(`HDR color spaces not accepted, drawingBufferColorSpace='${gl2.drawingBufferColorSpace}'`);
          }
        }
      } catch (_e) {
        // rec2100-hlg/pq not in PredefinedColorSpace enum — expected on most browsers.
        // Try extended HDR mode, then fall back to P3.
        if (capabilities?.displayHDR && capabilities?.webglDrawingBufferStorage && capabilities?.canvasExtendedHDR) {
          try {
            const gl2 = gl as WebGL2RenderingContext;
            gl2.drawingBufferColorSpace = capabilities?.webglP3 ? 'display-p3' : 'srgb';
            this.hdrOutputMode = 'extended';
            log.info(`HDR output: extended (drawingBufferColorSpace='${gl2.drawingBufferColorSpace}')`);
          } catch (extErr) {
            log.warn('Failed to configure extended HDR mode:', extErr);
          }
        }
        if (this.hdrOutputMode === 'sdr') {
          try {
            if (capabilities?.webglP3) {
              (gl as WebGL2RenderingContext).drawingBufferColorSpace = 'display-p3';
            }
          } catch (p3Err) {
            log.warn('Failed to set display-p3 drawingBufferColorSpace:', p3Err);
          }
          log.info(`HDR color spaces not available, using ${capabilities?.webglP3 ? 'display-p3' : 'srgb'}`);
        }
      }
    } else if (capabilities?.webglP3) {
      try {
        (gl as WebGL2RenderingContext).drawingBufferColorSpace = 'display-p3';
      } catch (e) {
        log.warn('Browser does not support setting drawingBufferColorSpace:', e);
      }
    }

    // Request half-float drawing buffer for HDR modes (essential for extended range)
    if (this.hdrOutputMode !== 'sdr') {
      const gl2 = gl as WebGL2RenderingContext;
      if (typeof gl2.drawingBufferStorage === 'function') {
        try {
          gl2.drawingBufferStorage(gl2.RGBA16F, canvas.width, canvas.height);
          this.usingHalfFloatBackbuffer = true;
          log.info('HDR: half-float drawing buffer enabled (RGBA16F)');
        } catch (e) {
          log.warn('drawingBufferStorage(RGBA16F) not supported:', e);
        }
      }
      this.tryConfigureHDRMetadata();
    }

    // Check for required extensions
    const requiredExtensions = ['EXT_color_buffer_float', 'OES_texture_float_linear'];
    for (const ext of requiredExtensions) {
      if (!(gl as WebGL2RenderingContext).getExtension(ext)) {
        log.warn(`Extension ${ext} not available`);
      }
    }

    // Cache mipmap support for float textures: both extensions must be present
    // and generateMipmap must be available on the context
    const floatLinear = (gl as WebGL2RenderingContext).getExtension('OES_texture_float_linear');
    const colorBufferFloat = (gl as WebGL2RenderingContext).getExtension('EXT_color_buffer_float');
    this._mipmapSupported = !!(
      floatLinear &&
      colorBufferFloat &&
      typeof (gl as WebGL2RenderingContext).generateMipmap === 'function'
    );

    // Probe for KHR_parallel_shader_compile before shader init.
    // When available, shader compilation will be non-blocking.
    this.parallelCompileExt = (gl as WebGL2RenderingContext).getExtension('KHR_parallel_shader_compile');
    if (this.parallelCompileExt) {
      log.info('KHR_parallel_shader_compile extension available — using non-blocking shader compilation');
    }

    this.initShaders();
    this.initQuad();

    // Register context loss/restore handlers on the canvas
    this._contextLost = false;
    this._onContextLost = (e: Event) => {
      e.preventDefault(); // Required to allow context restoration
      this._contextLost = true;
      log.warn('WebGL context lost');
    };
    this._onContextRestored = () => {
      log.info('WebGL context restored — re-initializing GPU state');
      this._contextLost = false;
      this.reinitializeAfterContextRestore();
    };
    canvas.addEventListener('webglcontextlost', this._onContextLost);
    canvas.addEventListener('webglcontextrestored', this._onContextRestored);
  }

  /**
   * Async initialization for the WebGL2 backend.
   *
   * When KHR_parallel_shader_compile is available, this waits for the shader
   * compilation to finish without blocking the main thread. When the extension
   * is not available, initialization was already fully synchronous in
   * initialize() and this resolves immediately.
   *
   * Callers should always await this after initialize() for portability.
   */
  async initAsync(): Promise<void> {
    if (this.displayShader) {
      await this.displayShader.waitForCompilation();
    }
  }

  /**
   * Whether the shader program is fully compiled and ready for rendering.
   *
   * When KHR_parallel_shader_compile is used, this returns false while the
   * GPU driver is still compiling. Callers can use this to show a loading
   * indicator or skip rendering until the shader is ready.
   *
   * When the extension is not available (synchronous fallback), always returns
   * true after initialize().
   */
  isShaderReady(): boolean {
    if (!this.displayShader) return false;
    return this.displayShader.isReady();
  }

  private initShaders(): void {
    if (!this.gl) return;

    this.displayShader = new ShaderProgram(this.gl, vertexShaderSource, fragmentShaderSource, this.parallelCompileExt);
  }

  private initQuad(): void {
    if (!this.gl) return;

    const gl = this.gl;

    // Create VAO
    this.quadVAO = gl.createVertexArray();
    gl.bindVertexArray(this.quadVAO);

    // Create VBO with quad vertices and texcoords
    const vertices = new Float32Array([
      // Position    TexCoord
      -1, -1, 0, 1, 1, -1, 1, 1, -1, 1, 0, 0, 1, 1, 1, 0,
    ]);

    this.quadVBO = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadVBO);
    gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);

    // Position attribute
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 16, 0);

    // TexCoord attribute
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 16, 8);

    gl.bindVertexArray(null);
  }

  /**
   * Whether the WebGL context is currently lost.
   * When true, all GL calls are skipped until the context is restored.
   */
  isContextLost(): boolean {
    return this._contextLost;
  }

  /**
   * Re-initialize GPU state after a WebGL context restore event.
   *
   * When the browser restores the context, all GL objects (shaders, textures,
   * buffers, framebuffers) are invalidated. This method recreates them from
   * scratch so rendering can resume.
   */
  private reinitializeAfterContextRestore(): void {
    if (!this.gl) return;

    // Null out all GPU resource handles — they are invalid after context loss.
    // The re-init methods below will recreate them.
    this.displayShader = null;
    this.quadVAO = null;
    this.quadVBO = null;
    this.currentTexture = null;
    this.curvesLUTTexture = null;
    this.falseColorLUTTexture = null;
    this.lut3DTexture = null;
    this.fileLUT3DTexture = null;
    this.displayLUT3DTexture = null;
    this.ocioLUT3DTexture = null;
    this.filmLUTTexture = null;
    this.inlineLUTTexture = null;
    this.sdrTexture = null;
    this._sdrTextureMipmapped = false;
    this._videoFrameTexture = null;
    this._currentUnpackColorSpace = 'srgb';
    this._mipmappedTextures.clear();
    this.cachedTextureCallbacks = null;

    // HDR FBO/PBO resources are also invalid
    this.hdrFBO = null;
    this.hdrFBOTexture = null;
    this.hdrFBOWidth = 0;
    this.hdrFBOHeight = 0;
    this.hasColorBufferFloat = null;

    // PBO resources
    this.hdrPBOs = [null, null];
    this.hdrPBOFences = [null, null];
    this.hdrPBOWidth = 0;
    this.hdrPBOHeight = 0;
    this.hdrPBOCachedPixels = null;
    this.hdrPBOPixelStore = null;
    this.hdrPBOReady = false;

    // Scope FBO/PBO resources
    this.scopeFBO = null;
    this.scopeFBOTexture = null;
    this.scopeFBOWidth = 0;
    this.scopeFBOHeight = 0;
    this.scopePBOs = [null, null];
    this.scopePBOFences = [null, null];
    this.scopePBOWidth = 0;
    this.scopePBOHeight = 0;
    this.scopePBOCachedPixels = null;
    this.scopePBOCachedPixelsUint8 = null;
    this.scopePBOReady = false;
    this.scopeFBOFormat = 'rgba16f';
    this.scopePBOFormat = 'rgba16f';

    // Re-check extensions (context restore may change availability)
    const gl = this.gl;
    const floatLinear = gl.getExtension('OES_texture_float_linear');
    const colorBufferFloat = gl.getExtension('EXT_color_buffer_float');
    this._mipmapSupported = !!(floatLinear && colorBufferFloat && typeof gl.generateMipmap === 'function');
    this.parallelCompileExt = gl.getExtension('KHR_parallel_shader_compile');

    // Re-create shaders and quad geometry
    this.initShaders();
    this.initQuad();

    // Force every uniform / GL state field to re-upload on the next render.
    // The new GL context starts with default values, but our dirty flags were
    // cleared by prior applyUniforms() calls — without this, sliders changed
    // *during* the loss window stay stale until the user touches them again.
    this.stateManager.markAllDirty();

    log.info('GPU state re-initialized after context restore');
  }

  resize(width: number, height: number): void {
    if (!this.canvas || !this.gl || this._contextLost) return;

    this.canvas.width = width;
    this.canvas.height = height;
    this.gl.viewport(0, 0, width, height);

    // Re-allocate half-float drawing buffer at new dimensions
    if (this.usingHalfFloatBackbuffer && typeof this.gl.drawingBufferStorage === 'function') {
      try {
        this.gl.drawingBufferStorage(this.gl.RGBA16F, width, height);
      } catch (e) {
        log.warn('drawingBufferStorage resize failed:', e);
      }
    }
  }

  /**
   * Set the GL viewport subrect without resizing the canvas buffer.
   * Used for interaction quality tiering: the canvas stays at full physical
   * resolution while the viewport is reduced during active interactions.
   */
  setViewport(width: number, height: number): void {
    if (this.gl && !this._contextLost) {
      this.gl.viewport(0, 0, width, height);
    }
  }

  clear(r = 0.1, g = 0.1, b = 0.1, a = 1): void {
    if (!this.gl || this._contextLost) return;

    this.gl.clearColor(r, g, b, a);
    this.gl.clear(this.gl.COLOR_BUFFER_BIT);
  }

  /**
   * Ensure an image has an up-to-date GL texture and return it.
   * Used by scene analysis paths that need to sample the source texture
   * before the main draw call.
   */
  ensureImageTexture(image: IPImage): WebGLTexture | null {
    if (!this.gl || !this.displayShader || this._contextLost) return null;
    if (image.textureNeedsUpdate || !image.texture || !this.gl.isTexture(image.texture)) {
      this.updateTexture(image);
    }
    return image.texture ?? null;
  }

  /**
   * Delete the texture this renderer uploaded for `image` and clear the
   * image's handle. Used when an image was drawn by a renderer other than the
   * one that normally owns its texture (e.g. a main-thread export renderer).
   * The shared VideoFrame texture stays alive; it belongs to the renderer.
   */
  releaseImageTexture(image: IPImage): void {
    const gl = this.gl;
    if (gl && image.texture && image.texture !== this._videoFrameTexture && gl.isTexture(image.texture)) {
      this._mipmappedTextures.delete(image.texture);
      gl.deleteTexture(image.texture);
    }
    image.texture = null;
    image.textureNeedsUpdate = true;
  }

  renderImage(image: IPImage, offsetX = 0, offsetY = 0, scaleX = 1, scaleY = 1): void {
    if (!this.gl || !this.displayShader || this._contextLost) return;

    // Skip rendering if the shader is still compiling (parallel compile path).
    // The caller should poll isShaderReady() or await initAsync() first.
    if (!this.displayShader.isReady()) return;
    this.outputConfigChanged = false;

    const gl = this.gl;

    // Update texture if needed (gl.isTexture detects stale handles after context restore)
    if (image.textureNeedsUpdate || !image.texture || !gl.isTexture(image.texture)) {
      PerfTrace.begin('updateTexture');
      this.updateTexture(image);
      PerfTrace.end('updateTexture');
    }

    // Use display shader
    this.displayShader.use();
    this.offsetBuffer[0] = offsetX;
    this.offsetBuffer[1] = offsetY;
    this.displayShader.setUniform('u_offset', this.offsetBuffer);
    this.scaleBuffer[0] = scaleX;
    this.scaleBuffer[1] = scaleY;
    this.displayShader.setUniform('u_scale', this.scaleBuffer);

    // Set HDR output mode uniform
    this.displayShader.setUniformInt('u_outputMode', this.hdrOutputMode === 'sdr' ? OUTPUT_MODE_SDR : OUTPUT_MODE_HDR);

    // Encode for the surface the pixels land on: the drawing buffer's HDR mode,
    // or the encoding a readback caller asked for.
    const outputEncoding = this._readbackEncoding ?? outputEncodingForHDRMode(this.hdrOutputMode);
    this.displayShader.setUniformInt('u_outputEncoding', outputEncoding);
    // A scope readback is not what the viewer shows.
    if (!this._scopeAnalysis) this._lastOutputEncodingCode = outputEncoding;
    this.displayShader.setUniformInt('u_scopeAnalysis', this._scopeAnalysis ? 1 : 0);
    this.displayShader.setUniformInt('u_displayReferred', 0);

    // Set HDR headroom for tone mapping (1.0 for SDR, >1.0 for HDR displays)
    this.displayShader.setUniform('u_hdrHeadroom', this.hdrOutputMode === 'sdr' ? 1.0 : this.hdrHeadroom);

    // Set input transfer function uniform based on image metadata
    let inputTransferCode = INPUT_TRANSFER_SRGB;
    if (image.metadata.transferFunction === 'hlg') {
      inputTransferCode = INPUT_TRANSFER_HLG;
    } else if (image.metadata.transferFunction === 'pq') {
      inputTransferCode = INPUT_TRANSFER_PQ;
    } else if (image.metadata.transferFunction === 'smpte240m') {
      inputTransferCode = INPUT_TRANSFER_SMPTE240M;
    } else if (image.videoFrame && image.metadata.transferFunction === 'srgb') {
      // HDR VideoFrames resized through a display-p3 float16 canvas carry
      // extended-range sRGB-curve values; decode them to linear like HLG/PQ.
      inputTransferCode = INPUT_TRANSFER_SRGB_TO_LINEAR;
    } else if (image.metadata.transferFunction === 'linear') {
      // Linear-light data — no EOTF curve. Maps to INPUT_TRANSFER_SRGB
      // (which the shader treats as identity per RenderConfig comment).
      inputTransferCode = INPUT_TRANSFER_SRGB;
    }
    this.displayShader.setUniformInt('u_inputTransfer', inputTransferCode);
    this._lastInputTransferCode = inputTransferCode;

    // Debug: log shader uniforms for HDR pipeline diagnosis (once per texture update)
    if (image.textureNeedsUpdate === false) {
      // Only log on first render after texture upload to avoid spam
    } else {
      const dc = this.stateManager.getDisplayColorState();
      log.info(
        `renderImage: outputMode=${this.hdrOutputMode}` +
          ` inputTransfer=${inputTransferCode} (metadata.tf=${image.metadata.transferFunction ?? 'unset'})` +
          ` displayTransfer=${dc.transferFunction} displayGamma=${dc.displayGamma} displayBrightness=${dc.displayBrightness}` +
          ` size=${image.width}x${image.height} dtype=${image.dataType} channels=${image.channels}`,
      );
    }

    // Combine video rotation metadata with user-applied rotation.
    // Both are in degrees. Build a 2x2 rotation matrix for the vertex shader.
    const videoRotation = (image.metadata.attributes?.videoRotation as number) ?? 0;
    const totalRotationDeg = normalizeAngle(videoRotation + this._userRotation);
    const rotMatrix = getRotationMatrix2x2(totalRotationDeg);
    this.displayShader.setUniformMatrix2fv('u_texRotationMatrix', rotMatrix);
    this.displayShader.setUniformInt('u_texFlipH', this._userFlipH ? 1 : 0);
    this.displayShader.setUniformInt('u_texFlipV', this._userFlipV ? 1 : 0);

    // Set texel size for clarity/sharpen (based on source image dimensions)
    if (image.width > 0 && image.height > 0) {
      this.stateManager.setTexelSize(1.0 / image.width, 1.0 / image.height);
    }

    // Apply all shared effect uniforms and bind textures via state manager
    PerfTrace.begin('applyUniforms');
    this.stateManager.applyUniforms(this.displayShader, this.createTextureCallbacks());
    PerfTrace.end('applyUniforms');

    // Bind image texture to unit 0
    this.displayShader.setUniformInt('u_texture', 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, image.texture);

    // Apply texture filter mode (nearest/linear) to the image texture
    if (image.texture) {
      this.applyImageTextureFilter(image.texture);
    }

    // For 360 spherical projection, use REPEAT wrap so the equirectangular
    // seam (longitude ±180°) blends smoothly instead of clamping to edge pixels.
    const sphericalActive = this.stateManager.isSphericalEnabled();
    if (sphericalActive) {
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    }

    // Draw quad
    gl.bindVertexArray(this.quadVAO);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindVertexArray(null);

    // Restore CLAMP_TO_EDGE after 360 rendering to avoid affecting other passes
    if (sphericalActive) {
      gl.bindTexture(gl.TEXTURE_2D, image.texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    }
  }

  /**
   * Render multiple images in a tiled layout using viewport/scissor clipping.
   *
   * Each image is rendered into its own viewport region on the canvas. The
   * canvas is NOT cleared first -- the caller should clear before calling.
   * Each tile uses gl.viewport() and gl.scissor() to clip rendering to
   * its designated region.
   *
   * @param tiles - Array of { image, viewport } entries to render
   */
  renderTiledImages(tiles: { image: IPImage; viewport: TileViewport }[]): void {
    if (!this.gl || !this.displayShader || tiles.length === 0 || this._contextLost) return;
    if (!this.displayShader.isReady()) return;

    const gl = this.gl;

    // Save current viewport and scissor state
    const prevViewport = gl.getParameter(gl.VIEWPORT) as Int32Array;
    const prevScissorTest = gl.isEnabled(gl.SCISSOR_TEST);
    const prevScissorBox = gl.getParameter(gl.SCISSOR_BOX) as Int32Array;

    // Enable scissor test to clip each tile to its viewport region
    gl.enable(gl.SCISSOR_TEST);

    try {
      for (const tile of tiles) {
        const { image, viewport } = tile;

        // Set viewport and scissor to the tile region
        gl.viewport(viewport.x, viewport.y, viewport.width, viewport.height);
        gl.scissor(viewport.x, viewport.y, viewport.width, viewport.height);

        // Render the image using the standard renderImage path
        // (fills the current viewport with the image)
        this.renderImage(image, 0, 0, 1, 1);
      }
    } finally {
      // Restore previous state
      if (!prevScissorTest) {
        gl.disable(gl.SCISSOR_TEST);
      }
      gl.scissor(prevScissorBox[0]!, prevScissorBox[1]!, prevScissorBox[2]!, prevScissorBox[3]!);
      gl.viewport(prevViewport[0]!, prevViewport[1]!, prevViewport[2]!, prevViewport[3]!);
    }
  }

  /**
   * Create texture management callbacks for ShaderStateManager.applyUniforms().
   *
   * Each callback ensures its texture exists, uploads dirty data, activates
   * the correct texture unit, and binds the texture.
   */
  private createTextureCallbacks(): TextureCallbacks {
    if (this.cachedTextureCallbacks) return this.cachedTextureCallbacks;

    this.cachedTextureCallbacks = {
      bindCurvesLUTTexture: () => {
        this.ensureCurvesLUTTexture();
        const gl = this.gl!;
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, this.curvesLUTTexture);
      },
      bindFalseColorLUTTexture: () => {
        this.ensureFalseColorLUTTexture();
        const gl = this.gl!;
        gl.activeTexture(gl.TEXTURE2);
        gl.bindTexture(gl.TEXTURE_2D, this.falseColorLUTTexture);
      },
      bindLUT3DTexture: () => {
        this.ensureLUT3DTexture();
        const gl = this.gl!;
        gl.activeTexture(gl.TEXTURE3);
        gl.bindTexture(gl.TEXTURE_3D, this.lut3DTexture);
      },
      bindFilmLUTTexture: () => {
        this.ensureFilmLUTTexture();
        const gl = this.gl!;
        gl.activeTexture(gl.TEXTURE4);
        gl.bindTexture(gl.TEXTURE_2D, this.filmLUTTexture);
      },
      bindInlineLUTTexture: () => {
        this.ensureInlineLUTTexture();
        const gl = this.gl!;
        gl.activeTexture(gl.TEXTURE5);
        gl.bindTexture(gl.TEXTURE_2D, this.inlineLUTTexture);
      },
      bindFileLUT3DTexture: () => {
        this.ensureFileLUT3DTexture();
        const gl = this.gl!;
        gl.activeTexture(gl.TEXTURE6);
        gl.bindTexture(gl.TEXTURE_3D, this.fileLUT3DTexture);
      },
      bindOCIOLUT3DTexture: () => {
        this.ensureOCIOLUT3DTexture();
        const gl = this.gl;
        if (!gl) return;
        gl.activeTexture(gl.TEXTURE8);
        gl.bindTexture(gl.TEXTURE_3D, this.ocioLUT3DTexture);
      },
      bindDisplayLUT3DTexture: () => {
        this.ensureDisplayLUT3DTexture();
        const gl = this.gl!;
        gl.activeTexture(gl.TEXTURE7);
        gl.bindTexture(gl.TEXTURE_3D, this.displayLUT3DTexture);
      },
      getCanvasSize: () => {
        this.canvasSizeCache.width = this.canvas?.width ?? 0;
        this.canvasSizeCache.height = this.canvas?.height ?? 0;
        return this.canvasSizeCache;
      },
    };
    return this.cachedTextureCallbacks;
  }

  // --- LUT texture management ---

  private ensureCurvesLUTTexture(): void {
    const gl = this.gl;
    if (!gl) return;

    const snapshot = this.stateManager.getCurvesLUTSnapshot();

    if (!this.curvesLUTTexture) {
      this.curvesLUTTexture = gl.createTexture();
    }

    if (snapshot.dirty && snapshot.data) {
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.curvesLUTTexture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, LUT_1D_SIZE, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, snapshot.data);
      this.stateManager.clearTextureDirtyFlag('curvesLUTDirty');
    }
  }

  private ensureFalseColorLUTTexture(): void {
    const gl = this.gl;
    if (!gl) return;

    const snapshot = this.stateManager.getFalseColorLUTSnapshot();

    if (!this.falseColorLUTTexture) {
      this.falseColorLUTTexture = gl.createTexture();
    }

    if (snapshot.dirty && snapshot.data) {
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, this.falseColorLUTTexture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      // Convert RGB (LUT_1D_SIZE*RGB_CHANNELS) to RGBA (LUT_1D_SIZE*RGBA_CHANNELS) for WebGL
      if (!this.falseColorRGBABuffer) {
        this.falseColorRGBABuffer = new Uint8Array(LUT_1D_SIZE * RGBA_CHANNELS);
        // Pre-fill alpha channel to 255 once; only RGB values change per update
        const rgba = this.falseColorRGBABuffer;
        for (let i = 0; i < LUT_1D_SIZE; i++) {
          rgba[i * RGBA_CHANNELS + 3] = 255;
        }
      }
      const rgba = this.falseColorRGBABuffer;
      const src = snapshot.data;
      for (let i = 0; i < LUT_1D_SIZE; i++) {
        const dstOff = i * RGBA_CHANNELS;
        const srcOff = i * RGB_CHANNELS;
        rgba[dstOff] = src[srcOff]!;
        rgba[dstOff + 1] = src[srcOff + 1]!;
        rgba[dstOff + 2] = src[srcOff + 2]!;
        // alpha already 255 from initialization
      }
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, LUT_1D_SIZE, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
      this.stateManager.clearTextureDirtyFlag('falseColorLUTDirty');
    }
  }

  private ensureFilmLUTTexture(): void {
    const gl = this.gl;
    if (!gl) return;

    const sm = this.stateManager as ShaderStateManager;
    const s = sm.getInternalState();

    if (!this.filmLUTTexture) {
      this.filmLUTTexture = gl.createTexture();
    }

    if (s.filmLUTDirty && s.filmLUTData) {
      gl.activeTexture(gl.TEXTURE4);
      gl.bindTexture(gl.TEXTURE_2D, this.filmLUTTexture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      // Film LUT is 256x1 RGB packed as RGBA (alpha=255)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, LUT_1D_SIZE, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, s.filmLUTData);
      sm.clearTextureDirtyFlag('filmLUTDirty');
    }
  }

  private ensureInlineLUTTexture(): void {
    const gl = this.gl;
    if (!gl) return;

    const sm = this.stateManager as ShaderStateManager;
    const s = sm.getInternalState();

    if (!this.inlineLUTTexture) {
      this.inlineLUTTexture = gl.createTexture();
    }

    if (s.inlineLUTDirty && s.inlineLUTData) {
      const lutSize = s.inlineLUTSize;
      const channels = s.inlineLUTChannels;

      gl.activeTexture(gl.TEXTURE5);
      gl.bindTexture(gl.TEXTURE_2D, this.inlineLUTTexture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

      if (channels === 3) {
        // 3-channel: de-interleave [R0,G0,B0, R1,G1,B1, ...] into 3 rows:
        //   row 0: [R0, R1, ..., R(n-1)]
        //   row 1: [G0, G1, ..., G(n-1)]
        //   row 2: [B0, B1, ..., B(n-1)]
        // Upload as (lutSize x 3) R32F texture
        const totalElements = lutSize * 3;
        if (!this.inlineLUTDeinterleavedBuffer || this.inlineLUTDeinterleavedBufferSize !== totalElements) {
          this.inlineLUTDeinterleavedBuffer = new Float32Array(totalElements);
          this.inlineLUTDeinterleavedBufferSize = totalElements;
        }
        const dst = this.inlineLUTDeinterleavedBuffer;
        const src = s.inlineLUTData;
        for (let i = 0; i < lutSize; i++) {
          dst[i] = src[i * 3]!; // R row
          dst[lutSize + i] = src[i * 3 + 1]!; // G row
          dst[lutSize * 2 + i] = src[i * 3 + 2]!; // B row
        }
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, lutSize, 3, 0, gl.RED, gl.FLOAT, dst);
      } else {
        // 1-channel luminance: upload as (lutSize x 1) R32F texture
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, lutSize, 1, 0, gl.RED, gl.FLOAT, s.inlineLUTData);
      }

      sm.clearTextureDirtyFlag('inlineLUTDirty');
    }
  }

  /**
   * Extract SDR (sRGB uint8) pixel data from a VideoFrame by drawing it onto
   * an OffscreenCanvas and reading back the pixel data.
   * Returns null if extraction fails (e.g., OffscreenCanvas unavailable).
   * @internal
   */
  private _extractSDRFromVideoFrame(videoFrame: VideoFrame, width: number, height: number): Uint8Array | null {
    try {
      const canvas = new OffscreenCanvas(width, height);
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(videoFrame, 0, 0, width, height);
      const imageData = ctx.getImageData(0, 0, width, height);
      return new Uint8Array(imageData.data.buffer);
    } catch {
      return null;
    }
  }

  private updateTexture(image: IPImage): void {
    if (!this.gl) return;

    const gl = this.gl;

    // VideoFrame direct GPU upload path (HDR video).
    // Uses a single shared texture (_videoFrameTexture) instead of creating
    // one GL texture per cached IPImage. Without this, a 300-frame cache at
    // 1920×1080 RGBA16F would allocate ~4.8 GB of GPU textures, exceeding
    // VRAM and causing driver-level frame drops / texture swapping.
    if (image.videoFrame) {
      if (!this._videoFrameTexture) {
        this._videoFrameTexture = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, this._videoFrameTexture);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      }

      // Point the IPImage at the shared texture so renderImage() binds the
      // correct object. The data is re-uploaded every frame (cheap: VideoFrame
      // is already a GPU resource, so texImage2D is a GPU-to-GPU copy).
      image.texture = this._videoFrameTexture;
      gl.bindTexture(gl.TEXTURE_2D, this._videoFrameTexture);

      try {
        // Upload the frame's signal values untouched. The shader decodes the
        // transfer (PQ/HLG/sRGB curve) and converts primaries from the frame
        // metadata; letting the browser color-convert the frame first (the
        // default UNPACK_COLORSPACE_CONVERSION_WEBGL) would apply the EOTF a
        // second time.
        gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);

        PerfTrace.begin('texImage2D(VideoFrame)');
        gl.texImage2D(
          gl.TEXTURE_2D,
          0,
          gl.RGBA16F, // 16-bit float internal format for HDR
          gl.RGBA,
          gl.HALF_FLOAT,
          image.videoFrame, // VideoFrame is a valid TexImageSource
        );
        PerfTrace.end('texImage2D(VideoFrame)');
        gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.BROWSER_DEFAULT_WEBGL);

        // Do NOT close the VideoFrame here — the IPImage may be held in an
        // LRU cache (e.g. VideoSourceNode.hdrFrameCache) and could be re-uploaded
        // after a WebGL context loss.  The cache's eviction callback owns the
        // VideoFrame lifecycle.

        // Do NOT set textureNeedsUpdate = false — since the texture is shared,
        // the next frame's IPImage must re-upload its own VideoFrame data.
        return;
      } catch (e) {
        gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.BROWSER_DEFAULT_WEBGL);
        // VideoFrame texImage2D not supported — attempt SDR fallback by extracting
        // sRGB pixel data through a 2D canvas before releasing the VideoFrame.
        log.warn('VideoFrame texImage2D failed, attempting SDR fallback:', e);

        const sdrPixels = this._extractSDRFromVideoFrame(image.videoFrame!, image.width, image.height);

        // Release the VideoFrame to free VRAM regardless of fallback outcome.
        if (image.managedVideoFrame) {
          image.managedVideoFrame.release();
          image.managedVideoFrame = null;
        }

        if (sdrPixels) {
          // SDR fallback succeeded — replace the placeholder data with real pixels.
          image.overrideData(sdrPixels.buffer as ArrayBuffer, 'uint8', 4);
          // Clear HDR metadata since we now have SDR data.
          delete image.metadata.transferFunction;
          delete image.metadata.colorPrimaries;
          // Force a fresh texture to be created for the typed-array upload path.
          image.texture = null;
          log.warn(
            '[Renderer] VideoFrame GPU upload failed — falling back to SDR (sRGB uint8). ' +
              'HDR precision has been lost.',
          );
        } else {
          // SDR fallback also failed — frame will be blank.
          log.warn(
            '[Renderer] VideoFrame GPU upload failed and SDR fallback extraction failed — ' +
              'the frame will appear blank.',
          );
        }
      }
    }

    // --- Non-VideoFrame path (typed array / HDR files) ---

    // Create texture if needed
    if (!image.texture) {
      image.texture = gl.createTexture();
    }

    gl.bindTexture(gl.TEXTURE_2D, image.texture);

    // Set texture parameters
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    // Fast path: ImageBitmap straight to GPU
    if (image.imageBitmap) {
      try {
        if (this._currentUnpackColorSpace !== 'srgb') {
          try {
            gl.unpackColorSpace = 'srgb';
            this._currentUnpackColorSpace = 'srgb';
          } catch (e) {
            log.debug('gl.unpackColorSpace not supported:', e);
          }
        }

        PerfTrace.begin('texImage2D(ImageBitmap)');
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, image.imageBitmap);
        PerfTrace.end('texImage2D(ImageBitmap)');

        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        image.textureNeedsUpdate = false;
        return;
      } catch (e) {
        log.warn('ImageBitmap texImage2D failed, falling back:', e);
      }
    }

    // Standard TypedArray upload path
    // For 3-channel float images (e.g. RGB EXR), pad to RGBA so mipmaps can be generated.
    // RGB32F is not color-renderable in WebGL2, so generateMipmap would fail on it.
    const canPadToRGBA = image.channels === 3 && image.dataType === 'float32' && this._mipmapSupported;
    const uploadChannels = canPadToRGBA ? 4 : image.channels;
    const { internalFormat, format, type } = this.getTextureFormat(image.dataType, uploadChannels);

    let uploadData: Uint8Array | Uint16Array | Float32Array = image.getTypedArray();
    if (canPadToRGBA) {
      const src = image.getTypedArray() as Float32Array;
      const pixelCount = image.width * image.height;
      if (this.rgbaPadBufferSize !== pixelCount) {
        this.rgbaPadBuffer = new Float32Array(pixelCount * 4);
        this.rgbaPadBufferSize = pixelCount;
      }
      const rgba = this.rgbaPadBuffer!;
      for (let i = 0; i < pixelCount; i++) {
        const si = i * 3;
        const di = i * 4;
        rgba[di] = src[si]!;
        rgba[di + 1] = src[si + 1]!;
        rgba[di + 2] = src[si + 2]!;
        rgba[di + 3] = 1.0;
      }
      uploadData = rgba;
    }

    gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, image.width, image.height, 0, format, type, uploadData);

    // Generate mipmaps for RGBA float textures (including padded 3-channel HDR).
    // Skip for VideoFrame sources (cost blows 16ms frame budget on mobile).
    if (uploadChannels === 4 && !image.videoFrame && this._mipmapSupported) {
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      if (image.texture) this._mipmappedTextures.add(image.texture);
    } else {
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      if (image.texture) this._mipmappedTextures.delete(image.texture);
    }

    image.textureNeedsUpdate = false;
  }

  private getTextureFormat(
    dataType: DataType,
    channels: number,
  ): {
    internalFormat: number;
    format: number;
    type: number;
  } {
    const gl = this.gl!;

    let internalFormat: number;
    let format: number;
    let type: number;

    switch (dataType) {
      case 'float32':
        type = gl.FLOAT;
        switch (channels) {
          case 1:
            internalFormat = gl.R32F;
            format = gl.RED;
            break;
          case 2:
            internalFormat = gl.RG32F;
            format = gl.RG;
            break;
          case 3:
            internalFormat = gl.RGB32F;
            format = gl.RGB;
            break;
          default:
            internalFormat = gl.RGBA32F;
            format = gl.RGBA;
        }
        break;

      case 'uint16':
        type = gl.UNSIGNED_SHORT;
        switch (channels) {
          case 1:
            internalFormat = gl.R16UI;
            format = gl.RED_INTEGER;
            break;
          case 2:
            internalFormat = gl.RG16UI;
            format = gl.RG_INTEGER;
            break;
          case 3:
            internalFormat = gl.RGB16UI;
            format = gl.RGB_INTEGER;
            break;
          default:
            internalFormat = gl.RGBA16UI;
            format = gl.RGBA_INTEGER;
        }
        break;

      default: // uint8
        type = gl.UNSIGNED_BYTE;
        switch (channels) {
          case 1:
            internalFormat = gl.R8;
            format = gl.RED;
            break;
          case 2:
            internalFormat = gl.RG8;
            format = gl.RG;
            break;
          case 3:
            internalFormat = gl.RGB8;
            format = gl.RGB;
            break;
          default:
            internalFormat = gl.RGBA8;
            format = gl.RGBA;
        }
    }

    return { internalFormat, format, type };
  }

  createTexture(): TextureHandle {
    return this.gl?.createTexture() ?? null;
  }

  deleteTexture(texture: TextureHandle): void {
    if (texture) {
      this._mipmappedTextures.delete(texture);
      this.gl?.deleteTexture(texture);
    }
  }

  setTextureFilterMode(mode: TextureFilterMode): void {
    if (this._textureFilterMode === mode) return;
    this._textureFilterMode = mode;
  }

  getTextureFilterMode(): TextureFilterMode {
    return this._textureFilterMode;
  }

  /**
   * Apply the current texture filter mode to the bound image texture.
   * Called in renderImage() and renderSDRFrame() after binding the image texture to unit 0.
   * Correctly restores LINEAR_MIPMAP_LINEAR for mipmapped textures when switching back to bilinear.
   */
  private applyImageTextureFilter(texture: WebGLTexture): void {
    const gl = this.gl!;
    const magFilter = this._textureFilterMode === 'nearest' ? gl.NEAREST : gl.LINEAR;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, magFilter);

    if (this._textureFilterMode === 'nearest') {
      // In nearest mode, disable mipmap sampling entirely.
      // At zoomed-out views the aliasing is expected and informative for QC.
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    } else {
      // In bilinear mode, restore mipmap sampling for textures that have mipmaps.
      const hasMipmaps = this._mipmappedTextures.has(texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, hasMipmaps ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    }
  }

  getContext(): WebGL2RenderingContext | null {
    return this.gl;
  }

  /**
   * Set user-applied rotation and flip (from TransformControl).
   * Combined with video rotation metadata in the vertex shader.
   */
  setUserTransform(rotation: number, flipH: boolean, flipV: boolean): void {
    if (rotation !== this._userRotation || flipH !== this._userFlipH || flipV !== this._userFlipV) {
      this.outputConfigChanged = true;
    }
    this._userRotation = rotation;
    this._userFlipH = flipH;
    this._userFlipV = flipV;
  }

  // --- Thin wrapper setters delegating to ShaderStateManager ---

  setColorAdjustments(adjustments: ColorAdjustments): void {
    this.stateManager.setColorAdjustments(adjustments);
  }

  getColorAdjustments(): ColorAdjustments {
    return this.stateManager.getColorAdjustments();
  }

  resetColorAdjustments(): void {
    this.stateManager.resetColorAdjustments();
  }

  setColorInversion(enabled: boolean): void {
    this.stateManager.setColorInversion(enabled);
  }

  getColorInversion(): boolean {
    return this.stateManager.getColorInversion();
  }

  setPremultMode(mode: number): void {
    this.stateManager.setPremultMode(mode);
  }

  getPremultMode(): number {
    return this.stateManager.getPremultMode();
  }

  setDitherMode(mode: number): void {
    this.stateManager.setDitherMode(mode);
  }

  getDitherMode(): number {
    return this.stateManager.getDitherMode();
  }

  setQuantizeBits(bits: number): void {
    this.stateManager.setQuantizeBits(bits);
  }

  getQuantizeBits(): number {
    return this.stateManager.getQuantizeBits();
  }

  setLinearize(state: LinearizeState): void {
    this.stateManager.setLinearize(state);
  }

  getLinearize(): LinearizeState {
    return this.stateManager.getLinearize();
  }

  setOutOfRange(mode: number): void {
    this.stateManager.setOutOfRange(mode);
  }

  getOutOfRange(): number {
    return this.stateManager.getOutOfRange();
  }

  setChannelSwizzle(swizzle: ChannelSwizzle): void {
    this.stateManager.setChannelSwizzle(swizzle);
  }

  getChannelSwizzle(): ChannelSwizzle {
    return this.stateManager.getChannelSwizzle();
  }

  setToneMappingState(state: ToneMappingState): void {
    this.stateManager.setToneMappingState(state);
  }

  getToneMappingState(): ToneMappingState {
    return this.stateManager.getToneMappingState();
  }

  resetToneMappingState(): void {
    this.stateManager.resetToneMappingState();
  }

  setHDROutputMode(mode: 'sdr' | 'hlg' | 'pq' | 'extended', capabilities: DisplayCapabilities): boolean {
    if (!this.gl) return false;

    const previousMode = this.hdrOutputMode;
    const previousHalfFloat = this.usingHalfFloatBackbuffer;
    const previousColorSpace = this.gl.drawingBufferColorSpace;
    try {
      let targetColorSpace: ExtendedColorSpace;
      switch (mode) {
        case 'hlg':
          targetColorSpace = 'rec2100-hlg';
          break;
        case 'pq':
          targetColorSpace = 'rec2100-pq';
          break;
        case 'extended':
          targetColorSpace = capabilities.webglP3 ? 'display-p3' : 'srgb';
          break;
        default:
          targetColorSpace = capabilities.webglP3 ? 'display-p3' : 'srgb';
      }

      this.gl.drawingBufferColorSpace = targetColorSpace;

      // Verify the assignment stuck (browser silently ignores unsupported values)
      if ((mode === 'hlg' || mode === 'pq') && this.gl.drawingBufferColorSpace !== targetColorSpace) {
        log.warn(
          `drawingBufferColorSpace='${targetColorSpace}' not supported (got '${this.gl.drawingBufferColorSpace}')`,
        );
        this.hdrOutputMode = previousMode;
        return false;
      }

      this.hdrOutputMode = mode;

      // Request half-float drawing buffer for HDR modes
      if (mode !== 'sdr' && typeof this.gl.drawingBufferStorage === 'function' && this.canvas) {
        try {
          this.gl.drawingBufferStorage(this.gl.RGBA16F, this.canvas.width, this.canvas.height);
          this.usingHalfFloatBackbuffer = true;
        } catch (e) {
          log.warn('drawingBufferStorage(RGBA16F) failed:', e);
          this.usingHalfFloatBackbuffer = false;
          // Extended mode requires half-float backbuffer — fall back
          if (mode === 'extended') {
            log.warn('Extended HDR mode requires half-float backbuffer; falling back');
            this.hdrOutputMode = previousMode;
            this.gl.drawingBufferColorSpace = previousColorSpace;
            return false;
          }
        }
      } else if (mode === 'sdr') {
        // Revert to RGBA8 backbuffer when switching back to SDR
        if (this.usingHalfFloatBackbuffer && typeof this.gl.drawingBufferStorage === 'function' && this.canvas) {
          try {
            this.gl.drawingBufferStorage(this.gl.RGBA8, this.canvas.width, this.canvas.height);
          } catch (e) {
            log.warn('drawingBufferStorage(RGBA8) revert failed:', e);
          }
        }
        this.usingHalfFloatBackbuffer = false;
      }

      // Attempt to configure HDR metadata when entering HDR mode
      if (mode !== 'sdr') {
        this.tryConfigureHDRMetadata();
      }

      if (mode !== previousMode || this.gl.drawingBufferColorSpace !== previousColorSpace) {
        this.outputConfigChanged = true;
      }
      return true;
    } catch (e) {
      // Ensure all state is rolled back to its previous value
      log.warn('Failed to set HDR output mode:', e);
      this.hdrOutputMode = previousMode;
      this.usingHalfFloatBackbuffer = previousHalfFloat;
      try {
        this.gl.drawingBufferColorSpace = previousColorSpace;
      } catch {
        /* best effort */
      }
      return false;
    }
  }

  getHDROutputMode(): 'sdr' | 'hlg' | 'pq' | 'extended' {
    return this.hdrOutputMode;
  }

  /**
   * Set the HDR headroom (peak luminance / SDR white luminance).
   * Values > 1.0 indicate the display can show brighter-than-SDR-white.
   * Used by tone mapping to preserve highlights up to display peak brightness.
   */
  setHDRHeadroom(headroom: number): void {
    // Sanitize non-finite (NaN, ±Infinity) to default 1.0 first — Math.min/max
    // propagate NaN, so a NaN input would otherwise reach the GPU uniform and
    // poison every tone mapping division. Then clamp to [1.0, 100.0]: values
    // beyond 100x SDR white are unreasonable and could cause numerical issues
    // in shader math.
    const next = Number.isFinite(headroom) ? Math.min(100.0, Math.max(1.0, headroom)) : 1.0;
    if (next !== this.hdrHeadroom) this.outputConfigChanged = true;
    this.hdrHeadroom = next;
  }

  /**
   * Get the current HDR headroom value.
   * Returns 1.0 for SDR, >1.0 for HDR displays.
   */
  getHDRHeadroom(): number {
    return this.hdrHeadroom;
  }

  /**
   * Returns the last `u_inputTransfer` code that was bound during a render
   * call. Used by E2E and unit tests to verify the MED-51 LUT output color
   * space cascade resolves to the expected EOTF code at the renderer boundary.
   *
   * Codes follow the `INPUT_TRANSFER_*` constants in `ShaderConstants.ts`.
   *
   * @internal Test-only. Not part of the public API.
   */
  getLastInputTransferCodeForTest(): number {
    return this._lastInputTransferCode;
  }

  /**
   * Returns the last `u_outputEncoding` code bound during a render call other
   * than a scope readback (`OUTPUT_ENCODING_*` in RenderConfig).
   *
   * @internal Test-only. Not part of the public API.
   */
  getLastOutputEncodingCodeForTest(): OutputEncodingCode {
    return this._lastOutputEncodingCode;
  }

  /**
   * Color space of the pixels this renderer writes to its drawing buffer.
   * Output primaries must be chosen from this, not from the display gamut:
   * a P3 display behind an 'srgb' drawing buffer still needs sRGB primaries.
   */
  getOutputColorSpace(): 'srgb' | 'display-p3' | 'rec2020' {
    if (this.hdrOutputMode === 'hlg' || this.hdrOutputMode === 'pq') return 'rec2020';
    const cs = this.gl && 'drawingBufferColorSpace' in this.gl ? this.gl.drawingBufferColorSpace : 'srgb';
    return cs === 'display-p3' ? 'display-p3' : 'srgb';
  }

  /**
   * Render the current image at reduced resolution for scope analysis
   * (histogram, waveform, vectorscope). The shader runs in scope analysis
   * mode: the result is the graded scene-referred signal, without tone
   * mapping or display stages (see beginScopeReadback for the exact list).
   *
   * Uses the existing RGBA16F FBO + PBO async readback infrastructure to
   * avoid GPU stalls. Returns float pixel data with rows in top-to-bottom
   * order (Y-flipped from GL convention) so scopes can consume directly.
   *
   * When the framebuffer is not HDR (SDR path), UNSIGNED_BYTE data is still
   * returned as float (divided by 255) via the existing readPixelFloat path.
   *
   * @param image The IPImage to render
   * @param targetWidth Desired scope analysis width (e.g. 320 for playback, 640 for paused)
   * @param targetHeight Desired scope analysis height (e.g. 180 for playback, 360 for paused)
   * @param options.sync Read back synchronously instead of through the PBO ring,
   *   which otherwise returns the previous call's pixels
   * @returns Float32Array in RGBA top-to-bottom row order, or null on failure
   */
  renderForScopes(
    image: IPImage,
    targetWidth: number,
    targetHeight: number,
    options?: { sync?: boolean },
  ): { data: Float32Array; width: number; height: number } | null {
    const gl = this.gl;
    if (!gl || !this.displayShader || this._contextLost) return null;

    // Use dedicated scope FBO/PBO pool (separate from display blit path)
    const rawPixels = this.renderImageToFloatAsyncForScopes(image, targetWidth, targetHeight, options?.sync === true);
    if (!rawPixels) return null;

    // Convert Uint8Array readback to Float32Array for downstream consumers,
    // or copy Float32Array so Y-flip doesn't mutate the shared PBO cache.
    let result: Float32Array;
    if (rawPixels instanceof Uint8Array) {
      result = new Float32Array(rawPixels.length);
      for (let i = 0; i < rawPixels.length; i++) {
        result[i] = rawPixels[i]! / 255.0;
      }
    } else {
      result = new Float32Array(rawPixels);
    }

    // Y-flip: gl.readPixels returns bottom-to-top rows; scopes expect top-to-bottom.
    const rowSize = targetWidth * RGBA_CHANNELS;
    const halfHeight = targetHeight >> 1;
    // Reuse cached temp row to avoid per-call allocation
    if (!this.scopeTempRow || this.scopeTempRow.length !== rowSize) {
      this.scopeTempRow = new Float32Array(rowSize);
    }
    for (let y = 0; y < halfHeight; y++) {
      const topOffset = y * rowSize;
      const bottomOffset = (targetHeight - 1 - y) * rowSize;
      this.scopeTempRow.set(result.subarray(topOffset, topOffset + rowSize));
      result.copyWithin(topOffset, bottomOffset, bottomOffset + rowSize);
      result.set(this.scopeTempRow, bottomOffset);
    }

    return { data: result, width: targetWidth, height: targetHeight };
  }

  /**
   * Async PBO readback using the dedicated scope FBO/PBO pool.
   * Identical logic to renderImageToFloatAsync but uses scope-specific resources
   * to avoid contention with the display blit path.
   */
  private renderImageToFloatAsyncForScopes(
    image: IPImage,
    width: number,
    height: number,
    sync = false,
  ): Float32Array | Uint8Array | null {
    const gl = this.gl;
    if (!gl || !this.displayShader || this._contextLost) return null;

    const neededFormat = isHDRContent(image) ? 'rgba16f' : 'rgba8';
    const isSDR = neededFormat === 'rgba8';

    // RGBA16F FBO requires EXT_color_buffer_float; RGBA8 does not
    if (!isSDR) {
      if (this.hasColorBufferFloat === null) {
        this.hasColorBufferFloat = gl.getExtension('EXT_color_buffer_float') !== null;
      }
      if (!this.hasColorBufferFloat) return null;
    }

    // Ensure scope FBO exists and matches dimensions + format
    this.ensureScopeFBO(width, height, neededFormat);
    if (!this.scopeFBO) return null;

    // Sync readback returns this call's frame instead of the previous one.
    // The render worker uses it: a stall there does not block the UI thread.
    if (sync) {
      return this.renderImageToFloatSync(image, width, height, this.scopeFBO);
    }

    // If dimensions or format changed, invalidate scope PBO state
    if (this.scopePBOWidth !== width || this.scopePBOHeight !== height || this.scopePBOFormat !== neededFormat) {
      this.disposeScopePBOs();
    }

    // Ensure scope PBOs exist
    this.ensureScopePBOs(width, height, neededFormat);

    // If PBO allocation failed, fall back to sync path using scope FBO
    if (!this.scopePBOs[0] || !this.scopePBOs[1]) {
      return this.renderImageToFloatSync(image, width, height, this.scopeFBO);
    }

    const pixelCount = width * height * RGBA_CHANNELS;
    if (isSDR) {
      if (!this.scopePBOCachedPixelsUint8 || this.scopePBOCachedPixelsUint8.length !== pixelCount) {
        this.scopePBOCachedPixelsUint8 = new Uint8Array(pixelCount);
      }
    } else {
      if (!this.scopePBOCachedPixels || this.scopePBOCachedPixels.length !== pixelCount) {
        this.scopePBOCachedPixels = new Float32Array(pixelCount);
      }
    }

    // Step 1: Render current frame to scope FBO
    const prevViewport = gl.getParameter(gl.VIEWPORT) as Int32Array;
    const endScopeReadback = this.beginScopeReadback(isSDR);

    const readType = isSDR ? gl.UNSIGNED_BYTE : gl.FLOAT;
    const readBuf = isSDR ? this.scopePBOCachedPixelsUint8! : this.scopePBOCachedPixels!;

    try {
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.scopeFBO);
      gl.viewport(0, 0, width, height);
      gl.clearColor(0, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      this.renderImage(image, 0, 0, 1, 1);

      // Step 2: Consume any PBO whose GPU fence has signaled
      for (let i = 0; i < 2; i++) {
        const fence = this.scopePBOFences[i];
        if (fence && gl.getSyncParameter(fence, gl.SYNC_STATUS) === gl.SIGNALED) {
          gl.deleteSync(fence);
          this.scopePBOFences[i] = null;
          gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.scopePBOs[i]!);
          gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, readBuf);
          gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
          this.scopePBOReady = true;
        }
      }

      // Step 3: Start async readPixels into an idle PBO
      for (let i = 0; i < 2; i++) {
        if (!this.scopePBOFences[i]) {
          gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.scopePBOs[i]!);
          gl.readPixels(0, 0, width, height, gl.RGBA, readType, 0);
          gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
          this.scopePBOFences[i] = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
          gl.flush();
          break;
        }
      }

      // Step 4: First-frame fallback — sync readPixels (one-time stall)
      if (!this.scopePBOReady) {
        gl.readPixels(0, 0, width, height, gl.RGBA, readType, readBuf);
        this.scopePBOReady = true;
      }
    } finally {
      endScopeReadback();
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(prevViewport[0]!, prevViewport[1]!, prevViewport[2]!, prevViewport[3]!);
    }

    return readBuf;
  }

  /**
   * Switch the next renderImage() calls to scope analysis and return the
   * function that switches back.
   *
   * Scopes measure the graded scene-referred signal, the same on SDR and HDR
   * displays and whatever the drawing buffer's encoding:
   * - included: input decode (linearize, EOTF, file LUT, input primaries to the
   *   BT.709 working space), every grading stage (exposure, CDL, curves,
   *   wheels, look LUT, ...), sharpen, creative per-channel gamma, inversion
   *   and premultiplication;
   * - excluded: out-of-range overlay, tone mapping, gamut mapping, output
   *   primaries, display LUT, display transfer (linear output), display gamma
   *   and brightness, channel isolation, false color, contour, zebra,
   *   dither/quantize and the background pattern (u_scopeAnalysis in
   *   viewer.frag.glsl).
   * HDR content is read back unclamped (1.0 = 203 cd/m²); SDR content reads
   * back through an RGBA8 target, so it stays in [0, 1].
   */
  private beginScopeReadback(isSDR: boolean): () => void {
    const prevHdrMode = this.hdrOutputMode;
    // A scope readback is not a display render: keep a pending output change.
    const pendingOutputChange = this.outputConfigChanged;
    // SDR: clamp output to [0,1] for the RGBA8 FBO; HDR: preserve >1.0 values
    this.hdrOutputMode = isSDR ? 'sdr' : 'hlg';
    this._readbackEncoding = OUTPUT_ENCODING_LINEAR;
    this._scopeAnalysis = true;
    return () => {
      this.hdrOutputMode = prevHdrMode;
      this._readbackEncoding = null;
      this._scopeAnalysis = false;
      this.outputConfigChanged = pendingOutputChange;
    };
  }

  /**
   * Synchronous float readback using a specific FBO (fallback when PBOs fail).
   */
  private renderImageToFloatSync(
    image: IPImage,
    width: number,
    height: number,
    fbo: WebGLFramebuffer,
  ): Float32Array | Uint8Array | null {
    const gl = this.gl;
    if (!gl || !this.displayShader) return null;

    const isSDR = !isHDRContent(image);

    const prevViewport = gl.getParameter(gl.VIEWPORT) as Int32Array;
    const endScopeReadback = this.beginScopeReadback(isSDR);

    const pixelCount = width * height * RGBA_CHANNELS;
    const pixels: Float32Array | Uint8Array = isSDR ? new Uint8Array(pixelCount) : new Float32Array(pixelCount);
    const readType = isSDR ? gl.UNSIGNED_BYTE : gl.FLOAT;
    try {
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.viewport(0, 0, width, height);
      gl.clearColor(0, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      this.renderImage(image, 0, 0, 1, 1);
      gl.readPixels(0, 0, width, height, gl.RGBA, readType, pixels);
    } finally {
      endScopeReadback();
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(prevViewport[0]!, prevViewport[1]!, prevViewport[2]!, prevViewport[3]!);
    }

    return gl.getError() === gl.NO_ERROR ? pixels : null;
  }

  /**
   * Ensure scope-dedicated FBO exists and matches dimensions.
   */
  private ensureScopeFBO(width: number, height: number, format: 'rgba16f' | 'rgba8' = 'rgba16f'): void {
    const gl = this.gl;
    if (!gl) return;

    if (
      this.scopeFBO &&
      this.scopeFBOWidth === width &&
      this.scopeFBOHeight === height &&
      this.scopeFBOFormat === format
    ) {
      return;
    }

    if (this.scopeFBOTexture) {
      gl.deleteTexture(this.scopeFBOTexture);
      this.scopeFBOTexture = null;
    }
    if (this.scopeFBO) {
      gl.deleteFramebuffer(this.scopeFBO);
      this.scopeFBO = null;
    }

    const texture = gl.createTexture();
    if (!texture) return;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    if (format === 'rgba8') {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    } else {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, width, height, 0, gl.RGBA, gl.FLOAT, null);
    }
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    const fbo = gl.createFramebuffer();
    if (!fbo) {
      gl.deleteTexture(texture);
      return;
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);

    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, null);

    if (status !== gl.FRAMEBUFFER_COMPLETE) {
      log.warn('Scope FBO not complete, status:', status);
      gl.deleteFramebuffer(fbo);
      gl.deleteTexture(texture);
      return;
    }

    this.scopeFBO = fbo;
    this.scopeFBOTexture = texture;
    this.scopeFBOWidth = width;
    this.scopeFBOHeight = height;
    this.scopeFBOFormat = format;
  }

  /**
   * Ensure scope-dedicated PBOs exist.
   */
  private ensureScopePBOs(width: number, height: number, format: 'rgba16f' | 'rgba8' = 'rgba16f'): void {
    const gl = this.gl;
    if (!gl) return;
    if (
      this.scopePBOs[0] &&
      this.scopePBOs[1] &&
      this.scopePBOFormat === format &&
      this.scopePBOWidth === width &&
      this.scopePBOHeight === height
    ) {
      return;
    }

    // If PBOs exist but format changed, dispose them first
    if (this.scopePBOs[0] || this.scopePBOs[1]) {
      this.disposeScopePBOs();
    }

    const bytesPerChannel = format === 'rgba8' ? 1 : Float32Array.BYTES_PER_ELEMENT;
    const byteSize = width * height * RGBA_CHANNELS * bytesPerChannel;
    const pbo0 = gl.createBuffer();
    const pbo1 = gl.createBuffer();
    if (!pbo0 || !pbo1) {
      if (pbo0) gl.deleteBuffer(pbo0);
      if (pbo1) gl.deleteBuffer(pbo1);
      return;
    }
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pbo0);
    gl.bufferData(gl.PIXEL_PACK_BUFFER, byteSize, gl.DYNAMIC_READ);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pbo1);
    gl.bufferData(gl.PIXEL_PACK_BUFFER, byteSize, gl.DYNAMIC_READ);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    this.scopePBOs[0] = pbo0;
    this.scopePBOs[1] = pbo1;
    this.scopePBOWidth = width;
    this.scopePBOHeight = height;
    this.scopePBOReady = false;
    this.scopePBOCachedPixels = null;
    this.scopePBOCachedPixelsUint8 = null;
    this.scopePBOFormat = format;
  }

  /**
   * Clean up scope-dedicated PBO resources.
   */
  private disposeScopePBOs(): void {
    const gl = this.gl;
    if (gl) {
      if (this.scopePBOs[0]) {
        gl.deleteBuffer(this.scopePBOs[0]);
        this.scopePBOs[0] = null;
      }
      if (this.scopePBOs[1]) {
        gl.deleteBuffer(this.scopePBOs[1]);
        this.scopePBOs[1] = null;
      }
      if (this.scopePBOFences[0]) {
        gl.deleteSync(this.scopePBOFences[0]);
        this.scopePBOFences[0] = null;
      }
      if (this.scopePBOFences[1]) {
        gl.deleteSync(this.scopePBOFences[1]);
        this.scopePBOFences[1] = null;
      }
    }
    this.scopePBOWidth = 0;
    this.scopePBOHeight = 0;
    this.scopePBOReady = false;
    this.scopePBOCachedPixels = null;
    this.scopePBOFormat = 'rgba16f';
    this.scopePBOCachedPixelsUint8 = null;
  }

  setBackgroundPattern(state: BackgroundPatternState): void {
    this.stateManager.setBackgroundPattern(state);
  }

  // --- Phase 2: Pixel readback ---

  readPixelFloat(x: number, y: number, width: number, height: number): Float32Array | null {
    const gl = this.gl;
    if (!gl || !this.canvas || this._contextLost) return null;
    const glY = this.canvas.height - y - height; // WebGL Y is flipped
    const count = width * height * 4;

    // Query the implementation-supported readPixels type for the current framebuffer.
    const readType = gl.getParameter(gl.IMPLEMENTATION_COLOR_READ_TYPE) as number;

    if (readType === gl.FLOAT) {
      // HDR float framebuffer -- read directly into Float32Array
      const pixels = new Float32Array(count);
      gl.readPixels(x, glY, width, height, gl.RGBA, gl.FLOAT, pixels);
      return gl.getError() === gl.NO_ERROR ? pixels : null;
    }

    // Default (8-bit) framebuffer -- read as UNSIGNED_BYTE then convert to float
    const bytes = new Uint8Array(count);
    gl.readPixels(x, glY, width, height, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
    if (gl.getError() !== gl.NO_ERROR) return null;
    const pixels = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      pixels[i] = bytes[i]! / 255;
    }
    return pixels;
  }

  // --- Offscreen RGBA16F FBO rendering (WebGPU HDR blit path) ---

  /**
   * Render an image through the full shader pipeline into an offscreen RGBA16F
   * FBO, then read back the float pixel data via readPixels(FLOAT).
   *
   * This preserves HDR values > 1.0 that would be clamped by the default RGBA8
   * backbuffer. The returned Float32Array can be uploaded to a WebGPU HDR canvas.
   *
   * Row order: bottom-to-top (WebGL convention). The caller (WGSL shader) flips
   * via UV coordinates, so no CPU row-flip is performed here.
   *
   * `encoding` is the signal the destination canvas expects (see
   * `outputEncodingForCanvasColorSpace`); it defaults to linear light.
   *
   * Returns null if EXT_color_buffer_float is unavailable or rendering fails.
   */
  renderImageToFloat(
    image: IPImage,
    width: number,
    height: number,
    encoding: OutputEncodingCode = OUTPUT_ENCODING_LINEAR,
  ): Float32Array | null {
    const gl = this.gl;
    if (!gl || !this.displayShader || this._contextLost) return null;

    // Check EXT_color_buffer_float once (required for RGBA16F render target)
    if (this.hasColorBufferFloat === null) {
      this.hasColorBufferFloat = gl.getExtension('EXT_color_buffer_float') !== null;
    }
    if (!this.hasColorBufferFloat) {
      log.warn('EXT_color_buffer_float not available; renderImageToFloat disabled');
      return null;
    }

    // Ensure FBO exists and matches dimensions
    this.ensureHDRFBO(width, height);
    if (!this.hdrFBO) return null;

    // Save current viewport and HDR output state
    const prevViewport = gl.getParameter(gl.VIEWPORT) as Int32Array;
    const prevHdrMode = this.hdrOutputMode;

    // IMPORTANT: Temporarily set any non-SDR mode so renderImage() emits
    // u_outputMode=HDR (which skips [0,1] clamping in the shader). The
    // specific mode ('hlg') is irrelevant — only the SDR vs non-SDR
    // distinction matters. Without this, values > 1.0 are clamped,
    // defeating the purpose of the RGBA16F FBO.
    this.hdrOutputMode = 'hlg';
    this._readbackEncoding = encoding;

    // Bind FBO and render
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.hdrFBO);
    gl.viewport(0, 0, width, height);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);

    // Render image using the existing pipeline (renderImage draws to the currently bound FBO)
    this.renderImage(image, 0, 0, 1, 1);

    // Restore HDR output mode immediately after rendering
    this.hdrOutputMode = prevHdrMode;
    this._readbackEncoding = null;

    // Read float pixels (reuse buffer across frames and across the switch
    // between interaction and full resolution)
    const pixelCount = width * height * RGBA_CHANNELS;
    const pixels = this.growOnlyFloatView('sync', pixelCount);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.FLOAT, pixels);

    const err = gl.getError();

    // Unbind FBO and restore viewport
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(prevViewport[0]!, prevViewport[1]!, prevViewport[2]!, prevViewport[3]!);

    if (err !== gl.NO_ERROR) {
      log.warn('readPixels(FLOAT) failed with GL error:', err);
      return null;
    }

    return pixels;
  }

  /**
   * Render one frame through the full viewer shader pipeline into a private
   * RGBA16F framebuffer of `width` x `height` and read it back, for still and
   * sequence export.
   *
   * `source` is either an IPImage (the HDR/float path of renderImage) or a
   * display-encoded SDR source (the path of renderSDRFrame); the caller picks
   * the one the viewer uses for the frame so the export matches the screen.
   * The current render state (applyRenderState, user transform, texture
   * filter) is used as is; output primaries are set here from `target`.
   *
   * Nothing is drawn to the drawing buffer and the shared FBOs and readback
   * buffers of the scope and HDR-blit paths are not touched. The returned
   * array is newly allocated, RGBA, rows top-to-bottom.
   *
   * Returns null when the context is unavailable, float color buffers are not
   * supported, the framebuffer cannot be created, or a GL error occurs.
   */
  renderFrameForExport(
    source: IPImage | SDRFrameSource,
    width: number,
    height: number,
    target: ExportRenderTarget,
  ): Float32Array | null {
    const gl = this.gl;
    if (!gl || !this.displayShader || this._contextLost || !this.displayShader.isReady()) return null;
    if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) return null;

    if (this.hasColorBufferFloat === null) {
      this.hasColorBufferFloat = gl.getExtension('EXT_color_buffer_float') !== null;
    }
    if (!this.hasColorBufferFloat) {
      log.warn('EXT_color_buffer_float not available; export render disabled');
      return null;
    }

    const texture = gl.createTexture();
    const fbo = gl.createFramebuffer();
    if (!texture || !fbo) {
      if (texture) gl.deleteTexture(texture);
      if (fbo) gl.deleteFramebuffer(fbo);
      return null;
    }

    const [vx = 0, vy = 0, vw = 0, vh = 0] = gl.getParameter(gl.VIEWPORT) as Int32Array;
    const prevHdrMode = this.hdrOutputMode;
    const prevOutputConfigChanged = this.outputConfigChanged;

    try {
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, width, height, 0, gl.RGBA, gl.FLOAT, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.bindTexture(gl.TEXTURE_2D, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
      const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
      if (status !== gl.FRAMEBUFFER_COMPLETE) {
        log.warn('Export FBO not complete, status:', status);
        return null;
      }

      gl.viewport(0, 0, width, height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);

      // Any non-SDR mode makes renderImage() emit u_outputMode=HDR and the
      // renderer's headroom; 'sdr' gives the SDR clamp and a headroom of 1.
      this.hdrOutputMode = target.outputMode === 'sdr' ? 'sdr' : 'hlg';

      let drawn: boolean;
      if (isIPImageSource(source)) {
        this.setColorPrimaries(
          this.ocioWasmActive ? undefined : source.metadata.colorPrimaries,
          this.ocioWasmActive ? 'srgb' : target.outputColorSpace,
        );
        this._readbackEncoding = target.encoding;
        this.renderImage(source, 0, 0, 1, 1);
        drawn = true;
      } else {
        // SDR sources are display-encoded and skip the primaries matrices;
        // the browser converts them to the target gamut on upload.
        this.setColorPrimaries(undefined, 'srgb');
        drawn = this.drawSDRFrame(source, target.outputColorSpace === 'display-p3' ? 'display-p3' : 'srgb');
      }
      if (!drawn) return null;

      const out = new Float32Array(width * height * RGBA_CHANNELS);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.FLOAT, out);
      const err = gl.getError();
      if (err !== gl.NO_ERROR) {
        log.warn('Export readPixels(FLOAT) failed with GL error:', err);
        return null;
      }
      flipRowsInPlace(out, width, height, RGBA_CHANNELS);
      return out;
    } finally {
      this.hdrOutputMode = prevHdrMode;
      this.outputConfigChanged = prevOutputConfigChanged;
      this._readbackEncoding = null;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(vx, vy, vw, vh);
      gl.deleteFramebuffer(fbo);
      gl.deleteTexture(texture);
    }
  }

  /**
   * Async PBO readback: renders to RGBA16F FBO, starts a non-blocking
   * readPixels into a PBO, and returns the PREVIOUS frame's data immediately.
   *
   * Double-buffered: two PBOs alternate each frame.
   * - Frame N: render → async readPixels into idle PBO, poll other PBO's fence
   * - If fence signaled: getBufferSubData (fast, ~0.6ms), cache result
   * - If fence not signaled: return previously cached data (no stall)
   *
   * On the very first call, performs a synchronous readPixels directly from
   * the FBO to provide immediate data (one-time GPU stall).
   *
   * Uses getSyncParameter to poll fences (non-blocking). Only reads a PBO
   * when its fence is confirmed SIGNALED, avoiding ANGLE performance warnings.
   * Only writes to PBOs with no pending fence, preventing "written again"
   * warnings.
   *
   * Falls back to synchronous renderImageToFloat if PBO allocation fails.
   *
   * Trade-off: 1 frame of latency (imperceptible at 30-60fps) in exchange
   * for eliminating the 8-25ms GPU sync stall per frame.
   */
  renderImageToFloatAsync(
    image: IPImage,
    width: number,
    height: number,
    encoding: OutputEncodingCode = OUTPUT_ENCODING_LINEAR,
  ): Float32Array | null {
    const gl = this.gl;
    if (!gl || !this.displayShader || this._contextLost) return null;

    // Check EXT_color_buffer_float once
    if (this.hasColorBufferFloat === null) {
      this.hasColorBufferFloat = gl.getExtension('EXT_color_buffer_float') !== null;
    }
    if (!this.hasColorBufferFloat) return null;

    // Ensure FBO exists and matches dimensions
    this.ensureHDRFBO(width, height);
    if (!this.hdrFBO) return null;

    // If dimensions changed, invalidate PBO state
    if (this.hdrPBOWidth !== width || this.hdrPBOHeight !== height) {
      this.disposeHDRPBOs();
    }

    // Ensure PBOs exist
    this.ensureHDRPBOs(width, height);

    // If PBO allocation failed, fall back to sync path
    if (!this.hdrPBOs[0] || !this.hdrPBOs[1]) {
      return this.renderImageToFloat(image, width, height, encoding);
    }

    const pixelCount = width * height * RGBA_CHANNELS;
    if (!this.hdrPBOCachedPixels || this.hdrPBOCachedPixels.length !== pixelCount) {
      this.hdrPBOCachedPixels = this.growOnlyFloatView('pbo', pixelCount);
    }

    // Step 1: Render current frame to FBO
    const prevViewport = gl.getParameter(gl.VIEWPORT) as Int32Array;
    const prevHdrMode = this.hdrOutputMode;
    this.hdrOutputMode = 'hlg';
    this._readbackEncoding = encoding;

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.hdrFBO);
    gl.viewport(0, 0, width, height);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    this.renderImage(image, 0, 0, 1, 1);
    this.hdrOutputMode = prevHdrMode;
    this._readbackEncoding = null;

    // Step 2: Consume any PBO whose GPU fence has signaled.
    // Only reads when getSyncParameter confirms SIGNALED — avoids the
    // "read without fence" ANGLE warning that clientWaitSync(timeout=0)
    // would cause (WebGL2 MAX_CLIENT_WAIT_TIMEOUT_WEBGL is 0).
    for (let i = 0; i < 2; i++) {
      const fence = this.hdrPBOFences[i];
      if (fence && gl.getSyncParameter(fence, gl.SYNC_STATUS) === gl.SIGNALED) {
        gl.deleteSync(fence);
        this.hdrPBOFences[i] = null;
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.hdrPBOs[i]!);
        gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, this.hdrPBOCachedPixels!);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
        this.hdrPBOReady = true;
      }
    }

    // Step 3: Start async readPixels into an idle PBO (no pending fence).
    // Only writes to PBOs whose data has been consumed (fence cleared),
    // preventing the "written again before read" ANGLE warning.
    for (let i = 0; i < 2; i++) {
      if (!this.hdrPBOFences[i]) {
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.hdrPBOs[i]!);
        gl.readPixels(0, 0, width, height, gl.RGBA, gl.FLOAT, 0);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
        this.hdrPBOFences[i] = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
        gl.flush();
        break;
      }
    }

    // Step 4: First-frame fallback — no PBO data yet, sync readPixels from
    // the FBO (still bound). One-time stall (~8-25ms).
    if (!this.hdrPBOReady) {
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.FLOAT, this.hdrPBOCachedPixels!);
      this.hdrPBOReady = true;
    }

    // Unbind FBO and restore viewport
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(prevViewport[0]!, prevViewport[1]!, prevViewport[2]!, prevViewport[3]!);

    return this.hdrPBOCachedPixels;
  }

  /**
   * Float readback storage that only grows: the blit paths alternate between
   * the reduced interaction resolution and the full resolution, and reusing
   * the larger allocation avoids a new multi-megabyte array on every switch.
   * Returns a view of exactly `count` floats.
   */
  private growOnlyFloatView(kind: 'sync' | 'pbo', count: number): Float32Array {
    let store = kind === 'sync' ? this.hdrReadbackBuffer : this.hdrPBOPixelStore;
    if (!store || store.length < count) {
      store = new Float32Array(count);
      if (kind === 'sync') this.hdrReadbackBuffer = store;
      else this.hdrPBOPixelStore = store;
    }
    return store.length === count ? store : store.subarray(0, count);
  }

  /**
   * Ensure double-buffered PBOs exist for async readback.
   */
  private ensureHDRPBOs(width: number, height: number): void {
    const gl = this.gl;
    if (!gl) return;
    if (this.hdrPBOs[0] && this.hdrPBOs[1]) return; // already allocated

    const byteSize = width * height * RGBA_CHANNELS * Float32Array.BYTES_PER_ELEMENT;

    const pbo0 = gl.createBuffer();
    const pbo1 = gl.createBuffer();
    if (!pbo0 || !pbo1) {
      if (pbo0) gl.deleteBuffer(pbo0);
      if (pbo1) gl.deleteBuffer(pbo1);
      return;
    }
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pbo0);
    gl.bufferData(gl.PIXEL_PACK_BUFFER, byteSize, gl.DYNAMIC_READ);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pbo1);
    gl.bufferData(gl.PIXEL_PACK_BUFFER, byteSize, gl.DYNAMIC_READ);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    this.hdrPBOs[0] = pbo0;
    this.hdrPBOs[1] = pbo1;

    this.hdrPBOWidth = width;
    this.hdrPBOHeight = height;
    this.hdrPBOReady = false;
    this.hdrPBOCachedPixels = null;
  }

  /**
   * Clean up PBO resources.
   */
  private disposeHDRPBOs(): void {
    const gl = this.gl;
    if (gl) {
      if (this.hdrPBOs[0]) {
        gl.deleteBuffer(this.hdrPBOs[0]);
        this.hdrPBOs[0] = null;
      }
      if (this.hdrPBOs[1]) {
        gl.deleteBuffer(this.hdrPBOs[1]);
        this.hdrPBOs[1] = null;
      }
      if (this.hdrPBOFences[0]) {
        gl.deleteSync(this.hdrPBOFences[0]);
        this.hdrPBOFences[0] = null;
      }
      if (this.hdrPBOFences[1]) {
        gl.deleteSync(this.hdrPBOFences[1]);
        this.hdrPBOFences[1] = null;
      }
    }
    this.hdrPBOWidth = 0;
    this.hdrPBOHeight = 0;
    this.hdrPBOReady = false;
    this.hdrPBOCachedPixels = null;
  }

  /**
   * Ensure the offscreen RGBA16F FBO exists and matches the requested dimensions.
   */
  private ensureHDRFBO(width: number, height: number): void {
    const gl = this.gl;
    if (!gl) return;

    if (this.hdrFBO && this.hdrFBOWidth === width && this.hdrFBOHeight === height) {
      return; // Already correct size
    }

    // Delete old resources
    if (this.hdrFBOTexture) {
      gl.deleteTexture(this.hdrFBOTexture);
      this.hdrFBOTexture = null;
    }
    if (this.hdrFBO) {
      gl.deleteFramebuffer(this.hdrFBO);
      this.hdrFBO = null;
    }

    // Create texture
    const texture = gl.createTexture();
    if (!texture) return;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, width, height, 0, gl.RGBA, gl.FLOAT, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    // Create FBO and attach texture
    const fbo = gl.createFramebuffer();
    if (!fbo) {
      gl.deleteTexture(texture);
      return;
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);

    // Verify completeness
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, null);

    if (status !== gl.FRAMEBUFFER_COMPLETE) {
      log.warn('RGBA16F FBO not complete, status:', status);
      gl.deleteFramebuffer(fbo);
      gl.deleteTexture(texture);
      return;
    }

    this.hdrFBO = fbo;
    this.hdrFBOTexture = texture;
    this.hdrFBOWidth = width;
    this.hdrFBOHeight = height;
  }

  // --- Effect setters (delegating to ShaderStateManager) ---

  setCDL(cdl: CDLValues): void {
    this.stateManager.setCDL(cdl);
  }

  setCurvesLUT(luts: CurveLUTs | null): void {
    this.stateManager.setCurvesLUT(luts);
  }

  setColorWheels(state: ColorWheelsState): void {
    this.stateManager.setColorWheels(state);
  }

  setFalseColor(state: FalseColorState): void {
    this.stateManager.setFalseColor(state);
  }

  setZebraStripes(state: ZebraState): void {
    this.stateManager.setZebraStripes(state);
  }

  setChannelMode(mode: ChannelMode): void {
    this.stateManager.setChannelMode(mode);
  }

  setLUT(lutData: Float32Array | null, lutSize: number, intensity: number): void {
    this.stateManager.setLUT(lutData, lutSize, intensity);
  }

  setFileLUT(
    data: Float32Array | null,
    size: number,
    intensity: number,
    domainMin?: [number, number, number],
    domainMax?: [number, number, number],
  ): void {
    this.stateManager.setFileLUT(data, size, intensity, domainMin, domainMax);
  }

  setLookLUT(
    data: Float32Array | null,
    size: number,
    intensity: number,
    domainMin?: [number, number, number],
    domainMax?: [number, number, number],
  ): void {
    this.stateManager.setLookLUT(data, size, intensity, domainMin, domainMax);
  }

  setDisplayLUT(
    data: Float32Array | null,
    size: number,
    intensity: number,
    domainMin?: [number, number, number],
    domainMax?: [number, number, number],
  ): void {
    this.stateManager.setDisplayLUT(data, size, intensity, domainMin, domainMax);
  }

  /**
   * Set the OCIO display transform for HDR / float sources (stage 7b'): a
   * float 3D LUT behind a log2 shaper, from OCIOProcessor.bakeLinearDisplayLUT.
   * Pass null to disable. Cheap to call every frame (dirty only on change).
   */
  setOCIOLUT(lut: { data: Float32Array; size: number; shaper: { epsilon: number; maxValue: number } } | null): void {
    this.ocioLUTActive = lut !== null && lut.size >= 2;
    this.stateManager.setOCIOLUT(lut);
  }

  /** Whether the OCIO float-pipeline stage is currently enabled. */
  isOCIOLUTActive(): boolean {
    return this.ocioLUTActive;
  }

  // -----------------------------------------------------------------------
  // OCIO WASM Integration
  // -----------------------------------------------------------------------

  /**
   * Set the OCIO WASM shader and 3D LUT for GPU-accelerated OCIO processing.
   *
   * When OCIO WASM is active, the baked 3D LUT from the WASM processor is
   * uploaded to a dedicated GPU texture and applied through the Look LUT
   * (u_lookLUT3D) pipeline path at full intensity (1.0). The translated GLSL
   * shader code and uniform metadata are stored for future dynamic shader
   * injection support.
   *
   * This method uses the existing 3D LUT infrastructure in the shader
   * (the `applyLUT3D()` function in viewer.frag.glsl), which performs
   * hardware-accelerated trilinear interpolation on the 3D texture.
   *
   * @param result - Pipeline result from OCIOWasmPipeline.buildDisplayPipeline()
   */
  setOCIOShader(result: OCIOPipelineResult | null): void {
    if (!result) {
      this.clearOCIOShader();
      return;
    }

    this.ocioWasmActive = true;
    this.ocioShaderCode = result.shader.code;
    this.ocioFunctionName = result.functionName;
    this.ocioUniforms = result.uniforms;

    // Upload the baked 3D LUT through the existing setLUT() path.
    // The OCIO baked LUT replaces any user-applied LUT when active.
    const lut = result.lut3D;
    this.stateManager.setLUT(lut.data, lut.size, 1.0);

    log.info(
      `OCIO WASM shader set: function=${result.functionName}` +
        ` uniforms=${result.uniforms.length}` +
        ` lut3dSize=${lut.size}` +
        ` fromWasm=${result.fromWasm}`,
    );
  }

  /**
   * Clear the OCIO WASM shader and restore the standard pipeline.
   */
  clearOCIOShader(): void {
    if (!this.ocioWasmActive) return;

    this.ocioWasmActive = false;
    this.ocioShaderCode = null;
    this.ocioFunctionName = null;
    this.ocioUniforms = null;

    // Disable the LUT (the caller should re-apply any user LUT if needed)
    this.stateManager.setLUT(null, 0, 0);

    log.info('OCIO WASM shader cleared');
  }

  /**
   * Whether the OCIO WASM shader is currently active.
   */
  isOCIOWasmActive(): boolean {
    return this.ocioWasmActive;
  }

  /**
   * Get the current OCIO WASM shader metadata (for debugging/inspection).
   */
  getOCIOShaderInfo(): {
    active: boolean;
    functionName: string | null;
    uniformCount: number;
    shaderCodeLength: number;
  } {
    return {
      active: this.ocioWasmActive,
      functionName: this.ocioFunctionName,
      uniformCount: this.ocioUniforms?.length ?? 0,
      shaderCodeLength: this.ocioShaderCode?.length ?? 0,
    };
  }

  private ensureLUT3DTexture(): void {
    const gl = this.gl;
    if (!gl) return;

    const snapshot = this.stateManager.getLUT3DSnapshot();

    if (!this.lut3DTexture) {
      this.lut3DTexture = gl.createTexture();
    }

    if (snapshot.dirty && snapshot.data && snapshot.size > 0) {
      const size = snapshot.size;
      const totalEntries = size * size * size;
      // Convert RGB Float32 data to RGBA Float32 for WebGL (3D textures need RGBA)
      // Reuse cached buffer if the LUT size hasn't changed
      if (!this.lut3DRGBABuffer || this.lut3DRGBABufferSize !== size) {
        this.lut3DRGBABuffer = new Float32Array(totalEntries * RGBA_CHANNELS);
        this.lut3DRGBABufferSize = size;
        // Pre-fill alpha channel to 1.0 once; only RGB values change per update
        const rgbaData = this.lut3DRGBABuffer;
        for (let i = 0; i < totalEntries; i++) {
          rgbaData[i * RGBA_CHANNELS + 3] = 1.0;
        }
      }
      const rgbaData = this.lut3DRGBABuffer;
      const src = snapshot.data;
      for (let i = 0; i < totalEntries; i++) {
        const dstOff = i * RGBA_CHANNELS;
        const srcOff = i * RGB_CHANNELS;
        rgbaData[dstOff] = src[srcOff]!;
        rgbaData[dstOff + 1] = src[srcOff + 1]!;
        rgbaData[dstOff + 2] = src[srcOff + 2]!;
        // alpha already 1.0 from initialization
      }

      gl.activeTexture(gl.TEXTURE3);
      gl.bindTexture(gl.TEXTURE_3D, this.lut3DTexture);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA32F, size, size, size, 0, gl.RGBA, gl.FLOAT, rgbaData);
      this.stateManager.clearTextureDirtyFlag('lut3DDirty');
    }
  }

  private ensureFileLUT3DTexture(): void {
    const gl = this.gl;
    if (!gl) return;

    const snapshot = this.stateManager.getFileLUT3DSnapshot();

    if (!this.fileLUT3DTexture) {
      this.fileLUT3DTexture = gl.createTexture();
    }

    if (snapshot.dirty && snapshot.data && snapshot.size > 0) {
      const size = snapshot.size;
      const totalEntries = size * size * size;
      if (!this.fileLUT3DRGBABuffer || this.fileLUT3DRGBABufferSize !== size) {
        this.fileLUT3DRGBABuffer = new Float32Array(totalEntries * RGBA_CHANNELS);
        this.fileLUT3DRGBABufferSize = size;
        const rgbaData = this.fileLUT3DRGBABuffer;
        for (let i = 0; i < totalEntries; i++) {
          rgbaData[i * RGBA_CHANNELS + 3] = 1.0;
        }
      }
      const rgbaData = this.fileLUT3DRGBABuffer;
      const src = snapshot.data;
      for (let i = 0; i < totalEntries; i++) {
        const dstOff = i * RGBA_CHANNELS;
        const srcOff = i * RGB_CHANNELS;
        rgbaData[dstOff] = src[srcOff]!;
        rgbaData[dstOff + 1] = src[srcOff + 1]!;
        rgbaData[dstOff + 2] = src[srcOff + 2]!;
      }

      gl.activeTexture(gl.TEXTURE6);
      gl.bindTexture(gl.TEXTURE_3D, this.fileLUT3DTexture);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA32F, size, size, size, 0, gl.RGBA, gl.FLOAT, rgbaData);
      this.stateManager.clearTextureDirtyFlag('fileLUT3DDirty');
    }
  }

  private ensureDisplayLUT3DTexture(): void {
    const gl = this.gl;
    if (!gl) return;

    const snapshot = this.stateManager.getDisplayLUT3DSnapshot();

    if (!this.displayLUT3DTexture) {
      this.displayLUT3DTexture = gl.createTexture();
    }

    if (snapshot.dirty && snapshot.data && snapshot.size > 0) {
      const size = snapshot.size;
      const totalEntries = size * size * size;
      if (!this.displayLUT3DRGBABuffer || this.displayLUT3DRGBABufferSize !== size) {
        this.displayLUT3DRGBABuffer = new Float32Array(totalEntries * RGBA_CHANNELS);
        this.displayLUT3DRGBABufferSize = size;
        const rgbaData = this.displayLUT3DRGBABuffer;
        for (let i = 0; i < totalEntries; i++) {
          rgbaData[i * RGBA_CHANNELS + 3] = 1.0;
        }
      }
      const rgbaData = this.displayLUT3DRGBABuffer;
      const src = snapshot.data;
      for (let i = 0; i < totalEntries; i++) {
        const dstOff = i * RGBA_CHANNELS;
        const srcOff = i * RGB_CHANNELS;
        rgbaData[dstOff] = src[srcOff]!;
        rgbaData[dstOff + 1] = src[srcOff + 1]!;
        rgbaData[dstOff + 2] = src[srcOff + 2]!;
      }

      gl.activeTexture(gl.TEXTURE7);
      gl.bindTexture(gl.TEXTURE_3D, this.displayLUT3DTexture);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA32F, size, size, size, 0, gl.RGBA, gl.FLOAT, rgbaData);
      this.stateManager.clearTextureDirtyFlag('displayLUT3DDirty');
    }
  }

  /**
   * Upload the OCIO display LUT (stage 7b'). Uploads when the data changed or
   * when the texture was (re)created, e.g. after a context restore.
   */
  private ensureOCIOLUT3DTexture(): void {
    const gl = this.gl;
    if (!gl) return;

    const snapshot = this.stateManager.getOCIOLUT3DSnapshot();
    const created = !this.ocioLUT3DTexture;
    if (created) {
      this.ocioLUT3DTexture = gl.createTexture();
    }

    if ((snapshot.dirty || created) && snapshot.data && snapshot.size > 0) {
      const size = snapshot.size;
      const totalEntries = size * size * size;
      if (!this.ocioLUT3DRGBABuffer || this.ocioLUT3DRGBABuffer.length !== totalEntries * RGBA_CHANNELS) {
        this.ocioLUT3DRGBABuffer = new Float32Array(totalEntries * RGBA_CHANNELS);
      }
      const rgbaData = this.ocioLUT3DRGBABuffer;
      const src = snapshot.data;
      for (let i = 0; i < totalEntries; i++) {
        const dstOff = i * RGBA_CHANNELS;
        const srcOff = i * RGB_CHANNELS;
        rgbaData[dstOff] = src[srcOff] ?? 0;
        rgbaData[dstOff + 1] = src[srcOff + 1] ?? 0;
        rgbaData[dstOff + 2] = src[srcOff + 2] ?? 0;
        rgbaData[dstOff + 3] = 1.0;
      }

      gl.activeTexture(gl.TEXTURE8);
      gl.bindTexture(gl.TEXTURE_3D, this.ocioLUT3DTexture);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA32F, size, size, size, 0, gl.RGBA, gl.FLOAT, rgbaData);
      this.stateManager.clearTextureDirtyFlag('ocioLUT3DDirty');
    }
  }

  getDisplayColorState(): DisplayColorConfig {
    return this.stateManager.getDisplayColorState();
  }

  setDisplayColorState(state: DisplayColorConfig): void {
    this.stateManager.setDisplayColorState(state);
  }

  setHighlightsShadows(state: HighlightsShadowsState): void {
    this.stateManager.setHighlightsShadows(state);
  }

  setVibrance(state: VibranceState): void {
    this.stateManager.setVibrance(state);
  }

  setClarity(state: ClarityState): void {
    this.stateManager.setClarity(state);
  }

  setSharpen(state: SharpenState): void {
    this.stateManager.setSharpen(state);
  }

  setHSLQualifier(state: HSLQualifierState): void {
    this.stateManager.setHSLQualifier(state);
  }

  setGamutMapping(state: GamutMappingState): void {
    this.stateManager.setGamutMapping(state);
  }

  setColorPrimaries(
    inputPrimaries: ColorPrimaries | undefined,
    outputColorSpace: 'srgb' | 'display-p3' | 'rec2020',
    inputChromaticities?: readonly number[],
  ): void {
    this.stateManager.setColorPrimaries(inputPrimaries, outputColorSpace, inputChromaticities);
  }

  setPerspective(state: { enabled: boolean; invH: Float32Array; quality: number }): void {
    this.stateManager.setPerspective(state);
  }

  setSphericalProjection(state: { enabled: boolean; fov: number; aspect: number; yaw: number; pitch: number }): void {
    this.stateManager.setSphericalProjection(state);
  }

  applyRenderState(state: RenderState): void {
    this.stateManager.applyRenderState(state);
    if (state.textureFilterMode !== undefined) {
      this.setTextureFilterMode(state.textureFilterMode);
    }
  }

  hasPendingStateChanges(): boolean {
    return this.outputConfigChanged || this.stateManager.hasPendingStateChanges();
  }

  private tryConfigureHDRMetadata(): void {
    if (!this.canvas) return;
    if (this.canvas.configureHighDynamicRange) {
      try {
        this.canvas.configureHighDynamicRange({ mode: 'extended' });
      } catch (e) {
        log.warn('configureHighDynamicRange not supported:', e);
      }
    }
  }

  // --- SDR frame rendering (Phase 1A) ---

  /** Texture used for SDR frame uploads (reused across frames). */
  private sdrTexture: WebGLTexture | null = null;

  /**
   * Render an SDR source (HTMLVideoElement, HTMLCanvasElement, OffscreenCanvas,
   * or HTMLImageElement) through the full GPU shader pipeline.
   *
   * The source is uploaded as an UNSIGNED_BYTE RGBA texture, u_inputTransfer is
   * set to 0 (sRGB), and all currently configured effects are applied via the
   * existing fragment shader. On a rec2100-hlg/pq drawing buffer the sRGB
   * values are decoded to linear and encoded as HLG/PQ in BT.2020 instead.
   *
   * Returns the WebGL canvas element so the Viewer can position / composite it.
   * Returns null if the WebGL context is unavailable.
   */
  renderSDRFrame(source: SDRFrameSource): HTMLCanvasElement | null {
    // Upload SDR sources in the drawing buffer's color space. SDR frames skip
    // the primaries matrices (their values are display-encoded), so on a
    // display-p3 buffer the browser must convert sRGB sources to P3 on upload;
    // otherwise sRGB colors are shown as P3 and look oversaturated.
    const unpackColorSpace: PredefinedColorSpace = this.getOutputColorSpace() === 'display-p3' ? 'display-p3' : 'srgb';
    return this.drawSDRFrame(source, unpackColorSpace) ? this.getCanvasElement() : null;
  }

  /**
   * Draw an SDR source through the display shader into the currently bound
   * framebuffer. `unpackColorSpace` is the color space of the target surface.
   * Returns false when nothing was drawn.
   */
  private drawSDRFrame(source: SDRFrameSource, unpackColorSpace: PredefinedColorSpace): boolean {
    if (!this.gl || !this.displayShader || !this.canvas || this._contextLost) return false;

    // Skip rendering if the shader is still compiling (parallel compile path).
    if (!this.displayShader.isReady()) return false;

    // Guard against detached ImageBitmaps (closed before render)
    if (
      typeof ImageBitmap !== 'undefined' &&
      source instanceof ImageBitmap &&
      (source.width === 0 || source.height === 0)
    ) {
      return false;
    }

    const gl = this.gl;

    // Ensure the SDR texture exists and set texture params once at creation
    if (!this.sdrTexture) {
      this.sdrTexture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, this.sdrTexture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      this._sdrTextureMipmapped = false;
    }

    // Upload the SDR source to the texture
    gl.bindTexture(gl.TEXTURE_2D, this.sdrTexture);

    if (this._currentUnpackColorSpace !== unpackColorSpace) {
      try {
        gl.unpackColorSpace = unpackColorSpace;
        this._currentUnpackColorSpace = unpackColorSpace;
      } catch (e) {
        log.debug(`gl.unpackColorSpace='${unpackColorSpace}' not supported:`, e);
      }
    }

    try {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, source as TexImageSource);
    } catch (e) {
      // texImage2D can throw for tainted or invalid sources
      log.warn('texImage2D failed for SDR frame (tainted or invalid source):', e);
      return false;
    }

    // Generate mipmaps for HTMLImageElement sources only (static, uploaded once).
    // Skip for HTMLVideoElement (texture changes every frame), HTMLCanvasElement
    // (from frame cache), and ImageBitmap.
    const isStaticImage = typeof HTMLImageElement !== 'undefined' && source instanceof HTMLImageElement;
    if (isStaticImage && !this._sdrTextureMipmapped && typeof gl.generateMipmap === 'function') {
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      this._sdrTextureMipmapped = true;
      if (this.sdrTexture) this._mipmappedTextures.add(this.sdrTexture);
    } else if (!isStaticImage) {
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      this._sdrTextureMipmapped = false;
      if (this.sdrTexture) this._mipmappedTextures.delete(this.sdrTexture);
    }

    // Use display shader
    this.displayShader.use();
    this.offsetBuffer[0] = 0;
    this.offsetBuffer[1] = 0;
    this.displayShader.setUniform('u_offset', this.offsetBuffer);
    this.scaleBuffer[0] = 1;
    this.scaleBuffer[1] = 1;
    this.displayShader.setUniform('u_scale', this.scaleBuffer);

    // SDR output: always clamp to [0,1].
    // On sRGB / display-p3 / extended buffers the sources are already encoded
    // for the surface, so they keep the display encoding path (with
    // u_displayTransfer forced to linear below) and no EOTF.
    // A rec2100-hlg/pq buffer expects an HLG/PQ signal with BT.2020 primaries:
    // decode the sRGB curve to linear (SDR white 1.0 = 203 cd/m²), convert
    // BT.709 -> BT.2020 and encode with the buffer's transfer, as renderImage does.
    const rec2100Buffer = this.hdrOutputMode === 'hlg' || this.hdrOutputMode === 'pq';
    const sdrOutputEncoding = rec2100Buffer ? outputEncodingForHDRMode(this.hdrOutputMode) : OUTPUT_ENCODING_DISPLAY;
    const sdrInputTransfer = rec2100Buffer ? INPUT_TRANSFER_SRGB_TO_LINEAR : INPUT_TRANSFER_SRGB;
    this.displayShader.setUniformInt('u_outputMode', OUTPUT_MODE_SDR);
    this.displayShader.setUniformInt('u_outputEncoding', sdrOutputEncoding);
    this._lastOutputEncodingCode = sdrOutputEncoding;
    this.displayShader.setUniformInt('u_scopeAnalysis', 0);
    this.displayShader.setUniformInt('u_displayReferred', rec2100Buffer ? 0 : 1);
    this.displayShader.setUniformInt('u_inputTransfer', sdrInputTransfer);
    this._lastInputTransferCode = sdrInputTransfer;
    if (rec2100Buffer) {
      // sRGB sources (uploaded with unpackColorSpace 'srgb'), BT.2020 buffer.
      this.stateManager.setColorPrimaries(undefined, 'rec2020');
    }
    // Apply user rotation/flip (SDR has no video rotation metadata)
    const sdrRotMatrix = getRotationMatrix2x2(normalizeAngle(this._userRotation));
    this.displayShader.setUniformMatrix2fv('u_texRotationMatrix', sdrRotMatrix);
    this.displayShader.setUniformInt('u_texFlipH', this._userFlipH ? 1 : 0);
    this.displayShader.setUniformInt('u_texFlipV', this._userFlipV ? 1 : 0);

    // SDR frames always use headroom=1.0 (no HDR expansion)
    this.displayShader.setUniform('u_hdrHeadroom', 1.0);

    // Set texel size for clarity/sharpen (based on source dimensions)
    const srcWidth =
      ('videoWidth' in source
        ? (source as HTMLVideoElement).videoWidth
        : (source as HTMLCanvasElement | HTMLImageElement).width) || this.canvas.width;
    const srcHeight =
      ('videoHeight' in source
        ? (source as HTMLVideoElement).videoHeight
        : (source as HTMLCanvasElement | HTMLImageElement).height) || this.canvas.height;
    if (srcWidth > 0 && srcHeight > 0) {
      this.stateManager.setTexelSize(1.0 / srcWidth, 1.0 / srcHeight);
    }

    // Apply all shared effect uniforms and bind textures via state manager
    this.stateManager.applyUniforms(this.displayShader, this.createTextureCallbacks());

    // SDR input is already gamma-encoded; skip display transfer to avoid double encoding.
    // The display transfer (sRGB OETF) is only needed for HDR content that was linearized
    // by the input EOTF. For SDR, the gamma adjustment slider still works via the
    // u_displayTransfer==0 fallback path: pow(color, 1/u_gamma).
    // Note: u_displayGamma and u_displayBrightness are NOT overridden here -- those are
    // user-adjustable display calibration parameters that should take effect for all content.
    this.displayShader.setUniformInt('u_displayTransfer', DISPLAY_TRANSFER_LINEAR);

    // Bind SDR texture to unit 0
    this.displayShader.setUniformInt('u_texture', 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.sdrTexture);

    // Apply texture filter mode (nearest/linear) to the SDR texture
    if (this.sdrTexture) {
      this.applyImageTextureFilter(this.sdrTexture);
    }

    // Draw quad
    gl.bindVertexArray(this.quadVAO);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindVertexArray(null);

    return true;
  }

  /**
   * Get the underlying canvas element used for rendering.
   */
  getCanvasElement(): HTMLCanvasElement | null {
    // Return as HTMLCanvasElement for interface compatibility.
    // When used with OffscreenCanvas in a worker, HTMLCanvasElement may not exist.
    if (typeof HTMLCanvasElement !== 'undefined' && this.canvas instanceof HTMLCanvasElement) {
      return this.canvas;
    }
    return null;
  }

  dispose(): void {
    // Remove context loss/restore listeners before releasing GL
    if (this.canvas) {
      if (this._onContextLost) {
        this.canvas.removeEventListener('webglcontextlost', this._onContextLost);
      }
      if (this._onContextRestored) {
        this.canvas.removeEventListener('webglcontextrestored', this._onContextRestored);
      }
    }
    this._onContextLost = null;
    this._onContextRestored = null;
    this._contextLost = false;

    if (!this.gl) return;

    const gl = this.gl;

    if (this.quadVAO) gl.deleteVertexArray(this.quadVAO);
    if (this.quadVBO) gl.deleteBuffer(this.quadVBO);
    if (this.displayShader) this.displayShader.dispose();
    if (this.currentTexture) gl.deleteTexture(this.currentTexture);
    if (this.sdrTexture) {
      gl.deleteTexture(this.sdrTexture);
      this.sdrTexture = null;
      this._sdrTextureMipmapped = false;
    }
    if (this._videoFrameTexture) {
      gl.deleteTexture(this._videoFrameTexture);
      this._videoFrameTexture = null;
    }
    this._currentUnpackColorSpace = 'srgb';
    if (this.curvesLUTTexture) gl.deleteTexture(this.curvesLUTTexture);
    if (this.falseColorLUTTexture) gl.deleteTexture(this.falseColorLUTTexture);
    if (this.lut3DTexture) gl.deleteTexture(this.lut3DTexture);
    if (this.fileLUT3DTexture) gl.deleteTexture(this.fileLUT3DTexture);
    if (this.displayLUT3DTexture) gl.deleteTexture(this.displayLUT3DTexture);
    if (this.ocioLUT3DTexture) gl.deleteTexture(this.ocioLUT3DTexture);
    this.ocioLUT3DTexture = null;
    if (this.filmLUTTexture) gl.deleteTexture(this.filmLUTTexture);
    if (this.inlineLUTTexture) gl.deleteTexture(this.inlineLUTTexture);

    // Release cached LUT conversion buffers
    this.falseColorRGBABuffer = null;
    this.lut3DRGBABuffer = null;
    this.lut3DRGBABufferSize = 0;
    this.fileLUT3DRGBABuffer = null;
    this.fileLUT3DRGBABufferSize = 0;
    this.displayLUT3DRGBABuffer = null;
    this.displayLUT3DRGBABufferSize = 0;
    this.ocioLUT3DRGBABuffer = null;
    this.inlineLUTDeinterleavedBuffer = null;
    this.inlineLUTDeinterleavedBufferSize = 0;
    this.rgbaPadBuffer = null;
    this.rgbaPadBufferSize = 0;
    this.cachedTextureCallbacks = null;

    // Release HDR FBO resources
    if (this.hdrFBOTexture) gl.deleteTexture(this.hdrFBOTexture);
    if (this.hdrFBO) gl.deleteFramebuffer(this.hdrFBO);
    this.hdrFBOTexture = null;
    this.hdrFBO = null;
    this.hdrFBOWidth = 0;
    this.hdrFBOHeight = 0;
    this.hasColorBufferFloat = null;
    this.hdrReadbackBuffer = null;
    this.hdrPBOPixelStore = null;

    // Release PBO resources
    this.disposeHDRPBOs();

    // Release scope-dedicated FBO/PBO resources
    this.disposeScopePBOs();
    if (this.scopeFBOTexture) gl.deleteTexture(this.scopeFBOTexture);
    if (this.scopeFBO) gl.deleteFramebuffer(this.scopeFBO);
    this.scopeFBOTexture = null;
    this.scopeFBO = null;
    this.scopeFBOWidth = 0;
    this.scopeFBOHeight = 0;
    this.scopeFBOFormat = 'rgba16f';
    this.scopeTempRow = null;

    // Release OCIO WASM resources
    this.ocioWasmActive = false;
    this.ocioShaderCode = null;
    this.ocioFunctionName = null;
    this.ocioUniforms = null;

    // Clear mipmap tracking (all GL textures are invalidated)
    this._mipmappedTextures.clear();

    this.parallelCompileExt = null;
    this.usingHalfFloatBackbuffer = false;
    this.gl = null;
    this.canvas = null;
  }
}

/**
 * Alias for the Renderer class, for use in backend selection logic.
 * Semantically identical to Renderer; this name clarifies intent when
 * used alongside WebGPUBackend.
 */
export const WebGL2Backend = Renderer;

/** Reverse the row order of an interleaved pixel buffer (GL bottom-up <-> top-down). */
function flipRowsInPlace(data: Float32Array, width: number, height: number, channels: number): void {
  const rowLength = width * channels;
  const tmp = new Float32Array(rowLength);
  for (let top = 0, bottom = height - 1; top < bottom; top++, bottom--) {
    const a = top * rowLength;
    const b = bottom * rowLength;
    tmp.set(data.subarray(a, a + rowLength));
    data.copyWithin(a, b, b + rowLength);
    data.set(tmp, b);
  }
}

/** IPImages carry a data type; the DOM and bitmap SDR sources do not. */
function isIPImageSource(source: IPImage | SDRFrameSource): source is IPImage {
  return 'dataType' in source;
}
