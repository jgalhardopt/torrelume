/**
 * Guest share API — docs/02 §5. Authenticated by an opaque token in the URL
 * path; never exposes agent names, internal notes, or other projects.
 */
import { z } from "zod";

import { Constants } from "@/lib/db/types";

import {
  isoDatetimeSchema,
  shareScopeSchema,
  taskPrioritySchema,
  taskStatusSchema,
  uuidSchema,
} from "./common";

/** Max length of a guest note (docs/02 §5). */
export const SHARE_NOTE_MAX = 2_000;

/**
 * Opaque base64url token from `/share/[token]`. The generated token is 43 chars
 * (256 bits); the range stays wide so older or manually issued links still parse
 * and fail at the hash lookup instead of leaking a length oracle.
 */
export const shareTokenSchema = z
  .string()
  .min(22)
  .max(128)
  .regex(/^[A-Za-z0-9_-]+$/, "token must be base64url");

export const shareParamsSchema = z.object({
  token: shareTokenSchema,
});
export type ShareParams = z.infer<typeof shareParamsSchema>;

export const shareTaskParamsSchema = z.object({
  token: shareTokenSchema,
  id: uuidSchema,
});
export type ShareTaskParams = z.infer<typeof shareTaskParamsSchema>;

/** The only task fields a guest may ever see. */
export const shareTaskSchema = z.object({
  id: uuidSchema,
  title: z.string(),
  description_md: z.string(),
  status: taskStatusSchema,
  priority: taskPrioritySchema,
  deadline_at: isoDatetimeSchema.nullable(),
});
export type ShareTask = z.infer<typeof shareTaskSchema>;

export const shareViewSchema = z.object({
  label: z.string(),
  scope: shareScopeSchema,
  can_complete: z.boolean(),
  expires_at: isoDatetimeSchema.nullable(),
  project_name: z.string().nullable(),
  tasks: z.array(shareTaskSchema),
});
export type ShareView = z.infer<typeof shareViewSchema>;

/* ------------- POST /api/share/[token]/tasks/[id]/complete ---------------- */

export const shareCompleteRequestSchema = z.object({
  done: z.boolean(),
  note: z.string().max(SHARE_NOTE_MAX).optional(),
});
export type ShareCompleteRequest = z.infer<typeof shareCompleteRequestSchema>;

export const shareCompleteResponseSchema = z.object({
  status: taskStatusSchema,
});
export type ShareCompleteResponse = z.infer<typeof shareCompleteResponseSchema>;

/* --------------- POST /api/share/[token]/tasks/[id]/note ------------------ */

export const shareNoteRequestSchema = z.object({
  note: z.string().min(1).max(SHARE_NOTE_MAX),
});
export type ShareNoteRequest = z.infer<typeof shareNoteRequestSchema>;

export const shareNoteResponseSchema = z.object({
  ok: z.literal(true),
});
export type ShareNoteResponse = z.infer<typeof shareNoteResponseSchema>;

/* ------------------------ project notes (§5.1) ------------------- */

/**
 * `project_notes` over a share link — docs/02 §5.1, ADR-0008 addendum.
 *
 * A *project* note, not the task-scoped `guest.note` event above: it is categorised, tagged,
 * editable and it survives the link that produced it. The two coexist on purpose — a guest
 * ticking a task still leaves an audit event, while a note is content.
 */

/** `check (char_length(body_md) > 0 and char_length(body_md) <= 20000)` in `20260916000024`. */
export const NOTE_BODY_MAX = 20_000;
/** Post-normalisation caps, mirrored by `normaliseTags` in `src/lib/notes/tags.ts`. */
export const NOTE_TAGS_MAX = 10;
export const NOTE_TAG_MAX = 32;

export const noteCategorySchema = z.enum(Constants.public.Enums.note_category);
export type NoteCategory = z.infer<typeof noteCategorySchema>;

/** `check (source in ('text','voice','api'))`. `api` is assigned by the route, never sent. */
export const noteSourceValues = ["text", "voice", "api"] as const;
export const noteSourceSchema = z.enum(noteSourceValues);
export type NoteSource = z.infer<typeof noteSourceSchema>;

