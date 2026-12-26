import { describe, expect, it } from "vitest";

import { hashShareToken } from "@/lib/crypto/hash";
import { generateShareToken } from "@/lib/crypto/tokens";
import { createRateLimiter } from "@/lib/ratelimit";

import {
  createMemoryShareRepository,
  makeProjectNote,
  makeShareLink,
  makeShareTask,
} from "./memory-repository";
import { resolveSharePage } from "./page-view";
import type { ShareDeps } from "./service";

/**
 * The page resolver that adds `can_notes` and the notes list to the guest view.
 *
 * The rule under test is the one that keeps the API contract honest: the notes are read only for
 * a link that may have them *and* is project-scoped, which is exactly `notesProject`'s guard in
 * `./notes.ts`. Everything else — 404, 410, the task projection — is `./service.test.ts`'s.
 */
const PEPPER = "page-view-pepper";
const PROJECT = "11111111-1111-4111-8111-111111111111";
const TOKEN = generateShareToken();

function deps(
  link = makeShareLink({ scope: "project", project_id: PROJECT, can_notes: true }),
  notes = [makeProjectNote({ project_id: PROJECT, body_md: "Nota do projeto." })],
): ShareDeps {
  return {
    repo: createMemoryShareRepository({
      links: [{ link, token_hash: hashShareToken(TOKEN, PEPPER) }],
      tasks: [makeShareTask({ project_id: PROJECT, title: "Medir a sala" })],
      projects: [{ id: PROJECT, name: "Nettlebrook Bakery" }],
      notes,
    }),
    pepper: PEPPER,
    now: () => new Date("2026-09-16T10:00:00.000Z"),
    limiter: createRateLimiter(),
  };
}

const ctx = { ip: "198.51.100.7", token: TOKEN };

describe("resolveSharePage", () => {
  it("adds can_notes and the project's notes, sanitised, to the task view", async () => {
    const resolution = await resolveSharePage(deps(), ctx);

    expect(resolution.kind).toBe("ok");
    if (resolution.kind !== "ok") return;

    expect(resolution.view.can_notes).toBe(true);
    expect(resolution.view.tasks).toHaveLength(1);
    expect(resolution.view.notes).toHaveLength(1);
    const [note] = resolution.view.notes;
    expect(note?.body_md).toBe("Nota do projeto.");
    // The DTO the API returns: no `project_id`, no `share_link_id`, no `source`.
    expect(note).not.toHaveProperty("project_id");
    expect(note).not.toHaveProperty("share_link_id");
    expect(note).not.toHaveProperty("source");
  });

  it("returns no notes for a link without the grant", async () => {
    const resolution = await resolveSharePage(
      deps(makeShareLink({ scope: "project", project_id: PROJECT, can_notes: false })),
      ctx,
    );

    expect(resolution.kind).toBe("ok");
    if (resolution.kind !== "ok") return;
    expect(resolution.view.can_notes).toBe(false);
    expect(resolution.view.notes).toEqual([]);
  });

  it("returns no notes for a task_list link, whatever can_notes says", async () => {
    const resolution = await resolveSharePage(
      deps(makeShareLink({ scope: "task_list", task_ids: [], can_notes: true })),
      ctx,
    );

    expect(resolution.kind).toBe("ok");
    if (resolution.kind !== "ok") return;
    expect(resolution.view.can_notes).toBe(false);
    expect(resolution.view.notes).toEqual([]);
  });

  it("maps a revoked link onto the same 410 state the task page uses", async () => {
    const resolution = await resolveSharePage(
      deps(
        makeShareLink({
          scope: "project",
          project_id: PROJECT,
          can_notes: true,
          revoked_at: "2026-09-01T00:00:00.000Z",
        }),
      ),
      ctx,
    );

    expect(resolution).toEqual({ kind: "gone", reason: "revoked" });
  });

  it("is a 404 for an unknown token, before any note is read", async () => {
    const resolution = await resolveSharePage(deps(), {
      ip: ctx.ip,
      token: generateShareToken(),
    });

    expect(resolution).toEqual({ kind: "not_found" });
  });
});
