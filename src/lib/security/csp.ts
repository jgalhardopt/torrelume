/**
 * Content-Security-Policy builder (docs/00 §6; ADR-0020 H2 for the home host).
 *
 * Imported by `next.config.ts`, so it must stay dependency-free and side-effect-free.
 *
 * The Supabase origin in `connect-src` and `img-src` is exactly `NEXT_PUBLIC_SUPABASE_URL`'s, with
 * its websocket twin, and nothing else (see `supabaseSources`).
 *
 * Trade-offs, deliberately taken:
 *  - `script-src 'unsafe-inline'`: the App Router streams hydration data and the route bootstrap
 *    as inline `<script>` tags; a nonce would force every page out of the static/ISR path.
 *    torrelume never calls `dangerouslySetInnerHTML`. The one place third-party HTML appears is the
 *    Correio message view (ADR-0024 D3): sanitised on the server and shown only in an
 *    `<iframe sandbox srcdoc>` without `allow-scripts`, which runs no script whatever this says.
 *  - no `frame-src`: frames fall back to `default-src 'self'`, and a `srcdoc` frame is not a fetch,
 *    so `frame-src` would not apply to it anyway. The srcdoc document inherits this whole policy,
 *    which is why mail images reach it only as `data:` URLs (ADR-0024 D3.4/D3.5).
 *  - `style-src 'unsafe-inline'`: `@xyflow/react` writes inline `style` attributes and
 *    `next/font` injects an inline `<style>` block.
 *  - fonts are committed and served by `next/font/local`; `data:` stays for Next's inline
 *    font fallback.
 *  - dev only: the HMR client uses `eval` and a ws:// socket on localhost.
 *
 * ADR-0029 D3 ("Ligar ao Atlas"): `connect-src` also allows
 * `wss://generativelanguage.googleapis.com`, and nothing else: the call view holds the Gemini Live
 * socket with a one-use ephemeral token the server minted (docs/02 §11). This amends ADR-0025 D2
 * ("the browser only talks to torrelume's own origin") for that one host.
 */

/** The Gemini Live socket's host (ADR-0029 D3). */
export const GEMINI_LIVE_WSS = "wss://generativelanguage.googleapis.com";

export type CspOptions = {
  /** `NODE_ENV === "development"`. */
  isDev: boolean;
  /** `NEXT_PUBLIC_SUPABASE_URL` as seen at build time; may be empty. */
  supabaseUrl?: string | undefined;
};

/**
 * The http(s) and ws(s) sources for the Supabase project the build talks to: exactly its origin.
 * A wildcard (`https://*.supabase.co`) would let an injected script send data to an attacker's own
 * project. No URL, or not a URL: no source at all (`null`).
 */
export function supabaseSources(
  supabaseUrl: string | undefined,
): { http: string; ws: string } | null {
  let url: URL;
  try {
    url = new URL((supabaseUrl ?? "").trim());
  } catch {
    return null;
  }
  if (url.protocol === "https:") return { http: url.origin, ws: `wss://${url.host}` };
  // The local Supabase CLI and a plain-http Docker Compose install.
  if (url.protocol === "http:") return { http: url.origin, ws: `ws://${url.host}` };
  return null;
}

export function buildCsp({ isDev, supabaseUrl }: CspOptions): string {
  const supabase = supabaseSources(supabaseUrl);
  return [
    "default-src 'self'",
    `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
    `connect-src 'self'${supabase ? ` ${supabase.http} ${supabase.ws}` : ""} ${GEMINI_LIVE_WSS}${isDev ? " ws://localhost:* ws://127.0.0.1:*" : ""}`,
    // Covers and task media come from Supabase Storage (signed URLs).
    `img-src 'self' data: blob:${supabase ? ` ${supabase.http}` : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self' data:",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join("; ");
}
