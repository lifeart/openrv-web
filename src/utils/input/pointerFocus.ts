/**
 * Remembers which element holds focus only because it was clicked.
 *
 * `:focus-visible` cannot answer that while a key is being handled: Chrome
 * switches it on for the focused element as soon as any key goes down, before
 * the page sees the event. A toolbar button clicked with the mouse would then
 * look keyboard-focused on the very next key press.
 */

let pointerActive = false;
let releaseTimer: ReturnType<typeof setTimeout> | null = null;
let pointerFocused: Element | null = null;
/** Elements that had pointer focus the last time they were focused. */
let pointerReached = new WeakSet<Element>();
let lastKeyNavigates = false;

/** Keys that move focus from one control to another. */
const NAVIGATION_KEYS = new Set(['Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End']);

function cancelRelease(): void {
  if (releaseTimer !== null) {
    clearTimeout(releaseTimer);
    releaseTimer = null;
  }
}

function onPointerDown(e: Event): void {
  cancelRelease();
  pointerActive = true;
  lastKeyNavigates = false;
  // Clicking the element that already has focus fires no focusin.
  const active = document.activeElement;
  if (active && e.target instanceof Node && active !== document.body && active.contains(e.target)) {
    pointerFocused = active;
    pointerReached.add(active);
  }
}

function onKeyDown(e: KeyboardEvent): void {
  lastKeyNavigates = NAVIGATION_KEYS.has(e.key);
}

function onPointerUp(): void {
  // `click` handlers run after this event and may move focus themselves, for
  // example back to the button that opened a menu. That still counts as a click.
  cancelRelease();
  releaseTimer = setTimeout(() => {
    pointerActive = false;
    releaseTimer = null;
  }, 0);
}

function onFocusIn(e: FocusEvent): void {
  const target = e.target instanceof Element ? e.target : null;
  // Closing a panel with Escape hands focus back to the button that opened it.
  // That button counts as clicked if a click is how it was reached before.
  const handedBack = target !== null && !lastKeyNavigates && pointerReached.has(target);
  pointerFocused = pointerActive || handedBack ? target : null;
  if (!target) return;
  if (pointerFocused) pointerReached.add(target);
  else pointerReached.delete(target);
}

/** Start watching how elements get focus. Returns a function that stops it. */
export function trackPointerFocus(): () => void {
  document.addEventListener('pointerdown', onPointerDown, true);
  document.addEventListener('pointerup', onPointerUp, true);
  document.addEventListener('pointercancel', onPointerUp, true);
  document.addEventListener('keydown', onKeyDown, true);
  document.addEventListener('focusin', onFocusIn, true);
  return () => {
    document.removeEventListener('pointerdown', onPointerDown, true);
    document.removeEventListener('pointerup', onPointerUp, true);
    document.removeEventListener('pointercancel', onPointerUp, true);
    document.removeEventListener('keydown', onKeyDown, true);
    document.removeEventListener('focusin', onFocusIn, true);
    cancelRelease();
    pointerActive = false;
    pointerFocused = null;
    pointerReached = new WeakSet();
    lastKeyNavigates = false;
  };
}

/** True when `el` was focused by a click and has kept that focus since. */
export function isPointerFocused(el: Element): boolean {
  return pointerFocused === el && document.activeElement === el;
}
