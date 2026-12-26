import { DEMO_API_PATH, MAX_BODY_BYTES } from "@/lib/demo/constants";
import { DEMO_MODE, DEMO_SUPABASE_URL } from "@/lib/demo/flag";
import { readCappedBody } from "@/lib/security/read-body";

/**
 * The browser's supabase-js in a demo build: the same sandbox as the server's (`demoFetch`), on this
 * origin (`src/lib/supabase/client.ts`). A 404 in every other build.
 *
 * The visitor comes from the HttpOnly cookie, never from the request's own text, so nobody can ask
 * for somebody else's sandbox. Other sites' pages are turned away: the cookie is SameSite=Lax, and
 * this checks what the browser says about where the call came from.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const FORWARDED = ["accept", "authorization", "content-type", "prefer", "range"];

const refuse = (status: number): Response =>
  Response.json({ code: "DEMO", message: "Not available" }, { status });

async function handle(request: Request): Promise<Response> {
  if (!DEMO_MODE) return new Response(null, { status: 404 });
  const site = request.headers.get("sec-fetch-site");
  if (site !== null && site !== "same-origin" && site !== "none") return refuse(403);

  const url = new URL(request.url);
  const headers = new Headers();
  for (const name of FORWARDED) {
    const value = request.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  const reads = request.method === "GET" || request.method === "HEAD";
  // Counted while it is read: a chunked body declares no length.
  const body = reads ? "" : await readCappedBody(request, MAX_BODY_BYTES);
  if (body === "too_large") return refuse(413);
  const { demoFetch } = await import("@/lib/demo/store/fetch");
  const response = await demoFetch(
    `${DEMO_SUPABASE_URL}${url.pathname.slice(DEMO_API_PATH.length)}${url.search}`,
    // "unreadable" is an upload: no feature that takes one is in the demo, and the store says so.
    { method: request.method, headers, ...(reads || body === "" ? {} : { body }) },
  );
  response.headers.set("cache-control", "no-store");
  return response;
}

export { handle as DELETE, handle as GET, handle as HEAD, handle as PATCH, handle as POST };
