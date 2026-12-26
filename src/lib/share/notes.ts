/**
 * Project notes over a share link — docs/02 §5.1 (ADR-0008 addendum).
 *
 * A person or an AI agent with the link can add and edit notes for as long as the link lasts.
 *
 * Same shape and the same rules as `./service.ts`, which is the point: one token verification
 * (`loadLink`), one rate limiter, one error vocabulary, one outcome envelope. The differences are
 * the three this feature actually needs:
 *
 *  - **a second grant.** `can_complete` is "may tick a task"; `can_notes` is "may read and write
 *    the project's notes". A note-taking link usually should not be able to close anything, so a
 *    link that lacks `can_notes` gets a 403 on every route here, including the read;
 *  - **project scope only.** A note belongs to a project, so a `task_list` link has nothing to
 *    write to and is refused rather than silently given the first task's project;
 *  - **authorship.** A caller that sends `X-Agent-Name` is recorded as `agent:<name>` — display
 *    only, never validated beyond header hygiene, because it is never an authorisation input on
 *    its own (the token is) and it is always stored behind a prefix a guest-supplied name is not
 *    permitted to contain. Anyone else is recorded under their own name (`author` in the body on
 *    `POST`, `X-Author` everywhere else) or, absent one, the fixed anonymous label — and *that*
 *    name **is** validated (`authorInputSchema`), because unlike the agent header it is stored
 *    verbatim and compared against on every later request (see "ownership" below).
 *
 * Ownership is `project_notes.share_link_id`, `author_kind` **and** `author_label`
 * together: a link may correct only the notes *it itself* wrote, under the identity it wrote them
 * as. That is deliberately narrower than "notes of this project", because the same link can read
 * the admin's notes (that is the shared context an agent is being handed) and must not be able to
 * rewrite them — and narrower still than the old "any note this link produced", because a link
 * handed to more than one person (a token pasted into a group chat, or into two agents' prompts)
 * must not let one holder edit what another wrote through the very same link. The identity is
 * resolved the same way on every route by one function, `resolveAuthor` below, so "who wrote this"
 * and "who is asking" can never be computed two different ways.
 *
 * Two things make that identity unforgeable: `authorInputSchema` rejects a colon outright (the one
 * character `agent:<name>` and the anonymous sentinel both depend on), and the anonymous sentinel
 * itself is a value the schema can never produce — a plain guest can never type their way into
 * either bucket.
 *
 * No `task_events` are written: a note is project-level and `task_events.task_id` is `not null`
 * (docs/01 §3). `share_links.uses` / `last_used_at` are still bumped, so a note-only link still
 * shows activity in the admin's share dialog.
 */
import { parseJsonBody } from "@/lib/agent-api/http";
import {
  AGENT_NAME_HEADER,
  AGENT_NAME_MAX,
  authorInputSchema,
  AUTHOR_HEADER,
  shareCreateNoteRequestSchema,
  shareUpdateNoteRequestSchema,
  uuidSchema,
  type ShareDeleteNoteResponse,
  type ShareNote,
  type ShareNotesListResponse,
} from "@/lib/contracts";
import { normaliseTags } from "@/lib/notes/tags";
import { constantTimeEqual } from "@/lib/crypto/hash";

import { ShareError } from "./errors";
import { guestCookie, hashGuestToken, mintGuestToken, readGuestToken } from "./guest-token";
import type { ProjectNote, ShareLink } from "./repository";
import {
  enforceRateLimit,
  failure,
  loadLink,
  requestContext,
  type ShareDeps,
  type ShareOutcome,
} from "./service";

/**
 * How many notes one `GET` returns. High enough that a project's whole history fits in practice,
 * low enough that a link handed to an agent can never be turned into a bulk export of unbounded
 * size. The index (`project_id, created_at desc`) makes the cap free.
 */
export const SHARE_NOTES_LIMIT = 200;

/* -------------------------------------------------------------------------- */
/* Guards                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * The link's project, or a 403. Both failures are `forbidden` rather than `not_found`: the holder
 * already proved possession of a valid token, so "this link is not for notes" is an answer they
 * are entitled to and leaks nothing about which projects exist.
 */
