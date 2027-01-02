/**
 * GTOGraphLoader - Reconstructs node graph from GTO/RV session files
 *
 * Parses RV session files using gto-js and creates the corresponding
 * node graph structure with proper connections.
 */

import type { GTODTO } from 'gto-js';
import { Graph } from '../graph/Graph';
import { NodeFactory } from '../../nodes/base/NodeFactory';
import type { Note } from './NoteManager';
import type { VersionGroup, VersionEntry } from './VersionManager';
import { VALID_STATUSES } from './StatusManager';
import type { StatusEntry, ShotStatus } from './StatusManager';
import type { IPNode } from '../../nodes/base/IPNode';
import type { DegradedModeInfo } from '../../composite/BlendModes';

import { Logger } from '../../utils/Logger';

const logger = new Logger('GTOGraphLoader');
/**
 * Information about a node that was skipped during graph construction
 */
export interface SkippedNodeInfo {
  name: string;
  protocol: string;
  mappedType: string | null;
  /**
   * - `unmapped_protocol`: RV node type we do not know
   * - `read_as_settings`: no graph node, but nothing is lost: the settings are
   *   read from the file directly, or the node only groups other nodes
   * - `no_effect`: not implemented, but left at its defaults, where it does nothing
   * - `unregistered_type`: known RV node type that is not implemented
   * - `creation_failed`: the node could not be built
   */
  reason: 'unmapped_protocol' | 'read_as_settings' | 'no_effect' | 'unregistered_type' | 'creation_failed';
}

/** Skipped nodes whose content is missing from the imported session. */
export function findLostNodes(skipped: SkippedNodeInfo[]): SkippedNodeInfo[] {
  return skipped.filter((s) => s.reason === 'unregistered_type' || s.reason === 'creation_failed');
}

/**
 * Parsed node information from GTO
 */
export interface GTONodeInfo {
  name: string;
  protocol: string;
  inputs: string[];
  properties: Record<string, unknown>;
}

/**
 * Result of parsing a GTO file
 */
export interface GTOParseResult {
  graph: Graph;
  nodes: Map<string, IPNode>;
  rootNode: IPNode | null;
  skippedNodes: SkippedNodeInfo[];
  degradedModes: DegradedModeInfo[];
  sessionInfo: {
    name: string;
    viewNode?: string;
    frame?: number;
    fps?: number;
    inPoint?: number;
    outPoint?: number;
    marks?: number[];
    /** Marker notes (parallel array to marks) */
    markerNotes?: string[];
    /** Marker colors (parallel array to marks) */
    markerColors?: string[];
    /** Marker end frames (parallel array to marks) */
    markerEndFrames?: number[];
    /** Real-time playback rate from GTO (0 means use fps) */
    realtime?: number;
    /** Frame increment for playback */
    inc?: number;
    /** Session file version */
    version?: number;
    /** Session display name */
    displayName?: string;
    /** Session comment/notes */
    comment?: string;
    /** Matte overlay settings */
    matte?: {
      show?: boolean;
      aspect?: number;
      opacity?: number;
      heightVisible?: number;
      centerPoint?: [number, number];
    };
    /** Paint effect settings */
    paintEffects?: {
      hold?: boolean;
      ghost?: boolean;
      ghostBefore?: number;
      ghostAfter?: number;
    };
    /** Clipboard state */
    clipboard?: number;
    /** Context in which session was created */
    creationContext?: number;
    /** Origin of the session */
    origin?: string;
    /** Contained node names (membership) */
    membershipContains?: string[];
    /** Notes/comments */
    notes?: Note[];
    /** Version groups */
    versionGroups?: VersionGroup[];
    /** Shot statuses */
    statuses?: StatusEntry[];
    /** Background color as RGBA float array (0-1 range) */
    bgColor?: [number, number, number, number];
    /** Whether audio scrub is enabled (defaults to true when not present) */
    audioScrubEnabled?: boolean;
  };
}

/**
 * Maps RV node protocols to our registered node types
 *
 * Note: most effect nodes (RVColor, RVTransform2D, etc.) have no graph node.
 * See PROTOCOLS_READ_AS_SETTINGS for those whose settings are imported anyway.
 */
const PROTOCOL_TO_NODE_TYPE: Record<string, string> = {
  // Source nodes
  RVFileSource: 'RVFileSource',
  RVImageSource: 'RVFileSource',
  RVMovieSource: 'RVVideoSource',
  RVSequenceSource: 'RVSequenceSource',
  RVMovieProc: 'RVMovieProc',

  // Group nodes (containers)
  RVSequenceGroup: 'RVSequenceGroup',
  RVStackGroup: 'RVStackGroup',
  RVSwitchGroup: 'RVSwitchGroup',
  RVLayoutGroup: 'RVLayoutGroup',
  RVFolderGroup: 'RVFolderGroup',
  RVRetimeGroup: 'RVRetimeGroup',

  // Effect nodes
  RVColor: 'RVColor',
  RVTransform2D: 'RVTransform2D',
  RVLensWarp: 'RVLensWarp',
  RVCDL: 'RVCDL',
  RVLinearize: 'RVLinearize',
  RVLookLUT: 'RVLookLUT',
  RVCacheLUT: 'RVCacheLUT',
  RVRetime: 'RVRetime',

  // View/Display nodes
  RVDisplayColor: 'RVDisplayColor',
  RVDisplayStereo: 'RVDisplayStereo',
  RVSourceStereo: 'RVSourceStereo',

  // Overlay/Utility nodes
  RVOverlay: 'RVOverlay',
  RVFormat: 'RVFormat',
  RVChannelMap: 'RVChannelMap',
  RVLayout: 'RVLayout',
  RVSwitch: 'RVSwitch',

  // View/Pipeline nodes
  RVViewGroup: 'RVViewGroup',
  RVDisplayGroup: 'RVDisplayGroup',
  RVViewPipelineGroup: 'RVViewPipelineGroup',
  RVSoundTrack: 'RVSoundTrack',
  Waveform: 'Waveform',

  // Color management nodes
  RVOCIO: 'RVOCIO',
  RVICCTransform: 'RVICCTransform',
  RVICCLinearizeTransform: 'RVICCLinearizeTransform',
  RVICCDisplayTransform: 'RVICCDisplayTransform',

  // Color processing nodes
  RVColorExposure: 'RVColorExposure',
  RVColorCurve: 'RVColorCurve',
  RVColorTemperature: 'RVColorTemperature',
  RVColorSaturation: 'RVColorSaturation',
  RVColorVibrance: 'RVColorVibrance',
  RVColorShadow: 'RVColorShadow',
  RVColorHighlight: 'RVColorHighlight',
  RVColorGrayScale: 'RVColorGrayScale',
  RVColorCDL: 'RVColorCDL',
  RVColorACESLogCDL: 'RVColorACESLogCDL',
  RVColorLinearToSRGB: 'RVColorLinearToSRGB',
  RVColorSRGBToLinear: 'RVColorSRGBToLinear',

  // Filter nodes
  RVFilterGaussian: 'RVFilterGaussian',
  RVUnsharpMask: 'RVUnsharpMask',
  RVNoiseReduction: 'RVNoiseReduction',
  RVClarity: 'RVClarity',

  // Utility nodes
  RVRotateCanvas: 'RVRotateCanvas',
  RVResize: 'RVResize',
  RVCache: 'RVCache',
  RVPrimaryConvert: 'RVPrimaryConvert',
  RVDispTransform2D: 'RVDispTransform2D',

  // Paint/Annotation nodes
  RVPaint: 'RVPaint',
};

/**
 * Node types that never become graph nodes although their content is imported.
 * GTOSettingsParser and AnnotationStore read them straight from the file, so
 * warning that they were skipped would be wrong. Groups hold no settings.
 */
const PROTOCOLS_READ_AS_SETTINGS: ReadonlySet<string> = new Set([
  'RVColor',
  'RVDisplayColor',
  'RVColorExposure',
  'RVColorSaturation',
  'RVColorVibrance',
  'RVColorShadow',
  'RVColorHighlight',
  'RVColorCDL',
  'RVColorACESLogCDL',
  'RVLinearize',
  'RVTransform2D',
  'RVLensWarp',
  'RVFormat',
  'RVChannelMap',
  'RVDisplayStereo',
  'RVNoiseReduction',
  'RVFilterGaussian',
  'RVUnsharpMask',
  'RVPaint',
  'Waveform',
  'RVViewGroup',
  'RVDisplayGroup',
  'RVViewPipelineGroup',
]);

function isAt(value: unknown, fallback: number): boolean {
  const values = Array.isArray(value) ? value.flat() : [value ?? fallback];
  return values.every((v) => v === fallback);
}

/**
 * RV writes these nodes into every session, most often at their defaults.
 * Each check tells whether the node does nothing, so that the import warning
 * names only the nodes whose absence changes the result.
 */
const HAS_NO_EFFECT: Record<string, (p: Record<string, unknown>) => boolean> = {
  RVCache: () => true,
  RVLookLUT: (p) => !(p.lookLutComponentActive ?? p.lookLutActive),
  RVCacheLUT: (p) => !(p.lookLutComponentActive ?? p.lookLutActive),
  RVRetime: (p) =>
    isAt(p.visualScale, 1) &&
    isAt(p.visualOffset, 0) &&
    isAt(p.audioScale, 1) &&
    isAt(p.audioOffset, 0) &&
    !p.warpActive &&
    !p.explicitActive,
  RVSourceStereo: (p) =>
    !p.sourceStereoSwap &&
    isAt(p.sourceStereoRelativeOffset, 0) &&
    isAt(p.sourceStereoRightOffset, 0) &&
    !p.rightEyeFlip &&
    !p.rightEyeFlop &&
    isAt(p.rightEyeRotate, 0) &&
    isAt(p.rightEyeTranslate, 0),
  RVOverlay: (p) =>
    p.overlayShow === false || !(p.matteShow || p.overlayRectangles || p.overlayTexts || p.overlayWindows),
  RVDispTransform2D: (p) =>
    p.dispTransformActive === false ||
    (isAt(p.dispTransformTranslate, 0) && isAt(p.dispTransformScale, 1) && isAt(p.dispTransformRotate, 0)),
  RVSoundTrack: (p) =>
    isAt(p.audioVolume, 1) &&
    isAt(p.audioBalance, 0) &&
    isAt(p.audioOffset, 0) &&
    isAt(p.audioInternalOffset, 0) &&
    !p.audioMute,
};

function skipReason(info: GTONodeInfo): SkippedNodeInfo['reason'] {
  if (PROTOCOLS_READ_AS_SETTINGS.has(info.protocol)) return 'read_as_settings';
  return HAS_NO_EFFECT[info.protocol]?.(info.properties) ? 'no_effect' : 'unregistered_type';
}

/**
 * Load node graph from an already-parsed GTODTO
 *
 * @param dto - Pre-parsed GTODTO object
 * @returns Parsed graph result with nodes and connections
 */
export function loadGTOGraph(dto: GTODTO, availableFiles?: Map<string, File[]>): GTOParseResult {
  try {
    return parseGTOToGraph(dto, availableFiles);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`Failed to construct node graph from GTO: ${message}`);
  }
}

/**
 * Parse GTODTO into a Graph
 */
