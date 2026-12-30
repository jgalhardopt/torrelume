"use client";

/**
 * The top bar's destinations, from 40rem up (the phone has `TabBar`).
 *
 * Themed groups of icons with a thin rule between them
 * (`nav-items.ts` lists the groups): Sala, Lista and Canvas, the three ways into the work; then
 * the two places with something waiting (Aprovações, Triagem), icon and count, the word too from
 * 60rem; then Comunicação, Supervisão and Sistema, icons only, coming out of "Mais" while they
 * fit. Every icon-only control carries its name (`aria-label`) and shows it in a tooltip on hover
 * and on keyboard focus (`NavTip`, portalled: the bar clips its overflow). The page the user is on
 * carries `aria-current="page"` and a Teal underline at the foot of the bar; when that page lives
 * behind "Mais", the trigger carries the mark.
 *
 * Replaces `AdminNav`, which only the `(admin)` pages had, and the home bar's Canvas /
 * Lista tablist: one bar, the same on every page. On the home page Lista and
 * Canvas still switch the view in place; anywhere else they are links back to it.
 */
import { tr } from "@/i18n/common";
import Link from "next/link";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent,
  type ReactNode,
} from "react";
import { Portal } from "@/components/portal";
import { useIsOwner } from "@/components/people/viewer-context";
import { cx } from "@/components/ui";
import { MailFigure, correioName } from "./MailFigure";
import { NavIcon } from "./nav-icons";
import {
  APPROVALS,
  CANVAS,
  INBOX_HREF,
  LISTA,
  SALA,
  TRIAGEM_LABEL,
  inlineMoreCount,
  isInMore,
  startsGroup,
  type GroupedNavItem,
  type NavLinkItem,
} from "./nav-items";
import { viewLinkClick, type ShellNavValue } from "./ShellNav";

/** Full bar height, so the underline sits on the bar's lower edge; sentence case, never wrapping. */
/** At least 44 px wide under a finger (iPad: the icons were 32 px). */
const ITEM = cx(
  "inline-flex h-full shrink-0 items-center justify-center gap-1.5 whitespace-nowrap border-y-2 border-t-transparent px-2 text-sm transition-colors wide:px-2.5 pointer-coarse:min-w-11",
  "outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-teal",
);
const ITEM_IDLE = "border-b-transparent text-text-muted hover:text-text";
const ITEM_CURRENT = "border-b-teal text-text";

export function itemClass(current: boolean): string {
  return cx(ITEM, current ? ITEM_CURRENT : ITEM_IDLE);
}

/** A count is plain text in its tone (ADR-0022 rule 4: pills are for status only). */
function Count({
  value,
  tone,
  testId,
}: {
  readonly value: number | null;
  readonly tone: "terracotta" | "orange";
  readonly testId: string;
}): ReactNode {
  // The figure is read after paint (`useNavCounts`), so its slot is kept from the first
  // paint (two figures wide, empty and invisible until there is something to say): the bar does
  // not jump when "Aprovações 3" arrives, nor when it goes back to nothing.
  const shown = value !== null && value > 0;
  return (
    <span
      aria-hidden="true"
      data-testid={shown ? testId : undefined}
      className={cx(
        "inline-block min-w-[2ch] font-mono text-xs tabular-nums",
        !shown && "invisible",
        tone === "terracotta" ? "text-terracotta" : "text-orange",
      )}
    >
      {shown ? value : null}
    </span>
  );
}

/**
 * Accessible names that carry the counts (the figures themselves are `aria-hidden`).
 * The Aprovações figure is the approval requests the page lists, in the page's words.
 */
export function approvalsName(count: number | null): string {
  if (count === null || count <= 0) return APPROVALS.label;
  return count === 1
    ? tr("Approvals, 1 request to decide")
    : tr("Approvals, {count} requests to decide", { count });
}

/** "Triagem" on screen; the code keeps `inbox` (see `TRIAGEM_LABEL`). */
export function inboxName(count: number | null): string {
  if (count === null || count <= 0) return TRIAGEM_LABEL;
  return count === 1
    ? tr("Triage, 1 task to file")
    : tr("Triage, {count} tasks to file", { count });
}

/** The tooltip words of the two "À espera de ti" controls. */
export const APPROVALS_TIP = tr("Approvals (HITL): requests to decide");
export const TRIAGEM_TIP = tr("Triage: tasks with no project, to be filed");

/* ---------------------------------------------------------------------------------------------- */
/* NavTip — the name of an icon-only control, on hover (after a short delay) and on keyboard focus */
/* ---------------------------------------------------------------------------------------------- */

const TIP_DELAY_MS = 300;

interface TipState {
  readonly text: string;
  readonly left: number;
  readonly top: number;
}

export interface TipHandlers {
  readonly onPointerEnter: (event: { currentTarget: HTMLElement; pointerType: string }) => void;
  readonly onPointerLeave: () => void;
  readonly onPointerDown: () => void;
  readonly onFocus: (event: FocusEvent<HTMLElement>) => void;
  readonly onBlur: () => void;
}