function notesProject(link: ShareLink): string {
  if (!link.can_notes) throw ShareError.forbidden("This link cannot read or write notes");
  if (link.scope !== "project" || link.project_id === null) {
    throw ShareError.forbidden("Notes need a project-scoped link");
  }
  return link.project_id;
}

/**
 * The fixed label an anonymous requester writes and is matched against. Deliberately a value
 * `authorInputSchema` can never produce — a leading colon is outside its character class — rather
 * than the older shape, the literal string `"link"`: a guest who happened to type that as
 * their own name would otherwise land in the very same ownership bucket as every anonymous note on
 * the link. An unrepresentable sentinel makes that collision impossible, not merely unlikely, and
 * `authorInputSchema` reserves the retired word `"link"` on top of that so it stays retired.
 */
export const ANONYMOUS_AUTHOR_LABEL = ":anonymous";

export interface NoteAuthor {
  readonly author_kind: "guest" | "agent";
  readonly author_label: string;
}

/** The identity nobody named — `share_link_id` alone still scopes it to one link. */
export const ANONYMOUS_AUTHOR: NoteAuthor = {
  author_kind: "guest",
  author_label: ANONYMOUS_AUTHOR_LABEL,
};

/**
 * Folds a header value into something safe to compare: newlines and control characters become
 * spaces, inner whitespace collapses, and the result is capped at `AGENT_NAME_MAX`. Shared by
 * `X-Agent-Name` and `X-Author` as the first pass; only the latter is validated any further below.
 * Folded by code point rather than by a control-character regex: the intent ("anything that is not
 * printable becomes a space") is the same and it survives a copy-paste between editors.
 */
function sanitiseHeaderValue(raw: string): string {
  const folded = Array.from(raw, (char) => {
    const code = char.codePointAt(0) ?? 0;
    return code < 0x20 || (code >= 0x7f && code <= 0x9f) ? " " : char;
  }).join("");

  return folded.replace(/\s+/g, " ").trim().slice(0, AGENT_NAME_MAX).trim();
}

/**
 * `X-Agent-Name`. Absent, blank or unusable → `null`, and the caller falls through to the next
 * identity source. Loose on purpose: it is never stored as-is, only behind the `agent:` prefix
 * `resolveAuthor` adds, and a guest-supplied name is never allowed to contain the colon that would
 * let it forge its way into that same shape (see `guestAuthorFromHeader`).
 */
export function agentNameFrom(request: Request): string | null {
  const raw = request.headers.get(AGENT_NAME_HEADER);
  if (raw === null) return null;
  const name = sanitiseHeaderValue(raw);
  return name.length === 0 ? null : name;
}

/**
 * `X-Author` — a guest's own name, read on every route. Run through the very same
 * `authorInputSchema` a `POST` body's `author` is validated by, not just header hygiene: without
 * that, a header could carry a colon or the retired word `"link"` and forge its way into another
 * caller's ownership bucket — `agent:<name>`, or the anonymous sentinel — which is exactly the
 * thing `X-Agent-Name` is allowed to skip, precisely because it can never do that.
 */
export function guestAuthorFromHeader(request: Request): string | null {
  const raw = request.headers.get(AUTHOR_HEADER);
  if (raw === null) return null;
  const parsed = authorInputSchema.safeParse(sanitiseHeaderValue(raw));
  return parsed.success ? parsed.data : null;
}

/**
 * The one place authorship is decided (docs/02 §5.1), for every route: `X-Agent-Name` first, then
 * a guest's own name (`X-Author`, or — `POST` only — the request body's already-validated
 * `author`), then the fixed anonymous identity. One function for every route rather than one per
 * route, so "who wrote this note" and "who is asking to edit it" can never be computed two
 * different ways and quietly drift apart.
 */
