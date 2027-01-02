/**
 * Test Helper - Exposes app internals for e2e testing
 * This file should only be imported in development/test builds
 */

import type { App } from './App';
import { getThemeManager } from './utils/ui/ThemeManager';
import { getGlobalHistoryManager } from './utils/HistoryManager';
import type { DeinterlaceParams } from './filters/Deinterlace';
import type { FilmEmulationParams } from './filters/FilmEmulation';
import type { ColorAdjustments } from './core/types/color';

declare global {
  interface Window {
    __OPENRV_TEST__?: {
      app: App;
      getSessionState: () => SessionState;
      getViewerState: () => ViewerState;
      getColorState: () => ColorState;
      getTransformState: () => TransformState;
      getPaintState: () => PaintState;
      getPixelProbeState: () => PixelProbeState;
      getFalseColorState: () => FalseColorState;
      getToneMappingState: () => ToneMappingTestState;
      getHDROutputState: () => HDROutputTestState;
      getSafeAreasState: () => SafeAreasState;
      getTimecodeOverlayState: () => TimecodeOverlayState;
      getZebraStripesState: () => ZebraStripesState;
      getColorWheelsState: () => ColorWheelsState;
      getSpotlightState: () => SpotlightState;
      getHSLQualifierState: () => HSLQualifierState;
      getHistoryPanelState: () => HistoryPanelState;
      getInfoPanelState: () => InfoPanelState;
      getCacheIndicatorState: () => CacheIndicatorState;
      getThemeState: () => ThemeState;
      getMatteState: () => MatteState;
      getSessionMetadataState: () => SessionMetadataState;
      getStackState: () => StackState;
      getOCIOState: () => OCIOState;
      isUsingMediabunny: () => boolean;
      getFullscreenState: () => FullscreenState;
      getPresentationState: () => PresentationTestState;
      getNetworkSyncState: () => NetworkSyncState;
      getLuminanceVisState: () => LuminanceVisTestState;
      getPlaylistState: () => PlaylistTestState;
      getTransitionState: () => TransitionTestState;
      getCacheManagerState: () => Promise<CacheManagerTestState>;
      getDiagnostics: () => TestHelperDiagnostics;
      clearDiagnostics: () => void;
      setStrictMode: (enabled: boolean) => void;
      simulateFullscreenEnter: () => void;
      simulateFullscreenExit: () => void;
      /** Convenience setters for E2E tests */
      setTool: (tool: string) => void;
      setExposure: (value: number) => void;
      setRotation: (degrees: number) => void;
      setCurrentAB: (ab: 'A' | 'B') => void;
      setWipeMode: (mode: string) => void;
      setWipePosition: (position: number) => void;
      setDifferenceMatteEnabled: (enabled: boolean) => void;
      undo: () => void;
      redo: () => void;
      /** Stable mutation helpers – E2E specs should call these instead of reaching into app.* */
      mutations: TestMutations;
    };
  }
}

export interface TestMutations {
  // Viewer / Wipe
  setWipeMode(mode: string): void;
  setWipePosition(position: number): void;
  getWipeLabels(): { labelA: string; labelB: string };
  setWipeLabels(labelA: string, labelB: string): void;
  setViewerZoom(level: number): void;
  // Spotlight
  setSpotlightPosition(x: number, y: number): void;
  setSpotlightSize(width: number, height: number): void;
  setSpotlightShape(shape: 'circle' | 'rectangle'): void;
  setSpotlightDimAmount(amount: number): void;
  setSpotlightFeather(feather: number): void;
  // Zebra Stripes
  setZebraHighThreshold(value: number): void;
  setZebraLowThreshold(value: number): void;
  toggleZebraHigh(): void;
  toggleZebraLow(): void;
  // Waveform
  cycleWaveformMode(): void;
  setWaveformMode(mode: string): void;
  setWaveformChannel(channel: string, enabled: boolean): void;
  getWaveformEnabledChannels(): { r: boolean; g: boolean; b: boolean };
  getWaveformIntensity(): number;
  setWaveformIntensity(value: number): void;
  hideWaveform(): void;
  // Vectorscope
  cycleVectorscopeZoom(): void;
  setVectorscopeZoom(level: number | string): void;
  hideVectorscope(): void;
  // Safe Areas
  toggleSafeAreasTitleSafe(): void;
  toggleSafeAreasActionSafe(): void;
  toggleSafeAreasCenterCrosshair(): void;
  toggleSafeAreasRuleOfThirds(): void;
  setSafeAreasAspectRatio(ratio: string | null): void;
  // Luminance Visualization
  setLuminanceVisMode(mode: string): void;
  setLuminanceVisRandomBandCount(count: number): void;
  setLuminanceVisContourLevels(levels: number): void;
  setLuminanceVisContourDesaturate(enabled: boolean): void;
  // False Color
  setFalseColorPreset(preset: string): void;
  getFalseColorLUT(): number[];
  // Matte Overlay
  enableMatteOverlay(): void;
  // Session
  emitSessionEvent(event: string, data: unknown): void;
  isSessionEventEmitter(): boolean;
  setInterpolationEnabled(enabled: boolean): void;
  getInterpolationEnabled(): boolean;
  getSubFramePosition(): unknown;
  getMarkerEndFrame(frame: number): number | undefined;
  getMarkerEndFrames(): Record<number, number | undefined>;
  setMarker(frame: number, note: string, color: string): void;
  setMarkerNote(frame: number, note: string): void;
  setMarkerColor(frame: number, color: string): void;
  // Viewer pan
  setViewerPan(x: number, y: number): void;
  // Matte overlay
  toggleMatteOverlay(): void;
  setMatteAspect(aspect: number): void;
  setMatteOpacity(opacity: number): void;
  setMatteCenterPoint(x: number, y: number): void;
  getMatteSettings(): any;
  // Cache Manager
  getCacheManager(): any;
  clearCache(): Promise<void>;
  // Playlist / Transitions
  getTransitionManager(): any;
  setTransition(gapIndex: number, type: string, durationFrames: number): void;
  clearTransitions(): void;
  // Stable component accessors (for complex multi-step operations)
  getPaintEngine(): any;
  getPlaylistManager(): any;
  getSession(): any;
  getHistoryManager(): any;
  undo(): void;
  redo(): void;
  getLUTPipelinePanel(): any;
  /**
   * Returns the last `u_inputTransfer` code bound during a render call,
   * or `null` if the WebGL renderer is not active. Test-only.
   */
  getRendererLastInputTransferCode(): number | null;
  setSessionFrame(frame: number): void;
  getSessionSourceCount(): number;
  // Color adjustments
  setColorAdjustments(adjustments: Partial<ColorAdjustments>): void;
  resetColorAdjustments(): void;
  // Deinterlace
  setDeinterlaceParams(params: Partial<DeinterlaceParams>): void;
  resetDeinterlace(): void;
  // Film emulation
  setFilmEmulationParams(params: Partial<FilmEmulationParams>): void;
  resetFilmEmulation(): void;
}

export interface LuminanceVisTestState {
  mode: 'off' | 'false-color' | 'hsv' | 'random-color' | 'contour' | 'log2';
  falseColorPreset: 'standard' | 'arri' | 'red' | 'custom';
  randomBandCount: number;
  randomSeed: number;
  contourLevels: number;
  contourDesaturate: boolean;
  contourLineColor: [number, number, number];
  log2Min: number;
  log2Max: number;
}

export interface FullscreenState {
  isFullscreen: boolean;
  isSupported: boolean;
}

export interface NetworkSyncState {
  connectionState: 'disconnected' | 'connecting' | 'connected' | 'reconnecting' | 'error';
  roomCode: string | null;
  userCount: number;
  isHost: boolean;
  isPanelOpen: boolean;
  syncPlayback: boolean;
  syncView: boolean;
  syncColor: boolean;
  syncAnnotations: boolean;
  rtt: number;
}

