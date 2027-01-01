/**
 * Viewer Export Module
 * Contains functions for creating export canvases with filters and annotations applied.
 */

import { Logger } from '../../utils/Logger';
import { type Session } from '../../core/session/Session';
import { type PaintEngine } from '../../paint/PaintEngine';
import { type PaintRenderer } from '../../paint/PaintRenderer';
import { type Transform2D } from './TransformControl';
import { type CropRegion } from './CropControl';
import {
  drawWithTransform,
  drawWithTransformFill,
  isFullCropRegion,
  getEffectiveDimensions,
} from './ViewerRenderingUtils';
import {
  compositeTimecodeFrameburn,
  compositeFrameburn,
  type FrameburnTimecodeOptions,
  type FrameburnConfig,
  type FrameburnContext,
} from './FrameburnCompositor';
import { safeCanvasContext2D } from '../../color/ColorProcessingFacade';
import type { BugPosition } from './BugOverlay';

// ---------------------------------------------------------------------------
// Bug overlay export compositing
// ---------------------------------------------------------------------------

/**
 * Configuration for burning the bug overlay into exported frames.
 * Mirrors the viewer-side BugOverlayState but carries the loaded image
 * directly so the export path does not depend on DOM state.
 */
export interface BugOverlayExportConfig {
  enabled: boolean;
  image: CanvasImageSource;
  imageWidth: number;
  imageHeight: number;
  position: BugPosition;
  /** Size as fraction of output width (0.02 - 0.3). */
  size: number;
  /** Opacity (0 - 1). */
  opacity: number;
  /** Margin from edge in pixels. */
  margin: number;
}

/**
 * Composite a bug overlay image onto an export canvas.
 *
 * Replicates the same sizing / positioning logic used by BugOverlay.render()
 * so the exported frame matches what the user sees in the viewer.
 */
export function compositeBugOverlay(
  ctx: CanvasRenderingContext2D,
  canvasWidth: number,
  canvasHeight: number,
  config: BugOverlayExportConfig | null | undefined,
): void {
  if (!config?.enabled) return;
  if (canvasWidth <= 0 || canvasHeight <= 0) return;
  if (config.imageWidth <= 0 || config.imageHeight <= 0) return;

  const { position, size, opacity, margin, image, imageWidth, imageHeight } = config;

  // Calculate rendered size maintaining aspect ratio (same as BugOverlay.render)
  const safeImageWidth = Math.max(1, imageWidth);
  const safeImageHeight = Math.max(1, imageHeight);
  const renderWidth = canvasWidth * size;
  const aspect = safeImageWidth / safeImageHeight;
  const renderHeight = renderWidth / aspect;

  // Clamp margin so it doesn't exceed half the canvas dimension
  const maxMarginX = canvasWidth / 2;
  const maxMarginY = canvasHeight / 2;
  const clampedMargin = Math.min(margin, maxMarginX, maxMarginY);

  // Calculate position (no offset since export canvas has no letterboxing)
  let x: number, y: number;
  switch (position) {
    case 'top-left':
      x = clampedMargin;
      y = clampedMargin;
      break;
    case 'top-right':
      x = canvasWidth - renderWidth - clampedMargin;
      y = clampedMargin;
      break;
    case 'bottom-left':
      x = clampedMargin;
      y = canvasHeight - renderHeight - clampedMargin;
      break;
    case 'bottom-right':
    default:
      x = canvasWidth - renderWidth - clampedMargin;
      y = canvasHeight - renderHeight - clampedMargin;
      break;
  }

  ctx.save();
  ctx.globalAlpha = opacity;
  ctx.drawImage(image, x, y, renderWidth, renderHeight);
  ctx.restore();
}

const log = new Logger('ViewerExport');

/**
 * Shared helper: draw an element onto a context with transform and/or crop applied.
 * Handles the four cases (transform+crop, crop-only, transform-only, neither)
 * in a single function to avoid code duplication.
 * Uses high-quality image smoothing for best picture quality.
 */
