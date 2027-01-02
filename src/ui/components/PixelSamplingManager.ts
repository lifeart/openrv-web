/**
 * PixelSamplingManager - Manages pixel sampling/probe state and mouse event handlers.
 *
 * Extracted from Viewer.ts to separate the pixel sampling concern from the
 * monolithic Viewer class.
 *
 * The manager owns:
 * - cursorColorCallback (for InfoPanel integration)
 * - Mouse move/leave/click event handlers for pixel probe + cursor color
 * - Throttle timestamp for merged mousemove handler
 * - Cached source image canvas for pixel probe "source" mode
 * - getImageData / getSourceImageData helper methods
 */

import { type PixelProbe } from './PixelProbe';
import { type Renderer } from '../../render/Renderer';
import type { HDRBlitFrame } from './ViewerGLRenderer';
import { type RenderWorkerProxy } from '../../render/RenderWorkerProxy';
import { type Session } from '../../core/session/Session';
import { safeCanvasContext2D } from '../../color/ColorProcessingFacade';
import { displayToSourceCoordinates, getPixelCoordinates, getPixelColor } from './ViewerInteraction';
import type { IPImage } from '../../core/image/Image';
import { encodingOfImage, encodingOfOutput } from '../../color/SignalLuminance';
import { OUTPUT_ENCODING_DISPLAY, outputEncodingForHDRMode, type OutputEncodingCode } from '../../config/RenderConfig';
import { Logger } from '../../utils/Logger';
import { floatRGBAToImageData } from '../../utils/math';
import { countInvalidPixels, type InvalidCounts } from '../../scopes/stopsHistogram';

const log = new Logger('PixelSamplingManager');

// Target resolution for scope analysis during playback (keeps scopes responsive)
const SCOPE_PLAYBACK_WIDTH = 320;
const SCOPE_PLAYBACK_HEIGHT = 180;
// Target resolution for paused mode (higher quality)
const SCOPE_PAUSED_WIDTH = 640;
const SCOPE_PAUSED_HEIGHT = 360;

/**
 * Result of getScopeImageData() for scope consumption.
 * When WebGL rendering is active, floatData contains full-range HDR values.
 * imageData is always provided for SDR fallback paths.
 */
export interface ScopeImageData {
  imageData: ImageData;
  floatData: Float32Array | null;
  width: number;
  height: number;
}

/**
 * Context interface for what PixelSamplingManager needs from the Viewer.
 * The Viewer implements this interface and passes itself as the context.
 */
export interface PixelSamplingContext {
  pixelProbe: PixelProbe;
  getGLRenderer(): Renderer | null;
  getRenderWorkerProxy(): RenderWorkerProxy | null;
  isAsyncRenderer(): boolean;
  isHDRRenderActive(): boolean;
  isSDRWebGLRenderActive(): boolean;
  getLastHDRBlitFrame?(): HDRBlitFrame | null;
  getImageCanvas(): HTMLCanvasElement;
  getImageCtx(): CanvasRenderingContext2D;
  getSession(): Session;
  getDisplayDimensions(): { width: number; height: number };
  getSourceDimensions(): { width: number; height: number };
  getCanvasColorSpace(): 'display-p3' | undefined;
  getImageCanvasRect(): DOMRect;
  isViewerContentElement(element: HTMLElement): boolean;
  drawWithTransform(
    ctx: CanvasRenderingContext2D,
    element: CanvasImageSource,
    displayWidth: number,
    displayHeight: number,
  ): void;
  getLastRenderedImage(): IPImage | null;
  isPlaying(): boolean;
}

export class PixelSamplingManager {
  // Cursor color callback for InfoPanel
  private cursorColorCallback:
    | ((color: { r: number; g: number; b: number } | null, position: { x: number; y: number } | null) => void)
    | null = null;

  // Shared throttle timestamp for merged mousemove handler (probe + cursor color)
  private lastMouseMoveUpdate = 0;

  // Cached source image canvas for pixel probe "source" mode
  // Reused to avoid creating new canvases on every mouse move
  private sourceImageCanvas: HTMLCanvasElement | null = null;
  private sourceImageCtx: CanvasRenderingContext2D | null = null;

  private context: PixelSamplingContext;

  constructor(context: PixelSamplingContext) {
    this.context = context;
  }

