/** @vitest-environment node */
import { describe, expect, it } from "vitest";

import { OWNER_SLUG, isAssignedToOwner, ownerAgent, type OwnerCandidate } from "./owner";

const agent = (
  id: string,
  kind: OwnerCandidate["kind"],
  created_at = "2026-01-01T00:00:00Z",
  slug = `agent-${id}`,
): OwnerCandidate => ({ id, slug, kind, created_at });

describe("ownerAgent", () => {
  it("is the human row with the reserved slug, even when a teammate's row is older", () => {
    const owner = agent("b", "human", "2026-06-01T00:00:00Z", OWNER_SLUG);
    const teammate = agent("a", "human", "2026-01-01T00:00:00Z", "maria");
    expect(ownerAgent([teammate, owner])).toBe(owner);
    expect(ownerAgent([owner, teammate])).toBe(owner);
    // The slug alone is not enough: an AI executor is never the owner.
    expect(ownerAgent([agent("c", "ai", "2026-01-01T00:00:00Z", OWNER_SLUG), teammate])).toBe(
      teammate,
    );
  });

  it("without that slug is the oldest human row, whatever the order and the AI rows", () => {
    const owner = agent("b", "human", "2026-01-01T00:00:00+00:00");
    const later = agent("a", "human", "2026-03-01T00:00:00Z");
    const ai = agent("c", "ai", "2025-01-01T00:00:00Z");
    expect(ownerAgent([ai, later, owner])).toBe(owner);
    expect(ownerAgent([owner, later, ai])).toBe(owner);
  });

  it("is stable when rows share a timestamp, and null without a human", () => {
    expect(ownerAgent([agent("b", "human"), agent("a", "human")])?.id).toBe("a");
    expect(ownerAgent([agent("a", "ai")])).toBeNull();
    expect(ownerAgent([])).toBeNull();
  });
});

describe("isAssignedToOwner", () => {
  it("accepts admin rows and the owner's own row, nobody else's", () => {
    expect(isAssignedToOwner({ assignee_type: "admin", assignee_id: null }, null)).toBe(true);
    expect(isAssignedToOwner({ assignee_type: "human", assignee_id: "me" }, "me")).toBe(true);
    expect(isAssignedToOwner({ assignee_type: "human", assignee_id: "you" }, "me")).toBe(false);
    expect(isAssignedToOwner({ assignee_type: "human", assignee_id: null }, null)).toBe(false);
    expect(isAssignedToOwner({ assignee_type: "ai", assignee_id: "me" }, "me")).toBe(false);
    expect(isAssignedToOwner({ assignee_type: "unassigned", assignee_id: null }, "me")).toBe(false);
  });
});