export function resolveAuthor(request: Request, body?: { author?: string }): NoteAuthor {
  const agentName = agentNameFrom(request);
  if (agentName !== null) return { author_kind: "agent", author_label: `agent:${agentName}` };

  const guestName = guestAuthorFromHeader(request) ?? body?.author ?? null;
  if (guestName !== null) return { author_kind: "guest", author_label: guestName };

  return ANONYMOUS_AUTHOR;
}

/**
 * The friendly label a guest or agent sees: the machine-facing `agent:` prefix is
 * stripped (the kind is already in `author_kind`), and the anonymous sentinel folds to `null`
 * rather than being shown as-is. An admin's `author_label` ("admin") passes through unchanged —
 * there is no prefix to strip.
 */
function displayAuthor(note: Pick<ProjectNote, "author_kind" | "author_label">): string | null {
  if (note.author_label === ANONYMOUS_AUTHOR_LABEL) return null;
  if (note.author_kind === "agent" && note.author_label.startsWith("agent:")) {
    return note.author_label.slice("agent:".length);
  }
  return note.author_label;
}

/**
 * ADR-0011 — who is asking, and the proof of it. `author` is display only; ownership is
 * decided by `tokenHash`. A write (`mint`) with no token mints one and returns the `Set-Cookie`
 * that installs it; a read/update/delete never mints, so it can only prove a token it already
 * holds. Without a configured pepper nothing can be hashed, so ownership is impossible — fail
 * closed by leaving `tokenHash` null (every `isMine` is then false).
 */
export interface NoteRequester {
  readonly author: NoteAuthor;
  readonly tokenHash: string | null;
  readonly setCookie: string | null;
}

function resolveRequester(
  deps: ShareDeps,
  request: Request,
  body: { author?: string } | undefined,
  mint: boolean,
): NoteRequester {
  const author = resolveAuthor(request, body);
  const pepper = deps.pepper;

  const existing = readGuestToken(request);
  if (existing !== null && pepper !== undefined) {
    return { author, tokenHash: hashGuestToken(existing, pepper), setCookie: null };
  }

  if (!mint || pepper === undefined) return { author, tokenHash: null, setCookie: null };

  const raw = mintGuestToken();
  return {
    author,
    tokenHash: hashGuestToken(raw, pepper),
    setCookie: guestCookie(raw, process.env.NODE_ENV === "production"),
  };
}

/**
 * Ownership: the note must carry this link's id **and** the hash of the exact token the
 * requester presented. `author_label` is never an input any more. Compared in constant time, and a
 * null requester token (no cookie) or a null stored hash (legacy/agent row) never matches.
 */
function isMine(
  note: Pick<ProjectNote, "share_link_id" | "author_token_hash">,
  link: Pick<ShareLink, "id">,
  tokenHash: string | null,
): boolean {
  if (tokenHash === null || note.author_token_hash === null) return false;
  return note.share_link_id === link.id && constantTimeEqual(note.author_token_hash, tokenHash);
}

/**
 * Strips a stored note to the fields `shareNoteSchema` allows a guest to see, plus the two
 * per-caller facts neither `PostgREST` nor the row itself can answer alone: `author` (the
 * `author_label`, cleaned up for display) and `mine` — evaluated against *this* request's own
 * identity (`requester`), not the note's author.
 */
export function toShareNoteDto(
  note: ProjectNote,
  link: Pick<ShareLink, "id">,
  tokenHash: string | null,
): ShareNote {
  return {
    id: note.id,
    body_md: note.body_md,
    category: note.category,
    tags: note.tags,
    // Both columns are `text` + check in Postgres, so the generated type is `string`; the cast is
    // the one place that re-states the check constraint as the contract's union.
    author_kind: note.author_kind as ShareNote["author_kind"],
    author: displayAuthor(note),
    mine: isMine(note, link, tokenHash),
    created_at: note.created_at,
    updated_at: note.updated_at,
  };
}

/**
 * The note this link is allowed to *edit*: it must exist, belong to the link's project, carry the
 * link's own id, **and** carry the requester's own identity (`author_kind` *and*
 * `author_label`, not the label string alone) — the same rule `isMine` computes for display,
 * enforced here instead of merely shown. A note of another project is a 404 (it is not in scope at
 * all); a note of the right project and the right link but written by somebody else through it is
 * a 403, because the holder can see it in the list and a 404 would just be confusing.
 */