  /**
   * Merged mousemove handler for both pixel probe and cursor color consumers.
   * Calls getBoundingClientRect() and getImageData() at most once per event,
   * then dispatches results to both consumers as needed.
   * Throttled to ~60fps (16ms) for performance.
   */
  onMouseMoveForPixelSampling = (e: MouseEvent): void => {
    const probeEnabled = this.context.pixelProbe.isEnabled();
    const cursorColorEnabled = !!this.cursorColorCallback;

    // Early exit if neither consumer is active
    if (!probeEnabled && !cursorColorEnabled) return;

    // Single throttle for both consumers
    const now = Date.now();
    if (now - this.lastMouseMoveUpdate < 16) {
      return;
    }
    this.lastMouseMoveUpdate = now;

    const { width: displayWidth, height: displayHeight } = this.context.getDisplayDimensions();

    // Single layout read shared by both consumers (cached per frame)
    const canvasRect = this.context.getImageCanvasRect();

    // Compute canvas-relative pixel coordinates once
    const position = getPixelCoordinates(e.clientX, e.clientY, canvasRect, displayWidth, displayHeight);

    // Handle out-of-bounds
    if (!position) {
      if (cursorColorEnabled) {
        this.cursorColorCallback!(null, null);
      }
      return;
    }

    // HDR/SDR WebGL path: use WebGL readPixelFloat for accurate values
    const glRenderer = this.context.getGLRenderer();
    if ((this.context.isHDRRenderActive() || this.context.isSDRWebGLRenderActive()) && glRenderer) {
      const sampleSize = this.context.pixelProbe.getSampleSize();

      // HDR blit paths render into offscreen float buffers and may keep the GL
      // display canvas hidden. Sample from the latest blit float frame so picker
      // values match what is actually displayed.
      if (this.context.isHDRRenderActive()) {
        const blitFrame = this.context.getLastHDRBlitFrame?.() ?? null;
        if (blitFrame) {
          const sampled = this.sampleFromHDRBlitFrame(blitFrame, position, displayWidth, displayHeight, sampleSize);
          this.handlePixelProbeData(
            sampled.pixels,
            position,
            sampled.width,
            sampled.height,
            probeEnabled,
            cursorColorEnabled,
            e,
            blitFrame.encoding,
          );
          return;
        }
      }

      // Scale coordinates by DPR since the GL canvas is at physical resolution
      const dpr = window.devicePixelRatio || 1;
      const physicalX = Math.round(position.x * dpr);
      const physicalY = Math.round(position.y * dpr);
      const physicalDisplayW = Math.round(displayWidth * dpr);
      const physicalDisplayH = Math.round(displayHeight * dpr);

      const halfSize = Math.floor(sampleSize / 2);
      const rx = Math.max(0, physicalX - halfSize);
      const ry = Math.max(0, physicalY - halfSize);
      const rw = Math.min(sampleSize, physicalDisplayW - rx);
      const rh = Math.min(sampleSize, physicalDisplayH - ry);

      const encoding = outputEncodingForHDRMode(glRenderer.getHDROutputMode());

      // Phase 4: Use async readback when worker renderer is active
      const renderWorkerProxy = this.context.getRenderWorkerProxy();
      if (this.context.isAsyncRenderer() && renderWorkerProxy) {
        renderWorkerProxy
          .readPixelFloatAsync(rx, ry, rw, rh)
          .then((pixels) => {
            this.handlePixelProbeData(pixels, position, rw, rh, probeEnabled, cursorColorEnabled, e, encoding);
          })
          .catch((err) => {
            log.debug('Async pixel readback failed', err);
          });
        if (probeEnabled) {
          this.context.pixelProbe.setOverlayPosition(e.clientX, e.clientY);
        }
        return;
      }

      const pixels = glRenderer.readPixelFloat(rx, ry, rw, rh);
      this.handlePixelProbeData(pixels, position, rw, rh, probeEnabled, cursorColorEnabled, e, encoding);
      return;
    }

    // SDR path: read from 2D canvas
    const imageData = this.getImageData();

    // Dispatch to probe consumer
    if (probeEnabled && imageData) {
      // Get source image data (before color pipeline) for source mode
      // Only fetch if source mode is selected to save performance
      if (this.context.pixelProbe.getSourceMode() === 'source') {
        const sourceImageData = this.getSourceImageData();
        this.context.pixelProbe.setSourceImageData(sourceImageData);
      } else {
        this.context.pixelProbe.setSourceImageData(null);
      }

      const { width: sourceWidth, height: sourceHeight } = this.context.getSourceDimensions();
      this.context.pixelProbe.updateFromCanvas(
        position.x,
        position.y,
        imageData,
        displayWidth,
        displayHeight,
        sourceWidth,
        sourceHeight,
      );
      this.context.pixelProbe.setOverlayPosition(e.clientX, e.clientY);
    }

    // Dispatch to cursor color consumer
    if (cursorColorEnabled) {
      if (!imageData) {
        this.cursorColorCallback!(null, null);
        return;
      }
      const color = getPixelColor(imageData, position.x, position.y);
      if (!color) {
        this.cursorColorCallback!(null, null);
      } else {
        this.cursorColorCallback!(color, position);
      }
    }
  };

