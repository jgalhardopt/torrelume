import { DEMO_MODE } from "@/lib/demo/flag";
import { isDemoPerson, SEE_AS_COOKIE } from "@/lib/demo/see-as";
import { sessionCookieOptions } from "@/lib/supabase/cookies";

/**
 * "See as" in a demo build: remembers which of the four invented colleagues the visitor wants to look
 * through, or forgets it. A 404 in every other build.
 *
 * Nobody signs in and nothing is protected by this: the visitor is the owner of their own sandbox, and
 * the choice only changes what the store answers (`src/lib/demo/store/rules.ts`). Other sites' pages
 * are turned away all the same, so no link can change what somebody is looking at.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const DAY_SECONDS = 24 * 60 * 60;

export async function POST(request: Request): Promise<Response> {
  if (!DEMO_MODE) return new Response(null, { status: 404 });
  const site = request.headers.get("sec-fetch-site");
  if (site !== null && site !== "same-origin" && site !== "none") {
    return new Response(null, { status: 403 });
  }
  const { person } = (await request.json().catch(() => ({}))) as { person?: unknown };
  if (person !== null && !isDemoPerson(person)) return new Response(null, { status: 400 });

  const { cookies } = await import("next/headers");
  const jar = await cookies();
  if (person === null) jar.delete(SEE_AS_COOKIE);
  else {
    jar.set(SEE_AS_COOKIE, person, {
      ...sessionCookieOptions(),
      httpOnly: true,
      maxAge: DAY_SECONDS,
    });
  }
  return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
}
