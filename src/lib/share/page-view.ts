/**
 * What `/share/[token]` renders when the link may also carry notes (docs/02 §5.1).
 *
 * Deliberately *not* a change to `ShareView`. That type is the frozen body of
 * `GET /api/share/[token]` (docs/02 §5, frozen after M0): adding fields to it would change a
 * published contract for every existing consumer, and the guest page is not a consumer of that
 * route — it renders on the server from the same service. So the page gets its own, wider shape
 * here, composed from the two halves that already exist:
 *
 *   `resolveShare` (`./service.ts`)  +  `listProjectNotes` (the repository, as `./notes.ts` reads it)
 *
 * This module, and not `service.ts`, is where they meet, because `notes.ts` already imports
 * `service.ts`; folding the notes read into the service would close that import into a cycle.
 *
 * The notes are loaded only for a link that is `can_notes` **and** `project`-scoped — the exact
 * guard `notesProject` enforces on the API — and they are projected through the same
 * `toShareNoteDto`, so the page can never render a field the JSON route would have stripped.
 *
 * `mine` on this first render is always computed against the anonymous identity: the
 * server has no way to know a browser's `localStorage` name before it has hydrated. `GuestNotes`
 * refetches `GET /notes` with `X-Author` once it reads that name, which corrects `mine` and
 * `author` for the identity the guest actually holds.
 */
import type { ShareNote, ShareView } from "@/lib/contracts";

import { SHARE_NOTES_LIMIT, toShareNoteDto } from "./notes";
import {
  classifyShareFailure,
  resolveShare,
  type ShareDeps,
  type ShareRequestContext,
  type ShareResolutionFailure,
} from "./service";

export interface SharePageView extends ShareView {
  /** `share_links.can_notes` — may this holder read *and* write the project's notes? */
  readonly can_notes: boolean;
  /** Newest first, capped like the API's. Empty whenever `can_notes` is false. */
  readonly notes: readonly ShareNote[];
}

export type SharePageResolution = { kind: "ok"; view: SharePageView } | ShareResolutionFailure;

/**
 * The guest page's resolver: the task view plus, when the link allows it, the project's notes.
 * A failure to read the notes is not a failure of the page — the tasks are still the point — so
 * it degrades to "no notes" rather than to a 500.
 */
export async function resolveSharePage(
  deps: ShareDeps,
  ctx: ShareRequestContext,
): Promise<SharePageResolution> {
  try {
    const { link, view } = await resolveShare(deps, ctx);
    const canNotes = link.can_notes && link.scope === "project" && link.project_id !== null;

    const notes: readonly ShareNote[] =
      canNotes && link.project_id !== null
        ? (await deps.repo.listProjectNotes(link.project_id, SHARE_NOTES_LIMIT)).map((note) =>
            // The server render has no guest cookie to compare against, so every note is
            // `mine: false` here; `GuestNotes` re-fetches and the ownership cookie corrects it.
            toShareNoteDto(note, link, null),
          )
        : [];

    return { kind: "ok", view: { ...view, can_notes: canNotes, notes } };
  } catch (error) {
    return classifyShareFailure(error);
  }
}
