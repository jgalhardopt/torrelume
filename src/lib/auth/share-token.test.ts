import { describe, expect, it, vi } from "vitest";

import { hashShareToken } from "@/lib/crypto/hash";
import { generateShareToken } from "@/lib/crypto/tokens";

import { ApiError } from "./errors";
import {
  assertTaskInScope,
  requireCanComplete,
  shareActor,
  verifyShareToken,
  type ShareLinkRecord,
} from "./share-token";

const PEPPER = "unit-test-pepper";
const TOKEN = generateShareToken();
const NOW = new Date("2026-09-16T12:00:00Z");

function link(overrides: Partial<ShareLinkRecord> = {}): ShareLinkRecord {
  return {
    id: "22222222-2222-4222-8222-222222222222",
    scope: "project",
    project_id: "33333333-3333-4333-8333-333333333333",
    task_ids: null,
    can_complete: true,
    expires_at: null,
    revoked_at: null,
    ...overrides,
  };
}

function lookupFor(row: ShareLinkRecord | null) {
  const expected = hashShareToken(TOKEN, PEPPER);
  return vi.fn(async (hash: string) => (hash === expected ? row : null));
}

describe("verifyShareToken", () => {
  it("resolves a live link from the peppered hash", async () => {
    const lookup = lookupFor(link());

    const resolved = await verifyShareToken(TOKEN, lookup, {
      pepper: PEPPER,
      now: NOW,
    });

    expect(resolved.id).toBe(link().id);
    expect(lookup).toHaveBeenCalledWith(hashShareToken(TOKEN, PEPPER));
    expect(lookup.mock.calls[0]?.[0]).not.toContain(TOKEN);
  });

  it("rejects a tampered token with 401", async () => {
    const tampered = `${TOKEN.slice(0, -1)}${TOKEN.endsWith("a") ? "b" : "a"}`;
    await expect(
      verifyShareToken(tampered, lookupFor(link()), {
        pepper: PEPPER,
        now: NOW,
      }),
    ).rejects.toMatchObject({ status: 401 });
  });

  it("rejects a malformed token before hitting the database", async () => {
    const lookup = lookupFor(link());
    await expect(
      verifyShareToken("not a token", lookup, { pepper: PEPPER, now: NOW }),
    ).rejects.toMatchObject({ status: 401 });
    expect(lookup).not.toHaveBeenCalled();
  });

  it("rejects a revoked link", async () => {
    await expect(
      verifyShareToken(TOKEN, lookupFor(link({ revoked_at: "2026-09-01T00:00:00Z" })), {
        pepper: PEPPER,
        now: NOW,
      }),
    ).rejects.toMatchObject({ status: 401, message: "Share link revoked" });
  });

  it("rejects an expired link", async () => {
    await expect(
      verifyShareToken(TOKEN, lookupFor(link({ expires_at: "2026-09-16T11:59:59Z" })), {
        pepper: PEPPER,
        now: NOW,
      }),
    ).rejects.toMatchObject({ status: 401, message: "Share link expired" });
  });

  it("accepts a link that expires in the future", async () => {
    const resolved = await verifyShareToken(
      TOKEN,
      lookupFor(link({ expires_at: "2026-09-16T12:00:01Z" })),
      { pepper: PEPPER, now: NOW },
    );
    expect(resolved.expires_at).toBe("2026-09-16T12:00:01Z");
  });

  it("fails with 500 when the pepper is unset", async () => {
    await expect(
      verifyShareToken(TOKEN, lookupFor(link()), {
        pepper: undefined,
        now: NOW,
      }),
    ).rejects.toMatchObject({ status: 500 });
  });
});

describe("assertTaskInScope", () => {
  const projectLink = link();
  const listLink = link({
    scope: "task_list",
    project_id: null,
    task_ids: ["44444444-4444-4444-8444-444444444444"],
  });

  it("accepts a task of the linked project", () => {
    expect(() =>
      assertTaskInScope(projectLink, { id: "t", project_id: projectLink.project_id }),
    ).not.toThrow();
  });

  it("rejects a task of another project with 404", () => {
    try {
      assertTaskInScope(projectLink, { id: "t", project_id: "other" });
      expect.unreachable("should have thrown");
    } catch (error) {
      expect((error as ApiError).status).toBe(404);
    }
  });

  it("accepts a listed task and rejects an unlisted one", () => {
    expect(() =>
      assertTaskInScope(listLink, {
        id: "44444444-4444-4444-8444-444444444444",
        project_id: null,
      }),
    ).not.toThrow();
    expect(() => assertTaskInScope(listLink, { id: "nope", project_id: null })).toThrow(ApiError);
  });

  it("rejects everything when a task_list link has no ids", () => {
    expect(() =>
      assertTaskInScope(link({ scope: "task_list", task_ids: null }), {
        id: "any",
        project_id: null,
      }),
    ).toThrow(ApiError);
  });
});

describe("requireCanComplete", () => {
  it("passes for a writable link", () => {
    expect(() => requireCanComplete(link())).not.toThrow();
  });

  it("throws 403 for a read-only link", () => {
    try {
      requireCanComplete(link({ can_complete: false }));
      expect.unreachable("should have thrown");
    } catch (error) {
      expect((error as ApiError).status).toBe(403);
    }
  });
});

describe("shareActor", () => {
  it("formats the guest actor as guest:<link id>", () => {
    expect(shareActor(link())).toBe(`guest:${link().id}`);
  });
});
