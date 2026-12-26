/** @vitest-environment node */
import { createHmac } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { isSignedTicket } from "@/app/auth/callback/ticket";
import { readSettings } from "../../../scripts/admin-code.mjs";
import {
  apiKey,
  cloudAuthSettings,
  mergeEnv,
  monitorUrl,
  parseArgs,
  parseEnv,
  printSignIn,
  provision,
  settingsFile,
  signInLink,
  siteAddress,
  stackSecrets,
  supabase,
} from "../../../scripts/setup.mjs";

const SERVICE_KEY = "service-role-key-for-the-test";
const EMAIL = "owner@example.com";

let folder: string;
let printed: string[];
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "setup-"));
  printed = [];
  vi.spyOn(console, "log").mockImplementation((line = "") => void printed.push(String(line)));
});
afterEach(() => {
  rmSync(folder, { recursive: true });
  vi.mocked(console.log).mockRestore();
  vi.unstubAllEnvs();
});

describe("the settings file", () => {
  it("reads quotes, comments and export lines", () => {
    expect(
      parseEnv("A=1\n# B=2\nC='x # y'\nexport D=\"q\"\nE=v # note\nF=\nG=a#b\n H = z \nnonsense"),
    ).toEqual({ A: "1", C: "x # y", D: "q", E: "v", F: "", G: "a#b", H: "z" });
  });

  it("fills empty names in place, adds new ones at the end and never touches a value", () => {
    const before = "# note\nA=\nB=keep\n\n# C=example\n";
    const { text, added } = mergeEnv(before, { A: "1", B: "2", C: "3", D: "two words", E: "" });
    expect(text).toBe("# note\nA=1\nB=keep\n\n# C=example\nC=3\nD='two words'\n");
    expect(added).toEqual(["A", "C", "D"]);
    expect(mergeEnv(text, { A: "9", B: "9", C: "9", D: "9" })).toEqual({ text, added: [] });
  });

  it("refuses a value it could not read back", () => {
    expect(() => mergeEnv("", { A: "x\nB=1" })).toThrow(/one line/);
    expect(() => mergeEnv("", { A: "it's here" })).toThrow(/apostrophe/);
  });

  it("starts from .env.example, is readable by its owner only, and a dry run writes nothing", () => {
    const file = join(folder, ".env.local");
    settingsFile(file, true).add({ ADMIN_EMAIL: EMAIL });
    expect(() => statSync(file)).toThrow();

    settingsFile(file, false).add({ ADMIN_EMAIL: EMAIL });
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const text = readFileSync(file, "utf8");
    expect(text).toContain("# ---- Required");
    expect(text.match(/^ADMIN_EMAIL=.*$/gm)).toEqual([`ADMIN_EMAIL=${EMAIL}`]);
  });

  it("reads for admin:code as Next.js does: environment, .env.local, .env", () => {
    writeFileSync(join(folder, ".env"), "ADMIN_EMAIL=a@example.com\nINSTALL_TARGET=compose\n");
    writeFileSync(join(folder, ".env.local"), "ADMIN_EMAIL=b@example.com\nCRON_SECRET=\n");
    expect(readSettings(folder, {})).toEqual({
      ADMIN_EMAIL: "b@example.com",
      INSTALL_TARGET: "compose",
    });
    expect(readSettings(folder, { ADMIN_EMAIL: "c@example.com" }).ADMIN_EMAIL).toBe(
      "c@example.com",
    );
  });
});

