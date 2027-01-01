/**
 * EXR sequences: float display data, memory budget and decode scheduling.
 *
 * Frames follow the layout of Netflix's "Sparks" ACES sequence (uncompressed
 * half-float RGB, numbered from 0, fading in from near black), which used to
 * show as solid black and to exhaust memory.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { encodeEXR } from '../../export/EXRWriter';
import { decoderRegistry } from '../../formats/DecoderRegistry';
import {
  createSequenceInfo,
  disposeSequence,
  getFrameHDRImage,
  getHDRImageForBitmap,
  getSequencePlaybackDownscale,
  loadFrameImage,
  needsSharperFrame,
  preloadFrames,
  releaseDistantFrames,
  releaseFrame,
  SEQUENCE_CACHE_BUDGET_BYTES,
  setSequencePlaybackDownscale,
  type SequenceFrame,
} from './SequenceLoader';

const FULL_FRAME_BYTES = 4096 * 2160 * (16 + 4);

interface FakeBitmap {
  width: number;
  height: number;
  pixels: Uint8ClampedArray;
  close: () => void;
}

function exrFile(frameNumber: number, rgb: [number, number, number]): File {
  const data = new Float32Array(2 * 2 * 4);
  for (let i = 0; i < 4; i++) data.set([...rgb, 1], i * 4);
  const name = `SPARKS_ACES_${String(frameNumber).padStart(5, '0')}.exr`;
  return new File([encodeEXR({ width: 2, height: 2, data, includeAlpha: false })], name);
}

function makeFrames(count: number, ext = 'exr'): SequenceFrame[] {
  return Array.from({ length: count }, (_, i) => ({
    index: i,
    frameNumber: i,
    file: new File(['x'], `frame_${String(i).padStart(5, '0')}.${ext}`),
  }));
}

/** Mark a frame loaded as a 4096x2160 float frame, or 1/downscale of it, without allocating it. */
function fakeLoad(frame: SequenceFrame, downscale = 1): void {
  const width = 4096 / downscale;
  const height = 2160 / downscale;
  frame.image = { width, height, close: vi.fn() } as unknown as ImageBitmap;
  frame.downscale = downscale > 1 ? downscale : undefined;
  frame.decodedData = {
    data: { byteLength: width * height * 16 } as unknown as Float32Array,
    width,
    height,
    channels: 4,
    colorSpace: 'linear',
    formatName: 'exr',
  };
}

const loadedIndices = (frames: SequenceFrame[]) => frames.filter((f) => f.image).map((f) => f.index);

