/**
 * Source loading handlers: HDR auto-config, OCIO detection,
 * stack control source updates, and EXR layer management.
 */

import type { SessionBridgeContext } from '../AppSessionBridge';
import type { EXRBox2i, EXRChannelRemapping, EXRDamage, EXRLayerInfo } from '../formats/EXRDecoder';
import { getSequenceEXRLayer, getSequencePlaybackDownscale, setSequenceEXRLayer } from '../utils/media/SequenceLoader';
import { setScopesHDRAutoFit, setScopesHDRMode } from '../scopes/WebGLScopes';
import { queryHDRHeadroom } from '../color/DisplayCapabilities';
import { getCorePreferencesManager } from '../core/PreferencesManager';
import { showToast } from '../ui/components/shared/Toast';

import { Logger } from '../utils/Logger';

const logger = new Logger('sourceLoadedHandlers');
type HDRTransferPreset = 'hlg' | 'pq' | null;
type AutoToneMappingPreset = { enabled: boolean; operator: 'off' | 'aces' };

interface HDRAutoConfigState {
  toneMappingAutoApplied: boolean;
  toneMappingAutoPreset: AutoToneMappingPreset | null;
}

const DEFAULT_HDR_AUTOCONFIG_STATE: HDRAutoConfigState = {
  toneMappingAutoApplied: false,
  toneMappingAutoPreset: null,
};

const hdrAutoConfigStateByContext = new WeakMap<SessionBridgeContext, HDRAutoConfigState>();

function normalizeHDRTransferPreset(value: string | undefined | null): HDRTransferPreset {
  if (!value) return null;
  const tf = value.toLowerCase();
  if (tf === 'hlg' || tf === 'arib-std-b67') return 'hlg';
  if (tf === 'pq' || tf === 'smpte2084' || tf === 'smpte-st-2084') return 'pq';
  return null;
}

function detectHDRTransferPreset(
  source: ReturnType<SessionBridgeContext['getSession']>['currentSource'],
): HDRTransferPreset {
  if (!source) return null;

  // File HDR path: transfer function is persisted in the decoded IPImage metadata.
  const fileSource = source.fileSourceNode as
    | { getIPImage?: () => { metadata?: { transferFunction?: string } } | null }
    | undefined;
  const fileTF = normalizeHDRTransferPreset(fileSource?.getIPImage?.()?.metadata?.transferFunction);
  if (fileTF) return fileTF;

  // Video HDR path: read transfer from track/frame color-space metadata.
  const videoSource = source.videoSourceNode as
    | {
        getVideoColorSpace?: () => { transfer?: string } | null;
        getCachedHDRIPImage?: (frame: number) => { metadata?: { transferFunction?: string } } | null;
      }
    | undefined;

  const videoTF = normalizeHDRTransferPreset(videoSource?.getVideoColorSpace?.()?.transfer);
  if (videoTF) return videoTF;

  const cachedTF = normalizeHDRTransferPreset(videoSource?.getCachedHDRIPImage?.(1)?.metadata?.transferFunction);
  if (cachedTF) return cachedTF;

  return null;
}

function getHDRAutoConfigState(context: SessionBridgeContext): HDRAutoConfigState {
  const existing = hdrAutoConfigStateByContext.get(context);
  if (existing) return existing;
  const next = { ...DEFAULT_HDR_AUTOCONFIG_STATE };
  hdrAutoConfigStateByContext.set(context, next);
  return next;
}

function applyAutoToneMappingPreset(
  context: SessionBridgeContext,
  autoState: HDRAutoConfigState,
  preset: AutoToneMappingPreset,
): void {
  context.getToneMappingControl().setState(preset);
  autoState.toneMappingAutoApplied = true;
  autoState.toneMappingAutoPreset = preset;
}

function maybeResetAutoHDROverridesForSDR(context: SessionBridgeContext, autoState: HDRAutoConfigState): void {
  if (autoState.toneMappingAutoApplied && autoState.toneMappingAutoPreset) {
    const toneMappingControl = context.getToneMappingControl();
    const toneMapping = toneMappingControl.getState();
    const autoPreset = autoState.toneMappingAutoPreset;
    // Reset only when the auto-applied value is still in place.
    if (toneMapping.enabled === autoPreset.enabled && toneMapping.operator === autoPreset.operator) {
      toneMappingControl.setState({ enabled: false, operator: 'off' });
    }
    autoState.toneMappingAutoApplied = false;
    autoState.toneMappingAutoPreset = null;
  }
}

function isGainMapHDRFormat(formatName: string | undefined): boolean {
  return typeof formatName === 'string' && formatName.toLowerCase().includes('gainmap');
}

