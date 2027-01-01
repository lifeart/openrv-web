/**
 * What the viewer does when the render worker cannot start, for example in a
 * browser without WebGL2.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { IPImage } from '../../core/image/Image';

const workers = vi.hoisted(() => [] as { fail: (error: Error) => void; dispose: ReturnType<typeof vi.fn> }[]);
vi.mock('../../render/RenderWorkerProxy', () => ({
  RenderWorkerProxy: class {
    fail!: (error: Error) => void;
    started = new Promise<void>((_, reject) => (this.fail = reject));
    dispose = vi.fn(() => this.fail(new Error('disposed')));
    initialize = vi.fn();
    initAsync = () => this.started;
    setOnContextLost = vi.fn();
    setOnContextRestored = vi.fn();
    setOnScopeDataReady = vi.fn();
    constructor() {
      workers.push(this);
    }
  },
}));
vi.mock('../../render/createRenderer', () => ({
  createRenderer: () => {
    throw new Error('WebGL2 not supported');
  },
}));

import { ViewerGLRenderer, type GLRendererContext } from './ViewerGLRenderer';

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('ViewerGLRenderer when the render worker cannot start', () => {
  let ctx: GLRendererContext;
  let imageCanvas: HTMLCanvasElement;
  let glr: ViewerGLRenderer;

  beforeEach(() => {
    workers.length = 0;
    vi.stubGlobal('OffscreenCanvas', class {});
    vi.stubGlobal('Worker', class {});
    (HTMLCanvasElement.prototype as any).transferControlToOffscreen = vi.fn();
    imageCanvas = document.createElement('canvas');
    ctx = {
      getColorPipeline: () => ({ ocioGPUAvailable: false }),
      getImageCanvas: () => imageCanvas,
      applyColorFilters: vi.fn(),
      scheduleRender: vi.fn(),
    } as unknown as GLRendererContext;
    glr = new ViewerGLRenderer(ctx);
    glr.createGLCanvas();
  });

  afterEach(() => {
    glr.dispose();
    delete (HTMLCanvasElement.prototype as any).transferControlToOffscreen;
    vi.unstubAllGlobals();
  });

  it('VGLR-WRK-001: shows the 2D canvas again, redraws and does not start another worker', async () => {
    expect(glr.ensureGLRenderer()).not.toBeNull();
    // As left by a picture that was sent to the worker
    (glr as any)._hdrRenderActive = true;
    imageCanvas.style.visibility = 'hidden';

    workers[0]!.fail(new Error('WebGL2 not supported'));
    await settle();

    expect(glr.hdrRenderActive).toBe(false);
    expect(imageCanvas.style.visibility).toBe('visible');
    expect(ctx.scheduleRender).toHaveBeenCalledTimes(1);

    const image = new IPImage({ width: 1, height: 1, channels: 4, dataType: 'float32' });
    expect(glr.renderHDRWithWebGL(image, 1, 1)).toBe(false);
    expect(workers).toHaveLength(1);
  });

  it('VGLR-WRK-002: a worker replaced while it starts does not count as failed', async () => {
    glr.ensureGLRenderer();
    glr.fallbackToSyncRenderer();
    await settle();

    expect(ctx.scheduleRender).not.toHaveBeenCalled();
    glr.ensureGLRenderer();
    expect(workers).toHaveLength(2);
  });
});
