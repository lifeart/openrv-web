/**
 * Session State Types for Project Save/Load
 *
 * This module defines the serializable state interfaces for saving
 * and loading OpenRV Web projects (.orvproject files).
 */

import type { ColorAdjustments, ColorWheelsState } from '../../core/types/color';
import type { FilterSettings } from '../../core/types/filter';
import type { Transform2D, CropState } from '../../core/types/transform';
import type { BackgroundPatternState } from '../../core/types/background';
import type { CDLValues } from '../../color/CDL';
import type { LensDistortionParams } from '../../transform/LensDistortion';
import type { WipeState } from '../types/wipe';
import type { StackLayer } from '../../ui/components/StackControl';
import type { PARState } from '../../utils/media/PixelAspectRatio';
import type { NoiseReductionParams } from '../../filters/NoiseReduction';
import type { WatermarkState } from '../../ui/components/WatermarkOverlay';
import type { TimecodeOverlayState } from '../../ui/components/TimecodeOverlay';
import type { SafeAreasState } from '../../ui/components/SafeAreasOverlay';
import type { ClippingOverlayState } from '../../ui/components/ClippingOverlay';
import type { InfoStripOverlayState } from '../../ui/components/InfoStripOverlay';
import type { SpotlightState } from '../../ui/components/SpotlightOverlay';
import type { BugOverlayState } from '../../ui/components/BugOverlay';
import type { EXRWindowOverlayState } from '../../ui/components/EXRWindowOverlay';
import type { FPSIndicatorState } from '../../ui/components/FPSIndicator';
import type { Annotation, PaintEffects } from '../../paint/types';
import type { LoopMode, MediaType, PlaybackMode } from '../types/session';
import type { Marker } from './Session';
import type { SerializedRepresentation } from '../types/representation';
import type { PlaylistState } from './PlaylistManager';
import type { Note } from './NoteManager';
import type { VersionGroup } from './VersionManager';
import type { StatusEntry } from './StatusManager';
import type { SerializedGraph } from './SessionManagerTypes';
import type { RVEDLEntry } from '../../formats/RVEDLParser';
import type { ViewerLook } from './ViewerLook';
import type { OCIOProjectSettings } from '../../ui/components/OCIOStateManager';
import type { SerializableLUTPipelineState } from '../../color/pipeline/LUTPipelineState';

/** Schema version for migration support */
export const SESSION_STATE_VERSION = 2;

/** Reference to a media file */
export interface MediaReference {
  /** Relative path from project file, or absolute URL */
  path: string;
  /** Original filename */
  name: string;
  /** Media type */
  type: MediaType;
  /** Width in pixels */
  width: number;
  /** Height in pixels */
  height: number;
  /** Duration in frames */
  duration: number;
  /** Frames per second */
  fps: number;
  /** For sequences: pattern like "frame_####.exr" */
  sequencePattern?: string;
  /** For sequences: frame range */
  frameRange?: { start: number; end: number };
  /** True if original was a blob URL (requires user to reload file) */
  requiresReload?: boolean;
  /** OPFS cache key for fast reload */
  opfsCacheKey?: string;
  /** Serialized representations (omits runtime-only fields like sourceNode) */
  representations?: SerializedRepresentation[];
  /** Active representation ID */
  activeRepresentationId?: string;
  /** True if the image was loaded through the decoder-backed pipeline (FileSourceNode) */
  decoderBacked?: boolean;
  /** Stereo input format detected for this source (e.g. 'side-by-side', 'over-under', 'separate') */
  stereoInputFormat?: import('../../core/types/stereo').StereoInputFormat;
}

/** Playback state */
export interface PlaybackState {
  currentFrame: number;
  inPoint: number;
  outPoint: number;
  fps: number;
  loopMode: LoopMode;
  playbackMode?: PlaybackMode;
  volume: number;
  muted: boolean;
  marks: Marker[] | number[]; // Support both old format (number[]) and new format (Marker[])
  currentSourceIndex: number;
  /** A/B compare source A assignment (optional for backward compat) */
  sourceAIndex?: number;
  /** A/B compare source B assignment (-1 or omitted means unassigned) */
  sourceBIndex?: number;
  /** Active A/B side (optional for backward compat, defaults to 'A') */
  currentAB?: 'A' | 'B';
  /** Whether audio scrub is enabled (optional for backward compat, defaults to true) */
  audioScrubEnabled?: boolean;
}

