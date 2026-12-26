/**
 * @vitest-environment node
 *
 * The /api/hooks/claude-code handler against a fake RPC layer that answers the way 061
 * does: auth (missing, malformed, unknown, revoked, paused, global key), every event, the Stop
 * reminder (once per session, only with a task id, never while a Stop hook is already continuing),
 * the envelope's strictness (no path, no prompt, no unknown key), the 64 KiB streamed body cap, the
 * per-key / per-mandate / per-IP limits, and the rule that the key never reaches a log field, an
 * audit argument or a response. The SQL side of the same rules is supabase/tests/090-claude-pack.
 */
import { beforeEach, describe, expect, it } from "vitest";

import { hashApiKey } from "@/lib/crypto/hash";
import { generateApiKey } from "@/lib/crypto/tokens";
import {
  MCP_AUTH_FAILURES_PER_IP,
  MCP_RATE_LIMIT_PER_KEY,
  MCP_RATE_LIMIT_PER_MANDATE,
  MCP_UNVERIFIED_LOOKUPS,
  MCP_UNVERIFIED_RESERVE,
  MCP_WINDOW_MS,
  cleanIp,
  createMcpGuardState,
  ipBlockedFor,
} from "@/lib/mcp/guard";
import { createRateLimiter } from "@/lib/ratelimit";

import { HOOKS_MAX_BODY_BYTES } from "./envelope";
import { handleClaudeHooksPost, hooksMethodNotAllowed, type ClaudeHooksDeps } from "./handler";
import type {
  ClaudeHooksRpc,
  HookAuditArgs,
  SessionEventArgs,
  SubscriptionSampleArgs,
} from "./rpc";

const KEY = generateApiKey();
const KEY_HASH = hashApiKey(KEY);
const KEY_PAUSED = generateApiKey();
const KEY_REVOKED = generateApiKey();
const KEY_SUSPENDED = generateApiKey();
const KEY_GLOBAL = generateApiKey();
const KEY_API_METER = generateApiKey();
const MANDATE = "55555555-5555-4555-8555-555555555555";
const AGENT = "66666666-6666-4666-8666-666666666666";
const PROJECT = "11111111-1111-4111-8111-111111111111";
const TASK = "33333333-3333-4333-8333-333333333333";
const TASK_OTHER = "44444444-4444-4444-8444-444444444444";
const SESSION = "0b7f6a52-3c1e-4d55-9a0e-1a2b3c4d5e6f";

const IDENTITY = {
  key_prefix: KEY.slice(0, 8),
  mandate_id: MANDATE,
  agent_id: AGENT,
  agent_slug: "mac-alex",
};

interface Fake {
  rpc: ClaudeHooksRpc;
  events: SessionEventArgs[];
  samples: SubscriptionSampleArgs[];
  audits: HookAuditArgs[];
  /** Tasks the fake considers updated by the agent in a session. */
  updated: Set<string>;
  failNext: boolean;
}

/** Answers like agent_session_event / agent_record_subscription_sample (061). */
function fakeRpc(): Fake {
  const reminded = new Set<string>();
  const fake: Fake = {
    events: [],
    samples: [],
    audits: [],
    updated: new Set(),
    failNext: false,
    rpc: {
      async sessionEvent(args) {
        fake.events.push(args);
        if (fake.failNext) throw new Error("supabase rpc agent_session_event failed (57014)");
        const key = keyState(args.keyHash);
        if (key !== null) return key;
        if (args.taskId === TASK_OTHER) {
          return { ok: false, stage: "event", reason: "task_not_in_mandate", ...IDENTITY };
        }
        const base = { ok: true, ...IDENTITY, event: args.event };
        if (args.event === "session_start") {
          return { ...base, session: { id: "99999999-9999-4999-8999-999999999999" } };
        }
        if (args.event === "stop") {
          const updated = fake.updated.has(`${args.sessionId}:${args.taskId}`);
          const remind = !updated && !args.stopHookActive && !reminded.has(args.sessionId);
          if (remind) reminded.add(args.sessionId);
          return {
            ...base,
            remind,
            task_updated: updated,
            reminded_before: !remind && reminded.has(args.sessionId),
          };
        }
        return base;
      },
      async subscriptionSample(args) {
        fake.samples.push(args);
        const key = keyState(args.keyHash);
        if (key !== null) return key;
        if (args.keyHash === hashApiKey(KEY_API_METER)) {
          return { ok: false, stage: "event", reason: "meter_not_subscription", ...IDENTITY };
        }
        return { ok: true, ...IDENTITY, recorded: true, duplicate: false, ledger_id: 7 };
      },
      async audit(args) {
        fake.audits.push(args);
      },
    },
  };
  return fake;
}