  /**
   * Sample a pixel block from the latest HDR blit float frame.
   * Input frame data is in WebGL row order (bottom-to-top); this converts to
   * top-to-bottom block order so picker center/averaging match screen space.
   */
  private sampleFromHDRBlitFrame(
    frame: { data: Float32Array; width: number; height: number },
    position: { x: number; y: number },
    displayWidth: number,
    displayHeight: number,
    sampleSize: number,
  ): { pixels: Float32Array | null; width: number; height: number } {
    const { data, width, height } = frame;
    if (width <= 0 || height <= 0 || data.length < width * height * 4) {
      return { pixels: null, width: 0, height: 0 };
    }
    if (displayWidth <= 0 || displayHeight <= 0) {
      return { pixels: null, width: 0, height: 0 };
    }

    const { x: fx, y: fyTop } = displayToSourceCoordinates(
      position.x,
      position.y,
      displayWidth,
      displayHeight,
      width,
      height,
    );

    const halfSize = Math.floor(sampleSize / 2);
    const rx = Math.max(0, fx - halfSize);
    const ryTop = Math.max(0, fyTop - halfSize);
    const rw = Math.min(sampleSize, width - rx);
    const rh = Math.min(sampleSize, height - ryTop);

    const out = new Float32Array(rw * rh * 4);
    const rowStride = rw * 4;

    for (let row = 0; row < rh; row++) {
      const yTop = ryTop + row;
      const srcY = height - 1 - yTop; // convert top-space to WebGL row order
      const srcStart = (srcY * width + rx) * 4;
      out.set(data.subarray(srcStart, srcStart + rowStride), row * rowStride);
    }

    return { pixels: out, width: rw, height: rh };
  }

  /**
   * Handle mouse leave - clear cursor color
   */
  onMouseLeaveForCursorColor = (): void => {
    if (this.cursorColorCallback) {
      this.cursorColorCallback(null, null);
    }
  };

  /**
   * Sample raw float values from an IPImage at a given display position.
   * Maps display coordinates to source image coordinates and averages an
   * NxN area matching sampleSize.
   *
   * Returns null if the IPImage has no CPU-accessible data (e.g. VideoFrame-backed).
   */
  private sampleFromIPImageSource(
    image: IPImage,
    position: { x: number; y: number },
    displayWidth: number,
    displayHeight: number,
    sampleSize: number,
  ): { r: number; g: number; b: number; a: number } | null {
    // VideoFrame-backed images have no CPU data
    if (image.data.byteLength === 0) return null;

    const { width: imgW, height: imgH, channels, dataType } = image;
    if (imgW <= 0 || imgH <= 0) return null;

    const arr = image.getTypedArray();

    // Map display coordinates to source image coordinates
    // (the same mapping as the X/Y readout, so the value belongs to the pixel named there)
    const { x: srcX, y: srcY } = displayToSourceCoordinates(
      position.x,
      position.y,
      displayWidth,
      displayHeight,
      imgW,
      imgH,
    );

    // Normalisation factor to bring values into 0-1 float range
    let norm: number;
    if (dataType === 'float32') {
      norm = 1;
    } else if (dataType === 'uint16') {
      norm = 65535;
    } else {
      norm = 255;
    }

    const halfSize = Math.floor(sampleSize / 2);
    let tr = 0,
      tg = 0,
      tb = 0,
      ta = 0;
    let count = 0;

    for (let dy = -halfSize; dy <= halfSize; dy++) {
      for (let dx = -halfSize; dx <= halfSize; dx++) {
        const px = srcX + dx;
        const py = srcY + dy;
        if (px < 0 || px >= imgW || py < 0 || py >= imgH) continue;

        const idx = (py * imgW + px) * channels;
        if (channels === 1) {
          const v = (arr[idx] ?? 0) / norm;
          tr += v;
          tg += v;
          tb += v;
          ta += 1;
        } else if (channels === 3) {
          tr += (arr[idx] ?? 0) / norm;
          tg += (arr[idx + 1] ?? 0) / norm;
          tb += (arr[idx + 2] ?? 0) / norm;
          ta += 1;
        } else {
          // 4 channels (or more – treat as RGBA)
          tr += (arr[idx] ?? 0) / norm;
          tg += (arr[idx + 1] ?? 0) / norm;
          tb += (arr[idx + 2] ?? 0) / norm;
          ta += (arr[idx + 3] ?? 0) / norm;
        }
        count++;
      }
    }

    if (count === 0) return null;

    return {
      r: tr / count,
      g: tg / count,
      b: tb / count,
      a: ta / count,
    };
  }

