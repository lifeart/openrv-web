import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from './utils/EventEmitter';
import { wirePlaybackControls, type PlaybackWiringDeps } from './AppPlaybackWiring';
import type { AppWiringContext } from './AppWiringContext';
import * as Modal from './ui/components/shared/Modal';
import * as Toast from './ui/components/shared/Toast';
import { PlaylistManager } from './core/session/PlaylistManager';
import { TransitionManager } from './core/session/TransitionManager';
import type { PlaylistTransitionFrame } from './core/types/transition';

// ---------------------------------------------------------------------------
// Module-level mocks for video export pipeline
// ---------------------------------------------------------------------------

// vi.hoisted creates variables available inside vi.mock factory functions
// (which are hoisted to the top of the file before all other code).
const {
  mockEncodeFn,
  mockCancelFn,
  mockExporterOnFn,
  mockDialogShow,
  mockDialogHide,
  mockDialogDispose,
  mockDialogUpdateProgress,
  mockDialogOnFn,
  mockDownloadAnnotationsJSON,
  mockExportAnnotationsPDF,
  mockParseAnnotationsJSON,
  mockApplyAnnotationsJSON,
} = vi.hoisted(() => ({
  mockEncodeFn: vi.fn(),
  mockCancelFn: vi.fn(),
  mockExporterOnFn: vi.fn().mockReturnValue(() => {}),
  mockDialogShow: vi.fn(),
  mockDialogHide: vi.fn(),
  mockDialogDispose: vi.fn(),
  mockDialogUpdateProgress: vi.fn(),
  mockDialogOnFn: vi.fn().mockReturnValue(() => {}),
  mockDownloadAnnotationsJSON: vi.fn(),
  mockExportAnnotationsPDF: vi.fn().mockResolvedValue(undefined),
  mockParseAnnotationsJSON: vi.fn(),
  mockApplyAnnotationsJSON: vi.fn().mockReturnValue(5),
}));

vi.mock('./export/VideoExporter', () => {
  class MockVideoExporter {
    encode = mockEncodeFn;
    cancel = mockCancelFn;
    on = mockExporterOnFn;
  }

  return {
    VideoExporter: MockVideoExporter,
    ExportCancelledError: class ExportCancelledError extends Error {
      framesEncoded: number;
      constructor(n: number) {
        super(`cancelled after ${n}`);
        this.name = 'ExportCancelledError';
        this.framesEncoded = n;
      }
    },
    isVideoEncoderSupported: vi.fn().mockReturnValue(true),
    isCodecSupported: vi.fn().mockResolvedValue(true),
  };
});

vi.mock('./export/MP4Muxer', () => ({
  muxToMP4Blob: vi.fn().mockReturnValue(new Blob(['fake-mp4'], { type: 'video/mp4' })),
}));

vi.mock('./ui/components/ExportProgress', () => ({
  ExportProgressDialog: class MockExportProgressDialog {
    show = mockDialogShow;
    hide = mockDialogHide;
    dispose = mockDialogDispose;
    updateProgress = mockDialogUpdateProgress;
    on = mockDialogOnFn;
  },
}));

vi.mock('./utils/export/AnnotationJSONExporter', () => ({
  downloadAnnotationsJSON: mockDownloadAnnotationsJSON,
  parseAnnotationsJSON: mockParseAnnotationsJSON,
  applyAnnotationsJSON: mockApplyAnnotationsJSON,
}));

vi.mock('./utils/export/AnnotationPDFExporter', () => ({
  exportAnnotationsPDF: mockExportAnnotationsPDF,
}));

const showAlertSpy = vi.spyOn(Modal, 'showAlert').mockReturnValue(Promise.resolve());
const showToastSpy = vi.spyOn(Toast, 'showToast').mockReturnValue({
  element: document.createElement('div'),
  dismiss: () => {},
});
const showAnnotationImportDialogSpy = vi.spyOn(Modal, 'showAnnotationImportDialog').mockResolvedValue(null);

function createMockVolumeControl() {
  const emitter = new EventEmitter();
  return Object.assign(emitter, {
    syncVolume: vi.fn(),
    syncMuted: vi.fn(),
    syncAudioScrub: vi.fn(),
    setScrubAudioAvailable: vi.fn(),
  });
}

function createMockExportControl() {
  return Object.assign(new EventEmitter(), { setAnnotationCountSource: vi.fn() });
}

function createMockHeaderBar() {
  const emitter = new EventEmitter();
  const volumeControl = createMockVolumeControl();
  const exportControl = createMockExportControl();
  return Object.assign(emitter, {
    getVolumeControl: vi.fn(() => volumeControl),
    getExportControl: vi.fn(() => exportControl),
    setAutoSaveIndicator: vi.fn(),
  });
}

function createMockSession() {
  const emitter = new EventEmitter();
  const session = Object.assign(emitter, {
    volume: 1,
    muted: false,
    currentSource: null as { name?: string; type?: string } | null,
    currentSourceIndex: 0,
    currentFrame: 1,
    frameCount: 100,
    fps: 24,
    inPoint: 1,
    outPoint: 100,
    loopMode: 'loop',
    playDirection: 1,
    metadata: { displayName: 'Test Session' },
    setCurrentSource: vi.fn((index: number) => {
      session.currentSourceIndex = index;
      session.currentFrame = 1;
      session.inPoint = 1;
      session.outPoint = 100;
    }),
    goToFrame: vi.fn((frame: number) => {
      session.currentFrame = frame;
      session.emit('frameChanged', frame);
    }),
    setInPoint: vi.fn((frame: number) => {
      session.inPoint = frame;
    }),
    setOutPoint: vi.fn((frame: number) => {
      session.outPoint = frame;
    }),
    setInOutRange: vi.fn((inPoint: number, outPoint: number) => {
      session.inPoint = inPoint;
      session.outPoint = outPoint;
    }),
    resetInOutPoints: vi.fn(() => {
      session.inPoint = 1;
      session.outPoint = session.frameCount;
    }),
    pause: vi.fn(),
    audioPlaybackManager: {
      isUsingWebAudio: false,
    },
  });
  return session;
}

