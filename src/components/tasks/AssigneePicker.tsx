"use client";

/**
 * Grouped assignee `<select>`: humans in one `<optgroup>`, AI agents (`kind = 'ai'`)
 * in another. Kept generic enough for the orchestrator to drop into `TaskForm`
 * (`src/components/slide-over/TaskForm.tsx` currently builds this list inline) and for
 * `DelegateButton` to reuse filtered down to AI agents only.
 *
 * A native `<select>` rather than a custom listbox: it is the same control `TaskForm` already
 * uses for the assignee field, it is free keyboard/a11y support, and `<option>` does accept a
 * `className` in every evergreen browser, which is enough to carry the AI chip's orange
 * (docs/03 "Terracotta/Orange = … AI at work", `AssigneeChip.tsx`) without a bespoke widget.
 */
import { tr } from "@/i18n/work";
import { cx, FIELD } from "@/components/ui";
import type { Tables } from "@/lib/db/types";

/** What this picker needs from an `agents` row (docs/01 §3) — deliberately narrower than
 * `src/components/slide-over/types.ts`'s `AgentOption` so this component has no dependency on
 * that directory. */
export type AssigneeAgent = Pick<Tables<"agents">, "id" | "name" | "slug" | "kind">;

const UNASSIGNED_VALUE = "";

/** docs/03 §4 — agent entries read orange, matching `AssigneeChip`'s agent colour. */
const AI_OPTION_CLASS = "text-orange";
const HUMAN_OPTION_CLASS = "text-text";

export interface AssigneePickerProps {
  agents: readonly AssigneeAgent[];
  /** Selected agent id, or `null` for "no assignee". */
  value: string | null;
  onChange: (agentId: string | null) => void;
  /** Shows the "Sem atribuição" option. `DelegateButton` sets this `false` — a delegation
   * always needs one AI agent picked. */
  allowUnassigned?: boolean;
  /** Without "Unassigned": what the field says while nobody is chosen. */
  placeholder?: string;
  id?: string;
  className?: string;
  disabled?: boolean;
  "aria-label"?: string;
  "aria-labelledby"?: string;
}

export function AssigneePicker({
  agents,
  value,
  onChange,
  allowUnassigned = true,
  placeholder = tr("Choose…"),
  id,
  className,
  disabled = false,
  ...aria
}: AssigneePickerProps) {
  const humans = agents.filter((agent) => agent.kind !== "ai");
  const aiAgents = agents.filter((agent) => agent.kind === "ai");

  return (
    <select
      id={id}
      data-testid="assignee-picker"
      className={cx(FIELD, className)}
      value={value ?? UNASSIGNED_VALUE}
      disabled={disabled}
      onChange={(event) =>
        onChange(event.target.value === UNASSIGNED_VALUE ? null : event.target.value)
      }
      {...aria}
    >
      {allowUnassigned ? <option value={UNASSIGNED_VALUE}>{tr("Unassigned")}</option> : null}
      {/* Without it the browser shows the first name while nobody is chosen. */}
      {allowUnassigned || value !== null ? null : (
        <option value={UNASSIGNED_VALUE} disabled>
          {placeholder}
        </option>
      )}

      {humans.length === 0 ? null : (
        <optgroup label={tr("People")}>
          {humans.map((agent) => (
            <option key={agent.id} value={agent.id} className={HUMAN_OPTION_CLASS}>
              {agent.name}
            </option>
          ))}
        </optgroup>
      )}

      {aiAgents.length === 0 ? null : (
        <optgroup label={tr("Agents")}>
          {aiAgents.map((agent) => (
            <option key={agent.id} value={agent.id} className={AI_OPTION_CLASS}>
              {agent.name}
            </option>
          ))}
        </optgroup>
      )}
    </select>
  );
}
