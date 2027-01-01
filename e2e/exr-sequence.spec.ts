/**
 * EXR and image sequence playback, checked on the pixels the viewer shows.
 *
 * The frame counter also advances when the picture is frozen, so these tests
 * sample the picture itself.
 */
import { test, expect, type Page } from '@playwright/test';
import { encodeEXR } from '../src/export/EXRWriter';
import {
  captureViewerScreenshot,
  getViewerState,
  loadSequenceFiles,
  waitForMediaLoaded,
  waitForTestHelper,
} from './fixtures';

type RGB = [number, number, number];

// EXR frames go through the WebGL shader pipeline on every frame. Chrome's software
// renderer is far too slow for that on CI, so use the GPU, as the chromium project does.
if (process.env.CI) {
  test.use({ launchOptions: { args: ['--use-gl=angle', '--use-angle=metal', '--enable-gpu-rasterization'] } });
}

/** Solid-color frames stored like Netflix's "Sparks" EXRs: uncompressed half-float RGB. */
async function loadEXRSequence(page: Page, colors: RGB[], width = 64, height = 64): Promise<void> {
  const files = colors.map((color, i) => {
    const data = new Float32Array(width * height * 4);
    for (let p = 0; p < width * height; p++) data.set([...color, 1], p * 4);
    return {
      name: `shot_${String(i).padStart(5, '0')}.exr`,
      mimeType: 'application/octet-stream',
      buffer: Buffer.from(encodeEXR({ width, height, data, includeAlpha: false })),
    };
  });
  await page.locator('input[type="file"]').first().setInputFiles(files);
  await waitForMediaLoaded(page);
}

/** Average color of a small patch in the middle of the viewer, as shown on screen. */
async function centerColor(page: Page): Promise<RGB> {
  const png = (await captureViewerScreenshot(page)).toString('base64');
  return page.evaluate(async (b64) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = img.width;
    canvas.height = img.height;
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(img, 0, 0);
    const n = 8;
    const { data } = ctx.getImageData(Math.floor(img.width / 2) - n / 2, Math.floor(img.height / 2) - n / 2, n, n);
    const sum = [0, 0, 0];
    for (let i = 0; i < data.length; i += 4) for (let c = 0; c < 3; c++) sum[c]! += data[i + c]!;
    return sum.map((v) => Math.round(v / (n * n))) as [number, number, number];
  }, png);
}

/** Play until `count` distinct pictures have been seen; the playhead moving is not enough. */
async function expectPictureChangesWhilePlaying(page: Page, count: number): Promise<void> {
  const seen = new Set<string>();
  const samples: string[] = [];
  await page.evaluate(() => window.openrv?.playback.play());
  const start = Date.now();
  while (seen.size < count && Date.now() - start < 15000) {
    const color = await centerColor(page);
    const frame = await page.evaluate(() => window.openrv?.playback.getCurrentFrame());
    seen.add(color.map((v) => Math.round(v / 32)).join());
    samples.push(`${Date.now() - start} ms: frame ${frame}, color ${color.join()}`);
  }
  expect(seen.size, `pictures seen:\n${samples.join('\n')}`).toBeGreaterThanOrEqual(count);
  expect(await page.evaluate(() => window.openrv?.playback.isPlaying())).toBe(true);
}

test.describe('Sequence playback', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await page.waitForSelector('#app');
    await waitForTestHelper(page);
  });

  test('EXR-SEQ-001: the picture changes while an EXR sequence plays', async ({ page }) => {
    const colors: RGB[] = [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
      [1, 1, 0],
    ];
    await loadEXRSequence(
      page,
      Array.from({ length: 24 }, (_, i) => colors[Math.floor(i / 6)]!),
    );
    await expectPictureChangesWhilePlaying(page, 3);
  });

  test('EXR-SEQ-002: the picture changes while a PNG sequence plays', async ({ page }) => {
    await loadSequenceFiles(page);
    await expectPictureChangesWhilePlaying(page, 3);
  });

  test('EXR-SEQ-004: frames larger than the viewer play reduced and still show when paused', async ({ page }) => {
    const colors: RGB[] = [
      [1, 0, 0],
      [0, 1, 0],
    ];
    // Twice the viewer's width; the small height keeps the frames quick to load
    await loadEXRSequence(page, colors, 2560, 320);
    await expectPictureChangesWhilePlaying(page, 2);

    await page.evaluate(() => window.openrv?.playback.pause());
    await expect
      .poll(async () => {
        const [r, g, b] = await centerColor(page);
        return Math.max(r, g) > 200 && Math.min(r, g) < 60 && b < 60;
      })
      .toBe(true);
  });

  test('EXR-SEQ-003: near-black EXR frames keep detail that exposure can lift', async ({ page }) => {
    // 0.0015 is below half an 8-bit step, so an 8-bit copy of the frame is pure black.
    await loadEXRSequence(page, [
      [0.0015, 0.0015, 0.0015],
      [0.0015, 0.0015, 0.0015],
    ]);
    await page.evaluate(() => window.openrv?.color.setAdjustments({ exposure: 5 }));
    await expect.poll(async () => (await centerColor(page))[1], { timeout: 10000 }).toBeGreaterThan(30);
  });
});

// The site draws in a render worker. Test mode uses the main thread unless the URL asks for the worker.
test.describe('EXR in the render worker, as on the site', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/?renderer=worker');
    await page.waitForSelector('#app');
    await waitForTestHelper(page);
  });

  test('EXR-WRK-001: an EXR opened while the worker starts is shown', async ({ page }) => {
    await loadEXRSequence(page, [[0, 1, 0]]);
    await expect
      .poll(async () => {
        const [r, g, b] = await centerColor(page);
        return g > 150 && r < 60 && b < 60;
      })
      .toBe(true);
    expect((await getViewerState(page)).glRendererIsWorker).toBe(true);
  });

  test('EXR-WRK-002: the picture changes while an EXR sequence plays', async ({ page }) => {
    const colors: RGB[] = [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
      [1, 1, 0],
    ];
    await loadEXRSequence(
      page,
      Array.from({ length: 24 }, (_, i) => colors[Math.floor(i / 6)]!),
    );
    await expectPictureChangesWhilePlaying(page, 3);
    expect((await getViewerState(page)).glRendererIsWorker).toBe(true);
  });
});
