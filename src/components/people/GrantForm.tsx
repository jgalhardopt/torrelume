"use client";

/**
 * Gives access, or changes it (ADR-0032 D2, D3): who, to which project, and what they may open there. A role
 * fills the levels in; each can still be changed. Before anything is saved it says how much is already in the
 * parts being opened, because it was written when nobody else could read it (D9).
 */
import { tr } from "@/i18n/people";
import { useId, useState } from "react";

import { saveGrant, type GrantInput } from "@/actions/people";
import { BUTTON, BUTTON_PRIMARY, Chip, FIELD, FIELD_LABEL } from "@/components/ui";
import { contentsOf, type Directory, type Grant } from "@/lib/people/directory";
import {
  PARTS,
  PRESETS,
  presetOf,
  type AccessLevel,
  type AccessLevels,
  type Preset,
} from "@/lib/people/presets";
import { safeAction } from "@/lib/safe-action";
import { PART_LABEL } from "./ClosedPart";
import { LEVEL_LABEL, PRESET_HINT, PRESET_LABEL } from "./labels";

const EVERY = "every";
const LEVELS: readonly AccessLevel[] = ["none", "read", "write"];

export interface GrantFormProps {
  readonly directory: Directory;
  /** Fixed on a person's or a department's row; chosen in the project's panel. */
  readonly subject?: { readonly personId: string | null; readonly teamId: string | null };
  /** Fixed in the project's panel; chosen on the People page. */
  readonly projectId?: string;
  /** The grant being changed: its person and project stay. */
  readonly grant?: Grant;
  readonly onDone: () => void;
  readonly onCancel: () => void;
}