/**
 * One tooltip for the whole bar. It is `aria-hidden`: the control's own `aria-label` already
 * gives assistive technology the same words, so the tip is for sighted mouse and keyboard users.
 */
export function useNavTip(): {
  readonly tip: (text: string) => TipHandlers;
  readonly node: ReactNode;
} {
  const [state, setState] = useState<TipState | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clear = useCallback((): void => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  }, []);

  const showAt = useCallback((element: HTMLElement, text: string): void => {
    const rect = element.getBoundingClientRect();
    setState({ text, left: rect.left + rect.width / 2, top: rect.bottom + 6 });
  }, []);

  const hide = useCallback((): void => {
    clear();
    setState(null);
  }, [clear]);

  useEffect(() => {
    if (state === null) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") setState(null);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("scroll", hide, true);
    window.addEventListener("resize", hide);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", hide, true);
      window.removeEventListener("resize", hide);
    };
  }, [hide, state]);

  useEffect(() => clear, [clear]);

  const tip = useCallback(
    (text: string): TipHandlers => ({
      onPointerEnter: ({ currentTarget, pointerType }) => {
        clear();
        // A finger has no hover: on a tablet the tip would stay up after the tap.
        if (pointerType !== "mouse") return;
        timer.current = setTimeout(() => showAt(currentTarget, text), TIP_DELAY_MS);
      },
      onPointerLeave: hide,
      // A click goes somewhere (or opens a menu): the tip has said its piece.
      onPointerDown: hide,
      onFocus: (event) => {
        // Keyboard focus only: a click focuses too, and the tip would then linger.
        if (!event.currentTarget.matches(":focus-visible")) return;
        clear();
        showAt(event.currentTarget, text);
      },
      onBlur: hide,
    }),
    [clear, hide, showAt],
  );

  const node =
    state === null ? null : (
      <Portal>
        <span
          aria-hidden="true"
          data-testid="nav-tip"
          style={{ left: state.left, top: state.top }}
          className="panel rounded-control text-text pointer-events-none fixed z-50 -translate-x-1/2 px-2 py-1 text-xs whitespace-nowrap"
        >
          {state.text}
        </span>
      </Portal>
    );

  return { tip, node };
}

/** The thin rule between two groups. */
function GroupRule(): ReactNode {
  return <span aria-hidden="true" className="bg-border mx-1 h-4 w-px shrink-0 self-center" />;
}

/** An icon-only destination: its name is the `aria-label` and the tooltip. */
function RouteLink({
  item,
  nav,
  tip,
  onClick,
}: {
  readonly item: NavLinkItem;
  readonly nav: ShellNavValue;
  readonly tip: (text: string) => TipHandlers;
  readonly onClick?: ReturnType<typeof viewLinkClick>;
}) {
  const current = nav.current === item.key;
  // Correio carries the unread figure (its name says it too).
  const mail = item.key === "correio";
  return (
    <Link
      href={item.href}
      prefetch={false}
      onClick={onClick}
      aria-current={current ? "page" : undefined}
      aria-label={mail ? correioName(nav.mailUnread) : item.label}
      data-testid={`nav-${item.key}`}
      className={itemClass(current)}
      {...tip(item.label)}
    >
      <NavIcon name={item.key} />
      {mail ? <MailFigure value={nav.mailUnread} /> : null}
    </Link>
  );
}

/** A "Mais" entry drawn in the bar: a rule first when it opens a group. */
function InlineEntry({
  item,
  previous,
  children,
}: {
  readonly item: GroupedNavItem;
  /** The entry before it in the bar; `undefined` for the first, which follows Triagem. */
  readonly previous: GroupedNavItem | undefined;
  readonly children: ReactNode;
}) {
  const rule = previous === undefined || startsGroup(item, previous);
  return (
    <div className="flex h-full shrink-0" data-group={item.group}>
      {rule ? <GroupRule /> : null}
      {children}
    </div>
  );
}

/**
 * How many "Mais" entries fit in the bar, measured. The nav takes the bar's leftover
 * width (`flex-1 basis-0`), so what it holds never changes its own width and the observer cannot
 * loop. Candidate widths come from a hidden row of the same entries, group rules included
 * (re-measured when the font arrives); the fixed part is what is drawn: Sala … Triagem, and Mais.
 */
function useInlineMore(nav: ShellNavValue) {
  const navRef = useRef<HTMLElement>(null);
  const fixedRef = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const { setInlineCount } = nav;
  /** Sala … Triagem plus Mais: the nav never gets narrower than that (it used to be `shrink-0`). */
  const [minWidth, setMinWidth] = useState<number | undefined>(undefined);

  const measure = useCallback(() => {
    const bar = navRef.current;
    const fixed = fixedRef.current;
    const more = moreRef.current;
    const row = measureRef.current;
    if (bar === null || fixed === null || more === null || row === null) return;
    const widths = Array.from(row.children, (child) => (child as HTMLElement).offsetWidth);
    const always = fixed.offsetWidth + more.offsetWidth;
    // 1 px of slack: sub-pixel widths are rounded by `offsetWidth`.
    setInlineCount(inlineMoreCount(bar.clientWidth - 1, always, widths));
    setMinWidth(always > 0 ? always : undefined);
  }, [setInlineCount]);

  useLayoutEffect(() => {
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => measure());
    for (const element of [navRef.current, measureRef.current, fixedRef.current]) {
      if (element !== null) observer.observe(element);
    }
    return () => observer.disconnect();
  }, [measure]);

  return { navRef, fixedRef, moreRef, measureRef, minWidth };
}