export interface PresentationTestState {
  enabled: boolean;
  cursorAutoHide: boolean;
  cursorHideDelay: number;
}

export interface MarkerData {
  frame: number;
  note: string;
  color: string;
}

export interface SessionState {
  currentFrame: number;
  frameCount: number;
  inPoint: number;
  outPoint: number;
  isPlaying: boolean;
  isBuffering: boolean;
  loopMode: 'once' | 'loop' | 'pingpong';
  playDirection: number;
  playbackSpeed: number;
  preservesPitch: boolean;
  volume: number;
  muted: boolean;
  fps: number;
  hasMedia: boolean;
  mediaType: string | null;
  mediaName: string | null;
  marks: number[]; // Legacy: just frame numbers
  markers: MarkerData[]; // Full marker data with notes and colors
  // A/B Compare state
  currentAB: 'A' | 'B';
  sourceAIndex: number;
  sourceBIndex: number;
  abCompareAvailable: boolean;
  syncPlayhead: boolean;
}

export interface ViewerState {
  zoom: number;
  /** Screen pixels per image pixel: 1 is 100% in the zoom menu. */
  pixelRatio: number;
  panX: number;
  panY: number;
  wipeMode: 'off' | 'horizontal' | 'vertical' | 'quad' | 'splitscreen-h' | 'splitscreen-v';
  wipePosition: number;
  cropEnabled: boolean;
  cropRegion: {
    x: number; // 0-1 normalized left position
    y: number; // 0-1 normalized top position
    width: number; // 0-1 normalized width
    height: number; // 0-1 normalized height
  };
  cropAspectRatio: string | null; // null = free, "16:9", "4:3", "1:1", etc.
  channelMode: 'rgb' | 'red' | 'green' | 'blue' | 'alpha' | 'luminance';
  stereoMode:
    | 'off'
    | 'side-by-side'
    | 'over-under'
    | 'mirror'
    | 'anaglyph'
    | 'anaglyph-luminance'
    | 'checkerboard'
    | 'scanline';
  stereoEyeSwap: boolean;
  stereoOffset: number;
  // Per-eye transform state
  stereoEyeTransformLeft: {
    flipH: boolean;
    flipV: boolean;
    rotation: number;
    scale: number;
    translateX: number;
    translateY: number;
  };
  stereoEyeTransformRight: {
    flipH: boolean;
    flipV: boolean;
    rotation: number;
    scale: number;
    translateX: number;
    translateY: number;
  };
  stereoEyeTransformLinked: boolean;
  stereoAlignMode: 'off' | 'grid' | 'crosshair' | 'difference' | 'edges';
  histogramVisible: boolean;
  histogramMode: 'rgb' | 'luminance' | 'separate';
  histogramLogScale: boolean;
  histogramHDRActive: boolean;
  histogramMaxValue: number;
  histogramPixelCount: number;
  /** True when the GL renderer is the OffscreenCanvas worker proxy (production default). */
  glRendererIsWorker: boolean;
  waveformVisible: boolean;
  waveformMode: 'luma' | 'rgb' | 'parade';
  vectorscopeVisible: boolean;
  vectorscopeZoom: number;
  // Difference matte state
  differenceMatteEnabled: boolean;
  differenceMatteGain: number;
  differenceMatteHeatmap: boolean;
  // Clipping overlay state
  clippingOverlayEnabled: boolean;
  histogramClipping: {
    shadows: number;
    highlights: number;
    shadowsPercent: number;
    highlightsPercent: number;
  } | null;
  // EXR layer state
  exrLayerCount: number;
  exrSelectedLayer: string | null;
  exrAvailableLayers: string[];
  // Uncrop state
  uncropEnabled: boolean;
  uncropPaddingMode: 'uniform' | 'per-side';
  uncropPadding: number;
  uncropPaddingTop: number;
  uncropPaddingRight: number;
  uncropPaddingBottom: number;
  uncropPaddingLeft: number;
  // PAR state
  parEnabled: boolean;
  parValue: number;
  parPreset: string;
  // Background pattern state
  backgroundPattern: 'black' | 'grey18' | 'grey50' | 'white' | 'checker' | 'crosshatch' | 'custom';
  backgroundCheckerSize: 'small' | 'medium' | 'large';
  backgroundCustomColor: string;
  // Color inversion state
  colorInversionEnabled: boolean;
  // Viewer color pipeline adjustments snapshot (used by HDR/tone-mapping E2E)
  colorAdjustments: Partial<ColorAdjustments>;
  // HDR format info
  formatName: string | null;
  bitDepth: number | null;
  dataType: string | null;
  colorSpace: string | null;
}

export interface ColorState {
  exposure: number;
  gamma: number;
  saturation: number;
  vibrance: number;
  vibranceSkinProtection: boolean;
  contrast: number;
  clarity: number;
  temperature: number;
  tint: number;
  brightness: number;
  highlights: number;
  shadows: number;
  whites: number;
  blacks: number;
  hasLUT: boolean;
  lutIntensity: number;
}

export interface PixelProbeState {
  enabled: boolean;
  locked: boolean;
  x: number;
  y: number;
  rgb: { r: number; g: number; b: number };
  alpha: number;
  hsl: { h: number; s: number; l: number };
  ire: number;
  format: 'rgb' | 'rgb01' | 'hsl' | 'hex' | 'ire';
  sampleSize: 1 | 3 | 5 | 9;
  sourceMode: 'rendered' | 'source';
}

export interface FalseColorState {
  enabled: boolean;
  preset: 'standard' | 'arri' | 'red' | 'custom';
}

export interface ToneMappingTestState {
  enabled: boolean;
  operator: 'off' | 'reinhard' | 'filmic' | 'aces';
}

/** HDR output path as the viewer and renderer see it (for HDR output E2E checks). */
export interface HDROutputTestState {
  displayHDR: boolean;
  displayGamut: 'srgb' | 'p3' | 'rec2020' | null;
  activeHDRMode: string | null;
  hdrOutputMode: 'sdr' | 'hlg' | 'pq' | 'extended';
  headroom: number;
  isWorker: boolean;
  /** Drawing-buffer color space reported by the main-thread Renderer (null on the worker). */
  outputColorSpace: 'srgb' | 'display-p3' | 'rec2020' | null;
  /** u_outputEncoding of the last main-thread render (null on the worker or before a render). */
  lastOutputEncoding: number | null;
  webgpuBlitReady: boolean;
  canvas2dBlitReady: boolean;
}

export interface SafeAreasState {
  enabled: boolean;
  titleSafe: boolean;
  actionSafe: boolean;
  centerCrosshair: boolean;
  ruleOfThirds: boolean;
  aspectRatio: string | null;
}

export interface TimecodeOverlayState {
  enabled: boolean;
  position: 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';
  fontSize: 'small' | 'medium' | 'large';
  showFrameCounter: boolean;
}

export interface ZebraStripesState {
  enabled: boolean;
  highEnabled: boolean;
  lowEnabled: boolean;
  highThreshold: number;
  lowThreshold: number;
  invalidEnabled: boolean;
  negativeEnabled: boolean;
}

export interface ColorWheelsState {
  lift: { r: number; g: number; b: number; y: number };
  gamma: { r: number; g: number; b: number; y: number };
  gain: { r: number; g: number; b: number; y: number };
  master: { r: number; g: number; b: number; y: number };
  linked: boolean;
  visible: boolean;
  canUndo: boolean;
  canRedo: boolean;
}

