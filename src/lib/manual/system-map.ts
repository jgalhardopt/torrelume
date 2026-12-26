/**
 * The drawing of "How it fits together": boxes, arrows and coordinates once, words per language.
 * The arrows are drawn in the order of `EDGES`, which is also their number.
 *
 * A dashed arrow belongs to an optional integration. An SVG text does not wrap, so the lines under
 * a box's name must stay short (`content.test.ts` checks them).
 */
import type { ManualMap, ManualTone } from "./types";

const ZONES = [
  { key: "people", x: 10, y: 30, w: 180, h: 345, tone: "muted" },
  { key: "mail", x: 10, y: 430, w: 180, h: 145, tone: "muted" },
  { key: "automation", x: 250, y: 30, w: 200, h: 145, tone: "muted" },
  { key: "install", x: 250, y: 256, w: 200, h: 319, tone: "teal" },
  { key: "agents", x: 510, y: 30, w: 200, h: 145, tone: "muted" },
  { key: "gateway", x: 770, y: 30, w: 220, h: 145, tone: "muted" },
  { key: "watch", x: 510, y: 256, w: 480, h: 319, tone: "muted" },
] as const satisfies readonly {
  key: string;
  x: number;
  y: number;
  w: number;
  h: number;
  tone: ManualTone;
}[];

const NODES = [
  { id: "guests", x: 22, y: 90, w: 156, h: 64, tone: "muted" },
  { id: "you", x: 22, y: 290, w: 156, h: 64, tone: "teal" },
  { id: "mail", x: 22, y: 490, w: 156, h: 64, tone: "muted" },
  { id: "automation", x: 265, y: 90, w: 170, h: 64, tone: "muted" },
  { id: "app", x: 265, y: 290, w: 170, h: 64, tone: "teal" },
  { id: "supabase", x: 265, y: 490, w: 170, h: 64, tone: "teal" },
  { id: "agents", x: 525, y: 90, w: 170, h: 64, tone: "orange" },
  { id: "atlas", x: 525, y: 290, w: 170, h: 64, tone: "teal" },
  { id: "sentinel", x: 525, y: 490, w: 170, h: 64, tone: "terracotta" },
  { id: "gateway", x: 790, y: 90, w: 180, h: 64, tone: "orange" },
  { id: "telegram", x: 790, y: 290, w: 180, h: 64, tone: "terracotta" },
] as const satisfies readonly {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  tone: ManualTone;
}[];

type Edge = Omit<ManualMap["edges"][number], "text"> & { readonly key: string };

const EDGES = [
  { key: "you-app", from: "you", to: "app", both: true, tone: "teal" },
  {
    key: "guests-app",
    from: "guests",
    to: "app",
    both: true,
    tone: "muted",
    labelAt: 0.45,
    via: [
      [222, 122],
      [222, 270],
    ],
  },
  { key: "app-supabase", from: "app", to: "supabase", both: true, tone: "teal" },
  { key: "agents-app", from: "agents", to: "app", both: true, tone: "teal", labelAt: 0.75 },
  {
    key: "automation-app",
    from: "automation",
    to: "app",
    optional: true,
    tone: "muted",
    labelAt: 0.25,
  },
  { key: "app-mail", from: "app", to: "mail", both: true, optional: true, tone: "muted" },
  { key: "atlas-app", from: "atlas", to: "app", both: true, optional: true, tone: "teal" },
  {
    key: "atlas-telegram",
    from: "atlas",
    to: "telegram",
    both: true,
    optional: true,
    tone: "teal",
  },
  {
    key: "app-gateway",
    from: "app",
    to: "gateway",
    optional: true,
    tone: "orange",
    labelAt: 0.8,
  },
  { key: "agents-gateway", from: "agents", to: "gateway", optional: true, tone: "orange" },
  {
    key: "sentinel-supabase",
    from: "sentinel",
    to: "supabase",
    both: true,
    optional: true,
    tone: "terracotta",
  },
  {
    key: "sentinel-telegram",
    from: "sentinel",
    to: "telegram",
    optional: true,
    tone: "terracotta",
  },
  {
    key: "telegram-you",
    from: "telegram",
    to: "you",
    both: true,
    optional: true,
    tone: "terracotta",
    labelAt: 0.15,
    via: [
      [880, 215],
      [100, 215],
    ],
  },
] as const satisfies readonly Edge[];

export type SystemMapText = {
  readonly title: string;
  readonly zones: Readonly<Record<(typeof ZONES)[number]["key"], string>>;
  readonly nodes: Readonly<
    Record<
      (typeof NODES)[number]["id"],
      { readonly label: string; readonly sub: readonly string[] }
    >
  >;
  readonly edges: Readonly<Record<(typeof EDGES)[number]["key"], string>>;
  readonly note: string;
};

export function systemMap(text: SystemMapText): ManualMap {
  return {
    kind: "map",
    title: text.title,
    width: 1000,
    height: 600,
    zones: ZONES.map(({ key, ...zone }) => ({ ...zone, label: text.zones[key] })),
    nodes: NODES.map((node) => ({ ...node, ...text.nodes[node.id] })),
    edges: EDGES.map(({ key, ...edge }) => ({ ...edge, text: text.edges[key] })),
    note: text.note,
  };
}
