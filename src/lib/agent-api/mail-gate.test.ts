/**
 * @vitest-environment node
 *
 * The PostgREST gate: arguments to the mail-grant functions, and an answer it does not
 * understand is a refusal, never an allow.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

import type { Database } from "@/lib/db/types";

import { createSupabaseMailGate } from "./mail-gate";

function rpcClient(data: unknown, error: { message: string } | null = null) {
  const rpc = vi.fn(async () => ({ data, error }));
  return { client: { rpc } as unknown as SupabaseClient<Database>, rpc };
}

describe("createSupabaseMailGate", () => {
  it("use: passes the key hash, account, action, count, folder and UIDs to mail_grant_use", async () => {
    const answer = {
      ok: true,
      grant_id: "g1",
      scope: "headers",
      expires_at: "2026-12-10T10:30:00Z",
      bodies_left: 20,
      drafts_left: 10,
    };
    const { client, rpc } = rpcClient(answer);
    const result = await createSupabaseMailGate(client).use({
      keyHash: "h".repeat(64),
      accountId: "acc",
      action: "list",
      messages: 2,
      folder: "INBOX",
      uids: [9, 12],
    });
    expect(rpc).toHaveBeenCalledWith("mail_grant_use", {
      p_key_hash: "h".repeat(64),
      p_account_id: "acc",
      p_action: "list",
      p_messages: 2,
      p_folder: "INBOX",
      p_uids: [9, 12],
    });
    expect(result).toEqual({
      ok: true,
      grant_id: "g1",
      scope: "headers",
      expires_at: "2026-12-10T10:30:00Z",
      bodies_left: 20,
    });
  });

  it("use: an answer it does not understand is a refusal", async () => {
    for (const data of [null, { ok: "yes" }, { ok: true }, "ok"]) {
      const { client } = rpcClient(data);
      expect(
        await createSupabaseMailGate(client).use({
          keyHash: "h",
          accountId: "acc",
          action: "body",
          messages: 1,
          folder: null,
          uids: null,
        }),
      ).toEqual({ ok: false, reason: "unexpected_answer" });
    }
  });

  it("use: a database error throws (the route answers a bare 500)", async () => {
    const { client } = rpcClient(null, { message: "boom" });
    await expect(
      createSupabaseMailGate(client).use({
        keyHash: "h",
        accountId: "acc",
        action: "list",
        messages: 0,
        folder: null,
        uids: null,
      }),
    ).rejects.toThrow(/mail_grant_use/);
  });

  it("request: maps a refusal with the waiting request's id", async () => {
    const { client, rpc } = rpcClient({ ok: false, reason: "pending_exists", grant_id: "g9" });
    const result = await createSupabaseMailGate(client).request({
      keyHash: "h",
      accountIds: ["a"],
      scope: "content",
      minutes: 30,
      reason: null,
    });
    expect(rpc).toHaveBeenCalledWith("mail_grant_request", {
      p_key_hash: "h",
      p_account_ids: ["a"],
      p_scope: "content",
      p_minutes: 30,
    });
    expect(result).toEqual({ ok: false, reason: "pending_exists", grant_id: "g9" });
  });
});

/* ------------------------------------------------------------------ the read-only reads -------- */

type Result = { data?: unknown; error?: { message: string } | null; count?: number | null };

/**
 * A PostgREST stand-in: `from(table)` returns a chainable builder that records its filters and
 * resolves (awaited or `.maybeSingle()`) to the next answer queued for that table.
 */
function tableClient(answers: Record<string, Result[]>) {
  const calls: { table: string; filters: unknown[][] }[] = [];
  const from = (table: string) => {
    const call = { table, filters: [] as unknown[][] };
    calls.push(call);
    const next = (): Result => {
      const queue = answers[table] ?? [];
      const answer = queue.shift();
      if (!answer) throw new Error(`no answer queued for ${table}`);
      return { data: null, error: null, count: null, ...answer };
    };
    const builder: Record<string, unknown> = {};
    for (const method of ["select", "eq", "neq", "or", "gt", "contains", "limit", "order"]) {
      builder[method] = (...args: unknown[]) => {
        call.filters.push([method, ...args]);
        return builder;
      };
    }
    builder.maybeSingle = async () => next();
    builder.then = (resolve: (r: Result) => unknown, reject: (e: unknown) => unknown) => {
      try {
        return Promise.resolve(resolve(next()));
      } catch (error) {
        return Promise.resolve(reject(error));
      }
    };
    return builder;
  };
  return { client: { from } as unknown as SupabaseClient<Database>, calls };
}

const KEY_ID = "k1";
const ACC = "acc-1";
const NOW = new Date("2026-12-10T10:00:00.000Z");
const mailKeyRow = {
  scopes: ["agent:read", "mail:read"],
  mandate_id: null,
  revoked_at: null,
  suspended_at: null,
  agent_id: "atlas-agent",
};