function parseGTOToGraph(dto: GTODTO, availableFiles?: Map<string, File[]>): GTOParseResult {
  const graph = new Graph();
  const nodes = new Map<string, IPNode>();
  let rootNode: IPNode | null = null;

  // Session info
  const sessionInfo: GTOParseResult['sessionInfo'] = {
    name: 'Untitled Session',
  };

  // Parse RVSession first to get session-level info
  const sessions = dto.byProtocol('RVSession');
  if (sessions.length > 0) {
    const session = sessions.first();
    sessionInfo.name = session.name;

    // Get view node reference
    const sessionComp = session.component('session');
    if (sessionComp?.exists()) {
      const viewNode = sessionComp.property('viewNode').value() as string;
      if (viewNode) {
        sessionInfo.viewNode = viewNode;
      }

      const frame = sessionComp.property('frame').value() as number;
      const currentFrame = sessionComp.property('currentFrame').value() as number;
      if (typeof frame === 'number') {
        sessionInfo.frame = frame;
      } else if (typeof currentFrame === 'number') {
        sessionInfo.frame = currentFrame;
      }

      const region = sessionComp.property('region').value();
      const range = sessionComp.property('range').value();
      const resolveRange = (value: unknown): [number, number] | undefined => {
        if (!Array.isArray(value) || value.length === 0) {
          return undefined;
        }

        if (value.length >= 2) {
          const start = value[0];
          const end = value[1];
          if (typeof start === 'number' && typeof end === 'number') {
            return [start, end];
          }
          if (Array.isArray(start) && start.length >= 2) {
            const startValue = start[0];
            const endValue = start[1];
            if (typeof startValue === 'number' && typeof endValue === 'number') {
              return [startValue, endValue];
            }
          }
        }

        if (value.length === 1 && Array.isArray(value[0]) && value[0].length >= 2) {
          const startValue = value[0][0];
          const endValue = value[0][1];
          if (typeof startValue === 'number' && typeof endValue === 'number') {
            return [startValue, endValue];
          }
        }

        return undefined;
      };

      const resolvedRegion = resolveRange(region) ?? resolveRange(range);
      if (resolvedRegion) {
        sessionInfo.inPoint = resolvedRegion[0];
        sessionInfo.outPoint = resolvedRegion[1];
      }

      const marksValue = sessionComp.property('marks').value();
      if (Array.isArray(marksValue)) {
        const marks = marksValue.filter((value): value is number => typeof value === 'number');
        sessionInfo.marks = marks;
      }

      // Parse marker notes (parallel array to marks)
      const markerNotesValue = sessionComp.property('markerNotes').value();
      if (Array.isArray(markerNotesValue)) {
        const markerNotes = markerNotesValue.filter((value): value is string => typeof value === 'string');
        if (markerNotes.length > 0) {
          sessionInfo.markerNotes = markerNotes;
        }
      }

      // Parse marker colors (parallel array to marks)
      const markerColorsValue = sessionComp.property('markerColors').value();
      if (Array.isArray(markerColorsValue)) {
        const markerColors = markerColorsValue.filter((value): value is string => typeof value === 'string');
        if (markerColors.length > 0) {
          sessionInfo.markerColors = markerColors;
        }
      }

      // Parse marker end frames (parallel array to marks)
      const markerEndFramesValue = sessionComp.property('markerEndFrames').value();
      if (Array.isArray(markerEndFramesValue)) {
        const markerEndFrames = markerEndFramesValue.filter((value): value is number => typeof value === 'number');
        if (markerEndFrames.length > 0) {
          sessionInfo.markerEndFrames = markerEndFrames;
        }
      }

      // Prefer 'realtime' (actual playback fps) over 'fps' if both exist
      const fps = sessionComp.property('fps').value() as number;
      const realtime = sessionComp.property('realtime').value() as number;
      if (typeof realtime === 'number') {
        sessionInfo.realtime = realtime;
        if (realtime > 0) {
          sessionInfo.fps = realtime;
        } else if (typeof fps === 'number' && fps > 0) {
          sessionInfo.fps = fps;
        }
      } else if (typeof fps === 'number' && fps > 0) {
        sessionInfo.fps = fps;
      }

      // Frame increment
      const inc = sessionComp.property('inc').value() as number;
      if (typeof inc === 'number') {
        sessionInfo.inc = inc;
      }

      // Session version
      const version = sessionComp.property('version').value() as number;
      if (typeof version === 'number') {
        sessionInfo.version = version;
      }

      // Clipboard state
      const clipboard = sessionComp.property('clipboard').value() as number;
      if (typeof clipboard === 'number') {
        sessionInfo.clipboard = clipboard;
      }

      // Background color (float[4] RGBA)
      const bgColorValue = sessionComp.property('bgColor').value();
      if (Array.isArray(bgColorValue) && bgColorValue.length >= 4) {
        const r = bgColorValue[0];
        const g = bgColorValue[1];
        const b = bgColorValue[2];
        const a = bgColorValue[3];
        if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b) && Number.isFinite(a)) {
          sessionInfo.bgColor = [r, g, b, a];
        }
      }

      // Audio scrub enabled (int: 0 or 1, defaults to true when absent)
      const audioScrubEnabled = sessionComp.property('audioScrubEnabled').value() as number;
      if (typeof audioScrubEnabled === 'number') {
        sessionInfo.audioScrubEnabled = audioScrubEnabled !== 0;
      }
    }

    // Internal component (creation context)
    const internalComp = session.component('internal');
    if (internalComp?.exists()) {
      const creationContext = internalComp.property('creationContext').value() as number;
      if (typeof creationContext === 'number') {
        sessionInfo.creationContext = creationContext;
      }
    }

    // Node component (origin)
    const nodeComp = session.component('node');
    if (nodeComp?.exists()) {
      const origin = nodeComp.property('origin').value() as string;
      if (typeof origin === 'string' && origin.length > 0) {
        sessionInfo.origin = origin;
      }
    }

    // Membership component (contains)
    const membershipComp = session.component('membership');
    if (membershipComp?.exists()) {
      const contains = membershipComp.property('contains').value();
      if (Array.isArray(contains)) {
        sessionInfo.membershipContains = contains.filter((v): v is string => typeof v === 'string');
      }
    }

    // Root component (session name and comment)
    const rootComp = session.component('root');
    if (rootComp?.exists()) {
      const displayName = rootComp.property('name').value() as string;
      const comment = rootComp.property('comment').value() as string;

      if (typeof displayName === 'string' && displayName.length > 0) {
        sessionInfo.displayName = displayName;
      }
      if (typeof comment === 'string' && comment.length > 0) {
        sessionInfo.comment = comment;
      }
    }

    // Matte component (session-level matte settings)
    const matteComp = session.component('matte');
    if (matteComp?.exists()) {
      const show = matteComp.property('show').value() as number;
      const aspect = matteComp.property('aspect').value() as number;
      const opacity = matteComp.property('opacity').value() as number;
      const heightVisible = matteComp.property('heightVisible').value() as number;
      const centerPoint = matteComp.property('centerPoint').value() as number[];

      sessionInfo.matte = {};
      if (typeof show === 'number') sessionInfo.matte.show = show !== 0;
      if (typeof aspect === 'number') sessionInfo.matte.aspect = aspect;
      if (typeof opacity === 'number') sessionInfo.matte.opacity = opacity;
      if (typeof heightVisible === 'number') sessionInfo.matte.heightVisible = heightVisible;
      if (Array.isArray(centerPoint) && centerPoint.length >= 2) {
        sessionInfo.matte.centerPoint = [centerPoint[0] ?? 0.5, centerPoint[1] ?? 0.5];
      }
    }

    // PaintEffects component (session-level paint settings)
    const paintEffectsComp = session.component('paintEffects');
    if (paintEffectsComp?.exists()) {
      const hold = paintEffectsComp.property('hold').value() as number;
      const ghost = paintEffectsComp.property('ghost').value() as number;
      const ghostBefore = paintEffectsComp.property('ghostBefore').value() as number;
      const ghostAfter = paintEffectsComp.property('ghostAfter').value() as number;

      sessionInfo.paintEffects = {};
      if (typeof hold === 'number') sessionInfo.paintEffects.hold = hold !== 0;
      if (typeof ghost === 'number') sessionInfo.paintEffects.ghost = ghost !== 0;
      if (typeof ghostBefore === 'number') sessionInfo.paintEffects.ghostBefore = ghostBefore;
      if (typeof ghostAfter === 'number') sessionInfo.paintEffects.ghostAfter = ghostAfter;
    }

    // Notes component
    const notesComp = session.component('notes');
    if (notesComp?.exists()) {
      const totalNotes = notesComp.property('totalNotes').value() as number;
      if (typeof totalNotes === 'number' && totalNotes === 0) {
        sessionInfo.notes = [];
      } else if (typeof totalNotes === 'number' && totalNotes > 0) {
        const notes: Note[] = [];
        for (let i = 1; i <= totalNotes; i++) {
          const p = `note_${String(i).padStart(3, '0')}`;
          const id = notesComp.property(`${p}_id`).value() as string;
          const sourceIndex = notesComp.property(`${p}_sourceIndex`).value() as number;
          const frameStart = notesComp.property(`${p}_frameStart`).value() as number;
          const frameEnd = notesComp.property(`${p}_frameEnd`).value() as number;
          const text = notesComp.property(`${p}_text`).value() as string;
          const author = notesComp.property(`${p}_author`).value() as string;
          const createdAt = notesComp.property(`${p}_createdAt`).value() as string;
          const modifiedAt = notesComp.property(`${p}_modifiedAt`).value() as string;
          const status = notesComp.property(`${p}_status`).value() as string;
          const parentId = notesComp.property(`${p}_parentId`).value() as string;
          const color = notesComp.property(`${p}_color`).value() as string;

          if (typeof id === 'string' && id.length > 0) {
            notes.push({
              id,
              sourceIndex: typeof sourceIndex === 'number' ? sourceIndex : 0,
              frameStart: typeof frameStart === 'number' ? frameStart : 1,
              frameEnd: typeof frameEnd === 'number' ? frameEnd : 1,
              text: typeof text === 'string' ? text : '',
              author: typeof author === 'string' ? author : '',
              createdAt: typeof createdAt === 'string' ? createdAt : '',
              modifiedAt: typeof modifiedAt === 'string' ? modifiedAt : '',
              status: status === 'open' || status === 'resolved' || status === 'wontfix' ? status : 'open',
              parentId: typeof parentId === 'string' && parentId.length > 0 ? parentId : null,
              color: typeof color === 'string' ? color : '#fbbf24',
              priority: (() => {
                const val = notesComp.property(`${p}_priority`)?.value() as string | undefined;
                return val === 'low' || val === 'medium' || val === 'high' || val === 'critical' ? val : 'medium';
              })(),
              category: (() => {
                const val = notesComp.property(`${p}_category`)?.value() as string | undefined;
                return typeof val === 'string' ? val : '';
              })(),
              externalId: (() => {
                const val = notesComp.property(`${p}_externalId`)?.value() as string | undefined;
                return typeof val === 'string' && val.length > 0 ? val : null;
              })(),
            });
          }
        }
        sessionInfo.notes = notes;
      }
    }

    // Versions component
    const versionsComp = session.component('versions');
    if (versionsComp?.exists()) {
      const groupCount = versionsComp.property('groupCount').value() as number;
      if (typeof groupCount === 'number' && groupCount === 0) {
        sessionInfo.versionGroups = [];
      } else if (typeof groupCount === 'number' && groupCount > 0) {
        const versionGroups: VersionGroup[] = [];
        for (let g = 0; g < groupCount; g++) {
          const gp = `group_${String(g).padStart(3, '0')}`;
          const id = versionsComp.property(`${gp}_id`).value() as string;
          const shotName = versionsComp.property(`${gp}_shotName`).value() as string;
          const activeVersionIndex = versionsComp.property(`${gp}_activeVersionIndex`).value() as number;
          const versionCount = versionsComp.property(`${gp}_versionCount`).value() as number;

          if (typeof id === 'string' && id.length > 0 && typeof versionCount === 'number') {
            const versions: VersionEntry[] = [];
            for (let v = 1; v <= versionCount; v++) {
              const vp = `${gp}_v${String(v).padStart(3, '0')}`;
              const versionNumber = versionsComp.property(`${vp}_versionNumber`).value() as number;
              const sourceIndex = versionsComp.property(`${vp}_sourceIndex`).value() as number;
              const label = versionsComp.property(`${vp}_label`).value() as string;
              const addedAt = versionsComp.property(`${vp}_addedAt`).value() as string;

              if (typeof versionNumber === 'number') {
                versions.push({
                  versionNumber,
                  sourceIndex: typeof sourceIndex === 'number' ? sourceIndex : 0,
                  label: typeof label === 'string' ? label : `v${versionNumber}`,
                  addedAt: typeof addedAt === 'string' ? addedAt : '',
                });
              }
            }
            if (versions.length > 0) {
              versionGroups.push({
                id,
                shotName: typeof shotName === 'string' ? shotName : '',
                versions,
                activeVersionIndex:
                  typeof activeVersionIndex === 'number' &&
                  activeVersionIndex >= 0 &&
                  activeVersionIndex < versions.length
                    ? activeVersionIndex
                    : versions.length - 1,
              });
            }
          }
        }
        if (versionGroups.length > 0) {
          sessionInfo.versionGroups = versionGroups;
        }
      }
    }
  }

  // Collect all objects and their connections
  const nodeInfos = new Map<string, GTONodeInfo>();
  const allObjects = dto.objects();

  // Parse connection objects for graph topology (fallback when mode.inputs is absent)
  // connections object has protocol 'connection' with:
  //   evaluation.lhs[] / evaluation.rhs[] - parallel arrays: lhs[i] feeds into rhs[i]
  //   top.nodes[] - root evaluation nodes
  const connectionEdges: Array<{ lhs: string; rhs: string }> = [];
  let connectionTopNodes: string[] = [];

  for (const obj of allObjects) {
    if (obj.protocol === 'connection') {
      const evalComp = obj.component('evaluation');
      if (evalComp?.exists()) {
        const lhs = evalComp.property('lhs').value();
        const rhs = evalComp.property('rhs').value();

        if (Array.isArray(lhs) && Array.isArray(rhs)) {
          if (lhs.length !== rhs.length) {
            logger.warn(
              `connections object has mismatched lhs/rhs lengths: ${lhs.length} vs ${rhs.length}, using minimum`,
            );
          }
          const len = Math.min(lhs.length, rhs.length);
          for (let i = 0; i < len; i++) {
            const l = lhs[i];
            const r = rhs[i];
            if (typeof l === 'string' && typeof r === 'string') {
              connectionEdges.push({ lhs: l, rhs: r });
            }
          }
        } else {
          logger.warn('connections object has malformed evaluation: missing or invalid lhs/rhs arrays');
        }
      }

      const topComp = obj.component('top');
      if (topComp?.exists()) {
        const topNodes = topComp.property('nodes').value();
        if (Array.isArray(topNodes)) {
          connectionTopNodes = topNodes.filter((v): v is string => typeof v === 'string');
        }
      }
    }
  }

  // Track RVSourceGroup containers and their child source nodes
  // In desktop OpenRV, source groups (e.g., 'sourceGroup000000') contain
  // source nodes (e.g., 'sourceGroup000000_source'). The connections object
  // references the group name, not the source node directly.
  const sourceGroupChildren = new Map<string, string[]>();
  const parsedStatuses: StatusEntry[] = [];
  let hasSourceGroups = false;
  for (const obj of allObjects) {
    if (obj.protocol === 'RVSourceGroup') {
      hasSourceGroups = true;
      // Find child source nodes by naming convention: <groupName>_source
      const groupName = obj.name;
      const children: string[] = [];
      for (const child of allObjects) {
        if (
          child.name.startsWith(groupName + '_') &&
          (child.protocol === 'RVFileSource' ||
            child.protocol === 'RVImageSource' ||
            child.protocol === 'RVMovieSource' ||
            child.protocol === 'RVMovieProc')
        ) {
          children.push(child.name);
        }
      }
      if (children.length > 0) {
        sourceGroupChildren.set(groupName, children);
      }

      // Parse review component for shot status
      const reviewComp = obj.component('review');
      if (reviewComp?.exists()) {
        const statusMatch = groupName.match(/sourceGroup(\d+)/);
        if (statusMatch) {
          const sourceIndex = parseInt(statusMatch[1]!, 10);
          const status = reviewComp.property('status').value() as string;
          const setBy = reviewComp.property('setBy').value() as string;
          const setAt = reviewComp.property('setAt').value() as string;

          if (typeof status === 'string' && (VALID_STATUSES as readonly string[]).includes(status)) {
            parsedStatuses.push({
              sourceIndex,
              status: status as ShotStatus,
              setBy: typeof setBy === 'string' ? setBy : '',
              setAt: typeof setAt === 'string' ? setAt : '',
            });
          }
        }
      }
    }
  }
  if (hasSourceGroups) {
    sessionInfo.statuses = parsedStatuses;
  }

  // Build a map from rhs -> lhs[] for connection-based inputs (fallback)
  // Resolve source group names to their child source nodes
  const connectionInputsMap = new Map<string, string[]>();
  for (const edge of connectionEdges) {
    if (!connectionInputsMap.has(edge.rhs)) {
      connectionInputsMap.set(edge.rhs, []);
    }
    const inputs = connectionInputsMap.get(edge.rhs)!;

    // If lhs is a source group, resolve to its child source nodes
    const children = sourceGroupChildren.get(edge.lhs);
    if (children) {
      inputs.push(...children);
    } else {
      inputs.push(edge.lhs);
    }
  }

  for (const obj of allObjects) {
    const protocol = obj.protocol;
    const name = obj.name;

    // Skip non-node objects
    if (!protocol || protocol === 'RVSession' || protocol === 'connection') continue;

    const nodeInfo: GTONodeInfo = {
      name,
      protocol,
      inputs: [],
      properties: {},
    };

    // Parse inputs from group component
    const groupComp = obj.component('group');
    if (groupComp?.exists()) {
      const uiName = groupComp.property('ui_name').value() as string;
      if (uiName) {
        nodeInfo.properties.ui_name = uiName;
      }
    }

    // Parse inputs from mode component (common in group nodes)
    const modeComp = obj.component('mode');
    if (modeComp?.exists()) {
      const inputs = modeComp.property('inputs').value();
      if (Array.isArray(inputs)) {
        nodeInfo.inputs = inputs.filter((i): i is string => typeof i === 'string');
      }
    }

    // Parse source-specific properties
    if (protocol === 'RVFileSource' || protocol === 'RVImageSource' || protocol === 'RVMovieSource') {
      const mediaComp = obj.component('media');
      if (mediaComp?.exists()) {
        const movie = mediaComp.property('movie').value() as string;
        if (movie) {
          nodeInfo.properties.url = movie;

          // If we have available files (user selected), check for name match
          if (availableFiles && availableFiles.size > 0) {
            // Extract basename from movie path (e.g., /path/to/video.mp4 -> video.mp4)
            const basename = movie.split(/[/\\]/).pop();

            if (basename && availableFiles.has(basename)) {
              // Found a match! Use the blob URL for loading
              const files = availableFiles.get(basename)!;
              const file = files[0]!;
              const blobUrl = URL.createObjectURL(file);

              nodeInfo.properties.url = blobUrl;
              nodeInfo.properties.originalUrl = movie; // Store original path for preservation
              nodeInfo.properties.file = file; // Store file for mediabunny initialization

              console.log(`Matched GTO file "${movie}" to local file "${file.name}"`);
            }
          }
        }
      }

      const proxyComp = obj.component('proxy');
      if (proxyComp?.exists()) {
        const sizeValue = proxyComp.property('size').value();
        const size = Array.isArray(sizeValue) ? (Array.isArray(sizeValue[0]) ? sizeValue[0] : sizeValue) : null;
        if (Array.isArray(size) && size.length >= 2) {
          nodeInfo.properties.width = size[0];
          nodeInfo.properties.height = size[1];
        }

        // Additional proxy properties
        const proxyPath = proxyComp.property('path').value() as string;
        const proxyScale = proxyComp.property('scale').value() as number;
        const depth = proxyComp.property('depth').value() as number;
        const channels = proxyComp.property('channels').value() as number;
        const floatingPoint = proxyComp.property('floatingPoint').value() as number;
        const scanline = proxyComp.property('scanline').value() as number;
        const planar = proxyComp.property('planar').value() as number;

        if (typeof proxyPath === 'string') nodeInfo.properties.proxyPath = proxyPath;
        if (typeof proxyScale === 'number') nodeInfo.properties.proxyScale = proxyScale;
        if (typeof depth === 'number') nodeInfo.properties.proxyDepth = depth;
        if (typeof channels === 'number') nodeInfo.properties.proxyChannels = channels;
        if (typeof floatingPoint === 'number') nodeInfo.properties.proxyFloatingPoint = floatingPoint !== 0;
        if (typeof scanline === 'number') nodeInfo.properties.proxyScanline = scanline !== 0;
        if (typeof planar === 'number') nodeInfo.properties.proxyPlanar = planar !== 0;
      }

      // Parse group component (audio/playback settings)
      const groupComp = obj.component('group');
      if (groupComp?.exists()) {
        const fps = groupComp.property('fps').value() as number;
        const volume = groupComp.property('volume').value() as number;
        const audioOffset = groupComp.property('audioOffset').value() as number;
        const balance = groupComp.property('balance').value() as number;
        const crossover = groupComp.property('crossover').value() as number;
        const noMovieAudio = groupComp.property('noMovieAudio').value() as number;
        const rangeOffset = groupComp.property('rangeOffset').value() as number;
        const rangeStart = groupComp.property('rangeStart').value() as number;

        if (typeof fps === 'number') nodeInfo.properties.sourceFps = fps;
        if (typeof volume === 'number') nodeInfo.properties.sourceVolume = volume;
        if (typeof audioOffset === 'number') nodeInfo.properties.sourceAudioOffset = audioOffset;
        if (typeof balance === 'number') nodeInfo.properties.sourceBalance = balance;
        if (typeof crossover === 'number') nodeInfo.properties.sourceCrossover = crossover;
        if (typeof noMovieAudio === 'number') nodeInfo.properties.sourceNoMovieAudio = noMovieAudio !== 0;
        if (typeof rangeOffset === 'number') nodeInfo.properties.sourceRangeOffset = rangeOffset;
        if (typeof rangeStart === 'number') nodeInfo.properties.sourceRangeStart = rangeStart;
      }

      // Parse cut component (in/out points)
      const cutComp = obj.component('cut');
      if (cutComp?.exists()) {
        const cutIn = cutComp.property('in').value() as number;
        const cutOut = cutComp.property('out').value() as number;

        if (typeof cutIn === 'number') nodeInfo.properties.sourceCutIn = cutIn;
        if (typeof cutOut === 'number') nodeInfo.properties.sourceCutOut = cutOut;
      }

      // Parse request component (EXR options)
      const requestComp = obj.component('request');
      if (requestComp?.exists()) {
        const readAllChannels = requestComp.property('readAllChannels').value() as number;
        if (typeof readAllChannels === 'number') nodeInfo.properties.sourceReadAllChannels = readAllChannels !== 0;
      }

      // Parse image component (RVImageSource specific)
      if (protocol === 'RVImageSource') {
        const imageComp = obj.component('image');
        if (imageComp?.exists()) {
          const width = imageComp.property('width').value() as number;
          const height = imageComp.property('height').value() as number;
          const uncropWidth = imageComp.property('uncropWidth').value() as number;
          const uncropHeight = imageComp.property('uncropHeight').value() as number;
          const uncropX = imageComp.property('uncropX').value() as number;
          const uncropY = imageComp.property('uncropY').value() as number;
          const pixelAspect = imageComp.property('pixelAspect').value() as number;
          const fps = imageComp.property('fps').value() as number;
          const start = imageComp.property('start').value() as number;
          const end = imageComp.property('end').value() as number;
          const inc = imageComp.property('inc').value() as number;
          const encoding = imageComp.property('encoding').value() as string;
          const channels = imageComp.property('channels').value() as string;
          const bitsPerChannel = imageComp.property('bitsPerChannel').value() as number;
          const isFloat = imageComp.property('float').value() as number;

          if (typeof width === 'number') nodeInfo.properties.imageWidth = width;
          if (typeof height === 'number') nodeInfo.properties.imageHeight = height;
          if (typeof uncropWidth === 'number') nodeInfo.properties.imageUncropWidth = uncropWidth;
          if (typeof uncropHeight === 'number') nodeInfo.properties.imageUncropHeight = uncropHeight;
          if (typeof uncropX === 'number') nodeInfo.properties.imageUncropX = uncropX;
          if (typeof uncropY === 'number') nodeInfo.properties.imageUncropY = uncropY;
          if (typeof pixelAspect === 'number') nodeInfo.properties.imagePixelAspect = pixelAspect;
          if (typeof fps === 'number') nodeInfo.properties.imageFps = fps;
          if (typeof start === 'number') nodeInfo.properties.imageStart = start;
          if (typeof end === 'number') nodeInfo.properties.imageEnd = end;
          if (typeof inc === 'number') nodeInfo.properties.imageInc = inc;
          if (typeof encoding === 'string') nodeInfo.properties.imageEncoding = encoding;
          if (typeof channels === 'string') nodeInfo.properties.imageChannels = channels;
          if (typeof bitsPerChannel === 'number') nodeInfo.properties.imageBitsPerChannel = bitsPerChannel;
          if (typeof isFloat === 'number') nodeInfo.properties.imageIsFloat = isFloat !== 0;
        }
      }
    }

    // Parse procedural source (movieproc) properties
    if (protocol === 'RVMovieProc') {
      const movieComp = obj.component('movie');
      if (movieComp?.exists()) {
        const url = movieComp.property('url').value() as string;
        if (typeof url === 'string' && url.endsWith('.movieproc')) {
          nodeInfo.properties.movieProcUrl = url;
        }
      }
    }

    // Parse color properties
    if (protocol === 'RVColor') {
      const colorComp = obj.component('color');
      if (colorComp?.exists()) {
        const exposure = colorComp.property('exposure').value() as number | number[];
        const gamma = colorComp.property('gamma').value() as number | number[];
        const saturation = colorComp.property('saturation').value() as number;
        const offset = colorComp.property('offset').value() as number | number[];
        const contrast = colorComp.property('contrast').value() as number | number[];
        const scale = colorComp.property('scale').value() as number[];
        const invert = colorComp.property('invert').value() as number;
        const lut = colorComp.property('lut').value() as string;
        const normalize = colorComp.property('normalize').value() as number;
        const hue = colorComp.property('hue').value() as number;
        const active = colorComp.property('active').value() as number;
        const unpremult = colorComp.property('unpremult').value() as number;

        if (exposure !== undefined) nodeInfo.properties.exposure = exposure;
        if (gamma !== undefined) nodeInfo.properties.gamma = gamma;
        if (typeof saturation === 'number') nodeInfo.properties.saturation = saturation;
        if (offset !== undefined) nodeInfo.properties.offset = offset;
        if (contrast !== undefined) nodeInfo.properties.contrast = contrast;
        if (Array.isArray(scale)) nodeInfo.properties.colorScale = scale;
        if (typeof invert === 'number') nodeInfo.properties.invert = invert !== 0;
        if (typeof lut === 'string') nodeInfo.properties.colorLut = lut;
        if (typeof normalize === 'number') nodeInfo.properties.normalize = normalize !== 0;
        if (typeof hue === 'number') nodeInfo.properties.hue = hue;
        if (typeof active === 'number') nodeInfo.properties.colorActive = active !== 0;
        if (typeof unpremult === 'number') nodeInfo.properties.unpremult = unpremult !== 0;
      }

      // Parse CDL component in RVColor
      const cdlComp = obj.component('CDL');
      if (cdlComp?.exists()) {
        const cdlActive = cdlComp.property('active').value() as number;
        const colorspace = cdlComp.property('colorspace').value() as string;
        const slope = cdlComp.property('slope').value() as number[];
        const cdlOffset = cdlComp.property('offset').value() as number[];
        const power = cdlComp.property('power').value() as number[];
        const cdlSaturation = cdlComp.property('saturation').value() as number;
        const noClamp = cdlComp.property('noClamp').value() as number;

        if (typeof cdlActive === 'number') nodeInfo.properties.cdlActive = cdlActive !== 0;
        if (typeof colorspace === 'string') nodeInfo.properties.cdlColorspace = colorspace;
        if (Array.isArray(slope)) nodeInfo.properties.slope = slope;
        if (Array.isArray(cdlOffset)) nodeInfo.properties.cdlOffset = cdlOffset;
        if (Array.isArray(power)) nodeInfo.properties.power = power;
        if (typeof cdlSaturation === 'number') nodeInfo.properties.cdlSaturation = cdlSaturation;
        if (typeof noClamp === 'number') nodeInfo.properties.cdlNoClamp = noClamp !== 0;
      }

      // Parse luminanceLUT component
      const lumLutComp = obj.component('luminanceLUT');
      if (lumLutComp?.exists()) {
        const lumLutActive = lumLutComp.property('active').value() as number;
        const lumLut = lumLutComp.property('lut').value() as number[];
        const lumMax = lumLutComp.property('max').value() as number;
        const lumSize = lumLutComp.property('size').value() as number;
        const lumName = lumLutComp.property('name').value() as string;

        if (typeof lumLutActive === 'number') nodeInfo.properties.luminanceLutActive = lumLutActive !== 0;
        if (Array.isArray(lumLut)) nodeInfo.properties.luminanceLut = lumLut;
        if (typeof lumMax === 'number') nodeInfo.properties.luminanceLutMax = lumMax;
        if (typeof lumSize === 'number') nodeInfo.properties.luminanceLutSize = lumSize;
        if (typeof lumName === 'string') nodeInfo.properties.luminanceLutName = lumName;
      }

      // Parse matrix:output component (output channel matrix)
      const matrixOutputComp = obj.component('matrix:output');
      if (matrixOutputComp?.exists()) {
        const rgbaMatrix = matrixOutputComp.property('RGBA').value() as number[][] | number[];
        if (Array.isArray(rgbaMatrix)) {
          nodeInfo.properties.outputMatrix = rgbaMatrix;
        }
      }
    }

    // Parse CDL properties
    if (protocol === 'RVCDL') {
      const cdlComp = obj.component('CDL');
      if (cdlComp?.exists()) {
        const slope = cdlComp.property('slope').value() as number[];
        const offset = cdlComp.property('offset').value() as number[];
        const power = cdlComp.property('power').value() as number[];
        const saturation = cdlComp.property('saturation').value() as number;

        if (Array.isArray(slope)) nodeInfo.properties.slope = slope;
        if (Array.isArray(offset)) nodeInfo.properties.cdlOffset = offset;
        if (Array.isArray(power)) nodeInfo.properties.power = power;
        if (typeof saturation === 'number') nodeInfo.properties.cdlSaturation = saturation;
      }
    }

    // Parse transform properties
    if (protocol === 'RVTransform2D') {
      const transformComp = obj.component('transform');
      if (transformComp?.exists()) {
        const rotate = transformComp.property('rotate').value() as number;
        const flip = transformComp.property('flip').value() as boolean;
        const flop = transformComp.property('flop').value() as boolean;
        const scale = transformComp.property('scale').value() as number[];
        const translate = transformComp.property('translate').value() as number[];

        if (typeof rotate === 'number') nodeInfo.properties.rotate = rotate;
        if (typeof flip === 'boolean') nodeInfo.properties.flip = flip;
        if (typeof flop === 'boolean') nodeInfo.properties.flop = flop;
        if (Array.isArray(scale)) nodeInfo.properties.scale = scale;
        if (Array.isArray(translate)) nodeInfo.properties.translate = translate;
      }

      // Parse visibleBox component (visible/crop region)
      const visibleBoxComp = obj.component('visibleBox');
      if (visibleBoxComp?.exists()) {
        const active = visibleBoxComp.property('active').value() as number;
        const minX = visibleBoxComp.property('minX').value() as number;
        const minY = visibleBoxComp.property('minY').value() as number;
        const maxX = visibleBoxComp.property('maxX').value() as number;
        const maxY = visibleBoxComp.property('maxY').value() as number;

        if (typeof active === 'number') nodeInfo.properties.visibleBoxActive = active !== 0;
        if (typeof minX === 'number') nodeInfo.properties.visibleBoxMinX = minX;
        if (typeof minY === 'number') nodeInfo.properties.visibleBoxMinY = minY;
        if (typeof maxX === 'number') nodeInfo.properties.visibleBoxMaxX = maxX;
        if (typeof maxY === 'number') nodeInfo.properties.visibleBoxMaxY = maxY;
      }

      // Parse stencil component (masking data + visibleBox for wipes)
      const stencilComp = obj.component('stencil');
      if (stencilComp?.exists()) {
        const active = stencilComp.property('active').value() as number;
        const inverted = stencilComp.property('inverted').value() as number;
        const aspect = stencilComp.property('aspect').value() as number;
        const softEdge = stencilComp.property('softEdge').value() as number;
        const ratio = stencilComp.property('ratio').value() as number;

        if (typeof active === 'number') nodeInfo.properties.stencilActive = active !== 0;
        if (typeof inverted === 'number') nodeInfo.properties.stencilInverted = inverted !== 0;
        if (typeof aspect === 'number') nodeInfo.properties.stencilAspect = aspect;
        if (typeof softEdge === 'number') nodeInfo.properties.stencilSoftEdge = softEdge;
        if (typeof ratio === 'number') nodeInfo.properties.stencilRatio = ratio;

        // Parse stencil.visibleBox: float[4] = [xMin, xMax, yMin, yMax]
        // This is the OpenRV native format for wipe stencil boxes on RVTransform2D nodes.
        const visibleBoxProp = stencilComp.property('visibleBox').value();
        if (Array.isArray(visibleBoxProp) && visibleBoxProp.length >= 4) {
          nodeInfo.properties.stencilVisibleBox = [
            visibleBoxProp[0] as number,
            visibleBoxProp[1] as number,
            visibleBoxProp[2] as number,
            visibleBoxProp[3] as number,
          ];
        }
      }
    }

    // Parse lens warp properties
    if (protocol === 'RVLensWarp') {
      // Parse node component for active state
      const nodeComp = obj.component('node');
      if (nodeComp?.exists()) {
        const active = nodeComp.property('active').value() as number;
        if (typeof active === 'number') nodeInfo.properties.lensWarpActive = active !== 0;
      }

      const warpComp = obj.component('warp');
      if (warpComp?.exists()) {
        // Radial distortion coefficients
        const k1 = warpComp.property('k1').value() as number;
        const k2 = warpComp.property('k2').value() as number;
        const k3 = warpComp.property('k3').value() as number;
        // Tangential distortion
        const p1 = warpComp.property('p1').value() as number;
        const p2 = warpComp.property('p2').value() as number;
        // Distortion model
        const model = warpComp.property('model').value() as string;
        // Distortion scale
        const d = warpComp.property('d').value() as number;
        // Center point
        const center = warpComp.property('center').value() as number[];
        const offset = warpComp.property('offset').value() as number[];
        // Pixel aspect ratio
        const pixelAspectRatio = warpComp.property('pixelAspectRatio').value() as number;
        // Focal length
        const fx = warpComp.property('fx').value() as number;
        const fy = warpComp.property('fy').value() as number;
        // Crop ratios
        const cropRatioX = warpComp.property('cropRatioX').value() as number;
        const cropRatioY = warpComp.property('cropRatioY').value() as number;

        if (typeof k1 === 'number') nodeInfo.properties.k1 = k1;
        if (typeof k2 === 'number') nodeInfo.properties.k2 = k2;
        if (typeof k3 === 'number') nodeInfo.properties.k3 = k3;
        if (typeof p1 === 'number') nodeInfo.properties.p1 = p1;
        if (typeof p2 === 'number') nodeInfo.properties.p2 = p2;
        if (typeof model === 'string') nodeInfo.properties.lensModel = model;
        if (typeof d === 'number') nodeInfo.properties.distortionScale = d;
        if (Array.isArray(center) && center.length >= 2) {
          nodeInfo.properties.centerX = center[0]! - 0.5;
          nodeInfo.properties.centerY = center[1]! - 0.5;
        }
        if (Array.isArray(offset) && offset.length >= 2) {
          nodeInfo.properties.offsetX = offset[0];
          nodeInfo.properties.offsetY = offset[1];
        }
        if (typeof pixelAspectRatio === 'number') nodeInfo.properties.pixelAspectRatio = pixelAspectRatio;
        if (typeof fx === 'number') nodeInfo.properties.fx = fx;
        if (typeof fy === 'number') nodeInfo.properties.fy = fy;
        if (typeof cropRatioX === 'number') nodeInfo.properties.cropRatioX = cropRatioX;
        if (typeof cropRatioY === 'number') nodeInfo.properties.cropRatioY = cropRatioY;

        // 3DE4 anamorphic properties
        const squeeze = warpComp.property('squeeze').value() as number;
        const squeezeX = warpComp.property('squeezeX').value() as number;
        const squeezeY = warpComp.property('squeezeY').value() as number;
        const anamorphicRotation = warpComp.property('anamorphicRotation').value() as number;
        const lensRotation = warpComp.property('lensRotation').value() as number;

        // 3DE4 polynomial coefficients (cx/cy pairs)
        const cx02 = warpComp.property('cx02').value() as number;
        const cy02 = warpComp.property('cy02').value() as number;
        const cx22 = warpComp.property('cx22').value() as number;
        const cy22 = warpComp.property('cy22').value() as number;
        const cx04 = warpComp.property('cx04').value() as number;
        const cy04 = warpComp.property('cy04').value() as number;
        const cx24 = warpComp.property('cx24').value() as number;
        const cy24 = warpComp.property('cy24').value() as number;
        const cx44 = warpComp.property('cx44').value() as number;
        const cy44 = warpComp.property('cy44').value() as number;

        if (typeof squeeze === 'number') nodeInfo.properties.squeeze = squeeze;
        if (typeof squeezeX === 'number') nodeInfo.properties.squeezeX = squeezeX;
        if (typeof squeezeY === 'number') nodeInfo.properties.squeezeY = squeezeY;
        if (typeof anamorphicRotation === 'number') nodeInfo.properties.anamorphicRotation = anamorphicRotation;
        if (typeof lensRotation === 'number') nodeInfo.properties.lensRotation = lensRotation;
        if (typeof cx02 === 'number') nodeInfo.properties.cx02 = cx02;
        if (typeof cy02 === 'number') nodeInfo.properties.cy02 = cy02;
        if (typeof cx22 === 'number') nodeInfo.properties.cx22 = cx22;
        if (typeof cy22 === 'number') nodeInfo.properties.cy22 = cy22;
        if (typeof cx04 === 'number') nodeInfo.properties.cx04 = cx04;
        if (typeof cy04 === 'number') nodeInfo.properties.cy04 = cy04;
        if (typeof cx24 === 'number') nodeInfo.properties.cx24 = cx24;
        if (typeof cy24 === 'number') nodeInfo.properties.cy24 = cy24;
        if (typeof cx44 === 'number') nodeInfo.properties.cx44 = cx44;
        if (typeof cy44 === 'number') nodeInfo.properties.cy44 = cy44;
      }
    }

    // Parse linearize properties
    if (protocol === 'RVLinearize') {
      // Parse node component (active state)
      const nodeComp = obj.component('node');
      if (nodeComp?.exists()) {
        const active = nodeComp.property('active').value() as number;
        if (typeof active === 'number') nodeInfo.properties.linearizeActive = active !== 0;
      }

      // Parse color component (transfer functions)
      const colorComp = obj.component('color');
      if (colorComp?.exists()) {
        const colorActive = colorComp.property('active').value() as number;
        const lut = colorComp.property('lut').value() as string;
        const alphaType = colorComp.property('alphaType').value() as number;
        const logtype = colorComp.property('logtype').value() as number;
        const yuv = colorComp.property('YUV').value() as number;
        const invert = colorComp.property('invert').value() as number;
        const sRGB2linear = colorComp.property('sRGB2linear').value() as number;
        const rec709ToLinear = colorComp.property('Rec709ToLinear').value() as number;
        const fileGamma = colorComp.property('fileGamma').value() as number;
        const ignoreChromaticities = colorComp.property('ignoreChromaticities').value() as number;

        if (typeof colorActive === 'number') nodeInfo.properties.linearizeColorActive = colorActive !== 0;
        if (typeof lut === 'string') nodeInfo.properties.linearizeLut = lut;
        if (typeof alphaType === 'number') nodeInfo.properties.alphaType = alphaType;
        if (typeof logtype === 'number') nodeInfo.properties.logtype = logtype;
        if (typeof yuv === 'number') nodeInfo.properties.yuv = yuv !== 0;
        if (typeof invert === 'number') nodeInfo.properties.linearizeInvert = invert !== 0;
        if (typeof sRGB2linear === 'number') nodeInfo.properties.sRGB2linear = sRGB2linear !== 0;
        if (typeof rec709ToLinear === 'number') nodeInfo.properties.rec709ToLinear = rec709ToLinear !== 0;
        if (typeof fileGamma === 'number') nodeInfo.properties.fileGamma = fileGamma;
        if (typeof ignoreChromaticities === 'number') {
          nodeInfo.properties.ignoreChromaticities = ignoreChromaticities !== 0;
        }
      }

      // Parse cineon component
      const cineonComp = obj.component('cineon');
      if (cineonComp?.exists()) {
        const whiteCodeValue = cineonComp.property('whiteCodeValue').value() as number;
        const blackCodeValue = cineonComp.property('blackCodeValue').value() as number;
        const breakPointValue = cineonComp.property('breakPointValue').value() as number;

        if (typeof whiteCodeValue === 'number') nodeInfo.properties.cineonWhiteCode = whiteCodeValue;
        if (typeof blackCodeValue === 'number') nodeInfo.properties.cineonBlackCode = blackCodeValue;
        if (typeof breakPointValue === 'number') nodeInfo.properties.cineonBreakPoint = breakPointValue;
      }

      // Parse LUT component
      const lutComp = obj.component('lut');
      if (lutComp?.exists()) {
        const lutActive = lutComp.property('active').value() as number;
        const lutFile = lutComp.property('file').value() as string;
        const lutName = lutComp.property('name').value() as string;
        const lutType = lutComp.property('type').value() as string;
        const lutScale = lutComp.property('scale').value() as number;
        const lutOffset = lutComp.property('offset').value() as number;
        const lutSize = lutComp.property('size').value() as number[];
        const inMatrix = lutComp.property('inMatrix').value() as number[][];
        const outMatrix = lutComp.property('outMatrix').value() as number[][];

        if (typeof lutActive === 'number') nodeInfo.properties.lutActive = lutActive !== 0;
        if (typeof lutFile === 'string') nodeInfo.properties.lutFile = lutFile;
        if (typeof lutName === 'string') nodeInfo.properties.lutName = lutName;
        if (typeof lutType === 'string') nodeInfo.properties.lutType = lutType;
        if (typeof lutScale === 'number') nodeInfo.properties.lutScale = lutScale;
        if (typeof lutOffset === 'number') nodeInfo.properties.lutOffset = lutOffset;
        if (Array.isArray(lutSize)) nodeInfo.properties.lutSize = lutSize;
        if (Array.isArray(inMatrix)) nodeInfo.properties.lutInMatrix = inMatrix;
        if (Array.isArray(outMatrix)) nodeInfo.properties.lutOutMatrix = outMatrix;
      }

      // Parse CDL component in RVLinearize
      const cdlComp = obj.component('CDL');
      if (cdlComp?.exists()) {
        const cdlActive = cdlComp.property('active').value() as number;
        const slope = cdlComp.property('slope').value() as number[];
        const cdlOffset = cdlComp.property('offset').value() as number[];
        const power = cdlComp.property('power').value() as number[];
        const cdlSaturation = cdlComp.property('saturation').value() as number;
        const noClamp = cdlComp.property('noClamp').value() as number;

        if (typeof cdlActive === 'number') nodeInfo.properties.linearizeCdlActive = cdlActive !== 0;
        if (Array.isArray(slope)) nodeInfo.properties.linearizeCdlSlope = slope;
        if (Array.isArray(cdlOffset)) nodeInfo.properties.linearizeCdlOffset = cdlOffset;
        if (Array.isArray(power)) nodeInfo.properties.linearizeCdlPower = power;
        if (typeof cdlSaturation === 'number') nodeInfo.properties.linearizeCdlSaturation = cdlSaturation;
        if (typeof noClamp === 'number') nodeInfo.properties.linearizeCdlNoClamp = noClamp !== 0;
      }
    }

    // Parse LookLUT/CacheLUT properties
    if (protocol === 'RVLookLUT' || protocol === 'RVCacheLUT') {
      // Parse node component (active state)
      const nodeComp = obj.component('node');
      if (nodeComp?.exists()) {
        const active = nodeComp.property('active').value() as number;
        if (typeof active === 'number') nodeInfo.properties.lookLutActive = active !== 0;
      }

      // Parse LUT component
      const lutComp = obj.component('lut');
      if (lutComp?.exists()) {
        const lutActive = lutComp.property('active').value() as number;
        const lutFile = lutComp.property('file').value() as string;
        const lutName = lutComp.property('name').value() as string;
        const lutType = lutComp.property('type').value() as string;
        const lutScale = lutComp.property('scale').value() as number;
        const lutOffset = lutComp.property('offset').value() as number;
        const lutSize = lutComp.property('size').value() as number[];
        const conditioningGamma = lutComp.property('conditioningGamma').value() as number;
        const preLUTSize = lutComp.property('preLUTSize').value() as number;
        const inMatrix = lutComp.property('inMatrix').value() as number[][];
        const outMatrix = lutComp.property('outMatrix').value() as number[][];

        if (typeof lutActive === 'number') nodeInfo.properties.lookLutComponentActive = lutActive !== 0;
        if (typeof lutFile === 'string') nodeInfo.properties.lookLutFile = lutFile;
        if (typeof lutName === 'string') nodeInfo.properties.lookLutName = lutName;
        if (typeof lutType === 'string') nodeInfo.properties.lookLutType = lutType;
        if (typeof lutScale === 'number') nodeInfo.properties.lookLutScale = lutScale;
        if (typeof lutOffset === 'number') nodeInfo.properties.lookLutOffset = lutOffset;
        if (Array.isArray(lutSize)) nodeInfo.properties.lookLutSize = lutSize;
        if (typeof conditioningGamma === 'number') nodeInfo.properties.lookLutConditioningGamma = conditioningGamma;
        if (typeof preLUTSize === 'number') nodeInfo.properties.lookLutPreLUTSize = preLUTSize;
        if (Array.isArray(inMatrix)) nodeInfo.properties.lookLutInMatrix = inMatrix;
        if (Array.isArray(outMatrix)) nodeInfo.properties.lookLutOutMatrix = outMatrix;
      }

      // Parse output component (compiled LUT data)
      const outputComp = obj.component('lut:output');
      if (outputComp?.exists()) {
        const outputSize = outputComp.property('size').value() as number;
        const outputType = outputComp.property('type').value() as string;
        const outputLut = outputComp.property('lut').value() as number[];
        const outputPrelut = outputComp.property('prelut').value() as number[];

        if (typeof outputSize === 'number') nodeInfo.properties.lookLutOutputSize = outputSize;
        if (typeof outputType === 'string') nodeInfo.properties.lookLutOutputType = outputType;
        if (Array.isArray(outputLut)) nodeInfo.properties.lookLutOutputData = outputLut;
        if (Array.isArray(outputPrelut)) nodeInfo.properties.lookLutOutputPrelut = outputPrelut;
      }
    }

    // Parse retime properties
    if (protocol === 'RVRetime') {
      // Parse visual component (video time scaling)
      const visualComp = obj.component('visual');
      if (visualComp?.exists()) {
        const visualScale = visualComp.property('scale').value() as number;
        const visualOffset = visualComp.property('offset').value() as number;

        if (typeof visualScale === 'number') nodeInfo.properties.visualScale = visualScale;
        if (typeof visualOffset === 'number') nodeInfo.properties.visualOffset = visualOffset;
      }

      // Parse audio component (audio time scaling)
      const audioComp = obj.component('audio');
      if (audioComp?.exists()) {
        const audioScale = audioComp.property('scale').value() as number;
        const audioOffset = audioComp.property('offset').value() as number;

        if (typeof audioScale === 'number') nodeInfo.properties.audioScale = audioScale;
        if (typeof audioOffset === 'number') nodeInfo.properties.audioOffset = audioOffset;
      }

      // Parse output component
      const outputComp = obj.component('output');
      if (outputComp?.exists()) {
        const outputFps = outputComp.property('fps').value() as number;

        if (typeof outputFps === 'number') nodeInfo.properties.retimeOutputFps = outputFps;
      }

      // Parse warp component (variable speed)
      const warpComp = obj.component('warp');
      if (warpComp?.exists()) {
        const warpActive = warpComp.property('active').value() as number;
        const warpStyle = warpComp.property('style').value() as number;
        const keyFrames = warpComp.property('keyFrames').value() as number[];
        const keyRates = warpComp.property('keyRates').value() as number[];

        if (typeof warpActive === 'number') nodeInfo.properties.warpActive = warpActive !== 0;
        if (typeof warpStyle === 'number') nodeInfo.properties.warpStyle = warpStyle;
        if (Array.isArray(keyFrames)) nodeInfo.properties.warpKeyFrames = keyFrames;
        if (Array.isArray(keyRates)) nodeInfo.properties.warpKeyRates = keyRates;
      }

      // Parse explicit component (explicit frame mapping)
      const explicitComp = obj.component('explicit');
      if (explicitComp?.exists()) {
        const explicitActive = explicitComp.property('active').value() as number;
        const firstOutputFrame = explicitComp.property('firstOutputFrame').value() as number;
        const inputFrames = explicitComp.property('inputFrames').value() as number[];

        if (typeof explicitActive === 'number') nodeInfo.properties.explicitActive = explicitActive !== 0;
        if (typeof firstOutputFrame === 'number') nodeInfo.properties.explicitFirstOutputFrame = firstOutputFrame;
        if (Array.isArray(inputFrames)) nodeInfo.properties.explicitInputFrames = inputFrames;
      }
    }

    // Parse RVPaint properties
    if (protocol === 'RVPaint') {
      // Parse paint component (frame filters)
      const paintComp = obj.component('paint');
      if (paintComp?.exists()) {
        const exclude = paintComp.property('exclude').value() as number[];
        const include = paintComp.property('include').value() as number[];
        const nextId = paintComp.property('nextId').value() as number;
        const show = paintComp.property('show').value() as number;

        if (Array.isArray(exclude)) nodeInfo.properties.paintExclude = exclude;
        if (Array.isArray(include)) nodeInfo.properties.paintInclude = include;
        if (typeof nextId === 'number') nodeInfo.properties.paintNextId = nextId;
        if (typeof show === 'number') nodeInfo.properties.paintShow = show !== 0;
      }

      // Parse node component (active state)
      const nodeComp = obj.component('node');
      if (nodeComp?.exists()) {
        const active = nodeComp.property('active').value() as number;
        if (typeof active === 'number') nodeInfo.properties.paintActive = active !== 0;
      }
    }

    // Parse stack/wipe properties
    if (protocol === 'RVStackGroup') {
      const stackComp = obj.component('stack');
      if (stackComp?.exists()) {
        const composite = stackComp.property('composite').value() as string;
        const mode = stackComp.property('mode').value() as string;

        if (composite) nodeInfo.properties.composite = composite;
        if (mode) nodeInfo.properties.mode = mode;
      }

      const wipeComp = obj.component('wipe');
      if (wipeComp?.exists()) {
        const x = wipeComp.property('x').value() as number;
        const y = wipeComp.property('y').value() as number;
        if (typeof x === 'number') nodeInfo.properties.wipeX = x;
        if (typeof y === 'number') nodeInfo.properties.wipeY = y;
        // wipeAngle is parsed from GTO but no longer stored as a node property
      }

      // Parse per-layer composite settings
      const compositeComp = obj.component('composite');
      if (compositeComp?.exists()) {
        const types = compositeComp.property('type').value() as string[];
        if (Array.isArray(types)) {
          nodeInfo.properties.layerBlendModes = types;
        }
      }

      // Parse per-layer opacities and visibility from layerOutput component
      const layerOutputComp = obj.component('layerOutput');
      if (layerOutputComp?.exists()) {
        const opacities = layerOutputComp.property('opacity').value() as number[];
        if (Array.isArray(opacities)) {
          nodeInfo.properties.layerOpacities = opacities;
        }
        const visible = layerOutputComp.property('visible').value() as number[];
        if (Array.isArray(visible)) {
          nodeInfo.properties.layerVisible = visible.map((v) => v !== 0);
        }
      }

      // Parse output component for audio/range settings
      const outputComp = obj.component('output');
      if (outputComp?.exists()) {
        const chosenAudio = outputComp.property('chosenAudioInput').value() as number;
        if (typeof chosenAudio === 'number') {
          nodeInfo.properties.chosenAudioInput = chosenAudio;
        }
        const policy = outputComp.property('outOfRangePolicy').value() as string;
        if (policy) {
          nodeInfo.properties.outOfRangePolicy = policy;
        }
      }

      // Parse mode settings
      const modeComp = obj.component('mode');
      if (modeComp?.exists()) {
        const alignStart = modeComp.property('alignStartFrames').value() as boolean;
        const strictRanges = modeComp.property('strictFrameRanges').value() as boolean;
        if (typeof alignStart === 'boolean') {
          nodeInfo.properties.alignStartFrames = alignStart;
        }
        if (typeof strictRanges === 'boolean') {
          nodeInfo.properties.strictFrameRanges = strictRanges;
        }
      }
    }

    // Parse RVSequenceGroup EDL properties
    if (protocol === 'RVSequenceGroup') {
      const edlComp = obj.component('edl');
      if (edlComp?.exists()) {
        const frames = edlComp.property('frame').value() as number[];
        const sources = edlComp.property('source').value() as number[];
        const inPoints = edlComp.property('in').value() as number[];
        const outPoints = edlComp.property('out').value() as number[];

        if (Array.isArray(frames)) nodeInfo.properties.edlFrames = frames;
        if (Array.isArray(sources)) nodeInfo.properties.edlSources = sources;
        if (Array.isArray(inPoints)) nodeInfo.properties.edlIn = inPoints;
        if (Array.isArray(outPoints)) nodeInfo.properties.edlOut = outPoints;
      }

      // Parse sequence output settings
      const outputComp = obj.component('output');
      if (outputComp?.exists()) {
        const autoSize = outputComp.property('autoSize').value() as boolean;
        if (typeof autoSize === 'boolean') {
          nodeInfo.properties.autoSize = autoSize;
        }
      }

      // Parse sequence mode settings
      const modeComp = obj.component('mode');
      if (modeComp?.exists()) {
        const autoEDL = modeComp.property('autoEDL').value() as boolean;
        const useCutInfo = modeComp.property('useCutInfo').value() as boolean;
        if (typeof autoEDL === 'boolean') {
          nodeInfo.properties.autoEDL = autoEDL;
        }
        if (typeof useCutInfo === 'boolean') {
          nodeInfo.properties.useCutInfo = useCutInfo;
        }
      }
    }

    // Parse switch properties
    if (protocol === 'RVSwitchGroup') {
      const switchComp = obj.component('output');
      if (switchComp?.exists()) {
        const index = switchComp.property('index').value() as number;
        if (typeof index === 'number') {
          nodeInfo.properties.outputIndex = index;
        }
      }
    }

    // Parse display color properties
    if (protocol === 'RVDisplayColor') {
      const colorComp = obj.component('color');
      if (colorComp?.exists()) {
        const active = colorComp.property('active').value() as number;
        const channelOrder = colorComp.property('channelOrder').value() as string;
        const channelFlood = colorComp.property('channelFlood').value() as number;
        const premult = colorComp.property('premult').value() as number;
        const gamma = colorComp.property('gamma').value() as number;
        const sRGB = colorComp.property('sRGB').value() as number;
        const Rec709 = colorComp.property('Rec709').value() as number;
        const brightness = colorComp.property('brightness').value() as number;
        const outOfRange = colorComp.property('outOfRange').value() as number;
        const dither = colorComp.property('dither').value() as number;
        const ditherLast = colorComp.property('ditherLast').value() as number;
        const overrideColorspace = colorComp.property('overrideColorspace').value() as string;

        if (typeof active === 'number') nodeInfo.properties.displayColorActive = active !== 0;
        if (typeof channelOrder === 'string') nodeInfo.properties.channelOrder = channelOrder;
        if (typeof channelFlood === 'number') nodeInfo.properties.channelFlood = channelFlood;
        if (typeof premult === 'number') nodeInfo.properties.premult = premult !== 0;
        if (typeof gamma === 'number') nodeInfo.properties.displayGamma = gamma;
        if (typeof sRGB === 'number') nodeInfo.properties.sRGB = sRGB !== 0;
        if (typeof Rec709 === 'number') nodeInfo.properties.Rec709 = Rec709 !== 0;
        if (typeof brightness === 'number') nodeInfo.properties.displayBrightness = brightness;
        if (typeof outOfRange === 'number') nodeInfo.properties.outOfRange = outOfRange;
        if (typeof dither === 'number') nodeInfo.properties.dither = dither;
        if (typeof ditherLast === 'number') nodeInfo.properties.ditherLast = ditherLast !== 0;
        if (typeof overrideColorspace === 'string') nodeInfo.properties.overrideColorspace = overrideColorspace;
      }

      // Parse chromaticities component
      const chromComp = obj.component('chromaticities');
      if (chromComp?.exists()) {
        const chromActive = chromComp.property('active').value() as number;
        const adoptedNeutral = chromComp.property('adoptedNeutral').value() as number;
        const white = chromComp.property('white').value() as number[];
        const red = chromComp.property('red').value() as number[];
        const green = chromComp.property('green').value() as number[];
        const blue = chromComp.property('blue').value() as number[];
        const neutral = chromComp.property('neutral').value() as number[];

        if (typeof chromActive === 'number') nodeInfo.properties.chromaticitiesActive = chromActive !== 0;
        if (typeof adoptedNeutral === 'number') nodeInfo.properties.adoptedNeutral = adoptedNeutral !== 0;
        if (Array.isArray(white)) nodeInfo.properties.chromaticitiesWhite = white;
        if (Array.isArray(red)) nodeInfo.properties.chromaticitiesRed = red;
        if (Array.isArray(green)) nodeInfo.properties.chromaticitiesGreen = green;
        if (Array.isArray(blue)) nodeInfo.properties.chromaticitiesBlue = blue;
        if (Array.isArray(neutral)) nodeInfo.properties.chromaticitiesNeutral = neutral;
      }
    }

    // Parse display stereo properties
    if (protocol === 'RVDisplayStereo') {
      const stereoComp = obj.component('stereo');
      if (stereoComp?.exists()) {
        const stereoType = stereoComp.property('type').value() as string;
        const swap = stereoComp.property('swap').value() as number;
        const relativeOffset = stereoComp.property('relativeOffset').value() as number;
        const rightOffset = stereoComp.property('rightOffset').value() as number[];

        if (typeof stereoType === 'string') nodeInfo.properties.stereoType = stereoType;
        if (typeof swap === 'number') nodeInfo.properties.stereoSwap = swap !== 0;
        if (typeof relativeOffset === 'number') nodeInfo.properties.stereoRelativeOffset = relativeOffset;
        if (Array.isArray(rightOffset)) nodeInfo.properties.stereoRightOffset = rightOffset;
      }
    }

    // Parse source stereo properties (per-source stereo configuration)
    if (protocol === 'RVSourceStereo') {
      const stereoComp = obj.component('stereo');
      if (stereoComp?.exists()) {
        const swap = stereoComp.property('swap').value() as number;
        const relativeOffset = stereoComp.property('relativeOffset').value() as number;
        const rightOffset = stereoComp.property('rightOffset').value() as number;

        if (typeof swap === 'number') nodeInfo.properties.sourceStereoSwap = swap !== 0;
        if (typeof relativeOffset === 'number') nodeInfo.properties.sourceStereoRelativeOffset = relativeOffset;
        if (typeof rightOffset === 'number') nodeInfo.properties.sourceStereoRightOffset = rightOffset;
      }

      // Parse right eye transform
      const rightTransformComp = obj.component('rightTransform');
      if (rightTransformComp?.exists()) {
        const flip = rightTransformComp.property('flip').value() as number;
        const flop = rightTransformComp.property('flop').value() as number;
        const rotate = rightTransformComp.property('rotate').value() as number;
        const translate = rightTransformComp.property('translate').value() as number[];

        if (typeof flip === 'number') nodeInfo.properties.rightEyeFlip = flip !== 0;
        if (typeof flop === 'number') nodeInfo.properties.rightEyeFlop = flop !== 0;
        if (typeof rotate === 'number') nodeInfo.properties.rightEyeRotate = rotate;
        if (Array.isArray(translate)) nodeInfo.properties.rightEyeTranslate = translate;
      }
    }

    // Parse RVOverlay properties
    if (protocol === 'RVOverlay') {
      // Overlay metadata component
      const overlayComp = obj.component('overlay');
      if (overlayComp?.exists()) {
        const show = overlayComp.property('show').value() as number;
        const nextRectId = overlayComp.property('nextRectId').value() as number;
        const nextTextId = overlayComp.property('nextTextId').value() as number;

        if (typeof show === 'number') nodeInfo.properties.overlayShow = show !== 0;
        if (typeof nextRectId === 'number') nodeInfo.properties.overlayNextRectId = nextRectId;
        if (typeof nextTextId === 'number') nodeInfo.properties.overlayNextTextId = nextTextId;
      }

      // Matte component
      const matteComp = obj.component('matte');
      if (matteComp?.exists()) {
        const show = matteComp.property('show').value() as number;
        const opacity = matteComp.property('opacity').value() as number;
        const aspect = matteComp.property('aspect').value() as number;
        const heightVisible = matteComp.property('heightVisible').value() as number;
        const centerPoint = matteComp.property('centerPoint').value() as number[];

        if (typeof show === 'number') nodeInfo.properties.matteShow = show !== 0;
        if (typeof opacity === 'number') nodeInfo.properties.matteOpacity = opacity;
        if (typeof aspect === 'number') nodeInfo.properties.matteAspect = aspect;
        if (typeof heightVisible === 'number') nodeInfo.properties.matteHeightVisible = heightVisible;
        if (Array.isArray(centerPoint)) nodeInfo.properties.matteCenterPoint = centerPoint;
      }

      // Parse dynamic rect components (rect:0, rect:1, etc.)
      const rectangles: Array<Record<string, unknown>> = [];
      for (let i = 0; i < 100; i++) {
        const rectComp = obj.component(`rect:${i}`);
        if (!rectComp?.exists()) break;

        const rect: Record<string, unknown> = { id: i };
        const width = rectComp.property('width').value() as number;
        const height = rectComp.property('height').value() as number;
        const color = rectComp.property('color').value() as number[];
        const position = rectComp.property('position').value() as number[];
        const eye = rectComp.property('eye').value() as number;
        const active = rectComp.property('active').value() as number;

        if (typeof width === 'number') rect.width = width;
        if (typeof height === 'number') rect.height = height;
        if (Array.isArray(color)) rect.color = color;
        if (Array.isArray(position)) rect.position = position;
        if (typeof eye === 'number') rect.eye = eye;
        if (typeof active === 'number') rect.active = active !== 0;

        rectangles.push(rect);
      }
      if (rectangles.length > 0) nodeInfo.properties.overlayRectangles = rectangles;

      // Parse dynamic text components (text:0, text:1, etc.)
      const texts: Array<Record<string, unknown>> = [];
      for (let i = 0; i < 100; i++) {
        const textComp = obj.component(`text:${i}`);
        if (!textComp?.exists()) break;

        const text: Record<string, unknown> = { id: i };
        const position = textComp.property('position').value() as number[];
        const color = textComp.property('color').value() as number[];
        const size = textComp.property('size').value() as number;
        const scale = textComp.property('scale').value() as number;
        const rotation = textComp.property('rotation').value() as number;
        const spacing = textComp.property('spacing').value() as number;
        const font = textComp.property('font').value() as string;
        const textContent = textComp.property('text').value() as string;
        const origin = textComp.property('origin').value() as string;
        const debug = textComp.property('debug').value() as number;
        const eye = textComp.property('eye').value() as number;
        const active = textComp.property('active').value() as number;
        const pixelScale = textComp.property('pixelScale').value() as number;
        const firstFrame = textComp.property('firstFrame').value() as number;

        if (Array.isArray(position)) text.position = position;
        if (Array.isArray(color)) text.color = color;
        if (typeof size === 'number') text.size = size;
        if (typeof scale === 'number') text.scale = scale;
        if (typeof rotation === 'number') text.rotation = rotation;
        if (typeof spacing === 'number') text.spacing = spacing;
        if (typeof font === 'string') text.font = font;
        if (typeof textContent === 'string') text.text = textContent;
        if (typeof origin === 'string') text.origin = origin;
        if (typeof debug === 'number') text.debug = debug !== 0;
        if (typeof eye === 'number') text.eye = eye;
        if (typeof active === 'number') text.active = active !== 0;
        if (typeof pixelScale === 'number') text.pixelScale = pixelScale;
        if (typeof firstFrame === 'number') text.firstFrame = firstFrame;

        texts.push(text);
      }
      if (texts.length > 0) nodeInfo.properties.overlayTexts = texts;

      // Parse dynamic window components (window:0, window:1, etc.)
      const windows: Array<Record<string, unknown>> = [];
      for (let i = 0; i < 100; i++) {
        const winComp = obj.component(`window:${i}`);
        if (!winComp?.exists()) break;

        const win: Record<string, unknown> = { id: i };
        const eye = winComp.property('eye').value() as number;
        const windowActive = winComp.property('windowActive').value() as number;
        const outlineActive = winComp.property('outlineActive').value() as number;
        const outlineWidth = winComp.property('outlineWidth').value() as number;
        const outlineColor = winComp.property('outlineColor').value() as number[];
        const outlineBrush = winComp.property('outlineBrush').value() as string;
        const windowColor = winComp.property('windowColor').value() as number[];
        const imageAspect = winComp.property('imageAspect').value() as number;
        const pixelScale = winComp.property('pixelScale').value() as number;
        const firstFrame = winComp.property('firstFrame').value() as number;
        const windowULx = winComp.property('windowULx').value() as number;
        const windowULy = winComp.property('windowULy').value() as number;
        const windowURx = winComp.property('windowURx').value() as number;
        const windowURy = winComp.property('windowURy').value() as number;
        const windowLLx = winComp.property('windowLLx').value() as number;
        const windowLLy = winComp.property('windowLLy').value() as number;
        const windowLRx = winComp.property('windowLRx').value() as number;
        const windowLRy = winComp.property('windowLRy').value() as number;
        const antialias = winComp.property('antialias').value() as number;

        if (typeof eye === 'number') win.eye = eye;
        if (typeof windowActive === 'number') win.windowActive = windowActive !== 0;
        if (typeof outlineActive === 'number') win.outlineActive = outlineActive !== 0;
        if (typeof outlineWidth === 'number') win.outlineWidth = outlineWidth;
        if (Array.isArray(outlineColor)) win.outlineColor = outlineColor;
        if (typeof outlineBrush === 'string') win.outlineBrush = outlineBrush;
        if (Array.isArray(windowColor)) win.windowColor = windowColor;
        if (typeof imageAspect === 'number') win.imageAspect = imageAspect;
        if (typeof pixelScale === 'number') win.pixelScale = pixelScale;
        if (typeof firstFrame === 'number') win.firstFrame = firstFrame;
        if (typeof windowULx === 'number') win.upperLeft = [windowULx, windowULy];
        if (typeof windowURx === 'number') win.upperRight = [windowURx, windowURy];
        if (typeof windowLLx === 'number') win.lowerLeft = [windowLLx, windowLLy];
        if (typeof windowLRx === 'number') win.lowerRight = [windowLRx, windowLRy];
        if (typeof antialias === 'number') win.antialias = antialias !== 0;

        windows.push(win);
      }
      if (windows.length > 0) nodeInfo.properties.overlayWindows = windows;
    }

    // Parse RVChannelMap properties
    if (protocol === 'RVChannelMap') {
      const formatComp = obj.component('format');
      if (formatComp?.exists()) {
        const channels = formatComp.property('channels').value() as string[];
        if (Array.isArray(channels)) nodeInfo.properties.channelMapChannels = channels;
      }
    }

    // Parse RVFormat properties (format component, different from crop)
    if (protocol === 'RVFormat') {
      const formatComp = obj.component('format');
      if (formatComp?.exists()) {
        const channels = formatComp.property('channels').value() as string[];
        if (Array.isArray(channels)) nodeInfo.properties.formatChannels = channels;
      }
    }

    // Parse RVLayout properties
    if (protocol === 'RVLayout') {
      const layoutComp = obj.component('layout');
      if (layoutComp?.exists()) {
        const mode = layoutComp.property('mode').value() as string;
        const spacing = layoutComp.property('spacing').value() as number;
        const gridRows = layoutComp.property('gridRows').value() as number;
        const gridColumns = layoutComp.property('gridColumns').value() as number;

        if (typeof mode === 'string') nodeInfo.properties.layoutMode = mode;
        if (typeof spacing === 'number') nodeInfo.properties.layoutSpacing = spacing;
        if (typeof gridRows === 'number') nodeInfo.properties.layoutGridRows = gridRows;
        if (typeof gridColumns === 'number') nodeInfo.properties.layoutGridColumns = gridColumns;
      }

      const timingComp = obj.component('timing');
      if (timingComp?.exists()) {
        const retimeInputs = timingComp.property('retimeInputs').value() as number;
        if (typeof retimeInputs === 'number') nodeInfo.properties.layoutRetimeInputs = retimeInputs !== 0;
      }
    }

    // Parse RVSwitch properties
    if (protocol === 'RVSwitch') {
      const outputComp = obj.component('output');
      if (outputComp?.exists()) {
        const fps = outputComp.property('fps').value() as number;
        const size = outputComp.property('size').value() as number[];
        const input = outputComp.property('input').value() as string;
        const autoSize = outputComp.property('autoSize').value() as number;

        if (typeof fps === 'number') nodeInfo.properties.switchFps = fps;
        if (Array.isArray(size)) nodeInfo.properties.switchSize = size;
        if (typeof input === 'string') nodeInfo.properties.switchInput = input;
        if (typeof autoSize === 'number') nodeInfo.properties.switchAutoSize = autoSize !== 0;
      }

      const modeComp = obj.component('mode');
      if (modeComp?.exists()) {
        const useCutInfo = modeComp.property('useCutInfo').value() as number;
        const autoEDL = modeComp.property('autoEDL').value() as number;
        const alignStartFrames = modeComp.property('alignStartFrames').value() as number;

        if (typeof useCutInfo === 'number') nodeInfo.properties.switchUseCutInfo = useCutInfo !== 0;
        if (typeof autoEDL === 'number') nodeInfo.properties.switchAutoEDL = autoEDL !== 0;
        if (typeof alignStartFrames === 'number') nodeInfo.properties.switchAlignStartFrames = alignStartFrames !== 0;
      }
    }

    // Parse RVSoundTrack properties
    if (protocol === 'RVSoundTrack') {
      const audioComp = obj.component('audio');
      if (audioComp?.exists()) {
        const volume = audioComp.property('volume').value() as number;
        const balance = audioComp.property('balance').value() as number;
        const offset = audioComp.property('offset').value() as number;
        const internalOffset = audioComp.property('internalOffset').value() as number;
        const mute = audioComp.property('mute').value() as number;
        const softClamp = audioComp.property('softClamp').value() as number;

        if (typeof volume === 'number') nodeInfo.properties.audioVolume = volume;
        if (typeof balance === 'number') nodeInfo.properties.audioBalance = balance;
        if (typeof offset === 'number') nodeInfo.properties.audioOffset = offset;
        if (typeof internalOffset === 'number') nodeInfo.properties.audioInternalOffset = internalOffset;
        if (typeof mute === 'number') nodeInfo.properties.audioMute = mute !== 0;
        if (typeof softClamp === 'number') nodeInfo.properties.audioSoftClamp = softClamp !== 0;
      }

      const visualComp = obj.component('visual');
      if (visualComp?.exists()) {
        const width = visualComp.property('width').value() as number;
        const height = visualComp.property('height').value() as number;

        if (typeof width === 'number') nodeInfo.properties.waveformWidth = width;
        if (typeof height === 'number') nodeInfo.properties.waveformHeight = height;
      }
    }

    // Parse RVOCIO properties
    if (protocol === 'RVOCIO') {
      const ocioComp = obj.component('ocio');
      if (ocioComp?.exists()) {
        const active = ocioComp.property('active').value() as number;
        const func = ocioComp.property('function').value() as string;
        const inColorSpace = ocioComp.property('inColorSpace').value() as string;
        const lut3DSize = ocioComp.property('lut3DSize').value() as number;

        if (typeof active === 'number') nodeInfo.properties.ocioActive = active !== 0;
        if (typeof func === 'string') nodeInfo.properties.ocioFunction = func;
        if (typeof inColorSpace === 'string') nodeInfo.properties.ocioInColorSpace = inColorSpace;
        if (typeof lut3DSize === 'number') nodeInfo.properties.ocioLut3DSize = lut3DSize;
      }

      const ocioColorComp = obj.component('ocio_color');
      if (ocioColorComp?.exists()) {
        const outColorSpace = ocioColorComp.property('outColorSpace').value() as string;
        if (typeof outColorSpace === 'string') nodeInfo.properties.ocioOutColorSpace = outColorSpace;
      }

      const ocioLookComp = obj.component('ocio_look');
      if (ocioLookComp?.exists()) {
        const look = ocioLookComp.property('look').value() as string;
        const direction = ocioLookComp.property('direction').value() as number;

        if (typeof look === 'string') nodeInfo.properties.ocioLook = look;
        if (typeof direction === 'number') nodeInfo.properties.ocioLookDirection = direction;
      }

      const ocioDisplayComp = obj.component('ocio_display');
      if (ocioDisplayComp?.exists()) {
        const display = ocioDisplayComp.property('display').value() as string;
        const view = ocioDisplayComp.property('view').value() as string;

        if (typeof display === 'string') nodeInfo.properties.ocioDisplay = display;
        if (typeof view === 'string') nodeInfo.properties.ocioView = view;
      }

      const colorComp = obj.component('color');
      if (colorComp?.exists()) {
        const dither = colorComp.property('dither').value() as number;
        const channelOrder = colorComp.property('channelOrder').value() as string;

        if (typeof dither === 'number') nodeInfo.properties.ocioDither = dither !== 0;
        if (typeof channelOrder === 'string') nodeInfo.properties.ocioChannelOrder = channelOrder;
      }

      const inTransformComp = obj.component('inTransform');
      if (inTransformComp?.exists()) {
        const url = inTransformComp.property('url').value() as string;
        if (typeof url === 'string') nodeInfo.properties.ocioInTransformUrl = url;
      }

      const outTransformComp = obj.component('outTransform');
      if (outTransformComp?.exists()) {
        const url = outTransformComp.property('url').value() as string;
        if (typeof url === 'string') nodeInfo.properties.ocioOutTransformUrl = url;
      }

      const configComp = obj.component('config');
      if (configComp?.exists()) {
        const description = configComp.property('description').value() as string;
        const workingDir = configComp.property('workingDir').value() as string;

        if (typeof description === 'string') nodeInfo.properties.ocioConfigDescription = description;
        if (typeof workingDir === 'string') nodeInfo.properties.ocioWorkingDir = workingDir;
      }
    }

    // Parse RVICCTransform properties
    if (
      protocol === 'RVICCTransform' ||
      protocol === 'RVICCLinearizeTransform' ||
      protocol === 'RVICCDisplayTransform'
    ) {
      const nodeComp = obj.component('node');
      if (nodeComp?.exists()) {
        const active = nodeComp.property('active').value() as number;
        const samples2D = nodeComp.property('samples2D').value() as number;
        const samples3D = nodeComp.property('samples3D').value() as number;

        if (typeof active === 'number') nodeInfo.properties.iccActive = active !== 0;
        if (typeof samples2D === 'number') nodeInfo.properties.iccSamples2D = samples2D;
        if (typeof samples3D === 'number') nodeInfo.properties.iccSamples3D = samples3D;
      }

      const inProfileComp = obj.component('inProfile');
      if (inProfileComp?.exists()) {
        const url = inProfileComp.property('url').value() as string;
        const description = inProfileComp.property('description').value() as string;

        if (typeof url === 'string') nodeInfo.properties.iccInProfileUrl = url;
        if (typeof description === 'string') nodeInfo.properties.iccInProfileDescription = description;
      }

      const outProfileComp = obj.component('outProfile');
      if (outProfileComp?.exists()) {
        const url = outProfileComp.property('url').value() as string;
        const description = outProfileComp.property('description').value() as string;

        if (typeof url === 'string') nodeInfo.properties.iccOutProfileUrl = url;
        if (typeof description === 'string') nodeInfo.properties.iccOutProfileDescription = description;
      }
    }

    // Parse RVColorExposure properties
    if (protocol === 'RVColorExposure') {
      const colorComp = obj.component('color');
      if (colorComp?.exists()) {
        const active = colorComp.property('active').value() as number;
        const exposure = colorComp.property('exposure').value() as number;

        if (typeof active === 'number') nodeInfo.properties.colorExposureActive = active !== 0;
        if (typeof exposure === 'number') nodeInfo.properties.colorExposure = exposure;
      }
    }

    // Parse RVColorCurve properties
    if (protocol === 'RVColorCurve') {
      const colorComp = obj.component('color');
      if (colorComp?.exists()) {
        const active = colorComp.property('active').value() as number;
        const contrast = colorComp.property('contrast').value() as number;

        if (typeof active === 'number') nodeInfo.properties.colorCurveActive = active !== 0;
        if (typeof contrast === 'number') nodeInfo.properties.colorContrast = contrast;
      }
    }

    // Parse RVColorTemperature properties
    if (protocol === 'RVColorTemperature') {
      const colorComp = obj.component('color');
      if (colorComp?.exists()) {
        const active = colorComp.property('active').value() as number;
        const inWhitePrimary = colorComp.property('inWhitePrimary').value() as number[];
        const inTemperature = colorComp.property('inTemperature').value() as number;
        const outTemperature = colorComp.property('outTemperature').value() as number;
        const method = colorComp.property('method').value() as number;

        if (typeof active === 'number') nodeInfo.properties.colorTemperatureActive = active !== 0;
        if (Array.isArray(inWhitePrimary)) nodeInfo.properties.colorInWhitePrimary = inWhitePrimary;
        if (typeof inTemperature === 'number') nodeInfo.properties.colorInTemperature = inTemperature;
        if (typeof outTemperature === 'number') nodeInfo.properties.colorOutTemperature = outTemperature;
        if (typeof method === 'number') nodeInfo.properties.colorTemperatureMethod = method;
      }
    }

    // Parse RVColorSaturation properties
    if (protocol === 'RVColorSaturation') {
      const colorComp = obj.component('color');
      if (colorComp?.exists()) {
        const active = colorComp.property('active').value() as number;
        const saturation = colorComp.property('saturation').value() as number;

        if (typeof active === 'number') nodeInfo.properties.colorSaturationActive = active !== 0;
        if (typeof saturation === 'number') nodeInfo.properties.colorSaturation = saturation;
      }
    }

    // Parse RVColorVibrance properties
    if (protocol === 'RVColorVibrance') {
      const colorComp = obj.component('color');
      if (colorComp?.exists()) {
        const active = colorComp.property('active').value() as number;
        const vibrance = colorComp.property('vibrance').value() as number;

        if (typeof active === 'number') nodeInfo.properties.colorVibranceActive = active !== 0;
        if (typeof vibrance === 'number') nodeInfo.properties.colorVibrance = vibrance;
      }
    }

    // Parse RVColorShadow properties
    if (protocol === 'RVColorShadow') {
      const colorComp = obj.component('color');
      if (colorComp?.exists()) {
        const active = colorComp.property('active').value() as number;
        const shadow = colorComp.property('shadow').value() as number;

        if (typeof active === 'number') nodeInfo.properties.colorShadowActive = active !== 0;
        if (typeof shadow === 'number') nodeInfo.properties.colorShadow = shadow;
      }
    }

    // Parse RVColorHighlight properties
    if (protocol === 'RVColorHighlight') {
      const colorComp = obj.component('color');
      if (colorComp?.exists()) {
        const active = colorComp.property('active').value() as number;
        const highlight = colorComp.property('highlight').value() as number;

        if (typeof active === 'number') nodeInfo.properties.colorHighlightActive = active !== 0;
        if (typeof highlight === 'number') nodeInfo.properties.colorHighlight = highlight;
      }
    }

    // Parse RVColorGrayScale properties
    if (protocol === 'RVColorGrayScale') {
      const nodeComp = obj.component('node');
      if (nodeComp?.exists()) {
        const active = nodeComp.property('active').value() as number;
        if (typeof active === 'number') nodeInfo.properties.colorGrayScaleActive = active !== 0;
      }
    }

    // Parse RVColorCDL properties
    if (protocol === 'RVColorCDL' || protocol === 'RVColorACESLogCDL') {
      const nodeComp = obj.component('node');
      if (nodeComp?.exists()) {
        const active = nodeComp.property('active').value() as number;
        const file = nodeComp.property('file').value() as string;
        const colorspace = nodeComp.property('colorspace').value() as string;
        const slope = nodeComp.property('slope').value() as number[];
        const offset = nodeComp.property('offset').value() as number[];
        const power = nodeComp.property('power').value() as number[];
        const saturation = nodeComp.property('saturation').value() as number;
        const noClamp = nodeComp.property('noClamp').value() as number;

        if (typeof active === 'number') nodeInfo.properties.cdlActive = active !== 0;
        if (typeof file === 'string') nodeInfo.properties.cdlFile = file;
        if (typeof colorspace === 'string') nodeInfo.properties.cdlColorspace = colorspace;
        if (Array.isArray(slope)) nodeInfo.properties.cdlSlope = slope;
        if (Array.isArray(offset)) nodeInfo.properties.cdlOffset = offset;
        if (Array.isArray(power)) nodeInfo.properties.cdlPower = power;
        if (typeof saturation === 'number') nodeInfo.properties.cdlSaturation = saturation;
        if (typeof noClamp === 'number') nodeInfo.properties.cdlNoClamp = noClamp !== 0;

        // Resolve CDL file from availableFiles if specified
        if (typeof file === 'string' && file && availableFiles && availableFiles.size > 0) {
          const basename = file.split(/[/\\]/).pop();
          if (basename && availableFiles.has(basename)) {
            nodeInfo.properties.cdlFileResolved = availableFiles.get(basename)![0]!;
          } else {
            logger.warn(`CDL file "${file}" not found in available files, using inline CDL values`);
          }
        }
      }
    }

    // Parse RVColorLinearToSRGB properties
    if (protocol === 'RVColorLinearToSRGB') {
      const nodeComp = obj.component('node');
      if (nodeComp?.exists()) {
        const active = nodeComp.property('active').value() as number;
        if (typeof active === 'number') nodeInfo.properties.linearToSRGBActive = active !== 0;
      }
    }

    // Parse RVColorSRGBToLinear properties
    if (protocol === 'RVColorSRGBToLinear') {
      const nodeComp = obj.component('node');
      if (nodeComp?.exists()) {
        const active = nodeComp.property('active').value() as number;
        if (typeof active === 'number') nodeInfo.properties.srgbToLinearActive = active !== 0;
      }
    }

    // Parse RVFilterGaussian properties
    if (protocol === 'RVFilterGaussian') {
      const nodeComp = obj.component('node');
      if (nodeComp?.exists()) {
        const sigma = nodeComp.property('sigma').value() as number;
        const radius = nodeComp.property('radius').value() as number;

        if (typeof sigma === 'number') nodeInfo.properties.gaussianSigma = sigma;
        if (typeof radius === 'number') nodeInfo.properties.gaussianRadius = radius;
      }
    }

    // Parse RVUnsharpMask properties
    if (protocol === 'RVUnsharpMask') {
      const nodeComp = obj.component('node');
      if (nodeComp?.exists()) {
        const active = nodeComp.property('active').value() as number;
        const amount = nodeComp.property('amount').value() as number;
        const threshold = nodeComp.property('threshold').value() as number;
        const unsharpRadius = nodeComp.property('unsharpRadius').value() as number;

        if (typeof active === 'number') nodeInfo.properties.unsharpActive = active !== 0;
        if (typeof amount === 'number') nodeInfo.properties.unsharpAmount = amount;
        if (typeof threshold === 'number') nodeInfo.properties.unsharpThreshold = threshold;
        if (typeof unsharpRadius === 'number') nodeInfo.properties.unsharpRadius = unsharpRadius;
      }
    }

    // Parse RVNoiseReduction properties
    if (protocol === 'RVNoiseReduction') {
      const nodeComp = obj.component('node');
      if (nodeComp?.exists()) {
        const active = nodeComp.property('active').value() as number;
        const amount = nodeComp.property('amount').value() as number;
        const radius = nodeComp.property('radius').value() as number;
        const threshold = nodeComp.property('threshold').value() as number;

        if (typeof active === 'number') nodeInfo.properties.noiseReductionActive = active !== 0;
        if (typeof amount === 'number') nodeInfo.properties.noiseReductionAmount = amount;
        if (typeof radius === 'number') nodeInfo.properties.noiseReductionRadius = radius;
        if (typeof threshold === 'number') nodeInfo.properties.noiseReductionThreshold = threshold;
      }
    }

    // Parse RVClarity properties
    if (protocol === 'RVClarity') {
      const nodeComp = obj.component('node');
      if (nodeComp?.exists()) {
        const active = nodeComp.property('active').value() as number;
        const amount = nodeComp.property('amount').value() as number;
        const radius = nodeComp.property('radius').value() as number;

        if (typeof active === 'number') nodeInfo.properties.clarityActive = active !== 0;
        if (typeof amount === 'number') nodeInfo.properties.clarityAmount = amount;
        if (typeof radius === 'number') nodeInfo.properties.clarityRadius = radius;
      }
    }

    // Parse RVRotateCanvas properties
    if (protocol === 'RVRotateCanvas') {
      const nodeComp = obj.component('node');
      if (nodeComp?.exists()) {
        const active = nodeComp.property('active').value() as number;
        const degrees = nodeComp.property('degrees').value() as number;
        const flipH = nodeComp.property('flipH').value() as number;
        const flipV = nodeComp.property('flipV').value() as number;

        if (typeof active === 'number') nodeInfo.properties.rotateActive = active !== 0;
        if (typeof degrees === 'number') nodeInfo.properties.rotateDegrees = degrees;
        if (typeof flipH === 'number') nodeInfo.properties.rotateFlipH = flipH !== 0;
        if (typeof flipV === 'number') nodeInfo.properties.rotateFlipV = flipV !== 0;
      }
    }

    // Parse RVResize properties
    if (protocol === 'RVResize') {
      const nodeComp = obj.component('node');
      if (nodeComp?.exists()) {
        const active = nodeComp.property('active').value() as number;
        const width = nodeComp.property('width').value() as number;
        const height = nodeComp.property('height').value() as number;
        const mode = nodeComp.property('mode').value() as number;
        const filter = nodeComp.property('filter').value() as number;

        if (typeof active === 'number') nodeInfo.properties.resizeActive = active !== 0;
        if (typeof width === 'number') nodeInfo.properties.resizeWidth = width;
        if (typeof height === 'number') nodeInfo.properties.resizeHeight = height;
        if (typeof mode === 'number') nodeInfo.properties.resizeMode = mode;
        if (typeof filter === 'number') nodeInfo.properties.resizeFilter = filter;
      }
    }

    // Parse RVPrimaryConvert properties
    if (protocol === 'RVPrimaryConvert') {
      const nodeComp = obj.component('node');
      if (nodeComp?.exists()) {
        const active = nodeComp.property('active').value() as number;
        const inPrimaries = nodeComp.property('inPrimaries').value() as string;
        const outPrimaries = nodeComp.property('outPrimaries').value() as string;
        const adaptationMethod = nodeComp.property('adaptationMethod').value() as number;

        if (typeof active === 'number') nodeInfo.properties.primaryConvertActive = active !== 0;
        if (typeof inPrimaries === 'string') nodeInfo.properties.primaryConvertInPrimaries = inPrimaries;
        if (typeof outPrimaries === 'string') nodeInfo.properties.primaryConvertOutPrimaries = outPrimaries;
        if (typeof adaptationMethod === 'number') nodeInfo.properties.primaryConvertAdaptationMethod = adaptationMethod;
      }
    }

    // Parse RVDispTransform2D properties
    if (protocol === 'RVDispTransform2D') {
      const transformComp = obj.component('transform');
      if (transformComp?.exists()) {
        const active = transformComp.property('active').value() as number;
        const translate = transformComp.property('translate').value() as number[];
        const scale = transformComp.property('scale').value() as number[];
        const rotate = transformComp.property('rotate').value() as number;

        if (typeof active === 'number') nodeInfo.properties.dispTransformActive = active !== 0;
        if (Array.isArray(translate)) nodeInfo.properties.dispTransformTranslate = translate;
        if (Array.isArray(scale)) nodeInfo.properties.dispTransformScale = scale;
        if (typeof rotate === 'number') nodeInfo.properties.dispTransformRotate = rotate;
      }
    }

    nodeInfos.set(name, nodeInfo);
  }

  // Create nodes
  const skippedNodes: SkippedNodeInfo[] = [];
  for (const [name, info] of nodeInfos) {
    const nodeType = PROTOCOL_TO_NODE_TYPE[info.protocol];
    if (!nodeType) {
      // Unknown protocol - skip silently (many RV internals aren't needed)
      skippedNodes.push({ name, protocol: info.protocol, mappedType: null, reason: 'unmapped_protocol' });
      continue;
    }

    if (!NodeFactory.isRegistered(nodeType)) {
      skippedNodes.push({ name, protocol: info.protocol, mappedType: nodeType, reason: skipReason(info) });
      continue;
    }

    const node = NodeFactory.create(nodeType);
    if (!node) {
      logger.warn(`Failed to create node: ${nodeType}`);
      skippedNodes.push({ name, protocol: info.protocol, mappedType: nodeType, reason: 'creation_failed' });
      continue;
    }

    // Set node name
    node.name = (info.properties.ui_name as string) ?? name;

    // Set node properties
    for (const [key, value] of Object.entries(info.properties)) {
      if (key !== 'ui_name' && node.properties.has(key)) {
        node.properties.setValue(key, value);
      }
    }

    nodes.set(name, node);
    graph.addNode(node);
  }

  // Warn about unregistered but mapped nodes
  const unregistered = findLostNodes(skippedNodes);
  if (unregistered.length > 0) {
    const types = [...new Set(unregistered.map((s) => s.mappedType))].join(', ');
    logger.warn(`Skipped ${unregistered.length} mapped-but-unimplemented node(s): ${types}`);
  }

  // Establish connections from mode.inputs (authoritative per-node source)
  const nodesConnectedViaModeInputs = new Set<string>();
  for (const [name, info] of nodeInfos) {
    const node = nodes.get(name);
    if (!node) continue;

    if (info.inputs.length > 0) {
      nodesConnectedViaModeInputs.add(name);
      for (const inputName of info.inputs) {
        const inputNode = nodes.get(inputName);
        if (inputNode) {
          try {
            graph.connect(inputNode, node);
          } catch (err) {
            logger.warn(`Failed to connect ${inputName} -> ${name}:`, err);
          }
        }
      }
    }
  }

  // Fallback: use connections object edges for nodes that had no mode.inputs
  for (const [rhsName, lhsNames] of connectionInputsMap) {
    // Skip if this node already got inputs from mode.inputs
    if (nodesConnectedViaModeInputs.has(rhsName)) continue;

    const rhsNode = nodes.get(rhsName);
    if (!rhsNode) continue;

    for (const lhsName of lhsNames) {
      const lhsNode = nodes.get(lhsName);
      if (lhsNode) {
        try {
          graph.connect(lhsNode, rhsNode);
        } catch (err) {
          logger.warn(`Failed to connect (from connections) ${lhsName} -> ${rhsName}:`, err);
        }
      }
    }
  }

  // Find root/view node
  if (sessionInfo.viewNode) {
    rootNode = nodes.get(sessionInfo.viewNode) ?? null;
  }

  // Fallback: use top.nodes from connections object
  if (!rootNode && connectionTopNodes.length > 0) {
    for (const topNodeName of connectionTopNodes) {
      const topNode = nodes.get(topNodeName);
      if (topNode) {
        rootNode = topNode;
        break;
      }
    }
  }

  // If no view node specified, find the node with no outputs (leaf node)
  if (!rootNode) {
    for (const node of nodes.values()) {
      if (node.outputs.length === 0) {
        rootNode = node;
        break;
      }
    }
  }

  if (rootNode) {
    graph.setOutputNode(rootNode);
  }

  return {
    graph,
    nodes,
    rootNode,
    skippedNodes,
    degradedModes: [],
    sessionInfo,
  };
}

