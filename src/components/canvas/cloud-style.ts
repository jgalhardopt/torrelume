/**
 * The whole visual language of a Project Cloud, as pure functions.
 *
 * Every number and colour here is quoted from `docs/03-DESIGN-SYSTEM.md` §2–3:
 *
 * §3 size     — `base 160px + clamp(pending_count, 0, 40) * 4px`, max 320 px.
 * §3 density  — the inner particle/noise opacity rises from 0.15 to 0.6 with the same clamp.
 * §3 colour   — ramp by `pending_count` and `highest_priority`: 0 → Teal border; medium →
 *               Teal-dim; high → Terracotta 60 %; urgent/HITL → full heat gradient border.
 *               (`low` is not listed in §3; §2 gives it "Teal at 40 %", which is what we use.)
 * §2 pulse    — a cloud inherits the pulse of its most urgent open task, and
 *               `hitl_count > 0` forces `pulse-urgent` regardless of priority.
 *
 * The `pulse-*` class names are the ones defined in `src/app/globals.css`; this module never
 * animates anything itself, it only names the class the glow layer should wear.
 */
import type { ProjectStats } from "@/lib/data/types";
import { formatDeadline } from "@/lib/format";
import {
  COLOR,
  HEAT_GRADIENT as TOKEN_HEAT_GRADIENT,
  rgbChannels,
  withAlpha,
} from "@/lib/theme/tokens";

export type CloudTone = "idle" | "low" | "medium" | "high" | "urgent";

export type CloudPulseClass = "pulse-urgent" | "pulse-high" | "pulse-medium" | "pulse-low" | null;

/* -------------------------------------------------------------------------- */
/* docs/03 §3 constants                                                        */
/* -------------------------------------------------------------------------- */

export const CLOUD_BASE_SIZE = 160;
export const CLOUD_MAX_SIZE = 320;
export const CLOUD_SIZE_PER_TASK = 4;
/** `clamp(pending_count, 0, 40)` — 40 open tasks is where a cloud stops growing. */
export const CLOUD_DENSITY_CAP = 40;
export const CLOUD_DENSITY_MIN = 0.15;
export const CLOUD_DENSITY_MAX = 0.6;

/** docs/03 §1 `--gradient-heat` (from `@/lib/theme/tokens`, checked against globals.css). */
export const HEAT_GRADIENT = TOKEN_HEAT_GRADIENT;

const TEAL = COLOR.teal;
const TEAL_40 = withAlpha(COLOR.teal, 0.4);
const TEAL_DIM = COLOR.tealDim;
const TERRACOTTA_60 = withAlpha(COLOR.terracotta, 0.6);

/** Border paint per tone. `urgent` is a gradient, everything else a flat colour. */
const TONE_BORDER: Record<CloudTone, string> = {
  idle: TEAL,
  low: TEAL_40,
  medium: TEAL_DIM,
  high: TERRACOTTA_60,
  urgent: HEAT_GRADIENT,
};

/**
 * A single opaque colour per tone, for surfaces that cannot paint a gradient:
 * the minimap swatches and the SVG-less parts of the node.
 */
const TONE_SWATCH: Record<CloudTone, string> = {
  idle: TEAL,
  low: TEAL,
  medium: TEAL_DIM,
  high: COLOR.terracotta,
  urgent: COLOR.orange,
};

/** 0 → 1 across the ramp; drives the Teal→Terracotta blend of the inner glow. */
const TONE_HEAT: Record<CloudTone, number> = {
  idle: 0,
  low: 0.25,
  medium: 0.5,
  high: 0.75,
  urgent: 1,
};

const TONE_PULSE: Record<CloudTone, CloudPulseClass> = {
  // docs/03 §2: "none (all done) → no pulse, Teal border, static".
  idle: null,
  low: "pulse-low",
  medium: "pulse-medium",
  high: "pulse-high",
  urgent: "pulse-urgent",
};

/* -------------------------------------------------------------------------- */
/* Helpers                                                                     */
/* -------------------------------------------------------------------------- */

const clamp = (value: number, min: number, max: number): number =>
  value < min ? min : value > max ? max : value;

const TEAL_RGB = rgbChannels(COLOR.teal);
const TERRACOTTA_RGB = rgbChannels(COLOR.terracotta);

/** Linear Teal→Terracotta blend, `ratio` clamped to 0…1. Returned as `rgb(r g b)`. */
export function blendTealToTerracotta(ratio: number): string {
  const t = clamp(Number.isFinite(ratio) ? ratio : 0, 0, 1);
  const channel = (index: 0 | 1 | 2): number =>
    Math.round(TEAL_RGB[index] + (TERRACOTTA_RGB[index] - TEAL_RGB[index]) * t);
  return `rgb(${channel(0)} ${channel(1)} ${channel(2)})`;
}

