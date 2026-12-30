"use client";

/**
 * The list's filter controls, drawn twice from one definition: inline
 * in the toolbar from `wide` (60rem) up, and in the "Filtros" sheet below it. Both are controlled
 * over a `MasterListFilters` value and report patches, so the toolbar writes them to the URL at
 * once and the sheet keeps them as a draft until "Aplicar".
 *
 * Every select has a visible label (it used to be an arrow-only box on a phone); filters are kit
 * `Chip`s, filled with a check when on and outlined when off. Ids and test ids are only stamped
 * on the toolbar's copy (`stamp`), so the sheet never duplicates them while both are mounted.
 */
import { tr } from "@/i18n/work";
import { useIsOwner } from "@/components/people/viewer-context";
import { useId, type ReactNode } from "react";
import type { AgentOption } from "@/components/slide-over";
import { Chip, FIELD, FIELD_LABEL, cx } from "@/components/ui";
import type { BoardRow, TagRow } from "@/lib/data/types";
import { CREATOR_FILTERS, CREATOR_FILTER_LABEL } from "@/lib/tasks/creator";
import { STATUS_LABEL } from "@/lib/tasks/labels";
import { SORT_MODES, SORT_MODE_LABEL, parseTaskSortMode } from "@/lib/tasks/sort";
import {
  ALL_STATUSES,
  INBOX_VALUE,
  UNASSIGNED_VALUE,
  toggledArchive,
  toggledStatus,
  type MasterListFilters,
} from "./filters";

export type FilterOptions = {
  readonly projects: readonly { readonly id: string; readonly name: string }[];
  readonly agents: readonly AgentOption[];
  readonly tags: readonly TagRow[];
  readonly boards: readonly BoardRow[];
};

type ControlsProps = {
  readonly value: MasterListFilters;
  readonly options: FilterOptions;
  readonly onChange: (patch: Partial<MasterListFilters>) => void;
  /** "bar": one row in the toolbar. "sheet": stacked, full width. */
  readonly layout: "bar" | "sheet";
  /** The toolbar's copy carries the stable ids and test ids (`master-list-*`). */
  readonly stamp?: boolean;
  readonly className?: string;
  /**
   * Extra classes for the secondary selects (Tag, Board): the toolbar folds them behind "Mais
   * filtros" between 60 and 80rem (`master-list__fold`, `master-list.css`).
   */
  readonly secondaryClassName?: string;
};

export type ChipGroupId = "status" | "creator" | "show";

const ALL_GROUPS: readonly ChipGroupId[] = ["status", "creator", "show"];

/** A labelled select: label above, field below; the bar gives each one a width. */
function Field({
  id,
  label,
  width,
  className,
  children,
}: {
  readonly id: string;
  readonly label: string;
  readonly width: string;
  readonly className?: string;
  readonly children: ReactNode;
}) {
  return (
    <div className={cx("min-w-0", width, className)}>
      <label htmlFor={id} className={FIELD_LABEL}>
        {label}
      </label>
      {children}
    </div>
  );
}

export function FilterSelects({
  value,
  options,
  onChange,
  layout,
  stamp = false,
  className,
  secondaryClassName,
}: ControlsProps) {
  const generated = useId();
  const prefix = stamp ? "master-list" : `master-list-sheet${generated.replace(/:/g, "")}`;
  const bar = layout === "bar";

  return (
    <div className={className}>
      <Field id={`${prefix}-project`} label={tr("Project")} width={bar ? "w-44" : "w-full"}>
        <select
          id={`${prefix}-project`}
          value={value.projectId ?? ""}
          onChange={(event) => onChange({ projectId: event.target.value || null })}
          className={FIELD}
        >
          <option value="">{tr("All projects")}</option>
          <option value={INBOX_VALUE}>{tr("No project")}</option>
          {options.projects.map((project) => (
            <option key={project.id} value={project.id}>
              {project.name}
            </option>
          ))}
        </select>
      </Field>

      <Field id={`${prefix}-assignee`} label={tr("Assignee")} width={bar ? "w-36" : "w-full"}>
        <select
          id={`${prefix}-assignee`}
          value={value.assigneeId ?? ""}
          onChange={(event) => onChange({ assigneeId: event.target.value || null })}
          className={FIELD}
        >
          <option value="">{tr("All")}</option>
          <option value={UNASSIGNED_VALUE}>{tr("Unassigned")}</option>
          {options.agents.map((agent) => (
            <option key={agent.id} value={agent.id}>
              {agent.name}
            </option>
          ))}
        </select>
      </Field>

      {options.tags.length === 0 ? null : (
        <Field
          id={`${prefix}-tag`}
          label={tr("Tag")}
          width={bar ? "w-32" : "w-full"}
          className={secondaryClassName}
        >
          <select
            id={`${prefix}-tag`}
            value={value.tagSlug ?? ""}
            onChange={(event) => onChange({ tagSlug: event.target.value || null })}
            className={FIELD}
          >
            <option value="">{tr("All", undefined, "feminine")}</option>
            {options.tags.map((tag) => (
              <option key={tag.id} value={tag.slug}>
                {tag.name}
              </option>
            ))}
          </select>
        </Field>
      )}

      {options.boards.length === 0 ? null : (
        <Field
          id={`${prefix}-board`}
          label={tr("Board")}
          width={bar ? "w-32" : "w-full"}
          className={secondaryClassName}
        >
          <select
            id={`${prefix}-board`}
            data-testid={stamp ? "master-list-board" : undefined}
            value={value.boardSlug ?? ""}
            // `?tag` and `?board` are mutually exclusive (see `./filters.ts`), so choosing a
            // board clears the tag here too rather than leaving a hidden second filter on.
            onChange={(event) =>
              onChange({
                boardSlug: event.target.value || null,
                ...(event.target.value ? { tagSlug: null } : {}),
              })
            }
            className={FIELD}
          >
            <option value="">{tr("All")}</option>
            {options.boards.map((board) => (
              <option key={board.id} value={board.slug}>
                {board.title}
              </option>
            ))}
          </select>
        </Field>
      )}

      {/* Display order. The default (Urgência) is the frozen contract order; the
          other modes are a viewing preference and live in the URL like every other control. */}
      <Field id={`${prefix}-sort`} label={tr("Sort by")} width={bar ? "w-40" : "w-full"}>
        <select
          id={`${prefix}-sort`}
          data-testid={stamp ? "master-list-sort" : undefined}
          value={value.sortMode}
          onChange={(event) => onChange({ sortMode: parseTaskSortMode(event.target.value) })}
          className={FIELD}
        >
          {SORT_MODES.map((mode) => (
            <option key={mode} value={mode}>
              {SORT_MODE_LABEL[mode]}
            </option>
          ))}
        </select>
      </Field>
    </div>
  );
}

