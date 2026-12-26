/**
 * @vitest-environment node
 *
 * Every scheduled route, as mounted: closed without a usable `CRON_SECRET`, closed for a missing or
 * wrong header, and a clean 200 when nothing but the secret is set up. The database is an empty
 * PostgREST (every table empty, every function answering what its migration answers for no work), so
 * a route that throws or answers 500 because an integration is unset fails here.
 *
 * The routes come from the folders and must match docs/dev/cron-routes.md, the table a scheduler is
 * built from: a new route has to be written there.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ clients: 0, calls: [] as string[] }));

vi.mock("server-only", () => ({}));

vi.mock("@/lib/supabase/service", async () => {
  const { createClient } = await import("@supabase/supabase-js");
  /** What each function answers on an empty database. */
  const RPC: Readonly<Record<string, unknown>> = {
    archive_done_tasks: 0,
    mail_grant_closing_claim: [],
    reconciler_heartbeat: null,
  };
  const fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    state.calls.push(`${init?.method ?? "GET"} ${url.pathname}`);
    const rpc = /^\/rest\/v1\/rpc\/(.+)$/.exec(url.pathname)?.[1];
    if (rpc !== undefined) return Response.json(RPC[rpc] ?? null);
    const single = new Headers(init?.headers).get("accept")?.includes("vnd.pgrst.object") ?? false;
    return single
      ? Response.json(
          {
            code: "PGRST116",
            message: "0 rows",
            details: "The result contains 0 rows",
            hint: null,
          },
          { status: 406 },
        )
      : Response.json([]);
  };
  return {
    createServiceClient: () => {
      state.clients += 1;
      return createClient("http://db.test", "service-role", { global: { fetch } });
    },
  };
});

const API = join(process.cwd(), "src", "app", "api");
const CRON_FOLDERS = readdirSync(join(API, "cron"), { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name);
const ROUTES = [
  ...CRON_FOLDERS.map((name) => `/api/cron/${name}`),
  "/api/internal/torrelume-bot/poll",
];

const SECRET = "0123456789abcdef0123456789abcdef";
/** Everything a scheduled route may read; none of it is set here. */
const INTEGRATIONS = [
  "TELEGRAM_BOT_TOKEN",
  "TELEGRAM_ADMIN_CHAT_ID",
  "TORRELUME_BOT_TOKEN",
  "LLM_ADMIN_URL",
  "LLM_ADMIN_USER",
  "LLM_ADMIN_PASSWORD",
  "ATLAS_API_URL",
  "ATLAS_API_KEY",
  "GEMINI_VOICE_API_KEY",
  "N8N_ERROR_WEBHOOK_URL",
];

type Handler = (request: Request) => Promise<Response>;
const load = async (route: string): Promise<Handler> =>
  ((await import(join(process.cwd(), "src", "app", route, "route.ts"))) as { POST: Handler }).POST;

const call = async (route: string, header: string | null): Promise<Response> =>
  (await load(route))(
    new Request(`http://localhost${route}`, {
      method: "POST",
      headers: header === null ? {} : { "X-Cron-Secret": header },
    }),
  );

let network: ReturnType<typeof vi.fn>;

beforeEach(() => {
  state.clients = 0;
  state.calls = [];
  for (const name of INTEGRATIONS) vi.stubEnv(name, "");
  vi.stubEnv("CRON_SECRET", SECRET);
  network = vi.fn(async () => {
    throw new Error("no network in this test");
  });
  vi.stubGlobal("fetch", network);
  for (const method of ["info", "warn", "error"] as const) {
    vi.spyOn(console, method).mockImplementation(() => undefined);
  }
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe.each(ROUTES)("POST %s", (route) => {
  it.each([
    ["unset", ""],
    ["shorter than 16 characters", "short-secret"],
  ])(
    "answers 500 and does nothing when CRON_SECRET is %s, even to its own value",
    async (_, env) => {
      vi.stubEnv("CRON_SECRET", env);
      expect((await call(route, env === "" ? null : env)).status).toBe(500);
      expect((await call(route, "undefined")).status).toBe(500);
      expect(state.clients).toBe(0);
    },
  );

  it("answers 401 without the header or with a wrong one, and builds no client", async () => {
    for (const header of [null, "wrong", SECRET.slice(0, -1), `${SECRET}0`]) {
      expect((await call(route, header)).status).toBe(401);
    }
    expect(state.clients).toBe(0);
    expect(network).not.toHaveBeenCalled();
  });

  it("answers 200 on an empty install with no integration set up", async () => {
    const response = await call(route, SECRET);
    const body = (await response.json()) as Record<string, unknown>;
    expect({ status: response.status, body }).toMatchObject({ status: 200 });
    expect(body).not.toHaveProperty("error");
    expect(body.failed ?? 0).toBe(0);
    expect(network).not.toHaveBeenCalled();
  });
});

describe("docs/dev/cron-routes.md", () => {
  const file = join(process.cwd(), "docs", "dev", "cron-routes.md");
  it.skipIf(!existsSync(file))("lists exactly the routes that exist, all with the header", () => {
    const rows = [
      ...readFileSync(file, "utf8").matchAll(/^\| `(\/api\/[^`]+)` \| (\w+) \| `([^`]+)` \|/gm),
    ];
    expect(rows.map((row) => row[1]).sort()).toEqual([...ROUTES].sort());
    for (const [, , method, header] of rows) {
      expect([method, header]).toEqual(["POST", "X-Cron-Secret"]);
    }
  });
});