export function GrantForm({
  directory,
  subject,
  projectId,
  grant,
  onDone,
  onCancel,
}: GrantFormProps) {
  const id = useId();
  const [levels, setLevels] = useState<AccessLevels>(grant ?? PRESETS.team);
  const [project, setProject] = useState(
    projectId ?? (grant === undefined ? "" : (grant.projectId ?? EVERY)),
  );
  const [who, setWho] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fixed = grant ?? subject;
  const target: Pick<GrantInput, "personId" | "teamId"> | null = fixed
    ? { personId: fixed.personId, teamId: fixed.teamId }
    : who.startsWith("person:")
      ? { personId: who.slice(7), teamId: null }
      : who.startsWith("team:")
        ? { personId: null, teamId: who.slice(5) }
        : null;
  const ready = target !== null && project !== "";
  const preset = presetOf(levels);

  async function submit(): Promise<void> {
    if (target === null || project === "") return;
    setBusy(true);
    setError(null);
    const { lead, work, docs, clients, money } = levels;
    const result = await safeAction(() =>
      saveGrant({
        ...target,
        projectId: project === EVERY ? null : project,
        lead,
        work,
        docs,
        clients,
        money,
      }),
    );
    setBusy(false);
    if (result.ok) onDone();
    else setError(result.error.message);
  }

  return (
    <form
      aria-label={grant === undefined ? tr("Give access") : tr("Change access")}
      data-testid="grant-form"
      className="border-teal/50 space-y-4 border-l-2 pl-3"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        {fixed === undefined ? (
          <div>
            <label className={FIELD_LABEL} htmlFor={`${id}-who`}>
              {tr("Who")}
            </label>
            <select
              id={`${id}-who`}
              className={FIELD}
              value={who}
              onChange={(event) => setWho(event.target.value)}
            >
              <option value="">{tr("Choose a person or a department")}</option>
              <optgroup label={tr("People")}>
                {directory.people
                  .filter((person) => person.closedAt === null)
                  .map((person) => (
                    <option key={person.id} value={`person:${person.id}`}>
                      {person.name}
                    </option>
                  ))}
              </optgroup>
              {directory.departments.length === 0 ? null : (
                <optgroup label={tr("Departments")}>
                  {directory.departments.map((department) => (
                    <option key={department.id} value={`team:${department.id}`}>
                      {department.name}
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
          </div>
        ) : null}
        {projectId === undefined ? (
          <div>
            <label className={FIELD_LABEL} htmlFor={`${id}-project`}>
              {tr("Project")}
            </label>
            <select
              id={`${id}-project`}
              className={FIELD}
              value={project}
              disabled={grant !== undefined}
              onChange={(event) => setProject(event.target.value)}
            >
              <option value="">{tr("Choose a project")}</option>
              <option value={EVERY}>{tr("Every project, new ones too")}</option>
              {directory.projects.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.name}
                </option>
              ))}
            </select>
          </div>
        ) : null}
      </div>

      <fieldset>
        <legend className={FIELD_LABEL}>{tr("Role")}</legend>
        <div className="flex flex-wrap gap-2">
          {(Object.keys(PRESETS) as Preset[]).map((name) => (
            <Chip key={name} selected={preset === name} onClick={() => setLevels(PRESETS[name])}>
              {PRESET_LABEL[name]}
            </Chip>
          ))}
        </div>
        <p className="text-text-muted mt-2 text-xs">{PRESET_HINT[preset]}</p>
      </fieldset>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {PARTS.map((part) => (
          <div key={part}>
            <label className={FIELD_LABEL} htmlFor={`${id}-${part}`}>
              {PART_LABEL[part]}
            </label>
            <select
              id={`${id}-${part}`}
              className={FIELD}
              value={levels[part]}
              onChange={(event) =>
                setLevels({ ...levels, [part]: event.target.value as AccessLevel })
              }
            >
              {LEVELS.map((level) => (
                <option key={level} value={level}>
                  {LEVEL_LABEL[level]}
                </option>
              ))}
            </select>
          </div>
        ))}
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          className="accent-teal size-4"
          checked={levels.lead}
          onChange={(event) => setLevels({ ...levels, lead: event.target.checked })}
        />
        <span className="text-text">
          {tr("May change the project's name, context, goals and phase")}
        </span>
      </label>

      {project === "" ? null : (
        <Preview
          directory={directory}
          projectId={project === EVERY ? null : project}
          levels={levels}
        />
      )}

      {error === null ? null : (
        <p role="alert" className="text-terracotta text-sm">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className={BUTTON_PRIMARY} disabled={busy || !ready}>
          {busy ? tr("Saving…") : grant === undefined ? tr("Give access") : tr("Save")}
        </button>
        <button type="button" className={BUTTON} disabled={busy} onClick={onCancel}>
          {tr("Cancel")}
        </button>
      </div>
    </form>
  );
}

/** What the grant opens, in figures, before it is given. */
function Preview({
  directory,
  projectId,
  levels,
}: {
  readonly directory: Directory;
  readonly projectId: string | null;
  readonly levels: AccessLevels;
}) {
  const inside = contentsOf(directory, projectId);
  const lines = [
    projectId === null
      ? tr("The name, context, goals and phase of {projects} projects, and of every new one.", {
          projects: inside.projects,
        })
      : tr("The project's name, context, goals and phase."),
    levels.work === "none"
      ? null
      : tr("Work: {tasks} tasks, with their comments and files, and the dates in the calendar.", {
          tasks: inside.tasks,
        }),
    levels.docs === "none"
      ? null
      : tr("Documents: {notes} notes and {reports} reports, links and repositories.", {
          notes: inside.notes,
          reports: inside.reports,
        }),
    levels.clients === "none"
      ? null
      : tr(
          "Clients: the contacts, with their phones and notes, and {conversations} conversations, linked mail included.",
          { conversations: inside.conversations },
        ),
    levels.money === "none"
      ? null
      : tr("Money: the value, the income and the costs, and what is filed under Money."),
  ].filter((line) => line !== null);
  return (
    <div data-testid="grant-preview" className="space-y-1 text-sm">
      <p className="text-text font-medium">{tr("This opens:")}</p>
      <ul className="text-text-muted list-disc space-y-0.5 pl-5">
        {lines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      <p className="text-text-muted">
        {levels.money === "none"
          ? tr(
              "All of it was written when only you could read it. An amount typed into a task, a note or a file is visible there, also without Money.",
            )
          : tr("All of it was written when only you could read it.")}
      </p>
    </div>
  );
}
