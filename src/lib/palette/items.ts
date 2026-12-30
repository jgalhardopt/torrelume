/**
 * The command palette's pure core: what it can jump to, and how a query narrows it.
 *
 * Kept out of the component so the ranking and the links are unit-tested without React or a router.
 * Everything is derived from the live `GraphSnapshot`, so a project created in another tab is in
 * the palette without a round trip.
 */
import { tr } from "@/i18n/canvas";
import {
  APPROVALS,
  CANVAS,
  INBOX_HREF,
  LISTA,
  MORE_ITEMS,
  SALA,
  TRIAGEM_LABEL,
  moreItems,
  type NavLinkItem,
} from "@/components/shell/nav-items";
import type { GraphSnapshot } from "@/lib/data/types";
import { normaliseSearchQuery } from "@/lib/search/query";

export interface PaletteItem {
  readonly id: string;
  readonly label: string;
  readonly hint: string;
  readonly href: string;
  /**
   * Other words that find the row (lower case), ranked after every label match: the
   * old name "inbox" still finds Triagem, and "hitl" finds Aprovações.
   */
  readonly aliases?: readonly string[];
}

function goTo(
  item: Pick<NavLinkItem, "key" | "label" | "href">,
  aliases?: readonly string[],
): PaletteItem {
  const row: PaletteItem = {
    id: `go:${item.key}`,
    label: item.label,
    hint: tr("Go to"),
    href: item.href,
  };
  return aliases === undefined ? row : { ...row, aliases };
}

/**
 * Fixed destinations that are not part of the snapshot. Every page of the top bar's
 * nav is here, in the nav's order, so ⌘K reaches the same places the bar does. Read from
 * `nav-items` (Lista, Canvas and Inbox, now Triagem, were missing), so the two cannot drift.
 */
/**
 * ADR-0029 — "Call Atlas": opens the call view on `/atlas`, waiting for the tap that
 * starts the call (iOS only starts audio inside a tap, and a palette row is a navigation).
 */
export const CALL_ATLAS_ITEM: PaletteItem = {
  id: "action:atlas-call",
  label: tr("Call Atlas"),
  hint: tr("Voice call"),
  href: "/atlas?ligar=1",
  aliases: [tr("call"), tr("phone")],
};

const VERBS: readonly PaletteItem[] = [
  goTo(SALA),
  goTo(LISTA),
  goTo(CANVAS),
  goTo(APPROVALS, ["hitl"]),
  goTo({ key: "inbox", label: TRIAGEM_LABEL, href: INBOX_HREF }, ["inbox"]),
  ...MORE_ITEMS.flatMap((item) =>
    item.key === "atlas" ? [goTo(item), CALL_ATLAS_ITEM] : [goTo(item)],
  ),
];

const MEMBER_VERBS: readonly PaletteItem[] = [
  goTo(LISTA),
  goTo(CANVAS),
  ...moreItems(false).map((item) => goTo(item)),
];

/** The id of the row that hands the query to the full search page. */
export const SEARCH_ALL_ID = "search:all";

/**
 * "Pesquisar «q» em tudo": the full search page (`/search?q=`), which also reads
 * descriptions and notes. The palette only matches names, so this row ends every non-empty
 * query, and it is the only row when no name matches (Enter then runs it).
 */
export function searchAllItem(query: string): PaletteItem {
  const q = query.trim();
  return {
    id: SEARCH_ALL_ID,
    label: tr('Search "{q}" everywhere', { q }),
    hint: tr("Projects, tasks and notes"),
    href: `/search?q=${encodeURIComponent(q)}`,
  };
}

/**
 * The rows the palette shows: the matches, then the full search for a query /search accepts.
 * A one-character query is not offered "em tudo": /search answers it with "Escreve pelo
 * menos dois caracteres", so the row would lead to nothing.
 */
export function paletteResults(
  items: readonly PaletteItem[],
  query: string,
  limit?: number,
): PaletteItem[] {
  const matches = filterPaletteItems(items, query, limit);
  return normaliseSearchQuery(query) === null ? matches : [...matches, searchAllItem(query)];
}

export interface PaletteProject {
  readonly id: string;
  readonly name: string;
}

const projectItems = (projects: readonly PaletteProject[]): PaletteItem[] =>
  projects.map((project) => ({
    id: `project:${project.id}`,
    label: project.name,
    hint: tr("Project"),
    href: `/?project=${project.id}`,
  }));

/** `null` (a page without the graph, such as the `(admin)` pages): the destinations only. */
export function buildPaletteItems(
  snapshot: GraphSnapshot | null,
  {
    calls = true,
    projects: listed = [],
    owner = true,
  }: {
    readonly calls?: boolean;
    /** Another person gets their own destinations only (ADR-0032). */
    readonly owner?: boolean;
    /** The projects a page without the graph asked for; the snapshot's own win. */
    readonly projects?: readonly PaletteProject[];
  } = {},
): PaletteItem[] {
  // Without a voice key a call could only fail, so it is not offered.
  const all = owner ? VERBS : MEMBER_VERBS;
  const verbs = calls ? all : all.filter((item) => item !== CALL_ATLAS_ITEM);
  if (snapshot === null) return [...verbs, ...projectItems(listed)];

  const projectName = new Map(snapshot.projects.map((project) => [project.id, project.name]));
  const projects = projectItems(snapshot.projects);

  const tasks = snapshot.tasks
    // Soft-deleted and archived work is not a destination.
    .filter((task) => task.deleted_at === null && task.archived_at === null)
    .map((task) => ({
      id: `task:${task.id}`,
      label: task.title,
      hint:
        task.project_id === null ? TRIAGEM_LABEL : (projectName.get(task.project_id) ?? tr("Task")),
      href: `/?view=list&q=${encodeURIComponent(task.title)}`,
    }));

  const boards = snapshot.boards.map((board) => ({
    id: `board:${board.id}`,
    label: board.title,
    hint: tr("Board"),
    href: `/?board=${encodeURIComponent(board.slug)}`,
  }));

  const tags = snapshot.tags.map((tag) => ({
    id: `tag:${tag.id}`,
    label: tag.name,
    hint: tr("Tag"),
    href: `/?tag=${encodeURIComponent(tag.slug)}`,
  }));

  return [...verbs, ...projects, ...tasks, ...boards, ...tags];
}

/**
 * Case-insensitive substring match, ranked: a label that starts with the query first, then a
 * word-start match, then anywhere; ties keep source order. An empty query returns the first
 * `limit` items (the verbs and the first projects). The default is 16, because the
 * fixed destinations alone are that many and every one must be reachable with an empty query.
 */
export function filterPaletteItems(
  items: readonly PaletteItem[],
  query: string,
  limit = 16,
): PaletteItem[] {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) return items.slice(0, limit);

  const scored = items
    .map((item, index) => {
      const label = item.label.toLowerCase();
      const at = label.indexOf(needle);
      if (at === -1) {
        const alias = item.aliases?.some((word) => word.includes(needle)) ?? false;
        return alias ? { item, index, rank: 3 } : null;
      }
      const rank = label.startsWith(needle) ? 0 : at === 0 || label[at - 1] === " " ? 1 : 2;
      return { item, index, rank };
    })
    .filter((entry): entry is { item: PaletteItem; index: number; rank: number } => entry !== null)
    .sort((a, b) => a.rank - b.rank || a.index - b.index);

  return scored.slice(0, limit).map((entry) => entry.item);
}
