/**
 * Every destination of the control room, in one list.
 *
 * Before this the home bar and the secondary pages had two navigations: the home bar reached
 * Aprovações, Analítica, Sentinela and Manual only through ⌘K, and the secondary pages reached
 * Lista and Canvas only through the logo. The top bar (`MainNav`), the phone tab bar (`TabBar`)
 * and the "Mais" menu all read this file, so a page added here is reachable from every page.
 */
import { tr } from "@/i18n/common";
import type { ShellView } from "./view";

export type NavKey =
  | "sala"
  | "atlas"
  | "lista"
  | "canvas"
  | "approvals"
  | "inbox"
  | "calendario"
  | "activity"
  | "analytics"
  | "sentinela"
  | "search"
  | "settings"
  | "manual"
  | "correio"
  | "contactos";

export interface NavLinkItem {
  readonly key: NavKey;
  readonly href: string;
  readonly label: string;
}

/**
 * The bar's destinations in themed groups, drawn as icons
 * with a thin rule between groups:
 *
 *   Trabalho       Sala · Lista · Canvas
 *   À espera de ti Aprovações n · Triagem n   (icon + count; the word too from 60rem)
 *   Comunicação    Atlas · Correio · Agenda · Contactos
 *   Supervisão     Atividade · Analítica · Sentinela
 *   Sistema        Pesquisa · Definições · Manual (Pesquisa stays the bar's own button)
 *
 * The "Mais" menu (phone, and whatever the bar cannot fit) lists the same groups under headings.
 */
export type NavGroup = "work" | "attention" | "comms" | "oversight" | "system";

export const NAV_GROUP_LABEL: Readonly<Record<NavGroup, string>> = {
  work: tr("Work"),
  attention: tr("Waiting for you"),
  comms: tr("Communication"),
  oversight: tr("Oversight"),
  system: tr("System"),
};

/** A "Mais" entry: a route with the group it is drawn in. */
export interface GroupedNavItem extends NavLinkItem {
  readonly group: Exclude<NavGroup, "work" | "attention">;
}

/** Sala de controlo (ADR-0020 decision 8). Lives under `(admin)`. */
export const SALA: NavLinkItem = { key: "sala", href: "/sala", label: tr("Control room") };
export const LISTA: NavLinkItem = { key: "lista", href: "/?view=list", label: tr("List") };
export const CANVAS: NavLinkItem = { key: "canvas", href: "/?view=canvas", label: "Canvas" };
export const APPROVALS: NavLinkItem = {
  key: "approvals",
  href: "/approvals",
  label: tr("Approvals"),
};

/**
 * The unfiled tasks are "Triagem" on screen ("Inbox" read
 * like the Correio's mailbox, and HITL already names Aprovações). Only the words changed: the
 * task status, the URL (`?inbox=1`), the CLI (`--project inbox`), the API and the test ids keep
 * `inbox`.
 */
export const TRIAGEM_LABEL = tr("Triage");

/**
 * The inbox is a drawer over the home page. Off the home page its link goes to the list with the
 * drawer open (`ShellNav` reads `?inbox=1` once and drops it from the URL).
 */
export const INBOX_PARAM = "inbox";
export const INBOX_HREF = `/?view=list&${INBOX_PARAM}=1`;

/**
 * "Ligar ao Atlas" from every page: the same address ⌘K
 * uses. The call view opens on `/atlas` and waits for a second tap before anything is minted, so
 * a stray tap on the bar never starts a billed call.
 */
export const LIGAR = { href: "/atlas?ligar=1", label: tr("Call Atlas") } as const;

