"use client";

/**
 * The master list's filter toolbar (project, assignee, HITL, status).
 *
 * Every control is a controlled input over the URL-backed filter object; it never holds state
 * of its own, so a filtered link opens with the toolbar already in that position. The one
 * exception is the search text while it is being typed: `MasterList` keeps it as a draft and
 * writes the URL behind it, so the box shows `query`, not `filters.query`.
 *
 * From `wide` (60rem) up the filters sit inline, every select with
 * a visible label and every toggle a kit `Chip`. Below it the search box stays and everything
 * else moves behind one "Filtros (n)" button and its sheet (`FilterSheet`), so a phone shows the
 * first task on its first screen. Controls are 36 px (32 px chips) on desktop and 44 px under a
 * finger (`control` / `control-sm`).
 */
import { tr } from "@/i18n/work";
import { useRef, useState, type ReactNode } from "react";
import type { AgentOption } from "@/components/slide-over";
import { BUTTON, BUTTON_QUIET, FIELD, FIELD_LABEL, cx } from "@/components/ui";
import type { BoardRow, TagRow } from "@/lib/data/types";
import { FilterChips, FilterSelects, type FilterOptions } from "./FilterControls";
import { FilterSheet } from "./FilterSheet";
import {
  activeFilterCount,
  clearedFilters,
  foldedFilterCount,
  isFiltered,
  type MasterListFilters,
} from "./filters";

const NO_TAGS: readonly TagRow[] = [];
const NO_BOARDS: readonly BoardRow[] = [];

export type ToolbarProps = {
  readonly filters: MasterListFilters;
  /**
   * The search box's text when the parent keeps a draft of it (the URL write is
   * debounced, so `filters.query` lags behind the keyboard). Defaults to `filters.query`.
   */
  readonly query?: string;
  /** Told when the search box gains or loses focus, so a URL change never types over it. */
  readonly onSearchFocusChange?: (focused: boolean) => void;
  readonly projects: readonly { readonly id: string; readonly name: string }[];
  readonly agents: readonly AgentOption[];
  /** Every tag, for the `?tag=<slug>` select. The canvas writes the same param. */
  readonly tags?: readonly TagRow[];
  /**
   * Every board, for the `?board=<slug>` select. The canvas writes the same param when
   * a board card is clicked, so a group focused on the canvas is already focused in the list.
   */
  readonly boards?: readonly BoardRow[];
  readonly visibleCount: number;
  readonly totalCount: number;
  readonly onChange: (patch: Partial<MasterListFilters>) => void;
};

