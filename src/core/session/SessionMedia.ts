import { EventEmitter, type EventMap } from '../../utils/EventEmitter';
import {
  createSequenceInfo,
  createSequenceInfoFromPattern,
  isSequencePattern,
  loadFrameImage,
  findNearestLoadedFrame,
  preloadFrames,
  releaseDistantFrames,
  getSequencePlaybackDownscale,
  disposeSequence,
  buildFrameNumberMap,
  getSequenceFrameRange,
} from '../../utils/media/SequenceLoader';
import { VideoSourceNode } from '../../nodes/sources/VideoSourceNode';
import { FileSourceNode } from '../../nodes/sources/FileSourceNode';
import { ProceduralSourceNode, parseMovieProc } from '../../nodes/sources/ProceduralSourceNode';
import { SequenceSourceNodeWrapper } from './loaders/SequenceRepresentationLoader';
import type { PatternName, ProceduralSourceOptions } from '../../nodes/sources/ProceduralSourceNode';
import type { HDRResizeTier } from '../../utils/media/HDRFrameResizer';
import type { MediaSource, UnsupportedCodecInfo } from './SessionTypes';
import { resolveRangeOnSourceSwitch, sourceDrivesFps } from './sourceActivation';
import type { IPImage } from '../../core/image/Image';
import type { GTOParseResult } from './GTOGraphLoader';
import { Logger } from '../../utils/Logger';
import { detectMediaTypeFromFile, detectMediaTypeFromFileBytes } from '../../utils/media/SupportedMediaFormats';
import { MediaRepresentationManager } from './MediaRepresentationManager';
import type { MediaCacheManager, CacheEntryMeta } from '../../cache/MediaCacheManager';
import { computeCacheKey } from '../../cache/MediaCacheKey';
import { imageLoadFailedMessage, videoLoadFailedMessage } from './mediaLoadErrorMessages';
import type {
  AddRepresentationConfig,
  MediaRepresentation,
  SwitchRepresentationOptions,
} from '../types/representation';

const log = new Logger('SessionMedia');

export interface SessionMediaEvents extends EventMap {
  sourceLoadingStarted: { name: string };
  sourceLoaded: MediaSource;
  sourceLoadFailed: { name: string };
  durationChanged: number;
  currentSourceChanged: number;
  unsupportedCodec: UnsupportedCodecInfo;
  hdrDowngraded: { filename: string };
  representationChanged: {
    sourceIndex: number;
    previousRepId: string | null;
    newRepId: string;
    representation: MediaRepresentation;
    mappedFrame?: number;
  };
  representationError: {
    sourceIndex: number;
    repId: string;
    error: string;
    userInitiated: boolean;
  };
  fallbackActivated: {
    sourceIndex: number;
    failedRepId: string;
    fallbackRepId: string;
    fallbackRepresentation: MediaRepresentation;
  };
}

/** fps / out point set by a video load before its frame index was built. */
interface ProvisionalVideoTiming {
  fps: number;
  outPoint: number;
}

export interface SessionMediaHost {
  /** Get current fps from playback */
  getFps(): number;
  /** Get current frame from playback */
  getCurrentFrame(): number;
  /** Set fps on playback */
  setFps(fps: number): void;
  /** Set in-point on playback */
  setInPoint(value: number): void;
  /** Set out-point on playback */
  setOutPoint(value: number): void;
  /** Get current in-point from playback */
  getInPoint(): number;
  /** Get current out-point from playback */
  getOutPoint(): number;
  /** Set current frame on playback */
  setCurrentFrame(value: number): void;
  /** Pause playback (when adding source) */
  pause(): void;
  /** Resume playback */
  play(): void;
  /** Check if playing */
  getIsPlaying(): boolean;
  /** Get muted state for video element init */
  getMuted(): boolean;
  /** Get effective volume for video element init */
  getEffectiveVolume(): number;
  /** Apply preservesPitch to a new video element */
  initVideoPreservesPitch(video: HTMLVideoElement): void;
  /** A/B auto-assign callback */
  onSourceAdded(count: number): { currentSourceIndex: number; emitEvent: boolean };
  /** Emit A/B changed event */
  emitABChanged(idx: number): void;
  /** Load audio from video element */
  loadAudioFromVideo(video: HTMLVideoElement, volume: number, muted: boolean): void;
  /** Clear stale graph data when new media is loaded */
  clearGraphData(): void;
  /** Emit fpsChanged event */
  emitFpsChanged(fps: number): void;
  /** Emit inOutChanged event */
  emitInOutChanged(inPoint: number, outPoint: number): void;
}

export class SessionMedia extends EventEmitter<SessionMediaEvents> {
  private _host: SessionMediaHost | null = null;
  private _sources: MediaSource[] = [];
  private _currentSourceIndex = 0;
  private _hdrResizeTier: HDRResizeTier = 'none';
  private _proceduralCounter = 0;
  private _cacheManager: MediaCacheManager | null = null;

  // Guard to suppress duplicate sourceLoadingStarted in fallback paths
  private _suppressNextLoadingStarted = false;

  /** Representation manager for per-source media representation switching */
  private _representationManager = new MediaRepresentationManager();

  /** Original source identity fields saved before representation overwrite, keyed by source index */
  private _originalSourceIdentity = new Map<number, { name: string; url: string }>();

  /** Public accessor for the representation manager */
  get representationManager(): MediaRepresentationManager {
    return this._representationManager;
  }

  setHost(host: SessionMediaHost): void {
    this._host = host;

    // Wire representation manager accessor
    this._representationManager.setAccessor({
      getRepresentations: (sourceIndex: number) => {
        const source = this._sources[sourceIndex];
        if (!source) return null;
        if (!source.representations) {
          source.representations = [];
        }
        return source.representations;
      },
      getActiveRepresentationIndex: (sourceIndex: number) => {
        const source = this._sources[sourceIndex];
        return source?.activeRepresentationIndex ?? -1;
      },
      setActiveRepresentationIndex: (sourceIndex: number, repIndex: number) => {
        const source = this._sources[sourceIndex];
        if (source) {
          source.activeRepresentationIndex = repIndex;
        }
      },
      applyRepresentationShim: (sourceIndex: number, representation: MediaRepresentation | null) => {
        this.applyRepresentationShim(sourceIndex, representation);
      },
      getHDRResizeTier: () => this._hdrResizeTier,
      getCurrentFrame: () => this._host?.getCurrentFrame() ?? 1,
      isSequenceSource: (sourceIndex: number) => {
        const source = this._sources[sourceIndex];
        return source?.type === 'sequence';
      },
    });

    // Forward representation manager events
    this._representationManager.on('representationChanged', (data) => {
      if (data.mappedFrame !== undefined && this._host) {
        this._host.setCurrentFrame(data.mappedFrame);
      }
      this.emit('representationChanged', data);
      // Emit currentSourceChanged so listeners can clear stale per-source state
      // (e.g. floating-window QC results). Only emit when the representation
      // switch is on the currently active source.
      if (data.sourceIndex === this._currentSourceIndex) {
        this.emit('currentSourceChanged', this._currentSourceIndex);
      }
    });
    this._representationManager.on('representationError', (data) => {
      this.emit('representationError', data);
    });
    this._representationManager.on('fallbackActivated', (data) => {
      this.emit('fallbackActivated', data);
      // Also emit currentSourceChanged on fallback activation for the active source,
      // since the rendered content has changed and per-source state may be stale.
      if (data.sourceIndex === this._currentSourceIndex) {
        this.emit('currentSourceChanged', this._currentSourceIndex);
      }
    });
  }

