/**
 * ADR-0021 D6, owner open point 2 — the project phase in words, and who moved it.
 *
 * The database speaks English (`project_phase`: idea → discovery → proposal → build → review → launch →
 * maintain, plus paused); the UI speaks the instance's language. One table here so the chip, the card, the history,
 * the manual and the tests never disagree.
 */
import { tr } from "@/i18n/work";
import { personOf, type PeopleNames } from "@/lib/people/viewer";
import type { ProjectPhase } from "@/lib/contracts/report";
import { PROJECT_PHASE_FLOW } from "@/lib/contracts/workspace-limits";

export const PHASE_LABEL: Readonly<Record<ProjectPhase, string>> = {
  idea: tr("idea"),
  discovery: tr("discovery"),
  proposal: tr("proposal"),
  build: tr("build"),
  review: tr("review"),
  launch: tr("launch"),
  maintain: tr("maintenance"),
  paused: tr("paused"),
};

/** Every phase in the order the select offers them: the working flow, then `paused`. */
export const PHASE_OPTIONS: readonly ProjectPhase[] = [...PROJECT_PHASE_FLOW, "paused"];

/** Position in the working flow (0–6), or -1 for `paused`. */
export function phaseStep(phase: ProjectPhase): number {
  return (PROJECT_PHASE_FLOW as readonly ProjectPhase[]).indexOf(phase);
}

export interface PhaseActor {
  readonly kind: "owner" | "person" | "agent" | "system";
  readonly label: string;
}

/**
 * `projects.phase_updated_by` / `project_phase_history.actor`: `owner`, `person:<id>`, `agent:<slug>` or `system`
 * (set by the database's trigger, docs/01 §9.14.6). Anything else reads as the system.
 */
export function phaseActor(actor: string | null | undefined, names?: PeopleNames): PhaseActor {
  const person = personOf(actor, names);
  if (person !== null) return { kind: "person", label: person };
  if (actor === "owner") return { kind: "owner", label: tr("{owner}") };
  if (typeof actor === "string" && actor.startsWith("agent:") && actor.length > 6) {
    return { kind: "agent", label: actor.slice(6, 70) };
  }
  return { kind: "system", label: tr("system") };
}

/** A compact label for an https evidence link: host + the start of the path. */
export function evidenceLabel(url: string): string {
  try {
    const parsed = new URL(url);
    const path = parsed.pathname === "/" ? "" : parsed.pathname;
    const label = `${parsed.host}${path}`;
    return label.length > 48 ? `${label.slice(0, 47)}…` : label;
  } catch {
    return url.slice(0, 48);
  }
}