/** What a caller may claim about how the body arrived; `api` is the server's own default. */
export const noteClientSourceSchema = z.enum(["text", "voice"]);

export const noteAuthorKindValues = ["admin", "guest", "agent"] as const;
export const noteAuthorKindSchema = z.enum(noteAuthorKindValues);
export type NoteAuthorKind = z.infer<typeof noteAuthorKindSchema>;

/**
 * Raw tags on the way in. Deliberately lenient (a few more, a little longer than the stored cap):
 * every writer runs `normaliseTags`, which trims, lowercases, de-duplicates and truncates, so a
 * sloppy agent payload is corrected rather than rejected. The hard caps live in the normaliser.
 */
export const noteTagsInputSchema = z.array(z.string().max(64)).max(32);

/**
 * The only note fields a guest or an agent ever sees — no `share_link_id`, no `project_id`, and
 * no raw `author_label` either: `author` is the same label with any machine-facing
 * prefix (`agent:`) stripped and the anonymous marker folded to `null`, and `mine` is the
 * ownership rule the caller cannot compute itself (docs/02 §5.1).
 */
export const shareNoteSchema = z.object({
  id: uuidSchema,
  body_md: z.string(),
  category: noteCategorySchema,
  tags: z.array(z.string()),
  author_kind: noteAuthorKindSchema,
  /** Display name, `agent:` prefix stripped; `null` for an anonymous guest. */
  author: z.string().max(96).nullable(),
  /** `note.share_link_id === link.id && note.author_label === <requester's own identity>`. */
  mine: z.boolean(),
  created_at: isoDatetimeSchema,
  updated_at: isoDatetimeSchema,
});
export type ShareNote = z.infer<typeof shareNoteSchema>;

/** `GET /api/share/[token]/notes` — newest first. */
export const shareNotesListResponseSchema = z.object({
  notes: z.array(shareNoteSchema),
});
export type ShareNotesListResponse = z.infer<typeof shareNotesListResponseSchema>;

/**
 * `X-Author`: a guest's own display name, sent instead of an `X-Agent-Name` when a
 * human — not an agent — wants their notes attributed and editable across a session. Read on
 * every notes route (`GET`, `PATCH`, `DELETE`); the create route reads the same shape from the
 * body's `author` below. Validated, unlike `X-Agent-Name`, because it is *stored* verbatim as
 * `author_label` (an agent's header is only ever stored behind the `agent:` prefix it cannot
 * forge its way out of).
 */
export const AUTHOR_HEADER = "x-author";
/** Same budget as `AGENT_NAME_MAX` below — both end up in the 96-char `author_label` check. */
export const AUTHOR_NAME_MAX = 64;

/**
 * A name that must never validate, wherever author input is read from (this schema for the
 * body's `author`, or `src/lib/share/notes.ts`'s `guestAuthorFromHeader` for `X-Author`).
 *
 * A colon is how the two *machine* labels are spelled — `agent:<name>` and the anonymous
 * sentinel — and the regex below already excludes it; this restates that as an explicit,
 * reusable check rather than relying solely on "the pattern happens not to allow it", because a
 * caller that skips the schema (the header path does, to keep `X-Agent-Name`-style hygiene
 * rather than a hard rejection) must apply exactly the same rule by hand.
 * `link` is reserved on top of that: it once was the anonymous sentinel. That
 * sentinel to an unrepresentable value, and retiring a word only works if nobody can claim it
 * back as their own name and collide with every anonymous note the old scheme ever produced.
 */
export function isValidAuthorName(name: string): boolean {
  return !name.includes(":") && name.toLowerCase() !== "link";
}

/** Letters (incl. accented, docs/09: "Alex"), digits, spaces, `.`, `_`, `-`. */
export const authorInputSchema = z
  .string()
  .trim()
  .min(1)
  .max(AUTHOR_NAME_MAX)
  .regex(/^[\p{L}\p{N} ._-]+$/u, "author must be letters, digits, space, '.', '_' or '-'")
  .refine(isValidAuthorName, { message: "author name is reserved" });