describe("generated keys", () => {
  it("makes API keys that JWT_SECRET verifies and that name their role", () => {
    const secrets = stackSecrets({});
    for (const [name, role] of [
      ["NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "anon"],
      ["SUPABASE_SERVICE_ROLE_KEY", "service_role"],
    ] as const) {
      const [head = "", body = "", signature] = (secrets[name] ?? "").split(".");
      expect(JSON.parse(Buffer.from(body, "base64url").toString())).toMatchObject({ role });
      expect(signature).toBe(
        createHmac("sha256", secrets.JWT_SECRET ?? "")
          .update(`${head}.${body}`)
          .digest("base64url"),
      );
    }
    // Realtime needs exactly 16 characters; the password goes into URLs.
    expect(secrets.REALTIME_DB_ENC_KEY).toHaveLength(16);
    expect(secrets.POSTGRES_PASSWORD).toMatch(/^[0-9a-f]{48}$/);
    expect(stackSecrets({}).JWT_SECRET).not.toBe(secrets.JWT_SECRET);
  });

  it("signs with a JWT_SECRET that is there, and refuses keys without one", () => {
    const now = Date.UTC(2026, 0, 1);
    vi.setSystemTime(now);
    expect(stackSecrets({ JWT_SECRET: "kept" }).SUPABASE_SERVICE_ROLE_KEY).toBe(
      apiKey("service_role", "kept", now),
    );
    vi.useRealTimers();
    expect(() => stackSecrets({ SUPABASE_SERVICE_ROLE_KEY: "from the cloud" })).toThrow(
      /JWT_SECRET/,
    );
  });
});

describe("arguments and addresses", () => {
  it("knows its options", () => {
    expect(parseArgs(["compose", "--url", "https://a.example", "--https", "--dry-run"])).toEqual({
      target: "compose",
      options: { url: "https://a.example", https: true, dryRun: true },
    });
    expect(() => parseArgs(["cloud", "--force"])).toThrow(/Unknown option/);
    expect(() => parseArgs(["cloud", "--email"])).toThrow(/needs a value/);
    expect(() => parseArgs(["cloud", "--email", "--yes"])).toThrow(/needs a value/);
    expect(() => parseArgs(["cloud", "local"])).toThrow(/One target/);
  });

  it("takes an origin only", () => {
    expect(siteAddress("https://App.example.com/")).toBe("https://app.example.com");
    for (const bad of [
      "app.example.com",
      "ftp://a.example",
      "https://a.example/x",
      "https://u@a.example",
    ]) {
      expect(() => siteAddress(bad), bad).toThrow();
    }
  });

  it("gives the database an address only when it can reach it", () => {
    expect(monitorUrl("https://app.example.com")).toBe(
      "https://app.example.com/api/jarvis/monitor",
    );
    for (const own of [
      "http://localhost:3000",
      "http://127.0.0.1",
      "http://192.168.1.10:3000",
      "http://[::1]:3000",
    ]) {
      expect(monitorUrl(own), own).toBeNull();
    }
  });
});

/** A Supabase project with just enough behaviour for `provision`. */
function project({
  users = [] as { id: string; email: string; confirmed: boolean; role?: string }[],
} = {}) {
  const state = {
    users: [...users],
    agents: [] as { slug: string; name: string }[],
    webhook: null as Record<string, unknown> | null,
    buckets: ["mail-outbox", "project-covers", "task-media"].map((id) => ({ id, public: false })),
    calls: [] as string[],
    down: 0,
  };
  const reply = (status: number, body: unknown) =>
    new Response(body === null ? null : JSON.stringify(body), { status });
  const fetcher = (async (input: string, init: RequestInit) => {
    const url = new URL(input);
    const method = init.method ?? "GET";
    const body = init.body === undefined ? {} : JSON.parse(String(init.body));
    state.calls.push(`${method} ${url.pathname}`);
    expect(new Headers(init.headers).get("apikey")).toBe(SERVICE_KEY);
    if (state.down > 0) {
      state.down -= 1;
      return reply(503, { code: "PGRST002", message: "starting" });
    }
    const id = url.pathname.split("/").at(-1);
    if (url.pathname === "/auth/v1/admin/users") {
      if (state.users.some((user) => user.email === body.email)) {
        return reply(422, { error_code: "email_exists", msg: "exists" });
      }
      const user = { id: `new-${state.users.length}`, email: body.email, confirmed: true };
      state.users.push(user);
      return reply(200, { id: user.id });
    }
    if (url.pathname.startsWith("/auth/v1/admin/users/")) {
      if (method === "DELETE") state.users = state.users.filter((user) => user.id !== id);
      return reply(200, {});
    }
    if (url.pathname === "/auth/v1/admin/generate_link") {
      const user = state.users.find((candidate) => candidate.email === body.email);
      if (user === undefined) throw new Error("asked for a code for an unknown address");
      return reply(200, {
        id: user.id,
        email_confirmed_at: user.confirmed ? "2026-01-01" : null,
        email_otp: "12345678",
        hashed_token: "f00d",
      });
    }
    if (url.pathname === "/rest/v1/rpc/promote_admin") {
      const user = state.users.find((candidate) => candidate.id === body.user_id);
      if (user?.confirmed) user.role = "admin";
      return reply(user?.confirmed ? 204 : 403, null);
    }
    if (url.pathname === "/rest/v1/profiles") {
      const by = (name: string) => url.searchParams.get(name)?.replace("eq.", "");
      const found = state.users.filter(
        (user) =>
          (by("id") === undefined || user.id === by("id")) &&
          (by("email") === undefined || user.email === by("email")) &&
          (by("role") === undefined || user.role === by("role")),
      );
      return reply(
        200,
        found.map((user) => ({ id: user.id, role: user.role ?? "viewer" })),
      );
    }
    if (url.pathname === "/rest/v1/agents") {
      if (method === "POST") {
        for (const row of body)
          if (!state.agents.some((a) => a.slug === row.slug)) state.agents.push(row);
        return reply(201, null);
      }
      return reply(200, state.agents);
    }
    if (url.pathname === "/rest/v1/rpc/set_atlas_webhook") {
      state.webhook = body;
      return reply(200, { secret_set: true, monitor_url: body.p_monitor_url });
    }
    if (url.pathname === "/storage/v1/bucket") return reply(200, state.buckets);
    return reply(404, { message: `unexpected ${url.pathname}` });
  }) as unknown as typeof fetch;
  const api = supabase("https://project.example.com", SERVICE_KEY, {
    fetcher,
    sleep: async () => {},
  });
  return { state, api };
}

const INPUT = {
  email: EMAIL,
  ownerName: "Alex",
  webhookSecret: "0123456789abcdef",
  monitor: "https://app.example.com/api/jarvis/monitor",
};

describe("provision", () => {
  it("makes the admin, the two agent rows and the webhook settings, and can run again", async () => {
    const { state, api } = project();
    await provision(api, INPUT);
    expect(state.users).toMatchObject([{ email: EMAIL, role: "admin" }]);
    expect(state.agents).toMatchObject([
      { slug: "owner", name: "Alex", kind: "human" },
      { slug: "atlas", name: "Atlas", kind: "ai" },
    ]);
    expect(state.webhook).toEqual({ p_secret: INPUT.webhookSecret, p_monitor_url: INPUT.monitor });

    state.calls.length = 0;
    await provision(api, { ...INPUT, ownerName: "Somebody else" });
    expect(state.users).toHaveLength(1);
    expect(state.agents[0]?.name).toBe("Alex");
    expect(state.calls.some((call) => /^(PUT|DELETE)/.test(call))).toBe(false);
  });

  it("does not hand the install to whoever registered the address first", async () => {
    const { state, api } = project({ users: [{ id: "squatter", email: EMAIL, confirmed: false }] });
    await provision(api, INPUT);
    expect(state.calls).toContain("DELETE /auth/v1/admin/users/squatter");
    expect(state.users.map((user) => user.id)).not.toContain("squatter");
    expect(state.users).toMatchObject([{ role: "admin", confirmed: true }]);
  });

  it("replaces the password of an account that was there before", async () => {
    const { state, api } = project({ users: [{ id: "old", email: EMAIL, confirmed: true }] });
    await provision(api, INPUT);
    expect(state.calls).toContain("PUT /auth/v1/admin/users/old");
    expect(state.users).toMatchObject([{ id: "old", role: "admin" }]);
  });

  it("waits for a stack that is still starting", async () => {
    const { state, api } = project();
    state.down = 5;
    await provision(api, INPUT);
    expect(state.users).toMatchObject([{ role: "admin" }]);
  });

  it("leaves the webhook alone when the database cannot reach the app", async () => {
    const { state, api } = project();
    await provision(api, { ...INPUT, monitor: null });
    expect(state.webhook).toBeNull();
    expect(printed.join("\n")).toContain("public address");
  });

  it("stops at a missing or a public bucket", async () => {
    const { state, api } = project();
    state.buckets.pop();
    await expect(provision(api, INPUT)).rejects.toThrow(/task-media/);
    state.buckets.push({ id: "task-media", public: true });
    await expect(provision(api, INPUT)).rejects.toThrow(/must not be public/);
  });
});

describe("the auth settings of a cloud project", () => {
  const values = {
    NEXT_PUBLIC_SUPABASE_URL: "https://abcdefghijklmnopqrst.supabase.co",
    NEXT_PUBLIC_SITE_URL: "https://app.example.com",
  };
  const settings = (disable_signup: boolean) =>
    supabase("https://project.example.com", SERVICE_KEY, {
      fetcher: (async () =>
        new Response(JSON.stringify({ disable_signup }))) as unknown as typeof fetch,
    });

  it("stops while anybody can create an account, and says where to close that", async () => {
    vi.stubEnv("SUPABASE_ACCESS_TOKEN", "");
    await expect(cloudAuthSettings(settings(false), values, {})).rejects.toThrow(
      /dashboard\/project\/abcdefghijklmnopqrst\/auth/,
    );
    // Unknown, so the app keeps to the stricter limits.
    expect(await cloudAuthSettings(settings(true), values, {})).toEqual({});
    expect(printed.join("\n")).toContain("Not checked");
  });

  it("sets them with an access token", async () => {
    vi.stubEnv("SUPABASE_ACCESS_TOKEN", "token");
    const fetcher = vi.fn(async (_url: string, _init: RequestInit) => new Response("{}"));
    const found = await cloudAuthSettings(
      settings(true),
      values,
      {},
      { fetcher: fetcher as unknown as typeof fetch },
    );
    expect(found).toEqual({ codeLength: "8" });
    const [url, init] = fetcher.mock.calls[0] ?? [];
    expect(url).toBe("https://api.supabase.com/v1/projects/abcdefghijklmnopqrst/config/auth");
    expect(JSON.parse(String(init?.body))).toMatchObject({
      disable_signup: true,
      mailer_otp_length: 8,
      mailer_otp_exp: 600,
      mailer_templates_magic_link_content: expect.stringContaining("{{ .Token }}"),
    });
    expect(printed.join("\n")).not.toContain("Not checked");
  });
});

describe("the sign-in link", () => {
  it("is one the callback route accepts without limits", () => {
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", SERVICE_KEY);
    const link = new URL(signInLink("https://app.example.com", "f00d", SERVICE_KEY));
    expect(link.pathname).toBe("/auth/callback");
    expect(link.searchParams.get("type")).toBe("magiclink");
    expect(isSignedTicket("f00d", link.searchParams.get("sig"))).toBe(true);
  });

  it("is printed with the code, for the admin only", async () => {
    const { api } = project({
      users: [
        { id: "a", email: EMAIL, confirmed: true, role: "admin" },
        { id: "b", email: "other@example.com", confirmed: true },
      ],
    });
    const site = "https://app.example.com";
    await printSignIn(api, { email: EMAIL, site, serviceRoleKey: SERVICE_KEY });
    expect(printed.join("\n")).toContain(`${site}/auth/callback?token_hash=f00d`);
    expect(printed.join("\n")).toContain("12345678");

    // Asking the auth server for a link would create an account for an unknown address.
    for (const email of ["other@example.com", "nobody@example.com"]) {
      await expect(printSignIn(api, { email, site, serviceRoleKey: SERVICE_KEY })).rejects.toThrow(
        /not the admin/,
      );
    }
  });
});