  /**
   * Process pixel probe data from either sync or async readback.
   * Used by both the sync and async (worker) paths.
   *
   * When the user selects "Source" mode, the HDR path samples pre-grade values
   * directly from the last rendered IPImage. Falls back to post-grade readback
   * when the IPImage has no CPU-accessible data (e.g. VideoFrame-backed).
   *
   * `encoding` is the signal that `pixels` were read back in.
   */
  handlePixelProbeData(
    pixels: Float32Array | null,
    position: { x: number; y: number },
    rw: number,
    rh: number,
    probeEnabled: boolean,
    cursorColorEnabled: boolean,
    e: MouseEvent,
    encoding: OutputEncodingCode = OUTPUT_ENCODING_DISPLAY,
  ): void {
    const { width: displayWidth, height: displayHeight } = this.context.getDisplayDimensions();
    const { width: sourceWidth, height: sourceHeight } = this.context.getSourceDimensions();

    if (probeEnabled) {
      // Check if user wants source mode and we can provide pre-grade data
      const wantsSource = this.context.pixelProbe.getSourceMode() === 'source';
      let usedSource = false;

      if (wantsSource) {
        const image = this.context.getLastRenderedImage();
        if (image) {
          const sampleSize = this.context.pixelProbe.getSampleSize();
          const sampled = this.sampleFromIPImageSource(image, position, displayWidth, displayHeight, sampleSize);
          if (sampled) {
            this.context.pixelProbe.updateFromHDRValues(
              position.x,
              position.y,
              sampled.r,
              sampled.g,
              sampled.b,
              sampled.a,
              displayWidth,
              displayHeight,
              true, // isSource
              sourceWidth,
              sourceHeight,
              encodingOfImage(image),
            );
            usedSource = true;
          }
        }
      }

      if (!usedSource && pixels && pixels.length >= 4) {
        const count = rw * rh;
        let tr = 0,
          tg = 0,
          tb = 0,
          ta = 0;
        for (let i = 0; i < count; i++) {
          tr += pixels[i * 4]!;
          tg += pixels[i * 4 + 1]!;
          tb += pixels[i * 4 + 2]!;
          ta += pixels[i * 4 + 3]!;
        }
        this.context.pixelProbe.updateFromHDRValues(
          position.x,
          position.y,
          tr / count,
          tg / count,
          tb / count,
          ta / count,
          displayWidth,
          displayHeight,
          false,
          sourceWidth,
          sourceHeight,
          encodingOfOutput(encoding),
        );
      }
      this.context.pixelProbe.setOverlayPosition(e.clientX, e.clientY);
    }

    if (cursorColorEnabled) {
      if (pixels && pixels.length >= 4) {
        const centerIdx = (Math.floor(rh / 2) * rw + Math.floor(rw / 2)) * 4;
        const color = {
          r: Math.round(Math.max(0, Math.min(255, pixels[centerIdx]! * 255))),
          g: Math.round(Math.max(0, Math.min(255, pixels[centerIdx + 1]! * 255))),
          b: Math.round(Math.max(0, Math.min(255, pixels[centerIdx + 2]! * 255))),
        };
        this.cursorColorCallback!(color, position);
      } else {
        this.cursorColorCallback!(null, null);
      }
    }
  }