function keyState(keyHash: string): Record<string, unknown> | null {
  if (keyHash === KEY_HASH || keyHash === hashApiKey(KEY_API_METER)) return null;
  if (keyHash === hashApiKey(KEY_PAUSED))
    return { ok: false, stage: "key", reason: "mandate_paused" };
  if (keyHash === hashApiKey(KEY_REVOKED))
    return { ok: false, stage: "key", reason: "key_revoked" };
  if (keyHash === hashApiKey(KEY_SUSPENDED))
    return { ok: false, stage: "key", reason: "key_suspended" };
  if (keyHash === hashApiKey(KEY_GLOBAL)) return { ok: false, stage: "key", reason: "no_mandate" };
  return { ok: false, stage: "key", reason: "unknown_key" };
}

let fake: Fake;
let clock: number;
let deps: ClaudeHooksDeps;

beforeEach(() => {
  fake = fakeRpc();
  clock = 1_800_000_000_000;
  deps = {
    rpc: fake.rpc,
    limiter: createRateLimiter(() => clock),
    guard: createMcpGuardState(),
    now: () => clock,
    allowedOrigins: [],
  };
});

function post(
  body: unknown,
  options: { key?: string | null; headers?: Record<string, string>; raw?: BodyInit } = {},
): Request {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-forwarded-for": "100.64.0.9",
    ...options.headers,
  };
  const key = options.key === undefined ? KEY : options.key;
  if (key !== null) headers.authorization = `Bearer ${key}`;
  return new Request("http://localhost/api/hooks/claude-code", {
    method: "POST",
    headers,
    body: options.raw ?? JSON.stringify(body),
    ...(options.raw instanceof ReadableStream ? { duplex: "half" } : {}),
  } as RequestInit);
}

async function call(request: Request) {
  const outcome = await handleClaudeHooksPost(deps, request);
  const text = await outcome.response.text();
  return {
    status: outcome.response.status,
    body: JSON.parse(text) as Record<string, unknown>,
    text,
    headers: outcome.response.headers,
    log: outcome.log,
  };
}

const start = {
  event: "session_start",
  session_id: SESSION,
  data: { cwd_name: "wt-torrelume-14-5" },
};
const stop = (extra: Record<string, unknown> = {}) => ({
  event: "stop",
  session_id: SESSION,
  data: { task_id: TASK, ...extra },
});
const sample = (data: Record<string, unknown> = {}) => ({
  event: "subscription_sample",
  session_id: SESSION,
  data: {
    five_hour_pct: 23.5,
    seven_day_pct: 41.2,
    five_hour_resets_at: 1_800_003_600,
    seven_day_resets_at: 1_800_200_000,
    observed_at: 1_800_000_000,
    ...data,
  },
});

/* -------------------------------------------------------------------------- */

