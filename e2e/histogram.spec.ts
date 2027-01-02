import { test, expect } from '@playwright/test';
import { loadVideoFile, getViewerState, waitForTestHelper } from './fixtures';

/**
 * Histogram Feature Tests
 *
 * These tests verify the histogram display functionality,
 * including visibility toggle, mode cycling, and log scale.
 *
 * Note: The H key is contextual — it toggles histogram only on the QC tab.
 * On other tabs it performs fitToHeight. Tests must switch to the QC tab first.
 */

/**
 * Toggle histogram visibility via the scopes dropdown button.
 * H key is contextual (only works on QC tab), so clicking the UI control
 * is more reliable in e2e tests.
 */
async function toggleHistogramViaUI(page: import('@playwright/test').Page) {
  // Click QC tab to ensure scopes control is visible
  await page.click('button[data-tab-id="qc"]');
  await page.waitForTimeout(200);
  // Click scopes button to open dropdown
  const scopesButton = page.locator('[data-testid="scopes-control-button"]');
  await scopesButton.click();
  await page.waitForTimeout(100);
  // Click histogram toggle
  const histogramToggle = page.locator('[data-testid="scopes-dropdown"] button[data-scope-type="histogram"]');
  await histogramToggle.click();
  await page.waitForTimeout(200);
  // Close dropdown if still open
  const dropdown = page.locator('[data-testid="scopes-dropdown"]');
  if (await dropdown.isVisible()) {
    await scopesButton.click();
    await page.waitForTimeout(100);
  }
}

async function getHistogramModeButton(page: import('@playwright/test').Page) {
  const modeButton = page.locator('[data-testid="histogram-mode-button"]');
  await expect(modeButton).toBeVisible();
  return modeButton;
}

async function setHistogramMode(page: import('@playwright/test').Page, target: 'rgb' | 'luminance' | 'separate') {
  const modeButton = await getHistogramModeButton(page);
  for (let i = 0; i < 4; i++) {
    const state = await getViewerState(page);
    if (state.histogramMode === target) {
      return;
    }
    await modeButton.click();
    await page.waitForTimeout(100);
  }
  throw new Error(`Could not set histogram mode to ${target}`);
}

test.describe('Histogram Display', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await page.waitForSelector('#app');
    await waitForTestHelper(page);
    await loadVideoFile(page);
  });

  test('HG-E001: histogram is hidden by default', async ({ page }) => {
    const state = await getViewerState(page);
    expect(state.histogramVisible).toBe(false);
  });

  test('HG-E002: toggling histogram visibility via UI', async ({ page }) => {
    let state = await getViewerState(page);
    expect(state.histogramVisible).toBe(false);

    // H key is intercepted by VirtualSliderController (hue adjust),
    // so toggle histogram visibility via the scopes dropdown UI.
    await toggleHistogramViaUI(page);

    state = await getViewerState(page);
    expect(state.histogramVisible).toBe(true);

    // Toggle off via UI as well
    await toggleHistogramViaUI(page);

    state = await getViewerState(page);
    expect(state.histogramVisible).toBe(false);
  });

  test('HG-E003: histogram container is visible when shown', async ({ page }) => {
    await toggleHistogramViaUI(page);

    const histogram = page.locator('.histogram-container');
    await expect(histogram).toBeVisible();
  });

  test('HG-E004: histogram has canvas element', async ({ page }) => {
    await toggleHistogramViaUI(page);

    const canvas = page.locator('.histogram-container canvas');
    await expect(canvas).toBeVisible();
  });

  test('HG-E005: clicking Histogram button in QC tab toggles histogram', async ({ page }) => {
    // Scopes are exposed through the Scopes dropdown in the QC tab.
    await page.click('button[data-tab-id="qc"]');
    await page.waitForTimeout(100);

    let state = await getViewerState(page);
    const initial = state.histogramVisible;

    const scopesButton = page.locator('[data-testid="scopes-control-button"]');
    await expect(scopesButton).toBeVisible();
    const dropdown = page.locator('[data-testid="scopes-dropdown"]');
    await scopesButton.click();

    const histogramToggle = dropdown.locator('button[data-scope-type="histogram"]');
    await expect(histogramToggle).toBeVisible();
    await histogramToggle.click();
    await page.waitForTimeout(100);

    state = await getViewerState(page);
    expect(state.histogramVisible).toBe(!initial);

    // Toggle again to return to initial state.
    if (!(await dropdown.isVisible())) {
      await scopesButton.click();
    }
    await expect(histogramToggle).toBeVisible();
    await histogramToggle.click();
    await page.waitForTimeout(100);

    state = await getViewerState(page);
    expect(state.histogramVisible).toBe(initial);
  });
});