function createMockViewer() {
  return {
    exportFrame: vi.fn().mockResolvedValue(undefined),
    exportFrameEXR: vi.fn().mockResolvedValue(true),
    exportSourceFrame: vi.fn(),
    copyFrameToClipboard: vi.fn(),
    renderFrameToCanvas: vi.fn(),
    setOnBeforeMediaLoad: vi.fn(),
    setPlaylistTransitionProvider: vi.fn(),
    setOnOTIOFileDrop: vi.fn(),
  };
}

function createMockControls() {
  const playlistManager = Object.assign(new EventEmitter(), {
    addClip: vi.fn(),
    isEnabled: vi.fn(() => false),
    setEnabled: vi.fn(),
    getClipCount: vi.fn(() => 0),
    getClipByIndex: vi.fn(() => undefined),
    getClips: vi.fn(() => []),
    getClip: vi.fn(() => undefined),
    getCurrentFrame: vi.fn(() => 1),
    getTotalDuration: vi.fn(() => 0),
    getLoopMode: vi.fn(() => 'none'),
    setCurrentFrame: vi.fn(),
    getClipAtFrame: vi.fn(() => null),
    getNextFrame: vi.fn(() => ({ frame: 1, clipChanged: false })),
    getPreviousFrame: vi.fn(() => ({ frame: 1, clipChanged: false })),
    getTransitionAtFrame: vi.fn(() => null),
  });

  return {
    autoSaveIndicator: {
      connect: vi.fn(),
      setRetryCallback: vi.fn(),
      render: vi.fn(),
    },
    presentationMode: Object.assign(new EventEmitter(), {
      toggle: vi.fn(),
    }),
    snapshotPanel: new EventEmitter(),
    snapshotManager: {
      updateDescription: vi.fn(),
    },
    notePanel: new EventEmitter(),
    playlistPanel: Object.assign(new EventEmitter(), {
      setFps: vi.fn(),
      importOTIOFile: vi.fn(),
      triggerEDLExport: vi.fn(),
      triggerOTIOExport: vi.fn(),
    }),
    autoSaveManager: {},
    playlistManager,
    slateEditor: {
      generateConfig: vi.fn(() => ({
        width: 1920,
        height: 1080,
        fields: [],
        logoPosition: 'bottom-right',
        logoScale: 0.15,
      })),
      dispose: vi.fn(),
    },
  };
}

function createMockDeps(): PlaybackWiringDeps {
  return {
    getKeyboardHandler: vi.fn(() => ({
      showShortcutsDialog: vi.fn(),
      showCustomBindingsDialog: vi.fn(),
    })) as unknown as PlaybackWiringDeps['getKeyboardHandler'],
    getFullscreenManager: vi.fn(() => ({
      toggle: vi.fn(),
    })) as unknown as PlaybackWiringDeps['getFullscreenManager'],
  };
}

function createMockPersistenceManager() {
  return {
    saveProject: vi.fn(),
    openProject: vi.fn(),
    retryAutoSave: vi.fn(),
    createSnapshot: vi.fn(),
    restoreSnapshot: vi.fn(),
    saveRvSession: vi.fn(),
    checkpointBeforeMediaLoad: vi.fn().mockResolvedValue(undefined),
    checkpointBeforeClearAnnotations: vi.fn().mockResolvedValue(undefined),
    checkpointBeforeClearSources: vi.fn().mockResolvedValue(undefined),
  };
}