function syncScopesHeadroomAsync(
  context: SessionBridgeContext,
  sourceAtLoad: ReturnType<SessionBridgeContext['getSession']>['currentSource'],
  histogram: ReturnType<SessionBridgeContext['getHistogram']>,
): void {
  void queryHDRHeadroom()
    .then((headroom) => {
      if (typeof headroom !== 'number' || !Number.isFinite(headroom) || headroom <= 0) return;

      const session = context.getSession();
      // Ignore stale async responses after source changes.
      if (session.currentSource !== sourceAtLoad) return;

      const safeHeadroom = Math.max(headroom, 4.0);
      histogram.setHDRMode(true, safeHeadroom);
      histogram.setHDRAutoFit(true);
      setScopesHDRMode(true, safeHeadroom);
      setScopesHDRAutoFit(true);
      console.log(`[HDR] Applied async system headroom to scopes: ${safeHeadroom.toFixed(2)}x`);
    })
    .catch(() => {
      // No-op: unavailable API or permission denied.
    });
}

/**
 * Handle sourceLoaded event: update info panel, crop, OCIO, HDR auto-config,
 * GTO store, stack control, prerender buffer, EXR layers, and scopes.
 *
 * @param loadedSource - The source that was just loaded (from the sourceLoaded event).
 *   Falls back to session.currentSource for backward compatibility when undefined.
 *   When A/B compare auto-assigns sources, session.currentSource may still point
 *   to the *previous* source (A), so passing the loaded source from the event is
 *   more accurate for HDR auto-config decisions.
 */