test.describe('Histogram Modes', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await page.waitForSelector('#app');
    await waitForTestHelper(page);
    await loadVideoFile(page);
    // Show histogram (H key only works on QC tab)
    await toggleHistogramViaUI(page);
  });

  test('HG-E010: default mode is RGB', async ({ page }) => {
    const state = await getViewerState(page);
    expect(state.histogramMode).toBe('rgb');
  });

  test('HG-E011: cycling mode changes histogram mode state', async ({ page }) => {
    const modeButton = await getHistogramModeButton(page);

    await modeButton.click();
    await page.waitForTimeout(100);
    let state = await getViewerState(page);
    expect(state.histogramMode).toBe('luminance');

    await modeButton.click();
    await page.waitForTimeout(100);
    state = await getViewerState(page);
    expect(state.histogramMode).toBe('separate');

    await modeButton.click();
    await page.waitForTimeout(100);
    state = await getViewerState(page);
    expect(state.histogramMode).toBe('rgb');
  });

  test('HG-E012: setMode changes histogram mode', async ({ page }) => {
    await setHistogramMode(page, 'luminance');
    let state = await getViewerState(page);
    expect(state.histogramMode).toBe('luminance');

    await setHistogramMode(page, 'separate');
    state = await getViewerState(page);
    expect(state.histogramMode).toBe('separate');
  });
});

test.describe('Histogram Log Scale', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await page.waitForSelector('#app');
    await waitForTestHelper(page);
    await loadVideoFile(page);
    // Show histogram (H key only works on QC tab)
    await toggleHistogramViaUI(page);
  });

  test('HG-E020: default log scale is disabled', async ({ page }) => {
    const state = await getViewerState(page);
    expect(state.histogramLogScale).toBe(false);
  });

  test('HG-E021: toggleLogScale toggles log scale state', async ({ page }) => {
    const logButton = page.locator('[data-testid="histogram-log-button"]');
    await expect(logButton).toBeVisible();

    await logButton.click();
    await page.waitForTimeout(100);

    let state = await getViewerState(page);
    expect(state.histogramLogScale).toBe(true);

    await logButton.click();
    await page.waitForTimeout(100);

    state = await getViewerState(page);
    expect(state.histogramLogScale).toBe(false);
  });
});

test.describe('Histogram Axis', () => {
  test('HG-E060: the Stops button fits the axis to the image and back', async ({ page }) => {
    await page.goto('/');
    await page.waitForSelector('#app');
    await waitForTestHelper(page);
    await loadVideoFile(page);
    await toggleHistogramViaUI(page);

    const histogram = page.locator('.histogram-container');
    const axisButton = histogram.locator('[data-testid="histogram-axis-button"]');
    await expect(histogram).toContainText('128');

    await axisButton.click();
    await expect(axisButton).toHaveAttribute('aria-pressed', 'true');
    // The limits show up once the new bins are there
    await expect(histogram.locator('.histogram-footer')).toContainText(/-\d+(\.5)? stops/);

    await axisButton.click();
    await expect(histogram).toContainText('128');
  });
});

test.describe('Histogram Closing', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await page.waitForSelector('#app');
    await waitForTestHelper(page);
    await loadVideoFile(page);
    // Show histogram (H key only works on QC tab)
    await toggleHistogramViaUI(page);
  });

  test('HG-E030: hide method hides histogram', async ({ page }) => {
    const closeButton = page.locator('[data-testid="histogram-close-button"]');
    await expect(closeButton).toBeVisible();
    await closeButton.click();
    await page.waitForTimeout(100);

    const state = await getViewerState(page);
    expect(state.histogramVisible).toBe(false);

    const histogram = page.locator('.histogram-container');
    await expect(histogram).toBeHidden();
  });
});

