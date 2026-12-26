import { config } from "zod/v4/core";

/**
 * Next.js runs this in the browser before any other code of the app.
 *
 * Zod compiles its object schemas with `new Function` and first tries whether it may. The page's CSP
 * forbids that (`src/lib/security/csp.ts`), so every page that parsed something in the browser
 * logged a blocked `eval`. Told not to compile, Zod does not try.
 */
config({ jitless: true });