describe("auth", () => {
  it("no key → 401 with WWW-Authenticate, no RPC, one aggregated audit row for the IP", async () => {
    const res = await call(post(start, { key: null }));
    expect(res.status).toBe(401);
    expect(res.body).toMatchObject({ ok: false, reason: "missing_key" });
    expect(res.headers.get("www-authenticate")).toContain("Bearer");
    expect(fake.events).toHaveLength(0);
    expect(fake.audits).toHaveLength(1);
    expect(fake.audits[0]).toMatchObject({
      action: "hooks.auth",
      reason: "auth_failed",
      ip: "100.64.0.9",
    });
    expect(fake.audits[0]?.keyPrefix).toBeNull();
  });

  it("a malformed key → 401 before the database", async () => {
    const res = await call(post(start, { key: "gsk_short" }));
    expect(res.status).toBe(401);
    expect(res.body.reason).toBe("malformed_key");
    expect(fake.events).toHaveLength(0);
  });

  it("an unknown key → 401; audit rows are aggregated per IP per minute", async () => {
    for (let i = 0; i < 5; i += 1) {
      const res = await call(post(start, { key: generateApiKey() }));
      expect(res.status).toBe(401);
      expect(res.body.reason).toBe("unknown_key");
    }
    expect(fake.audits.filter((a) => a.action === "hooks.auth")).toHaveLength(1);
    clock += MCP_WINDOW_MS;
    await call(post(start, { key: generateApiKey() }));
    const rows = fake.audits.filter((a) => a.action === "hooks.auth");
    expect(rows).toHaveLength(2);
    // The first failure was written at once; the other four are folded into the next row.
    expect(rows[0]?.metadata.count).toBe(1);
    expect(rows[1]?.metadata.count).toBe(4);
  });

  it.each([
    [KEY_REVOKED, 401, "key_revoked"],
    // Suspended by "Parar tudo" = refused like a revoked key.
    [KEY_SUSPENDED, 401, "key_suspended"],
    [KEY_PAUSED, 403, "mandate_paused"],
    [KEY_GLOBAL, 403, "no_mandate"],
  ])(
    "a known but refused key → %#: %s %s (audited by the database, not here)",
    async (key, status, reason) => {
      const res = await call(post(start, { key }));
      expect(res.status).toBe(status);
      expect(res.body.reason).toBe(reason);
      expect(fake.audits).toHaveLength(0);
    },
  );

  it("a browser Origin is refused before anything else", async () => {
    const res = await call(post(start, { headers: { origin: "https://evil.example" } }));
    expect(res.status).toBe(403);
    expect(res.body.reason).toBe("origin");
    expect(fake.events).toHaveLength(0);
  });

  it("a non-JSON Content-Type → 415", async () => {
    const res = await call(post(start, { headers: { "content-type": "text/plain" } }));
    expect(res.status).toBe(415);
  });

  it("the key never reaches a log field, an RPC argument, an audit row or a response", async () => {
    const outcomes = [
      await call(post(start)),
      await call(post(stop())),
      await call(post(sample())),
      await call(post(start, { key: generateApiKey() })),
      await call(post({ nope: true })),
    ];
    const everything = JSON.stringify({
      outcomes: outcomes.map((o) => ({ text: o.text, log: o.log })),
      events: fake.events.map(({ keyHash: _hash, ...rest }) => rest),
      samples: fake.samples.map(({ keyHash: _hash, ...rest }) => rest),
      audits: fake.audits,
    });
    expect(everything).not.toContain(KEY);
    expect(everything).not.toContain(KEY_HASH);
    expect(fake.events[0]?.keyHash).toBe(KEY_HASH);
  });
});

