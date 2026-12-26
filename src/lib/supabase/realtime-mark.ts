/**
 * Which Realtime deliveries a server read was asked for *after*.
 *
 * The canvas keeps a change it was delivered and paints it again on top of the next server
 * snapshot, because a read that was already in flight when the change arrived may not hold it
 * (useLiveGraph). That bridge must end at the first read the browser asked for after the
 * delivery: such a read began after the commit, so it holds the change, or something newer.
 * The hook cannot tell which request produced a new snapshot (its own catch-up, an action's
 * revalidate, a navigation, a restore), so every request says it itself:
 *
 *   - each delivery writes a mark into the `torrelume-live-mark` cookie and keeps that number;
 *   - the browser sends the cookie with every request it makes from then on (refresh, Server
 *     Action, navigation), and the home page copies the value it received into the snapshot
 *     (`GraphSnapshot.liveMark`);
 *   - a delivery whose mark is at or below the snapshot's was marked before that request left,
 *     so that read holds it and the change is let go; a higher mark arrived after the request.
 *
 * A mark is always one more than the cookie already holds (or the clock, when that is larger), so
 * marks only grow, across tabs too (they share the cookie), whatever the clock does. Nothing is
 * compared across clocks: browser marks are only compared with browser marks.
 */
export const LIVE_MARK_COOKIE = "torrelume-live-mark";

const MARK = /^\d{1,16}$/;

/** The mark a cookie value carries, or `null` when it is absent or not a positive integer. */
export function parseLiveMark(value: string | null | undefined): number | null {
  if (typeof value !== "string" || !MARK.test(value)) return null;
  const mark = Number(value);
  return Number.isSafeInteger(mark) && mark > 0 ? mark : null;
}

/** Browser only: the mark the cookie holds now (`null` outside a browser or without one). */
export function currentLiveMark(): number | null {
  if (typeof document === "undefined") return null;
  for (const part of document.cookie.split(";")) {
    const separator = part.indexOf("=");
    if (separator === -1) continue;
    if (part.slice(0, separator).trim() === LIVE_MARK_COOKIE) {
      return parseLiveMark(part.slice(separator + 1).trim());
    }
  }
  return null;
}

/**
 * Browser only: stamp one delivery. Returns a mark higher than any request sent before this call
 * carried, written so that every request sent after it carries at least this mark; or `null`
 * when the cookie cannot be kept (cookies blocked, no document), which leaves nothing to compare.
 * A session cookie, readable by the page: it holds no secret, only a number the browser chose.
 */
export function markDelivery(): number | null {
  if (typeof document === "undefined") return null;
  const mark = Math.max(Date.now(), (currentLiveMark() ?? 0) + 1);
  document.cookie = `${LIVE_MARK_COOKIE}=${mark}; path=/; SameSite=Lax`;
  // Another tab may have written a higher mark since; any value at or above ours still holds.
  return (currentLiveMark() ?? 0) >= mark ? mark : null;
}