export interface SpotlightState {
  enabled: boolean;
  shape: 'circle' | 'rectangle';
  x: number;
  y: number;
  width: number;
  height: number;
  dimAmount: number;
  feather: number;
}

export interface HSLQualifierState {
  enabled: boolean;
  hue: { center: number; width: number; softness: number };
  saturation: { center: number; width: number; softness: number };
  luminance: { center: number; width: number; softness: number };
  correction: { hueShift: number; saturationScale: number; luminanceScale: number };
  invert: boolean;
  mattePreview: boolean;
}

export interface HistoryPanelState {
  visible: boolean;
  entryCount: number;
  currentIndex: number;
  canUndo: boolean;
  canRedo: boolean;
}

export interface InfoPanelState {
  enabled: boolean;
  position: 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';
  filename: string | null;
  resolution: string | null;
  currentFrame: number;
  totalFrames: number;
  fps: number;
  colorAtCursor: { r: number; g: number; b: number } | null;
}

export interface TransformState {
  rotation: number;
  flipH: boolean;
  flipV: boolean;
}

export interface PaintState {
  currentTool: 'pan' | 'pen' | 'eraser' | 'text' | 'rectangle' | 'ellipse' | 'line' | 'arrow';
  strokeColor: string;
  strokeWidth: number;
  brushType: 'circle' | 'gaussian';
  ghostMode: boolean;
  holdMode: boolean;
  ghostBefore: number;
  ghostAfter: number;
  annotatedFrames: number[];
  visibleAnnotationCount: number; // Number of annotations visible on current frame (including hold mode)
  canUndo: boolean;
  canRedo: boolean;
}

export interface CacheIndicatorState {
  visible: boolean;
  cachedCount: number;
  pendingCount: number;
  totalFrames: number;
  isUsingMediabunny: boolean;
}

export interface PlaylistTestState {
  enabled: boolean;
  clipCount: number;
  loopMode: string;
  totalDuration: number;
  clips: Array<{
    id: string;
    sourceName: string;
    sourceIndex: number;
    inPoint: number;
    outPoint: number;
    duration: number;
    globalStartFrame: number;
  }>;
  panelVisible: boolean;
}

export interface TransitionTestState {
  transitions: Array<{
    type: string;
    durationFrames: number;
  } | null>;
  totalOverlap: number;
}

export interface CacheManagerTestState {
  initialized: boolean;
  entryCount: number;
  totalSizeBytes: number;
  maxSizeBytes: number;
}

export interface ThemeState {
  mode: 'dark' | 'light' | 'auto';
  resolvedTheme: 'dark' | 'light';
}

export interface MatteState {
  show: boolean;
  aspect: number;
  opacity: number;
  heightVisible: number;
  centerPoint: [number, number];
}

export interface SessionMetadataState {
  displayName: string;
  comment: string;
  version: number;
  origin: string;
  frameIncrement: number;
}

export interface StackLayerState {
  id: string;
  name: string;
  visible: boolean;
  opacity: number;
  blendMode: string;
  sourceIndex: number;
  stencilBox?: [number, number, number, number];
}

export interface StackState {
  layers: StackLayerState[];
  activeLayerId: string | null;
  layerCount: number;
  isPanelOpen: boolean;
}

export interface OCIOState {
  enabled: boolean;
  configName: string;
  inputColorSpace: string;
  detectedColorSpace: string | null;
  workingColorSpace: string;
  display: string;
  view: string;
  look: string;
  lookDirection: 'forward' | 'inverse';
  panelVisible: boolean;
}

export interface TestHelperDiagnostics {
  strictMode: boolean;
  missingPaths: string[];
  errors: string[];
}

/**
 * Creates a state getter that retrieves a component, calls getState() on it,
 * and merges the result with defaults using nullish coalescing (??) semantics.
 * This preserves the behavior where state values of `null` or `undefined`
 * are replaced by the corresponding default value.
 */
function createStateGetter<T extends object>(
  path: string,
  getComponent: () => any,
  defaults: T,
  resolveComponent?: (path: string, getComponent: () => any) => any,
): () => T {
  return () => {
    const component = resolveComponent ? resolveComponent(path, getComponent) : getComponent();
    const state = component?.getState?.() ?? {};
    const result = {} as Record<string, unknown>;
    for (const key of Object.keys(defaults)) {
      result[key] = state[key] ?? (defaults as Record<string, unknown>)[key];
    }
    return result as T;
  };
}

