"use client";

/**
 * The list's filters below `wide` (60rem): one sheet behind the toolbar's
 * "Filtros (n)" button, so the first task is on the first screen of a phone instead of below
 * ~600 px of selects and chips.
 *
 * The sheet edits a draft: nothing reaches the URL until "Aplicar"; "Limpar" resets the draft's
 * filters (not the archive mode or the order, as "limpar filtros" in the toolbar); closing it
 * (✕, `Esc`, the backdrop) drops the draft. A bottom sheet on a phone, a centred dialog from
 * `sm` up, on the opaque `panel` surface. Same dialog contract as `HelpDialog`: portalled, `Tab`
 * trapped, focus on the panel when it opens and back on the opener when it closes (the opener
 * owns that half).
 */
import { tr } from "@/i18n/work";
import { useCallback, useId, useRef, useState, type KeyboardEvent } from "react";
import { useEscapeOverlay } from "@/components/overlay-stack";
import { Portal } from "@/components/portal";
import { BUTTON, BUTTON_PRIMARY, BUTTON_QUIET, cx } from "@/components/ui";
import { FilterChips, FilterSelects, type FilterOptions } from "./FilterControls";
import { clearedFilters, type MasterListFilters } from "./filters";

const FOCUSABLE =
  'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

export type FilterSheetProps = {
  readonly filters: MasterListFilters;
  readonly options: FilterOptions;
  /** Everything the sheet holds except the search text, which stays in the toolbar. */
  readonly onApply: (patch: Partial<MasterListFilters>) => void;
  readonly onClose: () => void;
};

export function FilterSheet({ filters, options, onApply, onClose }: FilterSheetProps) {
  const [draft, setDraft] = useState<MasterListFilters>(filters);
  const headingId = useId();
  const panelRef = useRef<HTMLDivElement | null>(null);

  // A callback ref, not an effect: `Portal` renders its children after its own mount, so on
  // this component's first commit the panel does not exist yet.
  const attachPanel = useCallback((node: HTMLDivElement | null): void => {
    panelRef.current = node;
    node?.focus();
  }, []);

  useEscapeOverlay(onClose);

  const patch = useCallback((next: Partial<MasterListFilters>): void => {
    setDraft((current) => ({ ...current, ...next }));
  }, []);

  const apply = (): void => {
    const { query: _query, ...rest } = draft;
    onApply(rest);
  };

  function trapTab(event: KeyboardEvent<HTMLDivElement>): void {
    if (event.key !== "Tab") return;
    const node = panelRef.current;
    if (node === null) return;
    const focusable = [...node.querySelectorAll<HTMLElement>(FOCUSABLE)];
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (first === undefined || last === undefined) return;
    const active = document.activeElement;
    if (event.shiftKey && (active === first || active === node)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  }

  return (
    <Portal>
      <div
        className="torrelume-dialog-backdrop fixed inset-0 z-50 flex items-end justify-center bg-black/60 sm:items-center"
        data-testid="master-list-filter-backdrop"
        onClick={onClose}
      >
        <div
          ref={attachPanel}
          role="dialog"
          aria-modal="true"
          aria-labelledby={headingId}
          tabIndex={-1}
          data-testid="master-list-filter-sheet"
          onKeyDown={trapTab}
          onClick={(event) => event.stopPropagation()}
          className="panel torrelume-dialog-panel rounded-panel flex w-full max-w-lg flex-col overflow-hidden outline-none"
        >
          <header className="border-border flex items-center justify-between gap-3 border-b py-2 pr-2 pl-4">
            <h2 id={headingId} className="text-text text-base font-semibold">
              {tr("Filters")}
            </h2>
            <button
              type="button"
              onClick={onClose}
              aria-label={tr("Close filters")}
              // J (ADR-0022 D5) — an icon control is 44 px both ways under a finger (it was 37 wide).
              className={cx(BUTTON_QUIET, "px-2.5 pointer-coarse:min-w-11 justify-center")}
            >
              <span aria-hidden="true">✕</span>
            </button>
          </header>

          <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto overscroll-contain p-4">
            <FilterSelects
              value={draft}
              options={options}
              onChange={patch}
              layout="sheet"
              className="grid gap-3 sm:grid-cols-2"
            />
            <FilterChips
              value={draft}
              options={options}
              onChange={patch}
              layout="sheet"
              className="flex flex-col gap-4"
            />
          </div>

          <footer className="border-border flex items-center justify-end gap-2 border-t px-4 py-3">
            <button
              type="button"
              data-testid="master-list-filter-clear"
              onClick={() => patch({ ...clearedFilters(draft), query: draft.query })}
              className={BUTTON}
            >
              {tr("Clear")}
            </button>
            <button
              type="button"
              data-testid="master-list-filter-apply"
              onClick={apply}
              className={BUTTON_PRIMARY}
            >
              {tr("Apply")}
            </button>
          </footer>
        </div>
      </div>
    </Portal>
  );
}
