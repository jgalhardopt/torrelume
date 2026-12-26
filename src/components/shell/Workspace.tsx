"use client";

/**
 * The one client component that owns the live graph.
 *
 * Before this work package the canvas held `useLiveGraph` itself. With a second view over the
 * same data that would mean two Realtime channels and two copies of the snapshot drifting
 * apart, so the hook moved up here: the canvas, the master list, the slide-over and the top
 * bar's status dot all read the same `snapshot` / `status`.
 *
 * The slide-over also moved up, for the same reason from the other direction: `?project=&task=`
 * is set by a cloud click *and* by a master-list row click, and the panel must open over
 * whichever view is on screen. It sits outside both view boxes so the hidden one cannot take
 * it out of the a11y tree with it.
 *
 * View switching keeps the canvas mounted (see `shell.css`): React Flow's restored viewport and
 * node selection are expensive state that a remount would throw away. The list is mounted the
 * first time it is asked for and then kept, so filters and scroll survive a round trip to the
 * canvas — but a session that never opens it never pays for 300 rows of DOM.
 */
import { tr } from "@/i18n/common";
import { useMemo, useState, type ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import { CanvasView } from "@/components/canvas/CanvasView";
import { MasterList } from "@/components/master-list";
import { SlideOver } from "@/components/slide-over";
import type { AgentOption } from "@/components/slide-over";
import { useLiveGraph } from "@/hooks/useLiveGraph";
import { usePhone } from "@/hooks/usePhone";
import type { GraphSnapshot } from "@/lib/data/types";
import type { FirstStepsDone } from "@/lib/sala/first-steps";
import "./shell.css";
import { ShellNav, type ShellInbox } from "./ShellNav";
import { CONTENT_ID } from "./content-id";
import { SkipLink } from "./SkipLink";
import { TabBar } from "./TabBar";
import { TopBar, viewFromParams, type CanvasFocus } from "./TopBar";
import { ToastProvider } from "./Toaster";

const NO_AGENTS: readonly AgentOption[] = [];

export type WorkspaceProps = {
  /** The server-rendered snapshot; `useLiveGraph` keeps it current from here on. */
  readonly initial: GraphSnapshot;
  readonly agents?: readonly AgentOption[];
  /** Forwarded to `TopBar` — see `TopBarProps.actions`. */
  readonly actions?: ReactNode;
  /** The first-run steps left, for the empty canvas (`loadFirstSteps`). */
  readonly firstSteps?: FirstStepsDone | null;
};

export function Workspace({
  initial,
  agents = NO_AGENTS,
  actions,
  firstSteps = null,
}: WorkspaceProps) {
  const { snapshot, status } = useLiveGraph(initial);
  const searchParams = useSearchParams();
  const view = viewFromParams(searchParams, usePhone());
  const isList = view === "list";

  // "Mount on demand, then keep": adjusting state during render rather than in an effect, so
  // the list is in the tree for the very first paint of `?view=list`.
  const [listMounted, setListMounted] = useState(isList);
  if (isList && !listMounted) setListMounted(true);

  // The inbox is every unfiled task of the snapshot (the drawer filters the same way).
  const inboxCount = useMemo(
    () => snapshot.tasks.filter((task) => task.project_id === null).length,
    [snapshot.tasks],
  );
  const inbox = useMemo<ShellInbox>(
    () => ({ tasks: snapshot.tasks, projects: snapshot.projects, agents }),
    [snapshot.tasks, snapshot.projects, agents],
  );

  // `?board=` wins over `?tag=` exactly as `CanvasView` reads them; a slug that no
  // longer matches a row still shows (as the slug) so the chip can clear a stale URL.
  const boardSlug = searchParams.get("board");
  const tagSlug = searchParams.get("tag");
  const focus = useMemo<CanvasFocus | null>(() => {
    if (boardSlug !== null) {
      const board = snapshot.boards.find((row) => row.slug === boardSlug);
      return { kind: "board", label: board?.title ?? boardSlug };
    }
    if (tagSlug !== null) {
      const tag = snapshot.tags.find((row) => row.slug === tagSlug);
      return { kind: "tag", label: tag?.name ?? tagSlug };
    }
    return null;
  }, [boardSlug, tagSlug, snapshot.boards, snapshot.tags]);

  // `ShellNav` carries the live counts, the inbox drawer, the "Mais" menu and the ⌘K
  // palette for both bars; the phone tab bar closes the page column under `<main>`.
  // The inbox count is the snapshot's; the Aprovações figure is the pending approval requests
  // /approvals lists, which the snapshot does not hold, so `ShellNav` reads it itself.
  return (
    <ToastProvider>
      <ShellNav pathname="/" inboxCount={inboxCount} inbox={inbox} snapshot={snapshot}>
        <SkipLink />
        <TopBar status={status} focus={focus} actions={actions} />

        <main
          id={CONTENT_ID}
          tabIndex={-1}
          aria-label={isList ? tr("Master list") : "Canvas"}
          className="torrelume-workspace outline-none"
          data-view={view}
        >
          {/* Every page has one h1; the views draw their own titles, so the home
              page's is for screen readers and the headings list. */}
          <h1 className="sr-only">{isList ? tr("List") : "Canvas"}</h1>
          <div
            className="torrelume-view"
            data-active={!isList}
            data-testid="view-canvas"
            inert={isList}
            aria-hidden={isList}
          >
            <CanvasView snapshot={snapshot} firstSteps={firstSteps} />
          </div>

          <div
            className="torrelume-view overflow-hidden"
            data-active={isList}
            data-testid="view-list"
            inert={!isList}
            aria-hidden={!isList}
          >
            {/* "Partilhar seleção" hangs off `onSelectionChange`; the list already
              tracks the selection and shows its count. */}
            {listMounted ? <MasterList snapshot={snapshot} agents={agents} /> : null}
          </div>
        </main>

        <TabBar />

        {/* One panel for both views — `?project=` decides whether it is on screen at all. */}
        <SlideOver snapshot={snapshot} agents={agents} />
      </ShellNav>
    </ToastProvider>
  );
}
