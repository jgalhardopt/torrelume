"use client";

/**
 * The top bar (docs/03 §5, 56 px, glass). The same bar on every
 * signed-in page:
 *
 *   logo · [Sala Lista Canvas] | [Aprovações n  Triagem n] | [Atlas Correio Agenda] | [Atividade
 *   Analítica Sentinela] | [Definições Manual] | ⋯ ·········· foco · estado · Pesquisar ⌘K · + Novo ▾
 *
 * The destinations are icons in themed groups (see `MainNav`).
 *
 * Under 40rem the destinations move to the phone tab bar (`TabBar`) and the bar keeps the logo,
 * the live status, search and Novo, and the Comunicação
 * icons (Atlas, Correio, Agenda) and "Ligar ao Atlas", so the comms are one tap away on the
 * phone; Ligar is in the bar at every width (two taps to a call: the call view waits for one). Between 40 and 60rem search and Novo are glyphs; from 60rem
 * search carries its word and key, Novo its word, and an unhealthy live status its words. Those
 * are the shell's only two breakpoints. The nav never shrinks; the focus chip is what gives way.
 *
 * The status dot reports the Realtime channel (`useLiveGraph`): Teal when live, Orange while it
 * reconnects (docs/03 §7: 'offline · a reconectar' in Orange), Terracotta on a hard error. Pages
 * without a live channel (the `(admin)` pages) pass no `status` and show no dot.
 */
import { tr } from "@/i18n/common";
import { useCallback, useEffect, type ReactNode } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { homeUrl, replaceUrl } from "@/lib/url/replace-url";
import type { LiveStatus } from "@/hooks/useLiveGraph";
import type { AtlasSetup } from "@/lib/atlas/setup";
import { isShortcutBlocked } from "@/components/overlay-stack";
import { useIsOwner } from "@/components/people/viewer-context";
import { BUTTON_PRIMARY, BUTTON_QUIET, cx } from "@/components/ui";
import { Wordmark } from "@/components/shell/Wordmark";
import { MainNav, itemClass } from "./MainNav";
import { MailFigure, correioName } from "./MailFigure";
import { NavIcon } from "./nav-icons";
import {
  APPROVALS,
  CANVAS,
  LIGAR,
  LISTA,
  PHONE_COMMS,
  SALA,
  TRIAGEM_LABEL,
  moreItems,
  type GroupedNavItem,
} from "./nav-items";
import { NewMenu } from "./NewMenu";
import { SearchButton } from "./SearchButton";
import { hasAtlas, useAtlasSetup } from "./setup-context";
import { useShellNav, type ShellNavValue } from "./ShellNav";

export { CANVAS_VIEW, LIST_VIEW, VIEW_PARAM, viewFromParams, type ShellView } from "./view";

/**
 * `quiet` is the healthy case: the dot alone says it, so the word is for screen readers only
 * at every width. The three unhealthy cases keep their Orange/Terracotta wording from 60rem up;
 * below that the coloured dot carries the same signal.
 */
const STATUS_STYLE: Record<
  LiveStatus,
  { readonly dot: string; readonly text: string; readonly label: string; readonly quiet?: true }
> = {
  live: { dot: "bg-teal", text: "", label: tr("connected"), quiet: true },
  connecting: { dot: "bg-orange", text: "text-orange", label: tr("connecting") },
  reconnecting: { dot: "bg-orange", text: "text-orange", label: tr("offline, reconnecting") },
  error: { dot: "bg-terracotta", text: "text-terracotta", label: tr("offline, error") },
  off: {
    dot: "bg-text-muted",
    text: "text-text-muted",
    label: tr("real time off"),
    quiet: true,
  },
};

export type TopBarProps = {
  /** Realtime channel health, straight from `useLiveGraph`. Omit where there is no channel. */
  readonly status?: LiveStatus;
  /** Extra controls a host puts before search and Novo. */
  readonly actions?: ReactNode;
  /**
   * The active canvas focus (`?board=<slug>` or `?tag=<slug>`), resolved to a display
   * name by `Workspace`. While set, the bar shows a `Foco: <label> ✕` chip whose one click clears
   * both params — before this the only exits were Esc or re-clicking the same card, and a stray
   * board click left the whole canvas dimmed with nothing on screen saying why.
   */
  readonly focus?: CanvasFocus | null;
};

/**
 * A square icon control of the bar's right-hand cluster: 40 px on the phone (six of
 * them and the logo fit a 320 px screen), 36 px from 40rem, 44 px under a finger there (iPad).
 * Its own class string, not `BUTTON_QUIET`: `cx` does not merge, and Ligar needs another tone.
 */