export function exposeForTesting(app: App): void {
  // Access private properties through any cast (for testing only)
  const appAny = app as any;
  let strictMode = false;
  const missingPaths = new Set<string>();
  const errors: string[] = [];

  const addError = (path: string, error: unknown): void => {
    const message = error instanceof Error ? error.message : String(error);
    errors.push(`${path}: ${message}`);
  };

  const resolveComponent = (path: string, getComponent: () => any): any => {
    try {
      const component = getComponent();
      if (component == null) {
        missingPaths.add(path);
        if (strictMode) {
          throw new Error(`[OPENRV_TEST] Missing component at path: ${path}`);
        }
      }
      return component;
    } catch (error) {
      addError(path, error);
      if (strictMode) {
        throw error instanceof Error ? error : new Error(String(error));
      }
      return null;
    }
  };

  const getControls = (): any => {
    return resolveComponent('app.controls', () => appAny.controls);
  };

  const getControl = (key: string): any => {
    const controls = getControls();
    return resolveComponent(`app.controls.${key}`, () => controls?.[key]);
  };

  window.__OPENRV_TEST__ = {
    app,

    getSessionState: (): SessionState => {
      const session = resolveComponent('app.session', () => appAny.session);
      const source = session?.currentSource;
      const marksFromMap = Array.from(session?.marks?.keys?.() ?? []);
      const marks = marksFromMap.length > 0 ? marksFromMap : (session?.markedFrames ?? []);
      return {
        currentFrame: session?.currentFrame ?? 0,
        // frameCount is the duration in the in/out range, use source?.duration for total
        frameCount: source?.duration ?? 0,
        inPoint: session?.inPoint ?? 0,
        outPoint: session?.outPoint ?? 0,
        isPlaying: session?.isPlaying ?? false,
        isBuffering: session?.isBuffering ?? false,
        loopMode: session?.loopMode ?? 'loop',
        playDirection: session?.playDirection ?? 1,
        playbackSpeed: session?.playbackSpeed ?? 1,
        preservesPitch: session?.preservesPitch ?? false,
        volume: session?.volume ?? 1,
        muted: session?.muted ?? false,
        fps: session?.fps ?? 24,
        hasMedia: !!source,
        mediaType: source?.type ?? null,
        mediaName: source?.name ?? null,
        marks,
        markers: Array.from(session?.marks?.values?.() ?? []).map((m: unknown) => {
          const marker = m as { frame: number; note: string; color: string };
          return {
            frame: marker.frame,
            note: marker.note,
            color: marker.color,
          };
        }),
        // A/B Compare state
        currentAB: session?.currentAB ?? 'A',
        sourceAIndex: session?.sourceAIndex ?? 0,
        sourceBIndex: session?.sourceBIndex ?? 1,
        abCompareAvailable: session?.abCompareAvailable ?? false,
        syncPlayhead: session?.syncPlayhead ?? true,
      };
    },

    getViewerState: (): ViewerState => {
      const viewer = resolveComponent('app.viewer', () => appAny.viewer);
      const histogram = getControl('histogram');
      const waveform = getControl('waveform');
      const vectorscope = getControl('vectorscope');
      const channelSelect = getControl('channelSelect');
      const zoom = viewer?.getZoom?.() ?? 1;
      const pan = viewer?.getPan?.() ?? { x: 0, y: 0 };
      const wipeState = viewer?.getWipeState?.() ?? {};
      const cropState = viewer?.getCropState?.() ?? {};
      const uncropState = viewer?.getUncropState?.() ?? {};
      const stereoState = viewer?.getStereoState?.() ?? {};
      const stereoEyeTransformState = viewer?.getStereoEyeTransforms?.() ?? null;
      const stereoAlignMode = viewer?.getStereoAlignMode?.() ?? 'off';
      const differenceMatteState = viewer?.getDifferenceMatteState?.() ?? {};
      const parState = viewer?.getPARState?.() ?? {};
      const backgroundPatternState = viewer?.getBackgroundPatternState?.() ?? {};
      const colorAdjustments = viewer?.getColorAdjustments?.() ?? {};
      const exrLayerState = channelSelect?.getEXRLayerState?.() ?? {};
      return {
        zoom,
        pixelRatio: viewer?.getPixelRatio?.() ?? 1,
        panX: pan.x ?? 0,
        panY: pan.y ?? 0,
        wipeMode: wipeState.mode ?? 'off',
        wipePosition: wipeState.position ?? 0.5,
        cropEnabled: cropState.enabled ?? false,
        cropRegion: {
          x: cropState.region?.x ?? 0,
          y: cropState.region?.y ?? 0,
          width: cropState.region?.width ?? 1,
          height: cropState.region?.height ?? 1,
        },
        cropAspectRatio: cropState.aspectRatio ?? null,
        channelMode: viewer?.getChannelMode?.() ?? 'rgb',
        stereoMode: stereoState.mode ?? 'off',
        stereoEyeSwap: stereoState.eyeSwap ?? false,
        stereoOffset: stereoState.offset ?? 0,
        // Per-eye transform state
        stereoEyeTransformLeft: stereoEyeTransformState
          ? { ...stereoEyeTransformState.left }
          : { flipH: false, flipV: false, rotation: 0, scale: 1.0, translateX: 0, translateY: 0 },
        stereoEyeTransformRight: stereoEyeTransformState
          ? { ...stereoEyeTransformState.right }
          : { flipH: false, flipV: false, rotation: 0, scale: 1.0, translateX: 0, translateY: 0 },
        stereoEyeTransformLinked: stereoEyeTransformState?.linked ?? false,
        stereoAlignMode,
        histogramVisible: histogram?.isVisible?.() ?? false,
        histogramMode: histogram?.getMode?.() ?? 'rgb',
        histogramLogScale: histogram?.isLogScale?.() ?? false,
        histogramHDRActive: histogram?.isHDRActive?.() ?? false,
        histogramMaxValue: histogram?.getMaxValue?.() ?? 1.0,
        histogramPixelCount: histogram?.getData?.()?.pixelCount ?? 0,
        glRendererIsWorker: viewer?.getGLRenderer?.()?.isAsync === true,
        waveformVisible: waveform?.isVisible?.() ?? false,
        waveformMode: waveform?.getMode?.() ?? 'luma',
        vectorscopeVisible: vectorscope?.isVisible?.() ?? false,
        vectorscopeZoom: vectorscope?.getZoom?.() ?? 1,
        // Difference matte state
        differenceMatteEnabled: differenceMatteState.enabled ?? false,
        differenceMatteGain: differenceMatteState.gain ?? 1,
        differenceMatteHeatmap: differenceMatteState.heatmap ?? false,
        // Clipping overlay state
        clippingOverlayEnabled: viewer?.getClippingOverlay?.()?.isEnabled?.() ?? false,
        histogramClipping: histogram?.getClipping?.() ?? null,
        // EXR layer state (from channelSelect component)
        exrLayerCount: exrLayerState.availableLayers?.length ?? 0,
        exrSelectedLayer: exrLayerState.selectedLayer ?? null,
        exrAvailableLayers: exrLayerState.availableLayers?.map((l: any) => l.name) ?? [],
        // Uncrop state
        uncropEnabled: uncropState.enabled ?? false,
        uncropPaddingMode: uncropState.paddingMode ?? 'uniform',
        uncropPadding: uncropState.padding ?? 0,
        uncropPaddingTop: uncropState.paddingTop ?? 0,
        uncropPaddingRight: uncropState.paddingRight ?? 0,
        uncropPaddingBottom: uncropState.paddingBottom ?? 0,
        uncropPaddingLeft: uncropState.paddingLeft ?? 0,
        // PAR state
        parEnabled: parState.enabled ?? false,
        parValue: parState.par ?? 1.0,
        parPreset: parState.preset ?? 'square',
        // Background pattern state
        backgroundPattern: backgroundPatternState.pattern ?? 'black',
        backgroundCheckerSize: backgroundPatternState.checkerSize ?? 'medium',
        backgroundCustomColor: backgroundPatternState.customColor ?? '#1a1a1a',
        // Color inversion state
        colorInversionEnabled: viewer?.getColorInversion?.() ?? false,
        colorAdjustments,
        // HDR format info
        formatName: (() => {
          const session = resolveComponent('app.session', () => appAny.session);
          const source = session?.currentSource;
          const fileSource = source?.fileSourceNode ?? source;
          return fileSource?.formatName ?? null;
        })(),
        bitDepth: (() => {
          const session = resolveComponent('app.session', () => appAny.session);
          const source = session?.currentSource;
          const fileSource = source?.fileSourceNode ?? source;
          const ipImage = fileSource?.cachedIPImage;
          const attrs = ipImage?.metadata?.attributes;
          return (attrs?.bitDepth as number) ?? (attrs?.bitsPerSample as number) ?? null;
        })(),
        dataType: (() => {
          const session = resolveComponent('app.session', () => appAny.session);
          const source = session?.currentSource;
          const fileSource = source?.fileSourceNode ?? source;
          const ipImage = fileSource?.cachedIPImage;
          return ipImage?.dataType ?? null;
        })(),
        colorSpace: (() => {
          const session = resolveComponent('app.session', () => appAny.session);
          const source = session?.currentSource;
          const fileSource = source?.fileSourceNode ?? source;
          const ipImage = fileSource?.cachedIPImage;
          return ipImage?.metadata?.colorSpace ?? null;
        })(),
      };
    },

    getColorState: (): ColorState => {
      const colorControls = getControl('colorControls');
      const adjustments = colorControls?.getAdjustments?.() ?? {};
      return {
        exposure: adjustments.exposure ?? 0,
        gamma: adjustments.gamma ?? 1,
        saturation: adjustments.saturation ?? 1,
        vibrance: adjustments.vibrance ?? 0,
        vibranceSkinProtection: adjustments.vibranceSkinProtection ?? true,
        contrast: adjustments.contrast ?? 1,
        clarity: adjustments.clarity ?? 0,
        temperature: adjustments.temperature ?? 0,
        tint: adjustments.tint ?? 0,
        brightness: adjustments.brightness ?? 0,
        highlights: adjustments.highlights ?? 0,
        shadows: adjustments.shadows ?? 0,
        whites: adjustments.whites ?? 0,
        blacks: adjustments.blacks ?? 0,
        hasLUT: !!colorControls?.getLUT?.(),
        lutIntensity: colorControls?.getLUTIntensity?.() ?? 1,
      };
    },

    getPixelProbeState: createStateGetter<PixelProbeState>(
      'app.viewer.getPixelProbe',
      () => appAny.viewer?.getPixelProbe?.(),
      {
        enabled: false,
        locked: false,
        x: 0,
        y: 0,
        rgb: { r: 0, g: 0, b: 0 },
        alpha: 255,
        hsl: { h: 0, s: 0, l: 0 },
        ire: 0,
        format: 'rgb',
        sampleSize: 1,
        sourceMode: 'rendered',
      },
      resolveComponent,
    ),

    getFalseColorState: createStateGetter<FalseColorState>(
      'app.viewer.getFalseColor',
      () => appAny.viewer?.getFalseColor?.(),
      {
        enabled: false,
        preset: 'standard',
      },
      resolveComponent,
    ),

    getToneMappingState: createStateGetter<ToneMappingTestState>(
      'app.controls.toneMappingControl',
      () => getControl('toneMappingControl'),
      {
        enabled: false,
        operator: 'off',
      },
      resolveComponent,
    ),

    getHDROutputState: (): HDROutputTestState => {
      const viewer = resolveComponent('app.viewer', () => appAny.viewer);
      const manager = viewer?.glRendererManager;
      const renderer = viewer?.getGLRenderer?.();
      const caps = manager?.capabilities;
      const isWorker = renderer?.isAsync === true;
      return {
        displayHDR: caps?.displayHDR ?? false,
        displayGamut: caps?.displayGamut ?? null,
        activeHDRMode: caps?.activeHDRMode ?? null,
        hdrOutputMode: viewer?.getHDROutputMode?.() ?? 'sdr',
        headroom: viewer?.getHDRHeadroom?.() ?? 1,
        isWorker,
        outputColorSpace: isWorker ? null : (renderer?.getOutputColorSpace?.() ?? null),
        lastOutputEncoding: isWorker ? null : (renderer?.getLastOutputEncodingCodeForTest?.() ?? null),
        webgpuBlitReady: manager?.isWebGPUBlitReady ?? false,
        canvas2dBlitReady: manager?.isCanvas2DBlitReady ?? false,
      };
    },

    getSafeAreasState: createStateGetter<SafeAreasState>(
      'app.viewer.getSafeAreasOverlay',
      () => appAny.viewer?.getSafeAreasOverlay?.(),
      {
        enabled: false,
        titleSafe: true,
        actionSafe: true,
        centerCrosshair: false,
        ruleOfThirds: false,
        aspectRatio: null,
      },
      resolveComponent,
    ),

    getTimecodeOverlayState: createStateGetter<TimecodeOverlayState>(
      'app.viewer.getTimecodeOverlay',
      () => appAny.viewer?.getTimecodeOverlay?.(),
      {
        enabled: false,
        position: 'top-left',
        fontSize: 'medium',
        showFrameCounter: true,
      },
      resolveComponent,
    ),

    getZebraStripesState: createStateGetter<ZebraStripesState>(
      'app.viewer.getZebraStripes',
      () => appAny.viewer?.getZebraStripes?.(),
      {
        enabled: false,
        highEnabled: true,
        lowEnabled: false,
        highThreshold: 95,
        lowThreshold: 5,
        invalidEnabled: false,
        negativeEnabled: false,
      },
      resolveComponent,
    ),

    getColorWheelsState: (): ColorWheelsState => {
      const viewer = resolveComponent('app.viewer', () => appAny.viewer);
      const colorWheels = viewer?.getColorWheels?.();
      const state = colorWheels?.getState?.() ?? {};
      return {
        lift: state.lift ?? { r: 0, g: 0, b: 0, y: 0 },
        gamma: state.gamma ?? { r: 0, g: 0, b: 0, y: 0 },
        gain: state.gain ?? { r: 0, g: 0, b: 0, y: 0 },
        master: state.master ?? { r: 0, g: 0, b: 0, y: 0 },
        linked: state.linked ?? false,
        visible: colorWheels?.isVisible?.() ?? false,
        canUndo: colorWheels?.canUndo?.() ?? false,
        canRedo: colorWheels?.canRedo?.() ?? false,
      };
    },

    getSpotlightState: createStateGetter<SpotlightState>(
      'app.viewer.getSpotlightOverlay',
      () => appAny.viewer?.getSpotlightOverlay?.(),
      {
        enabled: false,
        shape: 'circle',
        x: 0.5,
        y: 0.5,
        width: 0.2,
        height: 0.2,
        dimAmount: 0.7,
        feather: 0.05,
      },
      resolveComponent,
    ),

    getHSLQualifierState: createStateGetter<HSLQualifierState>(
      'app.viewer.getHSLQualifier',
      () => appAny.viewer?.getHSLQualifier?.(),
      {
        enabled: false,
        hue: { center: 0, width: 30, softness: 20 },
        saturation: { center: 50, width: 100, softness: 10 },
        luminance: { center: 50, width: 100, softness: 10 },
        correction: { hueShift: 0, saturationScale: 1, luminanceScale: 1 },
        invert: false,
        mattePreview: false,
      },
      resolveComponent,
    ),

    getHistoryPanelState: (): HistoryPanelState => {
      const historyPanel = getControl('historyPanel');
      const panelState = historyPanel?.getState?.() ?? {};
      const historyManager = historyPanel?.historyManager;
      const historyState = historyManager?.getState?.() ?? {};
      return {
        visible: panelState.visible ?? false,
        entryCount: panelState.entryCount ?? 0,
        currentIndex: panelState.currentIndex ?? -1,
        canUndo: historyState.canUndo ?? false,
        canRedo: historyState.canRedo ?? false,
      };
    },

    getInfoPanelState: (): InfoPanelState => {
      const infoPanel = getControl('infoPanel');
      const session = resolveComponent('app.session', () => appAny.session);
      const source = session?.currentSource;
      const state = infoPanel?.getState?.() ?? {};
      const currentData = (infoPanel as any)?.currentData ?? {};
      return {
        enabled: state.enabled ?? false,
        position: state.position ?? 'top-left',
        filename: currentData.filename ?? source?.name ?? null,
        resolution: source?.width && source?.height ? `${source.width}x${source.height}` : null,
        currentFrame: session?.currentFrame ?? 0,
        totalFrames: source?.duration ?? 0,
        fps: session?.fps ?? 0,
        colorAtCursor: currentData.colorAtCursor ?? null,
      };
    },

    getTransformState: (): TransformState => {
      const transformControl = getControl('transformControl');
      const transform = transformControl?.getTransform?.() ?? {};
      return {
        rotation: transform.rotation ?? 0,
        flipH: transform.flipH ?? false,
        flipV: transform.flipV ?? false,
      };
    },

    getPaintState: (): PaintState => {
      const paintEngine = appAny.paintEngine;
      const session = resolveComponent('app.session', () => appAny.session);
      // Map 'none' tool to 'pan' for test interface consistency
      const tool = paintEngine?.tool ?? 'none';
      const toolMap: Record<string, 'pan' | 'pen' | 'eraser' | 'text' | 'rectangle' | 'ellipse' | 'line' | 'arrow'> = {
        none: 'pan',
        pen: 'pen',
        eraser: 'eraser',
        text: 'text',
        rectangle: 'rectangle',
        ellipse: 'ellipse',
        line: 'line',
        arrow: 'arrow',
      };
      // Convert RGBA color array to hex string
      const color = paintEngine?.color ?? [1, 0, 0, 1];
      const hexColor =
        '#' +
        Math.round(color[0] * 255)
          .toString(16)
          .padStart(2, '0') +
        Math.round(color[1] * 255)
          .toString(16)
          .padStart(2, '0') +
        Math.round(color[2] * 255)
          .toString(16)
          .padStart(2, '0');
      // Get brush type - 0 is Circle, 1 is Gaussian (from BrushType enum)
      const brush = paintEngine?.brush ?? 0;
      const brushTypeMap: Record<number, 'circle' | 'gaussian'> = { 0: 'circle', 1: 'gaussian' };
      // Check undo/redo stacks directly since there are no public methods
      const undoStack = paintEngine?.undoStack ?? [];
      const redoStack = paintEngine?.redoStack ?? [];
      // Get visible annotation count on current frame
      const currentFrame = session?.currentFrame ?? 0;
      const visibleAnnotations = paintEngine?.getAnnotationsForFrame?.(currentFrame) ?? [];

      return {
        currentTool: toolMap[tool] ?? 'pan',
        strokeColor: hexColor,
        strokeWidth: paintEngine?.width ?? 4,
        brushType: brushTypeMap[brush] ?? 'circle',
        ghostMode: paintEngine?.effects?.ghost ?? false,
        holdMode: paintEngine?.effects?.hold ?? false,
        ghostBefore: paintEngine?.effects?.ghostBefore ?? 3,
        ghostAfter: paintEngine?.effects?.ghostAfter ?? 3,
        annotatedFrames: Array.from(paintEngine?.getAnnotatedFrames?.() ?? []),
        visibleAnnotationCount: visibleAnnotations.length,
        canUndo: undoStack.length > 0,
        canRedo: redoStack.length > 0,
      };
    },

    getCacheIndicatorState: (): CacheIndicatorState => {
      const session = resolveComponent('app.session', () => appAny.session);
      const cacheIndicator = getControl('cacheIndicator');
      const state = cacheIndicator?.getState?.() ?? {};
      const isUsingMediabunny = session?.isUsingMediabunny?.() ?? false;
      return {
        visible: state.visible ?? false,
        cachedCount: state.cachedCount ?? 0,
        pendingCount: state.pendingCount ?? 0,
        totalFrames: state.totalFrames ?? 0,
        isUsingMediabunny,
      };
    },

    getThemeState: (): ThemeState => {
      const themeManager = getThemeManager();
      return {
        mode: themeManager.getMode(),
        resolvedTheme: themeManager.getResolvedTheme(),
      };
    },

    getMatteState: (): MatteState => {
      const viewer = resolveComponent('app.viewer', () => appAny.viewer);
      const matteOverlay = viewer?.getMatteOverlay?.();
      const settings = matteOverlay?.getSettings?.() ?? {};
      return {
        show: settings.show ?? false,
        aspect: settings.aspect ?? 1.78,
        opacity: settings.opacity ?? 0.66,
        heightVisible: settings.heightVisible ?? -1,
        centerPoint: settings.centerPoint ?? [0, 0],
      };
    },

    getSessionMetadataState: (): SessionMetadataState => {
      const session = resolveComponent('app.session', () => appAny.session);
      const metadata = session?.metadata ?? {};
      return {
        displayName: metadata.displayName ?? '',
        comment: metadata.comment ?? '',
        version: metadata.version ?? 2,
        origin: metadata.origin ?? 'openrv-web',
        frameIncrement: session?.frameIncrement ?? 1,
      };
    },

    getStackState: (): StackState => {
      const stackControl = getControl('stackControl');
      const layers = stackControl?.getLayers?.() ?? [];
      const activeLayer = stackControl?.getActiveLayer?.();
      return {
        layers: layers.map((l: any) => ({
          id: l.id ?? '',
          name: l.name ?? '',
          visible: l.visible ?? true,
          opacity: l.opacity ?? 1,
          blendMode: l.blendMode ?? 'normal',
          sourceIndex: l.sourceIndex ?? 0,
        })),
        activeLayerId: activeLayer?.id ?? null,
        layerCount: layers.length,
        isPanelOpen: (stackControl as any)?.isPanelOpen ?? false,
      };
    },

    getOCIOState: (): OCIOState => {
      const ocioControl = getControl('ocioControl');
      const state = ocioControl?.getState?.() ?? {};
      return {
        enabled: state.enabled ?? false,
        configName: state.configName ?? 'aces_1.2',
        inputColorSpace: state.inputColorSpace ?? 'Auto',
        detectedColorSpace: state.detectedColorSpace ?? null,
        workingColorSpace: state.workingColorSpace ?? 'ACEScg',
        display: state.display ?? 'sRGB',
        view: state.view ?? 'ACES 1.0 SDR-video',
        look: state.look ?? 'None',
        lookDirection: state.lookDirection ?? 'forward',
        panelVisible: (ocioControl as any)?.isExpanded ?? false,
      };
    },

    isUsingMediabunny: (): boolean => {
      const session = resolveComponent('app.session', () => appAny.session);
      return session?.isUsingMediabunny?.() ?? false;
    },

    getFullscreenState: (): FullscreenState => {
      const fullscreenManager = appAny.fullscreenManager;
      return {
        isFullscreen: fullscreenManager?.isFullscreen ?? false,
        isSupported: true,
      };
    },

    getPresentationState: createStateGetter<PresentationTestState>(
      'app.controls.presentationMode',
      () => getControl('presentationMode'),
      {
        enabled: false,
        cursorAutoHide: true,
        cursorHideDelay: 3000,
      },
      resolveComponent,
    ),

    getLuminanceVisState: createStateGetter<LuminanceVisTestState>(
      'app.viewer.getLuminanceVisualization',
      () => appAny.viewer?.getLuminanceVisualization?.(),
      {
        mode: 'off',
        falseColorPreset: 'standard',
        randomBandCount: 16,
        randomSeed: 42,
        contourLevels: 10,
        contourDesaturate: true,
        contourLineColor: [255, 255, 255],
        log2Min: -10,
        log2Max: 4,
      },
      resolveComponent,
    ),

    getNetworkSyncState: (): NetworkSyncState => {
      const networkControl = getControl('networkControl');
      const networkSyncManager = getControl('networkSyncManager');
      const controlState = networkControl?.getState?.() ?? {};
      return {
        connectionState: networkSyncManager?.connectionState ?? 'disconnected',
        roomCode: networkSyncManager?.roomInfo?.roomCode ?? null,
        userCount: networkSyncManager?.users?.length ?? 0,
        isHost: networkSyncManager?.isHost ?? false,
        isPanelOpen: controlState.isPanelOpen ?? false,
        syncPlayback: networkSyncManager?.syncSettings?.playback ?? true,
        syncView: networkSyncManager?.syncSettings?.view ?? true,
        syncColor: networkSyncManager?.syncSettings?.color ?? false,
        syncAnnotations: networkSyncManager?.syncSettings?.annotations ?? false,
        rtt: networkSyncManager?.rtt ?? 0,
      };
    },

    getCacheManagerState: async (): Promise<CacheManagerTestState> => {
      const cm = appAny.cacheManager;
      if (!cm) {
        return { initialized: false, entryCount: 0, totalSizeBytes: 0, maxSizeBytes: 0 };
      }
      try {
        const stats = await cm.getStats();
        return {
          initialized: true,
          entryCount: stats.entryCount,
          totalSizeBytes: stats.totalSizeBytes,
          maxSizeBytes: stats.maxSizeBytes,
        };
      } catch {
        return { initialized: false, entryCount: 0, totalSizeBytes: 0, maxSizeBytes: 0 };
      }
    },

    getPlaylistState: (): PlaylistTestState => {
      const pm = getControl('playlistManager');
      const pp = getControl('playlistPanel');
      const clips = pm?.getClips?.() ?? [];
      return {
        enabled: pm?.isEnabled?.() ?? false,
        clipCount: clips.length,
        loopMode: pm?.getLoopMode?.() ?? 'none',
        totalDuration: pm?.getTotalDuration?.() ?? 0,
        clips: clips.map((c: any) => ({
          id: c.id,
          sourceName: c.sourceName,
          sourceIndex: c.sourceIndex,
          inPoint: c.inPoint,
          outPoint: c.outPoint,
          duration: c.duration,
          globalStartFrame: c.globalStartFrame,
        })),
        panelVisible: pp?.isOpen?.() ?? false,
      };
    },

    getTransitionState: (): TransitionTestState => {
      const tm = getControl('transitionManager');
      const transitions = tm?.getTransitions?.() ?? [];
      return {
        transitions: transitions.map((t: any) => (t ? { type: t.type, durationFrames: t.durationFrames } : null)),
        totalOverlap: tm?.getTotalOverlap?.() ?? 0,
      };
    },

    getDiagnostics: (): TestHelperDiagnostics => ({
      strictMode,
      missingPaths: Array.from(missingPaths),
      errors: [...errors],
    }),

    clearDiagnostics: (): void => {
      missingPaths.clear();
      errors.length = 0;
    },

    setStrictMode: (enabled: boolean): void => {
      strictMode = enabled;
    },

    simulateFullscreenEnter: (): void => {
      const fullscreenManager = appAny.fullscreenManager;
      if (fullscreenManager) {
        // Simulate entering fullscreen by updating internal state and firing event
        fullscreenManager._isFullscreen = true;
        fullscreenManager.emit('fullscreenChanged', true);
      }
    },

    simulateFullscreenExit: (): void => {
      const fullscreenManager = appAny.fullscreenManager;
      if (fullscreenManager) {
        // Simulate exiting fullscreen by updating internal state and firing event
        fullscreenManager._isFullscreen = false;
        fullscreenManager.emit('fullscreenChanged', false);
      }
    },

    // Convenience setters used by E2E tests
    setTool: (tool: string): void => {
      const paintEngine = appAny.paintEngine;
      if (paintEngine) {
        paintEngine.tool = tool;
      }
    },

    setExposure: (value: number): boolean => {
      const colorControls = getControl('colorControls');
      if (!colorControls) return false;
      const viewer = appAny.viewer;
      const previousAdjustments = colorControls.getAdjustments();

      // Use the public setAdjustments API so internal state + UI sliders update.
      // This also emits 'adjustmentsChanged' which starts the wiring's 500ms
      // debounce timer, but we record our own history entry immediately below
      // so tests don't have to wait for the debounce.
      colorControls.setAdjustments({ exposure: value });

      // Record history immediately for test reliability.
      // The debounced wiring entry may also fire later but that won't break
      // anything -- it will just add a redundant entry at worst.
      const currentAdjustments = colorControls.getAdjustments();
      const historyManager = getGlobalHistoryManager();
      historyManager.recordAction(
        'Adjust exposure',
        'color',
        () => {
          colorControls.setAdjustments(previousAdjustments);
          if (viewer?.setColorAdjustments) {
            viewer.setColorAdjustments(previousAdjustments);
          }
        },
        () => {
          colorControls.setAdjustments(currentAdjustments);
          if (viewer?.setColorAdjustments) {
            viewer.setColorAdjustments(currentAdjustments);
          }
        },
      );
      return true;
    },

    setRotation: (degrees: number): void => {
      const transformControl = getControl('transformControl');
      if (!transformControl) return;
      const viewer = appAny.viewer;
      const previousTransform = { ...(transformControl.getTransform?.() ?? {}) };
      const current = transformControl.getTransform?.() ?? {};
      const newTransform = {
        ...current,
        rotation: degrees,
        scale: current.scale ?? { x: 1, y: 1 },
        translate: current.translate ?? { x: 0, y: 0 },
      };

      // setTransform updates internal state + UI but does NOT emit transformChanged,
      // so the wiring won't double-record history.
      transformControl.setTransform(newTransform);
      if (viewer?.setTransform) {
        viewer.setTransform(newTransform);
      }

      // Record history immediately for test reliability
      const historyManager = getGlobalHistoryManager();
      const applyTransform = (t: any) => {
        transformControl.setTransform(t);
        if (viewer?.setTransform) {
          viewer.setTransform(t);
        }
      };
      historyManager.recordAction(
        `Rotation to ${degrees}\u00B0`,
        'transform',
        () => applyTransform(previousTransform),
        () => applyTransform(newTransform),
      );
    },

    // A/B Compare convenience setters (used by multi-source-comparison E2E tests)
    setCurrentAB: (ab: 'A' | 'B'): void => {
      const session = resolveComponent('app.session', () => appAny.session);
      session?.setCurrentAB?.(ab);
    },

    // Wipe / Difference matte top-level convenience setters
    setWipeMode: (mode: string): void => {
      appAny.viewer?.setWipeMode?.(mode);
    },

    setWipePosition: (position: number): void => {
      appAny.viewer?.setWipePosition?.(position);
    },

    setDifferenceMatteEnabled: (enabled: boolean): void => {
      const compareControl = getControl('compareControl');
      if (compareControl?.setDifferenceMatteEnabled) {
        compareControl.setDifferenceMatteEnabled(enabled);
      } else {
        // Fallback: set state directly on the viewer
        const viewer = appAny.viewer;
        if (viewer?.setDifferenceMatteState) {
          const current = viewer.getDifferenceMatteState?.() ?? { enabled: false, gain: 1, heatmap: false };
          viewer.setDifferenceMatteState({ ...current, enabled });
        }
      }
    },

    // Undo/redo via global HistoryManager (top-level for direct access from tests)
    undo(): void {
      getGlobalHistoryManager().undo();
    },
    redo(): void {
      getGlobalHistoryManager().redo();
    },

    mutations: {
      // ── Viewer / Wipe ──
      setWipeMode(mode: string) {
        appAny.viewer?.setWipeMode?.(mode);
      },
      setWipePosition(position: number) {
        appAny.viewer?.setWipePosition?.(position);
      },
      getWipeLabels() {
        return appAny.viewer?.getWipeLabels?.() ?? { labelA: 'Original', labelB: 'Graded' };
      },
      setWipeLabels(labelA: string, labelB: string) {
        appAny.viewer?.setWipeLabels?.(labelA, labelB);
      },
      setViewerZoom(level: number) {
        appAny.viewer?.setZoom?.(level);
      },
      setViewerPan(x: number, y: number) {
        const viewer = appAny.viewer;
        if (viewer?.setPan) {
          viewer.setPan(x, y);
        }
      },

      // ── Spotlight ──
      setSpotlightPosition(x: number, y: number) {
        appAny.viewer?.getSpotlightOverlay?.()?.setPosition(x, y);
      },
      setSpotlightSize(width: number, height: number) {
        appAny.viewer?.getSpotlightOverlay?.()?.setSize(width, height);
      },
      setSpotlightShape(shape: 'circle' | 'rectangle') {
        appAny.viewer?.getSpotlightOverlay?.()?.setShape(shape);
      },
      setSpotlightDimAmount(amount: number) {
        appAny.viewer?.getSpotlightOverlay?.()?.setDimAmount(amount);
      },
      setSpotlightFeather(feather: number) {
        appAny.viewer?.getSpotlightOverlay?.()?.setFeather(feather);
      },

      // ── Zebra Stripes ──
      setZebraHighThreshold(value: number) {
        getControl('zebraControl')?.getZebraStripes?.()?.setHighThreshold(value);
      },
      setZebraLowThreshold(value: number) {
        getControl('zebraControl')?.getZebraStripes?.()?.setLowThreshold(value);
      },
      toggleZebraHigh() {
        getControl('zebraControl')?.getZebraStripes?.()?.toggleHigh?.();
      },
      toggleZebraLow() {
        getControl('zebraControl')?.getZebraStripes?.()?.toggleLow?.();
      },

      // ── Waveform ──
      cycleWaveformMode() {
        getControl('waveform')?.cycleMode();
      },
      setWaveformMode(mode: string) {
        getControl('waveform')?.setMode(mode);
      },
      setWaveformChannel(channel: string, enabled: boolean) {
        getControl('waveform')?.setChannel(channel, enabled);
      },
      getWaveformEnabledChannels() {
        return getControl('waveform')?.getEnabledChannels() ?? { r: true, g: true, b: true };
      },
      getWaveformIntensity() {
        return getControl('waveform')?.getIntensity() ?? 0.1;
      },
      setWaveformIntensity(value: number) {
        getControl('waveform')?.setIntensity(value);
      },
      hideWaveform() {
        getControl('waveform')?.hide();
      },

      // ── Vectorscope ──
      cycleVectorscopeZoom() {
        getControl('vectorscope')?.cycleZoom?.();
      },
      setVectorscopeZoom(level: number | string) {
        getControl('vectorscope')?.setZoom?.(level);
      },
      hideVectorscope() {
        getControl('vectorscope')?.hide?.();
      },

      // ── Safe Areas ──
      toggleSafeAreasTitleSafe() {
        getControl('safeAreasControl')?.getOverlay?.()?.toggleTitleSafe?.();
      },
      toggleSafeAreasActionSafe() {
        getControl('safeAreasControl')?.getOverlay?.()?.toggleActionSafe?.();
      },
      toggleSafeAreasCenterCrosshair() {
        getControl('safeAreasControl')?.getOverlay?.()?.toggleCenterCrosshair?.();
      },
      toggleSafeAreasRuleOfThirds() {
        getControl('safeAreasControl')?.getOverlay?.()?.toggleRuleOfThirds?.();
      },
      setSafeAreasAspectRatio(ratio: string | null) {
        getControl('safeAreasControl')?.getOverlay?.()?.setAspectRatio?.(ratio);
      },

      // ── Luminance Visualization ──
      setLuminanceVisMode(mode: string) {
        appAny.viewer?.getLuminanceVisualization?.()?.setMode(mode);
      },
      setLuminanceVisRandomBandCount(count: number) {
        appAny.viewer?.getLuminanceVisualization?.()?.setRandomBandCount(count);
      },
      setLuminanceVisContourLevels(levels: number) {
        appAny.viewer?.getLuminanceVisualization?.()?.setContourLevels(levels);
      },
      setLuminanceVisContourDesaturate(enabled: boolean) {
        appAny.viewer?.getLuminanceVisualization?.()?.setContourDesaturate(enabled);
      },

      // ── False Color ──
      setFalseColorPreset(preset: string) {
        appAny.viewer?.getFalseColor?.()?.setPreset?.(preset);
      },
      getFalseColorLUT() {
        const lut: Uint8Array | undefined = appAny.viewer?.getFalseColor?.()?.getColorLUT?.();
        return lut ? Array.from(lut.slice(0, 64)) : [];
      },

      // ── Matte Overlay ──
      enableMatteOverlay() {
        appAny.viewer?.getMatteOverlay?.()?.enable?.();
      },

      // ── Session ──
      emitSessionEvent(event: string, data: unknown) {
        const session = appAny.session;
        if (session && typeof session.emit === 'function') {
          session.emit(event, data);
        }
      },
      isSessionEventEmitter() {
        const session = appAny.session;
        return session != null && typeof session.on === 'function';
      },
      setInterpolationEnabled(enabled: boolean) {
        const session = appAny.session;
        if (session) {
          session.interpolationEnabled = enabled;
        }
      },
      getInterpolationEnabled() {
        return appAny.session?.interpolationEnabled ?? false;
      },
      getSubFramePosition() {
        return appAny.session?.subFramePosition ?? null;
      },
      getMarkerEndFrame(frame: number) {
        return appAny.session?.marks?.get(frame)?.endFrame;
      },
      getMarkerEndFrames() {
        const marks = appAny.session?.marks;
        if (!marks) return {};
        const result: Record<number, number | undefined> = {};
        for (const [frame, marker] of marks.entries()) {
          result[frame] = (marker as any).endFrame;
        }
        return result;
      },
      setMarker(frame: number, note: string, color: string) {
        appAny.session?.setMarker?.(frame, note, color);
      },
      setMarkerNote(frame: number, note: string) {
        appAny.session?.setMarkerNote?.(frame, note);
      },
      setMarkerColor(frame: number, color: string) {
        appAny.session?.setMarkerColor?.(frame, color);
      },

      // ── Matte Overlay ──
      toggleMatteOverlay() {
        appAny.viewer?.getMatteOverlay?.()?.toggle?.();
      },
      setMatteAspect(aspect: number) {
        appAny.viewer?.getMatteOverlay?.()?.setAspect?.(aspect);
      },
      setMatteOpacity(opacity: number) {
        appAny.viewer?.getMatteOverlay?.()?.setOpacity?.(opacity);
      },
      setMatteCenterPoint(x: number, y: number) {
        appAny.viewer?.getMatteOverlay?.()?.setCenterPoint?.(x, y);
      },
      getMatteSettings() {
        return appAny.viewer?.getMatteOverlay?.()?.getSettings?.() ?? {};
      },

      // ── Cache Manager ──
      getCacheManager() {
        return appAny.cacheManager ?? null;
      },
      async clearCache() {
        await appAny.cacheManager?.clearAll?.();
      },

      // ── Playlist / Transitions ──
      getTransitionManager() {
        return getControl('transitionManager') ?? null;
      },
      setTransition(gapIndex: number, type: string, durationFrames: number) {
        const tm = getControl('transitionManager');
        if (tm) {
          if (type === 'cut') {
            tm.setTransition(gapIndex, null);
          } else {
            tm.setTransition(gapIndex, { type, durationFrames });
          }
        }
      },
      clearTransitions() {
        const tm = getControl('transitionManager');
        tm?.clear?.();
      },

      // ── Stable component accessors ──
      getPaintEngine() {
        return appAny.paintEngine ?? null;
      },
      getPlaylistManager() {
        return getControl('playlistManager') ?? null;
      },
      getSession() {
        return appAny.session ?? null;
      },
      getHistoryManager() {
        return getControl('historyPanel')?.historyManager ?? getGlobalHistoryManager();
      },
      undo() {
        getGlobalHistoryManager().undo();
      },
      redo() {
        getGlobalHistoryManager().redo();
      },
      getLUTPipelinePanel() {
        return getControl('lutPipelinePanel') ?? null;
      },
      /**
       * Returns the last `u_inputTransfer` code bound during a render call,
       * or `null` if the WebGL renderer is not active. Used by E2E tests to
       * verify the MED-51 LUT output color space cascade resolves the
       * expected EOTF code at the GPU boundary.
       * @internal Test-only.
       */
      getRendererLastInputTransferCode(): number | null {
        const viewer = resolveComponent('app.viewer', () => appAny.viewer);
        const renderer = viewer?.getGLRenderer?.() ?? null;
        if (!renderer || typeof renderer.getLastInputTransferCodeForTest !== 'function') {
          return null;
        }
        return renderer.getLastInputTransferCodeForTest();
      },
      setSessionFrame(frame: number) {
        const session = appAny.session;
        if (session) {
          session.currentFrame = frame;
        }
      },
      getSessionSourceCount() {
        return appAny.session?.sources?.length ?? 0;
      },
      // ── Color Adjustments ──
      setColorAdjustments(adjustments: Partial<ColorAdjustments>) {
        getControl('colorControls')?.setAdjustments?.(adjustments);
      },
      resetColorAdjustments() {
        getControl('colorControls')?.reset?.();
      },
      // ── Deinterlace ──
      setDeinterlaceParams(params: Partial<DeinterlaceParams>) {
        getControl('deinterlaceControl')?.setParams?.(params);
      },
      resetDeinterlace() {
        getControl('deinterlaceControl')?.reset?.();
      },
      // ── Film Emulation ──
      setFilmEmulationParams(params: Partial<FilmEmulationParams>) {
        getControl('filmEmulationControl')?.setParams?.(params);
      },
      resetFilmEmulation() {
        getControl('filmEmulationControl')?.reset?.();
      },
    },
  };
}
