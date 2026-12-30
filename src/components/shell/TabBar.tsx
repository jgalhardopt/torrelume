"use client";

/**
 * The phone's navigation, under 40rem: tabs at the foot of the screen, in thumb
 * reach. Four of them: Sala (where the phone opens), Aprovações,
 * Triagem (the unfiled tasks) and Mais, which opens the same menu as the top bar's with
 * Lista and Canvas added (the phone has no tab for either). The comms are icons in the top bar.
 *
 * The bar is the last child of the page column, not `position: fixed`: the column ends above it,
 * so nothing scrolls behind it, and every sheet (project panel, task detail, inbox drawer; fixed,
 * z-30/z-40) covers it while open without a z-index race. It pads itself by the home-indicator
 * safe area. Each tab is at least 56 px tall and a quarter of the width (80 px at 320 px).
 */
import { tr } from "@/i18n/common";
import Link from "next/link";
import type { ReactNode } from "react";
import { useIsOwner } from "@/components/people/viewer-context";
import { cx } from "@/components/ui";
import { NavIcon, type IconName } from "./nav-icons";
import {
  APPROVALS,
  CANVAS,
  INBOX_HREF,
  LISTA,
  SALA,
  TRIAGEM_LABEL,
  isInMore,
  moreItems,
  type NavLinkItem,
} from "./nav-items";
import { approvalsName, inboxName } from "./MainNav";
import { useShellNav, viewLinkClick, type ShellNavValue } from "./ShellNav";

const TAB = cx(
  "relative flex min-h-14 min-w-0 flex-col items-center justify-center gap-0.5 px-1 text-xs transition-colors",
  "outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-teal",
);

function TabFace({
  icon,
  label,
  current,
  count,
  tone,
}: {
  readonly icon: IconName;
  readonly label: string;
  readonly current: boolean;
  readonly count?: number | null;
  readonly tone?: "terracotta" | "orange";
}): ReactNode {
  return (
    <>
      {current ? (
        <span aria-hidden="true" className="bg-teal absolute inset-x-4 top-0 h-0.5 rounded-full" />
      ) : null}
      <span aria-hidden="true" className="flex items-center gap-1">
        <NavIcon name={icon} className="size-5" />
        {count === undefined ? null : (
          // The slot is kept while the figure is unknown or zero, so the icon does not
          // shift when the figure arrives after paint.
          <span
            className={cx(
              "inline-block min-w-[2ch] font-mono text-xs tabular-nums",
              (count === null || count <= 0) && "invisible",
              tone === "orange" ? "text-orange" : "text-terracotta",
            )}
          >
            {count !== null && count > 0 ? count : null}
          </span>
        )}
      </span>
      <span aria-hidden="true" className="max-w-full truncate">
        {label}
      </span>
    </>
  );
}

function tabClass(current: boolean): string {
  return cx(TAB, current ? "text-teal" : "text-text-muted hover:text-text");
}

/** Another person has no control room, approvals or Triage: their tabs are the two views and the calendar. */
const MEMBER_TABS: readonly NavLinkItem[] = [
  LISTA,
  CANVAS,
  ...moreItems(false).filter((item) => item.key === "calendario"),
];

function MemberTabs({ nav }: { readonly nav: ShellNavValue }) {
  return MEMBER_TABS.map((item) => {
    const view = item.key === "lista" ? "list" : item.key === "canvas" ? "canvas" : null;
    return (
      <Link
        key={item.key}
        href={item.href}
        prefetch={false}
        onClick={view === null ? undefined : viewLinkClick(nav, view)}
        aria-current={nav.current === item.key ? "page" : undefined}
        aria-label={item.label}
        data-testid={`tab-${item.key}`}
        className={tabClass(nav.current === item.key)}
      >
        <TabFace
          icon={item.key as IconName}
          label={item.label}
          current={nav.current === item.key}
        />
      </Link>
    );
  });
}

export function TabBar() {
  const nav = useShellNav();
  const owner = useIsOwner();
  if (nav === null) return null;

  const { current } = nav;
  const moreCurrent = owner
    ? isInMore(current, true)
    : current === "contactos" || current === "search";

  return (
    <nav
      aria-label={tr("Main navigation")}
      data-testid="tab-bar"
      className="torrelume-tabbar border-border bg-bg-elev grid shrink-0 grid-cols-4 border-t sm:hidden"
    >
      {owner ? (
        <>
          <Link
            href={SALA.href}
            prefetch={false}
            aria-current={current === "sala" ? "page" : undefined}
            aria-label={SALA.label}
            data-testid="tab-sala"
            className={tabClass(current === "sala")}
          >
            <TabFace icon="sala" label={SALA.label} current={current === "sala"} />
          </Link>

          <Link
            href={APPROVALS.href}
            prefetch={false}
            aria-current={current === "approvals" ? "page" : undefined}
            aria-label={approvalsName(nav.approvalsCount)}
            data-testid="tab-approvals"
            className={tabClass(current === "approvals")}
          >
            <TabFace
              icon="approvals"
              label={APPROVALS.label}
              current={current === "approvals"}
              count={nav.approvalsCount}
              tone="terracotta"
            />
          </Link>

          {nav.openInbox !== null ? (
            <button
              type="button"
              onClick={nav.openInbox}
              aria-haspopup="dialog"
              aria-expanded={nav.inboxOpen}
              aria-label={inboxName(nav.inboxCount)}
              data-testid="tab-inbox"
              className={tabClass(false)}
            >
              <TabFace
                icon="inbox"
                label={TRIAGEM_LABEL}
                current={false}
                count={nav.inboxCount}
                tone="orange"
              />
            </button>
          ) : (
            <Link
              href={INBOX_HREF}
              prefetch={false}
              aria-label={inboxName(nav.inboxCount)}
              data-testid="tab-inbox"
              className={tabClass(false)}
            >
              <TabFace
                icon="inbox"
                label={TRIAGEM_LABEL}
                current={false}
                count={nav.inboxCount}
                tone="orange"
              />
            </Link>
          )}
        </>
      ) : (
        <MemberTabs nav={nav} />
      )}

      <button
        type="button"
        onClick={(event) => nav.more.toggle(event.currentTarget, "above-end", "tabs")}
        aria-expanded={nav.more.expandedFrom === "tabs"}
        aria-controls={nav.more.id}
        aria-label={tr("More")}
        data-current={moreCurrent || undefined}
        data-testid="tab-more"
        className={tabClass(moreCurrent)}
      >
        <TabFace icon="more" label={tr("More")} current={moreCurrent} />
      </button>
    </nav>
  );
}