const QUICK = cx(
  "control inline-flex w-10 min-w-8 shrink items-center justify-center rounded-control border border-transparent transition-colors hover:bg-surface sm:w-9 sm:pointer-coarse:w-11",
  "outline-none focus-visible:ring-2 focus-visible:ring-teal",
);

/** The phone's comms, without an Atlas that is not set up (it stays, marked, in "More"). */
const phoneComms = (setup: AtlasSetup, owner = true): readonly GroupedNavItem[] =>
  PHONE_COMMS.filter(
    (item) => (item.key !== "atlas" || hasAtlas(setup)) && moreItems(owner).includes(item),
  );

/**
 * The phone's Comunicação icons (from 40rem `MainNav` draws them) and "Ligar ao Atlas"
 * at every width. Ligar goes to the address ⌘K uses: the call view opens on `/atlas` and starts
 * nothing until it is tapped again (no accidental calls).
 */
function QuickComms({ nav }: { readonly nav: ShellNavValue }) {
  const setup = useAtlasSetup();
  const owner = useIsOwner();
  return (
    <>
      {phoneComms(setup, owner).map((item) => {
        const current = nav.current === item.key;
        return (
          <Link
            key={item.key}
            href={item.href}
            prefetch={false}
            aria-current={current ? "page" : undefined}
            aria-label={item.key === "correio" ? correioName(nav.mailUnread) : item.label}
            title={item.label}
            data-testid={`quick-${item.key}`}
            className={cx(
              QUICK,
              "relative sm:hidden",
              current ? "text-teal" : "text-text-muted hover:text-text",
            )}
          >
            <NavIcon name={item.key} className="size-5" />
            {/* The unread figure over the envelope. */}
            {item.key === "correio" ? <MailFigure value={nav.mailUnread} badge /> : null}
          </Link>
        );
      })}
      {setup.voice && owner ? (
        <Link
          href={LIGAR.href}
          prefetch={false}
          aria-label={LIGAR.label}
          title={LIGAR.label}
          data-testid="quick-call"
          className={cx(QUICK, "text-teal hover:border-teal/60")}
        >
          <NavIcon name="phone" className="size-5 sm:size-4" />
        </Link>
      ) : null}
    </>
  );
}

export type CanvasFocus = {
  readonly kind: "board" | "tag";
  readonly label: string;
};

/** Written by `CanvasView` (`TAG_PARAM` / `BOARD_PARAM`); cleared together here and there. */
const FOCUS_PARAMS = ["tag", "board"] as const;

export function TopBar(props: TopBarProps) {
  const nav = useShellNav();
  return nav === null ? <PlaceholderBar /> : <Bar nav={nav} {...props} />;
}

/**
 * A bar with no `ShellNav` around it: the home page's loading skeleton (and its "ambiente não
 * configurado" panel). Same shape as the real bar so nothing moves when the page arrives, but
 * inert: no menus, no palette, no `data-testid`. While the page streams, the skeleton and the
 * real bar (still in React's hidden holder) are both in the document for a moment, and a second
 * copy of `new-menu` or `search-button` there made `getByTestId` ambiguous.
 */
function PlaceholderBar() {
  const setup = useAtlasSetup();
  return (
    <header className="torrelume-topbar glass flex min-w-0 shrink-0 flex-nowrap items-center gap-2 overflow-hidden wide:gap-3">
      <Wordmark compact />
      <nav aria-label={tr("Main navigation")} className="hidden shrink-0 self-stretch sm:flex">
        {[SALA, LISTA, CANVAS].map((item) => (
          <Link
            key={item.key}
            href={item.href}
            prefetch={false}
            aria-label={item.label}
            className={itemClass(false)}
          >
            <NavIcon name={item.key} />
          </Link>
        ))}
        <span aria-hidden="true" className="bg-border mx-1 h-4 w-px shrink-0 self-center" />
        <Link
          href={APPROVALS.href}
          prefetch={false}
          aria-label={APPROVALS.label}
          className={itemClass(false)}
        >
          <NavIcon name="approvals" />
          <span className="hidden wide:inline">{APPROVALS.label}</span>
        </Link>
        <span aria-hidden="true" className={itemClass(false)}>
          <NavIcon name="inbox" />
          <span className="hidden wide:inline">{TRIAGEM_LABEL}</span>
        </span>
        <span aria-hidden="true" className={itemClass(false)}>
          <NavIcon name="more" />
        </span>
      </nav>
      <div aria-hidden="true" className="ml-auto flex items-center gap-0.5 opacity-50 sm:gap-2">
        {phoneComms(setup).map((item) => (
          <span key={item.key} className={cx(QUICK, "text-text-muted sm:hidden")}>
            <NavIcon name={item.key} className="size-5" />
          </span>
        ))}
        {setup.voice ? (
          <span className={cx(QUICK, "text-teal")}>
            <NavIcon name="phone" className="size-5 sm:size-4" />
          </span>
        ) : null}
        <span className={cx(BUTTON_QUIET, "px-2.5")}>
          <NavIcon name="search" />
        </span>
        <span className={cx(BUTTON_PRIMARY, "px-2.5")}>
          <NavIcon name="plus" />
        </span>
      </div>
    </header>
  );
}