  /**
   * Set the OPFS media cache manager for background caching of loaded files.
   * When set, file-loading methods will cache raw bytes in OPFS for fast reload.
   */
  setCacheManager(cacheManager: MediaCacheManager): void {
    this._cacheManager = cacheManager;
  }

  /**
   * Emit sourceLoadingStarted unless suppressed by a fallback guard.
   * Used at the start of each loading method to signal that a load has begun.
   */
  private emitSourceLoadingStarted(name: string): void {
    if (this._suppressNextLoadingStarted) {
      this._suppressNextLoadingStarted = false;
      return;
    }
    this.emit('sourceLoadingStarted', { name });
  }

  // --- Source accessors ---

  get currentSource(): MediaSource | null {
    return this._sources[this._currentSourceIndex] ?? null;
  }

  get isSingleImage(): boolean {
    const source = this.currentSource;
    return source !== null && source.type === 'image';
  }

  get allSources(): MediaSource[] {
    return this._sources;
  }

  get sourceCount(): number {
    return this._sources.length;
  }

  getSourceByIndex(index: number): MediaSource | null {
    return this._sources[index] ?? null;
  }

  get currentSourceIndex(): number {
    return this._currentSourceIndex;
  }

  /** @internal Direct index mutation for cross-service coordination (ABCompareManager) */
  setCurrentSourceIndexInternal(index: number): void {
    this._currentSourceIndex = index;
  }

  /** @internal Reset sources without dispose — for test setup only */
  resetSourcesInternal(sources?: MediaSource[]): void {
    this._sources = sources ?? [];
    this._currentSourceIndex = 0;
  }

  /**
   * Clear all loaded media sources, releasing associated resources.
   * Used before loading a new project to avoid importing on top of the current session (fix #121).
   */
  clearSources(): void {
    for (const source of this._sources) {
      if (source.url?.startsWith('blob:')) {
        URL.revokeObjectURL(source.url);
      }
      if (source.fileSourceNode) {
        source.fileSourceNode.dispose();
      }
      if (source.proceduralSourceNode) {
        source.proceduralSourceNode.dispose();
      }
      if (source.element instanceof HTMLVideoElement) {
        source.element.pause();
        source.element.removeAttribute('src');
        source.element.load();
      }
      this.disposeSequenceSource(source);
      this.disposeVideoSource(source);
    }
    this._sources = [];
    this._currentSourceIndex = 0;
  }

  get hdrResizeTier(): HDRResizeTier {
    return this._hdrResizeTier;
  }

  setHDRResizeTier(tier: HDRResizeTier): void {
    this._hdrResizeTier = tier;
  }

  // --- Source management ---

  /**
   * Add a source to the session and auto-configure A/B compare.
   * When the second source is added, it automatically becomes source B.
   */
  addSource(source: MediaSource): void {
    // Pause playback before adding new source to prevent timing state corruption
    if (this._host!.getIsPlaying()) {
      this._host!.pause();
    }

    this._sources.push(source);
    this._currentSourceIndex = this._sources.length - 1;

    // Delegate auto-assignment of A/B to ABCompareManager
    const abResult = this._host!.onSourceAdded(this._sources.length);
    if (abResult.emitEvent) {
      this._currentSourceIndex = abResult.currentSourceIndex;
      this._host!.emitABChanged(this._currentSourceIndex);
    }
  }

  setCurrentSource(index: number): void {
    if (index < 0 || index >= this._sources.length) return;
    // Re-selecting the active source is a no-op: it must not wipe the
    // restored in/out range or frame.
    if (index === this._currentSourceIndex) return;

    const host = this._host!;
    const previousSource = this.currentSource;
    if (previousSource?.type === 'video' && previousSource.element instanceof HTMLVideoElement) {
      previousSource.element.pause();
    }
    const previousState = {
      inPoint: host.getInPoint(),
      outPoint: host.getOutPoint(),
      currentFrame: host.getCurrentFrame(),
    };

    this._currentSourceIndex = index;
    const newSource = this.currentSource!;
    const next = resolveRangeOnSourceSwitch(
      previousState,
      previousSource?.duration ?? newSource.duration,
      newSource.duration,
    );
    if (sourceDrivesFps(newSource) && newSource.fps !== host.getFps()) {
      host.setFps(newSource.fps);
      host.emitFpsChanged(newSource.fps);
    }
    host.setOutPoint(next.outPoint);
    host.setInPoint(next.inPoint);
    host.setCurrentFrame(next.currentFrame);
    this.emit('durationChanged', newSource.duration);
    host.emitInOutChanged(next.inPoint, next.outPoint);
    this.emit('currentSourceChanged', index);
  }

  /**
   * Apply a freshly added source's range (and optionally fps) to playback,
   * but only when that source is the one now being shown. Adding source B
   * while A stays current must leave A's in/out, frame and fps alone.
   * Returns whether the range was applied.
   */
  private applyAddedSourceRange(source: MediaSource, duration: number, fps?: number): boolean {
    if (this.currentSource !== source) return false;
    const host = this._host!;
    if (fps !== undefined) {
      host.setFps(fps);
      host.emitFpsChanged(fps);
    }
    host.setInPoint(1);
    host.setOutPoint(duration);
    host.setCurrentFrame(1);
    return true;
  }

  // --- Procedural source loading ---

  private generateUniqueSourceName(pattern: string, width: number, height: number): string {
    this._proceduralCounter++;
    if (this._proceduralCounter === 1) {
      return `${pattern} (${width}x${height})`;
    }
    return `${pattern} #${this._proceduralCounter} (${width}x${height})`;
  }