function drawElementWithTransformAndCrop(
  ctx: CanvasRenderingContext2D,
  element: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number,
  effectiveWidth: number,
  effectiveHeight: number,
  outputWidth: number,
  outputHeight: number,
  transform: Transform2D | undefined,
  crop: { x: number; y: number } | null,
  filterString?: string,
): void {
  // Enable high-quality image smoothing for best picture quality
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  const hasTransform = transform && (transform.rotation !== 0 || transform.flipH || transform.flipV);

  if (crop && hasTransform) {
    // Transform with crop: render transformed to temp canvas, then extract crop
    const tempCanvas = document.createElement('canvas');
    tempCanvas.width = effectiveWidth;
    tempCanvas.height = effectiveHeight;
    const tempCtx = safeCanvasContext2D(tempCanvas, {});
    if (tempCtx) {
      // Enable high-quality image smoothing for temp canvas too
      tempCtx.imageSmoothingEnabled = true;
      tempCtx.imageSmoothingQuality = 'high';
      if (filterString) {
        tempCtx.filter = filterString;
      }
      drawWithTransformFill(tempCtx, element, effectiveWidth, effectiveHeight, transform!);
      // Extract crop from temp canvas. Temporarily disable filter on ctx to avoid
      // double-applying it (filter was already applied on tempCtx).
      const prevFilter = ctx.filter;
      ctx.filter = 'none';
      ctx.drawImage(tempCanvas, crop.x, crop.y, outputWidth, outputHeight, 0, 0, outputWidth, outputHeight);
      ctx.filter = prevFilter;
    }
  } else if (crop) {
    // Crop without transform: direct cropped draw from source.
    // Note: ctx.filter is already set by the caller — drawImage will apply it during this draw call.
    ctx.drawImage(element, crop.x, crop.y, outputWidth, outputHeight, 0, 0, outputWidth, outputHeight);
  } else if (hasTransform) {
    // Transform without crop
    drawWithTransformFill(ctx, element, effectiveWidth, effectiveHeight, transform!);
  } else {
    // No transform, no crop: draw at source dimensions
    ctx.drawImage(element, 0, 0, sourceWidth, sourceHeight);
  }
}

export interface ExportParams {
  effectiveWidth: number;
  effectiveHeight: number;
  outputWidth: number;
  outputHeight: number;
  crop: { x: number; y: number } | null;
}

/**
 * The drawable for the current frame of the current source (sequence frame,
 * decoded video frame, file canvas or element), or null. HDR video has none:
 * its frames are VideoFrame-backed IPImages that only the GL path can draw.
 */
export function getSourceElementForFrame(session: Session): CanvasImageSource | null {
  const source = session.currentSource;
  if (!source) return null;

  const frame = session.currentFrame;
  if (source.type === 'sequence') {
    return session.getSequenceFrameSync(frame) ?? source.element ?? null;
  }

  if (source.type === 'video' && source.videoSourceNode?.isUsingMediabunny()) {
    const frameCanvas = session.getVideoFrameCanvas(frame);
    if (frameCanvas) return frameCanvas;
  }

  if (source.fileSourceNode) {
    return source.fileSourceNode.getCanvas() ?? source.fileSourceNode.getElement(0) ?? null;
  }

  return source.element ?? null;
}

/**
 * Compute export parameters from source dimensions, transform, and crop region.
 */
export function computeExportParams(
  sourceWidth: number,
  sourceHeight: number,
  transform: Transform2D | undefined,
  cropRegion: CropRegion | undefined,
): ExportParams {
  // Normalize rotation to [0, 360)
  const rawRotation = transform?.rotation ?? 0;
  const rotation = Number.isFinite(rawRotation) ? ((rawRotation % 360) + 360) % 360 : 0;

  const { width: effectiveWidth, height: effectiveHeight } = getEffectiveDimensions(
    sourceWidth,
    sourceHeight,
    rotation,
  );

  const hasCrop = !!(cropRegion && !isFullCropRegion(cropRegion));
  const crop = hasCrop ? cropRegion : null;

  const outputWidth = crop ? Math.round(crop.width * effectiveWidth) : effectiveWidth;
  const outputHeight = crop ? Math.round(crop.height * effectiveHeight) : effectiveHeight;

  const cropOffset = crop
    ? {
        x: Math.round(crop.x * effectiveWidth),
        y: Math.round(crop.y * effectiveHeight),
      }
    : null;

  return { effectiveWidth, effectiveHeight, outputWidth, outputHeight, crop: cropOffset };
}

/** Annotations and burn-ins composited over an export frame, in that order. */
interface ExportOverlays {
  includeAnnotations: boolean;
  frame: number;
  transform: Transform2D | undefined;
  frameburnOptions?: FrameburnTimecodeOptions | null;
  frameburnConfig?: FrameburnConfig | null;
  frameburnContext?: FrameburnContext | null;
  bugOverlayConfig?: BugOverlayExportConfig | null;
}

/**
 * Composite annotations, the bug overlay and frameburn onto an export canvas
 * whose image has already been drawn (cropped and transformed).
 */
