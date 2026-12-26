import { tr } from "@/i18n/work";
import type { ProjectPhase } from "@/lib/contracts/report";
import { PROJECT_PHASE_FLOW } from "@/lib/contracts/workspace-limits";
import { cx, PILL_TONE } from "@/components/ui";
import { PROJECT_PHASE_LABEL } from "@/lib/format";
import { phaseStep } from "@/lib/projects/phase";

/**
 * ADR-0021 D6 — the project's phase as a chip: "construção", "revisão", … in pt-PT.
 * Teal while the project is in its working flow (docs/03: Teal = the operation is flowing),
 * muted and dashed when it is `pausado`. ADR-0022: a state, so it wears the kit's pill
 * (round, 12 px sans, sentence case: "Construção", not "CONSTRUÇÃO").
 */
export interface PhaseChipProps {
  phase: ProjectPhase;
  className?: string;
}

export function PhaseChip({ phase, className }: PhaseChipProps) {
  const paused = phase === "paused";
  return (
    <span
      data-testid="phase-chip"
      data-phase={phase}
      title={tr("Phase: {value}", { value: PROJECT_PHASE_LABEL[phase] })}
      className={cx(
        "inline-flex h-5 shrink-0 items-center rounded-full border px-2 text-xs font-medium whitespace-nowrap",
        paused ? cx(PILL_TONE.muted, "border-dashed") : PILL_TONE.teal,
        className,
      )}
    >
      <span className="sr-only">{tr("Phase:")} </span>
      {PROJECT_PHASE_LABEL[phase]}
    </span>
  );
}

/**
 * The working flow as six segments: done ones teal-dim, the current one teal, the rest an outline.
 * Purely visual (`aria-hidden`); the chip next to it carries the words.
 */
export function PhaseTrack({ phase }: { phase: ProjectPhase }) {
  const step = phaseStep(phase);
  return (
    <span aria-hidden="true" data-testid="phase-track" className="inline-flex items-center gap-1">
      {PROJECT_PHASE_FLOW.map((name, index) => (
        <span
          key={name}
          title={PROJECT_PHASE_LABEL[name]}
          className={[
            "h-1.5 w-4 rounded-full border",
            step === -1
              ? "border-border"
              : index < step
                ? "border-teal-dim bg-teal-dim"
                : index === step
                  ? "border-teal bg-teal"
                  : "border-border",
          ].join(" ")}
        />
      ))}
    </span>
  );
}