export function Toolbar({
  filters,
  query = filters.query,
  onSearchFocusChange,
  projects,
  agents,
  tags = NO_TAGS,
  boards = NO_BOARDS,
  visibleCount,
  totalCount,
  onChange,
}: ToolbarProps) {
  const [sheetOpen, setSheetOpen] = useState(false);
  const sheetButton = useRef<HTMLButtonElement | null>(null);
  const moreButton = useRef<HTMLButtonElement | null>(null);
  // Which button opened the sheet ("Filtros" on a phone, "Mais filtros" at 60–80rem): focus goes
  // back to it.
  const opener = useRef<HTMLButtonElement | null>(null);

  const options: FilterOptions = { projects, agents, tags, boards };
  const sheetCount = activeFilterCount(filters);
  const foldedCount = foldedFilterCount(filters);

  const openSheet = (button: HTMLButtonElement | null): void => {
    opener.current = button;
    setSheetOpen(true);
  };

  const closeSheet = (): void => {
    setSheetOpen(false);
    (opener.current ?? sheetButton.current)?.focus();
  };

  return (
    <div
      role="search"
      aria-label={tr("List filters")}
      data-testid="master-list-toolbar"
      className="border-border bg-bg flex flex-col gap-2 border-b px-3 py-2 sm:px-4"
    >
      <div className="wide:items-end flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="wide:w-48 wide:flex-none min-w-0 flex-1">
          <label
            htmlFor="master-list-search"
            className={cx(FIELD_LABEL, "wide:not-sr-only sr-only")}
          >
            {tr("Search tasks")}
          </label>
          <input
            id="master-list-search"
            type="search"
            value={query}
            placeholder={tr("Search…")}
            onChange={(event) => onChange({ query: event.target.value })}
            onFocus={() => onSearchFocusChange?.(true)}
            onBlur={() => onSearchFocusChange?.(false)}
            className={FIELD}
          />
        </div>

        <button
          ref={sheetButton}
          type="button"
          aria-haspopup="dialog"
          aria-expanded={sheetOpen}
          data-testid="master-list-filters-button"
          onClick={() => openSheet(sheetButton.current)}
          className={cx(BUTTON, "wide:hidden")}
        >
          {tr("Filters")}{" "}
          {sheetCount > 0 ? (
            <span className="text-teal font-medium tabular-nums">({sheetCount})</span>
          ) : null}
        </button>

        <FilterSelects
          value={filters}
          options={options}
          onChange={onChange}
          layout="bar"
          stamp
          className="wide:contents hidden"
          secondaryClassName="master-list__fold"
        />

        {/* HITL and the archive ride on the first row, bottom-aligned with the fields. */}
        <FilterChips
          value={filters}
          options={options}
          onChange={onChange}
          layout="bar"
          stamp
          groups={["show"]}
          className="wide:flex wide:self-end wide:pb-0.5 master-list__fold hidden"
        />

        {/* Between 60 and 80rem the bar held three or four rows. There the
            secondary filters (Tag, Board, Mostrar, Criadas por) fold behind this button, which
            opens the same sheet as the phone's "Filtros"; from 80rem they are inline again. */}
        <button
          ref={moreButton}
          type="button"
          aria-haspopup="dialog"
          aria-expanded={sheetOpen}
          data-testid="master-list-more-filters"
          onClick={() => openSheet(moreButton.current)}
          className={cx(BUTTON, "master-list__more self-end")}
        >
          {tr("More filters")}{" "}
          {foldedCount > 0 ? (
            <span className="text-teal font-medium tabular-nums">({foldedCount})</span>
          ) : null}
        </button>

        <span
          data-testid="master-list-count"
          title={tr("{visibleCount} of {totalCount} tasks", { visibleCount, totalCount })}
          className="text-text-muted wide:ml-auto wide:self-end wide:leading-9 shrink-0 text-xs whitespace-nowrap tabular-nums"
        >
          {tr("{visibleCount} of {totalCount}", { visibleCount, totalCount })}
        </span>
      </div>

      <div className="wide:flex hidden flex-wrap items-center gap-x-5 gap-y-2">
        <FilterChips
          value={filters}
          options={options}
          onChange={onChange}
          layout="bar"
          stamp
          groups={["status"]}
          className="contents"
        />
        <FilterChips
          value={filters}
          options={options}
          onChange={onChange}
          layout="bar"
          stamp
          groups={["creator"]}
          className="master-list__fold contents"
        />
        {isFiltered(filters) ? (
          <button
            type="button"
            onClick={() => onChange(clearedFilters(filters))}
            className={BUTTON_QUIET}
          >
            {tr("Clear filters")}
          </button>
        ) : null}
      </div>

      {sheetOpen ? (
        <FilterSheet
          filters={filters}
          options={options}
          onApply={(patch) => {
            onChange(patch);
            closeSheet();
          }}
          onClose={closeSheet}
        />
      ) : null}
    </div>
  );
}

/**
 * The count and the bulk actions while at least one row is checked.
 *
 * It used to be the toolbar's last line, so checking the first row pushed every
 * row down by its height (44 px) and a second click at the same spot hit the next row. It is now
 * the list's last band, under the scroll area: appearing, it only takes height from the bottom of
 * the scroll area, so no row moves. It is last in the DOM too (it used to
 * be drawn last with `order-last` while sitting before the rows), so Tab meets the rows first and
 * then the bulk actions, in the order they are seen.
 */
export function SelectionBar({
  count,
  actions = null,
  onClear,
}: {
  readonly count: number;
  readonly actions?: ReactNode;
  readonly onClear: () => void;
}) {
  if (count === 0) return null;
  return (
    <div
      className="master-list__selection border-border bg-bg-elev text-teal text-data flex shrink-0 flex-wrap items-center gap-2 border-t px-3 py-2 sm:px-4"
      data-testid="master-list-selection"
    >
      <span className="tabular-nums">
        {count === 1
          ? tr("{count} selected", { count })
          : tr("{count} selected", { count }, "plural")}
      </span>
      {actions}
      <button type="button" onClick={onClear} className={BUTTON_QUIET}>
        {tr("Clear selection")}
      </button>
    </div>
  );
}
