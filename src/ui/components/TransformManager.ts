/**
 * TransformManager - Manages all pan/zoom/rotation/flip/transform state for the Viewer.
 *
 * Extracted from Viewer.ts to separate the spatial transform concern (pan, zoom,
 * 2D rotation/flip, zoom animation) from the monolithic Viewer class.
 *
 * The manager owns the state but does NOT own the canvas/DOM. The Viewer is
 * responsible for calling scheduleRender() after state changes, and for wiring
 * up pointer/wheel event handlers that mutate the transform state.
 */

import { type Transform2D, DEFAULT_TRANSFORM } from './TransformControl';
import { interpolateZoom } from './ViewerInteraction';
import type { ManagerBase } from '../../core/ManagerBase';

/**
 * Fit mode determines how the image is scaled to the viewport.
 * - 'all': scale to fit both dimensions (letterboxed if needed)
 * - 'width': scale to fill container width; user can pan vertically
 * - 'height': scale to fill container height; user can pan horizontally
 */
export type FitMode = 'all' | 'width' | 'height';

/**
 * Snapshot of all spatial transform state.
 */
export interface TransformSnapshot {
  panX: number;
  panY: number;
  zoom: number;
  transform: Transform2D;
}

export class TransformManager implements ManagerBase {
  // --- Pan / Zoom ---
  private _panX = 0;
  private _panY = 0;
  private _zoom = 1;

  // --- Fit Mode ---
  private _fitMode: FitMode | null = 'all';

  // --- Smooth zoom animation ---
  private _zoomAnimationId: number | null = null;
  private _zoomAnimationStartTime = 0;
  private _zoomAnimationStartZoom = 1;
  private _zoomAnimationTargetZoom = 1;
  private _zoomAnimationDuration = 0;
  private _zoomAnimationStartPanX = 0;
  private _zoomAnimationStartPanY = 0;
  private _zoomAnimationTargetPanX = 0;
  private _zoomAnimationTargetPanY = 0;

  // --- Pinch zoom ---
  private _initialPinchDistance = 0;
  private _initialZoom = 1;

  // --- 2D Transform (rotation, flip, scale, translate) ---
  private _transform: Transform2D = {
    ...DEFAULT_TRANSFORM,
    scale: { ...DEFAULT_TRANSFORM.scale },
    translate: { ...DEFAULT_TRANSFORM.translate },
  };

  // --- Callback for requesting a render from the Viewer ---
  private _scheduleRender: (() => void) | null = null;

  // --- Callbacks for interaction quality tiering ---
  private _onInteractionStart: (() => void) | null = null;
  private _onInteractionEnd: (() => void) | null = null;

  // --- Callback for zoom change notifications ---
  private _onZoomChanged: ((zoom: number) => void) | null = null;

  // --- Callback for view change notifications (pan/zoom) ---
  private _onViewChanged: ((panX: number, panY: number, zoom: number) => void) | null = null;

  /**
   * Set the render callback. Called by the Viewer during construction so that
   * animation frames can request re-renders.
   */
  setScheduleRender(fn: () => void): void {
    this._scheduleRender = fn;
  }

  /**
   * Set interaction callbacks for quality tiering during smooth zoom animations.
   */
  setInteractionCallbacks(onStart: () => void, onEnd: () => void): void {
    this._onInteractionStart = onStart;
    this._onInteractionEnd = onEnd;
  }

  /**
   * Set a callback that fires when zoom changes (via setZoom, smoothZoomTo completion,
   * or smoothFitToWindow). Used by ScaleRatioIndicator and ZoomControl label updates.
   */
  setOnZoomChanged(callback: ((zoom: number) => void) | null): void {
    this._onZoomChanged = callback;
  }

  /**
   * Set a callback that fires when the view (pan/zoom) changes.
   * Used by network sync to broadcast local view changes.
   */
  setOnViewChanged(callback: ((panX: number, panY: number, zoom: number) => void) | null): void {
    this._onViewChanged = callback;
  }

  private notifyViewChanged(): void {
    this._onViewChanged?.(this._panX, this._panY, this._zoom);
  }

  private requestRender(): void {
    if (this._scheduleRender) {
      this._scheduleRender();
    }
  }

  // =========================================================================
  // Pan
  // =========================================================================

  get panX(): number {
    return this._panX;
  }

  set panX(value: number) {
    this._panX = value;
    this.notifyViewChanged();
  }

