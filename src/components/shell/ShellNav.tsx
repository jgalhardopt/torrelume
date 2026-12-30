"use client";

/**
 * What the top bar and the phone tab bar share on every signed-in page.
 *
 * Both bars show the same destinations, the same current-page mark and the same two counts
 * (Aprovações, Triagem), and both can open the one "Mais" menu and the one inbox drawer. This
 * provider holds that state once and mounts the things that must exist exactly once per page:
 * the "Mais" menu (it carries the Ajuda button, whose `?` hotkey would fire twice if it were
 * mounted twice), the inbox drawer and the ⌘K palette.
 *
 * Two hosts: `Workspace` on the home page (live counts and inbox from the Realtime snapshot) and
 * `AdminShell` on the `(admin)` pages (counts read in the browser by `useNavCounts`; the inbox is a link to the home
 * page with the drawer open). Only the host knows the pathname, so no nav component calls
 * `usePathname` itself.
 */
import { tr } from "@/i18n/common";
import {
  Fragment,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { InboxDrawer } from "@/components/inbox";
import { cx } from "@/components/ui";
import { useIsOwner } from "@/components/people/viewer-context";
import type { GraphSnapshot, ProjectRow } from "@/lib/data/types";
import type { TaskRow } from "@/lib/tasks/sort";
import { homeUrl, replaceUrl } from "@/lib/url/replace-url";
import { CommandPalette } from "./CommandPalette";
import { HelpButton } from "./HelpButton";
import { MailFigure, correioName } from "./MailFigure";
import { NavIcon } from "./nav-icons";
import {
  CANVAS,
  INBOX_PARAM,
  INLINE_CANDIDATES,
  LISTA,
  NAV_GROUP_LABEL,
  currentNav,
  moreItems,
  type GroupedNavItem,
  type NavKey,
} from "./nav-items";
import {
  MENU_ITEM,
  MENU_ITEM_CURRENT,
  MenuPopover,
  useMenu,
  type MenuPlacement,
  type MenuSource,
} from "./NavMenu";
import { hasAtlas, useAtlasSetup } from "./setup-context";
import { useMailUnread } from "./useMailUnread";
import { useNavCounts } from "./useNavCounts";
import { useShellView, type ShellView } from "./view";

export interface ShellNavValue {
  readonly pathname: string;
  /** The home page (`/`), where Lista and Canvas are views rather than routes. */
  readonly home: boolean;
  readonly view: ShellView;
  readonly setView: (next: ShellView) => void;
  readonly current: NavKey | null;
  /**
   * The pending approval requests, the figure beside Aprovações: what /approvals lists.
   * `null` when unknown (the read failed or is still on its way): no figure is shown.
   */
  readonly approvalsCount: number | null;
  readonly inboxCount: number | null;
  /**
   * Unread messages across the mail accounts' INBOX, the figure beside Correio
   * (`useMailUnread`). `null` when unknown or unreadable: no figure is shown.
   */
  readonly mailUnread: number | null;
  /** `false` when there is no mail account: Mail is then marked as not set up. */
  readonly mailSetUp: boolean;
  /** Opens the drawer on this page; `null` where the drawer has no data (the inbox is a link). */
  readonly openInbox: (() => void) | null;
  readonly inboxOpen: boolean;
  readonly more: {
    readonly id: string;
    readonly expandedFrom: MenuSource | null;
    readonly toggle: (anchor: HTMLElement, placement: MenuPlacement, source: MenuSource) => void;
  };
  /**
   * The "Mais" entries the top bar shows inline (the first n of `INLINE_CANDIDATES`).
   * `MainNav` measures and reports it; the menu opened from the bar leaves those out.
   */
  readonly inlineMore: readonly NavKey[];
  /** The entries that may be drawn inline: Atlas only where it is set up. */
  readonly candidates: readonly GroupedNavItem[];
  readonly setInlineCount: (count: number) => void;
}

const ShellNavContext = createContext<ShellNavValue | null>(null);

function SignOut() {
  return (
    <form action="/logout" method="post">
      <button type="submit" data-testid="sign-out" className={cx(MENU_ITEM, "w-full")}>
        {tr("Sign out")}
      </button>
    </form>
  );
}

/** The shared nav state, or `null` outside a `ShellNav` (a bare `TopBar` wraps itself). */
export function useShellNav(): ShellNavValue | null {
  return useContext(ShellNavContext);
}

/**
 * A link that, on the home page, switches the view in place (`replaceUrl`, no refetch, the
 * canvas stays mounted) instead of navigating. A modified click still opens a new tab.
 */
export function viewLinkClick(
  nav: ShellNavValue,
  view: ShellView,
): ((event: MouseEvent<HTMLAnchorElement>) => void) | undefined {
  if (!nav.home) return undefined;
  return (event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
      return;
    }
    event.preventDefault();
    nav.setView(view);
  };
}

