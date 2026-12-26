import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { publicOrigin } from "@/lib/supabase/origin";

export const dynamic = "force-dynamic";

/**
 * POST /logout — clears the Supabase session cookies and returns to /login.
 * POST only: a GET would let a third-party image tag log the admin out.
 */
export async function POST(request: NextRequest): Promise<NextResponse> {
  try {
    const supabase = await createClient();
    await supabase.auth.signOut();
  } catch {
    // Already signed out, or Supabase unreachable — the redirect is the point.
  }

  return NextResponse.redirect(new URL("/login", publicOrigin(request)), { status: 303 });
}
