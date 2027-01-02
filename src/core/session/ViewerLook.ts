/**
 * The viewer settings that shape the picture and have no field of their own in a
 * project: tone mapping, curves, stereo, comparison and effects.
 *
 * Two settings stay out. The display profile belongs to the screen of this computer
 * and is kept in its preferences. An OCIO configuration refers to files that a project
 * does not hold.
 */

import type { Viewer } from '../../ui/components/Viewer';
import type { ChannelMode } from '../../ui/components/ChannelSelect';
import { DEFAULT_GAMUT_MAPPING_STATE, DEFAULT_TONE_MAPPING_STATE } from '../types/effects';
import type { GamutMappingState, ToneMappingState } from '../types/effects';
import { DEFAULT_STEREO_STATE, type StereoState } from '../types/stereo';
import { createDefaultCurvesData, type ColorCurvesData } from '../../color/ColorCurves';
import { DEFAULT_UNCROP_STATE, type UncropState } from '../../ui/components/CropControl';
import { DEFAULT_GHOST_FRAME_STATE, type GhostFrameState } from '../../ui/components/GhostFrameControl';
import { DEFAULT_DIFFERENCE_MATTE_STATE, type DifferenceMatteState } from '../../ui/components/DifferenceMatteControl';
import { DEFAULT_BLEND_MODE_STATE, type BlendModeState } from '../../ui/components/ComparisonManager';
import {
  DEFAULT_STEREO_ALIGN_MODE,
  DEFAULT_STEREO_EYE_TRANSFORM_STATE,
  type StereoAlignMode,
  type StereoEyeTransformState,
} from '../../stereo/StereoEyeTransform';
import { DEFAULT_DEINTERLACE_PARAMS, type DeinterlaceParams } from '../../filters/Deinterlace';
import { DEFAULT_FILM_EMULATION_PARAMS, type FilmEmulationParams } from '../../filters/FilmEmulation';
import { DEFAULT_STABILIZATION_PARAMS, type StabilizationParams } from '../../filters/StabilizeMotion';
import { DEFAULT_PERSPECTIVE_PARAMS, type PerspectiveCorrectionParams } from '../../transform/PerspectiveCorrection';

export interface ViewerLook {
  curves: ColorCurvesData;
  colorInversion: boolean;
  toneMapping: ToneMappingState;
  gamutMapping: GamutMappingState;
  channelMode: ChannelMode;
  stereo: StereoState;
  stereoEyeTransforms: StereoEyeTransformState;
  stereoAlignMode: StereoAlignMode;
  ghostFrames: GhostFrameState;
  differenceMatte: DifferenceMatteState;
  blendMode: BlendModeState;
  deinterlace: DeinterlaceParams;
  filmEmulation: FilmEmulationParams;
  perspective: PerspectiveCorrectionParams;
  stabilization: StabilizationParams;
  uncrop: UncropState;
}

export function createDefaultLook(): ViewerLook {
  return clone({
    curves: createDefaultCurvesData(),
    colorInversion: false,
    toneMapping: DEFAULT_TONE_MAPPING_STATE,
    gamutMapping: DEFAULT_GAMUT_MAPPING_STATE,
    channelMode: 'rgb',
    stereo: DEFAULT_STEREO_STATE,
    stereoEyeTransforms: DEFAULT_STEREO_EYE_TRANSFORM_STATE,
    stereoAlignMode: DEFAULT_STEREO_ALIGN_MODE,
    ghostFrames: DEFAULT_GHOST_FRAME_STATE,
    differenceMatte: DEFAULT_DIFFERENCE_MATTE_STATE,
    blendMode: DEFAULT_BLEND_MODE_STATE,
    deinterlace: DEFAULT_DEINTERLACE_PARAMS,
    filmEmulation: DEFAULT_FILM_EMULATION_PARAMS,
    perspective: DEFAULT_PERSPECTIVE_PARAMS,
    stabilization: DEFAULT_STABILIZATION_PARAMS,
    uncrop: DEFAULT_UNCROP_STATE,
  });
}

export function captureLook(viewer: Viewer): ViewerLook {
  // The flicker frame is a moment of the animation, not a setting
  const { flickerFrame: _flickerFrame, ...blendMode } = viewer.getBlendModeState();
  return clone({
    curves: viewer.getCurves(),
    colorInversion: viewer.getColorInversion(),
    toneMapping: viewer.getToneMappingState(),
    gamutMapping: viewer.getGamutMappingState(),
    channelMode: viewer.getChannelMode(),
    stereo: viewer.getStereoState(),
    stereoEyeTransforms: viewer.getStereoEyeTransforms(),
    stereoAlignMode: viewer.getStereoAlignMode(),
    ghostFrames: viewer.getGhostFrameState(),
    differenceMatte: viewer.getDifferenceMatteState(),
    blendMode,
    deinterlace: viewer.getDeinterlaceParams(),
    filmEmulation: viewer.getFilmEmulationParams(),
    perspective: viewer.getPerspectiveParams(),
    stabilization: viewer.getStabilizationParams(),
    uncrop: viewer.getUncropState(),
  });
}

/**
 * Set every setting of the look. What the project does not hold goes back to its
 * default, so nothing of the previous session stays (projects of older versions hold
 * no look at all).
 */
export function applyLook(viewer: Viewer, saved: unknown): void {
  const look = withDefaults(createDefaultLook(), saved);
  viewer.setCurves(look.curves);
  viewer.setColorInversion(look.colorInversion);
  viewer.setToneMappingState(look.toneMapping);
  viewer.setGamutMappingState(look.gamutMapping);
  viewer.setChannelMode(look.channelMode);
  viewer.setStereoState(look.stereo);
  viewer.setStereoEyeTransforms(look.stereoEyeTransforms);
  viewer.setStereoAlignMode(look.stereoAlignMode);
  viewer.setGhostFrameState(look.ghostFrames);
  viewer.setDifferenceMatteState(look.differenceMatte);
  viewer.setBlendModeState(look.blendMode);
  viewer.setDeinterlaceParams(look.deinterlace);
  viewer.setFilmEmulationParams(look.filmEmulation);
  viewer.setPerspectiveParams(look.perspective);
  viewer.setStabilizationParams(look.stabilization);
  viewer.setUncropState(look.uncrop);
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** `saved` on top of `defaults`, without the values that have another type than the default. */
function withDefaults<T>(defaults: T, saved: unknown): T {
  if (Array.isArray(defaults)) return Array.isArray(saved) ? (clone(saved) as T) : defaults;
  if (typeof defaults === 'object' && defaults !== null) {
    if (typeof saved !== 'object' || saved === null || Array.isArray(saved)) return defaults;
    const result: Record<string, unknown> = { ...clone(saved) };
    for (const [key, value] of Object.entries(defaults)) {
      result[key] = withDefaults(value, (saved as Record<string, unknown>)[key]);
    }
    return result as T;
  }
  return typeof saved === typeof defaults ? (saved as T) : defaults;
}