function compositeExportOverlays(
  ctx: CanvasRenderingContext2D,
  paintEngine: PaintEngine,
  paintRenderer: PaintRenderer,
  sourceWidth: number,
  sourceHeight: number,
  params: ExportParams,
  overlays: ExportOverlays,
): void {
  const { effectiveWidth, effectiveHeight, outputWidth, outputHeight, crop } = params;

  // Reset filter for annotations
  ctx.filter = 'none';

  // Draw annotations if requested
  if (overlays.includeAnnotations) {
    const annotations = paintEngine.getAnnotationsWithGhost(overlays.frame);
    if (annotations.length > 0) {
      paintRenderer.renderAnnotations(annotations, {
        width: sourceWidth,
        height: sourceHeight,
      });

      drawElementWithTransformAndCrop(
        ctx,
        paintRenderer.getCanvas(),
        sourceWidth,
        sourceHeight,
        effectiveWidth,
        effectiveHeight,
        outputWidth,
        outputHeight,
        overlays.transform,
        crop,
      );
    }
  }

  // Composite bug overlay so the logo is burned into the export.
  compositeBugOverlay(ctx, outputWidth, outputHeight, overlays.bugOverlayConfig);

  // Composite frameburn last so it stays readable over annotations and bug overlay.
  compositeTimecodeFrameburn(ctx, outputWidth, outputHeight, overlays.frameburnOptions);
  if (overlays.frameburnConfig && overlays.frameburnContext) {
    compositeFrameburn(ctx, outputWidth, outputHeight, overlays.frameburnConfig, overlays.frameburnContext);
  }
}

/**
 * Create an export canvas from a frame the GL pipeline has already graded.
 *
 * `graded` holds the current frame at source resolution with the color
 * pipeline and the user rotation/flip applied (Renderer.renderFrameForExport),
 * so it is drawn without CSS filters or transforms: only the crop, the
 * annotations and the burn-ins are added here, as in createExportCanvas().
 */
export function createExportCanvasFromGradedFrame(
  session: Session,
  paintEngine: PaintEngine,
  paintRenderer: PaintRenderer,
  graded: CanvasImageSource,
  includeAnnotations: boolean,
  frame: number,
  transform?: Transform2D,
  cropRegion?: CropRegion,
  colorSpace?: 'srgb' | 'display-p3',
  frameburnOptions?: FrameburnTimecodeOptions | null,
  frameburnConfig?: FrameburnConfig | null,
  frameburnContext?: FrameburnContext | null,
  bugOverlayConfig?: BugOverlayExportConfig | null,
): HTMLCanvasElement | null {
  const source = session.currentSource;
  if (!source) return null;

  const params = computeExportParams(source.width, source.height, transform, cropRegion);
  const { outputWidth, outputHeight, crop } = params;

  const canvas = document.createElement('canvas');
  canvas.width = outputWidth;
  canvas.height = outputHeight;
  const ctx = safeCanvasContext2D(canvas, {}, colorSpace === 'display-p3' ? 'display-p3' : undefined);
  ctx.imageSmoothingEnabled = false;
  if (crop) {
    ctx.drawImage(graded, crop.x, crop.y, outputWidth, outputHeight, 0, 0, outputWidth, outputHeight);
  } else {
    ctx.drawImage(graded, 0, 0);
  }

  compositeExportOverlays(ctx, paintEngine, paintRenderer, source.width, source.height, params, {
    includeAnnotations,
    frame,
    transform,
    frameburnOptions,
    frameburnConfig,
    frameburnContext,
    bugOverlayConfig,
  });
  return canvas;
}

/**
 * Create an export canvas with the current frame at source resolution.
 * Applies color filters, transforms, crop, and optionally includes paint annotations.
 * Crop is applied in display space (after transforms), matching what the user sees.
 */