export function handleSourceLoaded(
  context: SessionBridgeContext,
  updateInfoPanel: () => void,
  updateStackControlSources: () => void,
  updateEXRLayers: () => void,
  updateHistogram: () => void,
  updateWaveform: () => void,
  updateVectorscope: () => void,
  updateGamutDiagram?: () => void,
  loadedSource?: ReturnType<SessionBridgeContext['getSession']>['currentSource'],
  autoPlayOnLoad?: boolean,
): void {
  const session = context.getSession();
  const hdrAutoState = getHDRAutoConfigState(context);

  updateInfoPanel();
  // Use the source from the event if provided; fall back to session.currentSource
  // which may differ after A/B compare auto-assignment.
  const source = loadedSource ?? session.currentSource;

  // Auto-set session display name from the loaded source when no name has been
  // set yet (fresh / default session). This avoids the header staying at "Untitled"
  // after a plain media load. If the user has manually renamed the session we
  // leave their chosen name untouched.
  if (source?.name && !session.metadata.displayName) {
    session.setDisplayName(source.name);
  }

  if (source) {
    context.getCropControl().setSourceDimensions(source.width, source.height);

    // Per-source OCIO color space detection
    const processor = context.getOCIOControl().getProcessor();
    const sourceId = source.url || source.name || `source_${session.currentSourceIndex}`;

    // Check if this source already has a persisted color space assignment
    // (loaded from localStorage on startup). If so, use it instead of
    // auto-detecting from file extension.
    const persistedColorSpace = processor.getSourceInputColorSpace(sourceId);
    processor.setActiveSource(sourceId);

    // Fetch color defaults once for both color-space fallback and exposure/gamma wiring
    const colorDefaults = getCorePreferencesManager().getColorDefaults();

    if (!persistedColorSpace) {
      // No persisted color space — detect from file extension
      const sourceName = source.name ?? '';
      const lastDot = sourceName.lastIndexOf('.');
      const ext = lastDot >= 0 ? sourceName.substring(lastDot).toLowerCase() : '';
      const detectedFromExt = processor.detectColorSpaceFromExtension(ext);
      if (detectedFromExt) {
        processor.setSourceInputColorSpace(sourceId, detectedFromExt);
      } else {
        // Fallback to user-configured default input color space preference
        if (colorDefaults.defaultInputColorSpace !== 'Auto') {
          processor.setSourceInputColorSpace(sourceId, colorDefaults.defaultInputColorSpace);
        }
      }
    }

    // Apply default exposure/gamma from preferences when adjustments are at identity
    const colorControls = context.getColorControls();
    const currentAdj = colorControls.getAdjustments();
    if (colorDefaults.defaultExposure !== 0 && currentAdj.exposure === 0) {
      colorControls.setAdjustments({ exposure: colorDefaults.defaultExposure });
    }
    if (colorDefaults.defaultGamma !== 1 && currentAdj.gamma === 1) {
      colorControls.setAdjustments({ gamma: colorDefaults.defaultGamma });
    }
  }
  // Auto-configure display pipeline for HDR content.
  const isHDR = source?.fileSourceNode?.isHDR?.() || source?.videoSourceNode?.isHDR?.();
  const viewer = context.getViewer();
  const isHDRDisplay = viewer.isDisplayHDRCapable();
  const histogram = context.getHistogram();

  if (isHDR) {
    const formatName = source?.fileSourceNode?.formatName ?? 'unknown';
    const hdrTransferPreset = detectHDRTransferPreset(source);

    const isFileHDR = !!source?.fileSourceNode?.isHDR?.();
    const isGainMapHDR = isFileHDR && isGainMapHDRFormat(formatName);
    if (isHDRDisplay) {
      const glRenderer = viewer.getGLRenderer?.();
      const headroom = glRenderer?.getHDRHeadroom?.() ?? 4.0;

      if (hdrTransferPreset === 'hlg' || hdrTransferPreset === 'pq') {
        // HLG/PQ sources are already display-referred HDR presets.
        // Keep default tone mapping OFF, but user can enable it manually.
        console.log(`[HDR] ${hdrTransferPreset.toUpperCase()} preset on HDR display — defaulting tone mapping OFF`);
        applyAutoToneMappingPreset(context, hdrAutoState, { enabled: false, operator: 'off' });
      } else if (isGainMapHDR) {
        // Adaptive HDR gainmap stills are already authored for headroom-aware
        // display rendering. Keep tone mapping OFF by default to avoid applying
        // a second global curve (e.g. ACES), which diverges from macOS Preview.
        console.log(`[HDR] Gainmap HDR (${formatName}) on HDR display — defaulting tone mapping OFF`);
        applyAutoToneMappingPreset(context, hdrAutoState, { enabled: false, operator: 'off' });
      } else if (isFileHDR) {
        // Scene-linear HDR files (for example EXR) on HDR display have no
        // inherent dynamic-range compression. Content peaks (e.g. 20x SDR white)
        // often far exceed display headroom (3-6x). Without tone mapping,
        // mid-tones are crushed and highlights clip hard.
        console.log(`[HDR] HDR file (${formatName}) on HDR display — enabling ACES tone mapping`);
        applyAutoToneMappingPreset(context, hdrAutoState, { enabled: true, operator: 'aces' });
      } else {
        // HDR video with unknown transfer metadata: keep tone mapping off by default.
        console.log('[HDR] HDR video on HDR display (unknown transfer) — defaulting tone mapping OFF');
        applyAutoToneMappingPreset(context, hdrAutoState, { enabled: false, operator: 'off' });
      }

      histogram.setHDRMode(true, Math.max(headroom, 4.0));
      histogram.setHDRAutoFit(true);
      setScopesHDRMode(true, Math.max(headroom, 4.0));
      setScopesHDRAutoFit(true);
      syncScopesHeadroomAsync(context, source, histogram);
    } else {
      // SDR display: apply ACES tone mapping to compress HDR into the displayable range.
      // No extra creative gamma: the display transfer (sRGB by default) already
      // encodes the linear result, so an additional 2.2 would double-encode it
      // and wash the picture out.
      // Scopes still analyze HDR source data (float readback) to show full dynamic range.
      console.log(`[HDR] Detected HDR content (format: ${formatName}), SDR display — applying ACES tone mapping`);
      applyAutoToneMappingPreset(context, hdrAutoState, { enabled: true, operator: 'aces' });
      // Enable HDR scope mode even on SDR displays so scopes can analyze source HDR values
      const defaultHeadroom = 4.0;
      histogram.setHDRMode(true, defaultHeadroom);
      histogram.setHDRAutoFit(true);
      setScopesHDRMode(true, defaultHeadroom);
      setScopesHDRAutoFit(true);
    }
  } else {
    // Leaving HDR content: clear only auto-applied HDR overrides to avoid
    // leaking them into SDR renders without clobbering manual user edits.
    maybeResetAutoHDROverridesForSDR(context, hdrAutoState);
    histogram.setHDRMode(false);
    histogram.setHDRAutoFit(false);
    setScopesHDRMode(false);
    setScopesHDRAutoFit(false);
  }

  // GTO store and stack updates
  if (!session.gtoData) {
    context.getPersistenceManager().setGTOStore(null);
  }
  updateStackControlSources();
  context.getViewer().initPrerenderBuffer();
  // Update EXR layer selector if this is an EXR file with multiple layers
  updateEXRLayers();

  // Wire EXR window overlay: extract dataWindow/displayWindow from IPImage attributes
  const exrOverlay = context.getViewer().getEXRWindowOverlay();
  const fileSource = source?.fileSourceNode;
  const ipImageSource = fileSource as
    | {
        getIPImage?: () => {
          metadata?: { attributes?: { dataWindow?: EXRBox2i; displayWindow?: EXRBox2i; exrDamage?: EXRDamage } };
        } | null;
      }
    | undefined;
  const ipImage = typeof ipImageSource?.getIPImage === 'function' ? ipImageSource.getIPImage() : null;
  const attrs = ipImage?.metadata?.attributes;
  if (attrs && attrs.dataWindow && attrs.displayWindow) {
    exrOverlay.setWindows(attrs.dataWindow, attrs.displayWindow);
  } else {
    exrOverlay.clearWindows();
  }

  if (attrs?.exrDamage) {
    const { missingBlocks, totalBlocks } = attrs.exrDamage;
    const percent = Math.min(99, Math.max(1, Math.round((missingBlocks / totalBlocks) * 100)));
    showToast(`"${source?.name}" is damaged or unfinished: ${percent}% of the image is missing and shown empty.`, {
      type: 'warning',
      duration: 8000,
    });
  }

  // Auto-play sequences when the preference is enabled.
  if (autoPlayOnLoad) {
    const sess = context.getSession();
    if (sess.frameCount > 1 && !sess.isPlaying) {
      sess.play();
    }
  }

  // Use double-RAF to update scopes after the viewer has rendered the new source.
  // This is more robust than setTimeout(100) as it's frame-aligned.
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      updateHistogram();
      updateWaveform();
      updateVectorscope();
      updateGamutDiagram?.();
    });
  });
}

