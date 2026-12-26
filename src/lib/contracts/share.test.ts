import { describe, expect, it } from "vitest";

import { generateShareToken } from "@/lib/crypto/tokens";

import {
  authorInputSchema,
  SHARE_NOTE_MAX,
  createShareLinkInputSchema,
  createShareLinkResultSchema,
  revokeShareLinkInputSchema,
  shareCompleteRequestSchema,
  shareCompleteResponseSchema,
  shareCreateNoteRequestSchema,
  shareNoteRequestSchema,
  shareNoteResponseSchema,
  shareTaskParamsSchema,
  shareTokenSchema,
  shareViewSchema,
} from "./share";

const TOKEN = generateShareToken();
const TASK_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const PROJECT_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

describe("shareTokenSchema", () => {
  it("accepts a generated token", () => {
    expect(shareTokenSchema.safeParse(TOKEN).success).toBe(true);
  });

  it.each(["", "short", "has space", "has/slash", "a".repeat(129)])("rejects %s", (token) => {
    expect(shareTokenSchema.safeParse(token).success).toBe(false);
  });
});

describe("shareTaskParamsSchema", () => {
  it("accepts a token plus a uuid task id", () => {
    expect(shareTaskParamsSchema.safeParse({ token: TOKEN, id: TASK_ID }).success).toBe(true);
  });

  it("rejects a non-uuid task id", () => {
    expect(shareTaskParamsSchema.safeParse({ token: TOKEN, id: "42" }).success).toBe(false);
  });
});

describe("shareViewSchema", () => {
  it("accepts a guest view", () => {
    expect(
      shareViewSchema.safeParse({
        label: "Cliente X",
        scope: "project",
        can_complete: true,
        expires_at: null,
        project_name: "torrelume.example",
        tasks: [
          {
            id: TASK_ID,
            title: "Enviar logo",
            description_md: "",
            status: "todo",
            priority: "medium",
            deadline_at: null,
          },
        ],
      }).success,
    ).toBe(true);
  });

  it("rejects a leaked internal field", () => {
    const parsed = shareViewSchema.parse({
      label: "Cliente X",
      scope: "task_list",
      can_complete: false,
      expires_at: null,
      project_name: null,
      tasks: [
        {
          id: TASK_ID,
          title: "Enviar logo",
          description_md: "",
          status: "todo",
          priority: "medium",
          deadline_at: null,
          assignee: "dev",
          result_md: "internal",
        },
      ],
    });

    expect(parsed.tasks[0]).not.toHaveProperty("assignee");
    expect(parsed.tasks[0]).not.toHaveProperty("result_md");
  });
});

describe("complete and note bodies", () => {
  it("accepts the documented complete body", () => {
    expect(shareCompleteRequestSchema.safeParse({ done: true, note: "feito" }).success).toBe(true);
    expect(shareCompleteRequestSchema.safeParse({ done: false }).success).toBe(true);
    expect(shareCompleteResponseSchema.safeParse({ status: "done" }).success).toBe(true);
  });

  it("rejects a missing done flag and an over-long note", () => {
    expect(shareCompleteRequestSchema.safeParse({}).success).toBe(false);
    expect(
      shareCompleteRequestSchema.safeParse({
        done: true,
        note: "x".repeat(SHARE_NOTE_MAX + 1),
      }).success,
    ).toBe(false);
  });

  it("caps guest notes at 2 000 chars", () => {
    expect(shareNoteRequestSchema.safeParse({ note: "x".repeat(SHARE_NOTE_MAX) }).success).toBe(
      true,
    );
    expect(shareNoteRequestSchema.safeParse({ note: "" }).success).toBe(false);
    expect(shareNoteResponseSchema.safeParse({ ok: true }).success).toBe(true);
  });
});

/* -------------------------------------------------------------------------- */
/* Author identity                                                   */
/* -------------------------------------------------------------------------- */

describe("authorInputSchema", () => {
  it("accepts a plain and an accented name, trimmed", () => {
    expect(authorInputSchema.safeParse("Maria").success).toBe(true);
    const parsed = authorInputSchema.safeParse("  Alex  ");
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data).toBe("Alex");
  });

  it("rejects a colon, so 'agent:<name>' and the anonymous sentinel can never be typed", () => {
    expect(authorInputSchema.safeParse("agent:dev").success).toBe(false);
    expect(authorInputSchema.safeParse(":anonymous").success).toBe(false);
  });

  it("rejects the retired anonymous word 'link', any case", () => {
    expect(authorInputSchema.safeParse("link").success).toBe(false);
    expect(authorInputSchema.safeParse("Link").success).toBe(false);
    expect(authorInputSchema.safeParse("LINK").success).toBe(false);
  });

  it("rejects empty input and anything over 64 chars", () => {
    expect(authorInputSchema.safeParse("").success).toBe(false);
    expect(authorInputSchema.safeParse("x".repeat(65)).success).toBe(false);
    expect(authorInputSchema.safeParse("x".repeat(64)).success).toBe(true);
  });
});

describe("shareCreateNoteRequestSchema — author", () => {
  it("is optional and, when present, follows authorInputSchema", () => {
    expect(shareCreateNoteRequestSchema.safeParse({ body_md: "x" }).success).toBe(true);
    expect(shareCreateNoteRequestSchema.safeParse({ body_md: "x", author: "Maria" }).success).toBe(
      true,
    );
    expect(
      shareCreateNoteRequestSchema.safeParse({ body_md: "x", author: "agent:dev" }).success,
    ).toBe(false);
    expect(shareCreateNoteRequestSchema.safeParse({ body_md: "x", author: "link" }).success).toBe(
      false,
    );
  });
});

describe("admin share link actions", () => {
  it("accepts a project link and a task_list link", () => {
    expect(
      createShareLinkInputSchema.safeParse({
        label: "Cliente X",
        scope: "project",
        project_id: PROJECT_ID,
      }).success,
    ).toBe(true);
    expect(
      createShareLinkInputSchema.safeParse({
        label: "Lista",
        scope: "task_list",
        task_ids: [TASK_ID],
      }).success,
    ).toBe(true);
  });

  it("rejects a scope without its target", () => {
    expect(
      createShareLinkInputSchema.safeParse({
        label: "Cliente X",
        scope: "project",
      }).success,
    ).toBe(false);
    expect(
      createShareLinkInputSchema.safeParse({
        label: "Lista",
        scope: "task_list",
        task_ids: [],
      }).success,
    ).toBe(false);
  });

  it("returns the raw token once", () => {
    expect(
      createShareLinkResultSchema.safeParse({
        id: PROJECT_ID,
        token: TOKEN,
        url: `https://app.example.com/share/${TOKEN}`,
      }).success,
    ).toBe(true);
    expect(revokeShareLinkInputSchema.safeParse({ id: PROJECT_ID }).success).toBe(true);
    expect(revokeShareLinkInputSchema.safeParse({ id: "nope" }).success).toBe(false);
  });
});
