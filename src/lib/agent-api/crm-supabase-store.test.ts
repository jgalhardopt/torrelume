/**
 * @vitest-environment node
 *
 * The PostgREST side of Atlas's contact writes (`crm-supabase-store.ts`): how the
 * database's refusals become the route's 409s, the order of the email steps, and the audit call.
 * A chainable stand-in for the client, one `Op` per statement (the `src/actions/*.test.ts` shape).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

import type { Database } from "@/lib/db/types";

import { createSupabaseCrmStore } from "./crm-supabase-store";

const TOMAS = "22222222-2222-4222-8222-222222222222";
const ATLAS = "55555555-5555-4555-8555-555555555555";

type Result = { data: unknown; error: { code?: string; message: string } | null };
type Op = { table: string; insert?: unknown; update?: unknown; delete?: true; rpc?: unknown };

function mockClient(results: Result[]) {
  const queue = [...results];
  const ops: Op[] = [];
  let current: Op = { table: "" };
  const next = (): Result => queue.shift() ?? { data: null, error: null };
  const builder: Record<string, unknown> = {
    insert: (values: unknown) => ((current.insert = values), builder),
    update: (values: unknown) => ((current.update = values), builder),
    delete: () => ((current.delete = true), builder),
    select: () => builder,
    eq: () => builder,
    in: () => builder,
    is: () => builder,
    not: () => builder,
    order: () => builder,
    limit: () => builder,
    maybeSingle: () => Promise.resolve(next()),
    single: () => Promise.resolve(next()),
    then: (resolve: (value: Result) => unknown) => Promise.resolve(next()).then(resolve),
  };
  const client = {
    from: vi.fn((table: string) => {
      current = { table };
      ops.push(current);
      return builder;
    }),
    rpc: vi.fn((name: string, args: unknown) => {
      ops.push({ table: `rpc:${name}`, rpc: args });
      return Promise.resolve(next());
    }),
  };
  return { store: createSupabaseCrmStore(client as unknown as SupabaseClient<Database>), ops };
}

const ok = (data: unknown = null): Result => ({ data, error: null });
const bad = (code: string): Result => ({ data: null, error: { code, message: "refused" } });

const row = {
  id: TOMAS,
  name: "Ines",
  job_title: null,
  organization_id: null,
  phones: [],
  notes_md: null,
  created_by: "atlas" as const,
};

describe("insertContact", () => {
  it("an address taken between the check and the insert removes the person: email_taken", async () => {
    const { store, ops } = mockClient([
      ok([]), // owners: nobody yet
      ok({ id: TOMAS }), // the person
      bad("23505"), // their address: taken meanwhile
      ok(), // undo
    ]);
    expect(await store.insertContact(row, ["ines@quillfern.example"])).toEqual({
      ok: false,
      reason: "email_taken",
    });
    expect(ops.map((op) => [op.table, op.delete ?? false])).toEqual([
      ["contact_emails", false],
      ["contacts", false],
      ["contact_emails", false],
      ["contacts", true],
    ]);
    expect(ops[1]?.insert).toMatchObject({ id: TOMAS, created_by: "atlas" });
  });

  it("an address the check already sees as someone's is email_taken, nothing written", async () => {
    const { store, ops } = mockClient([
      ok([{ email: "ines@quillfern.example", contact_id: "x", contacts: { name: "Outra" } }]),
    ]);
    expect(await store.insertContact(row, ["ines@quillfern.example"])).toEqual({
      ok: false,
      reason: "email_taken",
    });
    expect(ops).toHaveLength(1);
  });

  it("the caller's id already used (an idempotent replay racing) is id_exists", async () => {
    const { store } = mockClient([bad("23505")]);
    expect(await store.insertContact(row, [])).toEqual({ ok: false, reason: "id_exists" });
  });

  it("any other failure throws (the route answers a fixed 500)", async () => {
    const { store } = mockClient([bad("42501")]);
    await expect(store.insertContact(row, [])).rejects.toThrow("crm store");
  });
});

describe("updateContact", () => {
  it("writes the addresses first: a taken address leaves the name and notes as they were", async () => {
    const { store, ops } = mockClient([
      ok([{ email: "tomas@fennimoor.example" }]), // current addresses
      bad("23505"), // the added one: taken meanwhile
    ]);
    const result = await store.updateContact(TOMAS, {
      name: "Tomas C.",
      notes_md: "x",
      emails: ["tomas@fennimoor.example", "novo@fennimoor.example"],
    });
    expect(result).toEqual({ ok: false, reason: "email_taken" });
    expect(ops.some((op) => op.table === "contacts")).toBe(false);
    expect(ops.some((op) => op.update !== undefined)).toBe(false);
  });

  it("a person who is gone is not_found", async () => {
    const { store } = mockClient([ok([])]);
    expect(await store.updateContact(TOMAS, { name: "X" })).toEqual({
      ok: false,
      reason: "not_found",
    });
  });
});

describe("audit", () => {
  it("appends one row as the agent with the resource and the field names", async () => {
    const { store, ops } = mockClient([ok(1)]);
    await store.audit({
      action: "contact.update",
      agent_id: ATLAS,
      contact_id: TOMAS,
      metadata: { fields: ["name"] },
    });
    expect(ops).toEqual([
      {
        table: "rpc:append_audit",
        rpc: {
          p_actor_kind: "agent",
          p_action: "contact.update",
          p_outcome: "allowed",
          p_actor_agent_id: ATLAS,
          p_resource: `contact:${TOMAS}`,
          p_metadata: { fields: ["name"] },
        },
      },
    ]);
  });

  it("throws when the row cannot be written", async () => {
    const { store } = mockClient([bad("42501")]);
    await expect(
      store.audit({ action: "contact.create", agent_id: null, contact_id: TOMAS, metadata: {} }),
    ).rejects.toThrow("crm store");
  });
});