async function loadOwnNote(
  deps: ShareDeps,
  link: ShareLink,
  projectId: string,
  noteId: string,
  tokenHash: string | null,
): Promise<ProjectNote> {
  // `:noteId` is user input: a non-uuid segment must be a 404 here, not a PostgREST 500.
  if (!uuidSchema.safeParse(noteId).success) throw ShareError.notFound("Note not found");

  const note = await deps.repo.getProjectNote(noteId);
  if (note === null || note.project_id !== projectId) throw ShareError.notFound("Note not found");
  if (!isMine(note, link, tokenHash)) {
    throw ShareError.forbidden("This note was not created by you through this link");
  }
  return note;
}

/* -------------------------------------------------------------------------- */
/* Handlers (throwing form)                                                   */
/* -------------------------------------------------------------------------- */

/**
 * `GET /api/share/[token]/notes` — the link's project's notes, newest first. `mine` on each one is
 * computed against *this* request's own identity (`X-Agent-Name` / `X-Author`): a guest
 * who has not said who they are yet sees the same anonymous view the server-rendered page did.
 */
export async function listShareNotes(
  deps: ShareDeps,
  request: Request,
  token: string,
): Promise<{ link: ShareLink; body: ShareNotesListResponse }> {
  const ctx = requestContext(request, token);
  enforceRateLimit(deps, ctx, "read");

  const link = await loadLink(deps, token);
  const projectId = notesProject(link);
  const { tokenHash } = resolveRequester(deps, request, undefined, false);
  const notes = await deps.repo.listProjectNotes(projectId, SHARE_NOTES_LIMIT);

  return {
    link,
    body: { notes: notes.map((note) => toShareNoteDto(note, link, tokenHash)) },
  };
}

/**
 * `POST /api/share/[token]/notes`. Authorship: `X-Agent-Name` first, then the body's
 * `author`, then anonymous — see `resolveAuthor`.
 */
export async function createShareNote(
  deps: ShareDeps,
  request: Request,
  token: string,
): Promise<{ link: ShareLink; note: ShareNote; setCookie: string | null }> {
  const ctx = requestContext(request, token);
  enforceRateLimit(deps, ctx, "write");

  const link = await loadLink(deps, token);
  const projectId = notesProject(link);

  // After the guards, so a link that may not write notes never reaches the body parser.
  const body = await parseJsonBody(request, shareCreateNoteRequestSchema);
  // `mint: true`: the first write from this visitor installs the ownership cookie.
  const requester = resolveRequester(deps, request, body, true);
  const at = deps.now().toISOString();

  const stored = await deps.repo.insertProjectNote({
    project_id: projectId,
    body_md: body.body_md,
    category: body.category,
    tags: normaliseTags(body.tags),
    // `api` unless the caller says how it captured the text — a browser typing into the guest
    // page sends `text`, a dictation sends `voice`, a script sends nothing.
    source: body.source ?? "api",
    ...requester.author,
    author_token_hash: requester.tokenHash,
    share_link_id: link.id,
    created_at: at,
    updated_at: at,
  });

  await deps.repo.touchLinkUse(link.id, at);
  return {
    link,
    note: toShareNoteDto(stored, link, requester.tokenHash),
    setCookie: requester.setCookie,
  };
}

