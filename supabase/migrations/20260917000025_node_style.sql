-- docs/01-DATA-MODEL.md §9.11 · docs/03-DESIGN-SYSTEM.md §3 (ADR-0008 addendum)
--
-- Lets the owner resize projects and boards on the canvas, set how strongly a cover image shows
-- behind the title, and mark a node as active or inactive.
--
-- Three per-node paint decisions, all optional, all additive:
--
--   1. size override. docs/03 §3 derives a cloud's size from its open-task count (160→320 px);
--      that stays the default. `node_size` (projects) / `node_width`+`node_height` (boards) hold
--      a manual size set by dragging the `<NodeResizer>` corner; null = automatic. The floors and
--      ceilings match what the resizer enforces in the browser so a node can never be dragged
--      into something unclickable or larger than the viewport it usually lives in.
--   2. cover opacity. The cover/image sits behind the title; until now it was a fixed 0.35 in CSS.
--      `cover_opacity` / `image_opacity` make it a per-node dial (0.10–1.00), default 0.25 so a
--      bright logo never hides the title unless the owner turns it up on purpose.
--   3. active / inactive. `projects.status` already carries `active|paused|archived`; boards get
--      the same two live values. A `paused` node renders dimmed and without a pulse (canvas.css).
--
-- Rows are never rewritten by this migration: defaults apply to existing rows on read, and
-- every column is nullable or defaulted so no application code path has to change to keep
-- inserting the way it does today.

-- projects ---------------------------------------------------------------------
alter table public.projects
  add column if not exists node_size     numeric
    check (node_size is null or (node_size >= 120 and node_size <= 640)),
  add column if not exists cover_opacity numeric(3, 2) not null default 0.25
    check (cover_opacity >= 0.10 and cover_opacity <= 1.00);

comment on column public.projects.node_size is
  'Manual canvas size (flow-space px, square). Null = automatic size from open-task count (docs/03 §3). 120–640 is the <NodeResizer> range.';
comment on column public.projects.cover_opacity is
  'Opacity of the cover image behind the node title, 0.10–1.00. Default 0.25 keeps the title readable over a bright logo.';

-- boards -----------------------------------------------------------------------
alter table public.boards
  add column if not exists status        text not null default 'active'
    check (status in ('active', 'paused')),
  add column if not exists node_width    numeric
    check (node_width is null or (node_width >= 160 and node_width <= 800)),
  add column if not exists node_height   numeric
    check (node_height is null or (node_height >= 100 and node_height <= 600)),
  add column if not exists image_opacity numeric(3, 2) not null default 0.25
    check (image_opacity >= 0.10 and image_opacity <= 1.00);

comment on column public.boards.status is
  'active | paused. A paused board renders dimmed on the canvas, same as a paused project.';
comment on column public.boards.node_width is
  'Manual canvas width (flow-space px). Null = the 240 px default. 160–800 is the <NodeResizer> range.';
comment on column public.boards.node_height is
  'Manual canvas height (flow-space px). Null = the 140 px default. 100–600 is the <NodeResizer> range.';
comment on column public.boards.image_opacity is
  'Opacity of the board image behind the title, 0.10–1.00. Default 0.25.';
