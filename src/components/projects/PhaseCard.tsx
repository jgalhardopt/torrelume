"use client";

/**
 * ADR-0021 D6 — the project's phase on the project card: where the work is, what is
 * next, and who moved it.
 *
 *   - the phase as a chip (pt-PT) and the six-step flow track;
 *   - "Onde estamos / próximo" (`projects.phase_note`, ≤ 500);
 *   - who moved it last and when (`phase_updated_by`: the owner, an agent, the system);
 *   - `Alterar`: the owner moves the phase and rewrites the note (one write; the database stamps
 *     the owner as the actor and writes the history row);
 *   - `Histórico`: every phase change, newest first — from → to, who, when, the note at the time and
 *     the agent's evidence link (https only, enforced by the database and the contract).
 *
 * The phase comes from the live snapshot (Realtime carries `projects`), so an agent's `phase_set`
 * shows up here without a refetch. After a save the card shows the saved values until the snapshot
 * agrees, then follows the snapshot again.
 */
import { tr } from "@/i18n/work";
import { useAccess, useViewer } from "@/components/people/viewer-context";
import { useId, useState, useTransition } from "react";

import {
  listPhaseHistory,
  setProjectPhase,
  type PhaseHistoryResult,
  type SetProjectPhaseResult,
} from "@/actions/project-phase";
import {
  BUTTON,
  BUTTON_PRIMARY,
  BUTTON_QUIET,
  cx,
  FIELD,
  FIELD_LABEL as LABEL,
  MetaGroup,
  SectionLabel,
  Skeleton,
} from "@/components/ui";
import { formatDateTime, formatDateTimeShort, PROJECT_PHASE_LABEL } from "@/lib/format";
import type { PhaseHistory, ProjectPhase } from "@/lib/contracts/report";
import { PHASE_NOTE_MAX } from "@/lib/contracts/workspace-limits";
import { evidenceLabel, PHASE_OPTIONS, phaseActor } from "@/lib/projects/phase";
import { safeAction } from "@/lib/safe-action";

import { PhaseChip, PhaseTrack } from "./PhaseChip";

/** `13 nov, 13:05` in the row, the full date in the tooltip. */
function When({ iso }: { iso: string }) {
  return (
    <time dateTime={iso} title={formatDateTime(iso)} className="tabular-nums">
      {formatDateTimeShort(iso, new Date())}
    </time>
  );
}

export interface PhaseCardProps {
  projectId: string;
  phase: ProjectPhase;
  phaseNote: string | null;
  phaseUpdatedAt: string | null;
  phaseUpdatedBy: string | null;
  /** Injected for the gallery and tests; the real Server Actions by default. */
  onSave?: typeof setProjectPhase;
  loadHistory?: typeof listPhaseHistory;
}

type Shown = { phase: ProjectPhase; note: string | null; at: string | null; by: string | null };