  /**
   * Load a procedural test pattern as a source.
   */
  loadProceduralSource(pattern: PatternName, options?: ProceduralSourceOptions): void {
    this._host!.clearGraphData();
    this.emitSourceLoadingStarted(pattern);

    try {
      const width = options?.width ?? 1920;
      const height = options?.height ?? 1080;
      const fps = options?.fps ?? this._host!.getFps();
      const duration = options?.duration ?? 1;

      const node = new ProceduralSourceNode();
      node.loadPattern(pattern, width, height, {
        color: options?.color,
        direction: options?.direction,
        cellSize: options?.cellSize,
        steps: options?.steps,
        fps,
        duration,
      });

      const metadata = node.getMetadata();
      const sourceName = this.generateUniqueSourceName(pattern, metadata.width, metadata.height);

      const source: MediaSource = {
        type: 'image',
        name: sourceName,
        url: `movieproc://${pattern}`,
        width: metadata.width,
        height: metadata.height,
        duration,
        fps,
        proceduralSourceNode: node,
      };

      this.addSource(source);
      const isCurrent = this.applyAddedSourceRange(source, duration);

      this.emit('sourceLoaded', source);
      if (isCurrent) this.emit('durationChanged', duration);
    } catch (err) {
      this.emit('sourceLoadFailed', { name: pattern });
      throw err;
    }
  }

  /**
   * Load a procedural source from a .movieproc URL string.
   */
  loadMovieProc(url: string): void {
    this._host!.clearGraphData();
    this.emitSourceLoadingStarted(url);

    try {
      const params = parseMovieProc(url);
      const node = new ProceduralSourceNode();
      node.loadFromMovieProc(url);

      const metadata = node.getMetadata();
      const sourceName = this.generateUniqueSourceName(params.pattern, metadata.width, metadata.height);

      const source: MediaSource = {
        type: 'image',
        name: sourceName,
        url,
        width: metadata.width,
        height: metadata.height,
        duration: metadata.duration,
        fps: metadata.fps,
        proceduralSourceNode: node,
      };

      this.addSource(source);
      const isCurrent = this.applyAddedSourceRange(source, metadata.duration);

      this.emit('sourceLoaded', source);
      if (isCurrent) this.emit('durationChanged', metadata.duration);
    } catch (err) {
      this.emit('sourceLoadFailed', { name: url });
      throw err;
    }
  }

  // --- Loading methods ---

  async loadFile(file: File): Promise<void> {
    this._host!.clearGraphData();
    let type = this.getMediaType(file);

    // When MIME/extension detection fails, attempt magic-number sniffing
    // against the decoder registry before rejecting.
    if (type === 'unknown') {
      type = await detectMediaTypeFromFileBytes(file);
    }

    if (type === 'unknown') {
      const ext = file.name.includes('.') ? file.name.split('.').pop() : '(none)';
      log.warn(`Unsupported file type: ${file.name} (extension: .${ext})`);
      throw new Error(
        `Unsupported file type: ${file.name} (.${ext} is not a recognized image or video format, and the file contents were not recognized either)`,
      );
    }

    if (type === 'video') {
      await this.loadVideoFile(file);
    } else if (type === 'image') {
      await this.loadImageFile(file);
    }
  }

  private getMediaType(file: File): 'image' | 'video' | 'unknown' {
    return detectMediaTypeFromFile(file);
  }