  onClickForProbe = (e: MouseEvent): void => {
    if (!this.context.pixelProbe.isEnabled()) return;

    // Only toggle lock if clicking on the canvas area (not on UI elements)
    const target = e.target as HTMLElement;
    if (this.context.isViewerContentElement(target)) {
      this.context.pixelProbe.toggleLock();
    }
  };

  /**
   * Get ImageData from the current canvas for histogram analysis
   */
  getImageData(): ImageData | null {
    const source = this.context.getSession().currentSource;
    if (!source) return null;

    // Sources loaded via FileSourceNode (e.g. PNG, EXR) may not have an
    // `element` property but they still render to the 2D canvas.  Only
    // bail out when there is genuinely no source at all.
    // Get the displayed dimensions
    const canvas = this.context.getImageCanvas();
    const displayWidth = canvas.width;
    const displayHeight = canvas.height;

    if (displayWidth === 0 || displayHeight === 0) return null;

    return this.context.getImageCtx().getImageData(0, 0, displayWidth, displayHeight);
  }

  /**
   * Get image data optimized for scope consumption (histogram, waveform, vectorscope).
   *
   * When WebGL rendering is active (HDR or SDR), renders the current image at
   * reduced scope resolution via the Renderer's RGBA16F FBO, producing float data
   * that preserves HDR values > 1.0. Also converts to ImageData for SDR fallback.
   *
   * When 2D canvas rendering is active, returns getImageData() with floatData: null.
   */
  getScopeImageData(): ScopeImageData | null {
    const glRenderer = this.context.getGLRenderer();
    const isWebGLActive = this.context.isHDRRenderActive() || this.context.isSDRWebGLRenderActive();

    if (isWebGLActive && glRenderer) {
      const image = this.context.getLastRenderedImage();

      if (image) {
        // HDR path: re-render the IPImage at scope resolution via float FBO
        // Choose scope resolution based on playback state
        const isPlaying = this.context.isPlaying();
        const targetWidth = isPlaying ? SCOPE_PLAYBACK_WIDTH : SCOPE_PAUSED_WIDTH;
        const targetHeight = isPlaying ? SCOPE_PLAYBACK_HEIGHT : SCOPE_PAUSED_HEIGHT;

        const result = glRenderer.renderForScopes(image, targetWidth, targetHeight);
        if (!result) {
          // Worker renderer: the readback is in flight and scopes are re-read
          // when it lands. This thread has no pixels to fall back to.
          if (this.context.isAsyncRenderer()) return null;
          // WebGL scope readback failed (e.g. EXT_color_buffer_float unavailable).
          // Fall through to GL canvas readback below.
        } else {
          // Convert float data to ImageData for SDR scope fallback paths
          const { data: floatData, width, height } = result;
          const imageData = floatRGBAToImageData(floatData, width, height);
          return { imageData, floatData, width, height };
        }
      }

      // SDR WebGL path (or HDR scope readback failed): read pixels from the
      // GL canvas directly.  This covers the case where SDR WebGL rendering
      // is active (e.g. after a color adjustment) but there is no IPImage
      // because the source was an HTMLVideoElement/HTMLImageElement rendered
      // via renderSDRFrame().
      const gl = glRenderer.getGL?.();
      if (gl) {
        const width = gl.drawingBufferWidth;
        const height = gl.drawingBufferHeight;
        if (width > 0 && height > 0) {
          const pixels = new Uint8Array(width * height * 4);
          gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
          // gl.readPixels returns bottom-to-top; flip to top-to-bottom
          const rowSize = width * 4;
          const halfH = height >> 1;
          const tmp = new Uint8Array(rowSize);
          for (let y = 0; y < halfH; y++) {
            const topOffset = y * rowSize;
            const bottomOffset = (height - 1 - y) * rowSize;
            tmp.set(pixels.subarray(topOffset, topOffset + rowSize));
            pixels.set(pixels.subarray(bottomOffset, bottomOffset + rowSize), topOffset);
            pixels.set(tmp, bottomOffset);
          }
          const clamped = new Uint8ClampedArray(pixels.buffer);
          const imageData = new ImageData(clamped, width, height);
          return { imageData, floatData: null, width, height };
        }
      }

      // Last resort: try the 2D canvas (may be hidden but still usable)
      const imageData = this.getImageData();
      if (!imageData) return null;
      return { imageData, floatData: null, width: imageData.width, height: imageData.height };
    }

    // 2D canvas path: read from the existing canvas context
    const imageData = this.getImageData();
    if (!imageData) return null;

    return {
      imageData,
      floatData: null,
      width: imageData.width,
      height: imageData.height,
    };
  }

