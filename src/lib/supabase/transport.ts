import { DEMO_MODE } from "../demo/flag";

/**
 * How server code reaches Supabase. Three cases:
 *
 *  - normally: the platform `fetch` (returns `undefined`, supabase-js uses its default);
 *  - `SUPABASE_INTERNAL_URL` set (Docker Compose): the browser's public URL is not reachable from
 *    inside the app container, so the origin is swapped on the way out. Cookie names and signed
 *    links keep deriving from `NEXT_PUBLIC_SUPABASE_URL`;
 *  - demo build: the in-process sandbox answers, and nothing leaves the process.
 */
export function supabaseFetch(): typeof fetch | undefined {
  if (DEMO_MODE) {
    return async (input, init) => {
      const { demoFetch } = await import("../demo/store/fetch");
      return demoFetch(input, init);
    };
  }
  const internal = process.env.SUPABASE_INTERNAL_URL;
  const external = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!internal || !external) return undefined;
  const from = new URL(external).origin;
  const to = new URL(internal).origin;
  return (input, init) => {
    const url = typeof input === "string" || input instanceof URL ? String(input) : input.url;
    if (!url.startsWith(`${from}/`)) return fetch(input, init);
    const target = to + url.slice(from.length);
    return input instanceof Request ? fetch(new Request(target, input), init) : fetch(target, init);
  };
}

/** The `global` option for a server-side client; an empty object when nothing is special. */
export function transportOptions(): { global?: { fetch: typeof fetch } } {
  const custom = supabaseFetch();
  return custom === undefined ? {} : { global: { fetch: custom } };
}