  async loadImage(name: string, url: string): Promise<void> {
    this._host!.clearGraphData();
    this.emitSourceLoadingStarted(name);
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';

      img.onload = () => {
        if (!this._host) return;
        const source: MediaSource = {
          type: 'image',
          name,
          url,
          width: img.width,
          height: img.height,
          duration: 1,
          fps: this._host!.getFps(),
          element: img,
        };

        this.addSource(source);
        const isCurrent = this.applyAddedSourceRange(source, 1);

        this.emit('sourceLoaded', source);
        if (isCurrent) this.emit('durationChanged', 1);
        resolve();
      };

      img.onerror = () => {
        this.emit('sourceLoadFailed', { name });
        reject(new Error(imageLoadFailedMessage(name)));
      };

      img.src = url;
    });
  }

  async loadImageFile(file: File): Promise<void> {
    this._host!.clearGraphData();
    this.emitSourceLoadingStarted(file.name);

    try {
      const fileSourceNode = new FileSourceNode(file.name);
      await fileSourceNode.loadFile(file);

      log.info(
        `Image loaded via FileSourceNode: ${file.name}, isHDR=${fileSourceNode.isHDR()}, format=${fileSourceNode.formatName ?? 'standard'}`,
      );

      const source: MediaSource = {
        type: 'image',
        name: file.name,
        url: fileSourceNode.properties.getValue<string>('url') || '',
        width: fileSourceNode.width,
        height: fileSourceNode.height,
        duration: 1,
        fps: this._host!.getFps(),
        fileSourceNode,
      };

      this.addSource(source);
      const isCurrent = this.applyAddedSourceRange(source, 1);

      this.emit('sourceLoaded', source);
      if (isCurrent) this.emit('durationChanged', 1);

      // Cache file in OPFS for fast reload across sessions
      this.cacheFileInBackground(file, source);
    } catch (err) {
      log.warn(`FileSourceNode loading failed for ${file.name}, falling back to HTMLImageElement:`, err);
      // Suppress the next loadingStarted from loadImage to avoid double-counting
      this._suppressNextLoadingStarted = true;
      let url: string | undefined;
      try {
        url = URL.createObjectURL(file);
        await this.loadImage(file.name, url);
      } catch (fallbackErr) {
        if (url) {
          URL.revokeObjectURL(url);
        } else {
          // createObjectURL failed — loadImage was never called
          this.emit('sourceLoadFailed', { name: file.name });
        }
        // If url exists, loadImage already emitted sourceLoadFailed.
        // Surface the file name and the primary decoder's reason instead of
        // the fallback loader's opaque blob-URL error.
        throw new Error(imageLoadFailedMessage(file.name, err), { cause: fallbackErr });
      } finally {
        this._suppressNextLoadingStarted = false;
      }
    }
  }

  async loadEXRFile(file: File): Promise<void> {
    this._host!.clearGraphData();
    this.emitSourceLoadingStarted(file.name);

    const buffer = await file.arrayBuffer();
    const url = URL.createObjectURL(file);

    try {
      const fileSourceNode = new FileSourceNode(file.name);
      await fileSourceNode.loadFromEXR(buffer, file.name, url, url);

      const source: MediaSource = {
        type: 'image',
        name: file.name,
        url,
        width: fileSourceNode.width,
        height: fileSourceNode.height,
        duration: 1,
        fps: this._host!.getFps(),
        fileSourceNode,
      };

      this.addSource(source);
      const isCurrent = this.applyAddedSourceRange(source, 1);

      this.emit('sourceLoaded', source);
      if (isCurrent) this.emit('durationChanged', 1);

      // Cache file in OPFS for fast reload across sessions
      this.cacheFileInBackground(file, source);
    } catch (err) {
      URL.revokeObjectURL(url);
      this.emit('sourceLoadFailed', { name: file.name });
      throw err;
    }
  }

  async loadVideo(name: string, url: string): Promise<void> {
    this._host!.clearGraphData();
    this.emitSourceLoadingStarted(name);
    return new Promise((resolve, reject) => {
      const video = document.createElement('video');
      video.crossOrigin = 'anonymous';
      video.preload = 'auto';
      video.muted = this._host!.getMuted();
      video.volume = this._host!.getEffectiveVolume();
      video.loop = false;
      video.playsInline = true;
      this._host!.initVideoPreservesPitch(video);

      video.oncanplay = () => {
        video.oncanplay = null;
        if (!this._host) return;

        const duration = Math.ceil(video.duration * this._host!.getFps());

        const source: MediaSource = {
          type: 'video',
          name,
          url,
          width: video.videoWidth,
          height: video.videoHeight,
          duration,
          fps: this._host!.getFps(),
          element: video,
        };

        this._host!.loadAudioFromVideo(video, this._host!.getEffectiveVolume(), this._host!.getMuted());

        this.addSource(source);
        const isCurrent = this.applyAddedSourceRange(source, duration);

        this.emit('sourceLoaded', source);
        if (isCurrent) this.emit('durationChanged', duration);
        resolve();
      };

      video.onerror = (e) => {
        log.error('Video load error:', e);
        this.emit('sourceLoadFailed', { name });
        reject(new Error(videoLoadFailedMessage(name, video.error)));
      };

      video.src = url;
      video.load();
    });
  }

  async loadVideoFile(file: File): Promise<void> {
    this._host!.clearGraphData();
    this.emitSourceLoadingStarted(file.name);

    try {
      const videoSourceNode = new VideoSourceNode(file.name);
      const loadResult = await videoSourceNode.loadFile(file, this._host!.getFps(), this._hdrResizeTier);

      if (loadResult.unsupportedCodecError) {
        this.emit('unsupportedCodec', {
          filename: file.name,
          codec: loadResult.codec ?? null,
          codecFamily: loadResult.codecFamily ?? 'unknown',
          error: loadResult.unsupportedCodecError,
        });
      }

      if (loadResult.hdrDowngraded) {
        this.emit('hdrDowngraded', { filename: file.name });
      }

      const metadata = videoSourceNode.getMetadata();
      const duration = metadata.duration;

      const url = URL.createObjectURL(file);
      const video = document.createElement('video');
      video.crossOrigin = 'anonymous';
      video.preload = 'auto';
      video.muted = this._host!.getMuted();
      video.volume = this._host!.getEffectiveVolume();
      video.loop = false;
      video.playsInline = true;
      this._host!.initVideoPreservesPitch(video);

      await new Promise<void>((resolve, reject) => {
        video.oncanplay = () => {
          video.oncanplay = null;
          resolve();
        };
        video.onerror = () => reject(new Error(videoLoadFailedMessage(file.name, video.error)));
        video.src = url;
        video.load();
      });

      const source: MediaSource = {
        type: 'video',
        name: file.name,
        url,
        width: metadata.width,
        height: metadata.height,
        duration,
        fps: this._host!.getFps(),
        element: video,
        videoSourceNode,
      };

      this._host!.loadAudioFromVideo(video, this._host!.getEffectiveVolume(), this._host!.getMuted());

      this.addSource(source);
      const isCurrent = this.applyAddedSourceRange(source, duration);

      if (videoSourceNode.isUsingMediabunny()) {
        videoSourceNode.preloadFrames(1).catch((err) => {
          log.warn('Initial frame preload error:', err);
        });

        this.detectVideoFpsAndDuration(source, videoSourceNode, this.captureProvisionalTiming());
      }

      this.emit('sourceLoaded', source);
      if (isCurrent) this.emit('durationChanged', duration);

      // Cache file in OPFS for fast reload across sessions
      this.cacheFileInBackground(file, source);
    } catch (err) {
      this.emit('sourceLoadFailed', { name: file.name });
      throw err;
    }
  }

  /**
   * Snapshot the fps / out point a video load set before its frame index is
   * built, so the background detection can tell whether they were changed
   * (by the user or a project restore) in the meantime.
   */
  private captureProvisionalTiming(): ProvisionalVideoTiming {
    return { fps: this._host!.getFps(), outPoint: this._host!.getOutPoint() };
  }

  private async detectVideoFpsAndDuration(
    source: MediaSource,
    videoSourceNode: VideoSourceNode,
    provisional: ProvisionalVideoTiming,
  ): Promise<void> {
    try {
      const [detectedFps, actualFrameCount] = await Promise.all([
        videoSourceNode.getDetectedFps(),
        videoSourceNode.getActualFrameCount(),
      ]);

      // Guard: bail out if disposed while awaiting detection
      if (!this._host) return;

      if (detectedFps !== null) {
        source.fps = detectedFps;
        log.debug(`Video FPS detected: ${detectedFps}`);
      }

      const estimatedDuration = source.duration;
      if (actualFrameCount > 0) {
        source.duration = actualFrameCount;
        log.debug(`Video frame count: ${actualFrameCount}`);
      }

      const isCurrentSource = this.currentSource === source;

      if (isCurrentSource) {
        // Only replace the provisional values; never clobber an fps or out
        // point the user/project set while the index was being built.
        const fpsUntouched = this._host.getFps() === provisional.fps;
        if (detectedFps !== null && fpsUntouched && detectedFps !== this._host.getFps()) {
          this._host.setFps(detectedFps);
          this._host.emitFpsChanged(detectedFps);
        }

        if (actualFrameCount > 0) {
          const currentOut = this._host.getOutPoint();
          // Only move an out point that still sits at the estimated end; a
          // range the user or a restored project set is kept, unless it now
          // lies past the last real frame.
          const outUntouched = currentOut === estimatedDuration || currentOut === provisional.outPoint;
          const nextOut = outUntouched ? actualFrameCount : Math.min(currentOut, actualFrameCount);
          this.emit('durationChanged', actualFrameCount);
          if (nextOut !== currentOut) {
            this._host.setOutPoint(nextOut);
            this._host.emitInOutChanged(this._host.getInPoint(), nextOut);
          }
        }
      }
    } catch (err) {
      log.warn('Failed to detect video FPS/duration:', err);
    }
  }

  async loadSequence(files: File[], fps?: number): Promise<void> {
    this._host!.clearGraphData();
    const sequenceName = files[0]?.name ?? 'sequence';
    this.emitSourceLoadingStarted(sequenceName);

    try {
      const sequenceInfo = await createSequenceInfo(files, fps ?? this._host!.getFps());
      if (!sequenceInfo) {
        throw new Error('No valid image sequence found in the selected files');
      }

      const frameRange = getSequenceFrameRange(sequenceInfo);
      const source: MediaSource = {
        type: 'sequence',
        name: sequenceInfo.name,
        url: '',
        width: sequenceInfo.width,
        height: sequenceInfo.height,
        duration: frameRange,
        fps: sequenceInfo.fps,
        sequenceInfo,
        sequenceFrames: sequenceInfo.frames,
        sequenceFrameMap: buildFrameNumberMap(sequenceInfo.frames),
        element: sequenceInfo.frames[0]?.image,
      };

      this.addSource(source);
      const isCurrent = this.applyAddedSourceRange(source, frameRange, sequenceInfo.fps);

      this.emit('sourceLoaded', source);
      if (isCurrent) this.emit('durationChanged', frameRange);

      preloadFrames(sequenceInfo.frames, 0, 10);
    } catch (err) {
      this.emit('sourceLoadFailed', { name: sequenceName });
      throw err;
    }
  }

  /**
   * Load a frame sequence from a URL pattern (e.g. `/path/shot.####.exr`).
   *
   * Parses the pattern to extract the frame placeholder, expands it across the
   * given frame range, and creates a sequence source.  The first frame is
   * fetched to determine dimensions; subsequent frames are loaded on demand.
   *
   * @param name - Display name for the source
   * @param pattern - URL/path with frame placeholder (`####`, `%04d`, or `@@@@`)
   * @param startFrame - First frame number (inclusive)
   * @param endFrame - Last frame number (inclusive)
   * @param fps - Frame rate (default: session fps)
   */
  async loadImageSequenceFromPattern(
    name: string,
    pattern: string,
    startFrame: number,
    endFrame: number,
    fps?: number,
  ): Promise<void> {
    this._host!.clearGraphData();
    this.emitSourceLoadingStarted(name);

    const effectiveFps = fps ?? this._host!.getFps();

    try {
      const sequenceInfo = await createSequenceInfoFromPattern(pattern, startFrame, endFrame, effectiveFps);
      sequenceInfo.name = name;

      const frameRange = getSequenceFrameRange(sequenceInfo);
      const source: MediaSource = {
        type: 'sequence',
        name,
        url: pattern,
        width: sequenceInfo.width,
        height: sequenceInfo.height,
        duration: frameRange,
        fps: sequenceInfo.fps,
        sequenceInfo,
        sequenceFrames: sequenceInfo.frames,
        sequenceFrameMap: buildFrameNumberMap(sequenceInfo.frames),
        element: sequenceInfo.frames[0]?.image,
      };

      this.addSource(source);
      const isCurrent = this.applyAddedSourceRange(source, frameRange, sequenceInfo.fps);

      this.emit('sourceLoaded', source);
      if (isCurrent) this.emit('durationChanged', frameRange);

      log.info(
        `Sequence loaded from pattern: ${pattern} [${startFrame}-${endFrame}], ${frameRange} frames @ ${effectiveFps}fps`,
      );
    } catch (err) {
      this.emit('sourceLoadFailed', { name });
      throw err;
    }
  }

  /**
   * Load a sequence from a pattern string like `shot.####.exr`, `frame.%04d.exr`,
   * or `render.@@@@.exr`. Derives a display name from the pattern and delegates
   * to `loadImageSequenceFromPattern`.
   *
   * @param pattern - A path/filename with a frame placeholder (`####`, `%04d`, or `@@@@`)
   * @param startFrame - First frame number (inclusive, default: 1)
   * @param endFrame - Last frame number (inclusive, default: 100)
   * @param fps - Frame rate (default: session fps)
   */
  async loadSequenceFromPatternString(
    pattern: string,
    startFrame: number = 1,
    endFrame: number = 100,
    fps?: number,
  ): Promise<void> {
    if (!isSequencePattern(pattern)) {
      throw new Error(`Not a valid sequence pattern: ${pattern}`);
    }

    const patternFilename = pattern.split('/').pop() ?? pattern;
    const name =
      patternFilename
        .replace(/##+/g, '')
        .replace(/%\d*d/g, '')
        .replace(/@+/g, '')
        .replace(/[._-]?\.[^.]+$/, '')
        .replace(/[._-]$/, '') || 'sequence';

    return this.loadImageSequenceFromPattern(name, pattern, startFrame, endFrame, fps);
  }

  /**
   * Load video sources from the graph nodes that have file data.
   * This enables mediabunny frame-accurate extraction for videos loaded from GTO.
   */
  async loadVideoSourcesFromGraph(result: GTOParseResult): Promise<void> {
    for (const [, node] of result.nodes) {
      if (node instanceof VideoSourceNode) {
        const file = node.properties.getValue('file') as File | undefined;
        const url = node.properties.getValue('url') as string | undefined;

        if (file) {
          log.debug(`Loading video source "${node.name}" from file: ${file.name}`);
          this.emitSourceLoadingStarted(node.name);

          try {
            await node.loadFile(file, this._host!.getFps());

            const metadata = node.getMetadata();
            const duration = metadata.duration;

            const blobUrl = URL.createObjectURL(file);
            const video = document.createElement('video');
            video.crossOrigin = 'anonymous';
            video.preload = 'auto';
            video.muted = this._host!.getMuted();
            video.volume = this._host!.getEffectiveVolume();
            video.loop = false;
            video.playsInline = true;
            this._host!.initVideoPreservesPitch(video);

            try {
              await new Promise<void>((resolve, reject) => {
                video.oncanplay = () => {
                  video.oncanplay = null;
                  resolve();
                };
                video.onerror = () => reject(new Error('Failed to load video element'));
                video.src = blobUrl;
                video.load();
              });
            } catch (err) {
              URL.revokeObjectURL(blobUrl);
              throw err;
            }

            const source: MediaSource = {
              type: 'video',
              name: node.name,
              url: blobUrl,
              width: metadata.width,
              height: metadata.height,
              duration,
              fps: this._host!.getFps(),
              element: video,
              videoSourceNode: node,
            };

            if (node.isUsingMediabunny()) {
              node.preloadFrames(1).catch((err) => {
                log.warn('Initial frame preload error:', err);
              });
            }

            this._host!.loadAudioFromVideo(video, this._host!.getEffectiveVolume(), this._host!.getMuted());

            this.addSource(source);

            // Only the source being shown sets the playback range; an added
            // B source must not overwrite A's in/out.
            const isCurrent = duration > 0 && this.applyAddedSourceRange(source, duration);

            if (node.isUsingMediabunny()) {
              this.detectVideoFpsAndDuration(source, node, this.captureProvisionalTiming());
            }

            this.emit('sourceLoaded', source);
            if (isCurrent) this.emit('durationChanged', duration);
          } catch (err) {
            this.emit('sourceLoadFailed', { name: node.name });
            throw err;
          }
        } else if (url) {
          log.debug(`Loading video source "${node.name}" from URL (no mediabunny): ${url}`);
          this.emitSourceLoadingStarted(node.name);

          try {
            await node.load(url, node.name, this._host!.getFps());

            const metadata = node.getMetadata();
            const duration = metadata.duration;

            const video = document.createElement('video');
            video.crossOrigin = 'anonymous';
            video.preload = 'auto';
            video.muted = this._host!.getMuted();
            video.volume = this._host!.getEffectiveVolume();
            video.loop = false;
            video.playsInline = true;
            this._host!.initVideoPreservesPitch(video);

            await new Promise<void>((resolve, reject) => {
              video.oncanplay = () => {
                video.oncanplay = null;
                resolve();
              };
              video.onerror = () => reject(new Error('Failed to load video element'));
              video.src = url;
              video.load();
            });

            const source: MediaSource = {
              type: 'video',
              name: node.name,
              url,
              width: metadata.width,
              height: metadata.height,
              duration,
              fps: this._host!.getFps(),
              element: video,
              videoSourceNode: node,
            };

            this._host!.loadAudioFromVideo(video, this._host!.getEffectiveVolume(), this._host!.getMuted());

            this.addSource(source);

            const isCurrent = duration > 0 && this.applyAddedSourceRange(source, duration);

            this.emit('sourceLoaded', source);
            if (isCurrent) this.emit('durationChanged', duration);
          } catch (err) {
            this.emit('sourceLoadFailed', { name: node.name });
            throw err;
          }
        }
      }
    }
  }

  // --- Frame cache access methods ---

  /**
   * Load a sequence frame. EXR and other float frames come reduced to their
   * playback size while playing and for frames away from the playhead. The
   * frame at the playhead comes at full size while paused, and any frame with
   * `fullSize` (exports).
   */
  async getSequenceFrameImage(frameIndex?: number, fullSize = false): Promise<ImageBitmap | null> {
    const source = this.currentSource;
    if (source?.type !== 'sequence' || !source.sequenceFrames) {
      return null;
    }

    const timelineFrame = frameIndex ?? this._host!.getCurrentFrame();
    const startFrame = source.sequenceInfo?.startFrame ?? 1;
    const frameNumber = startFrame + timelineFrame - 1;
    const frame = source.sequenceFrameMap?.get(frameNumber);
    if (!frame) return null;

    // A frame away from the playhead (timeline thumbnail, held frame) is loaded
    // on its own. Preloading around it would decode frames nobody looks at, and
    // releasing around it would drop the frame on screen.
    const currentFrame = this._host!.getCurrentFrame();
    const reduced = !fullSize && (this._host!.getIsPlaying() || timelineFrame !== currentFrame);
    const downscale = reduced ? getSequencePlaybackDownscale(source.sequenceFrames) : 1;
    if (timelineFrame !== currentFrame) {
      const current = source.sequenceFrameMap?.get(startFrame + currentFrame - 1);
      releaseDistantFrames(source.sequenceFrames, current?.index ?? currentFrame - 1, 20);
      return loadFrameImage(frame, undefined, downscale);
    }

    // loadFrameImage dispatches URL-backed frames (pattern loading) to URL
    // fetching and file-backed frames to the decoder pipeline.
    const image = await loadFrameImage(frame, undefined, downscale);
    // Release first: a full-size frame left by a pause is then preloaded at playback size.
    releaseDistantFrames(source.sequenceFrames, frame.index, 20);
    preloadFrames(source.sequenceFrames, frame.index, 5);

    return image;
  }

  getSequenceFrameSync(frameIndex?: number): ImageBitmap | null {
    const source = this.currentSource;
    if (source?.type !== 'sequence' || !source.sequenceFrames) {
      return null;
    }

    const timelineFrame = frameIndex ?? this._host!.getCurrentFrame();
    const startFrame = source.sequenceInfo?.startFrame ?? 1;
    const frameNumber = startFrame + timelineFrame - 1;
    const frame = source.sequenceFrameMap?.get(frameNumber);
    return frame?.image ?? null;
  }

  /**
   * Fallback image for a sequence cache miss: the loaded frame nearest to the
   * requested timeline frame. Never returns a released (closed) bitmap, unlike
   * `source.element`, which keeps pointing at frame 0's bitmap after release.
   */
  getNearestLoadedSequenceFrameSync(frameIndex?: number): ImageBitmap | null {
    const source = this.currentSource;
    if (source?.type !== 'sequence' || !source.sequenceFrames) {
      return null;
    }

    const timelineFrame = frameIndex ?? this._host!.getCurrentFrame();
    const startFrame = source.sequenceInfo?.startFrame ?? 1;
    const frameNumber = startFrame + timelineFrame - 1;
    const exact = source.sequenceFrameMap?.get(frameNumber);
    // Missing frame numbers have no entry; approximate the array position.
    const index = exact ? exact.index : timelineFrame - 1;
    return findNearestLoadedFrame(source.sequenceFrames, index)?.image ?? null;
  }

  getVideoFrameCanvas(frameIndex?: number): HTMLCanvasElement | OffscreenCanvas | ImageBitmap | null {
    const source = this.currentSource;
    if (source?.type !== 'video' || !source.videoSourceNode?.isUsingMediabunny()) {
      return null;
    }

    const frame = frameIndex ?? this._host!.getCurrentFrame();
    return source.videoSourceNode.getCachedFrameCanvas(frame);
  }

  isVideoHDR(): boolean {
    const source = this.currentSource;
    return source?.type === 'video' && source.videoSourceNode?.isHDR() === true;
  }

  getVideoHDRIPImage(frameIndex?: number): IPImage | null {
    const source = this.currentSource;
    if (source?.type !== 'video' || !source.videoSourceNode?.isHDR()) {
      return null;
    }
    const frame = frameIndex ?? this._host!.getCurrentFrame();
    return source.videoSourceNode.getCachedHDRIPImage(frame);
  }

  async fetchVideoHDRFrame(frameIndex?: number): Promise<void> {
    const source = this.currentSource;
    if (source?.type !== 'video' || !source.videoSourceNode?.isHDR()) {
      return;
    }
    const frame = frameIndex ?? this._host!.getCurrentFrame();
    await source.videoSourceNode.fetchHDRFrame(frame);
  }

  async preloadVideoHDRFrames(centerFrame?: number, ahead?: number, behind?: number): Promise<void> {
    const source = this.currentSource;
    if (source?.type !== 'video' || !source.videoSourceNode?.isHDR()) {
      return;
    }
    const frame = centerFrame ?? this._host!.getCurrentFrame();
    await source.videoSourceNode.preloadHDRFrames(frame, ahead, behind);
  }

  hasVideoFrameCached(frameIndex?: number): boolean {
    const source = this.currentSource;
    if (source?.type !== 'video' || !source.videoSourceNode?.isUsingMediabunny()) {
      return false;
    }

    const frame = frameIndex ?? this._host!.getCurrentFrame();
    return source.videoSourceNode.hasFrameCached(frame);
  }

  isUsingMediabunny(): boolean {
    return this.isSourceUsingMediabunny(this.currentSource);
  }

  isSourceBUsingMediabunny(sourceB: MediaSource | null): boolean {
    return this.isSourceUsingMediabunny(sourceB);
  }

  private isSourceUsingMediabunny(source: MediaSource | null): boolean {
    return source?.type === 'video' && source.videoSourceNode?.isUsingMediabunny() === true;
  }

  getSourceBFrameCanvas(
    sourceB: MediaSource | null,
    frameIndex?: number,
  ): HTMLCanvasElement | OffscreenCanvas | ImageBitmap | null {
    return this.getFrameCanvasForSource(sourceB, frameIndex);
  }

  private getFrameCanvasForSource(
    source: MediaSource | null,
    frameIndex?: number,
  ): HTMLCanvasElement | OffscreenCanvas | ImageBitmap | null {
    if (source?.type !== 'video' || !source.videoSourceNode?.isUsingMediabunny()) {
      return null;
    }

    const frame = frameIndex ?? this._host!.getCurrentFrame();
    return source.videoSourceNode.getCachedFrameCanvas(frame);
  }

  async fetchSourceBVideoFrame(sourceB: MediaSource | null, frameIndex: number): Promise<void> {
    await this.fetchFrameForSource(sourceB, frameIndex);
  }

  private async fetchFrameForSource(source: MediaSource | null, frameIndex: number): Promise<void> {
    if (source?.type !== 'video' || !source.videoSourceNode?.isUsingMediabunny()) {
      return;
    }

    await source.videoSourceNode.getFrameAsync(frameIndex);
  }

  preloadVideoFrames(centerFrame?: number): void {
    const source = this.currentSource;
    if (source?.type !== 'video' || !source.videoSourceNode?.isUsingMediabunny()) {
      return;
    }

    const frame = centerFrame ?? this._host!.getCurrentFrame();
    source.videoSourceNode.preloadFrames(frame).catch((err) => {
      log.warn('Video frame preload error:', err);
    });
  }

  async fetchCurrentVideoFrame(frameIndex?: number): Promise<void> {
    const source = this.currentSource;
    if (source?.type !== 'video' || !source.videoSourceNode?.isUsingMediabunny()) {
      return;
    }

    const frame = frameIndex ?? this._host!.getCurrentFrame();

    if (source.videoSourceNode.hasFrameCached(frame)) {
      return;
    }

    await source.videoSourceNode.getFrameAsync(frame);
  }

  getCachedFrames(): Set<number> {
    const source = this.currentSource;
    if (source?.type !== 'video' || !source.videoSourceNode?.isUsingMediabunny()) {
      return new Set();
    }
    return source.videoSourceNode.getCachedFrames();
  }

  getPendingFrames(): Set<number> {
    const source = this.currentSource;
    if (source?.type !== 'video' || !source.videoSourceNode?.isUsingMediabunny()) {
      return new Set();
    }
    return source.videoSourceNode.getPendingFrames();
  }

  getCacheStats(): {
    cachedCount: number;
    pendingCount: number;
    totalFrames: number;
    maxCacheSize: number;
    memorySizeMB?: number;
  } | null {
    const source = this.currentSource;
    if (source?.type !== 'video' || !source.videoSourceNode?.isUsingMediabunny()) {
      return null;
    }
    return source.videoSourceNode.getCacheStats();
  }

  clearVideoCache(): void {
    const source = this.currentSource;
    if (source?.type === 'video' && source.videoSourceNode?.isUsingMediabunny()) {
      source.videoSourceNode.clearCache();
    }
  }

  // --- Representation management ---

  /**
   * Add a representation to a source.
   *
   * @param sourceIndex - Index of the source to add the representation to
   * @param config - Configuration for the new representation
   * @returns The created MediaRepresentation, or null if the source is invalid
   */
  addRepresentationToSource(sourceIndex: number, config: AddRepresentationConfig): MediaRepresentation | null {
    const source = this._sources[sourceIndex];
    if (!source) return null;

    // Ensure the representations array exists
    if (!source.representations) {
      source.representations = [];
    }

    return this._representationManager.addRepresentation(sourceIndex, config);
  }

  /**
   * Remove a representation from a source.
   *
   * @param sourceIndex - Index of the source
   * @param repId - ID of the representation to remove
   * @returns true if removed, false if not found
   */
  removeRepresentationFromSource(sourceIndex: number, repId: string): boolean {
    return this._representationManager.removeRepresentation(sourceIndex, repId);
  }

  /**
   * Switch the active representation for a source.
   *
   * @param sourceIndex - Index of the source
   * @param repId - ID of the representation to switch to
   * @param options - Switch options
   */
  async switchRepresentation(
    sourceIndex: number,
    repId: string,
    options?: SwitchRepresentationOptions,
  ): Promise<boolean> {
    // Save playing state before pausing so we can resume after switch
    const wasPlaying = this._host?.getIsPlaying() ?? false;

    // Pause playback before switching to avoid stale state
    if (wasPlaying) {
      this._host!.pause();
    }

    const success = await this._representationManager.switchRepresentation(sourceIndex, repId, options);

    // Resume playback if it was playing before the switch and the switch succeeded
    if (wasPlaying && success) {
      this._host!.play();
    }

    return success;
  }

  /**
   * Get the active representation for a source.
   */
  getActiveRepresentation(sourceIndex: number): MediaRepresentation | null {
    return this._representationManager.getActiveRepresentation(sourceIndex);
  }

  /**
   * Apply the active representation's source node to the MediaSource shim fields.
   * This ensures all existing rendering code works without changes.
   *
   * @param sourceIndex - Index of the source
   * @param representation - The representation to apply
   */
  private applyRepresentationShim(sourceIndex: number, representation: MediaRepresentation | null): void {
    const source = this._sources[sourceIndex];
    if (!source) return;

    // Clear old source nodes
    source.videoSourceNode = undefined;
    source.fileSourceNode = undefined;
    source.sequenceInfo = undefined;
    source.sequenceFrames = undefined;
    source.sequenceFrameMap = undefined;
    source.element = undefined;

    // If null, we are clearing the source (no active representation)
    if (!representation) {
      // Restore original name/url if they were saved
      const saved = this._originalSourceIdentity.get(sourceIndex);
      if (saved) {
        source.name = saved.name;
        source.url = saved.url;
        this._originalSourceIdentity.delete(sourceIndex);
      }
      log.info(`Cleared representation shim for source ${sourceIndex}`);
      return;
    }

    // Save original name/url before overwriting (only on first representation apply)
    if (!this._originalSourceIdentity.has(sourceIndex)) {
      this._originalSourceIdentity.set(sourceIndex, { name: source.name, url: source.url });
    }

    // Update name from representation label (if available)
    if (representation.label) {
      source.name = representation.label;
    }

    // Update url from representation loaderConfig (prefer url, fall back to path)
    if (representation.loaderConfig.url) {
      source.url = representation.loaderConfig.url;
    } else if (representation.loaderConfig.path) {
      source.url = representation.loaderConfig.path;
    }

    // Update the top-level fields from the representation
    source.width = representation.resolution.width;
    source.height = representation.resolution.height;

    // Update duration and fps from the representation when available
    const isCurrentSource = this.currentSource === source;

    if (representation.duration !== undefined && representation.duration > 0) {
      source.duration = representation.duration;
      if (isCurrentSource && this._host) {
        this._host.setOutPoint(representation.duration);
        this.emit('durationChanged', representation.duration);
        this._host.emitInOutChanged(1, representation.duration);
      }
    }

    if (representation.fps !== undefined && representation.fps > 0) {
      source.fps = representation.fps;
      if (isCurrentSource && this._host) {
        if (representation.fps !== this._host.getFps()) {
          this._host.setFps(representation.fps);
          this._host.emitFpsChanged(representation.fps);
        }
      }
    }

    // Set the appropriate source node based on the representation's source node type
    const sourceNode = representation.sourceNode;
    if (!sourceNode) return;

    // Check the source node type and update the appropriate field
    if (sourceNode instanceof VideoSourceNode) {
      source.videoSourceNode = sourceNode;
      source.type = 'video';

      // Create an HTMLVideoElement so that playback sync & audio wiring
      // work the same way as a normal video load path.
      const videoUrl =
        representation.loaderConfig.url ??
        (representation.loaderConfig.file ? URL.createObjectURL(representation.loaderConfig.file) : source.url);

      if (videoUrl) {
        const video = document.createElement('video');
        video.crossOrigin = 'anonymous';
        video.preload = 'auto';
        video.muted = this._host!.getMuted();
        video.volume = this._host!.getEffectiveVolume();
        video.loop = false;
        video.playsInline = true;
        this._host!.initVideoPreservesPitch(video);
        video.src = videoUrl;
        video.load();

        source.element = video;
        this._host!.loadAudioFromVideo(video, this._host!.getEffectiveVolume(), this._host!.getMuted());
      }
    } else if (sourceNode instanceof FileSourceNode) {
      source.fileSourceNode = sourceNode;
      source.type = 'image';
    } else if (sourceNode instanceof SequenceSourceNodeWrapper) {
      // Sequence representation: restore sequence metadata so the rest of
      // the app (frame navigation, preloading, disposal) works identically
      // to the normal sequence load path.
      source.type = 'sequence';
      source.sequenceInfo = sourceNode.sequenceInfo;
      source.sequenceFrames = sourceNode.frames;
      source.sequenceFrameMap = buildFrameNumberMap(sourceNode.frames);

      const element = sourceNode.getElement(1);
      if (element) {
        source.element = element;
      }
    } else {
      // Unknown source node type – best-effort: grab element and mark as sequence
      const element = sourceNode.getElement(1);
      if (element) {
        source.element = element;
      }
      source.type = 'sequence';
    }

    log.info(`Applied representation shim: ${representation.label} (${representation.kind}) to source ${sourceIndex}`);
  }

  // --- Background OPFS caching ---

  /**
   * Cache a loaded file's raw bytes in OPFS for fast reload across sessions.
   * Runs in the background and never throws.
   */
  private cacheFileInBackground(file: File, source: MediaSource): void {
    if (!this._cacheManager) return;

    const cache = this._cacheManager;

    computeCacheKey(file)
      .then(async (cacheKey) => {
        source.opfsCacheKey = cacheKey;

        const buffer = await file.arrayBuffer();
        const meta: CacheEntryMeta = {
          fileName: file.name,
          fileSize: file.size,
          lastModified: file.lastModified,
          mimeType: file.type || undefined,
          width: source.width,
          height: source.height,
        };
        await cache.put(cacheKey, buffer, meta);
        log.debug(`Cached file in OPFS: ${file.name} (key=${cacheKey.slice(0, 8)}...)`);
      })
      .catch((err) => {
        log.warn(`Background cache failed for ${file.name}:`, err);
      });
  }

  // --- Disposal ---

  disposeSequenceSource(source: MediaSource): void {
    if (source.type === 'sequence' && source.sequenceFrames) {
      disposeSequence(source.sequenceFrames);
    }
  }

  disposeVideoSource(source: MediaSource): void {
    if (source.type === 'video' && source.videoSourceNode) {
      source.videoSourceNode.dispose();
    }
  }

  dispose(): void {
    for (const source of this._sources) {
      // Revoke blob URLs created by loadVideoFile / loadEXRFile / loadVideoSourcesFromGraph
      if (source.url?.startsWith('blob:')) {
        URL.revokeObjectURL(source.url);
      }
      // Dispose FileSourceNode for image sources (loadImageFile / loadEXRFile)
      if (source.fileSourceNode) {
        source.fileSourceNode.dispose();
      }
      // Dispose ProceduralSourceNode for procedural sources
      if (source.proceduralSourceNode) {
        source.proceduralSourceNode.dispose();
      }
      // Pause and detach video elements to release media resources
      if (source.element instanceof HTMLVideoElement) {
        source.element.pause();
        source.element.removeAttribute('src');
        source.element.load();
      }
      this.disposeSequenceSource(source);
      this.disposeVideoSource(source);
    }
    this._sources = [];
    this._currentSourceIndex = 0;
    this._representationManager.dispose();
    this._cacheManager = null;
    this._host = null;
    this.removeAllListeners();
  }
}
