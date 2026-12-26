/**
 * @vitest-environment node
 *
 * ADR-0026 D3, A4 — `GET /api/agent/briefing` → `mail_digest`: the latest digest for
 * Atlas's mail key only; null for any other global key, when nothing ran, or when the read fails;
 * the rest of the briefing (and `text_pt`) unchanged.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { hashApiKey } from "@/lib/crypto/hash";
import { generateApiKey } from "@/lib/crypto/tokens";
import type { Database } from "@/lib/db/types";
import { AGENT_MAIL_NOTICE } from "@/lib/mail/agent-view";
import { loadMailDigestSection, toMailDigestSection } from "@/lib/mail/digest-briefing";

import { agentBriefingSchema } from "./briefing";
import type { AgentDeps } from "./http";
import { createMemoryAgentRepository } from "./memory-repository";
import { handleBriefing } from "./service";

const ATLAS_KEY = generateApiKey();
const OTHER_KEY = generateApiKey();
const ATLAS_ID = "44444444-4444-4444-8444-444444444444";
const OTHER_ID = "55555555-5555-4555-8555-555555555555";
const NOW = new Date("2026-12-10T08:30:00.000Z");
const ACC = "11111111-1111-4111-8111-111111111111";
const ACC2 = "22222222-2222-4222-8222-222222222222";

const DIGEST = {
  slot_at: "2026-12-10T08:15:00.000Z",
  window_from: "2026-12-09T08:15:00.000Z",
  generated_at: "2026-12-10T08:15:20.000Z",
  total: 5,
  unseen: 3,
  accounts: [
    { account_id: ACC, label: "Gmail", count: 2, unseen: 1, more: false, failed: false },
    { account_id: ACC2, label: "Escritório", count: 3, unseen: 2, more: false, failed: false },
  ],
  account_senders: [
    { account_id: ACC, key: "conta@example.com", sender: "Contabilista", count: 2 },
    { account_id: ACC2, key: "banco@example.com", sender: "Banco", count: 3 },
  ],
  messages: [
    {
      account_id: ACC,
      account_label: "Gmail",
      from_name: "Contabilista",
      from_address: "conta@example.com",
      subject: "Fatura",
      date: "2026-12-10T07:00:00.000Z",
    },
    {
      account_id: ACC2,
      account_label: "Escritório",
      from_name: "Banco",
      from_address: "banco@example.com",
      subject: "Extrato da conta fechada",
      date: "2026-12-10T06:00:00.000Z",
    },
  ],
};

const ROW = {
  id: "run-1",
  slot_at: "2026-12-10T08:15:00+00:00",
  finished_at: "2026-12-10T08:15:21+00:00",
  status: "ok",
  reason: null,
  digest: DIGEST,
};

let row: Record<string, unknown> | null;
let readError: { message: string } | null;
/** The accounts still open to Atlas (`mail_agent_accounts`). */
let openAccounts: string[];
const filters: unknown[][] = [];

function digestDb(): SupabaseClient<Database> {
  const from = (table: string) => {
    if (table === "mail_agent_accounts") {
      return {
        select: async () => ({
          data: openAccounts.map((account_id) => ({ account_id })),
          error: null,
        }),
      };
    }
    const builder: Record<string, unknown> = {};
    for (const method of ["select", "neq", "order", "limit"]) {
      builder[method] = (...args: unknown[]) => {
        filters.push([method, ...args]);
        return builder;
      };
    }
    builder.maybeSingle = async () => ({ data: readError ? null : row, error: readError });
    return builder;
  };
  return { from } as unknown as SupabaseClient<Database>;
}

const isMailKey = vi.fn(async (id: string) => id === ATLAS_ID);

function deps(): AgentDeps {
  return {
    repo: createMemoryAgentRepository({ agents: [], projects: [], tasks: [] }),
    now: () => NOW,
    lookupApiKey: (hash) => {
      const base = { scopes: ["agent:read" as const], revoked_at: null, suspended_at: null };
      if (hash === hashApiKey(ATLAS_KEY))
        return { id: ATLAS_ID, name: "atlas", agent_id: null, ...base };
      if (hash === hashApiKey(OTHER_KEY))
        return { id: OTHER_ID, name: "n8n", agent_id: null, ...base };
      return null;
    },
    mailDigest: (keyId, now) => loadMailDigestSection(digestDb(), keyId, isMailKey, now),
  };
}

const get = (key: string) =>
  handleBriefing(
    deps(),
    new Request("http://torrelume.test/api/agent/briefing", {
      headers: { authorization: `Bearer ${key}` },
    }),
  );