/** Everything behind "Mais", in the order the menu lists it, group by group. */
export const MORE_ITEMS: readonly GroupedNavItem[] = [
  /* Chat with Atlas (Hermes). */
  { key: "atlas", href: "/atlas", label: "Atlas", group: "comms" },
  /* O painel de correio (ADR-0024). */
  { key: "correio", href: "/correio", label: tr("Mail"), group: "comms" },
  /* A agenda (eventos enviados como convite para o Gmail, ADR-0023). */
  { key: "calendario", href: "/calendario", label: tr("Calendar"), group: "comms" },
  /* Pessoas e organizações (ADR-0027). */
  { key: "contactos", href: "/contactos", label: tr("Contacts"), group: "comms" },
  { key: "activity", href: "/activity", label: tr("Activity"), group: "oversight" },
  { key: "analytics", href: "/analytics", label: tr("Analytics"), group: "oversight" },
  /* Mandatos, gasto, eventos e o botão Parar tudo (ADR-0021 D4). */
  { key: "sentinela", href: "/sentinela", label: tr("Sentinel"), group: "oversight" },
  { key: "search", href: "/search", label: tr("Search"), group: "system" },
  { key: "settings", href: "/settings", label: tr("Settings"), group: "system" },
  /* O manual completo (imprimível). */
  { key: "manual", href: "/manual", label: "Manual", group: "system" },
];

/** What another person's navigation holds (ADR-0032): the rest of the list is the owner's. */
const MEMBER_ITEMS: readonly NavKey[] = ["calendario", "contactos", "search"];

const MEMBER_MORE: readonly GroupedNavItem[] = MORE_ITEMS.filter((item) =>
  MEMBER_ITEMS.includes(item.key),
);

/** The "Mais" entries of whoever is looking. */
export const moreItems = (owner: boolean): readonly GroupedNavItem[] =>
  owner ? MORE_ITEMS : MEMBER_MORE;

/**
 * The Comunicação icons the phone's top bar carries (the phone has no `MainNav`):
 * Atlas, Correio and Agenda. Contactos stays behind "Mais".
 */
export const PHONE_COMMS: readonly GroupedNavItem[] = MORE_ITEMS.filter(
  (item) => item.key === "atlas" || item.key === "correio" || item.key === "calendario",
);

/** True when `item` opens a new group after `previous` (a rule is drawn before it). */
export function startsGroup(item: GroupedNavItem, previous: GroupedNavItem | undefined): boolean {
  return previous !== undefined && previous.group !== item.group;
}

const ROUTED: readonly NavLinkItem[] = [SALA, APPROVALS, ...MORE_ITEMS];

/** `/activity` and `/activity/…` are both Atividade; `/activityx` is not. */
function under(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}

/**
 * The destination the user is on. On the home page it is the view (Lista or Canvas); elsewhere
 * the route. `null` for a page that is not a destination (`/dev/components`, `/403`).
 */
export function currentNav(pathname: string, view: ShellView): NavKey | null {
  if (pathname === "/") return view === "list" ? "lista" : "canvas";
  return ROUTED.find((item) => under(pathname, item.href))?.key ?? null;
}

/**
 * The "Mais" entries the top bar shows inline when there is room, in the order they
 * come out of the menu. Pesquisa is left out: the bar already has its own search button.
 */
export const INLINE_CANDIDATES: readonly GroupedNavItem[] = MORE_ITEMS.filter(
  (item) => item.key !== "search",
);

/**
 * How many of `INLINE_CANDIDATES` fit in the bar: "Mais" hides no page there is room for. `available` is the width the nav has, `fixed`
 * what it always shows (Sala … Triagem, and Mais, which stays for Pesquisa and Ajuda), `items` the
 * width of each candidate in order. Candidates come out of the menu in order, so a gap never
 * opens in the middle. Pure, so the arithmetic is tested without a browser.
 */
export function inlineMoreCount(
  available: number,
  fixed: number,
  items: readonly number[],
): number {
  let used = fixed;
  let count = 0;
  for (const width of items) {
    if (!(width > 0) || used + width > available) break;
    used += width;
    count += 1;
  }
  return count;
}

/** True when the current destination lives behind "Mais" (the trigger then carries the mark). */
export function isInMore(
  current: NavKey | null,
  phone: boolean,
  inline: readonly NavKey[] = [],
): boolean {
  if (current === null) return false;
  // The phone has no Canvas or Lista tab (it opens on Sala): both are "Mais" entries.
  if (phone && (current === "canvas" || current === "lista")) return true;
  if (!phone && inline.includes(current)) return false;
  return MORE_ITEMS.some((item) => item.key === current);
}
