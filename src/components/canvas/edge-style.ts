/**
 * What a connective line looks like, and the sparse override the owner may put on one.
 *
 * docs/03 §3 paints an edge from its `kind` alone. That is the right *default* and this module
 * keeps it byte-for-byte (`EDGE_PAINT` moved here unchanged), but lines have
 * to be editable — thicker, dotted, recoloured, named or silent — so every drawn line is now
 * `kind default + style override`, with `{}` meaning "exactly what docs/03 says".
 *
 * Two schemas, on purpose:
 *
 * - `edgeStyleSchema` is **strict** and guards the write (`updateEdge`, `updateBoardLink`): an
 *   unknown key or an out-of-range width is a validation failure the user gets told about;
 * - `readEdgeStyle` is **lenient** and guards the read: `project_edges.style` is `jsonb` whose
 *   only database-level guarantee is "an object" (`20260916000022`), so a row written by a newer
 *   client, by hand, or by an agent must still render. Unknown keys are ignored and a malformed
 *   value falls back to the kind default rather than blanking the line.
 *
 * Pure and dependency-free (Zod aside) so both the canvas and the Server Actions can import it:
 * a `"use server"` module may only export async functions, so the schema cannot live beside the
 * action that uses it.
 */
import { tr } from "@/i18n/canvas";
import { z } from "zod";
import type { EdgeKind } from "@/lib/contracts/common";
import { BORDER_BASE, COLOR } from "@/lib/theme/tokens";

/* -------------------------------------------------------------------------- */
/* Vocabulary                                                                  */
/* -------------------------------------------------------------------------- */

/** Stroke patterns the editor offers. `solid` is "no dasharray at all", not a dash of zeros. */
export const EDGE_DASH_VALUES = ["solid", "dashed", "dotted"] as const;
export type EdgeDash = (typeof EDGE_DASH_VALUES)[number];

/**
 * The four brand colours (docs/03 §1), spelled exactly like `tag_colour` so an edge, a tag and a
 * board name their colour the same way. No other accent colour exists on this canvas.
 */
export const EDGE_COLOUR_VALUES = ["teal", "terracotta", "orange", "muted"] as const;
export type EdgeColour = (typeof EDGE_COLOUR_VALUES)[number];

/** Three steps, not a slider: a line is a hint, a statement or a spine. */
export const EDGE_WIDTH_VALUES = [1, 2, 3] as const;
export type EdgeWidth = (typeof EDGE_WIDTH_VALUES)[number];

/** The tag palette's colours, from the theme tokens (one source, checked against globals.css). */
export const EDGE_SWATCH: Record<EdgeColour, string> = {
  teal: COLOR.teal,
  terracotta: COLOR.terracotta,
  orange: COLOR.orange,
  muted: COLOR.textMuted,
};

/** Portuguese labels for the editor's radios (docs/03: the UI speaks Portuguese). */
export const EDGE_COLOUR_LABEL: Record<EdgeColour, string> = {
  // pt-PT, as the shared tag colour labels ("Teal" was English).
  teal: tr("Teal"),
  terracotta: tr("Terracotta"),
  orange: tr("Orange"),
  muted: tr("Neutral"),
};

export const EDGE_DASH_LABEL: Record<EdgeDash, string> = {
  solid: tr("Solid"),
  dashed: tr("Dashed"),
  dotted: tr("Dotted"),
};

/**
 * One-line hint per edge kind, so the owner picking a type is told what it means rather than
 * having to remember docs/03 §3.
 */
export const EDGE_KIND_LABEL: Record<EdgeKind, string> = {
  depends_on: tr("Depends on"),
  relates_to: "Relaciona-se",
  blocks: tr("Blocks"),
};

export const EDGE_KIND_HINT: Record<EdgeKind, string> = {
  depends_on: tr("The source needs the target: dashed teal arrow."),
  relates_to: tr("Loose link, no order: faint white line."),
  blocks: tr("The source holds back the target: solid terracotta line."),
};

/** What `dash` means as an SVG `stroke-dasharray`. `solid` is the absence of one. */
const DASH_PATTERN: Record<EdgeDash, string | undefined> = {
  solid: undefined,
  dashed: "6 5",
  dotted: "1 5",
};

/* -------------------------------------------------------------------------- */
/* The override                                                                */
/* -------------------------------------------------------------------------- */

/**
 * `project_edges.style` / `board_projects.style` — every key optional, because the column stores
 * only what the owner actually changed. `show_label: false` is the one key with a meaning of its
 * own: "keep the text, stop drawing it", which is what makes the toggle non-destructive.
 */
export const edgeStyleSchema = z
  .object({
    dash: z.enum(EDGE_DASH_VALUES).optional(),
    colour: z.enum(EDGE_COLOUR_VALUES).optional(),
    width: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
    show_label: z.boolean().optional(),
  })
  .strict();

export type EdgeStyle = z.infer<typeof edgeStyleSchema>;

export const EMPTY_EDGE_STYLE: EdgeStyle = {};

const isDash = (value: unknown): value is EdgeDash =>
  (EDGE_DASH_VALUES as readonly unknown[]).includes(value);