export function PhaseCard({
  projectId,
  phase,
  phaseNote,
  phaseUpdatedAt,
  phaseUpdatedBy,
  onSave = setProjectPhase,
  loadHistory = listPhaseHistory,
}: PhaseCardProps) {
  const ids = useId();
  const { lead } = useAccess(projectId);
  const { names } = useViewer();
  const [editing, setEditing] = useState(false);
  const [draftPhase, setDraftPhase] = useState<ProjectPhase>(phase);
  const [draftNote, setDraftNote] = useState(phaseNote ?? "");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  /** What the last save wrote, until the live snapshot catches up. */
  const [saved, setSaved] = useState<Shown | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [history, setHistory] = useState<readonly PhaseHistory[] | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);

  const live: Shown = { phase, note: phaseNote, at: phaseUpdatedAt, by: phaseUpdatedBy };
  if (saved !== null && saved.phase === live.phase && saved.note === live.note) setSaved(null);
  const shown = saved ?? live;
  const actor = phaseActor(shown.by, names);

  const fetchHistory = (): void => {
    setHistoryError(null);
    void safeAction<PhaseHistoryResult>(() => loadHistory(projectId)).then((result) => {
      if (result.ok) setHistory(result.history);
      else setHistoryError(result.error.message);
    });
  };

  const openEditor = (): void => {
    setDraftPhase(shown.phase);
    setDraftNote(shown.note ?? "");
    setError(null);
    setEditing(true);
  };

  const save = (): void => {
    setError(null);
    startTransition(async () => {
      const result = await safeAction<SetProjectPhaseResult>(() =>
        onSave({ projectId, phase: draftPhase, note: draftNote }),
      );
      if (!result.ok) {
        setError(result.error.message);
        return;
      }
      setSaved({
        phase: result.state.phase,
        note: result.state.phase_note,
        at: result.state.phase_updated_at,
        by: result.state.phase_updated_by,
      });
      setEditing(false);
      if (historyOpen) fetchHistory();
    });
  };

  return (
    <section className="space-y-2" data-testid="phase-card" aria-labelledby={`${ids}-title`}>
      <div className="flex items-center justify-between gap-2">
        <SectionLabel as="h3" id={`${ids}-title`}>
          {tr("Phase")}
        </SectionLabel>
        {editing || !lead ? null : (
          <button
            type="button"
            className={BUTTON_QUIET}
            onClick={openEditor}
            data-testid="phase-edit"
          >
            {tr("Change")}
          </button>
        )}
      </div>

      {editing ? (
        <div className="space-y-2" data-testid="phase-editor">
          <div>
            <label className={LABEL} htmlFor={`${ids}-phase`}>
              {tr("New phase")}
            </label>
            <select
              id={`${ids}-phase`}
              data-testid="phase-select"
              className={FIELD}
              value={draftPhase}
              onChange={(event) => setDraftPhase(event.target.value as ProjectPhase)}
            >
              {PHASE_OPTIONS.map((option) => (
                <option key={option} value={option}>
                  {PROJECT_PHASE_LABEL[option]}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className={LABEL} htmlFor={`${ids}-note`}>
              {tr("Where we are / next")}
            </label>
            <textarea
              id={`${ids}-note`}
              data-testid="phase-note-input"
              className={cx(FIELD, "min-h-20 resize-y")}
              maxLength={PHASE_NOTE_MAX}
              placeholder={tr("E.g.: first draft sent; next, the client's comments.")}
              value={draftNote}
              onChange={(event) => setDraftNote(event.target.value)}
            />
            <p className="text-text-muted mt-1 text-right font-mono text-xs tabular-nums">
              {draftNote.length}/{PHASE_NOTE_MAX}
            </p>
          </div>
          {error === null ? null : (
            <p role="alert" className="text-terracotta text-sm">
              {error}
            </p>
          )}
          <div className="flex gap-2">
            <button
              type="button"
              className={BUTTON_PRIMARY}
              disabled={pending}
              onClick={save}
              data-testid="phase-save"
            >
              {pending ? tr("Saving…") : tr("Save")}
            </button>
            <button
              type="button"
              className={BUTTON}
              disabled={pending}
              onClick={() => setEditing(false)}
            >
              {tr("Cancel")}
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <PhaseChip phase={shown.phase} />
            <PhaseTrack phase={shown.phase} />
          </div>
          <div>
            <p className={LABEL}>{tr("Where we are / next")}</p>
            {shown.note === null || shown.note.trim().length === 0 ? (
              <p className="text-text-muted text-sm">
                {lead
                  ? tr("No note. Use Change to say where the work stands and what comes next.")
                  : tr("No note.")}
              </p>
            ) : (
              <p
                className="text-text text-sm leading-relaxed wrap-anywhere"
                data-testid="phase-note"
              >
                {shown.note}
              </p>
            )}
          </div>
          {shown.at === null ? null : (
            <div data-testid="phase-updated">
              <MetaGroup as="p" className="text-xs">
                <span>
                  {tr("by", undefined, "author")}{" "}
                  <span className="text-text">
                    {actor.kind === "agent"
                      ? tr("Agent {label}", { label: actor.label })
                      : actor.label}
                  </span>
                </span>
                <When iso={shown.at} />
              </MetaGroup>
            </div>
          )}
        </div>
      )}

      <div>
        <button
          type="button"
          aria-expanded={historyOpen}
          data-testid="phase-history-toggle"
          onClick={() => {
            const next = !historyOpen;
            setHistoryOpen(next);
            if (next && history === null) fetchHistory();
          }}
          className={cx(BUTTON_QUIET, "-ml-3")}
        >
          <span aria-hidden="true">{historyOpen ? "▾" : "▸"}</span>
          {tr("Phase history")}
          {history === null ? "" : ` (${history.length})`}
        </button>
        {historyOpen ? (
          historyError !== null ? (
            <p role="alert" className="text-terracotta mt-1 text-sm">
              {historyError}
            </p>
          ) : history === null ? (
            <Skeleton lines={2} label={tr("Loading the history")} className="mt-2" />
          ) : history.length === 0 ? (
            <p className="text-text-muted mt-1 text-sm">
              {tr("No phase changes yet. Every change, yours or an agent's, stays here.")}
            </p>
          ) : (
            <ol className="border-border mt-2 space-y-2 border-l pl-3" data-testid="phase-history">
              {history.map((row) => {
                const who = phaseActor(row.actor, names);
                return (
                  <li key={row.id} className="space-y-0.5">
                    <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                      <span className="text-text-muted">{PROJECT_PHASE_LABEL[row.from_phase]}</span>
                      <span aria-hidden="true" className="text-text-muted">
                        →
                      </span>
                      <span className="sr-only">{tr("for")}</span>
                      <PhaseChip phase={row.to_phase} />
                      {/* An agent is named, not painted orange (orange: an agent at work). */}
                      <span className="text-text">
                        {who.kind === "agent"
                          ? tr("Agent {label}", { label: who.label })
                          : who.label}
                      </span>
                      <span className="text-text-muted">
                        <When iso={row.changed_at} />
                      </span>
                    </p>
                    {row.note === null ? null : (
                      <p className="text-text-muted text-sm wrap-anywhere">{row.note}</p>
                    )}
                    {row.evidence_url === null ? null : (
                      <a
                        href={row.evidence_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-teal text-xs underline underline-offset-2 wrap-anywhere"
                      >
                        {tr("evidence: {evidence_url} ↗", {
                          evidence_url: evidenceLabel(row.evidence_url),
                        })}
                      </a>
                    )}
                  </li>
                );
              })}
            </ol>
          )
        ) : null}
      </div>
    </section>
  );
}