function Bar({
  nav,
  status,
  actions,
  focus = null,
}: TopBarProps & { readonly nav: ShellNavValue }) {
  const searchParams = useSearchParams();
  const { home, view, setView } = nav;
  const owner = useIsOwner();

  const clearFocus = useCallback((): void => {
    const params = new URLSearchParams(searchParams.toString());
    for (const key of FOCUS_PARAMS) params.delete(key);
    replaceUrl(homeUrl(params.toString()));
  }, [searchParams]);

  // `v` toggles the view from anywhere on the home page, except while typing (a
  // task title with a "v" in it must not teleport the user to the other view).
  useEffect(() => {
    if (!home) return;
    const handle = (event: KeyboardEvent): void => {
      // Auto-repeat ignored: a held `v` used to flip the view back and forth.
      if (event.repeat) return;
      if (event.key !== "v" && event.key !== "V") return;
      // Modifier, typing, or a dialog open (the palette, the panel…): not a hotkey.
      if (isShortcutBlocked(event)) return;
      event.preventDefault();
      setView(view === "list" ? "canvas" : "list");
    };

    window.addEventListener("keydown", handle);
    return () => window.removeEventListener("keydown", handle);
  }, [home, setView, view]);

  const statusStyle = status === undefined ? null : STATUS_STYLE[status];

  // `overflow-hidden` on the bar: if a control still does not fit it is clipped rather than
  // allowed to widen the document — a bar wider than the phone used to drag every `100%`
  // surface in the app past the right edge.
  return (
    <header className="torrelume-topbar glass flex min-w-0 shrink-0 flex-nowrap items-center gap-2 overflow-hidden wide:gap-3">
      <Wordmark compact />

      <MainNav nav={nav} />

      <div className="ml-auto flex min-w-0 shrink items-center gap-0.5 sm:gap-2">
        {/* The one control that gives way when the bar is short (a 40rem window on the canvas
            with a focus on): the name truncates first, the ✕ always stays. */}
        {focus !== null ? (
          <button
            type="button"
            onClick={clearFocus}
            data-testid="focus-chip"
            data-kind={focus.kind}
            aria-label={tr("Clear focus: {label}", { label: focus.label })}
            title={tr("Clear focus (Esc)")}
            className={cx(
              "control-sm text-teal border-teal/40 bg-teal/10 hover:bg-teal/20 rounded-control hidden min-w-8 max-w-48 shrink items-center gap-1.5 border px-2 text-xs whitespace-nowrap transition-colors sm:inline-flex",
              "outline-none focus-visible:ring-2 focus-visible:ring-teal",
            )}
          >
            <span className="min-w-0 truncate">
              <span className="text-teal/70">{tr("Focus:")} </span>
              {focus.label}
            </span>
            <span aria-hidden="true" className="shrink-0">
              ✕
            </span>
          </button>
        ) : null}

        {statusStyle !== null ? (
          <span
            role="status"
            aria-live="polite"
            data-status={status}
            data-testid="live-status"
            className="text-text-muted flex shrink-0 items-center gap-1.5 px-1 text-xs"
          >
            <span aria-hidden="true" className={`size-2 rounded-full ${statusStyle.dot}`} />
            <span
              className={
                statusStyle.quiet === true
                  ? "sr-only"
                  : `${statusStyle.text} sr-only whitespace-nowrap wide:not-sr-only`
              }
            >
              {statusStyle.label}
            </span>
          </span>
        ) : null}

        {actions}

        <QuickComms nav={nav} />
        <SearchButton />
        {/* A task without a project, a new project and the canvas tools are the owner's. */}
        {owner ? <NewMenu nav={nav} /> : null}
      </div>
    </header>
  );
}