beforeEach(() => {
  row = ROW;
  readError = null;
  openAccounts = [ACC, ACC2];
  filters.length = 0;
  isMailKey.mockClear();
});

describe("briefing → mail_digest", () => {
  it("Atlas's mail key gets the latest digest, with the mail notice", async () => {
    const outcome = await get(ATLAS_KEY);
    expect(outcome.status).toBe(200);
    const body = agentBriefingSchema.parse(outcome.body);
    expect(body.mail_digest).toMatchObject({
      notice: AGENT_MAIL_NOTICE,
      run_id: "run-1",
      status: "ok",
      total: 5,
      unseen: 3,
      top_senders: [
        { sender: "Banco", count: 3 },
        { sender: "Contabilista", count: 2 },
      ],
    });
    expect(body.mail_digest?.messages[0]).toEqual(DIGEST.messages[0]);
    expect(isMailKey).toHaveBeenCalledWith(ATLAS_ID);
    expect(filters).toContainEqual(["neq", "status", "running"]);
    // text_pt keeps its meaning: the digest is not read into it.
    expect(body.text_pt).not.toContain("Fatura");
  });

  it("an account Alex closed to Atlas after the run is left out, and the totals recounted", async () => {
    openAccounts = [ACC];
    const body = agentBriefingSchema.parse((await get(ATLAS_KEY)).body);
    expect(body.mail_digest).toMatchObject({
      total: 2,
      unseen: 1,
      accounts: [{ account_id: ACC }],
      top_senders: [{ sender: "Contabilista", count: 2 }],
    });
    expect(body.mail_digest?.messages.map((m) => m.account_id)).toEqual([ACC]);
    expect(JSON.stringify(body.mail_digest)).not.toMatch(/Banco|Escritório|conta fechada/);
  });

  it("a digest whose slot is over 36 hours old is not served", async () => {
    row = { ...ROW, slot_at: "2026-12-08T20:29:00+00:00" }; // 36 h 1 min before NOW
    expect(agentBriefingSchema.parse((await get(ATLAS_KEY)).body).mail_digest).toBeNull();
    row = { ...ROW, slot_at: "2026-12-08T20:31:00+00:00" }; // 35 h 59 min
    expect(agentBriefingSchema.parse((await get(ATLAS_KEY)).body).mail_digest).not.toBeNull();
  });

  it("any other global key with agent:read gets null, and the table is not read", async () => {
    const body = agentBriefingSchema.parse((await get(OTHER_KEY)).body);
    expect(body.mail_digest).toBeNull();
    expect(filters).toEqual([]);
  });

  it("null when no digest ran, or the read fails; the briefing still answers 200", async () => {
    row = null;
    expect(agentBriefingSchema.parse((await get(ATLAS_KEY)).body).mail_digest).toBeNull();
    row = ROW;
    readError = { message: 'relation "mail_digests" does not exist' };
    const outcome = await get(ATLAS_KEY);
    expect(outcome.status).toBe(200);
    expect(agentBriefingSchema.parse(outcome.body).mail_digest).toBeNull();
  });

  it("without the binding (older wiring, tests) the section is null", async () => {
    const { mailDigest: _unused, ...rest } = deps();
    void _unused;
    const outcome = await handleBriefing(
      rest,
      new Request("http://torrelume.test/api/agent/briefing", {
        headers: { authorization: `Bearer ${ATLAS_KEY}` },
      }),
    );
    expect(agentBriefingSchema.parse(outcome.body).mail_digest).toBeNull();
  });
});

describe("toMailDigestSection", () => {
  const ALL = new Set([ACC, ACC2]);

  it("a refused run says why, with no counts", () => {
    expect(
      toMailDigestSection(
        { ...ROW, status: "refused", reason: "no_mail_key", digest: null },
        ALL,
        NOW,
      ),
    ).toMatchObject({ status: "refused", reason: "no_mail_key", total: 0, messages: [] });
  });

  it("a stored digest carrying anything off the whitelist is dropped, not passed on", () => {
    const tampered = {
      ...DIGEST,
      messages: [{ ...DIGEST.messages[0], body_preview: "corpo" }],
    };
    const section = toMailDigestSection({ ...ROW, digest: tampered }, ALL, NOW);
    expect(section).toMatchObject({ status: "ok", reason: "invalid_digest", messages: [] });
    expect(JSON.stringify(section)).not.toContain("corpo");
  });

  it("a row still running is not a section", () => {
    expect(
      toMailDigestSection({ ...ROW, status: "running", finished_at: null }, ALL, NOW),
    ).toBeNull();
  });
});