/**
 * Update available sources for the stack control.
 * Called when sources are loaded or changed.
 */
export function updateStackControlSources(context: SessionBridgeContext): void {
  const session = context.getSession();
  const sources = session.allSources.map((source, index) => ({
    index,
    name: source.name,
  }));
  context.getStackControl().setAvailableSources(sources);
}

/** What the layer menu needs from a source: a single EXR file or an EXR sequence. */
interface EXRLayerTarget {
  layers: EXRLayerInfo[];
  getLayer(): string | null;
  setLayer(layer: string | null, remapping: EXRChannelRemapping | null): Promise<boolean>;
}

function getEXRLayerTarget(context: SessionBridgeContext): EXRLayerTarget | null {
  const session = context.getSession();
  const source = session.currentSource;

  const fileSource = source?.fileSourceNode;
  if (fileSource && typeof fileSource.getEXRLayers === 'function') {
    return {
      layers: fileSource.getEXRLayers() ?? [],
      getLayer: () => fileSource.getCurrentEXRLayer(),
      setLayer: (layer, remapping) => fileSource.setEXRLayer(layer, remapping ?? undefined),
    };
  }

  const info = source?.type === 'sequence' ? source.sequenceInfo : undefined;
  if (info?.exrLayers) {
    const frames = info.frames;
    return {
      layers: info.exrLayers,
      getLayer: () => getSequenceEXRLayer(frames),
      setLayer: (layer, remapping) => {
        // The timeline counts missing frames, the list of frames does not
        const frameNumber = info.startFrame + session.currentFrame - 1;
        const next = frames.findIndex((frame) => frame.frameNumber >= frameNumber);
        return setSequenceEXRLayer(
          frames,
          layer || remapping
            ? { ...(layer ? { layer } : {}), ...(remapping ? { channelRemapping: remapping } : {}) }
            : undefined,
          next === -1 ? frames.length - 1 : next,
          session.isPlaying ? getSequencePlaybackDownscale(frames) : 1,
        );
      },
    };
  }
  return null;
}

/**
 * Update the layer menu when a file is loaded or another source is shown.
 */
export function updateEXRLayers(context: SessionBridgeContext): void {
  const target = getEXRLayerTarget(context);
  if (target && target.layers.length > 0) {
    context.getChannelSelect().setEXRLayers(target.layers, target.getLayer());
  } else {
    context.getChannelSelect().clearEXRLayers();
  }
}

/**
 * Handle EXR layer change from ChannelSelect.
 */
export async function handleEXRLayerChange(
  context: SessionBridgeContext,
  layerName: string | null,
  remapping: EXRChannelRemapping | null,
  scheduleUpdateScopes: () => void,
): Promise<void> {
  const source = context.getSession().currentSource;
  const target = getEXRLayerTarget(context);
  if (!target) return;

  try {
    const changed = await target.setLayer(layerName, remapping);
    if (changed) {
      // Refresh the viewer
      context.getViewer().refresh();
      scheduleUpdateScopes();
    }
  } catch (err) {
    logger.error('Failed to change EXR layer:', err);
    const reason = err instanceof Error ? err.message : String(err);
    showToast(`Could not show the layer "${layerName ?? target.layers[0]?.name ?? 'RGBA'}": ${reason}`, {
      type: 'error',
      duration: 8000,
    });

    // The picture is still the previous layer, so the menu goes back to it,
    // unless another file or layer has been chosen meanwhile
    const channelSelect = context.getChannelSelect();
    if (context.getSession().currentSource === source && channelSelect.getEXRLayerState().selectedLayer === layerName) {
      channelSelect.setEXRLayers(target.layers, target.getLayer());
    }
  }
}
