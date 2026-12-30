"use client";

/**
 * The ⌘K/Ctrl+K command palette.
 *
 * The canvas is spatial and the list is filtered, so finding a specific project among hundreds
 * meant hunting. This is one keyboard shortcut to any project, task, board, tag, or fixed page,
 * ranked by a simple prefix-first match over the live snapshot (no round trip).
 *
 * The dialog only mounts while open, so its `useEscapeOverlay` registration (Escape + focus
 * return) lives exactly as long as the palette does and cannot shadow another overlay's Escape.
 */
import { tr } from "@/i18n/common";
import { useCallback, useEffect, useId, useMemo, useState, type KeyboardEvent } from "react";
import { useRouter } from "next/navigation";

import { listPickerProjects } from "@/actions/crm-links";
import { useEscapeOverlay } from "@/components/overlay-stack";
import { useIsOwner } from "@/components/people/viewer-context";
import { Portal } from "@/components/portal";
import { Kbd } from "@/components/ui";
import type { GraphSnapshot } from "@/lib/data/types";
import { safeAction } from "@/lib/safe-action";
import { useAtlasSetup } from "./setup-context";
import {
  SEARCH_ALL_ID,
  buildPaletteItems,
  paletteResults,
  type PaletteItem,
  type PaletteProject,
} from "@/lib/palette/items";

/** The top bar's Pesquisar button opens the palette through this event. */
const OPEN_EVENT = "torrelume:open-palette";

/** Opens the palette from anywhere on the page (it is mounted once, by `ShellNav`). */
export function openCommandPalette(): void {
  window.dispatchEvent(new Event(OPEN_EVENT));
}

/**
 * `snapshot` is `null` on the `(admin)` pages, which have no graph loaded: the palette then lists
 * the destinations (Sala, Lista, Aprovações…) and the projects, which it asks for when it opens. On
 * every page a typed query also offers "Pesquisar «q» em tudo", the full search page: the button
 * says "Pesquisar".
 */
export function CommandPalette({ snapshot }: { readonly snapshot: GraphSnapshot | null }) {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent): void => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        // Toggle, not open-only: the muscle memory that opened it closes it too.
        setOpen((current) => !current);
      }
    };
    const onOpen = (): void => setOpen(true);
    window.addEventListener("keydown", onKey);
    window.addEventListener(OPEN_EVENT, onOpen);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener(OPEN_EVENT, onOpen);
    };
  }, []);

  return open ? <PaletteDialog snapshot={snapshot} onClose={() => setOpen(false)} /> : null;
}

/** The projects by name, asked for when the palette opens on a page that has no graph. */
function useListedProjects(wanted: boolean): readonly PaletteProject[] {
  const [projects, setProjects] = useState<readonly PaletteProject[]>([]);
  useEffect(() => {
    if (!wanted) return;
    let live = true;
    void safeAction(() => listPickerProjects()).then((result) => {
      if (live && result.ok) setProjects(result.projects);
    });
    return () => {
      live = false;
    };
  }, [wanted]);
  return projects;
}

