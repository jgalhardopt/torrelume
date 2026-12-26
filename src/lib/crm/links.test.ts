import { describe, expect, it } from "vitest";

import {
  counterpartAddresses,
  emailDirection,
  eventDurationMin,
  eventHasEnded,
  fitText,
  normaliseMessageId,
  rankSuggestions,
  suggestionAddresses,
  type ProjectSuggestion,
} from "./links";

describe("eventHasEnded / eventDurationMin", () => {
  const timed = {
    starts_at: "2026-12-09T10:00:00.000Z",
    ends_at: "2026-12-09T11:30:00.000Z",
    all_day: false,
  };
  it("a timed event ends at ends_at", () => {
    expect(eventHasEnded(timed, new Date("2026-12-09T11:29:00Z"))).toBe(false);
    expect(eventHasEnded(timed, new Date("2026-12-09T11:30:00Z"))).toBe(true);
    expect(eventDurationMin(timed)).toBe(90);
  });
  it("an all-day event ends at the Lisbon midnight after its last day; it has no length", () => {
    // 9 and 10 December, Lisbon (winter: UTC+0).
    const days = {
      starts_at: "2026-12-09T00:00:00.000Z",
      ends_at: "2026-12-10T00:00:00.000Z",
      all_day: true,
      timezone: "Europe/Lisbon",
    };
    expect(eventHasEnded(days, new Date("2026-12-10T23:59:00Z"))).toBe(false);
    expect(eventHasEnded(days, new Date("2026-12-11T00:00:00Z"))).toBe(true);
    expect(eventDurationMin(days)).toBeNull();
  });
  it("a very long event is capped at 24 hours", () => {
    expect(eventDurationMin({ ...timed, ends_at: "2026-12-12T10:00:00.000Z" })).toBe(1440);
  });
});

describe("email fields", () => {
  it("keeps a Message-ID in the stored <…> shape, or refuses it", () => {
    expect(normaliseMessageId("<a@b.example>")).toBe("<a@b.example>");
    expect(normaliseMessageId(" a@b.example ")).toBe("<a@b.example>");
    expect(normaliseMessageId("a b@c")).toBeNull();
    expect(normaliseMessageId("")).toBeNull();
    expect(normaliseMessageId(null)).toBeNull();
  });
  it("direction: out when one of Alex's accounts sent it", () => {
    const own = new Set(["alex@example.com"]);
    expect(emailDirection("alex@example.com", own)).toBe("out");
    expect(emailDirection("tomas@fennimoor.example", own)).toBe("in");
    expect(emailDirection(null, own)).toBe("in");
  });
  it("counterparts: the sender (and others) for incoming mail, the recipients for Alex's own", () => {
    const own = new Set(["alex@example.com", "info@example.com"]);
    expect(
      counterpartAddresses(
        "tomas@fennimoor.example",
        ["alex@example.com", "clara@fennimoor.example"],
        own,
      ),
    ).toEqual(["tomas@fennimoor.example", "clara@fennimoor.example"]);
    expect(
      counterpartAddresses(
        "alex@example.com",
        ["tomas@fennimoor.example", "info@example.com"],
        own,
      ),
    ).toEqual(["tomas@fennimoor.example"]);
  });
  it("suggestions: the sender for incoming mail, the recipients for Alex's own", () => {
    const own = new Set(["alex@example.com"]);
    expect(
      suggestionAddresses("tomas@fennimoor.example", ["clara@fennimoor.example"], own),
    ).toEqual(["tomas@fennimoor.example"]);
    expect(
      suggestionAddresses("alex@example.com", ["clara@fennimoor.example", "alex@example.com"], own),
    ).toEqual(["clara@fennimoor.example"]);
    expect(suggestionAddresses(null, ["clara@fennimoor.example"], own)).toEqual([]);
  });
  it("fits a subject to its column: one line, ≤ max, null when blank", () => {
    expect(fitText("  Olá\n  mundo ", 200)).toBe("Olá mundo");
    expect(fitText("x".repeat(300), 200)).toHaveLength(200);
    expect(fitText("   ", 200)).toBeNull();
  });
});

describe("rankSuggestions", () => {
  const s = (over: Partial<ProjectSuggestion>): ProjectSuggestion => ({
    id: "p",
    name: "P",
    reason: "contact",
    via: "Tomas",
    primary: false,
    updated_at: "2026-12-01T00:00:00Z",
    ...over,
  });
  it("a person's projects first, principal first, then the most recent; one entry each", () => {
    const ranked = rankSuggestions([
      s({ id: "org", reason: "organization", primary: true, updated_at: "2026-12-09T00:00:00Z" }),
      s({ id: "old" }),
      s({ id: "new", updated_at: "2026-12-08T00:00:00Z" }),
      s({ id: "main", primary: true, updated_at: "2026-01-01T00:00:00Z" }),
      s({ id: "new", via: "Clara" }),
    ]);
    expect(ranked.map((r) => r.id)).toEqual(["main", "new", "old", "org"]);
  });
});

describe("logInteractionSchema", () => {
  it("carries the agenda event a meeting was ('Como correu?'), none by default", async () => {
    const { logInteractionSchema } = await import("./schema");
    const event = "22222222-2222-4222-8222-222222222222";
    expect(logInteractionSchema.parse({ kind: "meeting" }).calendar_event_id).toBeNull();
    expect(
      logInteractionSchema.parse({ kind: "meeting", calendar_event_id: event }).calendar_event_id,
    ).toBe(event);
    expect(
      logInteractionSchema.safeParse({ kind: "meeting", calendar_event_id: "x" }).success,
    ).toBe(false);
  });
});
