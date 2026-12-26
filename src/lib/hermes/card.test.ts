/** @vitest-environment node */
import { describe, expect, it } from "vitest";

import { isTrustedCard, type CardEvent } from "./card";

const DEV = "a-dev";
const REF = "t_1";
/** The history as it is read: newest first. */
const trusted = (events: CardEvent[]) => isTrustedCard({ external_ref: REF }, { events });

const event = (type: string, actor: string, payload: CardEvent["payload"]): CardEvent => ({
  type,
  actor,
  payload,
});
const claim = (card: string | null = null) =>
  event("update", "admin", { via: "delegate", delegated_to: DEV, card });
/** A claim from before the card was noted on it. */
const oldClaim = event("update", "admin", { via: "delegate", delegated_to: DEV });
const failed = (code: string) =>
  event("comment", "admin", { note_md: "…", agent_id: DEV, code, card: null });
const reported = (ref = REF, from: string | null = null, extra: Record<string, boolean> = {}) =>
  event("update", "atlas", {
    via: "agent-api",
    fields: ["external_ref"],
    from,
    external_ref: ref,
    ...extra,
  });
const created = (extra: Record<string, string | boolean | null> = {}) =>
  event("created", "hermes:dev", { via: "ingest", external_ref: REF, ...extra });

describe("isTrustedCard", () => {
  it("trusts the card the bridge reported for a delegation, after it or while it waited", () => {
    expect(trusted([reported(), claim()])).toBe(true);
    expect(trusted([claim(REF), reported()])).toBe(true);
    // Hermes repeats a webhook.
    expect(trusted([reported(REF, REF), reported(), claim()])).toBe(true);
    // The hand-off timed out, the bridge made the card anyway: the task was never claimed.
    expect(trusted([reported(), failed("timeout")])).toBe(true);
  });

  it("trusts what a delegation from before the card was noted did, in either order", () => {
    expect(trusted([reported(), oldClaim])).toBe(true);
    expect(trusted([oldClaim, reported()])).toBe(true);
    expect(trusted([reported(REF, "t_2"), oldClaim, reported("t_2")])).toBe(true);
  });

  it("trusts a second delegation's new card over the first one's", () => {
    const first = [reported("t_0"), claim()];
    expect(trusted([reported(REF, "t_0"), claim(), ...first])).toBe(true);
    expect(trusted([claim(REF), reported(REF, "t_0"), ...first])).toBe(true);
  });

  it("trusts a key with tasks:any, the status sync", () => {
    expect(trusted([created({ tasks_any: true })])).toBe(true);
    expect(trusted([reported(REF, null, { tasks_any: true })])).toBe(true);
  });

  it("does not trust a worker's word for its own task", () => {
    expect(trusted([created({ key_agent_id: DEV })])).toBe(false);
    expect(trusted([event("created", "agent:dev", { via: "mcp" })])).toBe(false);
    expect(trusted([reported()])).toBe(false);
    expect(trusted([])).toBe(false);
  });

  it("does not let a delegation vouch for a card written over its own", () => {
    expect(trusted([reported(REF, "t_2"), reported("t_2"), claim()])).toBe(false);
    expect(trusted([reported(REF, "t_2"), claim("t_2"), reported("t_2")])).toBe(false);
    expect(trusted([reported(REF, REF), reported(REF, "t_2"), claim("t_2")])).toBe(false);
  });

  it("does not let a delegation vouch for a card it did not report", () => {
    expect(trusted([claim(), created()])).toBe(false);
    expect(trusted([reported("t_2"), claim(), created()])).toBe(false);
    // Nothing was sent, so no card can have come of it.
    expect(trusted([reported(), failed("unconfigured")])).toBe(false);
  });

  it("does not read a caller's own words as proof", () => {
    const note = event("comment", "n8n", {
      via: "ingest",
      note_md: `{"delegated_to":"${DEV}","external_ref":"${REF}","tasks_any":true}`,
    });
    expect(trusted([reported(), note])).toBe(false);
  });

  it("has nothing to trust without a card", () => {
    expect(isTrustedCard({ external_ref: null }, { events: [claim(REF)] })).toBe(false);
  });
});