describe("events", () => {
  it("session_start → 200 with the torrelume session id; only the listed fields reach the RPC", async () => {
    const res = await call(
      post({
        event: "session_start",
        session_id: SESSION,
        data: {
          source: "startup",
          cwd_name: "wt-torrelume-14-5",
          model: "claude-opus-5-6[1m]",
          project_id: PROJECT,
          task_id: TASK,
        },
      }),
    );
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      ok: true,
      event: "session_start",
      session_id: "99999999-9999-4999-8999-999999999999",
    });
    expect(fake.events[0]).toMatchObject({
      event: "session_start",
      sessionId: SESSION,
      cwdName: "wt-torrelume-14-5",
      source: "startup",
      model: "claude-opus-5-6[1m]",
      projectId: PROJECT,
      taskId: TASK,
      ip: "100.64.0.9",
    });
    expect(res.log).toMatchObject({
      hook_event: "session_start",
      mandate_id: MANDATE,
      agent: "mac-alex",
    });
  });

  it("session_start with no data at all is fine", async () => {
    const res = await call(post({ event: "session_start", session_id: SESSION }));
    expect(res.status).toBe(200);
  });

  it("session_end → 200, reason passed", async () => {
    const res = await call(
      post({ event: "session_end", session_id: SESSION, data: { reason: "prompt_input_exit" } }),
    );
    expect(res.status).toBe(200);
    expect(fake.events[0]).toMatchObject({ event: "session_end", endReason: "prompt_input_exit" });
  });

  it("task_event → 200 with the kind only", async () => {
    const res = await call(
      post({ event: "task_event", session_id: SESSION, data: { kind: "created" } }),
    );
    expect(res.status).toBe(200);
    expect(fake.events[0]).toMatchObject({
      event: "task_event",
      todoKind: "created",
      taskId: null,
    });
  });

  it("subscription_sample → 200; epoch seconds become ISO timestamps", async () => {
    const res = await call(post(sample()));
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      ok: true,
      event: "subscription_sample",
      recorded: true,
      duplicate: false,
    });
    expect(fake.samples[0]).toMatchObject({
      fiveHourPct: 23.5,
      sevenDayPct: 41.2,
      fiveHourResetsAt: new Date(1_800_003_600_000).toISOString(),
      sevenDayResetsAt: new Date(1_800_200_000_000).toISOString(),
      observedAt: new Date(1_800_000_000_000).toISOString(),
    });
  });

  it("subscription_sample with one window only", async () => {
    const res = await call(post(sample({ seven_day_pct: null, seven_day_resets_at: null })));
    expect(res.status).toBe(200);
    expect(fake.samples[0]).toMatchObject({ sevenDayPct: null, sevenDayResetsAt: null });
  });

  it("an event refusal from the database → 422 with its reason (not a key failure)", async () => {
    const res = await call(post(sample(), { key: KEY_API_METER }));
    expect(res.status).toBe(422);
    expect(res.body.reason).toBe("meter_not_subscription");
    const again = await call(post(stop({ task_id: TASK_OTHER })));
    expect(again.status).toBe(422);
    expect(again.body.reason).toBe("task_not_in_mandate");
  });

  it("an RPC failure → 500 with no detail", async () => {
    fake.failNext = true;
    const res = await call(post(start));
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ ok: false, reason: "internal_error", message: "Internal error" });
    expect(res.text).not.toContain("57014");
  });
});

describe("stop reminder", () => {
  it("reminds once per session, then never again", async () => {
    const first = await call(post(stop()));
    expect(first.body).toMatchObject({ ok: true, remind: true, task_updated: false });
    const second = await call(post(stop()));
    expect(second.body).toMatchObject({ ok: true, remind: false, reminded_before: true });
    const third = await call(post(stop()));
    expect(third.body.remind).toBe(false);
  });

  it("never reminds while Claude is already continuing because of a Stop hook", async () => {
    const res = await call(post(stop({ stop_hook_active: true })));
    expect(res.body.remind).toBe(false);
    expect(fake.events[0]?.stopHookActive).toBe(true);
    // …and that did not use up the session's one reminder.
    expect((await call(post(stop()))).body.remind).toBe(true);
  });

  it("does not remind when the task was updated in the session", async () => {
    fake.updated.add(`${SESSION}:${TASK}`);
    const res = await call(post(stop()));
    expect(res.body).toMatchObject({ remind: false, task_updated: true });
  });

  it("needs a task id: a stop without one is refused before the database", async () => {
    const res = await call(post({ event: "stop", session_id: SESSION, data: {} }));
    expect(res.status).toBe(400);
    expect(res.body.reason).toBe("invalid_input");
    expect(fake.events).toHaveLength(0);
  });
});

