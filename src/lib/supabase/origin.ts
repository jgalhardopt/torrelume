import type { NextRequest } from "next/server";

/**
 * The origin browsers should be redirected to.
 *
 * Behind some reverse proxies `request.nextUrl.origin` is the Node bind address
 * (`https://0.0.0.0:3000`), which gives `Location: https://0.0.0.0:3000/...`
 * and an SSL error page after the magic-link callback. Prefer the
 * configured site URL; otherwise nextUrl. `x-forwarded-host` is deliberately not
 * trusted (host-header injection would turn this into an open redirect).
 */
export const publicOrigin = (request: NextRequest): string => {
  const configured = process.env.NEXT_PUBLIC_SITE_URL;
  if (configured && /^https?:\/\//.test(configured)) return configured.replace(/\/+$/, "");
  return request.nextUrl.origin;
};
