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

function cancelRelease(): void {
  if (releaseTimer !== null) {
    clearTimeout(releaseTimer);
    releaseTimer = null;
  }
}

function onPointerDown(e: Event): void {
  cancelRelease();
  pointerActive = true;
  // Clicking the element that already has focus fires no focusin.
  const active = document.activeElement;
  if (active && e.target instanceof Node && active !== document.body && active.contains(e.target)) {
    pointerFocused = active;
  }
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
  pointerFocused = pointerActive && e.target instanceof Element ? e.target : null;
}

/** Start watching how elements get focus. Returns a function that stops it. */
export function trackPointerFocus(): () => void {
  document.addEventListener('pointerdown', onPointerDown, true);
  document.addEventListener('pointerup', onPointerUp, true);
  document.addEventListener('pointercancel', onPointerUp, true);
  document.addEventListener('focusin', onFocusIn, true);
  return () => {
    document.removeEventListener('pointerdown', onPointerDown, true);
    document.removeEventListener('pointerup', onPointerUp, true);
    document.removeEventListener('pointercancel', onPointerUp, true);
    document.removeEventListener('focusin', onFocusIn, true);
    cancelRelease();
    pointerActive = false;
    pointerFocused = null;
  };
}

/** True when `el` was focused by a click and has kept that focus since. */
export function isPointerFocused(el: Element): boolean {
  return pointerFocused === el && document.activeElement === el;
}
