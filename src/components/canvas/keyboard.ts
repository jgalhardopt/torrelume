/**
 * Keyboard handling shared with `CanvasView`.
 *
 * Enter/Space on a *focused node* is promoted to `onNodeClick` so keyboard users can open
 * projects. But the capture listener used to swallow the same keys on any element inside a node,
 * which made the region/board edit buttons keyboard-inoperable — a native control keeps its own
 * keys. Board and tag node roots are `role="button"` divs, so the test is native-tag based: a
 * `role` attribute on the node wrapper must not disqualify it.
 */

const NATIVE_CONTROL_TAGS = new Set(["BUTTON", "A", "INPUT", "TEXTAREA", "SELECT"]);

/**
 * True when the keypress target is a native control *inside* a `.react-flow__node` (an edit
 * button, a link, an input) — its Enter/Space belongs to the control, not to the node. The walk
 * stops at the node wrapper, so the wrapper itself (whatever its `role`) is never a control.
 */
export function keydownCameFromNodeControl(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const wrapper = target.closest<HTMLElement>(".react-flow__node");
  if (wrapper === null) return false;

  let current: HTMLElement | null = target;
  while (current !== null && current !== wrapper) {
    if (NATIVE_CONTROL_TAGS.has(current.tagName) || current.isContentEditable) return true;
    current = current.parentElement;
  }
  return false;
}