/** `PATCH /api/share/[token]/notes/[noteId]` — only a note this link wrote as this identity. */
export async function updateShareNote(
  deps: ShareDeps,
  request: Request,
  token: string,
  noteId: string,
): Promise<{ link: ShareLink; note: ShareNote }> {
  const ctx = requestContext(request, token);
  enforceRateLimit(deps, ctx, "write");

  const link = await loadLink(deps, token);
  const projectId = notesProject(link);
  const { tokenHash } = resolveRequester(deps, request, undefined, false);
  const existing = await loadOwnNote(deps, link, projectId, noteId, tokenHash);

  const body = await parseJsonBody(request, shareUpdateNoteRequestSchema);
  const updated = await deps.repo.updateProjectNote(existing.id, {
    ...(body.body_md === undefined ? {} : { body_md: body.body_md }),
    ...(body.category === undefined ? {} : { category: body.category }),
    ...(body.tags === undefined ? {} : { tags: normaliseTags(body.tags) }),
  });

  await deps.repo.touchLinkUse(link.id, deps.now().toISOString());
  return { link, note: toShareNoteDto(updated, link, tokenHash) };
}

/** `DELETE /api/share/[token]/notes/[noteId]` — only a note this link wrote as this identity. */
export async function deleteShareNote(
  deps: ShareDeps,
  request: Request,
  token: string,
  noteId: string,
): Promise<{ link: ShareLink; body: ShareDeleteNoteResponse }> {
  const ctx = requestContext(request, token);
  enforceRateLimit(deps, ctx, "write");

  const link = await loadLink(deps, token);
  const projectId = notesProject(link);
  const { tokenHash } = resolveRequester(deps, request, undefined, false);
  const existing = await loadOwnNote(deps, link, projectId, noteId, tokenHash);

  await deps.repo.deleteProjectNote(existing.id);
  await deps.repo.touchLinkUse(link.id, deps.now().toISOString());

  return { link, body: { ok: true } };
}

/* -------------------------------------------------------------------------- */
/* Outcome wrappers (used by the route handlers)                              */
/* -------------------------------------------------------------------------- */

/** `./service.ts`'s `failure`, with the note id folded into the log line. */
function noteFailure(route: string, noteId: string | null, error: unknown): ShareOutcome<never> {
  const outcome = failure(route, null, error);
  return { ...outcome, log: { ...outcome.log, note_id: noteId } };
}

export async function handleShareNotesList(
  deps: ShareDeps,
  request: Request,
  token: string,
): Promise<ShareOutcome<ShareNotesListResponse>> {
  const route = "share.notes.list";
  try {
    const { link, body } = await listShareNotes(deps, request, token);
    return {
      status: 200,
      body,
      headers: {},
      log: { route, status: 200, link_id: link.id, task_id: null, error: null },
    };
  } catch (error) {
    return noteFailure(route, null, error);
  }
}

export async function handleShareNoteCreate(
  deps: ShareDeps,
  request: Request,
  token: string,
): Promise<ShareOutcome<ShareNote>> {
  const route = "share.notes.create";
  try {
    const { link, note, setCookie } = await createShareNote(deps, request, token);
    return {
      status: 201,
      body: note,
      // The ownership token is delivered as an HttpOnly cookie, never in the body.
      headers: setCookie === null ? {} : { "set-cookie": setCookie },
      log: { route, status: 201, link_id: link.id, task_id: null, note_id: note.id, error: null },
    };
  } catch (error) {
    return noteFailure(route, null, error);
  }
}

export async function handleShareNoteUpdate(
  deps: ShareDeps,
  request: Request,
  token: string,
  noteId: string,
): Promise<ShareOutcome<ShareNote>> {
  const route = "share.notes.update";
  try {
    const { link, note } = await updateShareNote(deps, request, token, noteId);
    return {
      status: 200,
      body: note,
      headers: {},
      log: { route, status: 200, link_id: link.id, task_id: null, note_id: note.id, error: null },
    };
  } catch (error) {
    return noteFailure(route, noteId, error);
  }
}

export async function handleShareNoteDelete(
  deps: ShareDeps,
  request: Request,
  token: string,
  noteId: string,
): Promise<ShareOutcome<ShareDeleteNoteResponse>> {
  const route = "share.notes.delete";
  try {
    const { link, body } = await deleteShareNote(deps, request, token, noteId);
    return {
      status: 200,
      body,
      headers: {},
      log: { route, status: 200, link_id: link.id, task_id: null, note_id: noteId, error: null },
    };
  } catch (error) {
    return noteFailure(route, noteId, error);
  }
}