/** The word of an "À espera de ti" control: from 60rem only; below, the icon and count say it. */
function WideWord({ children }: { readonly children: ReactNode }) {
  return <span className="hidden wide:inline">{children}</span>;
}

export function MainNav({ nav }: { readonly nav: ShellNavValue }) {
  const owner = useIsOwner();
  const moreCurrent = isInMore(nav.current, false, nav.inlineMore);
  const { navRef, fixedRef, moreRef, measureRef, minWidth } = useInlineMore(nav);
  const { tip, node: tipNode } = useNavTip();
  const inline = nav.candidates.filter((item) => nav.inlineMore.includes(item.key));

  const triagemFace = (
    <>
      <NavIcon name="inbox" />
      <WideWord>{TRIAGEM_LABEL}</WideWord>
      <Count value={nav.inboxCount} tone="orange" testId="inbox-count" />
    </>
  );

  return (
    <nav
      ref={navRef}
      aria-label={tr("Main navigation")}
      data-testid="main-nav"
      className="relative hidden min-w-0 flex-1 basis-0 self-stretch overflow-hidden sm:flex"
      style={minWidth === undefined ? undefined : { minWidth }}
    >
      <div ref={fixedRef} className="flex h-full shrink-0">
        {/* Trabalho */}
        {owner ? <RouteLink item={SALA} nav={nav} tip={tip} /> : null}
        <RouteLink item={LISTA} nav={nav} tip={tip} onClick={viewLinkClick(nav, "list")} />
        <RouteLink item={CANVAS} nav={nav} tip={tip} onClick={viewLinkClick(nav, "canvas")} />

        {owner ? (
          <>
            <GroupRule />

            {/* À espera de ti */}
            <Link
              href={APPROVALS.href}
              prefetch={false}
              aria-current={nav.current === "approvals" ? "page" : undefined}
              aria-label={approvalsName(nav.approvalsCount)}
              data-testid="nav-approvals"
              className={itemClass(nav.current === "approvals")}
              {...tip(APPROVALS_TIP)}
            >
              <NavIcon name="approvals" />
              <WideWord>{APPROVALS.label}</WideWord>
              <Count value={nav.approvalsCount} tone="terracotta" testId="hitl-counter" />
            </Link>

            {nav.openInbox !== null ? (
              <button
                type="button"
                onClick={nav.openInbox}
                aria-haspopup="dialog"
                aria-expanded={nav.inboxOpen}
                aria-label={inboxName(nav.inboxCount)}
                data-testid="inbox-button"
                className={itemClass(false)}
                {...tip(TRIAGEM_TIP)}
              >
                {triagemFace}
              </button>
            ) : (
              <Link
                href={INBOX_HREF}
                prefetch={false}
                aria-label={inboxName(nav.inboxCount)}
                data-testid="inbox-button"
                className={itemClass(false)}
                {...tip(TRIAGEM_TIP)}
              >
                {triagemFace}
              </Link>
            )}
          </>
        ) : null}
      </div>

      {/* The Mais entries that fit, in menu order, a rule before each group. */}
      {inline.map((item, index) => (
        <InlineEntry key={item.key} item={item} previous={inline[index - 1]}>
          <RouteLink item={item} nav={nav} tip={tip} />
        </InlineEntry>
      ))}

      {/* The rule and Mais are measured together (`moreRef`): the bar always ends with them. */}
      <div ref={moreRef} className="flex h-full shrink-0">
        <GroupRule />
        <button
          type="button"
          onClick={(event) => nav.more.toggle(event.currentTarget, "below-start", "top")}
          aria-expanded={nav.more.expandedFrom === "top"}
          aria-controls={nav.more.id}
          aria-label={tr("More")}
          data-current={moreCurrent || undefined}
          data-testid="nav-more"
          className={itemClass(moreCurrent)}
          {...tip(tr("More"))}
        >
          <NavIcon name="more" />
        </button>
      </div>

      {/* The ruler: every candidate drawn once, out of sight and out of reach, to be measured. Each
          one carries the rule it would bring (the first always does: it follows Triagem). */}
      <div
        ref={measureRef}
        aria-hidden="true"
        inert
        className="pointer-events-none invisible absolute top-0 left-0 flex h-0 overflow-hidden"
      >
        {nav.candidates.map((item, index) => (
          <InlineEntry key={item.key} item={item} previous={nav.candidates[index - 1]}>
            <span className={itemClass(false)}>
              <NavIcon name={item.key} />
              {/* The figure's slot, so Correio is measured at the width it is drawn. */}
              {item.key === "correio" ? <MailFigure value={null} /> : null}
            </span>
          </InlineEntry>
        ))}
      </div>

      {tipNode}
    </nav>
  );
}