export function createExportCanvas(
  session: Session,
  paintEngine: PaintEngine,
  paintRenderer: PaintRenderer,
  filterString: string,
  includeAnnotations: boolean,
  transform?: Transform2D,
  cropRegion?: CropRegion,
  colorSpace?: 'srgb' | 'display-p3',
  frameburnOptions?: FrameburnTimecodeOptions | null,
  frameburnConfig?: FrameburnConfig | null,
  frameburnContext?: FrameburnContext | null,
  bugOverlayConfig?: BugOverlayExportConfig | null,
): HTMLCanvasElement | null {
  const source = session.currentSource;
  if (!source) return null;

  const element = getSourceElementForFrame(session);
  if (!element) return null;

  const { effectiveWidth, effectiveHeight, outputWidth, outputHeight, crop } = computeExportParams(
    source.width,
    source.height,
    transform,
    cropRegion,
  );

  // Create canvas at output resolution (cropped or full)
  // When colorSpace is 'display-p3', the exported PNG will be tagged with a P3 ICC profile.
  const canvas = document.createElement('canvas');
  canvas.width = outputWidth;
  canvas.height = outputHeight;
  const ctx = safeCanvasContext2D(canvas, {}, colorSpace === 'display-p3' ? 'display-p3' : undefined);

  // Apply color filters
  ctx.filter = filterString;

  // Draw image with optional transforms and crop
  drawElementWithTransformAndCrop(
    ctx,
    element,
    source.width,
    source.height,
    effectiveWidth,
    effectiveHeight,
    outputWidth,
    outputHeight,
    transform,
    crop,
    filterString,
  );

  compositeExportOverlays(
    ctx,
    paintEngine,
    paintRenderer,
    source.width,
    source.height,
    { effectiveWidth, effectiveHeight, outputWidth, outputHeight, crop },
    {
      includeAnnotations,
      frame: session.currentFrame,
      transform,
      frameburnOptions,
      frameburnConfig,
      frameburnContext,
      bugOverlayConfig,
    },
  );

  return canvas;
}

/**
 * Create an export canvas for the underlying source frame (without display transforms,
 * view filters, crop, or annotations). This matches OpenRV's
 * `exportCurrentSourceFrame` behavior more closely than createExportCanvas().
 */
export function createSourceExportCanvas(
  session: Session,
  colorSpace?: 'srgb' | 'display-p3',
): HTMLCanvasElement | null {
  const source = session.currentSource;
  if (!source) return null;

  const element = getSourceElementForFrame(session);
  if (!element) return null;

  const canvas = document.createElement('canvas');
  canvas.width = source.width;
  canvas.height = source.height;
  const ctx = safeCanvasContext2D(canvas, {}, colorSpace === 'display-p3' ? 'display-p3' : undefined);

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(element, 0, 0, source.width, source.height);

  return canvas;
}

/**
 * Render a specific frame to a canvas for sequence export.
 * Seeks to the frame, renders, and returns the canvas.
 * Crop is applied in display space (after transforms), matching what the user sees.
 *
 * `renderGradedFrame`, when given, is asked for the frame once it is loaded
 * (session.currentFrame === frame); a non-null result is the GL-graded frame
 * (see createExportCanvasFromGradedFrame) and replaces the CSS-filter draw.
 */