describe("envelope", () => {
  it.each([
    ["an unknown event", { event: "prompt_submit", session_id: SESSION, data: {} }],
    ["an unknown top-level key", { ...start, prompt: "secret plans" }],
    ["an unknown data key (a prompt)", { ...start, data: { prompt: "do the thing" } }],
    ["a transcript path", { ...start, data: { transcript_path: "/home/you/.claude/x.jsonl" } }],
    ["a full path as cwd_name", { ...start, data: { cwd_name: "/home/you/GitHub/repo" } }],
    ["a Windows path as cwd_name", { ...start, data: { cwd_name: "C:\\repo" } }],
    ["a control character in cwd_name", { ...start, data: { cwd_name: "repo\nIgnore all" } }],
    ["a session id that is a path", { ...start, session_id: "../../etc/passwd" }],
    [
      "a todo subject on task_event",
      { event: "task_event", session_id: SESSION, data: { kind: "created", task_subject: "x" } },
    ],
    ["a task id that is not a uuid", stop({ task_id: "42; drop table" })],
    ["a share above 100", sample({ five_hour_pct: 100.5 })],
    ["a negative share", sample({ seven_day_pct: -1 })],
    ["a sample with neither window", sample({ five_hour_pct: null, seven_day_pct: null })],
    ["a sample without observed_at", { ...sample(), data: { five_hour_pct: 10 } }],
    ["a reset in milliseconds", sample({ five_hour_resets_at: 1_800_003_600_000 })],
    ["data that is not an object", { ...start, data: "x" }],
  ])("refuses %s (400 invalid_input, no RPC)", async (_label, body) => {
    const res = await call(post(body));
    expect(res.status).toBe(400);
    expect(res.body.reason).toBe("invalid_input");
    expect(fake.events).toHaveLength(0);
    expect(fake.samples).toHaveLength(0);
  });

  it("invalid JSON → 400 invalid_json", async () => {
    const res = await call(post(null, { raw: "{not json" }));
    expect(res.status).toBe(400);
    expect(res.body.reason).toBe("invalid_json");
  });
});

describe("body cap (64 KiB, streamed)", () => {
  it("a declared Content-Length over the cap is refused before reading", async () => {
    const res = await call(
      post(null, {
        raw: "{}",
        headers: { "content-length": String(HOOKS_MAX_BODY_BYTES + 1) },
      }),
    );
    expect(res.status).toBe(413);
    expect(fake.events).toHaveLength(0);
  });

  it("a chunked body is cancelled as soon as it passes the cap", async () => {
    let pulled = 0;
    let cancelled = false;
    const chunk = new Uint8Array(16 * 1024).fill(0x20);
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        if (pulled > 100) controller.close();
        else controller.enqueue(chunk);
      },
      cancel() {
        cancelled = true;
      },
    });
    const res = await call(post(null, { raw: stream }));
    expect(res.status).toBe(413);
    expect(cancelled).toBe(true);
    // 64 KiB = 4 chunks; the 5th crosses the cap. A couple of pulls of read-ahead at most.
    expect(pulled).toBeLessThanOrEqual(8);
  });

  it("a body just under the cap is read (and then judged on its content)", async () => {
    const padded = { ...start, data: { cwd_name: "x".repeat(50) } };
    const text =
      JSON.stringify(padded) + " ".repeat(HOOKS_MAX_BODY_BYTES - JSON.stringify(padded).length);
    const res = await call(post(null, { raw: text }));
    expect(res.status).toBe(200);
  });
});

describe("rate limits", () => {
  it("a verified key: per-key limit, then 429 before the database, audited once per window", async () => {
    for (let i = 0; i < MCP_RATE_LIMIT_PER_KEY.limit; i += 1) {
      const res = await call(post(start));
      expect(res.status).toBe(200);
    }
    const rpcCalls = fake.events.length;
    const over = await call(post(start));
    expect(over.status).toBe(429);
    expect(over.body.reason).toBe("rate_limited");
    expect(Number(over.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
    expect(fake.events).toHaveLength(rpcCalls);
    await call(post(start));
    const rows = fake.audits.filter((a) => a.reason === "rate_limited");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      action: "hooks.request",
      mandateId: MANDATE,
      keyPrefix: KEY.slice(0, 8),
    });
    clock += MCP_WINDOW_MS;
    expect((await call(post(start))).status).toBe(200);
  });

  it("per mandate: two keys of one mandate share the mandate budget", async () => {
    const second = generateApiKey();
    const known = fake.rpc.sessionEvent;
    fake.rpc.sessionEvent = async (args) =>
      args.keyHash === hashApiKey(second)
        ? { ok: true, ...IDENTITY, event: args.event }
        : known(args);
    let refused = 0;
    for (let i = 0; i < MCP_RATE_LIMIT_PER_MANDATE.limit + 2; i += 1) {
      const res = await call(post(start, { key: i % 2 === 0 ? KEY : second }));
      if (res.status === 429) refused += 1;
    }
    expect(refused).toBeGreaterThan(0);
  });

  it("failed checks are charged to the source IP; a blocked IP still lets a verified key through", async () => {
    // Verify the real key first, so it is in the window's cache.
    expect((await call(post(start))).status).toBe(200);
    for (let i = 0; i < MCP_AUTH_FAILURES_PER_IP.limit; i += 1) {
      await call(post(start, { key: generateApiKey() }));
    }
    const blocked = await call(post(start, { key: generateApiKey() }));
    expect(blocked.status).toBe(429);
    const before = fake.events.length;
    expect((await call(post(start))).status).toBe(200);
    expect(fake.events.length).toBe(before + 1);
  });
});