describe('wirePlaybackControls', () => {
  let session: ReturnType<typeof createMockSession>;
  let viewer: ReturnType<typeof createMockViewer>;
  let headerBar: ReturnType<typeof createMockHeaderBar>;
  let controls: ReturnType<typeof createMockControls>;
  let deps: PlaybackWiringDeps;
  let persistenceManager: ReturnType<typeof createMockPersistenceManager>;
  let subs: ReturnType<typeof wirePlaybackControls>;

  beforeEach(() => {
    session = createMockSession();
    viewer = createMockViewer();
    headerBar = createMockHeaderBar();
    controls = createMockControls();
    deps = createMockDeps();
    persistenceManager = createMockPersistenceManager();

    const ctx = {
      session,
      viewer,
      headerBar,
      controls,
      persistenceManager,
      paintEngine: { getAnnotatedFrames: () => new Set([3, 8]) },
      tabBar: {},
      sessionBridge: {},
    } as unknown as AppWiringContext;

    subs = wirePlaybackControls(ctx, deps);
  });

  it('PW-005d: the export menu learns how many frames have annotations', () => {
    const { setAnnotationCountSource } = headerBar.getExportControl();
    expect(setAnnotationCountSource).toHaveBeenCalledTimes(1);
    expect(setAnnotationCountSource.mock.calls[0]![0]()).toBe(2);
  });

  it('PW-001: volumeChanged on volumeControl sets session.volume', () => {
    const volumeControl = headerBar.getVolumeControl();
    volumeControl.emit('volumeChanged', 0.42);
    expect(session.volume).toBe(0.42);
  });

  it('PW-002: mutedChanged on volumeControl sets session.muted', () => {
    const volumeControl = headerBar.getVolumeControl();
    volumeControl.emit('mutedChanged', true);
    expect(session.muted).toBe(true);
  });

  it('PW-003: session volumeChanged calls volumeControl.syncVolume()', () => {
    const volumeControl = headerBar.getVolumeControl();
    session.emit('volumeChanged', 0.75);
    expect(volumeControl.syncVolume).toHaveBeenCalledWith(0.75);
  });

  it('PW-004: session mutedChanged calls volumeControl.syncMuted()', () => {
    const volumeControl = headerBar.getVolumeControl();
    session.emit('mutedChanged', true);
    expect(volumeControl.syncMuted).toHaveBeenCalledWith(true);
  });

  it('PW-004b: initial wiring disables audio scrub when decoded audio is unavailable', () => {
    const volumeControl = headerBar.getVolumeControl();
    expect(volumeControl.setScrubAudioAvailable).toHaveBeenCalledWith(false);
  });

  it('PW-004c: audio scrub availability follows session source and decode state', () => {
    const volumeControl = headerBar.getVolumeControl();
    volumeControl.setScrubAudioAvailable.mockClear();

    session.currentSource = { name: 'shot.mov', type: 'video' };
    session.audioPlaybackManager.isUsingWebAudio = true;
    session.emit('audioScrubAvailabilityChanged', true);
    expect(volumeControl.setScrubAudioAvailable).toHaveBeenLastCalledWith(true);

    session.currentSource = { name: 'plate.exr', type: 'image' };
    session.emit('durationChanged', 100);
    expect(volumeControl.setScrubAudioAvailable).toHaveBeenLastCalledWith(false);
  });

  it('PW-005: exportRequested calls viewer.exportFrame()', () => {
    const exportControl = headerBar.getExportControl();
    exportControl.emit('exportRequested', {
      format: 'png',
      includeAnnotations: false,
      quality: 0.9,
    });
    expect(viewer.exportFrame).toHaveBeenCalledWith('png', false, 0.9);
  });

  it('PW-005b: exrExportRequested calls viewer.exportFrameEXR()', async () => {
    const exportControl = headerBar.getExportControl();
    showAlertSpy.mockClear();
    exportControl.emit('exrExportRequested', undefined);
    expect(viewer.exportFrameEXR).toHaveBeenCalled();
    await Promise.resolve();
    await Promise.resolve();
    expect(showAlertSpy).not.toHaveBeenCalled();
  });

  it('PW-005c: EXR export the GL pipeline cannot render shows a warning', async () => {
    const exportControl = headerBar.getExportControl();
    showAlertSpy.mockClear();
    viewer.exportFrameEXR.mockResolvedValueOnce(false);
    exportControl.emit('exrExportRequested', undefined);
    await vi.waitFor(() =>
      expect(showAlertSpy).toHaveBeenCalledWith(
        expect.stringContaining('EXR export'),
        expect.objectContaining({ type: 'warning' }),
      ),
    );
  });

  it('PW-005d: a failed frame export is reported', async () => {
    const exportControl = headerBar.getExportControl();
    showAlertSpy.mockClear();
    viewer.exportFrame.mockRejectedValueOnce(new Error('boom'));
    exportControl.emit('exportRequested', { format: 'png', includeAnnotations: false, quality: 0.9 });
    await vi.waitFor(() =>
      expect(showAlertSpy).toHaveBeenCalledWith(
        expect.stringContaining('boom'),
        expect.objectContaining({ type: 'error' }),
      ),
    );
  });

  it('PW-006: copyRequested calls viewer.copyFrameToClipboard(true)', () => {
    const exportControl = headerBar.getExportControl();
    exportControl.emit('copyRequested', undefined);
    expect(viewer.copyFrameToClipboard).toHaveBeenCalledWith(true);
  });

  it('PW-006b: sourceExportRequested calls viewer.exportSourceFrame()', () => {
    const exportControl = headerBar.getExportControl();
    exportControl.emit('sourceExportRequested', {
      format: 'jpeg',
      quality: 0.8,
    });
    expect(viewer.exportSourceFrame).toHaveBeenCalledWith('jpeg', 0.8);
  });

  it('PW-007: showShortcuts falls back to the bindings editor when no cheat sheet exists', () => {
    headerBar.emit('showShortcuts', undefined);
    const handler = (deps.getKeyboardHandler as ReturnType<typeof vi.fn>).mock.results[0]!.value;
    expect(handler.showCustomBindingsDialog).toHaveBeenCalled();
  });

  it('PW-007b: showShortcuts opens the cheat sheet, not the rebinding editor', () => {
    const sheet = { show: vi.fn() };
    deps.getShortcutCheatSheet = vi.fn(() => sheet);
    headerBar.emit('showShortcuts', undefined);
    expect(sheet.show).toHaveBeenCalledTimes(1);
    expect(deps.getKeyboardHandler).not.toHaveBeenCalled();
  });

  it('PW-007c: showCustomKeyBindings opens the rebinding editor', () => {
    headerBar.emit('showCustomKeyBindings', undefined);
    const handler = (deps.getKeyboardHandler as ReturnType<typeof vi.fn>).mock.results[0]!.value;
    expect(handler.showCustomBindingsDialog).toHaveBeenCalled();
  });

  it('PW-008: fullscreenToggle calls fullscreenManager.toggle()', () => {
    headerBar.emit('fullscreenToggle', undefined);
    const manager = (deps.getFullscreenManager as ReturnType<typeof vi.fn>).mock.results[0]!.value;
    expect(manager.toggle).toHaveBeenCalled();
  });

  it('PW-009: clipSelected jumps to mapped local frame and clip range', () => {
    (controls.playlistManager.isEnabled as ReturnType<typeof vi.fn>).mockReturnValue(true);
    (controls.playlistManager.getClipAtFrame as ReturnType<typeof vi.fn>).mockReturnValue({
      sourceIndex: 1,
      localFrame: 42,
      clip: { inPoint: 10, outPoint: 90 },
    });

    controls.playlistPanel.emit('clipSelected', { sourceIndex: 1, frame: 101 });

    expect(session.setCurrentSource).toHaveBeenCalledWith(1);
    expect(session.setInOutRange).toHaveBeenCalledWith(10, 90);
    expect(session.goToFrame).toHaveBeenCalledWith(42);
    expect(controls.playlistManager.setCurrentFrame).toHaveBeenCalledWith(101);
  });

  it('PW-009b: playlist import with unresolved clips lists them in an alert', async () => {
    controls.playlistPanel.emit('imported', {
      format: 'edl',
      importedCount: 1,
      unresolvedCount: 2,
      unresolvedNames: ['shot_a.mov', 'shot_b.mov'],
    });
    await Promise.resolve();
    expect(showAlertSpy).toHaveBeenCalledWith(
      expect.stringMatching(/2 clip\(s\) could not be matched[\s\S]*shot_a\.mov[\s\S]*shot_b\.mov/),
      expect.objectContaining({ type: 'warning', title: 'Unresolved Clips' }),
    );
  });

  it('PW-009c: fully resolved playlist import shows no alert', async () => {
    showAlertSpy.mockClear();
    controls.playlistPanel.emit('imported', { format: 'otio', importedCount: 3, unresolvedCount: 0 });
    await Promise.resolve();
    expect(showAlertSpy).not.toHaveBeenCalled();
  });

  it('PW-009d: OTIO open/drop and EDL/OTIO export menu route to the playlist panel', () => {
    const file = new File(['{}'], 'cut.otio');
    (headerBar as unknown as { onOTIOFileOpen: (f: File) => void }).onOTIOFileOpen(file);
    expect(controls.playlistPanel.importOTIOFile).toHaveBeenCalledWith(file);
    const dropCb = (viewer.setOnOTIOFileDrop as ReturnType<typeof vi.fn>).mock.calls[0]![0] as (f: File) => void;
    dropCb(file);
    expect(controls.playlistPanel.importOTIOFile).toHaveBeenCalledTimes(2);

    const exportControl = headerBar.getExportControl();
    exportControl.emit('edlExportRequested', undefined);
    exportControl.emit('otioExportRequested', undefined);
    expect(controls.playlistPanel.triggerEDLExport).toHaveBeenCalled();
    expect(controls.playlistPanel.triggerOTIOExport).toHaveBeenCalled();
  });

  it('PW-010: enabling playlist with no clips disables mode and shows warning', () => {
    controls.playlistManager.emit('enabledChanged', { enabled: true });

    expect(controls.playlistManager.setEnabled).toHaveBeenCalledWith(false);
    expect(showAlertSpy).toHaveBeenCalledWith(
      expect.stringContaining('Add at least one clip'),
      expect.objectContaining({ type: 'warning' }),
    );
  });

  it('PW-011: wrapped playback frame advances to next clip when playlist mode is enabled', () => {
    const clipA = {
      id: 'clip-a',
      sourceIndex: 0,
      sourceName: 'A',
      inPoint: 1,
      outPoint: 10,
      globalStartFrame: 1,
      duration: 10,
    };
    const clipB = {
      id: 'clip-b',
      sourceIndex: 1,
      sourceName: 'B',
      inPoint: 5,
      outPoint: 15,
      globalStartFrame: 11,
      duration: 11,
    };
    const clips = [clipA, clipB];
    let currentGlobal = 10;

    (controls.playlistManager.isEnabled as ReturnType<typeof vi.fn>).mockReturnValue(true);
    (controls.playlistManager.getClipCount as ReturnType<typeof vi.fn>).mockReturnValue(clips.length);
    (controls.playlistManager.getClips as ReturnType<typeof vi.fn>).mockReturnValue(clips);
    (controls.playlistManager.getClipByIndex as ReturnType<typeof vi.fn>).mockImplementation((i: number) => clips[i]);
    (controls.playlistManager.getClip as ReturnType<typeof vi.fn>).mockImplementation((id: string) =>
      clips.find((c) => c.id === id),
    );
    (controls.playlistManager.getCurrentFrame as ReturnType<typeof vi.fn>).mockImplementation(() => currentGlobal);
    (controls.playlistManager.setCurrentFrame as ReturnType<typeof vi.fn>).mockImplementation((frame: number) => {
      currentGlobal = frame;
    });
    (controls.playlistManager.getClipAtFrame as ReturnType<typeof vi.fn>).mockImplementation((globalFrame: number) => {
      const clip = globalFrame <= 10 ? clipA : clipB;
      const clipIndex = clip === clipA ? 0 : 1;
      return {
        clip,
        clipIndex,
        sourceIndex: clip.sourceIndex,
        localFrame: clip.inPoint + (globalFrame - clip.globalStartFrame),
      };
    });
    (controls.playlistManager.getLoopMode as ReturnType<typeof vi.fn>).mockReturnValue('all');
    (controls.playlistManager.getNextFrame as ReturnType<typeof vi.fn>).mockImplementation((global: number) => {
      if (global === 10) return { frame: 11, clipChanged: true };
      return { frame: global + 1, clipChanged: false };
    });

    session.currentSourceIndex = 0;
    session.currentFrame = 10;
    session.playDirection = 1;

    session.emit('frameChanged', 10); // establish last frame at clip end
    session.currentFrame = 1; // source-level loop wrap
    session.emit('frameChanged', 1);

    expect(session.setCurrentSource).toHaveBeenCalledWith(1);
    expect(session.setInOutRange).toHaveBeenCalledWith(5, 15);
    expect(session.goToFrame).toHaveBeenCalledWith(5);
  });

  it('PW-012: wrapped playback at playlist end with no loop pauses at clip boundary', () => {
    const clip = {
      id: 'clip-last',
      sourceIndex: 0,
      sourceName: 'A',
      inPoint: 1,
      outPoint: 10,
      globalStartFrame: 1,
      duration: 10,
    };
    let currentGlobal = 10;

    (controls.playlistManager.isEnabled as ReturnType<typeof vi.fn>).mockReturnValue(true);
    (controls.playlistManager.getClipCount as ReturnType<typeof vi.fn>).mockReturnValue(1);
    (controls.playlistManager.getClips as ReturnType<typeof vi.fn>).mockReturnValue([clip]);
    (controls.playlistManager.getClip as ReturnType<typeof vi.fn>).mockReturnValue(clip);
    (controls.playlistManager.getCurrentFrame as ReturnType<typeof vi.fn>).mockImplementation(() => currentGlobal);
    (controls.playlistManager.setCurrentFrame as ReturnType<typeof vi.fn>).mockImplementation((frame: number) => {
      currentGlobal = frame;
    });
    (controls.playlistManager.getClipAtFrame as ReturnType<typeof vi.fn>).mockReturnValue({
      clip,
      clipIndex: 0,
      sourceIndex: 0,
      localFrame: 1,
    });
    (controls.playlistManager.getLoopMode as ReturnType<typeof vi.fn>).mockReturnValue('none');

    session.currentSourceIndex = 0;
    session.currentFrame = 10;
    session.playDirection = 1;

    session.emit('frameChanged', 10);
    session.currentFrame = 1;
    session.emit('frameChanged', 1);

    expect(session.pause).toHaveBeenCalled();
    expect(session.goToFrame).toHaveBeenCalledWith(10);
  });

  it('PW-013: annotationsJSONExportRequested calls downloadAnnotationsJSON with paint engine', () => {
    session.currentSource = { name: 'shot_v001.mov' };
    const exportControl = headerBar.getExportControl();
    exportControl.emit('annotationsJSONExportRequested', undefined);
    expect(mockDownloadAnnotationsJSON).toHaveBeenCalledWith(
      expect.anything(), // paintEngine
      'shot_v001', // filename without extension
    );
  });

  it('PW-014: annotationsJSONExportRequested uses fallback name when no source loaded', () => {
    session.currentSource = null;
    const exportControl = headerBar.getExportControl();
    exportControl.emit('annotationsJSONExportRequested', undefined);
    expect(mockDownloadAnnotationsJSON).toHaveBeenCalledWith(expect.anything(), 'annotations');
  });

  it('PW-014b: annotationsJSONImportRequested opens import dialog', async () => {
    showAnnotationImportDialogSpy.mockResolvedValue(null); // user cancels
    const exportControl = headerBar.getExportControl();
    exportControl.emit('annotationsJSONImportRequested', undefined);

    await vi.waitFor(() => {
      expect(showAnnotationImportDialogSpy).toHaveBeenCalledWith({ title: 'Import Annotations' });
    });
  });

  it('PW-014c: annotationsJSONImportRequested with merge mode calls applyAnnotationsJSON with merge', async () => {
    const fakeData = { version: 1, source: 'openrv-web', frames: {} };
    showAnnotationImportDialogSpy.mockResolvedValue({ mode: 'merge', frameOffset: 0 });
    mockParseAnnotationsJSON.mockReturnValue(fakeData);
    mockApplyAnnotationsJSON.mockReturnValue(3);

    // Mock file input to simulate file selection
    const mockFile = new File(['{}'], 'annotations.json', { type: 'application/json' });
    Object.defineProperty(mockFile, 'text', {
      value: vi.fn().mockResolvedValue(JSON.stringify(fakeData)),
    });

    const origCreateElement = document.createElement.bind(document);
    const createSpy = vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
      if (tag === 'input') {
        const input = origCreateElement('input') as HTMLInputElement;
        // Override click to simulate file selection
        Object.defineProperty(input, 'click', {
          value: () => {
            Object.defineProperty(input, 'files', { value: [mockFile], configurable: true });
            input.dispatchEvent(new Event('change'));
          },
        });
        return input;
      }
      return origCreateElement(tag);
    });

    const exportControl = headerBar.getExportControl();
    exportControl.emit('annotationsJSONImportRequested', undefined);

    await vi.waitFor(() => {
      expect(mockApplyAnnotationsJSON).toHaveBeenCalledWith(
        expect.anything(), // paintEngine
        fakeData,
        { mode: 'merge', frameOffset: 0 },
      );
    });

    await vi.waitFor(() => {
      expect(showToastSpy).toHaveBeenCalledWith(
        expect.stringContaining('merged'),
        expect.objectContaining({ type: 'success' }),
      );
    });

    createSpy.mockRestore();
  });

  it('PW-014d: annotationsJSONImportRequested with frame offset applies offset correctly', async () => {
    const fakeData = { version: 1, source: 'openrv-web', frames: {} };
    showAnnotationImportDialogSpy.mockResolvedValue({ mode: 'replace', frameOffset: 50 });
    mockParseAnnotationsJSON.mockReturnValue(fakeData);
    mockApplyAnnotationsJSON.mockReturnValue(2);

    const mockFile = new File(['{}'], 'annotations.json', { type: 'application/json' });
    Object.defineProperty(mockFile, 'text', {
      value: vi.fn().mockResolvedValue(JSON.stringify(fakeData)),
    });

    const origCreateElement = document.createElement.bind(document);
    const createSpy = vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
      if (tag === 'input') {
        const input = origCreateElement('input') as HTMLInputElement;
        Object.defineProperty(input, 'click', {
          value: () => {
            Object.defineProperty(input, 'files', { value: [mockFile], configurable: true });
            input.dispatchEvent(new Event('change'));
          },
        });
        return input;
      }
      return origCreateElement(tag);
    });

    const exportControl = headerBar.getExportControl();
    exportControl.emit('annotationsJSONImportRequested', undefined);

    await vi.waitFor(() => {
      expect(mockApplyAnnotationsJSON).toHaveBeenCalledWith(expect.anything(), fakeData, {
        mode: 'replace',
        frameOffset: 50,
      });
    });

    await vi.waitFor(() => {
      expect(showToastSpy).toHaveBeenCalledWith(
        expect.stringContaining('replaced'),
        expect.objectContaining({ type: 'success' }),
      );
    });

    // Verify frame offset is mentioned in the message
    await vi.waitFor(() => {
      expect(showToastSpy).toHaveBeenCalledWith(
        expect.stringContaining('frame offset: 50'),
        expect.objectContaining({ type: 'success' }),
      );
    });

    createSpy.mockRestore();
  });

  it('PW-014e: annotationsJSONImportRequested with default options (replace, offset 0) works', async () => {
    const fakeData = { version: 1, source: 'openrv-web', frames: {} };
    showAnnotationImportDialogSpy.mockResolvedValue({ mode: 'replace', frameOffset: 0 });
    mockParseAnnotationsJSON.mockReturnValue(fakeData);
    mockApplyAnnotationsJSON.mockReturnValue(4);

    const mockFile = new File(['{}'], 'annotations.json', { type: 'application/json' });
    Object.defineProperty(mockFile, 'text', {
      value: vi.fn().mockResolvedValue(JSON.stringify(fakeData)),
    });

    const origCreateElement = document.createElement.bind(document);
    const createSpy = vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
      if (tag === 'input') {
        const input = origCreateElement('input') as HTMLInputElement;
        Object.defineProperty(input, 'click', {
          value: () => {
            Object.defineProperty(input, 'files', { value: [mockFile], configurable: true });
            input.dispatchEvent(new Event('change'));
          },
        });
        return input;
      }
      return origCreateElement(tag);
    });

    const exportControl = headerBar.getExportControl();
    exportControl.emit('annotationsJSONImportRequested', undefined);

    await vi.waitFor(() => {
      expect(mockApplyAnnotationsJSON).toHaveBeenCalledWith(expect.anything(), fakeData, {
        mode: 'replace',
        frameOffset: 0,
      });
    });

    await vi.waitFor(() => {
      expect(showToastSpy).toHaveBeenCalledWith(
        expect.stringContaining('replaced'),
        expect.objectContaining({ type: 'success' }),
      );
    });

    createSpy.mockRestore();
  });

  it('PW-015: annotationsPDFExportRequested calls exportAnnotationsPDF', () => {
    const exportControl = headerBar.getExportControl();
    exportControl.emit('annotationsPDFExportRequested', undefined);
    expect(mockExportAnnotationsPDF).toHaveBeenCalledWith(
      expect.anything(), // paintEngine
      expect.anything(), // session
      expect.any(Function), // renderFrame callback
      expect.objectContaining({ title: 'Test Session' }),
    );
  });

  it('PW-016: representationError event shows warning alert to user', () => {
    session.emit('representationError', {
      sourceIndex: 0,
      repId: 'rep-1',
      error: 'Decoder failed',
      userInitiated: false,
    });

    expect(showAlertSpy).toHaveBeenCalledWith('Representation failed: Decoder failed', {
      type: 'warning',
      title: 'Representation Error',
    });
  });

  it('PW-017: representationError from user-initiated action shows error alert', () => {
    session.emit('representationError', {
      sourceIndex: 0,
      repId: 'rep-1',
      error: 'Format not supported',
      userInitiated: true,
    });

    expect(showAlertSpy).toHaveBeenCalledWith('Representation failed: Format not supported', {
      type: 'error',
      title: 'Representation Error',
    });
  });

  it('PW-018: fallbackActivated event shows info alert with representation label', () => {
    session.emit('fallbackActivated', {
      sourceIndex: 0,
      failedRepId: 'rep-hdr',
      fallbackRepId: 'rep-sdr',
      fallbackRepresentation: {
        id: 'rep-sdr',
        label: 'SDR Proxy (1920x1080)',
        kind: 'proxy',
        status: 'ready',
        priority: 10,
        resolution: { width: 1920, height: 1080 },
        startFrame: 1,
      },
    });

    expect(showToastSpy).toHaveBeenCalledWith('Switched to fallback representation: SDR Proxy (1920x1080)', {
      type: 'info',
    });
  });

  describe('disposal', () => {
    it('PW-DISP-001: callbacks fire before dispose', () => {
      const volumeControl = headerBar.getVolumeControl();
      volumeControl.emit('volumeChanged', 0.6);
      expect(session.volume).toBe(0.6);
    });

    it('PW-DISP-002: callbacks do not fire after dispose', () => {
      subs.subscriptions.dispose();

      session.volume = 1; // reset
      const volumeControl = headerBar.getVolumeControl();
      volumeControl.emit('volumeChanged', 0.3);
      expect(session.volume).toBe(1); // unchanged
    });
  });
});

