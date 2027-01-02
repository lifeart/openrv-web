import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isKeyboardFocused, KeyboardManager } from './KeyboardManager';
import { isPointerFocused, trackPointerFocus } from './pointerFocus';

// What Chrome does for any focused element, a clicked one included, once a key
// goes down.
function matchFocusVisible(el: Element): void {
  const matches = el.matches.bind(el);
  vi.spyOn(el, 'matches').mockImplementation((selector: string) => selector === ':focus-visible' || matches(selector));
}

function addButton(): HTMLButtonElement {
  const button = document.createElement('button');
  matchFocusVisible(button);
  document.body.appendChild(button);
  return button;
}

function click(button: HTMLElement, onClick?: () => void): void {
  button.dispatchEvent(new Event('pointerdown', { bubbles: true }));
  button.focus();
  button.dispatchEvent(new Event('pointerup', { bubbles: true }));
  onClick?.();
}

function press(key: string): void {
  (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
}

describe('pointerFocus', () => {
  let stop: () => void;

  beforeEach(() => {
    vi.useFakeTimers();
    stop = trackPointerFocus();
  });

  afterEach(() => {
    stop();
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  it('PTRF-001: a clicked button is pointer-focused although it matches :focus-visible', () => {
    const button = addButton();
    click(button);
    expect(isPointerFocused(button)).toBe(true);
    expect(isKeyboardFocused(button)).toBe(false);
  });

  it('PTRF-002: focus moved without a click is keyboard focus', () => {
    const [first, second] = [addButton(), addButton()];
    click(first);
    vi.runAllTimers();
    press('Tab');
    second.focus();
    expect(isPointerFocused(second)).toBe(false);
    expect(isKeyboardFocused(second)).toBe(true);
    first.focus();
    expect(isKeyboardFocused(first)).toBe(true);
  });

  it('PTRF-003: a click on the button that already has keyboard focus counts', () => {
    const button = addButton();
    const icon = button.appendChild(document.createElement('span'));
    button.focus();
    expect(isKeyboardFocused(button)).toBe(true);
    icon.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(isKeyboardFocused(button)).toBe(false);
  });

  it('PTRF-004: focus that a click handler moves still comes from the click', () => {
    const [item, trigger] = [addButton(), addButton()];
    click(item, () => trigger.focus());
    expect(isPointerFocused(trigger)).toBe(true);
  });

  it('PTRF-006: a clicked button that gets focus back from Escape still counts as clicked', () => {
    const [trigger, item] = [addButton(), addButton()];
    click(trigger, () => item.focus());
    vi.runAllTimers();
    press('Escape');
    trigger.focus();
    expect(isPointerFocused(trigger)).toBe(true);
    expect(isKeyboardFocused(trigger)).toBe(false);
  });

  it('PTRF-007: a button reached with Tab keeps keyboard focus when Escape returns to it', () => {
    const [trigger, item] = [addButton(), addButton()];
    click(trigger);
    vi.runAllTimers();
    press('Tab');
    item.focus();
    press('Tab');
    trigger.focus();
    press('Enter');
    item.focus();
    press('Escape');
    trigger.focus();
    expect(isKeyboardFocused(trigger)).toBe(true);
  });

  it('PTRF-005: stops watching', () => {
    const button = addButton();
    stop();
    click(button);
    expect(isPointerFocused(button)).toBe(false);
  });
});

describe('KeyboardManager after a mouse click', () => {
  it('PTRF-010: arrows and Space reach the shortcuts, not the clicked button', () => {
    const manager = new KeyboardManager();
    const step = vi.fn();
    const play = vi.fn();
    manager.register({ code: 'ArrowRight' }, step);
    manager.register({ code: 'Space' }, play);
    manager.attach();

    const button = addButton();
    click(button);
    for (const [code, key] of [
      ['ArrowRight', 'ArrowRight'],
      ['Space', ' '],
    ]) {
      button.dispatchEvent(new KeyboardEvent('keydown', { code, key, bubbles: true, cancelable: true }));
    }
    expect(step).toHaveBeenCalledTimes(1);
    expect(play).toHaveBeenCalledTimes(1);

    manager.detach();
    document.body.innerHTML = '';
  });
});