/** A labelled group of chips: the label sits beside them in the bar, above them in the sheet. */
function ChipGroup({
  label,
  layout,
  testId,
  children,
}: {
  readonly label: string;
  readonly layout: "bar" | "sheet";
  readonly testId?: string;
  readonly children: ReactNode;
}) {
  const labelId = useId();
  return (
    <div
      role="group"
      aria-labelledby={labelId}
      data-testid={testId}
      className={layout === "bar" ? "flex flex-wrap items-center gap-1.5" : "flex flex-col"}
    >
      <span id={labelId} className={layout === "bar" ? "label mr-1" : FIELD_LABEL}>
        {label}
      </span>
      {layout === "bar" ? children : <div className="flex flex-wrap gap-2">{children}</div>}
    </div>
  );
}

export function FilterChips({
  value,
  onChange,
  layout,
  stamp = false,
  className,
  groups = ALL_GROUPS,
}: ControlsProps & {
  /** Which chip groups to draw (the toolbar splits them over its two rows). */
  readonly groups?: readonly ChipGroupId[];
}) {
  const owner = useIsOwner();
  return (
    <div className={className}>
      {groups.includes("status") ? (
        <ChipGroup label={tr("Status")} layout={layout}>
          {ALL_STATUSES.map((status) => (
            <Chip
              key={status}
              selected={value.statuses.includes(status)}
              onClick={() => onChange(toggledStatus(value, status))}
            >
              {STATUS_LABEL[status]}
            </Chip>
          ))}
        </ChipGroup>
      ) : null}

      {/* Who created the task: everyone (default), the owner only, or agents and Atlas. */}
      {groups.includes("creator") ? (
        <ChipGroup
          label={tr("Created by", undefined, "plural")}
          layout={layout}
          testId={stamp ? "master-list-creator" : undefined}
        >
          {CREATOR_FILTERS.map((creator) => (
            <Chip
              key={creator}
              selected={value.creator === creator}
              data-testid={stamp ? `master-list-creator-${creator}` : undefined}
              onClick={() => onChange({ creator })}
            >
              {CREATOR_FILTER_LABEL[creator]}
            </Chip>
          ))}
        </ChipGroup>
      ) : null}

      {groups.includes("show") ? (
        <ChipGroup label={tr("Show")} layout={layout}>
          <Chip
            selected={value.hitlOnly}
            title={tr("Only tasks where an agent is waiting for {owner}")}
            onClick={() => onChange({ hitlOnly: !value.hitlOnly })}
          >
            HITL
          </Chip>
          {/* The archive is a different source of rows, not a filter over the live one:
            `MasterList` fetches it with `listArchivedTasks` when this goes on (ADR-0008 §5). */}
          {owner ? (
            <Chip
              selected={value.archived}
              data-testid={stamp ? "master-list-archive-toggle" : undefined}
              title={tr("Archived tasks. Their attached files have already been removed")}
              onClick={() => onChange(toggledArchive(value))}
            >
              {tr("Archive", undefined, "noun")}
            </Chip>
          ) : null}
        </ChipGroup>
      ) : null}
    </div>
  );
}