/**
 * docs/03 §2–3 tone selection.
 *
 * HITL wins outright. Otherwise the tone is the project's most urgent open task
 * (`min(priority)`), and a project with nothing open is `idle`.
 */
export function cloudTone(
  stats: Pick<ProjectStats, "pending_count" | "hitl_count" | "highest_priority">,
): CloudTone {
  if (stats.hitl_count > 0) return "urgent";
  if (stats.pending_count <= 0) return "idle";
  switch (stats.highest_priority) {
    case "urgent":
      return "urgent";
    case "high":
      return "high";
    case "medium":
      return "medium";
    case "low":
      return "low";
    default:
      // Open tasks always carry a priority, so this is unreachable against real rows;
      // an incomplete snapshot degrades to the calm end of the ramp rather than crashing.
      return "idle";
  }
}

export type CloudStyle = {
  /** docs/03 §3 diameter in px, 160…320. */
  readonly size: number;
  /** Border paint — a flat colour, or the heat gradient when `isGradient`. */
  readonly colour: string;
  /** `pulse-*` class from `globals.css`, or `null` for the static Teal border. */
  readonly pulseClass: CloudPulseClass;
  readonly tone: CloudTone;
  /** Opaque colour for the minimap swatch and the glow. */
  readonly swatch: string;
  /** `true` when `colour` is a `linear-gradient(...)` rather than a colour. */
  readonly isGradient: boolean;
  /** Inner particle/noise opacity, 0.15…0.6 (docs/03 §3). */
  readonly density: number;
  /** Urgency ratio 0…1 across the ramp. */
  readonly heat: number;
  /** Teal→Terracotta blend at `heat`, used by the inner radial gradient. */
  readonly blend: string;
};

/**
 * The full presentational description of one cloud. Pure: same stats in, same object out,
 * so `CloudNode` can memoise on the stats identity alone.
 */
export function cloudStyle(stats: ProjectStats): CloudStyle {
  const pending = clamp(Math.trunc(stats.pending_count), 0, CLOUD_DENSITY_CAP);
  const tone = cloudTone(stats);
  const heat = TONE_HEAT[tone];

  return {
    size: Math.min(CLOUD_MAX_SIZE, CLOUD_BASE_SIZE + pending * CLOUD_SIZE_PER_TASK),
    colour: TONE_BORDER[tone],
    pulseClass: TONE_PULSE[tone],
    tone,
    swatch: TONE_SWATCH[tone],
    isGradient: tone === "urgent",
    density:
      CLOUD_DENSITY_MIN + (pending / CLOUD_DENSITY_CAP) * (CLOUD_DENSITY_MAX - CLOUD_DENSITY_MIN),
    heat,
    blend: blendTealToTerracotta(heat),
  };
}

/* -------------------------------------------------------------------------- */
/* AI ring (docs/03 §3: "AI n, orange ring, spinning dash when          */
/* `ai_working_count > 0`")                                                     */
/* -------------------------------------------------------------------------- */

export type AiRingState = {
  /** `true` once any AI-assigned task on the project is `in_progress`. */
  readonly visible: boolean;
  /** `ai_working_count`, clamped to `>= 0` and truncated for display. */
  readonly count: number;
  /** The rotating-dash animation runs whenever the ring is visible. */
  readonly spinning: boolean;
  /**
   * `true` when the project also has a HITL-blocked task — `project_stats` has no
   * "AI tasks currently blocked" column of its own (docs/01 §4), so this reuses the
   * same `hitl_count` signal that drives the `HITL n` badge to put a terracotta
   * notch on the AI ring rather than inventing a count the view does not expose.
   */
  readonly blocked: boolean;
};

/**
 * docs/03 §3 — derives the AI-working ring for one project's cloud from `project_stats`.
 * Pure, like `cloudStyle`, so `CloudNode` can memoise on `stats` alone.
 */
export function aiRing(stats: Pick<ProjectStats, "ai_working_count" | "hitl_count">): AiRingState {
  const count = Math.max(0, Math.trunc(stats.ai_working_count));
  return {
    visible: count > 0,
    count,
    spinning: count > 0,
    blocked: stats.hitl_count > 0,
  };
}

/* -------------------------------------------------------------------------- */
/* Deadline chip (docs/03 §3: "deadline chip with the nearest countdown")       */
/* -------------------------------------------------------------------------- */

export type Countdown = {
  readonly label: string;
  readonly overdue: boolean;
};

/**
 * `nearest_deadline` → the chip label, from the shared `formatDeadline` (ADR-0022 D10): "faltam
 * 3 d", "falta 4 h", "atrasado 54 d" (masculine: the chip is "o prazo"). Returns `null` when
 * there is no open deadline, so the chip is simply not rendered.
 */
export function formatCountdown(deadlineAt: string | null, now: number): Countdown | null {
  const phrase = formatDeadline(deadlineAt, now, { gender: "m" });
  return phrase === null ? null : { label: phrase.label, overdue: phrase.overdue };
}