// ---------------------------------------------------------------------------
// Video export e2e tests
// ---------------------------------------------------------------------------

describe('wirePlaybackControls — video export', () => {
  let session: ReturnType<typeof createMockSession>;
  let viewer: ReturnType<typeof createMockViewer>;
  let headerBar: ReturnType<typeof createMockHeaderBar>;
  let controls: ReturnType<typeof createMockControls>;
  let deps: PlaybackWiringDeps;
  let persistenceManager: ReturnType<typeof createMockPersistenceManager>;
  let mockCanvas: HTMLCanvasElement;

  beforeEach(async () => {
    vi.clearAllMocks();
    session = createMockSession();
    session.currentSource = { name: 'test-clip.mov' };
    session.frameCount = 100;
    session.inPoint = 10;
    session.outPoint = 40;
    session.fps = 24;

    viewer = createMockViewer();
    mockCanvas = document.createElement('canvas');
    mockCanvas.width = 320;
    mockCanvas.height = 240;
    viewer.renderFrameToCanvas.mockResolvedValue(mockCanvas);

    headerBar = createMockHeaderBar();
    controls = createMockControls();
    deps = createMockDeps();
    persistenceManager = createMockPersistenceManager();

    // Re-configure mocked module exports after clearAllMocks
    const VideoExporterMod = await import('./export/VideoExporter');
    (VideoExporterMod.isVideoEncoderSupported as ReturnType<typeof vi.fn>).mockReturnValue(true);
    (VideoExporterMod.isCodecSupported as ReturnType<typeof vi.fn>).mockResolvedValue(true);
    mockExporterOnFn.mockReturnValue(() => {});
    mockDialogOnFn.mockReturnValue(() => {});

    // Reset mock encode to default success
    mockEncodeFn.mockResolvedValue({
      chunks: [
        { data: new Uint8Array([0, 0, 0, 1, 0x65, 0x88]), type: 'key', timestamp: 0 },
        { data: new Uint8Array([0, 0, 0, 1, 0x41, 0x9a]), type: 'delta', timestamp: 41667 },
        { data: new Uint8Array([0, 0, 0, 1, 0x41, 0x9a]), type: 'delta', timestamp: 83333 },
      ],
      codec: 'avc1.42001f',
      width: 320,
      height: 240,
      fps: 24,
      totalFrames: 3,
      encodingTimeMs: 100,
    });

    const ctx = {
      session,
      viewer,
      headerBar,
      controls,
      persistenceManager,
      paintEngine: {},
      tabBar: {},
      sessionBridge: {},
    } as unknown as AppWiringContext;

    wirePlaybackControls(ctx, deps);
  });

  afterEach(() => {
    document.querySelectorAll('a[download]').forEach((el) => el.remove());
  });

  function emitVideoExport(useInOutRange: boolean): void {
    const exportControl = headerBar.getExportControl();
    exportControl.emit('videoExportRequested', {
      includeAnnotations: true,
      useInOutRange,
    });
  }

  it('PW-VE01: videoExportRequested shows progress dialog and calls encode', async () => {
    emitVideoExport(true);

    await vi.waitFor(() => {
      expect(mockDialogShow).toHaveBeenCalled();
    });
    await vi.waitFor(() => {
      expect(mockEncodeFn).toHaveBeenCalled();
    });
  });

  it('PW-VE02: encode receives correct frame range from in/out points', async () => {
    emitVideoExport(true);

    await vi.waitFor(() => {
      expect(mockEncodeFn).toHaveBeenCalled();
    });

    const [config] = mockEncodeFn.mock.calls[0]!;
    expect(config.frameRange).toEqual({ start: 10, end: 40 });
    expect(config.width).toBe(320);
    expect(config.height).toBe(240);
  });

  it('PW-VE03: encode receives full frame range when useInOutRange is false', async () => {
    emitVideoExport(false);

    await vi.waitFor(() => {
      expect(mockEncodeFn).toHaveBeenCalled();
    });

    const [config] = mockEncodeFn.mock.calls[0]!;
    expect(config.frameRange).toEqual({ start: 1, end: 100 });
  });

  it('PW-VE04: pre-renders first frame via viewer.renderFrameToCanvas', async () => {
    emitVideoExport(true);

    await vi.waitFor(() => {
      expect(viewer.renderFrameToCanvas).toHaveBeenCalledWith(10, true);
    });
  });

  it('PW-VE05: progress dialog is hidden and disposed after encode completes', async () => {
    emitVideoExport(true);

    await vi.waitFor(() => {
      expect(mockDialogHide).toHaveBeenCalled();
    });
    expect(mockDialogDispose).toHaveBeenCalled();
  });

  it('PW-VE06: shows success alert after export completes', async () => {
    emitVideoExport(true);

    await vi.waitFor(() => {
      expect(showToastSpy).toHaveBeenCalledWith(
        expect.stringContaining('Exported'),
        expect.objectContaining({ type: 'success' }),
      );
    });
  });

  it('PW-VE07: shows warning when no source is loaded', async () => {
    session.currentSource = null;
    emitVideoExport(true);

    await vi.waitFor(() => {
      expect(showAlertSpy).toHaveBeenCalledWith(
        expect.stringContaining('No media loaded'),
        expect.objectContaining({ type: 'warning' }),
      );
    });
  });

  it('PW-VE08: shows error when VideoEncoder is unsupported', async () => {
    const { isVideoEncoderSupported } = await import('./export/VideoExporter');
    (isVideoEncoderSupported as ReturnType<typeof vi.fn>).mockReturnValue(false);

    emitVideoExport(true);

    await vi.waitFor(() => {
      expect(showAlertSpy).toHaveBeenCalledWith(
        expect.stringContaining('not available'),
        expect.objectContaining({ type: 'error' }),
      );
    });
  });

  it('PW-VE09: shows error when no H.264 codec is supported', async () => {
    const { isVideoEncoderSupported, isCodecSupported } = await import('./export/VideoExporter');
    (isVideoEncoderSupported as ReturnType<typeof vi.fn>).mockReturnValue(true);
    (isCodecSupported as ReturnType<typeof vi.fn>).mockResolvedValue(false);

    emitVideoExport(true);

    await vi.waitFor(() => {
      expect(showAlertSpy).toHaveBeenCalledWith(
        expect.stringContaining('No supported H.264'),
        expect.objectContaining({ type: 'error' }),
      );
    });
  });

  it('PW-VE10: concurrent videoExportRequested shows busy warning', async () => {
    mockEncodeFn.mockReturnValue(new Promise(() => {})); // never resolves
    emitVideoExport(true);

    await vi.waitFor(() => {
      expect(mockDialogShow).toHaveBeenCalled();
    });

    showAlertSpy.mockClear();
    emitVideoExport(true);

    await vi.waitFor(() => {
      expect(showAlertSpy).toHaveBeenCalledWith(
        expect.stringContaining('already in progress'),
        expect.objectContaining({ type: 'warning' }),
      );
    });
  });

  it('PW-VE11: shows cancel message when ExportCancelledError is thrown', async () => {
    const { ExportCancelledError } = await import('./export/VideoExporter');
    mockEncodeFn.mockRejectedValue(new ExportCancelledError(5));

    emitVideoExport(true);

    await vi.waitFor(() => {
      expect(showToastSpy).toHaveBeenCalledWith(
        expect.stringContaining('cancelled'),
        expect.objectContaining({ type: 'info' }),
      );
    });
  });

  it('PW-VE12: shows error message when encode throws unexpected error', async () => {
    mockEncodeFn.mockRejectedValue(new Error('GPU exploded'));

    emitVideoExport(true);

    await vi.waitFor(() => {
      expect(showAlertSpy).toHaveBeenCalledWith(
        expect.stringContaining('GPU exploded'),
        expect.objectContaining({ type: 'error' }),
      );
    });
  });

  it('PW-VE13: frame provider returns non-null canvas for each frame', async () => {
    emitVideoExport(true);

    await vi.waitFor(() => {
      expect(mockEncodeFn).toHaveBeenCalled();
    });

    const [, frameProvider] = mockEncodeFn.mock.calls[0]!;
    const canvas = await frameProvider(10);
    expect(canvas).toBeInstanceOf(HTMLCanvasElement);
    expect(canvas!.width).toBe(320);
    expect(canvas!.height).toBe(240);
  });

  it('PW-VE14: frame provider renders via viewer for non-first frames', async () => {
    emitVideoExport(true);

    await vi.waitFor(() => {
      expect(mockEncodeFn).toHaveBeenCalled();
    });

    viewer.renderFrameToCanvas.mockClear();
    const [, frameProvider] = mockEncodeFn.mock.calls[0]!;

    await frameProvider(11);
    expect(viewer.renderFrameToCanvas).toHaveBeenCalledWith(11, true);
  });

  it('PW-VE15: registers cancel listener on progress dialog', async () => {
    emitVideoExport(true);

    await vi.waitFor(() => {
      expect(mockDialogOnFn).toHaveBeenCalledWith('cancel', expect.any(Function));
    });
  });

  it('PW-VE16: registers progress listener on exporter', async () => {
    emitVideoExport(true);

    await vi.waitFor(() => {
      expect(mockExporterOnFn).toHaveBeenCalledWith('progress', expect.any(Function));
    });
  });

  it('PW-VE17: frame provider returns cached first frame on startFrame', async () => {
    emitVideoExport(true);

    await vi.waitFor(() => {
      expect(mockEncodeFn).toHaveBeenCalled();
    });

    // Reset to track only the frame provider's calls
    viewer.renderFrameToCanvas.mockClear();
    const [, frameProvider] = mockEncodeFn.mock.calls[0]!;

    // First frame should use cached canvas, not re-render
    const canvas = await frameProvider(10);
    expect(canvas).toBeInstanceOf(HTMLCanvasElement);
    expect(viewer.renderFrameToCanvas).not.toHaveBeenCalled();
  });

  // -------------------------------------------------------------------------
  // Snapshot panel create wiring (Issue #374)
  // -------------------------------------------------------------------------
  it('PW-050: createRequested on snapshotPanel calls persistenceManager.createSnapshot with name and description', () => {
    controls.snapshotPanel.emit('createRequested', { name: 'My Snapshot', description: 'Test desc' });
    expect(persistenceManager.createSnapshot).toHaveBeenCalledWith('My Snapshot', 'Test desc');
  });

  it('PW-051: createRequested with no name passes undefined to persistenceManager.createSnapshot', () => {
    controls.snapshotPanel.emit('createRequested', { name: undefined, description: undefined });
    expect(persistenceManager.createSnapshot).toHaveBeenCalledWith(undefined, undefined);
  });
});

