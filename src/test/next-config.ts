import type { NextConfig } from "next";

/**
 * The root `next.config.ts`, for the tests that check it. Some hosts put a CommonJS file of their
 * own in its place before they build, one without a default export (Hostinger wraps it to add
 * `output: "standalone"`), and `next build` type-checks the tests too: an ordinary import of the
 * default stops the build there. So its shape is stated here, not read from the file.
 */
export async function loadNextConfig(): Promise<NextConfig> {
  const loaded = (await import("../../next.config")) as { default: NextConfig };
  return loaded.default;
}