describe("isMailKey", () => {
  it("true only for a live global key with mail:read whose agent is the active atlas", async () => {
    const cases: [Result, Result | null, boolean][] = [
      [{ data: mailKeyRow }, { data: { slug: "atlas", active: true } }, true],
      [{ data: mailKeyRow }, { data: { slug: "atlas", active: false } }, false],
      [{ data: mailKeyRow }, { data: { slug: "dev", active: true } }, false],
      [{ data: { ...mailKeyRow, scopes: ["agent:read"] } }, null, false],
      [{ data: { ...mailKeyRow, mandate_id: "m1" } }, null, false],
      [{ data: { ...mailKeyRow, suspended_at: "2026-12-10T09:00:00Z" } }, null, false],
      [{ data: { ...mailKeyRow, revoked_at: "2026-12-10T09:00:00Z" } }, null, false],
      [{ data: null }, null, false],
    ];
    for (const [key, agent, expected] of cases) {
      const { client } = tableClient({ api_keys: [key], agents: agent ? [agent] : [] });
      expect(await createSupabaseMailGate(client).isMailKey(KEY_ID)).toBe(expected);
    }
  });
});

describe("canList", () => {
  const ok = {
    api_keys: () => [{ data: mailKeyRow }],
    agents: () => [{ data: { slug: "atlas", active: true } }],
    mail_agent_accounts: () => [{ data: { account_id: ACC } }],
    mail_grant_uses: () => [{ count: 3 }],
    mail_grants: () => [{ data: [{ id: "g1" }] }],
  };
  const answers = (over: Partial<Record<keyof typeof ok, Result[]>> = {}) =>
    Object.fromEntries(
      Object.entries(ok).map(([table, make]) => [table, over[table as keyof typeof ok] ?? make()]),
    ) as Record<string, Result[]>;

  it("true when the key, the account, the rate and an open window all allow it", async () => {
    const { client, calls } = tableClient(answers());
    expect(await createSupabaseMailGate(client).canList(KEY_ID, ACC, NOW)).toBe(true);
    const uses = calls.find((c) => c.table === "mail_grant_uses")!;
    expect(uses.filters).toContainEqual(["gt", "at", "2026-12-10T09:59:00.000Z"]);
    const grants = calls.find((c) => c.table === "mail_grants")!;
    expect(grants.filters).toEqual(
      expect.arrayContaining([
        ["eq", "api_key_id", KEY_ID],
        ["eq", "status", "open"],
        ["gt", "expires_at", NOW.toISOString()],
        ["contains", "account_ids", [ACC]],
        // A digest run's window never lets Atlas list.
        ["neq", "decided_via", "schedule"],
      ]),
    );
  });

  it("false when any one of them does not", async () => {
    for (const over of [
      { agents: [{ data: { slug: "dev", active: true } }] },
      { mail_agent_accounts: [{ data: null }] },
      { mail_grant_uses: [{ count: 10 }] },
      { mail_grants: [{ data: [] }] },
    ]) {
      const { client } = tableClient(answers(over));
      expect(
        await createSupabaseMailGate(client).canList(KEY_ID, ACC, NOW),
        JSON.stringify(over),
      ).toBe(false);
    }
  });

  it("a database error throws (never a silent allow)", async () => {
    const { client } = tableClient(answers({ mail_grants: [{ error: { message: "boom" } }] }));
    await expect(createSupabaseMailGate(client).canList(KEY_ID, ACC, NOW)).rejects.toThrow(
      /mail_grants/,
    );
  });
});

describe("status", () => {
  it("compares PostgREST timestamps (+00:00) as instants and reports a lapsed request as refused", async () => {
    const grant = (over: Record<string, unknown>) => ({
      id: "g",
      account_ids: [ACC],
      scope: "headers",
      status: "open",
      minutes: 30,
      opened_by: "owner",
      opened_at: "2026-12-10T09:50:00+00:00",
      expires_at: "2026-12-10T10:20:00+00:00",
      pending_until: "2026-12-10T09:55:00+00:00",
      closed_reason: null,
      requested_at: "2026-12-10T09:40:00+00:00",
      decided_at: "2026-12-10T09:50:00+00:00",
      bodies_read: 4,
      ...over,
    });
    const { client, calls } = tableClient({
      mail_agent_accounts: [
        {
          data: [
            {
              account_id: "b",
              mail_accounts: { id: "b", label: "B", email: "b@x", sort_order: 2 },
            },
            {
              account_id: "a",
              mail_accounts: { id: "a", label: "A", email: "a@x", sort_order: 1 },
            },
          ],
        },
      ],
      mail_grants: [
        {
          data: [
            // Atlas's latest request, 15 minutes gone: lapsed.
            grant({
              id: "p",
              status: "pending",
              opened_by: "atlas",
              opened_at: null,
              expires_at: null,
              decided_at: null,
              pending_until: "2026-12-10T09:59:59+00:00",
            }),
            grant({ id: "open" }),
            // A digest run's window, open right now: not Atlas's, not listed.
            grant({ id: "run", decided_via: "schedule" }),
            // Expired one second ago, in a different offset: not open.
            grant({ id: "old", expires_at: "2026-12-10T10:59:59+01:00" }),
          ],
        },
      ],
    });
    const status = await createSupabaseMailGate(client).status(KEY_ID, NOW);
    // Digest runs are left out in the query, before the limit of 20.
    expect(calls.find((c) => c.table === "mail_grants")!.filters).toContainEqual([
      "or",
      "decided_via.is.null,decided_via.neq.schedule",
    ]);
    expect(status.accounts.map((a) => a.id)).toEqual(["a", "b"]);
    expect(status.windows.map((w) => [w.grant_id, w.bodies_left])).toEqual([["open", 16]]);
    expect(status.pending).toBeNull();
    expect(status.latest_request).toMatchObject({
      grant_id: "p",
      status: "refused",
      closed_reason: "pending_expired",
    });
  });
});