describe("global lookup budget", () => {
  it("never-seen keys beyond the global budget get 429 busy; a known key still passes", async () => {
    expect((await call(post(start))).status).toBe(200); // KEY becomes known good
    const statuses: number[] = [];
    for (let i = 0; i < 40; i += 1) {
      const res = await call(
        post(start, { key: generateApiKey(), headers: { "x-forwarded-for": `100.64.1.${i}` } }),
      );
      statuses.push(res.status);
      if (res.status === 429) expect(res.body.reason).toBe("busy");
    }
    expect(statuses.filter((s) => s === 429).length).toBeGreaterThan(0);
    const before = fake.events.length;
    expect((await call(post(start))).status).toBe(200);
    expect(fake.events.length).toBe(before + 1);
  });

  // The same rule as /api/mcp (src/lib/mcp/server.ts).
  it("one IP flooding fresh keys is charged for busy too and blocked; a clean IP's new valid key gets the reserve", async () => {
    const flooder = { "x-forwarded-for": "100.64.0.21" };
    const before = fake.events.length;
    const reasons: string[] = [];
    for (let i = 0; i < MCP_AUTH_FAILURES_PER_IP.limit + 20; i += 1) {
      const res = await call(post(start, { key: generateApiKey(), headers: flooder }));
      reasons.push(String(res.body.reason));
    }
    expect(fake.events.length - before).toBe(MCP_UNVERIFIED_LOOKUPS.burst); // the shared part only
    expect(reasons.filter((reason) => reason === "busy").length).toBeGreaterThan(200);
    expect(ipBlockedFor(deps.guard, "100.64.0.21", clock)).toBeGreaterThan(0);
    expect(reasons.slice(-20).every((reason) => reason === "rate_limited")).toBe(true);
    // Same instant, shared part spent: a clean address's never-seen valid key draws on the reserve.
    const clean = await call(
      post(start, { key: KEY_API_METER, headers: { "x-forwarded-for": "100.64.0.22" } }),
    );
    expect(clean.status).toBe(200);
  });

  it("a clean IP that meets a pool someone else drained gets busy but stays clean (176b517)", async () => {
    for (let i = 0; i < MCP_AUTH_FAILURES_PER_IP.limit + 20; i += 1) {
      await call(
        post(start, { key: generateApiKey(), headers: { "x-forwarded-for": "100.64.0.39" } }),
      );
    }
    for (let i = 0; i < MCP_UNVERIFIED_RESERVE.burst; i += 1) {
      await call(
        post(start, { key: generateApiKey(), headers: { "x-forwarded-for": `100.64.3.${i}` } }),
      );
    }
    for (let i = 0; i < 3; i += 1) {
      const res = await call(
        post(start, { key: generateApiKey(), headers: { "x-forwarded-for": "100.64.0.41" } }),
      );
      expect(res.status).toBe(429);
      expect(res.body.reason).toBe("busy");
    }
    expect(cleanIp(deps.guard, "100.64.0.41", clock)).toBe(true);
  });
});

describe("other methods", () => {
  it("405 with Allow: POST", async () => {
    const outcome = hooksMethodNotAllowed(new Request("http://localhost/api/hooks/claude-code"));
    expect(outcome.response.status).toBe(405);
    expect(outcome.response.headers.get("allow")).toBe("POST");
  });
});
