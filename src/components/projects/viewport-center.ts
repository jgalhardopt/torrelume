/**
 * The canvas viewport's centre, published outside React so `NewProjectButton` can
 * read "where the user is looking right now" without importing anything from
 * `src/components/canvas/**` (owned by another agent right now) and without that module
 * importing anything from here. A future `CanvasView` publishes on pan/zoom with
 * `setViewportCenter`; until it does, `getViewportCenter()` answers `{ x: 0, y: 0 }`, the same
 * origin new projects already start at.
 *
 * Deliberately not a React hook or context: a plain module-level value is enough for "read the
 * latest centre at submit time" and keeps this file importable from a server action's caller
 * without any provider wiring.
 */

export type ViewportCenter = { readonly x: number; readonly y: number };

const DEFAULT_CENTER: ViewportCenter = { x: 0, y: 0 };

let current: ViewportCenter = DEFAULT_CENTER;

/** Called by the canvas whenever the viewport pans or zooms. */
export function setViewportCenter(x: number, y: number): void {
  current = { x, y };
}

/** Called at "new project" submit time — the position a fresh cloud is created at. */
export function getViewportCenter(): ViewportCenter {
  return current;
}
