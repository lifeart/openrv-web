/**
 * RenderWorkerProxy Tests
 *
 * Tests for the main-thread proxy that communicates with the render worker.
 * Uses mock Worker to simulate worker behavior.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { RenderWorkerProxy } from './RenderWorkerProxy';
import { DEFAULT_COLOR_ADJUSTMENTS } from '../ui/components/ColorControls';
import { DEFAULT_TONE_MAPPING_STATE } from '../ui/components/ToneMappingControl';
import type { RenderWorkerMessage, RenderWorkerResult, SyncStateMessage } from './renderWorker.messages';
import type { RenderState } from './RenderState';
import { IPImage } from '../core/image/Image';
import { DEFAULT_CAPABILITIES, type DisplayCapabilities } from '../color/DisplayCapabilities';

// Mock OffscreenCanvas for jsdom
if (typeof globalThis.OffscreenCanvas === 'undefined') {
  (globalThis as any).OffscreenCanvas = class MockOffscreenCanvas {
    width: number;
    height: number;
    constructor(width: number, height: number) {
      this.width = width;
      this.height = height;
    }
    getContext() {
      return null;
    }
    addEventListener() {}
    removeEventListener() {}
  };
}

// Mock ImageBitmap for jsdom
if (typeof globalThis.ImageBitmap === 'undefined') {
  (globalThis as any).ImageBitmap = class MockImageBitmap {
    width = 0;
    height = 0;
    close() {}
  };
}

// Mock createImageBitmap for jsdom
if (typeof globalThis.createImageBitmap === 'undefined') {
  (globalThis as any).createImageBitmap = async (source: any) => {
    const bmp = new (globalThis as any).ImageBitmap();
    bmp.width = source?.width ?? 100;
    bmp.height = source?.height ?? 100;
    return bmp;
  };
}

// =============================================================================
// Mock Worker
// =============================================================================

class MockWorker {
  private listeners = new Map<string, Set<(event: any) => void>>();
  public lastMessage: RenderWorkerMessage | null = null;
  public lastTransfer: Transferable[] | undefined = undefined;
  public messageHistory: RenderWorkerMessage[] = [];
  public terminated = false;

  // Simulate worker sending messages back
  onmessage: ((event: MessageEvent) => void) | null = null;

  addEventListener(type: string, handler: (event: any) => void): void {
    if (!this.listeners.has(type)) {
      this.listeners.set(type, new Set());
    }
    this.listeners.get(type)!.add(handler);
  }

  removeEventListener(type: string, handler: (event: any) => void): void {
    this.listeners.get(type)?.delete(handler);
  }

  postMessage(message: RenderWorkerMessage, transfer?: Transferable[]): void {
    this.lastMessage = message;
    this.lastTransfer = transfer;
    this.messageHistory.push(message);
  }

  terminate(): void {
    this.terminated = true;
  }

  /**
   * Simulate the worker sending a message to the main thread.
   */
  simulateMessage(data: RenderWorkerResult): void {
    const event = new MessageEvent('message', { data });
    for (const handler of this.listeners.get('message') ?? []) {
      handler(event);
    }
  }

  /**
   * Simulate a worker error.
   */
  simulateError(message: string): void {
    const event = new ErrorEvent('error', { message });
    for (const handler of this.listeners.get('error') ?? []) {
      handler(event);
    }
  }
}

// =============================================================================
// Helper to create a mock ImageBitmap instance
// =============================================================================

function createMockBitmap(width = 100, height = 100): ImageBitmap {
  const bmp = new (globalThis as any).ImageBitmap();
  bmp.width = width;
  bmp.height = height;
  return bmp as ImageBitmap;
}

// =============================================================================
// Helper to create proxy with mock worker
// =============================================================================

function createProxyWithMock(): { proxy: RenderWorkerProxy; worker: MockWorker } {
  let capturedWorker: MockWorker | null = null;

  const proxy = new RenderWorkerProxy({
    workerFactory: () => {
      capturedWorker = new MockWorker();
      return capturedWorker as unknown as Worker;
    },
  });

  // Create a canvas with a mock transferControlToOffscreen
  const canvas = document.createElement('canvas');
  const offscreen = new OffscreenCanvas(100, 100);
  (canvas as any).transferControlToOffscreen = vi.fn(() => offscreen);

  proxy.initialize(canvas);

  return { proxy, worker: capturedWorker! };
}

// =============================================================================
// Tests
// =============================================================================

