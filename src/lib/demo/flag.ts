/**
 * Demo mode: the app runs on an in-process sandbox with invented data and no outside service.
 *
 * `NEXT_PUBLIC_DEMO_MODE=1` is inlined by `next build`, so it is a property of the build: a
 * production image cannot be turned into a demo by a run-time variable, and the demo image cannot
 * be pointed at real data (`src/instrumentation.ts` refuses to start if it finds any).
 */
export const DEMO_MODE: boolean = process.env.NEXT_PUBLIC_DEMO_MODE === "1";

/** The only Supabase origin the demo build knows. It is never dialled: `.invalid` cannot resolve. */
export const DEMO_SUPABASE_URL = "https://demo.invalid";
