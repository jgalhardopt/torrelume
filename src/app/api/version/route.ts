import { NextResponse } from "next/server";

import { BUILD_ID } from "@/lib/build-id";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * `GET /api/version` — the build the server is running, for the "new version" prompt. No auth,
 * no database: route handlers skip the proxy (see its matcher), and the answer is a constant.
 * An empty `build` means the feature is off on this deployment.
 */
export function GET(): NextResponse {
  return NextResponse.json({ build: BUILD_ID }, { headers: { "Cache-Control": "no-store" } });
}
