/**
 * The canvas viewport survives a reload (docs/03 §3: "Viewport persisted in
 * `localStorage`").
 *
 * One key per viewport class. A single `torrelume.viewport` used to be restored
 * unconditionally, so opening the canvas on a phone after using desktop rendered the desktop
 * pan/zoom: nodes were tiny and unreadable. Phones now read `torrelume.viewport.sm`, everything from
 * `VIEWPORT_MOBILE_MAX_WIDTH + 1` reads `torrelume.viewport.lg`, and a *missing* class key falls
 * through to the readable opening view (`openingCandidates` in `readable-zoom.ts`). The legacy
 * single key is only inherited on the desktop side, exactly so a phone can never pick it up.
 *
 * Everything here is pure and storage-injectable so it can be tested without a browser, and
 * every access is wrapped: `localStorage` throws outright in Safari private mode and in
 * sandboxed iframes, and a canvas that cannot remember its pan is still a working canvas.
 */
import type { Viewport } from "@xyflow/react";

export const VIEWPORT_STORAGE_KEY = "torrelume.viewport";

/** The phone class: the same boundary `canvas.css` uses to hide the minimap and grow handles. */
export const VIEWPORT_MOBILE_MAX_WIDTH = 639;

/** Matches React Flow's own defaults; a stored zoom outside this is treated as corrupt. */
export const MIN_ZOOM = 0.15;
export const MAX_ZOOM = 2.5;

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

/** `unknown` → `Viewport`, or `null` for anything that is not a usable viewport. */
export function parseViewport(raw: string | null | undefined): Viewport | null {
  if (typeof raw !== "string" || raw.length === 0) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  if (typeof parsed !== "object" || parsed === null) return null;
  const { x, y, zoom } = parsed as Record<string, unknown>;

  if (!isFiniteNumber(x) || !isFiniteNumber(y) || !isFiniteNumber(zoom)) return null;
  if (zoom < MIN_ZOOM || zoom > MAX_ZOOM) return null;

  return { x, y, zoom };
}

export type ViewportClass = "sm" | "lg";

/** Which of the two stored viewports a pane `width` belongs to. Pure, so the test states it. */
export function viewportClassForWidth(width: number): ViewportClass {
  return width <= VIEWPORT_MOBILE_MAX_WIDTH ? "sm" : "lg";
}

export function viewportStorageKey(width: number): string {
  return `${VIEWPORT_STORAGE_KEY}.${viewportClassForWidth(width)}`;
}

/** `window.innerWidth` in the browser; jsdom and SSR land in the desktop class. */
function currentWidth(): number {
  if (typeof window === "undefined" || !Number.isFinite(window.innerWidth)) {
    return VIEWPORT_MOBILE_MAX_WIDTH + 1;
  }
  return window.innerWidth;
}

type StorageLike = Pick<Storage, "getItem" | "setItem">;

const browserStorage = (): StorageLike | null => {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
};

/**
 * The viewport to restore for a pane `width`: the class key when it exists, otherwise the
 * legacy global key **only on the desktop side**. A missing value returns `null`, which the
 * canvas answers with its readable opening view.
 */
export function readViewport(
  storage: StorageLike | null = browserStorage(),
  width: number = currentWidth(),
): Viewport | null {
  if (storage === null) return null;
  try {
    const key = viewportStorageKey(width);
    const stored = parseViewport(storage.getItem(key));
    if (stored !== null) return stored;
    if (viewportClassForWidth(width) === "lg") {
      const legacy = parseViewport(storage.getItem(VIEWPORT_STORAGE_KEY));
      if (legacy !== null) {
        // Carry the older desktop viewport forward, so the fix does not reset it once.
        try {
          storage.setItem(key, JSON.stringify(legacy));
        } catch {
          // Blocked/quota — the read still answers; the next pan retries the write.
        }
      }
      return legacy;
    }
    return null;
  } catch {
    return null;
  }
}

export function writeViewport(
  viewport: Viewport,
  storage: StorageLike | null = browserStorage(),
  width: number = currentWidth(),
): void {
  if (storage === null) return;
  try {
    storage.setItem(
      viewportStorageKey(width),
      JSON.stringify({ x: viewport.x, y: viewport.y, zoom: viewport.zoom }),
    );
  } catch {
    // Quota exceeded or storage blocked — the viewport is a convenience, never a failure.
  }
}

export type Debounced<A extends readonly unknown[]> = ((...args: A) => void) & {
  readonly cancel: () => void;
  readonly flush: () => void;
};

/**
 * Trailing-edge debounce. Used for the viewport write (one per pan, not one per frame) and
 * for the `updateProjectPosition` action.
 */
export function debounce<A extends readonly unknown[]>(
  fn: (...args: A) => void,
  waitMs: number,
): Debounced<A> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending: A | undefined;

  const run = (): void => {
    timer = undefined;
    const args = pending;
    pending = undefined;
    if (args !== undefined) fn(...args);
  };

  const debounced = (...args: A): void => {
    pending = args;
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(run, waitMs);
  };

  return Object.assign(debounced, {
    cancel: (): void => {
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
      pending = undefined;
    },
    flush: (): void => {
      if (timer === undefined) return;
      clearTimeout(timer);
      run();
    },
  });
}
