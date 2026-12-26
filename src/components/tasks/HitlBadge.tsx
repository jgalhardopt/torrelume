import { tr } from "@/i18n/work";
import { cx, PILL_TONE } from "@/components/ui";

/**
 * docs/03-DESIGN-SYSTEM.md §4 — `is_ai_blocker` → Terracotta "HITL" badge with warning icon.
 * `variant="blocker"` is used where the copy reads from the agent's side ("Agente bloqueado")
 * rather than the owner's ("HITL").
 *
 * A status, so it wears the kit's pill: round, 20 px, 12 px sans, sentence
 * case, never wrapping, in the Terracotta tone (waiting on the owner). "HITL" is the app's own word
 * for that state (the top-bar counter, the canvas badge) and stays; "AI blocked" was English and
 * is now pt-PT.
 */
export interface HitlBadgeProps {
  variant?: "hitl" | "blocker";
  className?: string;
}

const TEXT: Record<NonNullable<HitlBadgeProps["variant"]>, string> = {
  hitl: "HITL",
  blocker: tr("Agent blocked"),
};

export function HitlBadge({ variant = "hitl", className }: HitlBadgeProps) {
  return (
    <span
      data-testid="hitl-badge"
      title={tr("Waiting for your decision")}
      className={cx(
        "inline-flex h-5 shrink-0 items-center gap-1 rounded-full border px-2 text-xs font-medium whitespace-nowrap",
        PILL_TONE.terracotta,
        className,
      )}
    >
      <span aria-hidden="true">⚠</span>
      <span>{TEXT[variant]}</span>
    </span>
  );
}