/** `POST /api/share/[token]/notes`. */
export const shareCreateNoteRequestSchema = z.object({
  body_md: z.string().min(1).max(NOTE_BODY_MAX),
  category: noteCategorySchema.default("note"),
  tags: noteTagsInputSchema.default([]),
  /** Absent → `api` (an agent or a script). `text`/`voice` is the browser saying how it captured it. */
  source: noteClientSourceSchema.optional(),
  /**
   * The guest's own name, so their notes are `mine` on a later visit without an
   * `X-Agent-Name`. `X-Agent-Name` wins when both are present (docs/02 §5.1).
   */
  author: authorInputSchema.optional(),
});
export type ShareCreateNoteRequest = z.infer<typeof shareCreateNoteRequestSchema>;

/** `PATCH /api/share/[token]/notes/[noteId]` — a patch, so every field is optional. */
export const shareUpdateNoteRequestSchema = z
  .object({
    body_md: z.string().min(1).max(NOTE_BODY_MAX).optional(),
    category: noteCategorySchema.optional(),
    tags: noteTagsInputSchema.optional(),
  })
  .refine(
    (input) =>
      input.body_md !== undefined || input.category !== undefined || input.tags !== undefined,
    { message: "nothing to update", path: ["body_md"] },
  );
export type ShareUpdateNoteRequest = z.infer<typeof shareUpdateNoteRequestSchema>;

export const shareNoteParamsSchema = z.object({
  token: shareTokenSchema,
  noteId: uuidSchema,
});
export type ShareNoteParams = z.infer<typeof shareNoteParamsSchema>;

/** `DELETE /api/share/[token]/notes/[noteId]`. */
export const shareDeleteNoteResponseSchema = z.object({ ok: z.literal(true) });
export type ShareDeleteNoteResponse = z.infer<typeof shareDeleteNoteResponseSchema>;

/**
 * `X-Agent-Name`: an agent identifying itself on a note it writes. Display only — it
 * is never an authorisation input, the token is. Capped at 64 chars so `agent:<name>` fits the
 * 96-char `author_label` check with room to spare.
 */
export const AGENT_NAME_HEADER = "x-agent-name";
export const AGENT_NAME_MAX = 64;

/**
 * The default window for a link minted with `can_notes` and no expiry of its own: a guest
 * who writes notes needs hours, not weeks. A read/complete link is unaffected: it still defaults to
 * never expiring, exactly as every older link does.
 */
export const SHARE_NOTES_DEFAULT_HOURS = 3;

/* --------------------------- admin server actions ------------------------- */

export const createShareLinkInputSchema = z
  .object({
    label: z.string().min(1).max(120),
    scope: shareScopeSchema,
    project_id: uuidSchema.optional(),
    task_ids: z.array(uuidSchema).min(1).max(200).optional(),
    can_complete: z.boolean().default(true),
    expires_at: isoDatetimeSchema.nullable().default(null),
    /**
     * May the holder read and write the project's notes? A second, independent grant
     * beside `can_complete`, `false` by default so nothing minted before this existed changes.
     */
    can_notes: z.boolean().default(false),
    /**
     * An expiry expressed as a window rather than an instant
     * ("for 3 hours"): a preset button cannot know the wall clock the
     * server will use. Resolved to `expires_at` by `createShareLink`; when both are given,
     * `expires_at` wins (it is the more specific statement). 1 hour to 90 days.
     */
    expires_in_hours: z
      .number()
      .int()
      .min(1)
      .max(24 * 90)
      .optional(),
  })
  .refine(
    (input) =>
      input.scope === "project" ? Boolean(input.project_id) : Boolean(input.task_ids?.length),
    {
      message: "scope 'project' requires project_id; scope 'task_list' requires task_ids",
      path: ["scope"],
    },
  );
export type CreateShareLinkInput = z.infer<typeof createShareLinkInputSchema>;

/** The raw token is returned once, at creation, and never stored. */
export const createShareLinkResultSchema = z.object({
  id: uuidSchema,
  token: shareTokenSchema,
  url: z.url(),
});
export type CreateShareLinkResult = z.infer<typeof createShareLinkResultSchema>;

export const revokeShareLinkInputSchema = z.object({
  id: uuidSchema,
});
export type RevokeShareLinkInput = z.infer<typeof revokeShareLinkInputSchema>;
