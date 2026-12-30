/**
 * Which `/api/*` routes a demo build answers. The proxy does not run for `/api`, so `next.config.ts`
 * sends every other path to `/api/demo/closed` (404) before Next looks for a route.
 *
 * Imported by `next.config.ts`: no path alias, nothing from Next.
 */

/** Paths under `/api/`, as regular expressions over the whole rest of the path. */
export const OPEN_API: readonly string[] = [
  "atlas/chat",
  "atlas/runs/[^/]+/(?:approval|stop)",
  "atlas/sessions(?:/[^/]+(?:/messages)?)?",
  "demo/as",
  "demo/supabase/.+",
  "health",
  "log",
  "mail/(?:attachment|draft|send|unread)",
  "version",
];

/**
 * The rest, by folder: machine callers, schedulers, guests and voice. `routes.test.ts` fails on a
 * route that is in neither list, so a new one is a decision.
 */
export const CLOSED_API: readonly string[] = [
  "agent",
  "atlas/call",
  "cron",
  "demo/closed",
  "hooks",
  "internal",
  "jarvis",
  "mcp",
  "share",
  "webhooks",
];

const OPEN = new RegExp(`^/api/(?:${OPEN_API.join("|")})$`);
export const isOpenApi = (pathname: string): boolean => OPEN.test(pathname);

/** Everything under `/api/` that is not open, in the syntax of a Next rewrite. */
export const closedApiRewrite = {
  source: `/api/:path((?!(?:${OPEN_API.join("|")})$).*)`,
  destination: "/api/demo/closed",
};