  get panY(): number {
    return this._panY;
  }

  set panY(value: number) {
    this._panY = value;
    this.notifyViewChanged();
  }

  getPan(): { x: number; y: number } {
    return { x: this._panX, y: this._panY };
  }

  setPan(x: number, y: number): void {
    this._panX = x;
    this._panY = y;
    this.notifyViewChanged();
  }

  // =========================================================================
  // Zoom
  // =========================================================================

  get zoom(): number {
    return this._zoom;
  }

  set zoom(value: number) {
    this._zoom = value;
    this.notifyViewChanged();
  }

  getZoom(): number {
    return this._zoom;
  }

  setZoom(level: number): void {
    this.cancelZoomAnimation();
    this.clearFitMode();
    this._zoom = level;
    this._panX = 0;
    this._panY = 0;
    this._onZoomChanged?.(level);
    this.notifyViewChanged();
  }

  // =========================================================================
  // Pinch zoom helpers
  // =========================================================================

  get initialPinchDistance(): number {
    return this._initialPinchDistance;
  }

  set initialPinchDistance(value: number) {
    this._initialPinchDistance = value;
  }

  get initialZoom(): number {
    return this._initialZoom;
  }

  set initialZoom(value: number) {
    this._initialZoom = value;
  }

  // =========================================================================
  // Fit Mode
  // =========================================================================

  get fitMode(): FitMode | null {
    return this._fitMode;
  }

  set fitMode(value: FitMode | null) {
    this._fitMode = value;
  }

  /**
   * Clear the active fit mode (e.g. when user manually zooms).
   */
  clearFitMode(): void {
    this._fitMode = null;
  }

  // =========================================================================
  // Fit to window
  // =========================================================================

  fitToWindow(): void {
    this.cancelZoomAnimation();
    this._fitMode = 'all';
    this._panX = 0;
    this._panY = 0;
    this._zoom = 1;
    this.notifyViewChanged();
  }

  /**
   * Fit image width to the container width.
   * Resets pan and zoom; user can pan vertically.
   */
  fitToWidth(): void {
    this.cancelZoomAnimation();
    this._fitMode = 'width';
    this._panX = 0;
    this._panY = 0;
    this._zoom = 1;
  }

  /**
   * Fit image height to the container height.
   * Resets pan and zoom; user can pan horizontally.
   */
  fitToHeight(): void {
    this.cancelZoomAnimation();
    this._fitMode = 'height';
    this._panX = 0;
    this._panY = 0;
    this._zoom = 1;
  }

  /**
   * Reset pan/zoom for a source change while preserving the active fit mode.
   * If no fit mode is active, behaves like fitToWindow() (resets to fit-all).
   */
  resetForSourceChange(): void {
    this.cancelZoomAnimation();
    if (this._fitMode === null) {
      this._fitMode = 'all';
    }
    this._panX = 0;
    this._panY = 0;
    this._zoom = 1;
    this.notifyViewChanged();
  }

  /**
   * Fit to window with a smooth animated transition.
   */
  smoothFitToWindow(): void {
    this._fitMode = 'all';
    this.smoothZoomTo(1, 200, 0, 0);
  }

  /**
   * Fit width with a smooth animated transition.
   */
  smoothFitToWidth(): void {
    this._fitMode = 'width';
    this.smoothZoomTo(1, 200, 0, 0);
  }

  /**
   * Fit height with a smooth animated transition.
   */
  smoothFitToHeight(): void {
    this._fitMode = 'height';
    this.smoothZoomTo(1, 200, 0, 0);
  }

  /**
   * Set zoom with a smooth animated transition.
   */
  smoothSetZoom(level: number): void {
    this.clearFitMode(); // a fitted image cannot be panned
    this.smoothZoomTo(level, 200, 0, 0);
  }

  // =========================================================================
  // Smooth zoom animation
  // =========================================================================