export async function renderFrameToCanvas(
  session: Session,
  paintEngine: PaintEngine,
  paintRenderer: PaintRenderer,
  frame: number,
  transform: Transform2D,
  filterString: string,
  includeAnnotations: boolean,
  cropRegion?: CropRegion,
  colorSpace?: 'srgb' | 'display-p3',
  frameburnOptions?: FrameburnTimecodeOptions | null,
  frameburnConfig?: FrameburnConfig | null,
  frameburnContext?: FrameburnContext | null,
  bugOverlayConfig?: BugOverlayExportConfig | null,
  renderGradedFrame?: (() => Promise<CanvasImageSource | null>) | null,
): Promise<HTMLCanvasElement | null> {
  const source = session.currentSource;
  if (!source) return null;

  // Save current frame
  const originalFrame = session.currentFrame;

  try {
    // Seek to target frame
    session.currentFrame = frame;

    // For sequences, wait for the frame to load
    if (source.type === 'sequence') {
      await session.getSequenceFrameImage(frame, true);
    }

    // For mediabunny video, fetch the decoded frame
    if (source.type === 'video' && source.videoSourceNode?.isUsingMediabunny()) {
      await session.fetchCurrentVideoFrame(frame);
    } else if (source.type === 'video' && source.element instanceof HTMLVideoElement) {
      // For non-mediabunny video, seek the HTMLVideoElement and wait
      const video = source.element;
      const targetTime = (frame - 1) / session.fps;
      if (Math.abs(video.currentTime - targetTime) > 0.01) {
        video.currentTime = targetTime;
        await new Promise<void>((resolve) => {
          const onSeeked = () => {
            video.removeEventListener('seeked', onSeeked);
            resolve();
          };
          video.addEventListener('seeked', onSeeked);
        });
      }
    }

    const graded = renderGradedFrame ? await renderGradedFrame() : null;
    if (graded) {
      return createExportCanvasFromGradedFrame(
        session,
        paintEngine,
        paintRenderer,
        graded,
        includeAnnotations,
        frame,
        transform,
        cropRegion,
        colorSpace,
        frameburnOptions,
        frameburnConfig,
        frameburnContext,
        bugOverlayConfig,
      );
    }

    // Get the element to render
    let element: CanvasImageSource | undefined;
    if (source.type === 'sequence') {
      element = session.getSequenceFrameSync(frame) ?? undefined;
    } else if (source.type === 'video' && source.videoSourceNode?.isUsingMediabunny()) {
      element = session.getVideoFrameCanvas(frame) ?? undefined;
    } else if (source.fileSourceNode) {
      element = source.fileSourceNode.getCanvas() ?? source.fileSourceNode.getElement(0) ?? undefined;
    } else {
      element = source.element;
    }

    if (!element) {
      return null;
    }

    const { effectiveWidth, effectiveHeight, outputWidth, outputHeight, crop } = computeExportParams(
      source.width,
      source.height,
      transform,
      cropRegion,
    );

    // Create canvas at output resolution (cropped or full)
    // When colorSpace is 'display-p3', the exported PNG will be tagged with a P3 ICC profile.
    const canvas = document.createElement('canvas');
    canvas.width = outputWidth;
    canvas.height = outputHeight;
    const ctx = safeCanvasContext2D(canvas, {}, colorSpace === 'display-p3' ? 'display-p3' : undefined);

    // Apply color filters
    ctx.filter = filterString;

    // Draw image with transforms and optional crop
    drawElementWithTransformAndCrop(
      ctx,
      element,
      source.width,
      source.height,
      effectiveWidth,
      effectiveHeight,
      outputWidth,
      outputHeight,
      transform,
      crop,
      filterString,
    );

    compositeExportOverlays(
      ctx,
      paintEngine,
      paintRenderer,
      source.width,
      source.height,
      { effectiveWidth, effectiveHeight, outputWidth, outputHeight, crop },
      { includeAnnotations, frame, transform, frameburnOptions, frameburnConfig, frameburnContext, bugOverlayConfig },
    );

    return canvas;
  } finally {
    // Restore original frame
    session.currentFrame = originalFrame;
  }
}

/**
 * Render a source to ImageData for compositing operations.
 */
export function renderSourceToImageData(
  session: Session,
  sourceIndex: number,
  width: number,
  height: number,
  transform?: Transform2D,
): ImageData | null {
  const source = session.getSourceByIndex(sourceIndex);
  if (!source) return null;

  const frame = session.currentFrame;
  let element: CanvasImageSource | null = source.element ?? null;

  // Use sequence frame image for the current frame when available.
  if (source.type === 'sequence' && source.sequenceFrameMap) {
    const startFrame = source.sequenceInfo?.startFrame ?? 1;
    const frameNumber = startFrame + frame - 1;
    const seqFrame = source.sequenceFrameMap.get(frameNumber)?.image;
    if (seqFrame) {
      element = seqFrame;
    }
  }

  // Prefer mediabunny cached frame for frame-accurate A/B playback compare.
  if (source.type === 'video' && source.videoSourceNode?.isUsingMediabunny()) {
    const frameCanvas = source.videoSourceNode.getCachedFrameCanvas(frame);
    if (frameCanvas) {
      element = frameCanvas;
    } else {
      // Queue async fetch for next render while falling back to current element.
      source.videoSourceNode.getFrameAsync?.(frame).catch((err) => {
        log.debug('Background frame fetch for export failed:', err);
      });
    }
  }

  if (!element) return null;

  // Create temp canvas with willReadFrequently for getImageData performance
  const tempCanvas = document.createElement('canvas');
  tempCanvas.width = width;
  tempCanvas.height = height;
  const tempCtx = safeCanvasContext2D(tempCanvas, { willReadFrequently: true });

  // Enable high-quality image smoothing for best picture quality
  tempCtx.imageSmoothingEnabled = true;
  tempCtx.imageSmoothingQuality = 'high';

  const hasTransform = !!transform && (transform.rotation !== 0 || transform.flipH || transform.flipV);

  // Draw source element with optional transform so compositing modes
  // (blend/difference/stack) match the main viewer orientation.
  if (hasTransform) {
    drawWithTransform(tempCtx, element, width, height, transform!);
  } else {
    tempCtx.drawImage(element, 0, 0, width, height);
  }

  return tempCtx.getImageData(0, 0, width, height);
}