  private invalidCounts = new WeakMap<IPImage, InvalidCounts>();

  /**
   * Pixels of the source image that are NaN, infinite or negative, or null when
   * it has no float values. Counted once per image.
   */
  getInvalidPixelCounts(): InvalidCounts | null {
    const image = this.context.getLastRenderedImage();
    if (image?.dataType !== 'float32') return null;
    let counts = this.invalidCounts.get(image);
    if (!counts) {
      counts = countInvalidPixels(image.getTypedArray() as Float32Array, image.channels);
      this.invalidCounts.set(image, counts);
    }
    return counts;
  }

  /**
   * Get source ImageData before color pipeline (for pixel probe "source" mode)
   * Returns ImageData of the original source scaled to display dimensions
   * Uses a cached canvas to avoid creating new canvases on every mouse move
   */
  getSourceImageData(): ImageData | null {
    const session = this.context.getSession();
    const source = session.currentSource;
    if (!source) return null;

    // Get the displayed dimensions
    const canvas = this.context.getImageCanvas();
    const displayWidth = canvas.width;
    const displayHeight = canvas.height;

    if (displayWidth === 0 || displayHeight === 0) return null;

    // Get the source element
    let element: HTMLImageElement | HTMLVideoElement | HTMLCanvasElement | OffscreenCanvas | ImageBitmap | undefined;
    if (source.type === 'sequence') {
      element = session.getSequenceFrameSync() ?? source.element;
    } else if (source.type === 'video' && session.isUsingMediabunny()) {
      const frameCanvas = session.getVideoFrameCanvas(session.currentFrame);
      element = frameCanvas ?? source.element;
    } else if (source.fileSourceNode) {
      element = source.fileSourceNode.getCanvas() ?? undefined;
    } else {
      element = source.element;
    }

    if (!element) return null;

    // Reuse cached canvas or create new one if dimensions changed
    if (
      !this.sourceImageCanvas ||
      !this.sourceImageCtx ||
      this.sourceImageCanvas.width !== displayWidth ||
      this.sourceImageCanvas.height !== displayHeight
    ) {
      this.sourceImageCanvas = document.createElement('canvas');
      this.sourceImageCanvas.width = displayWidth;
      this.sourceImageCanvas.height = displayHeight;
      this.sourceImageCtx = safeCanvasContext2D(
        this.sourceImageCanvas,
        { willReadFrequently: true },
        this.context.getCanvasColorSpace(),
      );
    }

    if (!this.sourceImageCtx) return null;

    // Clear and draw source with transform but without color pipeline
    this.sourceImageCtx.clearRect(0, 0, displayWidth, displayHeight);
    this.sourceImageCtx.imageSmoothingEnabled = true;
    this.sourceImageCtx.imageSmoothingQuality = 'high';

    try {
      // Apply geometric transform only
      this.context.drawWithTransform(this.sourceImageCtx, element as CanvasImageSource, displayWidth, displayHeight);
      return this.sourceImageCtx.getImageData(0, 0, displayWidth, displayHeight);
    } catch {
      // Handle potential CORS issues
      return null;
    }
  }

  /**
   * Register a callback for cursor color updates (for InfoPanel integration)
   * The callback is called with the RGB color and position when the mouse moves over the canvas.
   * When the mouse leaves the canvas or is outside bounds, null values are passed.
   * @param callback The callback function, or null to unregister
   */
  onCursorColorChange(
    callback:
      | ((color: { r: number; g: number; b: number } | null, position: { x: number; y: number } | null) => void)
      | null,
  ): void {
    this.cursorColorCallback = callback;
  }

  /**
   * Cleanup cached resources. Called from Viewer.dispose().
   */
  dispose(): void {
    this.cursorColorCallback = null;
    this.sourceImageCanvas = null;
    this.sourceImageCtx = null;
  }
}