test.describe('Histogram Internal Button Controls', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await page.waitForSelector('#app');
    await waitForTestHelper(page);
    await loadVideoFile(page);
    // Show histogram (H key only works on QC tab)
    await toggleHistogramViaUI(page);
  });

  test('HG-E050: clicking mode button inside histogram cycles modes', async ({ page }) => {
    // Mode button shows current mode label: RGB -> Luma -> Sep -> RGB
    const histogramContainer = page.locator('.histogram-container');
    await expect(histogramContainer).toBeVisible();

    // Find the mode button by data-testid
    const modeButton = page.locator('[data-testid="histogram-mode-button"]');
    await expect(modeButton).toBeVisible();
    await expect(modeButton).toHaveText('RGB');

    // Click to change from RGB to Luminance
    await modeButton.click();
    await page.waitForTimeout(100);

    let state = await getViewerState(page);
    expect(state.histogramMode).toBe('luminance');
    await expect(modeButton).toHaveText('Luma');

    // Click to change from Luminance to Separate
    await modeButton.click();
    await page.waitForTimeout(100);

    state = await getViewerState(page);
    expect(state.histogramMode).toBe('separate');
    await expect(modeButton).toHaveText('Sep');

    // Click to change from Separate back to RGB
    await modeButton.click();
    await page.waitForTimeout(100);

    state = await getViewerState(page);
    expect(state.histogramMode).toBe('rgb');
    await expect(modeButton).toHaveText('RGB');
  });

  test('HG-E051: clicking log scale button inside histogram toggles log scale', async ({ page }) => {
    const histogramContainer = page.locator('.histogram-container');
    await expect(histogramContainer).toBeVisible();

    // Find the log scale button by data-testid
    const logButton = page.locator('[data-testid="histogram-log-button"]');
    await expect(logButton).toBeVisible();
    await expect(logButton).toHaveText('Lin');

    // Click to enable log scale
    await logButton.click();
    await page.waitForTimeout(100);

    let state = await getViewerState(page);
    expect(state.histogramLogScale).toBe(true);
    await expect(logButton).toHaveText('Log');

    // Click to disable log scale
    await logButton.click();
    await page.waitForTimeout(100);

    state = await getViewerState(page);
    expect(state.histogramLogScale).toBe(false);
    await expect(logButton).toHaveText('Lin');
  });

  test('HG-E052: clicking close button inside histogram hides histogram', async ({ page }) => {
    const histogramContainer = page.locator('.histogram-container');
    await expect(histogramContainer).toBeVisible();

    // Find the close button by data-testid
    const closeButton = page.locator('[data-testid="histogram-close-button"]');
    await expect(closeButton).toBeVisible();

    // Click to close
    await closeButton.click();
    await page.waitForTimeout(100);

    // Histogram should be hidden
    const state = await getViewerState(page);
    expect(state.histogramVisible).toBe(false);
    await expect(histogramContainer).toBeHidden();
  });
});

test.describe('Histogram State Persistence', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await page.waitForSelector('#app');
    await waitForTestHelper(page);
    await loadVideoFile(page);
  });

  test('HG-E040: histogram visibility persists when changing frames', async ({ page }) => {
    await toggleHistogramViaUI(page);

    let state = await getViewerState(page);
    expect(state.histogramVisible).toBe(true);

    // Navigate frames
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(100);

    state = await getViewerState(page);
    expect(state.histogramVisible).toBe(true);

    await page.keyboard.press('ArrowLeft');
    await page.waitForTimeout(100);

    state = await getViewerState(page);
    expect(state.histogramVisible).toBe(true);
  });

  test('HG-E041: histogram mode persists when changing frames', async ({ page }) => {
    await toggleHistogramViaUI(page);

    // Change to luminance mode using UI mode button.
    await setHistogramMode(page, 'luminance');

    let state = await getViewerState(page);
    expect(state.histogramMode).toBe('luminance');

    // Navigate frames
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(100);

    state = await getViewerState(page);
    expect(state.histogramMode).toBe('luminance');
  });

  test('HG-E042: histogram visibility persists when changing tabs', async ({ page }) => {
    await toggleHistogramViaUI(page);

    let state = await getViewerState(page);
    expect(state.histogramVisible).toBe(true);

    // Switch to Color tab
    await page.click('button[data-tab-id="color"]');
    await page.waitForTimeout(100);

    state = await getViewerState(page);
    expect(state.histogramVisible).toBe(true);

    // Switch back to QC tab
    await page.click('button[data-tab-id="qc"]');
    await page.waitForTimeout(100);

    state = await getViewerState(page);
    expect(state.histogramVisible).toBe(true);
  });
});
