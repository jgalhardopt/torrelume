import type { NextConfig } from "next";
import { assertDemoEnvironment, DEMO_ENV } from "./src/lib/demo/env";
import { closedApiRewrite } from "./src/lib/demo/routes";
import { buildCsp } from "./src/lib/security/csp";

// `output: standalone` is only for the Docker fallback image.
// `next start` does not work with standalone output, so only the Dockerfile opts in.
const standalone = process.env.NEXT_OUTPUT_STANDALONE === "1";

const isDev = process.env.NODE_ENV === "development";

/** The public demo (`npm run demo`): invented data in memory, no outside service. */
const isDemo = process.env.NEXT_PUBLIC_DEMO_MODE === "1";
if (isDemo) assertDemoEnvironment(process.env);

/**
 * Content-Security-Policy (docs/00 §6). Built in `src/lib/security/csp.ts`: the
 * Supabase origin follows `NEXT_PUBLIC_SUPABASE_URL` (the self-hosted gateway on the server,
 * ADR-0020), and a hosted `*.supabase.co` project keeps the original header byte for byte.
 */
const csp = buildCsp({
  isDev,
  // The demo's browser code only talks to its own origin.
  supabaseUrl: isDemo ? undefined : process.env.NEXT_PUBLIC_SUPABASE_URL,
});

/**
 * Nothing in torrelume uses these; deny them rather than inherit the defaults, except the
 * microphone, for this origin only: `microphone=()` denies the microphone to the page, which
 * the Web Speech API behind the dictation button needs (expected to fail with "not-allowed";
 * not reproduced in a browser yet).
 */
const permissionsPolicy = [
  "accelerometer=()",
  "autoplay=()",
  "camera=()",
  "display-capture=()",
  "geolocation=()",
  "gyroscope=()",
  "magnetometer=()",
  "microphone=(self)",
  "payment=()",
  "usb=()",
].join(", ");

const nextConfig: NextConfig = {
  // The demo build lives beside a real one (`scripts/demo.mjs`), never over it.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  ...(standalone ? { output: "standalone" as const } : {}),
  // `next dev` would add its agent rules to AGENTS.md, a file this repository keeps by hand.
  agentRules: false,
  reactStrictMode: true,
  // `X-Powered-By: Next.js` tells an attacker the framework and nothing useful to us.
  poweredByHeader: false,
  // ADR-0024 — the mail libraries open raw TCP/TLS sockets and load their own
  // charset tables and logger (pino, already external by Next's default list); they run only in
  // Node route handlers and Server Actions, so they are required from node_modules at runtime
  // instead of being bundled. Standalone output (the Docker image) still copies them: Next traces
  // external packages into `.next/standalone/node_modules`.
  serverExternalPackages: ["imapflow", "nodemailer"],

  // Always written into the bundles. Next inlines a NEXT_PUBLIC_* variable only when the build has
  // it; without this, a build made without the demo flag would read it at run time on the server,
  // and a variable could turn a production install into a demo with everybody signed in.
  env: {
    NEXT_PUBLIC_DEMO_MODE: isDemo ? "1" : "0",
    ...(isDemo
      ? {
          NEXT_PUBLIC_SUPABASE_URL: DEMO_ENV.NEXT_PUBLIC_SUPABASE_URL,
          NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: DEMO_ENV.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
        }
      : {}),
  },

  experimental: {
    // The other half of `agentRules` above.
    agentUpgrade: false,
    // The proxy keeps a copy of every page request's body, 10 MB of it by default, before anybody is
    // signed in. The largest one the app reads is a Server Action's, and Next stops those at 1 MB.
    proxyClientMaxBodySize: "2mb",
  },

  async rewrites() {
    return { beforeFiles: isDemo ? [closedApiRewrite] : [], afterFiles: [], fallback: [] };
  },

  async headers() {
    return [
      {
        // Every response, including the API routes.
        source: "/:path*",
        headers: [
          { key: "Content-Security-Policy", value: csp },
          // Harmless over http. `includeSubDomains` and `preload` would bind every other name on the
          // installer's domain for two years, so they stay a choice for the reverse proxy.
          { key: "Strict-Transport-Security", value: "max-age=31536000" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: permissionsPolicy },
        ],
      },
      {
        // docs/00 §6: the guest token is the whole credential and it lives in the
        // path, so `/share` must never leak a `Referer` and must never be indexed.
        // Matched after the global block, so these two keys win.
        source: "/share/:path*",
        headers: [
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
        ],
      },
      {
        source: "/api/share/:path*",
        headers: [
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
        ],
      },
    ];
  },
};

export default nextConfig;