/** Paint/annotation state (serializable version) */
export interface SerializedPaintState {
  nextId: number;
  show: boolean;
  /** Frame number -> annotations array */
  frames: Record<number, Annotation[]>;
  effects: PaintEffects;
}

/** View state (pan/zoom) */
export interface ViewState {
  zoom: number;
  panX: number;
  panY: number;
}

/** Complete session state */
export interface SessionState {
  /** Schema version for migration */
  version: number;
  /** Human-readable project name */
  name: string;
  /** Creation timestamp (ISO 8601) */
  createdAt: string;
  /** Last modified timestamp (ISO 8601) */
  modifiedAt: string;
  /** Media sources */
  media: MediaReference[];
  /** Playback configuration */
  playback: PlaybackState;
  /** Annotations */
  paint: SerializedPaintState;
  /** View configuration */
  view: ViewState;
  /** Color adjustments */
  color: ColorAdjustments;
  /** CDL grade */
  cdl: CDLValues;
  /** Filter effects */
  filters: FilterSettings;
  /** 2D transform */
  transform: Transform2D;
  /** Crop settings */
  crop: CropState;
  /** Lens distortion */
  lens: LensDistortionParams;
  /** Wipe comparison */
  wipe: WipeState;
  /** Layer stack */
  stack: StackLayer[];
  /** Noise reduction settings */
  noiseReduction?: NoiseReductionParams;
  /** Watermark overlay state */
  watermark?: WatermarkState;
  /** Timecode overlay state */
  timecodeOverlay?: TimecodeOverlayState;
  /** Safe areas overlay state */
  safeAreasOverlay?: SafeAreasState;
  /** Clipping overlay state */
  clippingOverlay?: ClippingOverlayState;
  /** Info strip overlay state */
  infoStripOverlay?: InfoStripOverlayState;
  /** Spotlight overlay state */
  spotlightOverlay?: SpotlightState;
  /** Bug overlay state */
  bugOverlay?: BugOverlayState;
  /** EXR window overlay state */
  exrWindowOverlay?: EXRWindowOverlayState;
  /** FPS indicator overlay state */
  fpsIndicatorOverlay?: FPSIndicatorState;
  /** Color wheels (lift/gamma/gain/master) state */
  colorWheels?: ColorWheelsState;
  /** LUT file path (not embedded) */
  lutPath?: string;
  /** LUT intensity blend */
  lutIntensity: number;
  /** Multi-stage LUT pipeline settings (binary LUT data omitted) */
  lutPipeline?: SerializableLUTPipelineState;
  /** Pixel Aspect Ratio correction (optional, defaults to disabled square pixels) */
  par?: PARState;
  /** Background pattern for alpha visualization (optional, defaults to black) */
  backgroundPattern?: BackgroundPatternState;
  /** OCIO config name, color spaces, view and look. A config from a file is only named. */
  ocio?: OCIOProjectSettings;
  /** Tone mapping, curves, stereo, comparison and effects (absent in older projects) */
  look?: Partial<ViewerLook>;
  /** Playlist state (optional) */
  playlist?: PlaylistState;
  /** Notes/comments (optional) */
  notes?: Note[];
  /** Version groups (optional) */
  versionGroups?: VersionGroup[];
  /** Shot statuses (optional) */
  statuses?: StatusEntry[];
  /** Node graph topology (optional, absent in legacy v1 projects) */
  graph?: SerializedGraph;
  /** EDL (Edit Decision List) entries (optional) */
  edlEntries?: RVEDLEntry[];
}

/** Default values for empty state */
export const DEFAULT_VIEW_STATE: ViewState = {
  zoom: 1,
  panX: 0,
  panY: 0,
};

export const DEFAULT_PLAYBACK_STATE: PlaybackState = {
  currentFrame: 1,
  inPoint: 1,
  outPoint: 1,
  fps: 24,
  loopMode: 'loop',
  playbackMode: 'realtime',
  volume: 0.7,
  muted: false,
  marks: [],
  currentSourceIndex: 0,
  sourceAIndex: 0,
  sourceBIndex: -1,
  currentAB: 'A',
  audioScrubEnabled: true,
};
