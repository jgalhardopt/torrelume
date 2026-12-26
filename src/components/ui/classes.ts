/**
 * Class strings for the controls every page has: buttons, fields, field labels.
 * Strings rather than components so they fit a `<button>`, a `<Link>`, an `<a>`, a `<summary>`
 * or a `<select>` alike. Built on the `control` / `label` utilities in `globals.css`:
 * 36 px high on desktop, at least 44 px under a finger, sentence case, sans, never wrapping.
 *
 *   <button className={BUTTON_PRIMARY}>Guardar</button>
 *   <Link href="/activity" className={BUTTON}>Atividade</Link>
 */
import { cx } from "./cx";

/** The focus ring every control shares (docs/03: kept as it was, Teal). */
export const FOCUS_RING =
  "outline-none focus-visible:ring-2 focus-visible:ring-teal focus-visible:ring-offset-2 focus-visible:ring-offset-bg";

const BUTTON_BASE = cx(
  "control inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-control border px-3 text-sm transition-colors disabled:pointer-events-none disabled:opacity-50",
  FOCUS_RING,
);

/** Secondary action: outlined, Teal on hover. */
export const BUTTON = cx(BUTTON_BASE, "border-border text-text hover:border-teal hover:text-teal");

/** The one primary action of a view: Teal-tinted. */
export const BUTTON_PRIMARY = cx(
  BUTTON_BASE,
  "border-teal/60 bg-teal/10 font-medium text-teal hover:bg-teal/20",
);

/** Only the confirming step of a destructive action (docs/03 §1: `--color-danger`). */
export const BUTTON_DANGER = cx(
  BUTTON_BASE,
  "border-danger/60 bg-danger/10 text-danger hover:bg-danger/20",
);

/** A low-weight action inside a row or a toolbar: no border until hovered. */
export const BUTTON_QUIET = cx(
  BUTTON_BASE,
  "border-transparent text-text-muted hover:bg-surface hover:text-text",
);

/**
 * Text input, select, textarea. 16 px under a finger so iOS does not zoom into the field.
 */
export const FIELD = cx(
  "control w-full rounded-control border border-border bg-bg-elev px-2.5 py-1.5 text-sm text-text outline-none placeholder:text-text-muted focus:border-teal focus:ring-2 focus:ring-teal/40 pointer-coarse:text-base",
);

/** The label above a field: the `label` utility, as a block with a small gap. */
export const FIELD_LABEL = "label mb-1 block";
