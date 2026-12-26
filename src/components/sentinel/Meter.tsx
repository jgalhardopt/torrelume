import type { Tone } from "@/lib/sentinel/overview";

import { TONE_BG } from "./format";

/**
 * One horizontal meter: a track, a fill coloured by tone, and optionally a tick where the
 * limit sits (the subscription window's 70 % / 80 %, a budget's 100 %). The numbers it stands for
 * are always written next to it; the bar is the glance, the text is the fact (`role="meter"` with
 * the same values for a screen reader).
 */
export interface MeterProps {
  /** 0–100 (clamped for drawing; the label may say more, e.g. 130 % of a cap). */
  percent: number;
  tone: Tone;
  label: string;
  /** Where to draw the limit tick, 0–100. */
  marker?: number | null;
  className?: string;
}

export function Meter({ percent, tone, label, marker = null, className }: MeterProps) {
  const fill = Math.max(0, Math.min(100, Number.isFinite(percent) ? percent : 0));
  return (
    <div
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(fill)}
      className={[
        "bg-surface border-border relative h-2 w-full overflow-hidden rounded-full border",
        className,
      ]
        .filter(Boolean)
        .join(" ")}
    >
      <div
        className={`${TONE_BG[tone]} h-full rounded-full transition-[width] duration-300 motion-reduce:transition-none`}
        style={{ width: `${fill}%` }}
      />
      {marker === null ? null : (
        <div
          aria-hidden="true"
          className="bg-text/70 absolute top-0 bottom-0 w-px"
          style={{ left: `${Math.max(0, Math.min(100, marker))}%` }}
        />
      )}
    </div>
  );
}