describe('EXR sequences', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(
        async (source: ImageData): Promise<FakeBitmap> => ({
          width: source.width,
          height: source.height,
          pixels: source.data,
          close: vi.fn(),
        }),
      ),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe('float display data', () => {
    it('SLD-EXR-001: keeps near-black values that the 8-bit preview rounds to zero', async () => {
      const info = await createSequenceInfo([exrFile(0, [0.0012, 0.0012, 0.0012]), exrFile(1, [0.5, 0.5, 0.5])]);

      expect(info!.isHDR).toBe(true);
      expect(info!.startFrame).toBe(0);
      const bitmap = info!.frames[0]!.image!;
      expect([...(bitmap as unknown as FakeBitmap).pixels.slice(0, 4)]).toEqual([0, 0, 0, 255]);

      const image = getHDRImageForBitmap(bitmap)!;
      expect(image.dataType).toBe('float32');
      expect(image.metadata.colorSpace).toBe('linear');
      expect(image.metadata.frameNumber).toBe(0);
      expect((image.getTypedArray() as Float32Array)[0]).toBeCloseTo(0.0012, 5);
    });

    it('SLD-EXR-002: keeps highlights above 1.0', async () => {
      const frame: SequenceFrame = { index: 0, frameNumber: 600, file: exrFile(600, [34, 2.5, 1.25]) };
      const bitmap = await loadFrameImage(frame);

      expect([...(bitmap as unknown as FakeBitmap).pixels.slice(0, 3)]).toEqual([255, 255, 255]);
      expect([...(getHDRImageForBitmap(bitmap)!.getTypedArray() as Float32Array).slice(0, 3)]).toEqual([34, 2.5, 1.25]);
    });

    it('SLD-EXR-003: returns the same image until the frame is released', async () => {
      const frame: SequenceFrame = { index: 0, frameNumber: 0, file: exrFile(0, [1, 1, 1]) };
      const bitmap = await loadFrameImage(frame);
      const image = getFrameHDRImage(frame);

      expect(image).not.toBeNull();
      expect(getHDRImageForBitmap(bitmap)).toBe(image);

      releaseFrame(frame);
      expect(getFrameHDRImage(frame)).toBeNull();
      expect(getHDRImageForBitmap(bitmap)).toBeNull();

      const reloaded = await loadFrameImage(frame);
      expect(getHDRImageForBitmap(reloaded)).not.toBe(image);
      expect(getHDRImageForBitmap(bitmap)).toBeNull();
    });

    it.each([
      ['log DPX', 'log', 'DPX'],
      ['display-referred TIFF', 'srgb', 'tiff-int'],
    ])('SLD-EXR-004: %s frames keep using their bitmap', async (_name, colorSpace, formatName) => {
      vi.spyOn(decoderRegistry, 'detectAndDecode').mockResolvedValue({
        width: 1,
        height: 1,
        data: new Float32Array(4),
        channels: 4,
        colorSpace,
        metadata: {},
        formatName,
      });
      const info = await createSequenceInfo(makeFrames(2, 'dpx').map((f) => f.file));

      expect(info!.isHDR).toBeUndefined();
      expect(getHDRImageForBitmap(info!.frames[0]!.image!)).toBeNull();
    });
  });

  describe('memory budget', () => {
    it('SLD-EXR-010: 4K float frames stay within the budget whatever window is asked for', () => {
      const frames = makeFrames(60);
      frames.forEach((f) => fakeLoad(f));

      releaseDistantFrames(frames, 30, 20);

      const loaded = loadedIndices(frames);
      expect(loaded.length * FULL_FRAME_BYTES).toBeLessThanOrEqual(SEQUENCE_CACHE_BUDGET_BYTES);
      expect(loaded).toEqual([26, 27, 28, 29, 30, 31, 32, 33, 34]);
    });

    it('SLD-EXR-011: preloading asks for no more frames than are kept', async () => {
      const frames = makeFrames(60);
      fakeLoad(frames[0]!);
      vi.spyOn(decoderRegistry, 'detectAndDecode').mockResolvedValue({
        width: 1,
        height: 1,
        data: new Float32Array(4),
        channels: 4,
        colorSpace: 'linear',
        metadata: {},
        formatName: 'exr',
      });

      await preloadFrames(frames, 0, 10);

      expect(loadedIndices(frames)).toEqual([0, 1, 2, 3, 4]);
    });

    it('SLD-EXR-012: 4K 8-bit sequences keep the full window', () => {
      const frames = makeFrames(60, 'png');
      for (const f of frames) f.image = { width: 4096, height: 2160, close: vi.fn() } as unknown as ImageBitmap;

      releaseDistantFrames(frames, 30, 20);

      expect(loadedIndices(frames)).toHaveLength(41);
    });
  });

  describe('playback downscaling', () => {
    const show4K = (frames: SequenceFrame[], width: number) =>
      setSequencePlaybackDownscale(frames, { width: 4096, height: 2160 }, { width, height: (width * 2160) / 4096 });

    it.each([
      [4096, 1],
      [2049, 1],
      [2048, 2],
      [1316, 2],
      [1000, 4],
      [100, 8],
    ])('SLD-EXR-030: a 4096-wide frame shown %i wide plays at 1/%i', (shown, expected) => {
      const frames = makeFrames(1);
      show4K(frames, shown);
      expect(getSequencePlaybackDownscale(frames)).toBe(expected);
    });

    it('SLD-EXR-031: loads a reduced frame, then replaces it by the full-size one', async () => {
      const frame: SequenceFrame = { index: 0, frameNumber: 0, file: exrFile(0, [4, 2, 1]) };

      const reduced = await loadFrameImage(frame, undefined, 2);
      expect([reduced.width, frame.downscale]).toEqual([1, 2]);
      expect([...(getHDRImageForBitmap(reduced)!.getTypedArray() as Float32Array)]).toEqual([4, 2, 1, 1]);
      expect(needsSharperFrame(reduced, 2)).toBe(false);
      expect(needsSharperFrame(reduced, 1)).toBe(true);

      const full = await loadFrameImage(frame);
      expect([full.width, frame.downscale]).toEqual([2, undefined]);
      expect(getHDRImageForBitmap(full)!.width).toBe(2);
      expect(reduced.close).toHaveBeenCalled();

      // A full-size frame serves playback too.
      expect(await loadFrameImage(frame, undefined, 2)).toBe(full);
    });

    it('SLD-EXR-032: a reduced load that finishes last does not replace the full-size frame', async () => {
      const frame: SequenceFrame = { index: 0, frameNumber: 0, file: exrFile(0, [1, 1, 1]) };
      const real = decoderRegistry.detectAndDecode.bind(decoderRegistry);
      let releaseReduced = () => {};
      vi.spyOn(decoderRegistry, 'detectAndDecode').mockImplementation(async (buffer, options) => {
        if (options) await new Promise<void>((resolve) => (releaseReduced = resolve));
        return real(buffer, options);
      });

      const reduced = loadFrameImage(frame, undefined, 2);
      const full = await loadFrameImage(frame);
      await vi.waitFor(() => expect(decoderRegistry.detectAndDecode).toHaveBeenCalledTimes(2));
      releaseReduced();

      expect(await reduced).toBe(full);
      expect(frame.image).toBe(full);
      expect(frame.image!.width).toBe(2);
    });

    it('SLD-EXR-033: reduces Radiance HDR frames, but not log DPX', async () => {
      const spy = vi.spyOn(decoderRegistry, 'detectAndDecode');
      const decoded = { width: 4, height: 2, data: new Float32Array(32).fill(2), channels: 4, metadata: {} };
      const [hdr, dpx] = makeFrames(2, 'hdr') as [SequenceFrame, SequenceFrame];

      spy.mockResolvedValueOnce({ ...decoded, colorSpace: 'linear', formatName: 'hdr' });
      expect((await loadFrameImage(hdr, undefined, 2)).width).toBe(2);
      expect(getFrameHDRImage(hdr)!.width).toBe(2);

      spy.mockResolvedValueOnce({ ...decoded, colorSpace: 'log', formatName: 'DPX' });
      expect((await loadFrameImage(dpx, undefined, 2)).width).toBe(4);
      expect(dpx.downscale).toBeUndefined();
    });

    it('SLD-EXR-034: a clip that fits at playback size stays loaded, so it loops from memory', () => {
      const frames = makeFrames(26);
      show4K(frames, 1316);
      frames.forEach((f) => fakeLoad(f, 2));

      releaseDistantFrames(frames, 25, 20);

      expect(loadedIndices(frames)).toHaveLength(26);
    });

    it('SLD-EXR-035: a longer clip keeps a window within the budget', () => {
      const frames = makeFrames(200);
      show4K(frames, 1316);
      frames.forEach((f) => fakeLoad(f, 2));
      fakeLoad(frames[100]!);

      releaseDistantFrames(frames, 100, 20);

      const loaded = frames.filter((f) => f.image);
      const bytes = loaded.reduce((sum, f) => sum + f.decodedData!.data.byteLength * 1.25, 0);
      expect(loaded.length).toBeGreaterThan(20);
      expect(bytes).toBeLessThanOrEqual(SEQUENCE_CACHE_BUDGET_BYTES);
    });

    it('SLD-EXR-036: full-size frames left by a pause are released', () => {
      const frames = makeFrames(26);
      show4K(frames, 1316);
      frames.forEach((f) => fakeLoad(f, 2));
      fakeLoad(frames[4]!);
      fakeLoad(frames[5]!);

      releaseDistantFrames(frames, 5, 20);

      expect(frames[4]!.image).toBeUndefined();
      expect(frames[5]!.image).toBeDefined();
      expect(loadedIndices(frames)).toHaveLength(25);
    });

    it('SLD-EXR-037: preloads at playback size', async () => {
      const frames = [0, 1, 2].map((n, i) => ({ index: i, frameNumber: n, file: exrFile(n, [1, 1, 1]) }));
      show4K(frames, 1316);

      await preloadFrames(frames, 0, 5);

      expect((frames as SequenceFrame[]).map((f) => f.downscale)).toEqual([2, 2, 2]);
    });
  });

  describe('decode scheduling', () => {
    /** A decoder whose calls finish only when the test says so. */
    function manualDecoder() {
      const finish: (() => void)[] = [];
      const spy = vi.spyOn(decoderRegistry, 'detectAndDecode').mockImplementation(
        () =>
          new Promise((resolve) => {
            finish.push(() =>
              resolve({
                width: 1,
                height: 1,
                data: new Float32Array(4),
                channels: 4,
                colorSpace: 'linear',
                metadata: {},
                formatName: 'exr',
              }),
            );
          }),
      );
      return { spy, finish };
    }

    it('SLD-EXR-020: concurrent requests for one frame decode it once', async () => {
      const { spy, finish } = manualDecoder();
      const frame = makeFrames(1)[0]!;

      const loads = [loadFrameImage(frame), loadFrameImage(frame), loadFrameImage(frame)];
      await vi.waitFor(() => expect(finish).toHaveLength(1));
      finish[0]!();

      const bitmaps = await Promise.all(loads);
      expect(new Set(bitmaps).size).toBe(1);
      expect(spy).toHaveBeenCalledTimes(1);
    });

    it('SLD-EXR-021: a failed load can be retried', async () => {
      const frame: SequenceFrame = { index: 0, frameNumber: 0, file: exrFile(0, [1, 1, 1]) };
      vi.spyOn(decoderRegistry, 'detectAndDecode').mockRejectedValueOnce(new Error('broken'));

      await expect(loadFrameImage(frame)).rejects.toThrow('broken');
      await expect(loadFrameImage(frame)).resolves.toBeDefined();
    });

    it('SLD-EXR-022: preloads one frame at a time, nearest first', async () => {
      const { finish } = manualDecoder();
      const frames = makeFrames(20);
      const order: number[] = [];
      const done = preloadFrames(frames, 10, 2);

      for (let n = 0; n < 5; n++) {
        await vi.waitFor(() => expect(finish).toHaveLength(n + 1));
        const before = loadedIndices(frames);
        finish[n]!();
        await vi.waitFor(() => expect(loadedIndices(frames)).toHaveLength(n + 1));
        order.push(loadedIndices(frames).find((i) => !before.includes(i))!);
      }
      await done;

      expect(order).toEqual([10, 11, 9, 12, 8]);
    });

    it('SLD-EXR-023: a newer preload stops the older one', async () => {
      const { finish } = manualDecoder();
      const frames = makeFrames(100);

      const older = preloadFrames(frames, 10, 5);
      await vi.waitFor(() => expect(finish).toHaveLength(1));
      const newer = preloadFrames(frames, 80, 1);
      await vi.waitFor(() => expect(finish).toHaveLength(2));
      finish[0]!();
      await older;

      finish[1]!();
      await vi.waitFor(() => expect(finish).toHaveLength(3));
      finish[2]!();
      await vi.waitFor(() => expect(finish).toHaveLength(4));
      finish[3]!();
      await newer;
      expect(loadedIndices(frames)).toEqual([10, 79, 80, 81]);
    });

    it('SLD-EXR-024: disposing the sequence stops its preload', async () => {
      const { spy, finish } = manualDecoder();
      const frames = makeFrames(20);
      const run = preloadFrames(frames, 0, 5);
      await vi.waitFor(() => expect(finish).toHaveLength(1));

      disposeSequence(frames);
      finish[0]!();
      await run;

      expect(spy).toHaveBeenCalledTimes(1);
    });
  });
});