/**
 * Get a summary of the parsed graph for debugging
 */
export function getGraphSummary(result: GTOParseResult): string {
  const lines: string[] = [];
  lines.push(`Session: ${result.sessionInfo.name}`);
  lines.push(`Nodes: ${result.nodes.size}`);
  lines.push(`Root: ${result.rootNode?.name ?? 'none'}`);
  lines.push('');
  lines.push('Nodes:');

  for (const [name, node] of result.nodes) {
    const inputs = node.inputs.map((i) => i.name).join(', ') || 'none';
    lines.push(`  ${name} (${node.type}) <- [${inputs}]`);
  }

  if (result.skippedNodes && result.skippedNodes.length > 0) {
    lines.push('');
    lines.push(`Skipped: ${result.skippedNodes.length}`);
    for (const s of result.skippedNodes) {
      lines.push(`  ${s.name} (${s.protocol}) - ${s.reason}`);
    }
  }

  return lines.join('\n');
}

export function formatSkippedNodesWarning(skipped: SkippedNodeInfo[]): string | null {
  const meaningful = findLostNodes(skipped);
  if (meaningful.length === 0) return null;

  const counts = new Map<string, number>();
  for (const s of meaningful) {
    const key = s.protocol;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const parts = [...counts.entries()].map(([proto, count]) => `${count} ${proto}`);
  return `${meaningful.length} node(s) were skipped during import: ${parts.join(', ')}`;
}

export function formatDegradedModesWarning(degraded: DegradedModeInfo[]): string | null {
  if (degraded.length === 0) return null;

  const uniqueDescs = new Set<string>();
  for (const d of degraded) {
    uniqueDescs.add(`"${d.originalMode}" → "${d.fallbackMode}"`);
  }
  return `${degraded.length} composite mode(s) were degraded: ${[...uniqueDescs].join(', ')}. Compositing may differ from OpenRV.`;
}

export function resolveAvailableFile(originalPath: string, availableFiles: Map<string, File[]>): File | undefined {
  // Extract basename from original path (supports both Unix and Windows separators)
  const basename = originalPath.split(/[/\\]/).pop();
  if (!basename) return undefined;

  const files = availableFiles.get(basename);
  if (!files || files.length === 0) return undefined;

  if (files.length === 1) {
    return files[0];
  }

  // Multiple files with the same basename — disambiguate by path suffix matching
  logger.warn(`Duplicate basename "${basename}": ${files.length} files share this name, resolving by path suffix`);

  // Normalize original path to use forward slashes for comparison
  const normalizedOriginal = originalPath.replace(/\\/g, '/');

  let bestMatch: File | undefined;
  let bestMatchLength = 0;

  for (const file of files) {
    const relativePath = (file.webkitRelativePath || file.name).replace(/\\/g, '/');
    // Check how much of the suffix matches
    if (normalizedOriginal.endsWith(relativePath)) {
      if (relativePath.length > bestMatchLength) {
        bestMatchLength = relativePath.length;
        bestMatch = file;
      }
    }
  }

  return bestMatch ?? files[0];
}