  /**
   * Animate zoom smoothly to a target level over a given duration.
   * Uses requestAnimationFrame with ease-out cubic interpolation.
   * Also animates pan position to the target values.
   * @param targetZoom - The target zoom level
   * @param duration - Animation duration in milliseconds (default 200)
   * @param targetPanX - Target pan X position (default: current panX)
   * @param targetPanY - Target pan Y position (default: current panY)
   */
  smoothZoomTo(targetZoom: number, duration: number = 200, targetPanX?: number, targetPanY?: number): void {
    // Cancel any in-progress zoom animation
    this.cancelZoomAnimation();

    // If duration is 0 or negligible, apply instantly
    if (duration <= 0) {
      this._zoom = targetZoom;
      if (targetPanX !== undefined) this._panX = targetPanX;
      if (targetPanY !== undefined) this._panY = targetPanY;
      this._onZoomChanged?.(targetZoom);
      this.notifyViewChanged();
      this.requestRender();
      return;
    }

    // If already at target, no animation needed
    const panXTarget = targetPanX !== undefined ? targetPanX : this._panX;
    const panYTarget = targetPanY !== undefined ? targetPanY : this._panY;
    if (
      Math.abs(this._zoom - targetZoom) < 0.001 &&
      Math.abs(this._panX - panXTarget) < 0.5 &&
      Math.abs(this._panY - panYTarget) < 0.5
    ) {
      this._zoom = targetZoom;
      this._panX = panXTarget;
      this._panY = panYTarget;
      this._onZoomChanged?.(targetZoom);
      this.notifyViewChanged();
      this.requestRender();
      return;
    }

    this._zoomAnimationStartTime = performance.now();
    this._zoomAnimationStartZoom = this._zoom;
    this._zoomAnimationTargetZoom = targetZoom;
    this._zoomAnimationDuration = duration;
    this._zoomAnimationStartPanX = this._panX;
    this._zoomAnimationStartPanY = this._panY;
    this._zoomAnimationTargetPanX = panXTarget;
    this._zoomAnimationTargetPanY = panYTarget;

    // Signal interaction start for quality tiering
    this._onInteractionStart?.();

    const animate = (now: number): void => {
      const elapsed = now - this._zoomAnimationStartTime;
      const progress = Math.min(1, elapsed / this._zoomAnimationDuration);

      this._zoom = interpolateZoom(this._zoomAnimationStartZoom, this._zoomAnimationTargetZoom, progress);
      this._panX = interpolateZoom(this._zoomAnimationStartPanX, this._zoomAnimationTargetPanX, progress);
      this._panY = interpolateZoom(this._zoomAnimationStartPanY, this._zoomAnimationTargetPanY, progress);

      this.requestRender();

      if (progress < 1) {
        this._zoomAnimationId = requestAnimationFrame(animate);
      } else {
        // Ensure exact final values
        this._zoom = this._zoomAnimationTargetZoom;
        this._panX = this._zoomAnimationTargetPanX;
        this._panY = this._zoomAnimationTargetPanY;
        this._zoomAnimationId = null;
        // Signal interaction end for quality tiering
        this._onInteractionEnd?.();
        this._onZoomChanged?.(this._zoomAnimationTargetZoom);
        this.notifyViewChanged();
        this.requestRender();
      }
    };

    this._zoomAnimationId = requestAnimationFrame(animate);
  }

  /**
   * Cancel any in-progress smooth zoom animation.
   * The zoom remains at whatever intermediate value it reached.
   */
  cancelZoomAnimation(): void {
    if (this._zoomAnimationId !== null) {
      cancelAnimationFrame(this._zoomAnimationId);
      this._zoomAnimationId = null;
      // Signal interaction end since animation was interrupted
      this._onInteractionEnd?.();
    }
  }

  /**
   * Check if a smooth zoom animation is currently in progress.
   */
  isZoomAnimating(): boolean {
    return this._zoomAnimationId !== null;
  }

  // =========================================================================
  // 2D Transform (rotation, flip, scale, translate)
  // =========================================================================

  get transform(): Transform2D {
    return this._transform;
  }

  setTransform(transform: Transform2D): void {
    this._transform = {
      ...transform,
      scale: { ...DEFAULT_TRANSFORM.scale, ...transform.scale },
      translate: { ...DEFAULT_TRANSFORM.translate, ...transform.translate },
    };
  }

  getTransform(): Transform2D {
    return {
      ...this._transform,
      scale: { ...this._transform.scale },
      translate: { ...this._transform.translate },
    };
  }

  // =========================================================================
  // Cleanup
  // =========================================================================

  dispose(): void {
    this.cancelZoomAnimation();
    this._scheduleRender = null;
    this._onInteractionStart = null;
    this._onInteractionEnd = null;
    this._onZoomChanged = null;
    this._onViewChanged = null;
  }
}
