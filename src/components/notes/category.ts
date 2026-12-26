/**
 * The five note categories as the UI shows them (docs/01 §9.10, docs/03 §1).
 *
 * Only brand tokens: Teal is "this was decided and it holds", Orange is "this is an idea in
 * flight", Terracotta is "this is a problem" — the same vocabulary the canvas uses for urgency.
 * `note` and `meeting` are records rather than signals, so they stay muted; if everything is
 * coloured, nothing is.
 */
import { ownerLabel } from "@/i18n/config";
import { tr } from "@/i18n/work";
import type { NoteCategory } from "@/lib/contracts/share";

export const NOTE_CATEGORIES: readonly NoteCategory[] = [
  "note",
  "decision",
  "meeting",
  "idea",
  "issue",
];

export const CATEGORY_LABEL: Record<NoteCategory, string> = {
  note: tr("Note"),
  decision: tr("Decision"),
  meeting: tr("Meeting"),
  idea: tr("Idea"),
  issue: tr("Problem"),
};

export const CATEGORY_CLASS: Record<NoteCategory, string> = {
  note: "border-border text-text-muted",
  decision: "border-teal/60 text-teal",
  meeting: "border-border text-text-muted",
  idea: "border-orange/60 text-orange",
  issue: "border-terracotta/60 text-terracotta",
};

/**
 * The same quiet chip `TagChip` renders, minus the per-tag colour. ADR-0022 D1–D2: 12 px,
 * sans, sentence case; it used to be 10 px mono capitals.
 */
export const CHIP_BASE =
  "inline-flex max-w-[12rem] items-center gap-1 truncate rounded-control border px-2 text-xs leading-5";

/** The category as words, in its tone, for a line of metadata (no border: not a pill). */
export const CATEGORY_TEXT: Record<NoteCategory, string> = {
  note: "text-text-muted",
  decision: "text-teal",
  meeting: "text-text-muted",
  idea: "text-orange",
  issue: "text-terracotta",
};

/**
 * `author_kind` + `author_label` → one short label (docs/01 §9.10: the label is display only).
 * The admin is "Alex" (`actorLabel`'s word, it used to read "admin"). The anonymous
 * sentinel (`:anonymous`) becomes "anónimo"; the older shape,
 * `link:<uuid>`, still renders as `link 4f2a…` for any note written before that migration — the
 * full id was always noise, the point of the label is only ever "this did not come from me".
 *
 * The door a note came through is part of its label. A share link's holder can
 * send `X-Agent-Name: atlas`, and the row it writes (`agent:atlas`) is byte for byte the row the
 * Agent API writes for the key named "atlas"; only `share_link_id` tells them apart. So an agent
 * note that came through a link reads "Agente (link): atlas", and only a note with no link (the
 * Agent API, a key the owner made) reads "Agente: atlas".
 */
export function authorLabel(note: {
  readonly author_kind: string;
  readonly author_label: string;
  /** Set when the note came through a share link (`/api/share/<token>/notes`). */
  readonly share_link_id?: string | null;
}): string {
  if (note.author_kind === "admin") return ownerLabel();
  // The sentinels are interpreted only for the kind that can carry them: `:anonymous` and
  // `link:…` on a guest note. A typed name that happens to look like one is never read as one.
  if (note.author_kind === "guest") {
    if (note.author_label === ":anonymous") return tr("anonymous");
    if (note.author_label.startsWith("link:")) {
      return `link ${note.author_label.slice(5, 11)}…`;
    }
  }
  // A guest or an agent chooses its own name on a share link (`author`, `X-Agent-Name`). Whatever
  // is typed is shown with a prefix that says what it is, never on its own and never through
  // `actorLabel`: only `author_kind === "admin"` reads as the owner. No denylist of names (it can be
  // dodged with look-alikes): the prefix is unconditional, and the name is normalised first.
  if (note.author_kind === "agent") {
    // The stored label is `agent:<name>`: exactly one prefix is the machine's, the rest is typed.
    const raw = note.author_label.startsWith("agent:")
      ? note.author_label.slice(6)
      : note.author_label;
    const name = displayName(raw);
    const kind = viaLink(note) ? tr("Agent (link)") : tr("Agent");
    return name.length === 0 ? kind : `${kind}: ${name}`;
  }
  const name = displayName(note.author_label);
  return name.length === 0 ? tr("Guest") : tr("Guest: {name}", { name });
}

/** A note written through a share link, whoever claims to have written it. */
function viaLink(note: { readonly share_link_id?: string | null }): boolean {
  return note.share_link_id !== null && note.share_link_id !== undefined;
}

/**
 * A name as typed (a guest's `author`, an agent's `X-Agent-Name`), shown with its prefix and never
 * read for the storage sentinels (`:anonymous`, `link:…`, `agent:…`): the guest page has no
 * sentinel to interpret, so nothing typed may reach a branch that does.
 */
export function typedAuthorLabel(kind: string, typed: string): string {
  if (kind === "admin") return ownerLabel();
  const name = displayName(typed);
  if (kind === "agent") return name.length === 0 ? tr("Agent") : tr("Agent: {name}", { name });
  return name.length === 0 ? tr("Guest") : tr("Guest: {name}", { name });
}

/**
 * Letters that draw nothing: the Hangul fillers (U+115F, U+1160, U+3164 and the half-width
 * U+FFA0) and the blank Braille pattern (U+2800). Unicode calls them letters, not format
 * characters, so `\p{Cf}` keeps them; they can pad a name or hide a gap inside one.
 */
const INVISIBLE_LETTERS = /[\u115F\u1160\u3164\uFFA0\u2800]/gu;

/**
 * A caller-supplied name, made safe to show: NFKC (full-width and compatibility look-alikes fold
 * to their plain forms) and every Unicode format character removed (`\p{Cf}`: zero-width space and
 * joiners, soft hyphen, bidi marks), so "ad<ZWSP>min" cannot hide behind the prefix's absence.
 *
 * Also the letters that draw nothing (above), and every line break (U+2028/U+2029,
 * control characters) folds to one space: a forced break used to push the rest of a name onto a
 * line of its own, away from its prefix ("Convidado: x" / "Alex").
 */
export function displayName(raw: string): string {
  return raw
    .normalize("NFKC")
    .replace(/\p{Cf}/gu, "")
    .replace(INVISIBLE_LETTERS, "")
    .replace(/[\s\p{Cc}\p{Zl}\p{Zp}]+/gu, " ")
    .trim();
}
