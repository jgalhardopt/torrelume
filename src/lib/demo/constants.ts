/**
 * The demo's fixed values and limits. Everything in the sandbox is invented: the "keys" below open
 * nothing outside this process, and every address is under example.com, which is reserved.
 */

import names from "./env-names.json";

/** The one signed-in person of the demo. */
export const DEMO_ADMIN_EMAIL = names.fixed.ADMIN_EMAIL;
export const DEMO_OWNER_NAME = "Robin";

/** What the service client sends as its key; the store accepts nothing else. */
export const DEMO_SERVICE_KEY = names.fixed.SUPABASE_SERVICE_ROLE_KEY;

export const VISITOR_COOKIE = "torrelume-demo";
/** Set by the server for a moment when a call was refused; the banner turns it into a toast. */
export const REFUSED_COOKIE = "torrelume-demo-refused";

/** A visitor who does nothing for this long starts again from the seed. */
export const SANDBOX_IDLE_MS = 30 * 60 * 1000;
export const MAX_SANDBOXES = 200;
/** What one visitor may write, measured as JSON. */
export const MAX_SANDBOX_BYTES = 1024 * 1024;
/** What all visitors together may hold; past it the least recently used sandboxes go first. */
export const MAX_TOTAL_BYTES = 48 * 1024 * 1024;
/** One row or message. Longer text is refused before it is stored. */
export const MAX_ROW_BYTES = 64 * 1024;
/** One request's body. */
export const MAX_BODY_BYTES = 256 * 1024;
export const NEW_SANDBOX_LIMIT = { limit: 5, windowMs: 10 * 60 * 1000 } as const;

/** Where the browser's supabase-js calls go in the demo (same origin). */
export const DEMO_API_PATH = "/api/demo/supabase";
