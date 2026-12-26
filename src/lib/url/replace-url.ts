/**
 * Rewrite the address bar without asking the server for anything.
 *
 * The control room keeps view state (`?view=`, `?q=`, `?project=`, filters, sort) in the URL, so a
 * reload or a shared link restores it. `router.replace()` writes the URL too, but on a dynamic page
 * it also fetches a fresh RSC payload: the proxy re-verifies the session, `getAdminUser()` and
 * `getGraph()` run again (about thirteen backend calls), and the whole snapshot is replaced by a
 * new identity, which re-renders the canvas and the list. Every one of those params is read on the
 * client only (`page.tsx` takes no `searchParams`), so none of that work changes what is on screen.
 *
 * `window.history.replaceState` is integrated with the Next.js router (since 14.1): `usePathname`
 * and `useSearchParams` update, the back stack keeps its entry, and nothing is fetched.
 *
 * Use `router.replace` / `router.refresh` only when the server data must be re-read.
 */
export function replaceUrl(url: string): void {
  if (typeof window === "undefined") return;
  // `null`, not `window.history.state`: Next's patched `replaceState` copies its own bookkeeping
  // (`__NA`, the router tree) into a fresh state object, and skips telling the router about the new
  // URL when it is handed an entry that already carries that bookkeeping.
  window.history.replaceState(null, "", url);
}

/** `/` plus the query string, or just `/` when it is empty. */
export function homeUrl(query: string): string {
  return query.length === 0 ? "/" : `/?${query}`;
}
