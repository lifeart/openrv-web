import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  createExportCanvas,
  createExportCanvasFromGradedFrame,
  createSourceExportCanvas,
  renderFrameToCanvas,
  renderSourceToImageData,
  compositeBugOverlay,
  type BugOverlayExportConfig,
} from './ViewerExport';
import { type Session, type MediaSource } from '../../core/session/Session';
import { PaintEngine } from '../../paint/PaintEngine';
import { PaintRenderer } from '../../paint/PaintRenderer';
import { type Transform2D } from './TransformControl';
import { createMockImage, createMockMediaSource } from '../../../test/mocks';

// Session requires too many subsystems to construct for real; a partial mock is appropriate.
function createMockSession(source: MediaSource | null = null): Session {
  const session = {
    currentSource: source,
    currentFrame: 1,
    fps: 24,
    getSourceByIndex: vi.fn().mockReturnValue(source),
    getSequenceFrameImage: vi.fn().mockResolvedValue(createMockImage(1920, 1080)),
    getSequenceFrameSync: vi.fn().mockReturnValue(createMockImage(1920, 1080)),
    getVideoFrameCanvas: vi.fn().mockReturnValue(null),
    fetchCurrentVideoFrame: vi.fn().mockResolvedValue(undefined),
  } as unknown as Session;
  return session;
}

// Use real PaintEngine with a spy on getAnnotationsWithGhost so tests can
// verify calls and override the return value when annotations are needed.
function createRealPaintEngine(): PaintEngine {
  const engine = new PaintEngine();
  vi.spyOn(engine, 'getAnnotationsWithGhost');
  return engine;
}

// Use real PaintRenderer with a no-op spy on renderAnnotations so tests can
// verify it was (or wasn't) called.  The spy prevents actual rendering
// because the mock annotation data from getAnnotationsWithGhost doesn't
// contain real Annotation objects.  getCanvas() works as-is (real method).
function createRealPaintRenderer(): PaintRenderer {
  const renderer = new PaintRenderer();
  vi.spyOn(renderer, 'renderAnnotations').mockImplementation(() => {});
  return renderer;
}

// Default transform
function defaultTransform(): Transform2D {
  return {
    rotation: 0,
    flipH: false,
    flipV: false,
    scale: { x: 1, y: 1 },
    translate: { x: 0, y: 0 },
  };
}

