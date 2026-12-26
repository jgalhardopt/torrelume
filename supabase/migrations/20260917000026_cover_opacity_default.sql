-- docs/01-DATA-MODEL.md §9.11 addendum
--
-- Puts the default cover opacity back to 0.35. The 0.25 default of 000025 stacks with the dimming
-- of nodes outside a focused board, until covered nodes read as black. 0.35 is what the CSS had
-- before 000025 made it a per-node dial; the dial itself is unchanged (0.10–1.00).
--
-- Rows still at 0.25 carry the default of 000025, so they follow the new default. A row at any
-- other value was set on purpose and is left alone.

alter table public.projects alter column cover_opacity set default 0.35;
alter table public.boards   alter column image_opacity set default 0.35;

update public.projects set cover_opacity = 0.35 where cover_opacity = 0.25;
update public.boards   set image_opacity = 0.35 where image_opacity = 0.25;

comment on column public.projects.cover_opacity is
  'Opacity of the cover image behind the node title, 0.10–1.00. Default 0.35 (was 0.25 in 000025).';
comment on column public.boards.image_opacity is
  'Opacity of the board image behind the title, 0.10–1.00. Default 0.35.';