const PROJECT_PARAM = "project";
const TASK_PARAM = "task";

export interface ShellInbox {
  readonly tasks: readonly TaskRow[];
  readonly projects: readonly ProjectRow[];
  /** So an agent-assigned row names its agent ("para Hermes Dev"), as the list does. */
  readonly agents?: readonly { readonly id: string; readonly name: string }[];
}

export interface ShellNavProps {
  /** The page's pathname, from the host. A bare `TopBar` (loading skeleton) is the home page. */
  readonly pathname?: string;
  /**
   * Leave a count out and `ShellNav` reads it itself, after paint and live
   * (`useNavCounts`); a host that has it already (the home page's live inbox) passes it.
   */
  readonly approvalsCount?: number | null;
  readonly inboxCount?: number | null;
  /** Leave it out and `ShellNav` reads it itself (`/api/mail/unread`), after paint. */
  readonly mailUnread?: number | null;
  /** The drawer's data. Without it the Inbox controls link to the home page instead. */
  readonly inbox?: ShellInbox | null;
  /** The palette searches it; without it the palette lists the destinations only. */
  readonly snapshot?: GraphSnapshot | null;
  readonly children: ReactNode;
}

export function ShellNav({
  pathname = "/",
  approvalsCount: givenApprovals,
  inboxCount: givenInbox,
  mailUnread: givenMail,
  inbox = null,
  snapshot = null,
  children,
}: ShellNavProps) {
  const searchParams = useSearchParams();
  const { view, setView } = useShellView();
  // Approvals, Triage and Mail are the owner's: nothing is asked for another person.
  const owner = useIsOwner();
  const read = useNavCounts({
    pathname,
    approvals: owner && givenApprovals === undefined,
    inbox: owner && givenInbox === undefined,
  });
  const approvalsCount = givenApprovals === undefined ? read.approvals : givenApprovals;
  const inboxCount = givenInbox === undefined ? read.inbox : givenInbox;
  const readMail = useMailUnread(owner && givenMail === undefined, pathname);
  const mailUnread = givenMail === undefined ? readMail.total : givenMail;
  const mailSetUp = readMail.setUp;
  const home = pathname === "/";
  const current = currentNav(pathname, view);
  const moreId = useId();
  const moreMenu = useMenu();
  const [inlineCount, setInlineCount] = useState(0);
  // An Atlas that is not set up stays in the menu, marked, and takes no room in the bar.
  const atlas = hasAtlas(useAtlasSetup());
  const entries = moreItems(owner);
  const candidates = useMemo(
    () =>
      INLINE_CANDIDATES.filter((item) => entries.includes(item) && (atlas || item.key !== "atlas")),
    [atlas, entries],
  );
  const inlineMore = useMemo(
    () => candidates.slice(0, inlineCount).map((item) => item.key),
    [candidates, inlineCount],
  );
  // From the bar the menu holds what the bar could not fit; from the phone's tab bar, everything.
  const hideInMenu = moreMenu.source === "top" ? inlineMore : [];

  // `?inbox=1` is how the Inbox link of another page asks for the drawer: open it on arrival
  // (initial state, so the first paint already has it) and drop the param so a refresh or a
  // shared link does not reopen it. A later `?inbox=1` on this page (⌘K's Inbox row)
  // opens it too, and `&task=<id>` (an unfiled task's link, as in the Sala's rows) opens it on
  // that task.
  const hasInbox = owner && inbox !== null;
  const askedInbox = hasInbox && searchParams.get(INBOX_PARAM) === "1";
  const askedTask =
    askedInbox && searchParams.get(PROJECT_PARAM) === null ? searchParams.get(TASK_PARAM) : null;
  const [inboxOpen, setInboxOpen] = useState(() => askedInbox);
  const [focusTaskId, setFocusTaskId] = useState<string | null>(() => askedTask);
  // Adjusted during render, not in an effect, so the drawer is in the same paint as the ask.
  const [seenAsk, setSeenAsk] = useState(askedInbox);
  if (askedInbox !== seenAsk) {
    setSeenAsk(askedInbox);
    if (askedInbox) {
      setInboxOpen(true);
      setFocusTaskId(askedTask);
    }
  }
  useEffect(() => {
    if (!hasInbox || searchParams.get(INBOX_PARAM) === null) return;
    const params = new URLSearchParams(searchParams.toString());
    params.delete(INBOX_PARAM);
    // The task belonged to the ask; with a project it is the slide-over's and stays.
    if (params.get(PROJECT_PARAM) === null) params.delete(TASK_PARAM);
    replaceUrl(homeUrl(params.toString()));
  }, [hasInbox, searchParams]);

  // The asked task is the drawer's to find (by id) and focus; once it has, the ask is spent.
  const focusDone = useCallback(() => setFocusTaskId(null), []);

  const { toggle: toggleMore } = moreMenu;
  const value = useMemo<ShellNavValue>(
    () => ({
      pathname,
      home,
      view,
      setView,
      current,
      approvalsCount,
      inboxCount,
      mailUnread,
      mailSetUp,
      openInbox: hasInbox ? () => setInboxOpen(true) : null,
      inboxOpen,
      more: {
        id: moreId,
        expandedFrom: moreMenu.open ? moreMenu.source : null,
        toggle: toggleMore,
      },
      inlineMore,
      candidates,
      setInlineCount,
    }),
    [
      pathname,
      home,
      view,
      setView,
      current,
      approvalsCount,
      inboxCount,
      mailUnread,
      mailSetUp,
      hasInbox,
      inboxOpen,
      moreId,
      moreMenu.open,
      moreMenu.source,
      toggleMore,
      inlineMore,
      candidates,
    ],
  );

  return (
    <ShellNavContext.Provider value={value}>
      {children}

      <MenuPopover id={moreId} menu={moreMenu} label={tr("More")} testId="more-menu">
        {/* The phone has no Lista or Canvas tab (it opens on Sala; no canvas editing
            on the phone), so both are rows here; from 40rem they are
            in the top bar. */}
        <div className="label text-text-muted px-3 pt-1 pb-0.5 sm:hidden">
          {NAV_GROUP_LABEL.work}
        </div>
        <Link
          href={LISTA.href}
          prefetch={false}
          onClick={viewLinkClick(value, "list")}
          aria-current={current === "lista" ? "page" : undefined}
          data-testid="more-lista"
          className={cx(MENU_ITEM, "sm:hidden", current === "lista" && MENU_ITEM_CURRENT)}
        >
          <NavIcon name="lista" />
          {LISTA.label}
        </Link>
        <Link
          href={CANVAS.href}
          prefetch={false}
          onClick={viewLinkClick(value, "canvas")}
          aria-current={current === "canvas" ? "page" : undefined}
          className={cx(MENU_ITEM, "sm:hidden", current === "canvas" && MENU_ITEM_CURRENT)}
        >
          <NavIcon name="canvas" />
          {CANVAS.label}
        </Link>
        {/* The entries under their group's heading (Comunicação, Supervisão, Sistema),
            the same groups the top bar draws. A heading is text, not a stop for the keyboard. */}
        {entries
          .filter((item) => !hideInMenu.includes(item.key))
          .map((item, index, shown) => (
            <Fragment key={item.key}>
              {index === 0 || shown[index - 1]?.group !== item.group ? (
                <div
                  data-testid={`more-group-${item.group}`}
                  className={cx("label text-text-muted px-3 pb-0.5", index === 0 ? "pt-1" : "pt-2")}
                >
                  {NAV_GROUP_LABEL[item.group]}
                </div>
              ) : null}
              <Link
                href={item.href}
                prefetch={false}
                aria-current={current === item.key ? "page" : undefined}
                // Atividade keeps the id it had in the bar.
                data-testid={item.key === "activity" ? "activity-button" : `more-${item.key}`}
                aria-label={
                  item.key === "correio" && mailSetUp ? correioName(mailUnread) : undefined
                }
                className={cx(MENU_ITEM, current === item.key && MENU_ITEM_CURRENT)}
              >
                <NavIcon name={item.key} />
                {item.label}
                {item.key === "correio" && mailSetUp ? (
                  <MailFigure value={mailUnread} menu />
                ) : null}
                {(item.key === "atlas" && !atlas) || (item.key === "correio" && !mailSetUp) ? (
                  <span className="text-text-muted ml-auto pl-3 text-xs">{tr("Not set up")}</span>
                ) : null}
              </Link>
            </Fragment>
          ))}
        <div role="separator" className="border-border mx-2 my-1 border-t" />
        {/* The manual is the owner's. Another person has no settings page, so the way out is here. */}
        {owner ? <HelpButton className={MENU_ITEM} /> : <SignOut />}
      </MenuPopover>

      <CommandPalette snapshot={snapshot} />

      {inboxOpen && inbox !== null ? (
        <InboxDrawer
          tasks={inbox.tasks}
          projects={inbox.projects}
          agents={inbox.agents}
          focusTaskId={focusTaskId}
          onFocused={focusDone}
          onClose={() => {
            setInboxOpen(false);
            setFocusTaskId(null);
          }}
        />
      ) : null}
    </ShellNavContext.Provider>
  );
}