const isColour = (value: unknown): value is EdgeColour =>
  (EDGE_COLOUR_VALUES as readonly unknown[]).includes(value);

const isWidth = (value: unknown): value is EdgeWidth =>
  (EDGE_WIDTH_VALUES as readonly unknown[]).includes(value);

/**
 * Decode one `jsonb` column into an `EdgeStyle`, keeping whatever is recognisable and silently
 * dropping the rest. Never throws and never returns `undefined`: an unreadable column paints as
 * the kind default, which is the same thing an empty one does.
 */
export function readEdgeStyle(raw: unknown): EdgeStyle {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return EMPTY_EDGE_STYLE;

  const source = raw as Record<string, unknown>;
  const style: {
    dash?: EdgeDash;
    colour?: EdgeColour;
    width?: EdgeWidth;
    show_label?: boolean;
  } = {};

  if (isDash(source.dash)) style.dash = source.dash;
  if (isColour(source.colour)) style.colour = source.colour;
  if (isWidth(source.width)) style.width = source.width;
  if (typeof source.show_label === "boolean") style.show_label = source.show_label;

  return style;
}

/* -------------------------------------------------------------------------- */
/* Resolution                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * The families of line on this canvas. The three `edge_kind` values are `project_edges` rows;
 * `board` is the `board_projects` spoke, which has no kind of its own (a membership means one
 * thing) but wears the same `style` vocabulary.
 */
export type EdgeFamily = EdgeKind | "board";

export type ResolvedEdgeStyle = {
  readonly stroke: string;
  readonly width: number;
  /** `undefined` = a solid line; React Flow omits the attribute entirely. */
  readonly dasharray: string | undefined;
  readonly opacity: number;
  /** False only when the owner toggled "Mostrar texto" off; an empty label draws nothing anyway. */
  readonly showLabel: boolean;
};

/**
 * docs/03 §3, unchanged and now in one place: `depends_on` dashed Teal-dim with an arrow ·
 * `blocks` solid Terracotta · `relates_to` faint white; `board` is the straight Teal 2 px
 * "10 6" spoke at 0.7. These are exactly the numbers the canvas painted, so a
 * graph with no `style` anywhere renders identically.
 */
export const EDGE_DEFAULTS: Record<EdgeFamily, ResolvedEdgeStyle> = {
  depends_on: {
    stroke: COLOR.tealDim,
    width: 1.5,
    dasharray: "6 5",
    opacity: 0.55,
    showLabel: true,
  },
  blocks: {
    stroke: COLOR.terracotta,
    width: 1.5,
    dasharray: undefined,
    opacity: 0.6,
    showLabel: true,
  },
  relates_to: {
    stroke: BORDER_BASE,
    width: 1.5,
    dasharray: undefined,
    opacity: 0.18,
    showLabel: true,
  },
  board: { stroke: EDGE_SWATCH.teal, width: 2, dasharray: "10 6", opacity: 0.7, showLabel: true },
};

/**
 * Raising a line's weight without also raising its opacity produces a fat ghost, so a widened
 * edge is floored at this much alpha. It only ever *raises* the kind default (a `relates_to` at
 * 0.18 is deliberately faint, and stays faint at width 1).
 */
const WIDENED_MIN_OPACITY = 0.5;

export type ResolveOptions = {
  /**
   * The stroke to use when `style.colour` is unset — the board's own colour for a spoke
   * (`TAG_SWATCH[board.colour]`). Ignored for project edges, which take theirs from the
   * kind. Passing a colour in `style` always wins: it is the owner's explicit choice.
   */
  readonly fallbackStroke?: string;
};

/**
 * `kind default + style override` → the numbers React Flow draws with.
 *
 * Pure, total, and identical to the default painting whenever `style` is empty — which is the
 * property `edge-style.test.ts` pins, because every row in the database starts that way.
 */
export function resolveEdgeStyle(
  family: EdgeFamily,
  style: EdgeStyle = EMPTY_EDGE_STYLE,
  options: ResolveOptions = {},
): ResolvedEdgeStyle {
  const base = EDGE_DEFAULTS[family];

  const stroke =
    style.colour === undefined
      ? (options.fallbackStroke ?? base.stroke)
      : EDGE_SWATCH[style.colour];

  const width = style.width ?? base.width;
  const dasharray = style.dash === undefined ? base.dasharray : DASH_PATTERN[style.dash];
  const opacity =
    style.width !== undefined && style.width > base.width
      ? Math.max(base.opacity, WIDENED_MIN_OPACITY)
      : base.opacity;

  return { stroke, width, dasharray, opacity, showLabel: style.show_label !== false };
}

/**
 * Is there text to draw? "No text" is an empty input, a whitespace-only one, a `null` column or
 * the toggle turned off — all four have to answer the same way, in one place, so the canvas and
 * the editor never disagree about whether a line is named.
 */
export const edgeLabelText = (
  label: string | null | undefined,
  style: EdgeStyle,
): string | null => {
  if (style.show_label === false) return null;
  const text = (label ?? "").trim();
  return text.length === 0 ? null : text;
};

/** Longest text a line may carry. A connective line is a caption, not a note. */
export const EDGE_LABEL_MAX = 60;