// ---------------------------------------------------------------------------
// Playlist transitions (review finding L6): playback runtime + blend provider
// ---------------------------------------------------------------------------

describe('wirePlaybackControls — playlist transitions', () => {
  let session: ReturnType<typeof createMockSession>;
  let viewer: ReturnType<typeof createMockViewer>;
  let pm: PlaylistManager;
  let tm: TransitionManager;
  let subs: ReturnType<typeof wirePlaybackControls>;

  beforeEach(() => {
    session = createMockSession();
    viewer = createMockViewer();
    const controls = createMockControls();
    pm = new PlaylistManager();
    tm = new TransitionManager();
    pm.setTransitionManager(tm);

    // A: source 0 frames 1..50 (global 1..50); B: source 1 frames 101..140.
    pm.addClip(0, 'A', 1, 50);
    pm.addClip(1, 'B', 101, 140);
    tm.setTransition(0, { type: 'dissolve', durationFrames: 12 }); // B at global 39..78

    const ctx = {
      session,
      viewer,
      headerBar: createMockHeaderBar(),
      controls: { ...controls, playlistManager: pm },
      persistenceManager: createMockPersistenceManager(),
      paintEngine: {},
      tabBar: {},
      sessionBridge: {},
    } as unknown as AppWiringContext;
    subs = wirePlaybackControls(ctx, createMockDeps());
  });

  afterEach(() => {
    subs.subscriptions.dispose();
    pm.dispose();
    tm.dispose();
  });

  function provider(): () => PlaylistTransitionFrame | null {
    const fn = viewer.setPlaylistTransitionProvider.mock.calls[0]?.[0] as
      | (() => PlaylistTransitionFrame | null)
      | undefined;
    if (!fn) throw new Error('provider not installed');
    return fn;
  }

  /** Simulate session-level playback: step one frame, wrapping at the out point. */
  function step(): void {
    const next = session.currentFrame + 1 > session.outPoint ? session.inPoint : session.currentFrame + 1;
    session.currentFrame = next;
    session.emit('frameChanged', next);
  }

  it('PW-TR-001: installs a transition provider on the viewer and clears it on dispose', () => {
    expect(viewer.setPlaylistTransitionProvider).toHaveBeenCalledWith(expect.any(Function));
    subs.subscriptions.dispose();
    expect(viewer.setPlaylistTransitionProvider).toHaveBeenLastCalledWith(null);
  });

  it('PW-TR-002: playback advances monotonically from A through the overlap into B', () => {
    pm.setEnabled(true);
    expect(session.currentSourceIndex).toBe(0);
    expect(pm.getCurrentFrame()).toBe(1);

    const globals: number[] = [pm.getCurrentFrame()];
    const sources: number[] = [session.currentSourceIndex];
    for (let i = 0; i < 200 && session.pause.mock.calls.length === 0; i++) {
      step();
      globals.push(pm.getCurrentFrame());
      sources.push(session.currentSourceIndex);
    }

    // Playback ended at the playlist end (no loop) after exactly 78 frames.
    expect(session.pause).toHaveBeenCalled();
    expect(globals[globals.length - 1]).toBe(78);
    // Strictly +1 per frame from 1 to 78, never jumping back into A.
    globals.slice(0, 78).forEach((g, i) => expect(g).toBe(i + 1));
    // Hand-over to B happens on the first overlap frame (global 39) at B's in point.
    expect(sources[37]).toBe(0);
    expect(sources[38]).toBe(1);
    expect(sources.slice(38).every((s) => s === 1)).toBe(true);
    expect(session.goToFrame).toHaveBeenCalledWith(101);
  });

  it('PW-TR-003: blend provider describes the outgoing frame only inside the overlap', () => {
    pm.setEnabled(true);
    const getBlend = provider();

    // Before the overlap (global 38, still on A): no blend.
    for (let i = 0; i < 37; i++) step();
    expect(pm.getCurrentFrame()).toBe(38);
    expect(getBlend()).toBeNull();

    // First overlap frame: session is on B, blend fully shows A's frame 39.
    step();
    expect(session.currentSourceIndex).toBe(1);
    expect(getBlend()).toEqual({
      transitionType: 'dissolve',
      progress: 0,
      outgoingSourceIndex: 0,
      outgoingFrame: 39,
    });

    // Last overlap frame (global 50): fully incoming, outgoing frame 50.
    for (let i = 0; i < 11; i++) step();
    expect(pm.getCurrentFrame()).toBe(50);
    expect(getBlend()).toMatchObject({ progress: 1, outgoingFrame: 50 });

    // After the overlap: no blend.
    step();
    expect(getBlend()).toBeNull();
  });

  it('PW-TR-004: single-clip loop mode keeps playback on the clip and does not blend', () => {
    pm.setEnabled(true);
    pm.setLoopMode('single');
    for (let i = 0; i < 45; i++) step();
    expect(session.currentSourceIndex).toBe(0);
    expect(provider()()).toBeNull();
  });
});