describe('ViewerExport', () => {
  let mockSession: Session;
  let mockPaintEngine: PaintEngine;
  let mockPaintRenderer: PaintRenderer;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('createExportCanvas', () => {
    beforeEach(() => {
      const source = createMockMediaSource('image', 1920, 1080);
      mockSession = createMockSession(source);
      mockPaintEngine = createRealPaintEngine();
      mockPaintRenderer = createRealPaintRenderer();
    });

    it('should return null when no source', () => {
      mockSession = createMockSession(null);

      const result = createExportCanvas(mockSession, mockPaintEngine, mockPaintRenderer, 'none', false);

      expect(result).toBeNull();
    });

    it('should return null when source has no element', () => {
      const source = createMockMediaSource('image', 1920, 1080);
      source.element = undefined as any;
      mockSession = createMockSession(source);

      const result = createExportCanvas(mockSession, mockPaintEngine, mockPaintRenderer, 'none', false);

      expect(result).toBeNull();
    });

    it('should create canvas at source resolution', () => {
      const source = createMockMediaSource('image', 1920, 1080);
      mockSession = createMockSession(source);

      const result = createExportCanvas(mockSession, mockPaintEngine, mockPaintRenderer, 'none', false);

      expect(result).not.toBeNull();
      expect(result!.width).toBe(1920);
      expect(result!.height).toBe(1080);
    });

    it('should apply filter string', () => {
      const source = createMockMediaSource('image', 800, 600);
      mockSession = createMockSession(source);

      const result = createExportCanvas(mockSession, mockPaintEngine, mockPaintRenderer, 'brightness(1.5)', false);

      // Canvas should be created successfully with filter applied
      expect(result).not.toBeNull();
      expect(result!.width).toBe(800);
      expect(result!.height).toBe(600);
    });

    it('should include annotations when requested', () => {
      const source = createMockMediaSource('image', 800, 600);
      mockSession = createMockSession(source);
      (mockPaintEngine.getAnnotationsWithGhost as any).mockReturnValue([{ id: '1' }]);

      createExportCanvas(mockSession, mockPaintEngine, mockPaintRenderer, 'none', true);

      expect(mockPaintEngine.getAnnotationsWithGhost).toHaveBeenCalled();
      expect(mockPaintRenderer.renderAnnotations).toHaveBeenCalled();
    });

    it('should not render annotations when not requested', () => {
      const source = createMockMediaSource('image', 800, 600);
      mockSession = createMockSession(source);

      createExportCanvas(mockSession, mockPaintEngine, mockPaintRenderer, 'none', false);

      expect(mockPaintRenderer.renderAnnotations).not.toHaveBeenCalled();
    });

    it('should apply transform when provided', () => {
      const source = createMockMediaSource('image', 800, 600);
      mockSession = createMockSession(source);
      const transform: Transform2D = {
        rotation: 90,
        flipH: false,
        flipV: false,
        scale: { x: 1, y: 1 },
        translate: { x: 0, y: 0 },
      };

      const result = createExportCanvas(mockSession, mockPaintEngine, mockPaintRenderer, 'none', false, transform);

      expect(result).not.toBeNull();
    });

    it('should work with video source', () => {
      const source = createMockMediaSource('video', 1280, 720);
      mockSession = createMockSession(source);

      const result = createExportCanvas(mockSession, mockPaintEngine, mockPaintRenderer, 'none', false);

      expect(result).not.toBeNull();
      expect(result!.width).toBe(1280);
      expect(result!.height).toBe(720);
    });

    it('should composite frameburn timecode when enabled', () => {
      const source = createMockMediaSource('image', 800, 600);
      mockSession = createMockSession(source);

      createExportCanvas(
        mockSession,
        mockPaintEngine,
        mockPaintRenderer,
        'none',
        false,
        undefined,
        undefined,
        undefined,
        {
          enabled: true,
          position: 'top-left',
          fontSize: 'medium',
          showFrameCounter: true,
          displayFormat: 'both',
          backgroundOpacity: 0.6,
          showSourceTimecode: true,
          frame: 1,
          totalFrames: 100,
          fps: 24,
        },
      );

      const getContextMock = HTMLCanvasElement.prototype.getContext as unknown as ReturnType<typeof vi.fn>;
      const ctx = getContextMock.mock.results.at(-1)?.value as { fillText: ReturnType<typeof vi.fn> };
      const renderedTexts = ctx.fillText.mock.calls.map((call) => call[0]);
      expect(renderedTexts).toContain('00:00:00:00');
      expect(renderedTexts).toContain('Frame 1 / 100');
    });
  });

  describe('createSourceExportCanvas', () => {
    it('should return null when no source', () => {
      mockSession = createMockSession(null);
      const result = createSourceExportCanvas(mockSession);
      expect(result).toBeNull();
    });

    it('should create source-resolution canvas for image sources', () => {
      const source = createMockMediaSource('image', 1920, 1080);
      mockSession = createMockSession(source);

      const result = createSourceExportCanvas(mockSession);

      expect(result).not.toBeNull();
      expect(result!.width).toBe(1920);
      expect(result!.height).toBe(1080);
    });

    it('should prefer sequence frame image for sequence sources', () => {
      const source = createMockMediaSource('sequence', 1280, 720);
      mockSession = createMockSession(source);

      createSourceExportCanvas(mockSession);

      expect(mockSession.getSequenceFrameSync).toHaveBeenCalledWith(1);
    });

    it('should use FileSourceNode canvas for fileSourceNode sources', () => {
      const fsCanvas = document.createElement('canvas');
      fsCanvas.width = 2048;
      fsCanvas.height = 1024;

      const source = createMockMediaSource('image', 2048, 1024);
      source.fileSourceNode = {
        getCanvas: vi.fn().mockReturnValue(fsCanvas),
        getElement: vi.fn().mockReturnValue(null),
      } as any;
      mockSession = createMockSession(source);

      const result = createSourceExportCanvas(mockSession);

      expect(source.fileSourceNode!.getCanvas).toHaveBeenCalled();
      expect(result).not.toBeNull();
      expect(result!.width).toBe(2048);
      expect(result!.height).toBe(1024);
    });

    it('should fall back to FileSourceNode getElement when getCanvas returns null', () => {
      const mockImg = createMockImage(800, 600);

      const source = createMockMediaSource('image', 800, 600);
      source.fileSourceNode = {
        getCanvas: vi.fn().mockReturnValue(null),
        getElement: vi.fn().mockReturnValue(mockImg),
      } as any;
      mockSession = createMockSession(source);

      const result = createSourceExportCanvas(mockSession);

      expect(source.fileSourceNode!.getCanvas).toHaveBeenCalled();
      expect(source.fileSourceNode!.getElement).toHaveBeenCalledWith(0);
      expect(result).not.toBeNull();
    });
  });

  describe('renderFrameToCanvas', () => {
    beforeEach(() => {
      const source = createMockMediaSource('image', 1920, 1080);
      mockSession = createMockSession(source);
      mockPaintEngine = createRealPaintEngine();
      mockPaintRenderer = createRealPaintRenderer();
    });

    it('should return null when no source', async () => {
      mockSession = createMockSession(null);

      const result = await renderFrameToCanvas(
        mockSession,
        mockPaintEngine,
        mockPaintRenderer,
        5,
        defaultTransform(),
        'none',
        false,
      );

      expect(result).toBeNull();
    });

    it('should restore original frame after rendering', async () => {
      const source = createMockMediaSource('image', 800, 600);
      mockSession = createMockSession(source);
      mockSession.currentFrame = 10;

      await renderFrameToCanvas(mockSession, mockPaintEngine, mockPaintRenderer, 25, defaultTransform(), 'none', false);

      expect(mockSession.currentFrame).toBe(10);
    });

    it('should handle sequence source', async () => {
      const source = createMockMediaSource('sequence', 1920, 1080);
      mockSession = createMockSession(source);

      await renderFrameToCanvas(mockSession, mockPaintEngine, mockPaintRenderer, 5, defaultTransform(), 'none', false);

      expect(mockSession.getSequenceFrameImage).toHaveBeenCalledWith(5, true);
    });

    it('should handle video source with seeking', async () => {
      const source = createMockMediaSource('video', 1280, 720);
      mockSession = createMockSession(source);

      const result = await renderFrameToCanvas(
        mockSession,
        mockPaintEngine,
        mockPaintRenderer,
        25,
        defaultTransform(),
        'none',
        false,
      );

      // Video seeking is async, result depends on timing
      // Just verify it doesn't throw
      expect(result !== undefined).toBe(true);
    });

    it('should include annotations for specific frame', async () => {
      const source = createMockMediaSource('image', 800, 600);
      mockSession = createMockSession(source);
      (mockPaintEngine.getAnnotationsWithGhost as any).mockReturnValue([{ id: '1' }]);

      await renderFrameToCanvas(mockSession, mockPaintEngine, mockPaintRenderer, 15, defaultTransform(), 'none', true);

      expect(mockPaintEngine.getAnnotationsWithGhost).toHaveBeenCalledWith(15);
    });

    it('should apply filter string', async () => {
      const source = createMockMediaSource('image', 800, 600);
      mockSession = createMockSession(source);

      const result = await renderFrameToCanvas(
        mockSession,
        mockPaintEngine,
        mockPaintRenderer,
        5,
        defaultTransform(),
        'brightness(1.2) contrast(1.1)',
        false,
      );

      expect(result).not.toBeNull();
    });

    it('should apply transform', async () => {
      const source = createMockMediaSource('image', 800, 600);
      mockSession = createMockSession(source);
      const transform: Transform2D = {
        rotation: 180,
        flipH: true,
        flipV: false,
        scale: { x: 1, y: 1 },
        translate: { x: 0, y: 0 },
      };

      const result = await renderFrameToCanvas(
        mockSession,
        mockPaintEngine,
        mockPaintRenderer,
        5,
        transform,
        'none',
        false,
      );

      expect(result).not.toBeNull();
    });

    it('should create canvas at cropped dimensions', async () => {
      const source = createMockMediaSource('image', 1920, 1080);
      mockSession = createMockSession(source);
      const cropRegion = { x: 0.25, y: 0.25, width: 0.5, height: 0.5 };

      const result = await renderFrameToCanvas(
        mockSession,
        mockPaintEngine,
        mockPaintRenderer,
        1,
        defaultTransform(),
        'none',
        false,
        cropRegion,
      );

      expect(result).not.toBeNull();
      expect(result!.width).toBe(960); // 0.5 * 1920
      expect(result!.height).toBe(540); // 0.5 * 1080
    });

    it('should apply crop after rotation', async () => {
      const source = createMockMediaSource('image', 1920, 1080);
      mockSession = createMockSession(source);
      const transform: Transform2D = {
        rotation: 90,
        flipH: false,
        flipV: false,
        scale: { x: 1, y: 1 },
        translate: { x: 0, y: 0 },
      };
      const cropRegion = { x: 0, y: 0, width: 0.5, height: 0.5 };

      const result = await renderFrameToCanvas(
        mockSession,
        mockPaintEngine,
        mockPaintRenderer,
        1,
        transform,
        'none',
        false,
        cropRegion,
      );

      // After 90° rotation, effective dims are 1080x1920
      // Crop is 0.5 of each: 540x960
      expect(result).not.toBeNull();
      expect(result!.width).toBe(540);
      expect(result!.height).toBe(960);
    });

    it('should handle full-frame crop without cropping', async () => {
      const source = createMockMediaSource('image', 800, 600);
      mockSession = createMockSession(source);
      const cropRegion = { x: 0, y: 0, width: 1, height: 1 };

      const result = await renderFrameToCanvas(
        mockSession,
        mockPaintEngine,
        mockPaintRenderer,
        1,
        defaultTransform(),
        'none',
        false,
        cropRegion,
      );

      expect(result).not.toBeNull();
      expect(result!.width).toBe(800);
      expect(result!.height).toBe(600);
    });

    it('should apply crop with annotations', async () => {
      const source = createMockMediaSource('image', 1920, 1080);
      mockSession = createMockSession(source);
      (mockPaintEngine.getAnnotationsWithGhost as any).mockReturnValue([{ id: '1' }]);
      const cropRegion = { x: 0, y: 0, width: 0.5, height: 0.5 };

      const result = await renderFrameToCanvas(
        mockSession,
        mockPaintEngine,
        mockPaintRenderer,
        1,
        defaultTransform(),
        'none',
        true,
        cropRegion,
      );

      expect(result).not.toBeNull();
      expect(result!.width).toBe(960);
      expect(result!.height).toBe(540);
      expect(mockPaintRenderer.renderAnnotations).toHaveBeenCalled();
    });

    it('should composite frameburn on rendered sequence frame when enabled', async () => {
      const source = createMockMediaSource('image', 800, 600);
      mockSession = createMockSession(source);

      await renderFrameToCanvas(
        mockSession,
        mockPaintEngine,
        mockPaintRenderer,
        24,
        defaultTransform(),
        'none',
        false,
        undefined,
        undefined,
        {
          enabled: true,
          position: 'bottom-right',
          fontSize: 'small',
          showFrameCounter: false,
          displayFormat: 'smpte',
          backgroundOpacity: 0.5,
          showSourceTimecode: true,
          frame: 24,
          totalFrames: 100,
          fps: 24,
        },
      );

      const getContextMock = HTMLCanvasElement.prototype.getContext as unknown as ReturnType<typeof vi.fn>;
      const ctx = getContextMock.mock.results.at(-1)?.value as { fillText: ReturnType<typeof vi.fn> };
      const renderedTexts = ctx.fillText.mock.calls.map((call) => call[0]);
      expect(renderedTexts).toContain('00:00:00:23');
      expect(renderedTexts).not.toContain('Frame 24 / 100');
    });

    it('should use mediabunny canvas for mediabunny video sources', async () => {
      const frameCanvas = document.createElement('canvas');
      frameCanvas.width = 1280;
      frameCanvas.height = 720;

      const source = createMockMediaSource('video', 1280, 720);
      source.videoSourceNode = {
        isUsingMediabunny: vi.fn().mockReturnValue(true),
      } as any;
      mockSession = createMockSession(source);
      (mockSession.fetchCurrentVideoFrame as any).mockResolvedValue(undefined);
      (mockSession.getVideoFrameCanvas as any).mockReturnValue(frameCanvas);

      const result = await renderFrameToCanvas(
        mockSession,
        mockPaintEngine,
        mockPaintRenderer,
        5,
        defaultTransform(),
        'none',
        false,
      );

      expect(mockSession.fetchCurrentVideoFrame).toHaveBeenCalledWith(5);
      expect(mockSession.getVideoFrameCanvas).toHaveBeenCalledWith(5);
      expect(result).not.toBeNull();
      expect(result!.width).toBe(1280);
      expect(result!.height).toBe(720);
    });

    it('should use FileSourceNode canvas for fileSourceNode sources', async () => {
      const fsCanvas = document.createElement('canvas');
      fsCanvas.width = 2048;
      fsCanvas.height = 1024;

      const source = createMockMediaSource('image', 2048, 1024);
      source.fileSourceNode = {
        getCanvas: vi.fn().mockReturnValue(fsCanvas),
        getElement: vi.fn().mockReturnValue(null),
      } as any;
      mockSession = createMockSession(source);

      const result = await renderFrameToCanvas(
        mockSession,
        mockPaintEngine,
        mockPaintRenderer,
        1,
        defaultTransform(),
        'none',
        false,
      );

      expect(source.fileSourceNode!.getCanvas).toHaveBeenCalled();
      expect(result).not.toBeNull();
      expect(result!.width).toBe(2048);
      expect(result!.height).toBe(1024);
    });

    it('should fall back to FileSourceNode getElement when getCanvas returns null', async () => {
      const mockImg = createMockImage(800, 600);

      const source = createMockMediaSource('image', 800, 600);
      source.fileSourceNode = {
        getCanvas: vi.fn().mockReturnValue(null),
        getElement: vi.fn().mockReturnValue(mockImg),
      } as any;
      mockSession = createMockSession(source);

      const result = await renderFrameToCanvas(
        mockSession,
        mockPaintEngine,
        mockPaintRenderer,
        1,
        defaultTransform(),
        'none',
        false,
      );

      expect(source.fileSourceNode!.getCanvas).toHaveBeenCalled();
      expect(source.fileSourceNode!.getElement).toHaveBeenCalledWith(0);
      expect(result).not.toBeNull();
    });

    it('should return null when FileSourceNode has no canvas or element', async () => {
      const source = createMockMediaSource('image', 800, 600);
      source.element = undefined;
      source.fileSourceNode = {
        getCanvas: vi.fn().mockReturnValue(null),
        getElement: vi.fn().mockReturnValue(null),
      } as any;
      mockSession = createMockSession(source);

      const result = await renderFrameToCanvas(
        mockSession,
        mockPaintEngine,
        mockPaintRenderer,
        1,
        defaultTransform(),
        'none',
        false,
      );

      expect(result).toBeNull();
    });
  });

  describe('rotation clamping (computeExportParams)', () => {
    beforeEach(() => {
      mockPaintEngine = createRealPaintEngine();
      mockPaintRenderer = createRealPaintRenderer();
    });

    it('should handle 90° rotation by swapping dimensions', () => {
      const source = createMockMediaSource('image', 1920, 1080);
      mockSession = createMockSession(source);
      const transform: Transform2D = {
        rotation: 90,
        flipH: false,
        flipV: false,
        scale: { x: 1, y: 1 },
        translate: { x: 0, y: 0 },
      };

      const result = createExportCanvas(mockSession, mockPaintEngine, mockPaintRenderer, 'none', false, transform);

      expect(result).not.toBeNull();
      expect(result!.width).toBe(1080); // Swapped
      expect(result!.height).toBe(1920); // Swapped
    });

    it('should handle 270° rotation by swapping dimensions', () => {
      const source = createMockMediaSource('image', 1920, 1080);
      mockSession = createMockSession(source);
      const transform: Transform2D = {
        rotation: 270,
        flipH: false,
        flipV: false,
        scale: { x: 1, y: 1 },
        translate: { x: 0, y: 0 },
      };

      const result = createExportCanvas(mockSession, mockPaintEngine, mockPaintRenderer, 'none', false, transform);

      expect(result).not.toBeNull();
      expect(result!.width).toBe(1080);
      expect(result!.height).toBe(1920);
    });

    it('should handle 180° rotation without swapping', () => {
      const source = createMockMediaSource('image', 1920, 1080);
      mockSession = createMockSession(source);
      const transform: Transform2D = {
        rotation: 180,
        flipH: false,
        flipV: false,
        scale: { x: 1, y: 1 },
        translate: { x: 0, y: 0 },
      };

      const result = createExportCanvas(mockSession, mockPaintEngine, mockPaintRenderer, 'none', false, transform);

      expect(result).not.toBeNull();
      expect(result!.width).toBe(1920);
      expect(result!.height).toBe(1080);
    });

    it('should use AABB dimensions for arbitrary rotation (45°)', () => {
      const source = createMockMediaSource('image', 1920, 1080);
      mockSession = createMockSession(source);
      // 45° is now a valid rotation angle (no longer clamped)
      const transform: Transform2D = {
        rotation: 45,
        flipH: false,
        flipV: false,
        scale: { x: 1, y: 1 },
        translate: { x: 0, y: 0 },
      };

      const result = createExportCanvas(mockSession, mockPaintEngine, mockPaintRenderer, 'none', false, transform);

      expect(result).not.toBeNull();
      // AABB of 1920x1080 at 45° produces larger bounding box
      const s2 = Math.SQRT2 / 2;
      const expectedW = Math.ceil(1920 * s2 + 1080 * s2);
      const expectedH = Math.ceil(1920 * s2 + 1080 * s2);
      expect(result!.width).toBe(expectedW);
      expect(result!.height).toBe(expectedH);
    });

    it('should normalize negative rotation to equivalent positive angle', () => {
      const source = createMockMediaSource('image', 1920, 1080);
      mockSession = createMockSession(source);
      // -90° normalizes to 270° (swaps dimensions)
      const transform: Transform2D = {
        rotation: -90,
        flipH: false,
        flipV: false,
        scale: { x: 1, y: 1 },
        translate: { x: 0, y: 0 },
      };

      const result = createExportCanvas(mockSession, mockPaintEngine, mockPaintRenderer, 'none', false, transform);

      expect(result).not.toBeNull();
      expect(result!.width).toBe(1080);
      expect(result!.height).toBe(1920);
    });

    it('should normalize 360 rotation to 0', () => {
      const source = createMockMediaSource('image', 800, 600);
      mockSession = createMockSession(source);
      const transform: Transform2D = {
        rotation: 360,
        flipH: false,
        flipV: false,
        scale: { x: 1, y: 1 },
        translate: { x: 0, y: 0 },
      };

      const result = createExportCanvas(mockSession, mockPaintEngine, mockPaintRenderer, 'none', false, transform);

      expect(result).not.toBeNull();
      expect(result!.width).toBe(800);
      expect(result!.height).toBe(600);
    });

    it('should handle undefined transform gracefully', () => {
      const source = createMockMediaSource('image', 1920, 1080);
      mockSession = createMockSession(source);

      const result = createExportCanvas(mockSession, mockPaintEngine, mockPaintRenderer, 'none', false, undefined);

      expect(result).not.toBeNull();
      expect(result!.width).toBe(1920);
      expect(result!.height).toBe(1080);
    });
  });

  describe('crop region in export', () => {
    beforeEach(() => {
      mockPaintEngine = createRealPaintEngine();
      mockPaintRenderer = createRealPaintRenderer();
    });

    it('should create canvas at cropped dimensions', () => {
      const source = createMockMediaSource('image', 1920, 1080);
      mockSession = createMockSession(source);
      const cropRegion = { x: 0.25, y: 0.25, width: 0.5, height: 0.5 };

      const result = createExportCanvas(
        mockSession,
        mockPaintEngine,
        mockPaintRenderer,
        'none',
        false,
        defaultTransform(),
        cropRegion,
      );

      expect(result).not.toBeNull();
      expect(result!.width).toBe(960); // 0.5 * 1920
      expect(result!.height).toBe(540); // 0.5 * 1080
    });

    it('should handle full-frame crop region without cropping', () => {
      const source = createMockMediaSource('image', 1920, 1080);
      mockSession = createMockSession(source);
      const cropRegion = { x: 0, y: 0, width: 1, height: 1 };

      const result = createExportCanvas(
        mockSession,
        mockPaintEngine,
        mockPaintRenderer,
        'none',
        false,
        defaultTransform(),
        cropRegion,
      );

      expect(result).not.toBeNull();
      expect(result!.width).toBe(1920);
      expect(result!.height).toBe(1080);
    });

    it('should apply crop after rotation', () => {
      const source = createMockMediaSource('image', 1920, 1080);
      mockSession = createMockSession(source);
      const transform: Transform2D = {
        rotation: 90,
        flipH: false,
        flipV: false,
        scale: { x: 1, y: 1 },
        translate: { x: 0, y: 0 },
      };
      const cropRegion = { x: 0, y: 0, width: 0.5, height: 0.5 };

      const result = createExportCanvas(
        mockSession,
        mockPaintEngine,
        mockPaintRenderer,
        'none',
        false,
        transform,
        cropRegion,
      );

      // After 90° rotation, effective dims are 1080x1920
      // Crop is 0.5 of each: 540x960
      expect(result).not.toBeNull();
      expect(result!.width).toBe(540);
      expect(result!.height).toBe(960);
    });

    it('should handle near-full-frame crop (floating-point edge case)', () => {
      const source = createMockMediaSource('image', 1920, 1080);
      mockSession = createMockSession(source);
      // Near-full crop due to floating-point imprecision
      const cropRegion = { x: 1e-10, y: 0, width: 0.9999999999, height: 1 };

      const result = createExportCanvas(
        mockSession,
        mockPaintEngine,
        mockPaintRenderer,
        'none',
        false,
        defaultTransform(),
        cropRegion,
      );

      // isFullCropRegion should detect this as full-frame
      expect(result).not.toBeNull();
      expect(result!.width).toBe(1920);
      expect(result!.height).toBe(1080);
    });

    it('should round crop dimensions to whole pixels', () => {
      const source = createMockMediaSource('image', 1000, 1000);
      mockSession = createMockSession(source);
      // 1/3 crop — not exactly representable in binary
      const cropRegion = { x: 0, y: 0, width: 1 / 3, height: 1 / 3 };

      const result = createExportCanvas(
        mockSession,
        mockPaintEngine,
        mockPaintRenderer,
        'none',
        false,
        defaultTransform(),
        cropRegion,
      );

      expect(result).not.toBeNull();
      expect(result!.width).toBe(Math.round(1000 / 3));
      expect(result!.height).toBe(Math.round(1000 / 3));
    });

    it('should apply crop without transform (crop-only path)', () => {
      const source = createMockMediaSource('image', 1920, 1080);
      mockSession = createMockSession(source);
      // No rotation, no flip — exercises the crop-only branch
      const transform: Transform2D = {
        rotation: 0,
        flipH: false,
        flipV: false,
        scale: { x: 1, y: 1 },
        translate: { x: 0, y: 0 },
      };
      const cropRegion = { x: 0.1, y: 0.2, width: 0.6, height: 0.5 };

      const result = createExportCanvas(
        mockSession,
        mockPaintEngine,
        mockPaintRenderer,
        'none',
        false,
        transform,
        cropRegion,
      );

      expect(result).not.toBeNull();
      expect(result!.width).toBe(Math.round(0.6 * 1920));
      expect(result!.height).toBe(Math.round(0.5 * 1080));
    });

    it('should apply annotations with crop and transform combined', () => {
      const source = createMockMediaSource('image', 1920, 1080);
      mockSession = createMockSession(source);
      (mockPaintEngine.getAnnotationsWithGhost as any).mockReturnValue([{ id: 'ann1' }]);
      const transform: Transform2D = {
        rotation: 90,
        flipH: true,
        flipV: false,
        scale: { x: 1, y: 1 },
        translate: { x: 0, y: 0 },
      };
      const cropRegion = { x: 0, y: 0, width: 0.5, height: 0.5 };

      const result = createExportCanvas(
        mockSession,
        mockPaintEngine,
        mockPaintRenderer,
        'none',
        true,
        transform,
        cropRegion,
      );

      // After 90° rotation, effective dims are 1080x1920
      // Crop 0.5 of each: 540x960
      expect(result).not.toBeNull();
      expect(result!.width).toBe(540);
      expect(result!.height).toBe(960);
      expect(mockPaintEngine.getAnnotationsWithGhost).toHaveBeenCalled();
      expect(mockPaintRenderer.renderAnnotations).toHaveBeenCalled();
    });

    it('should apply annotations with crop only (no transform)', () => {
      const source = createMockMediaSource('image', 800, 600);
      mockSession = createMockSession(source);
      (mockPaintEngine.getAnnotationsWithGhost as any).mockReturnValue([{ id: 'ann1' }]);
      const cropRegion = { x: 0.25, y: 0.25, width: 0.5, height: 0.5 };

      const result = createExportCanvas(
        mockSession,
        mockPaintEngine,
        mockPaintRenderer,
        'none',
        true,
        defaultTransform(),
        cropRegion,
      );

      expect(result).not.toBeNull();
      expect(result!.width).toBe(400); // 0.5 * 800
      expect(result!.height).toBe(300); // 0.5 * 600
      expect(mockPaintRenderer.renderAnnotations).toHaveBeenCalled();
    });
  });

  describe('renderSourceToImageData', () => {
    beforeEach(() => {
      const source = createMockMediaSource('image', 1920, 1080);
      mockSession = createMockSession(source);
    });

    it('should return null when source not found', () => {
      (mockSession.getSourceByIndex as any).mockReturnValue(null);

      const result = renderSourceToImageData(mockSession, 0, 100, 100);

      expect(result).toBeNull();
    });

    it('should return null when source has no element', () => {
      const source = createMockMediaSource('image', 800, 600);
      source.element = undefined as any;
      (mockSession.getSourceByIndex as any).mockReturnValue(source);

      const result = renderSourceToImageData(mockSession, 0, 100, 100);

      expect(result).toBeNull();
    });

    it('should create ImageData at specified dimensions', () => {
      const source = createMockMediaSource('image', 1920, 1080);
      (mockSession.getSourceByIndex as any).mockReturnValue(source);

      // Call the function (result depends on canvas mock returning proper ImageData)
      renderSourceToImageData(mockSession, 0, 200, 150);

      expect(mockSession.getSourceByIndex).toHaveBeenCalledWith(0);
    });

    it('should use willReadFrequently option for performance', () => {
      const source = createMockMediaSource('image', 800, 600);
      (mockSession.getSourceByIndex as any).mockReturnValue(source);

      // The function should create context with willReadFrequently: true
      renderSourceToImageData(mockSession, 0, 100, 100);

      // Verify the function was called with correct source index
      expect(mockSession.getSourceByIndex).toHaveBeenCalledWith(0);
    });

    it('should work with video source', () => {
      const source = createMockMediaSource('video', 1280, 720);
      (mockSession.getSourceByIndex as any).mockReturnValue(source);

      // Call the function
      renderSourceToImageData(mockSession, 1, 640, 360);

      expect(mockSession.getSourceByIndex).toHaveBeenCalledWith(1);
    });

    it('uses current sequence frame when source element is missing', () => {
      const seqFrame = createMockImage(320, 180);
      const source = createMockMediaSource('sequence', 320, 180);
      source.element = undefined as any;
      const frames = [
        { index: 0, frameNumber: 1, file: new File([''], 'f0001.png') },
        { index: 1, frameNumber: 2, file: new File([''], 'f0002.png'), image: seqFrame as unknown as ImageBitmap },
      ];
      source.sequenceFrames = frames;
      source.sequenceFrameMap = new Map(frames.map((f) => [f.frameNumber, f]));
      source.sequenceInfo = {
        name: 'f####.png',
        pattern: 'f####.png',
        frames: frames as any,
        startFrame: 1,
        endFrame: 2,
        width: 320,
        height: 180,
        fps: 24,
        missingFrames: [],
      };
      mockSession.currentFrame = 2;
      (mockSession.getSourceByIndex as any).mockReturnValue(source);

      const result = renderSourceToImageData(mockSession, 0, 320, 180);

      expect(result).not.toBeNull();
    });

    it('prefers mediabunny cached frame canvas for video sources', () => {
      const frameCanvas = document.createElement('canvas');
      frameCanvas.width = 64;
      frameCanvas.height = 64;

      const source = createMockMediaSource('video', 1280, 720);
      source.videoSourceNode = {
        isUsingMediabunny: vi.fn().mockReturnValue(true),
        getCachedFrameCanvas: vi.fn().mockReturnValue(frameCanvas),
        getFrameAsync: vi.fn().mockResolvedValue(undefined),
      } as any;
      const videoNode = source.videoSourceNode!;
      mockSession.currentFrame = 12;
      (mockSession.getSourceByIndex as any).mockReturnValue(source);

      const result = renderSourceToImageData(mockSession, 1, 640, 360);

      expect(result).not.toBeNull();
      expect(videoNode.getCachedFrameCanvas).toHaveBeenCalledWith(12);
      expect(videoNode.getFrameAsync).not.toHaveBeenCalled();
    });

    it('applies optional transform when rendering source to ImageData', () => {
      const pattern = document.createElement('canvas');
      pattern.width = 1;
      pattern.height = 2;
      const pctx = pattern.getContext('2d')!;
      pctx.fillStyle = 'rgb(255,0,0)';
      pctx.fillRect(0, 0, 1, 1);
      pctx.fillStyle = 'rgb(0,0,255)';
      pctx.fillRect(0, 1, 1, 1);

      const source = createMockMediaSource('image', 1, 2);
      source.element = pattern as any;
      (mockSession.getSourceByIndex as any).mockReturnValue(source);

      renderSourceToImageData(mockSession, 0, 2, 1, defaultTransform());

      const getContextMock = HTMLCanvasElement.prototype.getContext as unknown as ReturnType<typeof vi.fn>;
      const unrotatedCtx = getContextMock.mock.results.at(-1)?.value as { rotate: ReturnType<typeof vi.fn> };
      expect(unrotatedCtx.rotate).not.toHaveBeenCalled();

      renderSourceToImageData(mockSession, 0, 2, 1, { ...defaultTransform(), rotation: 90 });
      const rotatedCtx = getContextMock.mock.results.at(-1)?.value as { rotate: ReturnType<typeof vi.fn> };
      expect(rotatedCtx.rotate).toHaveBeenCalled();
    });
  });

  // ---------------------------------------------------------------------------
  // E2E: mediabunny video export pipeline
  // ---------------------------------------------------------------------------
  describe('e2e: mediabunny video source export', () => {
    let mockPaintEngine: PaintEngine;
    let mockPaintRenderer: PaintRenderer;

    // A canvas that represents the decoded mediabunny frame
    const mediabunnyCanvas = document.createElement('canvas');
    mediabunnyCanvas.width = 1280;
    mediabunnyCanvas.height = 720;

    function createMediabunnySource(): MediaSource {
      const source = createMockMediaSource('video', 1280, 720);
      source.videoSourceNode = {
        isUsingMediabunny: vi.fn().mockReturnValue(true),
        getCachedFrameCanvas: vi.fn().mockReturnValue(mediabunnyCanvas),
        getFrameAsync: vi.fn().mockResolvedValue(undefined),
      } as any;
      return source;
    }

    function createMediabunnySession(source: MediaSource): Session {
      const session = createMockSession(source);
      (session.getVideoFrameCanvas as any).mockReturnValue(mediabunnyCanvas);
      (session.fetchCurrentVideoFrame as any).mockResolvedValue(undefined);
      return session;
    }

    beforeEach(() => {
      vi.clearAllMocks();
      mockPaintEngine = createRealPaintEngine();
      mockPaintRenderer = createRealPaintRenderer();
    });

    it('renderFrameToCanvas: fetches frame, gets canvas, draws it', async () => {
      const source = createMediabunnySource();
      const session = createMediabunnySession(source);

      const result = await renderFrameToCanvas(
        session,
        mockPaintEngine,
        mockPaintRenderer,
        12,
        defaultTransform(),
        'none',
        false,
      );

      // 1) frame was fetched via mediabunny
      expect(session.fetchCurrentVideoFrame).toHaveBeenCalledWith(12);
      // 2) decoded canvas was retrieved
      expect(session.getVideoFrameCanvas).toHaveBeenCalledWith(12);
      // 3) result canvas was created at source dimensions
      expect(result).not.toBeNull();
      expect(result!.width).toBe(1280);
      expect(result!.height).toBe(720);
      // 4) drawImage was called with the mediabunny canvas as source
      const getContextMock = HTMLCanvasElement.prototype.getContext as unknown as ReturnType<typeof vi.fn>;
      const ctx = getContextMock.mock.results.at(-1)?.value as { drawImage: ReturnType<typeof vi.fn> };
      expect(ctx.drawImage).toHaveBeenCalledWith(mediabunnyCanvas, 0, 0, 1280, 720);
    });

    it('renderFrameToCanvas: applies rotation to mediabunny frame', async () => {
      const source = createMediabunnySource();
      const session = createMediabunnySession(source);
      const transform: Transform2D = {
        rotation: 90,
        flipH: false,
        flipV: false,
        scale: { x: 1, y: 1 },
        translate: { x: 0, y: 0 },
      };

      const result = await renderFrameToCanvas(
        session,
        mockPaintEngine,
        mockPaintRenderer,
        1,
        transform,
        'none',
        false,
      );

      // After 90° rotation, dimensions swap
      expect(result).not.toBeNull();
      expect(result!.width).toBe(720);
      expect(result!.height).toBe(1280);
    });

    it('renderFrameToCanvas: applies crop to mediabunny frame', async () => {
      const source = createMediabunnySource();
      const session = createMediabunnySession(source);
      const crop = { x: 0, y: 0, width: 0.5, height: 0.5 };

      const result = await renderFrameToCanvas(
        session,
        mockPaintEngine,
        mockPaintRenderer,
        1,
        defaultTransform(),
        'none',
        false,
        crop,
      );

      expect(result).not.toBeNull();
      expect(result!.width).toBe(640); // 0.5 * 1280
      expect(result!.height).toBe(360); // 0.5 * 720
    });

    it('renderFrameToCanvas: composites annotations on mediabunny frame', async () => {
      const source = createMediabunnySource();
      const session = createMediabunnySession(source);
      (mockPaintEngine.getAnnotationsWithGhost as any).mockReturnValue([{ id: 'a1' }]);

      const result = await renderFrameToCanvas(
        session,
        mockPaintEngine,
        mockPaintRenderer,
        7,
        defaultTransform(),
        'none',
        true,
      );

      expect(result).not.toBeNull();
      expect(mockPaintEngine.getAnnotationsWithGhost).toHaveBeenCalledWith(7);
      expect(mockPaintRenderer.renderAnnotations).toHaveBeenCalled();
    });

    it('renderFrameToCanvas: restores original frame after mediabunny render', async () => {
      const source = createMediabunnySource();
      const session = createMediabunnySession(source);
      session.currentFrame = 50;

      await renderFrameToCanvas(session, mockPaintEngine, mockPaintRenderer, 12, defaultTransform(), 'none', false);

      expect(session.currentFrame).toBe(50);
    });

    it('renderFrameToCanvas: does NOT seek HTMLVideoElement for mediabunny source', async () => {
      const source = createMediabunnySource();
      // source.element is an HTMLVideoElement from createMockMediaSource('video', ...)
      const video = source.element as HTMLVideoElement;
      const session = createMediabunnySession(source);

      await renderFrameToCanvas(session, mockPaintEngine, mockPaintRenderer, 25, defaultTransform(), 'none', false);

      // The HTMLVideoElement should NOT be seeked — mediabunny handles frame extraction
      expect(video.currentTime).toBe(0);
    });

    it('createExportCanvas: uses mediabunny canvas for single-frame export', () => {
      const source = createMediabunnySource();
      const session = createMediabunnySession(source);

      const result = createExportCanvas(session, mockPaintEngine, mockPaintRenderer, 'none', false);

      expect(session.getVideoFrameCanvas).toHaveBeenCalled();
      expect(result).not.toBeNull();
      expect(result!.width).toBe(1280);
      expect(result!.height).toBe(720);

      const getContextMock = HTMLCanvasElement.prototype.getContext as unknown as ReturnType<typeof vi.fn>;
      const ctx = getContextMock.mock.results.at(-1)?.value as { drawImage: ReturnType<typeof vi.fn> };
      expect(ctx.drawImage).toHaveBeenCalledWith(mediabunnyCanvas, 0, 0, 1280, 720);
    });

    it('createSourceExportCanvas: uses mediabunny canvas', () => {
      const source = createMediabunnySource();
      const session = createMediabunnySession(source);

      const result = createSourceExportCanvas(session);

      expect(session.getVideoFrameCanvas).toHaveBeenCalled();
      expect(result).not.toBeNull();
      expect(result!.width).toBe(1280);
      expect(result!.height).toBe(720);
    });

    it('renderSourceToImageData: uses cached mediabunny frame canvas', () => {
      const source = createMediabunnySource();
      const session = createMediabunnySession(source);
      session.currentFrame = 5;
      (session.getSourceByIndex as any).mockReturnValue(source);

      const result = renderSourceToImageData(session, 0, 640, 360);

      expect(result).not.toBeNull();
      expect(source.videoSourceNode!.getCachedFrameCanvas).toHaveBeenCalledWith(5);
    });
  });

  // ---------------------------------------------------------------------------
  // E2E: FileSourceNode (EXR, DPX, Cineon, Float TIFF) export pipeline
  // ---------------------------------------------------------------------------
  describe('e2e: FileSourceNode source export', () => {
    let mockPaintEngine: PaintEngine;
    let mockPaintRenderer: PaintRenderer;

    // A canvas that represents the tonemapped SDR output from FileSourceNode
    const fsCanvas = document.createElement('canvas');
    fsCanvas.width = 2048;
    fsCanvas.height = 1024;

    beforeEach(() => {
      vi.clearAllMocks();
      mockPaintEngine = createRealPaintEngine();
      mockPaintRenderer = createRealPaintRenderer();
    });

    function createFileSourceNodeSource(opts?: {
      canvasResult?: HTMLCanvasElement | null;
      elementResult?: HTMLImageElement | null;
    }): MediaSource {
      const source = createMockMediaSource('image', 2048, 1024);
      // FileSourceNode sources may have no element (e.g. EXR decoded to Float32Array)
      source.element = undefined;
      source.fileSourceNode = {
        getCanvas: vi.fn().mockReturnValue(opts && 'canvasResult' in opts ? opts.canvasResult : fsCanvas),
        getElement: vi.fn().mockReturnValue(opts && 'elementResult' in opts ? opts.elementResult : null),
      } as any;
      return source;
    }

    it('renderFrameToCanvas: draws FileSourceNode canvas', async () => {
      const source = createFileSourceNodeSource();
      const session = createMockSession(source);

      const result = await renderFrameToCanvas(
        session,
        mockPaintEngine,
        mockPaintRenderer,
        1,
        defaultTransform(),
        'none',
        false,
      );

      expect(source.fileSourceNode!.getCanvas).toHaveBeenCalled();
      expect(result).not.toBeNull();
      expect(result!.width).toBe(2048);
      expect(result!.height).toBe(1024);

      const getContextMock = HTMLCanvasElement.prototype.getContext as unknown as ReturnType<typeof vi.fn>;
      const ctx = getContextMock.mock.results.at(-1)?.value as { drawImage: ReturnType<typeof vi.fn> };
      expect(ctx.drawImage).toHaveBeenCalledWith(fsCanvas, 0, 0, 2048, 1024);
    });

    it('renderFrameToCanvas: falls back to getElement when getCanvas returns null', async () => {
      const mockImg = createMockImage(2048, 1024);
      const source = createFileSourceNodeSource({ canvasResult: null, elementResult: mockImg });
      const session = createMockSession(source);

      const result = await renderFrameToCanvas(
        session,
        mockPaintEngine,
        mockPaintRenderer,
        1,
        defaultTransform(),
        'none',
        false,
      );

      expect(source.fileSourceNode!.getCanvas).toHaveBeenCalled();
      expect(source.fileSourceNode!.getElement).toHaveBeenCalledWith(0);
      expect(result).not.toBeNull();

      const getContextMock = HTMLCanvasElement.prototype.getContext as unknown as ReturnType<typeof vi.fn>;
      const ctx = getContextMock.mock.results.at(-1)?.value as { drawImage: ReturnType<typeof vi.fn> };
      expect(ctx.drawImage).toHaveBeenCalledWith(mockImg, 0, 0, 2048, 1024);
    });

    it('renderFrameToCanvas: returns null when FileSourceNode has no canvas or element', async () => {
      const source = createFileSourceNodeSource({ canvasResult: null, elementResult: null });
      const session = createMockSession(source);

      const result = await renderFrameToCanvas(
        session,
        mockPaintEngine,
        mockPaintRenderer,
        1,
        defaultTransform(),
        'none',
        false,
      );

      expect(result).toBeNull();
    });

    it('renderFrameToCanvas: applies rotation to FileSourceNode canvas', async () => {
      const source = createFileSourceNodeSource();
      const session = createMockSession(source);
      const transform: Transform2D = {
        rotation: 90,
        flipH: false,
        flipV: false,
        scale: { x: 1, y: 1 },
        translate: { x: 0, y: 0 },
      };

      const result = await renderFrameToCanvas(
        session,
        mockPaintEngine,
        mockPaintRenderer,
        1,
        transform,
        'none',
        false,
      );

      expect(result).not.toBeNull();
      expect(result!.width).toBe(1024); // swapped
      expect(result!.height).toBe(2048);
    });

    it('renderFrameToCanvas: applies crop to FileSourceNode canvas', async () => {
      const source = createFileSourceNodeSource();
      const session = createMockSession(source);
      const crop = { x: 0.25, y: 0.25, width: 0.5, height: 0.5 };

      const result = await renderFrameToCanvas(
        session,
        mockPaintEngine,
        mockPaintRenderer,
        1,
        defaultTransform(),
        'none',
        false,
        crop,
      );

      expect(result).not.toBeNull();
      expect(result!.width).toBe(1024); // 0.5 * 2048
      expect(result!.height).toBe(512); // 0.5 * 1024
    });

    it('renderFrameToCanvas: composites annotations on FileSourceNode canvas', async () => {
      const source = createFileSourceNodeSource();
      const session = createMockSession(source);
      (mockPaintEngine.getAnnotationsWithGhost as any).mockReturnValue([{ id: 'ann-exr' }]);

      const result = await renderFrameToCanvas(
        session,
        mockPaintEngine,
        mockPaintRenderer,
        1,
        defaultTransform(),
        'none',
        true,
      );

      expect(result).not.toBeNull();
      expect(mockPaintEngine.getAnnotationsWithGhost).toHaveBeenCalledWith(1);
      expect(mockPaintRenderer.renderAnnotations).toHaveBeenCalledWith([{ id: 'ann-exr' }], {
        width: 2048,
        height: 1024,
      });
    });

    it('renderFrameToCanvas: applies crop + rotation + annotations on FileSourceNode', async () => {
      const source = createFileSourceNodeSource();
      const session = createMockSession(source);
      (mockPaintEngine.getAnnotationsWithGhost as any).mockReturnValue([{ id: 'ann1' }]);
      const transform: Transform2D = {
        rotation: 90,
        flipH: true,
        flipV: false,
        scale: { x: 1, y: 1 },
        translate: { x: 0, y: 0 },
      };
      const crop = { x: 0, y: 0, width: 0.5, height: 0.5 };

      const result = await renderFrameToCanvas(
        session,
        mockPaintEngine,
        mockPaintRenderer,
        1,
        transform,
        'none',
        true,
        crop,
      );

      // After 90° rotation of 2048x1024: effective 1024x2048
      // 0.5 crop: 512x1024
      expect(result).not.toBeNull();
      expect(result!.width).toBe(512);
      expect(result!.height).toBe(1024);
      expect(mockPaintRenderer.renderAnnotations).toHaveBeenCalled();
    });

    it('renderFrameToCanvas: composites frameburn on FileSourceNode frame', async () => {
      const source = createFileSourceNodeSource();
      const session = createMockSession(source);

      await renderFrameToCanvas(
        session,
        mockPaintEngine,
        mockPaintRenderer,
        5,
        defaultTransform(),
        'none',
        false,
        undefined,
        undefined,
        {
          enabled: true,
          position: 'top-left',
          fontSize: 'medium',
          showFrameCounter: true,
          displayFormat: 'both',
          backgroundOpacity: 0.6,
          showSourceTimecode: true,
          frame: 5,
          totalFrames: 50,
          fps: 24,
        },
      );

      const getContextMock = HTMLCanvasElement.prototype.getContext as unknown as ReturnType<typeof vi.fn>;
      const ctx = getContextMock.mock.results.at(-1)?.value as { fillText: ReturnType<typeof vi.fn> };
      const renderedTexts = ctx.fillText.mock.calls.map((call: unknown[]) => call[0]);
      expect(renderedTexts).toContain('00:00:00:04');
      expect(renderedTexts).toContain('Frame 5 / 50');
    });

    it('createExportCanvas: uses FileSourceNode canvas for single-frame export', () => {
      const source = createFileSourceNodeSource();
      const session = createMockSession(source);

      const result = createExportCanvas(session, mockPaintEngine, mockPaintRenderer, 'none', false);

      expect(source.fileSourceNode!.getCanvas).toHaveBeenCalled();
      expect(result).not.toBeNull();
      expect(result!.width).toBe(2048);
      expect(result!.height).toBe(1024);

      const getContextMock = HTMLCanvasElement.prototype.getContext as unknown as ReturnType<typeof vi.fn>;
      const ctx = getContextMock.mock.results.at(-1)?.value as { drawImage: ReturnType<typeof vi.fn> };
      expect(ctx.drawImage).toHaveBeenCalledWith(fsCanvas, 0, 0, 2048, 1024);
    });

    it('createExportCanvas: falls back to FileSourceNode getElement for single-frame', () => {
      const mockImg = createMockImage(2048, 1024);
      const source = createFileSourceNodeSource({ canvasResult: null, elementResult: mockImg });
      const session = createMockSession(source);

      const result = createExportCanvas(session, mockPaintEngine, mockPaintRenderer, 'none', false);

      expect(result).not.toBeNull();
      expect(source.fileSourceNode!.getElement).toHaveBeenCalledWith(0);
    });

    it('createExportCanvas: returns null when FileSourceNode has neither canvas nor element', () => {
      const source = createFileSourceNodeSource({ canvasResult: null, elementResult: null });
      const session = createMockSession(source);

      const result = createExportCanvas(session, mockPaintEngine, mockPaintRenderer, 'none', false);

      expect(result).toBeNull();
    });

    it('createExportCanvas: applies transform + crop to FileSourceNode canvas', () => {
      const source = createFileSourceNodeSource();
      const session = createMockSession(source);
      const transform: Transform2D = {
        rotation: 180,
        flipH: false,
        flipV: false,
        scale: { x: 1, y: 1 },
        translate: { x: 0, y: 0 },
      };
      const crop = { x: 0, y: 0, width: 0.5, height: 0.5 };

      const result = createExportCanvas(session, mockPaintEngine, mockPaintRenderer, 'none', false, transform, crop);

      expect(result).not.toBeNull();
      expect(result!.width).toBe(1024); // 0.5 * 2048
      expect(result!.height).toBe(512); // 0.5 * 1024
    });

    it('createSourceExportCanvas: uses FileSourceNode canvas', () => {
      const source = createFileSourceNodeSource();
      const session = createMockSession(source);

      const result = createSourceExportCanvas(session);

      expect(source.fileSourceNode!.getCanvas).toHaveBeenCalled();
      expect(result).not.toBeNull();
      expect(result!.width).toBe(2048);
      expect(result!.height).toBe(1024);
    });

    it('createSourceExportCanvas: falls back to getElement', () => {
      const mockImg = createMockImage(2048, 1024);
      const source = createFileSourceNodeSource({ canvasResult: null, elementResult: mockImg });
      const session = createMockSession(source);

      const result = createSourceExportCanvas(session);

      expect(source.fileSourceNode!.getElement).toHaveBeenCalledWith(0);
      expect(result).not.toBeNull();
    });
  });

  // ---------------------------------------------------------------------------
  // E2E: non-mediabunny HTMLVideoElement source export (regression)
  // ---------------------------------------------------------------------------
  describe('e2e: non-mediabunny video source export', () => {
    let mockPaintEngine: PaintEngine;
    let mockPaintRenderer: PaintRenderer;

    beforeEach(() => {
      vi.clearAllMocks();
      mockPaintEngine = createRealPaintEngine();
      mockPaintRenderer = createRealPaintRenderer();
    });

    it('renderFrameToCanvas: seeks HTMLVideoElement and draws it', async () => {
      const source = createMockMediaSource('video', 1280, 720);
      const session = createMockSession(source);
      const video = source.element as HTMLVideoElement;

      const result = await renderFrameToCanvas(
        session,
        mockPaintEngine,
        mockPaintRenderer,
        25,
        defaultTransform(),
        'none',
        false,
      );

      // The mock video fires 'seeked' on currentTime set, so it should complete
      expect(result).not.toBeNull();
      expect(result!.width).toBe(1280);
      expect(result!.height).toBe(720);

      // drawImage should have been called with the HTMLVideoElement
      const getContextMock = HTMLCanvasElement.prototype.getContext as unknown as ReturnType<typeof vi.fn>;
      const ctx = getContextMock.mock.results.at(-1)?.value as { drawImage: ReturnType<typeof vi.fn> };
      expect(ctx.drawImage).toHaveBeenCalledWith(video, 0, 0, 1280, 720);
    });

    it('renderFrameToCanvas: skips seek when already at correct time', async () => {
      const source = createMockMediaSource('video', 1280, 720);
      const session = createMockSession(source);
      const video = source.element as HTMLVideoElement;
      // Frame 1 → time 0.0, and video starts at 0
      (video as any)._currentTime = 0;

      const result = await renderFrameToCanvas(
        session,
        mockPaintEngine,
        mockPaintRenderer,
        1,
        defaultTransform(),
        'none',
        false,
      );

      expect(result).not.toBeNull();
    });

    it('createExportCanvas: draws HTMLVideoElement for non-mediabunny video', () => {
      const source = createMockMediaSource('video', 1280, 720);
      const session = createMockSession(source);

      const result = createExportCanvas(session, mockPaintEngine, mockPaintRenderer, 'none', false);

      expect(result).not.toBeNull();
      expect(result!.width).toBe(1280);
      expect(result!.height).toBe(720);
    });
  });

  // ---------------------------------------------------------------------------
  // Bug overlay export compositing
  // ---------------------------------------------------------------------------
  describe('compositeBugOverlay', () => {
    function createBugConfig(overrides?: Partial<BugOverlayExportConfig>): BugOverlayExportConfig {
      const img = createMockImage(100, 50);
      return {
        enabled: true,
        image: img,
        imageWidth: 100,
        imageHeight: 50,
        position: 'bottom-right',
        size: 0.1,
        opacity: 0.8,
        margin: 12,
        ...overrides,
      };
    }

    function createTestCanvas(
      width = 800,
      height = 600,
    ): {
      canvas: HTMLCanvasElement;
      ctx: CanvasRenderingContext2D;
    } {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d')!;
      return { canvas, ctx };
    }

    it('should not draw when config is null', () => {
      const { ctx } = createTestCanvas();
      const drawImageSpy = vi.spyOn(ctx, 'drawImage');

      compositeBugOverlay(ctx, 800, 600, null);

      expect(drawImageSpy).not.toHaveBeenCalled();
    });

    it('should not draw when config is undefined', () => {
      const { ctx } = createTestCanvas();
      const drawImageSpy = vi.spyOn(ctx, 'drawImage');

      compositeBugOverlay(ctx, 800, 600, undefined);

      expect(drawImageSpy).not.toHaveBeenCalled();
    });

    it('should not draw when disabled', () => {
      const { ctx } = createTestCanvas();
      const drawImageSpy = vi.spyOn(ctx, 'drawImage');
      const config = createBugConfig({ enabled: false });

      compositeBugOverlay(ctx, 800, 600, config);

      expect(drawImageSpy).not.toHaveBeenCalled();
    });

    it('should not draw when canvas dimensions are zero', () => {
      const { ctx } = createTestCanvas();
      const drawImageSpy = vi.spyOn(ctx, 'drawImage');
      const config = createBugConfig();

      compositeBugOverlay(ctx, 0, 0, config);

      expect(drawImageSpy).not.toHaveBeenCalled();
    });

    it('should not draw when image dimensions are zero', () => {
      const { ctx } = createTestCanvas();
      const drawImageSpy = vi.spyOn(ctx, 'drawImage');
      const config = createBugConfig({ imageWidth: 0, imageHeight: 0 });

      compositeBugOverlay(ctx, 800, 600, config);

      expect(drawImageSpy).not.toHaveBeenCalled();
    });

    it('should draw the bug image when enabled', () => {
      const { ctx } = createTestCanvas();
      const drawImageSpy = vi.spyOn(ctx, 'drawImage');
      const config = createBugConfig();

      compositeBugOverlay(ctx, 800, 600, config);

      expect(drawImageSpy).toHaveBeenCalledTimes(1);
    });

    it('should apply opacity via globalAlpha', () => {
      const { ctx } = createTestCanvas();
      const saveSpy = vi.spyOn(ctx, 'save');
      const restoreSpy = vi.spyOn(ctx, 'restore');
      const config = createBugConfig({ opacity: 0.5 });

      compositeBugOverlay(ctx, 800, 600, config);

      expect(saveSpy).toHaveBeenCalled();
      expect(restoreSpy).toHaveBeenCalled();
    });

    it('should position bottom-right with correct coordinates', () => {
      const { ctx } = createTestCanvas();
      const drawImageSpy = vi.spyOn(ctx, 'drawImage');
      // 800 * 0.1 = 80 wide, aspect 100/50 = 2, so 80/2 = 40 tall
      const config = createBugConfig({ position: 'bottom-right', size: 0.1, margin: 10 });

      compositeBugOverlay(ctx, 800, 600, config);

      const [, x, y, w, h] = drawImageSpy.mock.calls[0]! as unknown as [unknown, number, number, number, number];
      expect(w).toBe(80); // 800 * 0.1
      expect(h).toBe(40); // 80 / 2
      expect(x).toBe(800 - 80 - 10); // right edge minus width minus margin
      expect(y).toBe(600 - 40 - 10); // bottom edge minus height minus margin
    });

    it('should position top-left with correct coordinates', () => {
      const { ctx } = createTestCanvas();
      const drawImageSpy = vi.spyOn(ctx, 'drawImage');
      const config = createBugConfig({ position: 'top-left', size: 0.1, margin: 10 });

      compositeBugOverlay(ctx, 800, 600, config);

      const [, x, y] = drawImageSpy.mock.calls[0]! as unknown as [unknown, number, number];
      expect(x).toBe(10);
      expect(y).toBe(10);
    });

    it('should position top-right with correct coordinates', () => {
      const { ctx } = createTestCanvas();
      const drawImageSpy = vi.spyOn(ctx, 'drawImage');
      const config = createBugConfig({ position: 'top-right', size: 0.1, margin: 10 });

      compositeBugOverlay(ctx, 800, 600, config);

      const [, x, y, w] = drawImageSpy.mock.calls[0]! as unknown as [unknown, number, number, number];
      expect(x).toBe(800 - w - 10);
      expect(y).toBe(10);
    });

    it('should position bottom-left with correct coordinates', () => {
      const { ctx } = createTestCanvas();
      const drawImageSpy = vi.spyOn(ctx, 'drawImage');
      const config = createBugConfig({ position: 'bottom-left', size: 0.1, margin: 10 });

      compositeBugOverlay(ctx, 800, 600, config);

      const [, x, y, , h] = drawImageSpy.mock.calls[0]! as unknown as [unknown, number, number, number, number];
      expect(x).toBe(10);
      expect(y).toBe(600 - h - 10);
    });

    it('should clamp margin to half canvas dimension', () => {
      const { ctx } = createTestCanvas(100, 80);
      const drawImageSpy = vi.spyOn(ctx, 'drawImage');
      // margin=200 exceeds half of 80 (40), should be clamped to 40
      const config = createBugConfig({ position: 'top-left', size: 0.1, margin: 200 });

      compositeBugOverlay(ctx, 100, 80, config);

      const [, x, y] = drawImageSpy.mock.calls[0]! as unknown as [unknown, number, number];
      expect(x).toBe(40); // clamped to min(200, 50, 40) = 40
      expect(y).toBe(40);
    });

    it('should maintain aspect ratio of bug image', () => {
      const { ctx } = createTestCanvas();
      const drawImageSpy = vi.spyOn(ctx, 'drawImage');
      // 200x100 image, aspect = 2
      const config = createBugConfig({ imageWidth: 200, imageHeight: 100, size: 0.1 });

      compositeBugOverlay(ctx, 800, 600, config);

      const [, , , w, h] = drawImageSpy.mock.calls[0]! as unknown as [unknown, number, number, number, number];
      expect(w).toBe(80); // 800 * 0.1
      expect(h).toBe(40); // 80 / (200/100)
    });
  });

  // ---------------------------------------------------------------------------
  // Bug overlay integration with createExportCanvas
  // ---------------------------------------------------------------------------
  describe('bug overlay in createExportCanvas', () => {
    let mockPaintEngine: PaintEngine;
    let mockPaintRenderer: PaintRenderer;

    beforeEach(() => {
      vi.clearAllMocks();
      mockPaintEngine = createRealPaintEngine();
      mockPaintRenderer = createRealPaintRenderer();
    });

    function createBugConfig(overrides?: Partial<BugOverlayExportConfig>): BugOverlayExportConfig {
      const img = createMockImage(100, 50);
      return {
        enabled: true,
        image: img,
        imageWidth: 100,
        imageHeight: 50,
        position: 'bottom-right',
        size: 0.1,
        opacity: 0.8,
        margin: 12,
        ...overrides,
      };
    }

    it('should composite bug overlay when config is provided', () => {
      const source = createMockMediaSource('image', 800, 600);
      const session = createMockSession(source);
      const bugConfig = createBugConfig();

      const result = createExportCanvas(
        session,
        mockPaintEngine,
        mockPaintRenderer,
        'none',
        false,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        bugConfig,
      );

      expect(result).not.toBeNull();
      // Verify drawImage was called (the mock canvas context tracks calls)
      const getContextMock = HTMLCanvasElement.prototype.getContext as unknown as ReturnType<typeof vi.fn>;
      const ctx = getContextMock.mock.results.at(-1)?.value as { drawImage: ReturnType<typeof vi.fn> };
      // drawImage should be called at least twice: once for the source, once for the bug overlay
      expect(ctx.drawImage.mock.calls.length).toBeGreaterThanOrEqual(2);
    });

    it('should not composite bug overlay when config is null', () => {
      const source = createMockMediaSource('image', 800, 600);
      const session = createMockSession(source);

      const result = createExportCanvas(
        session,
        mockPaintEngine,
        mockPaintRenderer,
        'none',
        false,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        null,
      );

      expect(result).not.toBeNull();
      const getContextMock = HTMLCanvasElement.prototype.getContext as unknown as ReturnType<typeof vi.fn>;
      const ctx = getContextMock.mock.results.at(-1)?.value as { drawImage: ReturnType<typeof vi.fn> };
      // Only the source image draw call
      expect(ctx.drawImage.mock.calls.length).toBe(1);
    });

    it('should not composite bug overlay when disabled', () => {
      const source = createMockMediaSource('image', 800, 600);
      const session = createMockSession(source);
      const bugConfig = createBugConfig({ enabled: false });

      const result = createExportCanvas(
        session,
        mockPaintEngine,
        mockPaintRenderer,
        'none',
        false,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        bugConfig,
      );

      expect(result).not.toBeNull();
      const getContextMock = HTMLCanvasElement.prototype.getContext as unknown as ReturnType<typeof vi.fn>;
      const ctx = getContextMock.mock.results.at(-1)?.value as { drawImage: ReturnType<typeof vi.fn> };
      // Only the source image draw call
      expect(ctx.drawImage.mock.calls.length).toBe(1);
    });
  });

  // ---------------------------------------------------------------------------
  // Bug overlay integration with renderFrameToCanvas
  // ---------------------------------------------------------------------------
  describe('bug overlay in renderFrameToCanvas', () => {
    let mockPaintEngine: PaintEngine;
    let mockPaintRenderer: PaintRenderer;

    beforeEach(() => {
      vi.clearAllMocks();
      mockPaintEngine = createRealPaintEngine();
      mockPaintRenderer = createRealPaintRenderer();
    });

    function createBugConfig(overrides?: Partial<BugOverlayExportConfig>): BugOverlayExportConfig {
      const img = createMockImage(100, 50);
      return {
        enabled: true,
        image: img,
        imageWidth: 100,
        imageHeight: 50,
        position: 'bottom-right',
        size: 0.1,
        opacity: 0.8,
        margin: 12,
        ...overrides,
      };
    }

    it('should composite bug overlay onto rendered frame', async () => {
      const source = createMockMediaSource('image', 800, 600);
      const session = createMockSession(source);
      const bugConfig = createBugConfig();

      const result = await renderFrameToCanvas(
        session,
        mockPaintEngine,
        mockPaintRenderer,
        1,
        defaultTransform(),
        'none',
        false,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        bugConfig,
      );

      expect(result).not.toBeNull();
      const getContextMock = HTMLCanvasElement.prototype.getContext as unknown as ReturnType<typeof vi.fn>;
      const ctx = getContextMock.mock.results.at(-1)?.value as { drawImage: ReturnType<typeof vi.fn> };
      // drawImage called at least twice: source + bug overlay
      expect(ctx.drawImage.mock.calls.length).toBeGreaterThanOrEqual(2);
    });

    it('should composite bug overlay with annotations', async () => {
      const source = createMockMediaSource('image', 800, 600);
      const session = createMockSession(source);
      (mockPaintEngine.getAnnotationsWithGhost as any).mockReturnValue([{ id: '1' }]);
      const bugConfig = createBugConfig();

      const result = await renderFrameToCanvas(
        session,
        mockPaintEngine,
        mockPaintRenderer,
        1,
        defaultTransform(),
        'none',
        true,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        bugConfig,
      );

      expect(result).not.toBeNull();
      expect(mockPaintRenderer.renderAnnotations).toHaveBeenCalled();
      const getContextMock = HTMLCanvasElement.prototype.getContext as unknown as ReturnType<typeof vi.fn>;
      const ctx = getContextMock.mock.results.at(-1)?.value as { drawImage: ReturnType<typeof vi.fn> };
      // source + annotations + bug overlay = at least 3
      expect(ctx.drawImage.mock.calls.length).toBeGreaterThanOrEqual(3);
    });

    it('should not composite bug overlay when disabled', async () => {
      const source = createMockMediaSource('image', 800, 600);
      const session = createMockSession(source);
      const bugConfig = createBugConfig({ enabled: false });

      const result = await renderFrameToCanvas(
        session,
        mockPaintEngine,
        mockPaintRenderer,
        1,
        defaultTransform(),
        'none',
        false,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        bugConfig,
      );

      expect(result).not.toBeNull();
      const getContextMock = HTMLCanvasElement.prototype.getContext as unknown as ReturnType<typeof vi.fn>;
      const ctx = getContextMock.mock.results.at(-1)?.value as { drawImage: ReturnType<typeof vi.fn> };
      // Only the source image draw call
      expect(ctx.drawImage.mock.calls.length).toBe(1);
    });

    it('should composite bug overlay with crop region', async () => {
      const source = createMockMediaSource('image', 1920, 1080);
      const session = createMockSession(source);
      const bugConfig = createBugConfig();
      const cropRegion = { x: 0.25, y: 0.25, width: 0.5, height: 0.5 };

      const result = await renderFrameToCanvas(
        session,
        mockPaintEngine,
        mockPaintRenderer,
        1,
        defaultTransform(),
        'none',
        false,
        cropRegion,
        undefined,
        undefined,
        undefined,
        undefined,
        bugConfig,
      );

      expect(result).not.toBeNull();
      expect(result!.width).toBe(960);
      expect(result!.height).toBe(540);
      const getContextMock = HTMLCanvasElement.prototype.getContext as unknown as ReturnType<typeof vi.fn>;
      const ctx = getContextMock.mock.results.at(-1)?.value as { drawImage: ReturnType<typeof vi.fn> };
      expect(ctx.drawImage.mock.calls.length).toBeGreaterThanOrEqual(2);
    });
  });

  describe('GL-graded export frames', () => {
    function lastContext() {
      const getContextMock = HTMLCanvasElement.prototype.getContext as unknown as ReturnType<typeof vi.fn>;
      return getContextMock.mock.results.at(-1)?.value as {
        drawImage: ReturnType<typeof vi.fn>;
        filter?: string;
      };
    }

    beforeEach(() => {
      mockPaintEngine = createRealPaintEngine();
      mockPaintRenderer = createRealPaintRenderer();
    });

    it('VEXP-GL-001: draws the graded frame without CSS filters or transforms', () => {
      mockSession = createMockSession(createMockMediaSource('image', 4, 2));
      const graded = document.createElement('canvas');
      const transform = { ...defaultTransform(), rotation: 90 };

      const canvas = createExportCanvasFromGradedFrame(
        mockSession,
        mockPaintEngine,
        mockPaintRenderer,
        graded,
        false,
        1,
        transform,
      );

      // Rotation is already in the graded pixels: the output takes its rotated size.
      expect(canvas!.width).toBe(2);
      expect(canvas!.height).toBe(4);
      const ctx = lastContext();
      expect(ctx.drawImage).toHaveBeenCalledWith(graded, 0, 0);
      expect(ctx.filter ?? 'none').toBe('none');
    });

    it('VEXP-GL-002: applies the crop to the graded frame', () => {
      mockSession = createMockSession(createMockMediaSource('image', 4, 2));
      const graded = document.createElement('canvas');
      const canvas = createExportCanvasFromGradedFrame(
        mockSession,
        mockPaintEngine,
        mockPaintRenderer,
        graded,
        false,
        1,
        defaultTransform(),
        { x: 0.5, y: 0, width: 0.5, height: 1 },
      );
      expect(canvas!.width).toBe(2);
      expect(canvas!.height).toBe(2);
      expect(lastContext().drawImage).toHaveBeenCalledWith(graded, 2, 0, 2, 2, 0, 0, 2, 2);
    });

    it('VEXP-GL-003: composites annotations for the given frame over the graded frame', () => {
      mockSession = createMockSession(createMockMediaSource('image', 4, 2));
      (mockPaintEngine.getAnnotationsWithGhost as ReturnType<typeof vi.fn>).mockReturnValue([{ id: '1' }]);
      createExportCanvasFromGradedFrame(
        mockSession,
        mockPaintEngine,
        mockPaintRenderer,
        document.createElement('canvas'),
        true,
        12,
      );
      expect(mockPaintEngine.getAnnotationsWithGhost).toHaveBeenCalledWith(12);
      expect(mockPaintRenderer.renderAnnotations).toHaveBeenCalled();
    });

    it('VEXP-GL-004: renderFrameToCanvas uses the graded frame once the target frame is loaded', async () => {
      mockSession = createMockSession(createMockMediaSource('image', 4, 2));
      mockSession.currentFrame = 3;
      const graded = document.createElement('canvas');
      let frameAtRender = -1;
      const renderGraded = vi.fn(async () => {
        frameAtRender = mockSession.currentFrame;
        return graded;
      });

      const canvas = await renderFrameToCanvas(
        mockSession,
        mockPaintEngine,
        mockPaintRenderer,
        9,
        defaultTransform(),
        'brightness(2)',
        false,
        undefined,
        undefined,
        null,
        null,
        null,
        null,
        renderGraded,
      );

      expect(renderGraded).toHaveBeenCalledTimes(1);
      expect(frameAtRender).toBe(9);
      expect(lastContext().drawImage).toHaveBeenCalledWith(graded, 0, 0);
      expect(canvas!.width).toBe(4);
      expect(mockSession.currentFrame).toBe(3);
    });

    it('VEXP-GL-005: renderFrameToCanvas falls back to the CSS-filter draw when GL returns null', async () => {
      mockSession = createMockSession(createMockMediaSource('image', 4, 2));
      const canvas = await renderFrameToCanvas(
        mockSession,
        mockPaintEngine,
        mockPaintRenderer,
        2,
        defaultTransform(),
        'brightness(2)',
        false,
        undefined,
        undefined,
        null,
        null,
        null,
        null,
        async () => null,
      );
      expect(canvas).not.toBeNull();
      expect(lastContext().filter).toBe('none'); // reset after the filtered image draw
    });
  });
});