describe('RenderWorkerProxy', () => {
  let proxy: RenderWorkerProxy;
  let mockWorker: MockWorker;

  beforeEach(() => {
    const result = createProxyWithMock();
    proxy = result.proxy;
    mockWorker = result.worker;
  });

  afterEach(async () => {
    // Catch the init promise rejection that dispose() triggers
    // (init promise is created in createProxyWithMock but never resolved)
    const initPromise = proxy.initAsync().catch(() => {});
    proxy.dispose();
    await initPromise;
  });

  // --- Lifecycle ---

  describe('Lifecycle', () => {
    it('RWP-001: sends init message with OffscreenCanvas on initialize', () => {
      expect(mockWorker.lastMessage?.type).toBe('init');
    });

    it('RWP-002: isAsync property is true', () => {
      expect(proxy.isAsync).toBe(true);
    });

    it('RWP-003: initAsync resolves on successful init', async () => {
      const initPromise = proxy.initAsync();
      mockWorker.simulateMessage({ type: 'initResult', success: true, hdrMode: 'sdr' });
      await expect(initPromise).resolves.toBeUndefined();
    });

    it('RWP-004: initAsync resolves with HDR mode', async () => {
      const initPromise = proxy.initAsync();
      mockWorker.simulateMessage({ type: 'initResult', success: true, hdrMode: 'hlg' });
      await initPromise;
      expect(proxy.getHDROutputMode()).toBe('hlg');
    });

    it('RWP-005: initAsync rejects on failed init', async () => {
      const initPromise = proxy.initAsync();
      mockWorker.simulateMessage({ type: 'initResult', success: false, error: 'WebGL2 not supported' });
      await expect(initPromise).rejects.toThrow('WebGL2 not supported');
    });

    it('RWP-006: dispose sends dispose message and terminates worker', () => {
      mockWorker.simulateMessage({ type: 'ready' });
      proxy.dispose();
      const disposeMsg = mockWorker.messageHistory.find((m) => m.type === 'dispose');
      expect(disposeMsg).toBeTruthy();
      expect(mockWorker.terminated).toBe(true);
    });

    it('RWP-007: dispose rejects pending render requests', async () => {
      mockWorker.simulateMessage({ type: 'ready' });
      const renderPromise = proxy.renderSDRFrameAsync(createMockBitmap());
      proxy.dispose();
      await expect(renderPromise).rejects.toThrow('disposed');
    });

    it('RWP-008: dispose rejects pending pixel reads', async () => {
      mockWorker.simulateMessage({ type: 'ready' });
      const pixelPromise = proxy.readPixelFloatAsync(0, 0, 1, 1);
      proxy.dispose();
      await expect(pixelPromise).rejects.toThrow('disposed');
    });

    it('RWP-009: isReady returns false initially', () => {
      expect(proxy.isReady()).toBe(false);
    });

    it('RWP-010: isReady returns true after ready message', () => {
      mockWorker.simulateMessage({ type: 'ready' });
      expect(proxy.isReady()).toBe(true);
    });
  });

  // --- Color adjustments ---

  describe('Color adjustments', () => {
    it('RWP-011: getColorAdjustments returns defaults initially', () => {
      expect(proxy.getColorAdjustments()).toEqual(DEFAULT_COLOR_ADJUSTMENTS);
    });

    it('RWP-012: setColorAdjustments stores state locally', () => {
      const adj = { ...DEFAULT_COLOR_ADJUSTMENTS, exposure: 1.5 };
      proxy.setColorAdjustments(adj);
      expect(proxy.getColorAdjustments().exposure).toBe(1.5);
    });

    it('RWP-013: resetColorAdjustments restores defaults', () => {
      proxy.setColorAdjustments({ ...DEFAULT_COLOR_ADJUSTMENTS, exposure: 1.5 });
      proxy.resetColorAdjustments();
      expect(proxy.getColorAdjustments()).toEqual(DEFAULT_COLOR_ADJUSTMENTS);
    });
  });

  // --- Tone mapping ---

  describe('Tone mapping', () => {
    it('RWP-014: getToneMappingState returns defaults initially', () => {
      expect(proxy.getToneMappingState()).toEqual(DEFAULT_TONE_MAPPING_STATE);
    });

    it('RWP-015: setToneMappingState stores state locally', () => {
      const state = { ...DEFAULT_TONE_MAPPING_STATE, enabled: true, operator: 'aces' as const };
      proxy.setToneMappingState(state);
      expect(proxy.getToneMappingState().enabled).toBe(true);
    });

    it('RWP-016: resetToneMappingState restores defaults', () => {
      proxy.setToneMappingState({ ...DEFAULT_TONE_MAPPING_STATE, enabled: true });
      proxy.resetToneMappingState();
      expect(proxy.getToneMappingState()).toEqual(DEFAULT_TONE_MAPPING_STATE);
    });
  });

  // --- Color inversion ---

  describe('Color inversion', () => {
    it('RWP-017: getColorInversion returns false initially', () => {
      expect(proxy.getColorInversion()).toBe(false);
    });

    it('RWP-018: setColorInversion stores state', () => {
      proxy.setColorInversion(true);
      expect(proxy.getColorInversion()).toBe(true);
    });
  });

  // --- HDR output ---

  describe('HDR output', () => {
    it('RWP-019: getHDROutputMode returns sdr initially', () => {
      expect(proxy.getHDROutputMode()).toBe('sdr');
    });

    const hdrCaps: DisplayCapabilities = {
      ...DEFAULT_CAPABILITIES,
      displayHDR: true,
      webglHLG: true,
      webglPQ: true,
      webglDrawingBufferStorage: true,
    };

    async function flushHDRRequest(): Promise<SyncStateMessage> {
      const promise = proxy.renderSDRFrameAsync(createMockBitmap());
      const syncMsg = mockWorker.messageHistory.filter((m) => m.type === 'syncState').pop() as SyncStateMessage;
      const renderMsg = mockWorker.messageHistory.filter((m) => m.type === 'renderSDR').pop();
      mockWorker.simulateMessage({ type: 'renderDone', id: (renderMsg as { id: number }).id });
      await promise;
      return syncMsg;
    }

    it('RWP-020: setHDROutputMode stores mode', () => {
      expect(proxy.setHDROutputMode('hlg', hdrCaps)).toBe(true);
      expect(proxy.getHDROutputMode()).toBe('hlg');
    });

    it('RWP-020a: rejects modes the capabilities cannot provide without contacting the worker', () => {
      expect(proxy.setHDROutputMode('hlg', { ...hdrCaps, webglHLG: false })).toBe(false);
      expect(proxy.setHDROutputMode('pq', { ...hdrCaps, webglPQ: false })).toBe(false);
      expect(proxy.setHDROutputMode('extended', { ...hdrCaps, webglDrawingBufferStorage: false })).toBe(false);
      expect(proxy.getHDROutputMode()).toBe('sdr');
      expect(proxy.hasPendingStateChanges()).toBe(false);
      // SDR is always accepted
      expect(proxy.setHDROutputMode('sdr', DEFAULT_CAPABILITIES)).toBe(true);
    });

    it('RWP-020b: sends a request id with the mode in the next syncState', async () => {
      mockWorker.simulateMessage({ type: 'ready' });
      proxy.setHDROutputMode('pq', hdrCaps);
      const syncMsg = await flushHDRRequest();
      expect(syncMsg.state.hdrOutputMode?.mode).toBe('pq');
      expect(syncMsg.state.hdrOutputMode?.requestId).toEqual(expect.any(Number));
    });

    it('RWP-020c: a worker rejection restores the mode actually in effect', async () => {
      mockWorker.simulateMessage({ type: 'ready' });
      proxy.setHDROutputMode('hlg', hdrCaps);
      const syncMsg = await flushHDRRequest();
      expect(proxy.getHDROutputMode()).toBe('hlg');

      mockWorker.simulateMessage({
        type: 'hdrOutputModeResult',
        requestId: syncMsg.state.hdrOutputMode?.requestId,
        requested: 'hlg',
        accepted: false,
        mode: 'sdr',
      });
      expect(proxy.getHDROutputMode()).toBe('sdr');
    });

    it('RWP-020d: a stale worker reply does not override a newer request', async () => {
      mockWorker.simulateMessage({ type: 'ready' });
      proxy.setHDROutputMode('hlg', hdrCaps);
      const first = await flushHDRRequest();
      proxy.setHDROutputMode('pq', hdrCaps);
      const second = await flushHDRRequest();

      // Reply to the first request (it failed) arrives after the second was sent.
      mockWorker.simulateMessage({
        type: 'hdrOutputModeResult',
        requestId: first.state.hdrOutputMode?.requestId,
        requested: 'hlg',
        accepted: false,
        mode: 'sdr',
      });
      expect(proxy.getHDROutputMode()).toBe('pq');

      mockWorker.simulateMessage({
        type: 'hdrOutputModeResult',
        requestId: second.state.hdrOutputMode?.requestId,
        requested: 'pq',
        accepted: true,
        mode: 'pq',
      });
      expect(proxy.getHDROutputMode()).toBe('pq');
    });
  });

  // --- Rendering ---

  describe('Rendering', () => {
    it('RWP-021: renderSDRFrame returns canvas element', () => {
      const result = proxy.renderSDRFrame({} as HTMLCanvasElement);
      // Returns the original canvas element (before transfer)
      expect(result).toBeInstanceOf(HTMLCanvasElement);
    });

    it('RWP-022: renderSDRFrameAsync sends renderSDR message', async () => {
      mockWorker.simulateMessage({ type: 'ready' });
      const bitmap = createMockBitmap();
      const promise = proxy.renderSDRFrameAsync(bitmap);

      // Find the renderSDR message (bitmap passes instanceof check, so message is sent synchronously)
      const renderMsg = mockWorker.messageHistory.find((m) => m.type === 'renderSDR');
      expect(renderMsg).toBeTruthy();

      // Simulate completion
      if (renderMsg && 'id' in renderMsg) {
        mockWorker.simulateMessage({ type: 'renderDone', id: (renderMsg as any).id });
      }

      await promise;
    });

    it('RWP-023: renderSDRFrameAsync rejects on error', async () => {
      mockWorker.simulateMessage({ type: 'ready' });
      const bitmap = createMockBitmap();
      const promise = proxy.renderSDRFrameAsync(bitmap);

      const renderMsg = mockWorker.messageHistory.find((m) => m.type === 'renderSDR');
      if (renderMsg && 'id' in renderMsg) {
        mockWorker.simulateMessage({ type: 'renderError', id: (renderMsg as any).id, error: 'Context lost' });
      }

      await expect(promise).rejects.toThrow('Context lost');
    });

    it('RWP-024: readPixelFloat returns null synchronously', () => {
      expect(proxy.readPixelFloat(0, 0, 1, 1)).toBeNull();
    });

    it('RWP-025: readPixelFloatAsync sends readPixel message and returns data', async () => {
      mockWorker.simulateMessage({ type: 'ready' });
      const promise = proxy.readPixelFloatAsync(10, 20, 1, 1);

      const readMsg = mockWorker.messageHistory.find((m) => m.type === 'readPixel');
      expect(readMsg).toBeTruthy();

      const pixelData = new Float32Array([1.0, 0.5, 0.0, 1.0]);
      if (readMsg && 'id' in readMsg) {
        mockWorker.simulateMessage({ type: 'pixelData', id: (readMsg as any).id, data: pixelData });
      }

      const result = await promise;
      expect(result).toBe(pixelData);
    });

    it('RWP-026: readPixelFloatAsync returns null when data unavailable', async () => {
      mockWorker.simulateMessage({ type: 'ready' });
      const promise = proxy.readPixelFloatAsync(10, 20, 1, 1);

      const readMsg = mockWorker.messageHistory.find((m) => m.type === 'readPixel');
      if (readMsg && 'id' in readMsg) {
        mockWorker.simulateMessage({ type: 'pixelData', id: (readMsg as any).id, data: null });
      }

      const result = await promise;
      expect(result).toBeNull();
    });
  });

  // --- Batch state ---

  describe('Batch state optimization', () => {
    it('RWP-027: state setters batch into dirty state', () => {
      proxy.setClarity({ clarity: 50 });
      proxy.setSharpen({ amount: 25 });
      // State is batched, not sent immediately
      const syncMessages = mockWorker.messageHistory.filter((m) => m.type === 'syncState');
      expect(syncMessages.length).toBe(0);
    });

    it('RWP-028: dirty state is flushed before render', async () => {
      mockWorker.simulateMessage({ type: 'ready' });
      proxy.setClarity({ clarity: 50 });
      proxy.setSharpen({ amount: 25 });

      const promise = proxy.renderSDRFrameAsync(createMockBitmap());

      // Should have sent syncState before renderSDR
      const syncMsg = mockWorker.messageHistory.find((m) => m.type === 'syncState');
      expect(syncMsg).toBeTruthy();
      if (syncMsg && 'state' in syncMsg) {
        expect((syncMsg as SyncStateMessage).state.clarity).toBe(50);
        expect((syncMsg as SyncStateMessage).state.sharpen).toBe(25);
      }

      // Complete the render
      const renderMsg = mockWorker.messageHistory.find((m) => m.type === 'renderSDR');
      if (renderMsg && 'id' in renderMsg) {
        mockWorker.simulateMessage({ type: 'renderDone', id: (renderMsg as any).id });
      }

      await promise;
    });
  });

  // --- Context loss ---

  describe('Context loss handling', () => {
    it('RWP-029: context loss callback is called on contextLost message', () => {
      const callback = vi.fn();
      proxy.setOnContextLost(callback);
      mockWorker.simulateMessage({ type: 'contextLost' });
      expect(callback).toHaveBeenCalledOnce();
    });

    it('RWP-030: context restore callback is called on contextRestored message', () => {
      const callback = vi.fn();
      proxy.setOnContextRestored(callback);
      mockWorker.simulateMessage({ type: 'contextRestored' });
      expect(callback).toHaveBeenCalledOnce();
    });

    it('RWP-031: isContextLost returns true after contextLost message', () => {
      mockWorker.simulateMessage({ type: 'contextLost' });
      expect(proxy.isContextLost()).toBe(true);
    });

    it('RWP-032: isContextLost returns false after contextRestored', () => {
      mockWorker.simulateMessage({ type: 'contextLost' });
      mockWorker.simulateMessage({ type: 'contextRestored' });
      expect(proxy.isContextLost()).toBe(false);
    });
  });

  // --- Texture management ---

  describe('Texture management', () => {
    it('RWP-033: createTexture returns null', () => {
      expect(proxy.createTexture()).toBeNull();
    });

    it('RWP-034: deleteTexture is a no-op', () => {
      expect(() => proxy.deleteTexture(null)).not.toThrow();
    });
  });

  // --- Context access ---

  describe('Context access', () => {
    it('RWP-035: getContext returns null', () => {
      expect(proxy.getContext()).toBeNull();
    });

    it('RWP-036: getCanvasElement returns the canvas', () => {
      // The canvas that was passed to initialize
      expect(proxy.getCanvasElement()).toBeInstanceOf(HTMLCanvasElement);
    });
  });

  // --- Worker error handling ---

  describe('Worker error handling', () => {
    it('RWP-037: worker error rejects pending render requests', async () => {
      mockWorker.simulateMessage({ type: 'ready' });
      const promise = proxy.renderSDRFrameAsync(createMockBitmap());
      mockWorker.simulateError('Unexpected error');
      await expect(promise).rejects.toThrow('Worker error');
    });
  });

  // --- Fire-and-forget setters ---

  describe('Fire-and-forget setters', () => {
    it('RWP-038: resize posts message', () => {
      proxy.resize(1920, 1080);
      const msg = mockWorker.messageHistory.find((m) => m.type === 'resize');
      expect(msg).toBeTruthy();
    });

    it('RWP-039: clear posts message', () => {
      proxy.clear(0, 0, 0, 1);
      const msg = mockWorker.messageHistory.find((m) => m.type === 'clear');
      expect(msg).toBeTruthy();
    });
  });

  // =============================================================================
  // Disposal/cleanup lifecycle tests
  // =============================================================================

  describe('Disposal/cleanup lifecycle', () => {
    it('RWP-D001: dispose terminates the worker', () => {
      mockWorker.simulateMessage({ type: 'ready' });
      proxy.dispose();
      expect(mockWorker.terminated).toBe(true);
    });

    it('RWP-D002: double dispose does not throw', () => {
      mockWorker.simulateMessage({ type: 'ready' });
      proxy.dispose();
      expect(() => proxy.dispose()).not.toThrow();
    });

    it('RWP-D003: worker reference is nulled after dispose', () => {
      mockWorker.simulateMessage({ type: 'ready' });
      proxy.dispose();
      // getCanvasElement should return null since canvas is nulled
      expect(proxy.getCanvasElement()).toBeNull();
    });

    it('RWP-D004: isReady returns false after dispose', () => {
      mockWorker.simulateMessage({ type: 'ready' });
      expect(proxy.isReady()).toBe(true);
      proxy.dispose();
      expect(proxy.isReady()).toBe(false);
    });

    it('RWP-D005: pending render promises are rejected on dispose', async () => {
      mockWorker.simulateMessage({ type: 'ready' });

      const promise1 = proxy.renderSDRFrameAsync(createMockBitmap());
      const promise2 = proxy.renderSDRFrameAsync(createMockBitmap());

      proxy.dispose();

      await expect(promise1).rejects.toThrow('disposed');
      await expect(promise2).rejects.toThrow('disposed');
    });

    it('RWP-D006: pending pixel read promises are rejected on dispose', async () => {
      mockWorker.simulateMessage({ type: 'ready' });

      const promise1 = proxy.readPixelFloatAsync(0, 0, 1, 1);
      const promise2 = proxy.readPixelFloatAsync(10, 20, 1, 1);

      proxy.dispose();

      await expect(promise1).rejects.toThrow('disposed');
      await expect(promise2).rejects.toThrow('disposed');
    });

    it('RWP-D007: renderSDRFrameAsync rejects after dispose', async () => {
      mockWorker.simulateMessage({ type: 'ready' });
      proxy.dispose();

      await expect(proxy.renderSDRFrameAsync(createMockBitmap())).rejects.toThrow('not available');
    });

    it('RWP-D008: renderHDRAsync rejects after dispose', async () => {
      mockWorker.simulateMessage({ type: 'ready' });
      proxy.dispose();

      const image = {
        data: new Float32Array(4),
        width: 1,
        height: 1,
        channels: 4,
        dataType: 'float32',
        metadata: {},
      } as any;

      await expect(proxy.renderHDRAsync(image)).rejects.toThrow('not available');
    });

    it('RWP-D009: readPixelFloatAsync returns null after dispose', async () => {
      mockWorker.simulateMessage({ type: 'ready' });
      proxy.dispose();

      const result = await proxy.readPixelFloatAsync(0, 0, 1, 1);
      expect(result).toBeNull();
    });

    it('RWP-D010: state setters are no-ops after dispose (postMessage guards)', () => {
      mockWorker.simulateMessage({ type: 'ready' });
      proxy.dispose();

      const msgCountBefore = mockWorker.messageHistory.length;

      // These should all silently do nothing (no postMessage calls)
      proxy.setColorAdjustments({ ...DEFAULT_COLOR_ADJUSTMENTS, exposure: 2.0 });
      proxy.setColorInversion(true);
      proxy.resize(1920, 1080);
      proxy.clear();

      // No new messages should have been sent
      expect(mockWorker.messageHistory.length).toBe(msgCountBefore);
    });

    it('RWP-D011: init promise is rejected on dispose if not yet resolved', async () => {
      // initPromise was created during createProxyWithMock() but never resolved
      const initPromise = proxy.initAsync();
      proxy.dispose();
      await expect(initPromise).rejects.toThrow('disposed');
    });

    it('RWP-D012: initialize throws after dispose', () => {
      proxy.dispose();

      const canvas = document.createElement('canvas');
      (canvas as any).transferControlToOffscreen = vi.fn(() => new OffscreenCanvas(100, 100));

      expect(() => proxy.initialize(canvas)).toThrow('disposed');
    });
  });

  // =============================================================================
  // Regression tests for ImageBitmap lifecycle fix
  // =============================================================================

  describe('ImageBitmap lifecycle (regression)', () => {
    it('RWP-BMP-001: prepareFrame called twice rapidly only keeps the latest bitmap', async () => {
      // Create two mock canvas elements to simulate rapid frame switches
      const canvas1 = document.createElement('canvas');
      canvas1.width = 100;
      canvas1.height = 100;

      const canvas2 = document.createElement('canvas');
      canvas2.width = 200;
      canvas2.height = 200;

      // Track if the first bitmap gets closed
      const mockBitmap1 = createMockBitmap(100, 100);
      const closeSpy1 = vi.spyOn(mockBitmap1, 'close');

      const mockBitmap2 = createMockBitmap(200, 200);

      // Override createImageBitmap to return our tracked bitmaps
      const originalCreateImageBitmap = globalThis.createImageBitmap;
      let callCount = 0;
      (globalThis as any).createImageBitmap = vi.fn(async (source: any) => {
        callCount++;
        if (callCount === 1) return mockBitmap1;
        if (callCount === 2) return mockBitmap2;
        return createMockBitmap(source?.width ?? 100, source?.height ?? 100);
      });

      try {
        // Call prepareFrame twice rapidly
        proxy.prepareFrame(canvas1);
        proxy.prepareFrame(canvas2);

        // Wait for async bitmap creation to complete
        await new Promise((resolve) => setTimeout(resolve, 10));

        // The first bitmap should have been closed to prevent memory leak
        expect(closeSpy1).toHaveBeenCalled();

        // Get the prepared bitmap - should be the second one
        const bitmap = await proxy.getPreparedBitmap();
        expect(bitmap).toBe(mockBitmap2);
        expect(bitmap?.width).toBe(200);
      } finally {
        // Restore original createImageBitmap
        (globalThis as any).createImageBitmap = originalCreateImageBitmap;
      }
    });

    it('RWP-BMP-002: dispose cleans up pending bitmap (no dangling references)', async () => {
      const canvas = document.createElement('canvas');
      canvas.width = 100;
      canvas.height = 100;

      // Create a mock bitmap with a close spy
      const mockBitmap = createMockBitmap(100, 100);
      const closeSpy = vi.spyOn(mockBitmap, 'close');

      // Override createImageBitmap
      const originalCreateImageBitmap = globalThis.createImageBitmap;
      (globalThis as any).createImageBitmap = vi.fn(async () => mockBitmap);

      // Capture the init promise before dispose to prevent unhandled rejection
      const initPromise = proxy.initAsync().catch(() => {});

      try {
        // Prepare a frame but don't wait for it
        proxy.prepareFrame(canvas);

        // Immediately dispose (simulating cleanup before bitmap is consumed)
        proxy.dispose();

        // Wait for init promise rejection to be handled
        await initPromise;

        // Wait for async operations to settle
        await new Promise((resolve) => setTimeout(resolve, 10));

        // The pending bitmap should have been closed during dispose
        expect(closeSpy).toHaveBeenCalled();

        // Verify internal state is cleared (pendingBitmap should be null)
        // This is tested indirectly by verifying getPreparedBitmap returns null
        const bitmap = await proxy.getPreparedBitmap();
        expect(bitmap).toBeNull();
      } finally {
        // Restore original createImageBitmap
        (globalThis as any).createImageBitmap = originalCreateImageBitmap;
      }
    });
  });

  // =============================================================================
  // New state forwarding methods (gamutMapping, premultMode, ditherMode,
  // quantizeBits, hdrHeadroom)
  // =============================================================================

  describe('Gamut mapping', () => {
    it('RWP-GM-001: setGamutMapping batches into dirty state', () => {
      proxy.setGamutMapping({ mode: 'clip', sourceGamut: 'rec2020', targetGamut: 'srgb' });
      // Not sent immediately
      const syncMessages = mockWorker.messageHistory.filter((m) => m.type === 'syncState');
      expect(syncMessages.length).toBe(0);
      expect(proxy.hasPendingStateChanges()).toBe(true);
    });

    it('RWP-GM-002: setGamutMapping is flushed in syncState before render', async () => {
      mockWorker.simulateMessage({ type: 'ready' });
      proxy.setGamutMapping({ mode: 'compress', sourceGamut: 'rec2020', targetGamut: 'display-p3' });

      const promise = proxy.renderSDRFrameAsync(createMockBitmap());

      const syncMsg = mockWorker.messageHistory.find((m) => m.type === 'syncState') as SyncStateMessage | undefined;
      expect(syncMsg).toBeTruthy();
      expect(syncMsg!.state.gamutMapping).toEqual({
        mode: 'compress',
        sourceGamut: 'rec2020',
        targetGamut: 'display-p3',
      });

      const renderMsg = mockWorker.messageHistory.find((m) => m.type === 'renderSDR');
      if (renderMsg && 'id' in renderMsg) {
        mockWorker.simulateMessage({ type: 'renderDone', id: (renderMsg as any).id });
      }
      await promise;
    });

    it('RWP-GM-003: setGamutMapping with highlightOutOfGamut is forwarded', async () => {
      mockWorker.simulateMessage({ type: 'ready' });
      proxy.setGamutMapping({ mode: 'clip', sourceGamut: 'rec2020', targetGamut: 'srgb', highlightOutOfGamut: true });

      const promise = proxy.renderSDRFrameAsync(createMockBitmap());

      const syncMsg = mockWorker.messageHistory.find((m) => m.type === 'syncState') as SyncStateMessage | undefined;
      expect(syncMsg!.state.gamutMapping).toEqual({
        mode: 'clip',
        sourceGamut: 'rec2020',
        targetGamut: 'srgb',
        highlightOutOfGamut: true,
      });

      const renderMsg = mockWorker.messageHistory.find((m) => m.type === 'renderSDR');
      if (renderMsg && 'id' in renderMsg) {
        mockWorker.simulateMessage({ type: 'renderDone', id: (renderMsg as any).id });
      }
      await promise;
    });
  });

  describe('Premult mode', () => {
    it('RWP-PM-001: getPremultMode returns 0 initially', () => {
      expect(proxy.getPremultMode()).toBe(0);
    });

    it('RWP-PM-002: setPremultMode stores state locally', () => {
      proxy.setPremultMode(1);
      expect(proxy.getPremultMode()).toBe(1);
    });

    it('RWP-PM-003: setPremultMode(2) stores unpremultiply mode', () => {
      proxy.setPremultMode(2);
      expect(proxy.getPremultMode()).toBe(2);
    });

    it('RWP-PM-004: setPremultMode batches into dirty state', () => {
      proxy.setPremultMode(1);
      const syncMessages = mockWorker.messageHistory.filter((m) => m.type === 'syncState');
      expect(syncMessages.length).toBe(0);
      expect(proxy.hasPendingStateChanges()).toBe(true);
    });

    it('RWP-PM-005: setPremultMode is flushed in syncState before render', async () => {
      mockWorker.simulateMessage({ type: 'ready' });
      proxy.setPremultMode(1);

      const promise = proxy.renderSDRFrameAsync(createMockBitmap());

      const syncMsg = mockWorker.messageHistory.find((m) => m.type === 'syncState') as SyncStateMessage | undefined;
      expect(syncMsg).toBeTruthy();
      expect(syncMsg!.state.premultMode).toBe(1);

      const renderMsg = mockWorker.messageHistory.find((m) => m.type === 'renderSDR');
      if (renderMsg && 'id' in renderMsg) {
        mockWorker.simulateMessage({ type: 'renderDone', id: (renderMsg as any).id });
      }
      await promise;
    });
  });

  describe('Dither mode', () => {
    it('RWP-DM-001: getDitherMode returns 0 initially', () => {
      expect(proxy.getDitherMode()).toBe(0);
    });

    it('RWP-DM-002: setDitherMode stores state locally', () => {
      proxy.setDitherMode(1);
      expect(proxy.getDitherMode()).toBe(1);
    });

    it('RWP-DM-003: setDitherMode batches into dirty state', () => {
      proxy.setDitherMode(2);
      const syncMessages = mockWorker.messageHistory.filter((m) => m.type === 'syncState');
      expect(syncMessages.length).toBe(0);
      expect(proxy.hasPendingStateChanges()).toBe(true);
    });

    it('RWP-DM-004: setDitherMode is flushed in syncState before render', async () => {
      mockWorker.simulateMessage({ type: 'ready' });
      proxy.setDitherMode(1);

      const promise = proxy.renderSDRFrameAsync(createMockBitmap());

      const syncMsg = mockWorker.messageHistory.find((m) => m.type === 'syncState') as SyncStateMessage | undefined;
      expect(syncMsg).toBeTruthy();
      expect(syncMsg!.state.ditherMode).toBe(1);

      const renderMsg = mockWorker.messageHistory.find((m) => m.type === 'renderSDR');
      if (renderMsg && 'id' in renderMsg) {
        mockWorker.simulateMessage({ type: 'renderDone', id: (renderMsg as any).id });
      }
      await promise;
    });
  });

  describe('Quantize bits', () => {
    it('RWP-QB-001: getQuantizeBits returns 0 initially', () => {
      expect(proxy.getQuantizeBits()).toBe(0);
    });

    it('RWP-QB-002: setQuantizeBits stores state locally', () => {
      proxy.setQuantizeBits(8);
      expect(proxy.getQuantizeBits()).toBe(8);
    });

    it('RWP-QB-003: setQuantizeBits batches into dirty state', () => {
      proxy.setQuantizeBits(4);
      const syncMessages = mockWorker.messageHistory.filter((m) => m.type === 'syncState');
      expect(syncMessages.length).toBe(0);
      expect(proxy.hasPendingStateChanges()).toBe(true);
    });

    it('RWP-QB-004: setQuantizeBits is flushed in syncState before render', async () => {
      mockWorker.simulateMessage({ type: 'ready' });
      proxy.setQuantizeBits(8);

      const promise = proxy.renderSDRFrameAsync(createMockBitmap());

      const syncMsg = mockWorker.messageHistory.find((m) => m.type === 'syncState') as SyncStateMessage | undefined;
      expect(syncMsg).toBeTruthy();
      expect(syncMsg!.state.quantizeBits).toBe(8);

      const renderMsg = mockWorker.messageHistory.find((m) => m.type === 'renderSDR');
      if (renderMsg && 'id' in renderMsg) {
        mockWorker.simulateMessage({ type: 'renderDone', id: (renderMsg as any).id });
      }
      await promise;
    });
  });

  describe('HDR headroom', () => {
    it('RWP-HH-001: setHDRHeadroom batches into dirty state', () => {
      proxy.setHDRHeadroom(3.0);
      const syncMessages = mockWorker.messageHistory.filter((m) => m.type === 'syncState');
      expect(syncMessages.length).toBe(0);
      expect(proxy.hasPendingStateChanges()).toBe(true);
    });

    it('RWP-HH-002: setHDRHeadroom is flushed in syncState before render', async () => {
      mockWorker.simulateMessage({ type: 'ready' });
      proxy.setHDRHeadroom(5.0);

      const promise = proxy.renderSDRFrameAsync(createMockBitmap());

      const syncMsg = mockWorker.messageHistory.find((m) => m.type === 'syncState') as SyncStateMessage | undefined;
      expect(syncMsg).toBeTruthy();
      expect(syncMsg!.state.hdrHeadroom).toBe(5.0);

      const renderMsg = mockWorker.messageHistory.find((m) => m.type === 'renderSDR');
      if (renderMsg && 'id' in renderMsg) {
        mockWorker.simulateMessage({ type: 'renderDone', id: (renderMsg as any).id });
      }
      await promise;
    });

    it('RWP-HH-003: setHDRHeadroom with default SDR value (1.0)', async () => {
      mockWorker.simulateMessage({ type: 'ready' });
      proxy.setHDRHeadroom(1.0);

      const promise = proxy.renderSDRFrameAsync(createMockBitmap());

      const syncMsg = mockWorker.messageHistory.find((m) => m.type === 'syncState') as SyncStateMessage | undefined;
      expect(syncMsg!.state.hdrHeadroom).toBe(1.0);

      const renderMsg = mockWorker.messageHistory.find((m) => m.type === 'renderSDR');
      if (renderMsg && 'id' in renderMsg) {
        mockWorker.simulateMessage({ type: 'renderDone', id: (renderMsg as any).id });
      }
      await promise;
    });
  });

  describe('Combined new state methods in batch', () => {
    it('RWP-COMBO-001: all five new methods batch into a single syncState', async () => {
      mockWorker.simulateMessage({ type: 'ready' });

      proxy.setGamutMapping({ mode: 'clip', sourceGamut: 'rec2020', targetGamut: 'srgb' });
      proxy.setPremultMode(1);
      proxy.setDitherMode(1);
      proxy.setQuantizeBits(8);
      proxy.setHDRHeadroom(3.0);

      const promise = proxy.renderSDRFrameAsync(createMockBitmap());

      const syncMessages = mockWorker.messageHistory.filter((m) => m.type === 'syncState') as SyncStateMessage[];
      expect(syncMessages.length).toBe(1);

      const state = syncMessages[0]!.state;
      expect(state.gamutMapping).toEqual({ mode: 'clip', sourceGamut: 'rec2020', targetGamut: 'srgb' });
      expect(state.premultMode).toBe(1);
      expect(state.ditherMode).toBe(1);
      expect(state.quantizeBits).toBe(8);
      expect(state.hdrHeadroom).toBe(3.0);

      const renderMsg = mockWorker.messageHistory.find((m) => m.type === 'renderSDR');
      if (renderMsg && 'id' in renderMsg) {
        mockWorker.simulateMessage({ type: 'renderDone', id: (renderMsg as any).id });
      }
      await promise;
    });

    it('RWP-COMBO-002: applyRenderState forwards all new fields', async () => {
      mockWorker.simulateMessage({ type: 'ready' });

      proxy.applyRenderState({
        colorAdjustments: { ...DEFAULT_COLOR_ADJUSTMENTS },
        colorInversion: false,
        toneMappingState: { ...DEFAULT_TONE_MAPPING_STATE },
        backgroundPattern: {} as any,
        cdl: {} as any,
        curvesLUT: null,
        colorWheels: {} as any,
        falseColor: { enabled: false, lut: null },
        zebraStripes: {} as any,
        channelMode: 'rgb',
        lut: { data: null, size: 0, intensity: 0 },
        displayColor: { transferFunction: 0, displayGamma: 1, displayBrightness: 1, customGamma: 2.2 },
        highlightsShadows: { highlights: 0, shadows: 0, whites: 0, blacks: 0 },
        vibrance: { amount: 0, skinProtection: false },
        clarity: 0,
        sharpen: 0,
        hslQualifier: {} as any,
        gamutMapping: { mode: 'compress', sourceGamut: 'rec2020', targetGamut: 'display-p3' },
        premultMode: 2,
        ditherMode: 1,
        quantizeBits: 10,
      });

      expect(proxy.getPremultMode()).toBe(2);
      expect(proxy.getDitherMode()).toBe(1);
      expect(proxy.getQuantizeBits()).toBe(10);
      expect(proxy.hasPendingStateChanges()).toBe(true);

      const promise = proxy.renderSDRFrameAsync(createMockBitmap());

      const syncMsg = mockWorker.messageHistory.find((m) => m.type === 'syncState') as SyncStateMessage | undefined;
      expect(syncMsg).toBeTruthy();
      const forwarded = syncMsg!.state.renderState!.state;
      expect(forwarded.gamutMapping).toEqual({
        mode: 'compress',
        sourceGamut: 'rec2020',
        targetGamut: 'display-p3',
      });
      expect(forwarded.premultMode).toBe(2);
      expect(forwarded.ditherMode).toBe(1);
      expect(forwarded.quantizeBits).toBe(10);

      const renderMsg = mockWorker.messageHistory.find((m) => m.type === 'renderSDR');
      if (renderMsg && 'id' in renderMsg) {
        mockWorker.simulateMessage({ type: 'renderDone', id: (renderMsg as any).id });
      }
      await promise;
    });
  });

  // =============================================================================
  // Multi-point LUT pipeline (Issue #19)
  // =============================================================================

  describe('Multi-point LUT pipeline (#19)', () => {
    it('RWP-LUT-001: supportsMultiPointLUT returns true', () => {
      expect(proxy.supportsMultiPointLUT()).toBe(true);
    });

    it('RWP-LUT-002: setFileLUT syncs file LUT payload with domains', async () => {
      mockWorker.simulateMessage({ type: 'ready' });
      proxy.setFileLUT(new Float32Array(64), 4, 0.6, [-0.2, -0.1, 0], [1.2, 1.1, 1.0]);

      const promise = proxy.renderSDRFrameAsync(createMockBitmap());
      const syncMsg = mockWorker.messageHistory.find((m) => m.type === 'syncState') as SyncStateMessage;

      expect(syncMsg.state.fileLUT).toMatchObject({
        lutSize: 4,
        intensity: 0.6,
        domainMin: [-0.2, -0.1, 0],
        domainMax: [1.2, 1.1, 1.0],
      });
      expect(syncMsg.state.fileLUT?.lutData).toBeInstanceOf(Float32Array);

      const renderMsg = mockWorker.messageHistory.find((m) => m.type === 'renderSDR');
      if (renderMsg && 'id' in renderMsg) {
        mockWorker.simulateMessage({ type: 'renderDone', id: (renderMsg as any).id });
      }
      await promise;
    });

    it('RWP-LUT-003: setLookLUT syncs look LUT payload and supersedes legacy lut field', async () => {
      mockWorker.simulateMessage({ type: 'ready' });
      proxy.setLUT(new Float32Array(64), 4, 0.2);
      proxy.setLookLUT(new Float32Array(64), 4, 0.9, [0, 0, 0], [1.5, 1.5, 1.5]);

      const promise = proxy.renderSDRFrameAsync(createMockBitmap());
      const syncMsg = mockWorker.messageHistory.find((m) => m.type === 'syncState') as SyncStateMessage;

      expect(syncMsg.state.lut).toBeUndefined();
      expect(syncMsg.state.lookLUT).toMatchObject({
        lutSize: 4,
        intensity: 0.9,
        domainMin: [0, 0, 0],
        domainMax: [1.5, 1.5, 1.5],
      });

      const renderMsg = mockWorker.messageHistory.find((m) => m.type === 'renderSDR');
      if (renderMsg && 'id' in renderMsg) {
        mockWorker.simulateMessage({ type: 'renderDone', id: (renderMsg as any).id });
      }
      await promise;
    });

    it('RWP-LUT-004: setDisplayLUT syncs display LUT payload', async () => {
      mockWorker.simulateMessage({ type: 'ready' });
      proxy.setDisplayLUT(new Float32Array(64), 4, 0.75, [0.1, 0.2, 0.3], [0.9, 0.95, 1.0]);

      const promise = proxy.renderSDRFrameAsync(createMockBitmap());
      const syncMsg = mockWorker.messageHistory.find((m) => m.type === 'syncState') as SyncStateMessage;

      expect(syncMsg.state.displayLUT).toMatchObject({
        lutSize: 4,
        intensity: 0.75,
        domainMin: [0.1, 0.2, 0.3],
        domainMax: [0.9, 0.95, 1.0],
      });

      const renderMsg = mockWorker.messageHistory.find((m) => m.type === 'renderSDR');
      if (renderMsg && 'id' in renderMsg) {
        mockWorker.simulateMessage({ type: 'renderDone', id: (renderMsg as any).id });
      }
      await promise;
    });

    it('RWP-LUT-005: clearing file LUT syncs a null payload instead of warning', async () => {
      mockWorker.simulateMessage({ type: 'ready' });
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      proxy.setFileLUT(null, 0, 0);

      const promise = proxy.renderSDRFrameAsync(createMockBitmap());
      const syncMsg = mockWorker.messageHistory.find((m) => m.type === 'syncState') as SyncStateMessage;

      expect(syncMsg.state.fileLUT).toEqual({ lutData: null, lutSize: 0, intensity: 0 });
      expect(warnSpy).not.toHaveBeenCalled();

      const renderMsg = mockWorker.messageHistory.find((m) => m.type === 'renderSDR');
      if (renderMsg && 'id' in renderMsg) {
        mockWorker.simulateMessage({ type: 'renderDone', id: (renderMsg as any).id });
      }
      await promise;
      warnSpy.mockRestore();
    });

    it('RWP-LUT-006: clearing look LUT syncs a null payload instead of warning', async () => {
      mockWorker.simulateMessage({ type: 'ready' });
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      proxy.setLookLUT(null, 0, 0);

      const promise = proxy.renderSDRFrameAsync(createMockBitmap());
      const syncMsg = mockWorker.messageHistory.find((m) => m.type === 'syncState') as SyncStateMessage;

      expect(syncMsg.state.lookLUT).toEqual({ lutData: null, lutSize: 0, intensity: 0 });
      expect(warnSpy).not.toHaveBeenCalled();

      const renderMsg = mockWorker.messageHistory.find((m) => m.type === 'renderSDR');
      if (renderMsg && 'id' in renderMsg) {
        mockWorker.simulateMessage({ type: 'renderDone', id: (renderMsg as any).id });
      }
      await promise;
      warnSpy.mockRestore();
    });

    it('RWP-LUT-007: clearing display LUT syncs a null payload instead of warning', async () => {
      mockWorker.simulateMessage({ type: 'ready' });
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      proxy.setDisplayLUT(null, 0, 0);

      const promise = proxy.renderSDRFrameAsync(createMockBitmap());
      const syncMsg = mockWorker.messageHistory.find((m) => m.type === 'syncState') as SyncStateMessage;

      expect(syncMsg.state.displayLUT).toEqual({ lutData: null, lutSize: 0, intensity: 0 });
      expect(warnSpy).not.toHaveBeenCalled();

      const renderMsg = mockWorker.messageHistory.find((m) => m.type === 'renderSDR');
      if (renderMsg && 'id' in renderMsg) {
        mockWorker.simulateMessage({ type: 'renderDone', id: (renderMsg as any).id });
      }
      await promise;
      warnSpy.mockRestore();
    });
  });

  // --- Renderer surface used by ViewerGLRenderer (production-only crash, review H1) ---

  describe('Renderer-only methods', () => {
    function baseRenderState(): RenderState {
      return {
        colorAdjustments: { ...DEFAULT_COLOR_ADJUSTMENTS },
        colorInversion: false,
        toneMappingState: { ...DEFAULT_TONE_MAPPING_STATE },
        backgroundPattern: {} as RenderState['backgroundPattern'],
        cdl: {} as RenderState['cdl'],
        curvesLUT: null,
        colorWheels: {} as RenderState['colorWheels'],
        falseColor: { enabled: false, lut: null },
        zebraStripes: {} as RenderState['zebraStripes'],
        channelMode: 'rgb',
        lut: { data: null, size: 0, intensity: 0 },
        displayColor: { transferFunction: 0, displayGamma: 1, displayBrightness: 1, customGamma: 2.2 },
        highlightsShadows: { highlights: 0, shadows: 0, whites: 0, blacks: 0 },
        vibrance: { amount: 0, skinProtection: false },
        clarity: 0,
        sharpen: 0,
        hslQualifier: {} as RenderState['hslQualifier'],
      };
    }

    function syncMessages(): SyncStateMessage[] {
      return mockWorker.messageHistory.filter((m): m is SyncStateMessage => m.type === 'syncState');
    }

    function createImage(): IPImage {
      return new IPImage({ width: 2, height: 2, channels: 4, dataType: 'float32' });
    }

    it('RWP-SURF-001: isOCIOWasmActive is false (no OCIO WASM shader in the worker)', () => {
      expect(proxy.isOCIOWasmActive()).toBe(false);
    });

    it('RWP-SURF-002b: source chromaticities reach the worker (sync state and image message)', () => {
      mockWorker.simulateMessage({ type: 'ready' });
      const ap1 = [0.713, 0.293, 0.165, 0.83, 0.128, 0.044, 0.32168, 0.33767];
      proxy.setColorPrimaries(undefined, 'srgb', ap1);
      const image = createImage();
      image.metadata.chromaticities = ap1;

      void proxy.renderHDRAsync(image).catch(() => {});

      expect(syncMessages()[0]!.state.colorPrimaries).toEqual({
        input: undefined,
        output: 'srgb',
        chromaticities: ap1,
      });
      const renderMsg = mockWorker.messageHistory.find((m) => m.type === 'renderHDR') as
        | { chromaticities?: number[] }
        | undefined;
      expect(renderMsg?.chromaticities).toEqual(ap1);
    });

    it('RWP-SURF-003: reports a render in flight until the worker answers', () => {
      mockWorker.simulateMessage({ type: 'ready' });
      const image = new IPImage({ width: 1, height: 1, channels: 4, dataType: 'float32' });
      expect(proxy.isRenderInFlight()).toBe(false);

      void proxy.renderHDRAsync(image);
      expect(proxy.isRenderInFlight()).toBe(true);

      const sent = mockWorker.messageHistory.find((m) => m.type === 'renderHDR') as { id: number };
      mockWorker.simulateMessage({ type: 'renderDone', id: sent.id });
      expect(proxy.isRenderInFlight()).toBe(false);
    });

    it('RWP-SURF-002: renderer-only setters are forwarded in syncState', () => {
      mockWorker.simulateMessage({ type: 'ready' });
      proxy.setColorPrimaries('bt2020', 'display-p3');
      proxy.setLinearize({ logType: 1, sRGB2linear: false, rec709ToLinear: false, fileGamma: 1, alphaType: 0 });
      proxy.setOutOfRange(2);
      proxy.setChannelSwizzle([2, 1, 0, 3]);
      proxy.setSphericalProjection({ enabled: true, fov: 90, aspect: 1.5, yaw: 10, pitch: 5 });
      proxy.setUserTransform(90, true, false);
      proxy.setTextureFilterMode('nearest');

      void proxy.renderHDRAsync(createImage()).catch(() => {});

      const state = syncMessages()[0]!.state;
      expect(state.colorPrimaries).toEqual({ input: 'bt2020', output: 'display-p3' });
      expect(state.linearize?.logType).toBe(1);
      expect(state.outOfRange).toBe(2);
      expect(state.channelSwizzle).toEqual([2, 1, 0, 3]);
      expect(state.sphericalProjection).toEqual({ enabled: true, fov: 90, aspect: 1.5, yaw: 10, pitch: 5 });
      expect(state.userTransform).toEqual({ rotation: 90, flipH: true, flipV: false });
      expect(state.textureFilterMode).toBe('nearest');
      expect(proxy.getTextureFilterMode()).toBe('nearest');
    });

    it('RWP-SURF-004: only a changed rotation or flip asks for a redraw', () => {
      mockWorker.simulateMessage({ type: 'ready' });
      void proxy.renderHDRAsync(createImage()).catch(() => {});
      proxy.setUserTransform(0, false, false);
      expect(proxy.hasPendingStateChanges()).toBe(false);
      proxy.setUserTransform(0, true, false);
      expect(proxy.hasPendingStateChanges()).toBe(true);
    });

    it('RWP-SURF-003: applyRenderState forwards fields the old per-field path dropped', () => {
      mockWorker.simulateMessage({ type: 'ready' });
      const fileLUT = new Float32Array(8 * 3);
      proxy.applyRenderState({
        ...baseRenderState(),
        fileLUT: { data: fileLUT, size: 2, intensity: 1, domainMin: [0, 0, 0], domainMax: [1, 1, 1] },
        linearize: { logType: 2, sRGB2linear: false, rec709ToLinear: false, fileGamma: 1, alphaType: 0 },
        channelSwizzle: [0, 0, 0, 3],
        deinterlace: { enabled: true, method: 2, fieldOrder: 0 },
        cdlColorspace: 1,
      });

      void proxy.renderHDRAsync(createImage()).catch(() => {});

      const forwarded = syncMessages()[0]!.state.renderState!.state;
      expect(forwarded.fileLUT?.data).toBe(fileLUT);
      expect(forwarded.linearize?.logType).toBe(2);
      expect(forwarded.channelSwizzle).toEqual([0, 0, 0, 3]);
      expect(forwarded.deinterlace).toEqual({ enabled: true, method: 2, fieldOrder: 0 });
      expect(forwarded.cdlColorspace).toBe(1);
    });

    it('RWP-SURF-004: an unchanged LUT array is not re-sent on the next frame', () => {
      mockWorker.simulateMessage({ type: 'ready' });
      const lut = new Float32Array(8 * 3);

      proxy.applyRenderState({ ...baseRenderState(), lut: { data: lut, size: 2, intensity: 1 } });
      void proxy.renderHDRAsync(createImage()).catch(() => {});
      proxy.applyRenderState({ ...baseRenderState(), lut: { data: lut, size: 2, intensity: 1 } });
      void proxy.renderHDRAsync(createImage()).catch(() => {});

      const [first, second] = syncMessages();
      expect(first!.state.renderState!.state.lut.data).toBe(lut);
      expect(first!.state.renderState!.reused).toEqual([]);
      expect(second!.state.renderState!.state.lut.data).toBeNull();
      expect(second!.state.renderState!.reused).toEqual(['lut']);
    });

    it('RWP-SURF-005: setters after applyRenderState win, setters before it are superseded', () => {
      mockWorker.simulateMessage({ type: 'ready' });
      proxy.setOutOfRange(1); // superseded by the RenderState below
      proxy.applyRenderState({ ...baseRenderState(), outOfRange: 0 });
      proxy.setColorPrimaries('p3', 'srgb'); // not part of RenderState, kept

      void proxy.renderHDRAsync(createImage()).catch(() => {});

      const state = syncMessages()[0]!.state;
      expect(state.outOfRange).toBeUndefined();
      expect(state.renderState!.state.outOfRange).toBe(0);
      expect(state.colorPrimaries).toEqual({ input: 'p3', output: 'srgb' });
    });

    it('RWP-SURF-006: getHDRHeadroom reflects setHDRHeadroom', () => {
      proxy.setHDRHeadroom(3.5);
      expect(proxy.getHDRHeadroom()).toBe(3.5);
    });
  });

  describe('renderForScopes (async readback)', () => {
    function createImage(): IPImage {
      return new IPImage({ width: 2, height: 2, channels: 4, dataType: 'float32' });
    }

    function scopeRequests(): Extract<RenderWorkerMessage, { type: 'renderForScopes' }>[] {
      return mockWorker.messageHistory.filter(
        (m): m is Extract<RenderWorkerMessage, { type: 'renderForScopes' }> => m.type === 'renderForScopes',
      );
    }

    it('RWP-SCOPE-001: returns null and requests a readback of the image last sent to the worker', () => {
      mockWorker.simulateMessage({ type: 'ready' });
      const image = createImage();
      void proxy.renderHDRAsync(image).catch(() => {});

      expect(proxy.renderForScopes(image, 64, 32)).toBeNull();
      expect(scopeRequests()).toHaveLength(1);
      expect(scopeRequests()[0]).toMatchObject({ width: 64, height: 32 });

      // A second call while the request is in flight does not post again.
      proxy.renderForScopes(image, 64, 32);
      expect(scopeRequests()).toHaveLength(1);
    });

    it('RWP-SCOPE-002: caches the worker reply, notifies, and serves it without a new request', () => {
      mockWorker.simulateMessage({ type: 'ready' });
      const onReady = vi.fn();
      proxy.setOnScopeDataReady(onReady);
      const image = createImage();
      void proxy.renderHDRAsync(image).catch(() => {});
      proxy.renderForScopes(image, 64, 32);

      const data = new Float32Array(64 * 32 * 4).fill(0.5);
      mockWorker.simulateMessage({ type: 'scopeData', id: scopeRequests()[0]!.id, data, width: 64, height: 32 });

      expect(onReady).toHaveBeenCalledTimes(1);
      const result = proxy.renderForScopes(image, 64, 32);
      expect(result).toEqual({ data, width: 64, height: 32 });
      expect(scopeRequests()).toHaveLength(1);
    });

    it('RWP-SCOPE-003: while scopes are being read, each new render requests a fresh readback', () => {
      mockWorker.simulateMessage({ type: 'ready' });
      const first = createImage();
      void proxy.renderHDRAsync(first).catch(() => {});
      proxy.renderForScopes(first, 64, 32);
      const data = new Float32Array(64 * 32 * 4);
      mockWorker.simulateMessage({ type: 'scopeData', id: scopeRequests()[0]!.id, data, width: 64, height: 32 });

      // Scopes read the new frame before it is rendered: stale data, no request yet.
      const second = createImage();
      expect(proxy.renderForScopes(second, 64, 32)?.data).toBe(data);
      expect(scopeRequests()).toHaveLength(1);

      // The render of that frame triggers the refresh.
      void proxy.renderHDRAsync(second).catch(() => {});
      expect(scopeRequests()).toHaveLength(2);
      const types = mockWorker.messageHistory.map((m) => m.type);
      const renderIndex = types.lastIndexOf('renderHDR');
      const scopeIndex = types.lastIndexOf('renderForScopes');
      expect(scopeIndex).toBeGreaterThan(renderIndex);
    });

    it('RWP-SCOPE-004: stops requesting once scopes stop reading', () => {
      mockWorker.simulateMessage({ type: 'ready' });
      const image = createImage();
      void proxy.renderHDRAsync(image).catch(() => {});
      proxy.renderForScopes(image, 64, 32);
      mockWorker.simulateMessage({
        type: 'scopeData',
        id: scopeRequests()[0]!.id,
        data: new Float32Array(64 * 32 * 4),
        width: 64,
        height: 32,
      });

      void proxy.renderHDRAsync(createImage()).catch(() => {}); // consumes the pending want
      void proxy.renderHDRAsync(createImage()).catch(() => {}); // nobody asked since
      expect(scopeRequests()).toHaveLength(2);
    });

    it('RWP-SCOPE-005: a failed readback (null data) does not notify', () => {
      mockWorker.simulateMessage({ type: 'ready' });
      const onReady = vi.fn();
      proxy.setOnScopeDataReady(onReady);
      const image = createImage();
      void proxy.renderHDRAsync(image).catch(() => {});
      proxy.renderForScopes(image, 64, 32);
      mockWorker.simulateMessage({ type: 'scopeData', id: scopeRequests()[0]!.id, data: null, width: 64, height: 32 });

      expect(onReady).not.toHaveBeenCalled();
      expect(proxy.renderForScopes(image, 64, 32)).toBeNull();
    });
  });
});
