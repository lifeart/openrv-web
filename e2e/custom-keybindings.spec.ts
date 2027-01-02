import { test, expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import {
  loadVideoFile,
  waitForTestHelper,
  waitForPlaybackState,
  getSessionState,
  openCustomKeyBindingsDialog,
} from './fixtures';

/**
 * Custom Keybindings Tests
 *
 * Tests for the Custom Key Bindings dialog (ShortcutEditor): opening,
 * rebinding keys, conflicts, reset, persistence, and cancelling.
 * A new key is saved as soon as it is pressed; there is no Save button.
 */

function editorDialog(page: Page): Locator {
  return page.getByRole('dialog', { name: 'Custom Key Bindings' });
}

/** The key button of an action, e.g. `playback.toggle`. */
function keyButton(page: Page, action: string): Locator {
  return editorDialog(page).locator(`.shortcut-row[data-action="${action}"] .shortcut-combo`);
}

async function openEditor(page: Page): Promise<void> {
  await openCustomKeyBindingsDialog(page);
  await expect(editorDialog(page)).toBeVisible();
}

async function rebind(page: Page, action: string, key: string): Promise<void> {
  await keyButton(page, action).click();
  await expect(keyButton(page, action)).toHaveText('Press key...');
  await page.keyboard.press(key);
}

test.describe('Custom Keybindings', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await page.waitForSelector('#app');
    await waitForTestHelper(page);
    await loadVideoFile(page);
  });

  test('CKB-001: open custom keybindings dialog via header menu', async ({ page }) => {
    await openEditor(page);

    const rows = editorDialog(page).locator('.shortcut-row');
    expect(await rows.count()).toBeGreaterThan(0);
    await expect(keyButton(page, 'playback.toggle')).toHaveText('Space');
  });

  test('CKB-002: rebind an action to a new key', async ({ page }) => {
    await openEditor(page);

    await rebind(page, 'playback.toggle', 'Shift+F8');

    await expect(keyButton(page, 'playback.toggle')).toHaveText('Shift+F8');
  });

  test('CKB-003: rebound key executes the correct action', async ({ page }) => {
    await openEditor(page);
    await rebind(page, 'playback.toggle', 'Shift+F8');
    await expect(keyButton(page, 'playback.toggle')).toHaveText('Shift+F8');

    await page.keyboard.press('Escape');
    await expect(editorDialog(page)).toBeHidden();
    expect((await getSessionState(page)).isPlaying).toBe(false);

    await page.keyboard.press('Shift+F8');
    await waitForPlaybackState(page, true);

    await page.keyboard.press('Shift+F8');
    await waitForPlaybackState(page, false);
  });

  test('CKB-004: a key that is taken is given away only after a confirmation', async ({ page }) => {
    await openEditor(page);
    const confirm = page.getByRole('dialog', { name: 'Override shortcut?' });

    // ArrowRight steps forward. Cancel keeps both keys as they were.
    await rebind(page, 'playback.toggle', 'ArrowRight');
    await expect(confirm).toBeVisible();
    await confirm.getByRole('button', { name: 'Cancel' }).click();
    await expect(confirm).toBeHidden();
    await expect(keyButton(page, 'playback.toggle')).toHaveText('Space');

    // Override moves the key.
    const stepKey = await keyButton(page, 'playback.stepForward').textContent();
    await rebind(page, 'playback.toggle', 'ArrowRight');
    await confirm.getByRole('button', { name: 'Override' }).click();
    await expect(keyButton(page, 'playback.toggle')).toHaveText(stepKey!);
    await expect(keyButton(page, 'playback.stepForward')).not.toHaveText(stepKey!);
  });

  test('CKB-005: reset a single binding to its default', async ({ page }) => {
    await openEditor(page);
    await rebind(page, 'playback.toggle', 'Shift+F12');
    await expect(keyButton(page, 'playback.toggle')).toHaveText('Shift+F12');

    await editorDialog(page).locator('.shortcut-row[data-action="playback.toggle"] .shortcut-reset').click();

    await expect(keyButton(page, 'playback.toggle')).toHaveText('Space');
  });

  test('CKB-006: reset all bindings to defaults', async ({ page }) => {
    await openEditor(page);
    const stepKey = await keyButton(page, 'playback.stepForward').textContent();
    await rebind(page, 'playback.toggle', 'Shift+F11');
    await rebind(page, 'playback.stepForward', 'Shift+F10');
    await expect(keyButton(page, 'playback.toggle')).toHaveText('Shift+F11');
    await expect(keyButton(page, 'playback.stepForward')).toHaveText('Shift+F10');

    await editorDialog(page).getByRole('button', { name: 'Reset All' }).click();

    await expect(keyButton(page, 'playback.toggle')).toHaveText('Space');
    await expect(keyButton(page, 'playback.stepForward')).toHaveText(stepKey!);
  });

  test('CKB-007: custom keybindings persist across page reload', async ({ page }) => {
    await openEditor(page);
    await rebind(page, 'playback.toggle', 'Shift+F9');
    await expect(keyButton(page, 'playback.toggle')).toHaveText('Shift+F9');

    await page.reload();
    await page.waitForSelector('#app');
    await waitForTestHelper(page);
    await loadVideoFile(page);

    await openEditor(page);
    await expect(keyButton(page, 'playback.toggle')).toHaveText('Shift+F9');
  });

  test('CKB-008: Escape cancels the rebind, not the dialog', async ({ page }) => {
    await openEditor(page);
    await keyButton(page, 'playback.toggle').click();
    await expect(keyButton(page, 'playback.toggle')).toHaveText('Press key...');

    await page.keyboard.press('Escape');

    await expect(keyButton(page, 'playback.toggle')).toHaveText('Space');
    await expect(editorDialog(page)).toBeVisible();
  });
});
