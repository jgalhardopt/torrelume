"use client";

/**
 * One clock for the whole canvas.
 *
 * The deadline chip on a cloud is relative ("3d 4h"), so it needs a `now`. Reading
 * `Date.now()` inside the node would make the server and client renders disagree, and one
 * interval per cloud would mean 30 timers for 30 clouds.
 *
 * Instead there is a single module-level ticker consumed through `useSyncExternalStore`:
 * the server snapshot is `0` ("no clock yet"), so SSR draws no chip and hydration matches;
 * subscribing starts the timer and React immediately re-reads the real time. `CanvasView`
 * subscribes once and publishes the value on a context, which also lets tests pin the time.
 */
import { createContext, useContext, useSyncExternalStore } from "react";

/** Epoch milliseconds, or `null` before the canvas has mounted in the browser. */
export const CanvasClockContext = createContext<number | null>(null);

export const useCanvasClock = (): number | null => useContext(CanvasClockContext);

/** How often the deadline chips re-read the clock. Minute resolution is all they show. */
export const CLOCK_INTERVAL_MS = 60_000;

let currentTime = 0;
let timer: ReturnType<typeof setInterval> | undefined;
const listeners = new Set<() => void>();

const tick = (): void => {
  currentTime = Date.now();
  for (const listener of listeners) listener();
};

export function subscribeToClock(listener: () => void): () => void {
  listeners.add(listener);
  if (timer === undefined) {
    // No notification here: `useSyncExternalStore` re-reads the snapshot right after it
    // subscribes, so setting the value is enough and avoids a render-phase notify.
    currentTime = Date.now();
    timer = setInterval(tick, CLOCK_INTERVAL_MS);
  }

  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
  };
}

export const getClockSnapshot = (): number => currentTime;

/** `0` means "the canvas has not mounted yet"; consumers render no countdown for it. */
export const getClockServerSnapshot = (): number => 0;

/** The shared minute tick, as `null` until the browser has it. */
export function useCanvasClockSource(): number | null {
  const now = useSyncExternalStore(subscribeToClock, getClockSnapshot, getClockServerSnapshot);
  return now === 0 ? null : now;
}