function PaletteDialog({
  snapshot,
  onClose,
}: {
  readonly snapshot: GraphSnapshot | null;
  readonly onClose: () => void;
}) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const listId = useId();
  useEscapeOverlay(onClose);

  const { voice } = useAtlasSetup();
  const owner = useIsOwner();
  const projects = useListedProjects(snapshot === null);
  const items = useMemo(
    () => buildPaletteItems(snapshot, { calls: voice, projects, owner }),
    [snapshot, voice, projects, owner],
  );
  const results = useMemo(() => paletteResults(items, query), [items, query]);

  // The Portal mounts this tree one tick after `open`, so an effect on open runs before the input
  // exists (typing after Cmd+K went nowhere until the user clicked).
  // A one-frame retry was not enough either: opened from the "Pesquisar" button the
  // portal attached the input after that frame, focus stayed on the button and the typed keys hit
  // the page's shortcuts. The field takes focus the moment it is attached, whenever that is.
  // `useEscapeOverlay` above already recorded the trigger (its effect runs before the portal
  // mounts), so closing still returns focus to it.
  const focusOnAttach = useCallback((input: HTMLInputElement | null): void => {
    input?.focus();
  }, []);

  // A new query resets the highlight to the best match. Adjusted during render (not in an effect)
  // so the list never paints once with a stale highlight.
  const [highlightedFor, setHighlightedFor] = useState(query);
  if (highlightedFor !== query) {
    setHighlightedFor(query);
    setActive(0);
  }

  // The snapshot is live: a realtime change can shrink the result list while the palette is open.
  // The highlight is clamped to what exists, so Enter always opens the highlighted row instead of
  // silently doing nothing.
  const activeIndex = Math.min(active, Math.max(0, results.length - 1));

  // Focus never enters the list, so the browser does not scroll to the highlighted row by itself.
  const activeId = results[activeIndex]?.id;
  useEffect(() => {
    if (activeId !== undefined) {
      document.getElementById(activeId)?.scrollIntoView?.({ block: "nearest" });
    }
  }, [activeId]);

  const choose = useCallback(
    (item: PaletteItem): void => {
      onClose();
      router.push(item.href);
    },
    [onClose, router],
  );

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive((index) => Math.min(index + 1, Math.max(0, results.length - 1)));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((index) => Math.max(index - 1, 0));
    } else if (event.key === "Enter") {
      const item = results[activeIndex];
      if (item !== undefined) {
        event.preventDefault();
        choose(item);
      }
    }
  }

  return (
    <Portal>
      <div
        className="torrelume-dialog-backdrop fixed inset-0 z-50 flex items-start justify-center bg-black/60 px-4 pt-[15vh]"
        onClick={onClose}
      >
        <div
          role="dialog"
          aria-modal="true"
          aria-label={tr("Search", undefined, "verb")}
          onKeyDown={handleKeyDown}
          onClick={(event) => event.stopPropagation()}
          className="panel border-border shadow-glass torrelume-dialog-panel flex w-full max-w-lg flex-col overflow-hidden rounded-[var(--radius-panel)] border"
        >
          <input
            ref={focusOnAttach}
            value={query}
            aria-label={tr("Search", undefined, "verb")}
            autoComplete="off"
            placeholder={
              snapshot === null
                ? tr("Search or go to a page…")
                : tr("Search projects, tasks, boards, tags…")
            }
            data-testid="palette-input"
            // The highlighted option is announced while arrowing; the rows are never focused.
            role="combobox"
            aria-expanded={results.length > 0}
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={activeId}
            onChange={(event) => setQuery(event.target.value)}
            className="text-text placeholder:text-text-muted border-border focus:border-teal min-h-12 border-b bg-transparent px-4 text-sm outline-none pointer-coarse:text-base"
          />

          <ul
            id={listId}
            role="listbox"
            aria-label={tr("Results")}
            className="max-h-[50vh] overflow-y-auto p-1"
          >
            {results.length === 0 ? (
              <li
                className="text-text-muted px-3 py-6 text-center text-sm"
                data-testid="palette-empty"
              >
                {tr("No results.")}
              </li>
            ) : (
              results.map((item, index) => (
                <li
                  key={item.id}
                  role="presentation"
                  className={
                    item.id === SEARCH_ALL_ID && index > 0 ? "border-border mt-1 border-t pt-1" : ""
                  }
                >
                  {/* The title leads and keeps the room; the hint (a project name
                      can be long) takes at most 40 % beside it, and under 40rem it goes under
                      the title. Each truncates on its own line, with the whole text in `title`. */}
                  <button
                    type="button"
                    // The option itself, not a button inside one: a listbox option may hold no
                    // other control. Focus stays in the input (`aria-activedescendant`).
                    role="option"
                    id={item.id}
                    aria-selected={index === activeIndex}
                    tabIndex={-1}
                    onClick={() => choose(item)}
                    onMouseEnter={() => setActive(index)}
                    title={`${item.label} (${item.hint})`}
                    data-testid={item.id === SEARCH_ALL_ID ? "palette-search-all" : undefined}
                    className={`control flex w-full min-w-0 flex-col items-start justify-center gap-0.5 rounded-[var(--radius-control)] px-3 py-2 text-left sm:flex-row sm:items-center sm:justify-between sm:gap-3 ${
                      index === activeIndex ? "bg-teal/15 text-teal" : "text-text hover:bg-bg-elev"
                    }`}
                  >
                    <span className="w-full min-w-0 truncate text-sm sm:w-auto sm:flex-1">
                      {item.label}
                    </span>
                    <span className="text-text-muted w-full min-w-0 truncate text-xs sm:w-auto sm:max-w-[40%] sm:shrink-0 sm:text-right">
                      {item.hint}
                    </span>
                  </button>
                </li>
              ))
            )}
          </ul>

          <p className="text-text-muted border-border text-xs flex flex-wrap items-center gap-x-4 gap-y-1 border-t px-4 py-2 pointer-coarse:hidden">
            <span className="inline-flex items-center gap-1.5">
              <Kbd>↑</Kbd>
              <Kbd>↓</Kbd>
              {tr("navigate")}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Kbd>Enter</Kbd>
              {tr("open")}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Kbd>Esc</Kbd>
              {tr("close")}
            </span>
          </p>
        </div>
      </div>
    </Portal>
  );
}
