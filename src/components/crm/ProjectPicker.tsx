"use client";

/**
 * One project select with the suggested projects on top ("Sugeridos", best first, each
 * saying why: the person, or their organisation) and every other project below. Used by Correio's
 * "Associar a projeto" and "Criar tarefa", and by the rules' "ligar ao projeto".
 */
import { tr } from "@/i18n/crm";
import { useId } from "react";

import { FIELD, FIELD_LABEL } from "@/components/ui";
import type { ProjectSuggestion } from "@/lib/crm/links";

export interface PickerOption {
  readonly id: string;
  readonly name: string;
}

export interface ProjectPickerProps {
  readonly label: string;
  readonly projects: readonly PickerOption[];
  readonly suggestions?: readonly ProjectSuggestion[];
  /** `""` = none. */
  readonly value: string;
  readonly onChange: (id: string) => void;
  /** The "no project" choice's label; without it a project must be chosen. */
  readonly noneLabel?: string;
  readonly disabled?: boolean;
}

/** "Fennimoor (Tomas Fennimoor)" or "Fennimoor (via Fennimoor Ferries)". */
export function suggestionLabel(s: ProjectSuggestion): string {
  if (s.via.length === 0) return s.name;
  return s.reason === "contact" ? `${s.name} (${s.via})` : `${s.name} (via ${s.via})`;
}

export function ProjectPicker({
  label,
  projects,
  suggestions = [],
  value,
  onChange,
  noneLabel,
  disabled = false,
}: ProjectPickerProps) {
  const id = useId();
  const suggested = new Set(suggestions.map((s) => s.id));
  const rest = projects.filter((p) => !suggested.has(p.id));
  // A stored choice that is no longer listed (archived since) still shows as itself.
  const unknown = value !== "" && !suggested.has(value) && !projects.some((p) => p.id === value);

  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className={FIELD_LABEL}>
        {label}
      </label>
      <select
        id={id}
        className={FIELD}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      >
        {noneLabel !== undefined ? (
          <option value="">{noneLabel}</option>
        ) : value === "" ? (
          <option value="" disabled>
            {tr("Choose project")}
          </option>
        ) : null}
        {unknown ? <option value={value}>{tr("Archived project")}</option> : null}
        {suggestions.length > 0 ? (
          <optgroup label={tr("Suggested")}>
            {suggestions.map((s) => (
              <option key={s.id} value={s.id}>
                {suggestionLabel(s)}
              </option>
            ))}
          </optgroup>
        ) : null}
        {suggestions.length > 0 ? (
          <optgroup label={tr("All projects")}>
            {rest.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </optgroup>
        ) : (
          rest.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))
        )}
      </select>
    </div>
  );
}
