# 03: design system reference

The rules and pieces behind the interface. Code comments cite it by section (`docs/03 §4`), so section numbers never change. For the
idea in one page, read [design-system.md](design-system.md). Every piece is on `/dev/components` in development.

Dark only. **Teal means the work is flowing. Terracotta and orange mean urgency, something waiting for a person, or an agent at work.** Nothing else gets an accent color.

## 1. Tokens

The tokens are in `src/app/globals.css` (`@theme`).

| Token | Value | Use |
| --- | --- | --- |
| `bg`, `bg-elev` | `#000000`, `#0a0a0a` | Page, raised surfaces |
| `surface`, `border` | white at 4 % and 10 % | Glass, lines |
| `text`, `text-muted` | `#e6f7f5`, `#8fa3a0` | Text |
| `teal`, `teal-dim` | `#07e7cc`, `#059e8c` | Flow, the primary action, selection, healthy |
| `terracotta`, `orange`, `ember` | `#e2725b`, `#ff8c42`, `#b54a32` | Urgency, waiting, an agent at work |
| `danger` | `#ff4d4d` | Only to confirm something destructive |

- JavaScript that needs a color takes it from `@/lib/theme/tokens`. A test fails when a copy drifts, or when a color is written anywhere else.
- **Type:** 12, 13, 14, 16, 20 and 24 px (`text-xs`, `text-data`, `text-sm`, `text-base`, `text-xl`, `text-2xl`). Nothing smaller, no arbitrary sizes.
- **Faces:** Space Grotesk for words. JetBrains Mono for ids, hashes, timestamps, figures, code and keyboard hints only.
- **Surfaces:** `panel` is opaque and goes under text. `glass` is for the top bar.
- Radii: node 28 px, panel 16 px, control 8 px.

## 2. Priority, motion and color

| Priority | Pulse | Glow |
| --- | --- | --- |
| urgent, or an agent is waiting | 0.9 s | terracotta to orange |
| high | 1.8 s | terracotta |
| medium | 3.2 s | dim teal |
| low | 5.5 s | faint teal |
| nothing open | none | a still teal border |

A project has the pulse of its most urgent open task. A blocked agent forces the urgent one. With `prefers-reduced-motion`, a steady glow replaces the pulse.

## 3. The cloud

- **Size** is 160 px plus 4 px per open task, up to 320 px. **Density** and color follow the same count and the highest priority.
- Badges: agents waiting, agents running, the nearest deadline.
- Selected: a teal ring, and the rest dim to 70 %. With a tag or board in focus, the rest dim to 55 %.
- Lines: `depends_on` dashed teal with an arrow, `blocks` solid terracotta, `relates_to` faint white.
- **Nothing is drawn under 12 px.** Below zoom 1 a cloud shows only its name. "View all" first stops at the zoom where every name still reads, and a second press shows everything.
- On a phone the canvas is for reading: pan, zoom and open, no editing.
- Counts are not drawn when both are zero.

### 3.1 Node style

A dragged corner sets a size by hand, and "Reset to automatic size" clears it. Cover opacity goes from 10 to 100 %, 35 % by default. A paused node is dim and still, but stays usable.

## 4. A task row

- **A square selects, a circle completes.** The square leads the row and the circle ends it.
- In between: a priority dot, the title (the only part that stretches), the subtask count, a badge when an agent waits, the assignee, the deadline and the status pill.
- Nothing empty is drawn: no assignee, no text; no deadline, no bar.
- The deadline bar fills with time and goes from teal to orange at 60 % and to terracotta at 85 %.
- Default order: waiting for a person, priority, deadline.

## 5. Layout

- **The control room** (`/sala`) is the first page: Waiting on me, For me, Projects, Activity, and today's agenda and mail. Each block loads, fails and empties on its own.
- **One top bar** on every page, with icons in groups: Work, Waiting for you, Communication, Oversight, System. An icon has a name for screen readers and in its tooltip. What does not fit goes under "More". All destinations live in `components/shell/nav-items.ts`.
- **On a phone** a tab bar at the bottom replaces them.
- `⌘K` opens the command palette, `?` the help, `v` switches between list and canvas, `0` shows the whole canvas, `n` adds tasks in an open project.
- The project panel is a centered dashboard from 60rem, a side rail from 40rem and a full sheet on a phone. Left: what the project is. Right: what there is to do.
- The list keeps every filter in the address, so a filtered list is a link. On a small screen the filters open in one sheet that changes nothing until "Apply".
- Messages at the bottom center are sentences in the sans face.
- Page widths: 70rem, 45rem for long prose, 100rem for three dashboard pages on very large screens.

## 6. Words

Sentence case, short, plain, no exclamation marks. No raw enum value on screen. No strings joined with a middle dot. The interface speaks to its owner and says what happened and what to do. See [i18n.md](i18n.md).

## 7. Empty, loading, error

Every region that loads data has four states: a skeleton in the shape of what is coming, an empty state that says how to add the first item, an error with a way to retry, and the content. **A failed read is never shown as an empty list.**

## 8. The kit

Two imports cover most work: `@/components/ui` for pieces and `@/lib/format` for words, dates and money.

### 8.1 The rules

1. Nothing under 12 px, and only the six sizes.
2. Labels use the `label` utility: sentence case, sans, muted. Never capitals or letter-spacing.
3. No line above a page title.
4. Pills are for status only. Other metadata is plain text. Filters are chips: filled with a check when selected.
5. Teal and orange keep their meaning. No color as decoration, and no color outside the tokens.
6. Controls are 36 px high, 32 px in dense rows, and at least 44 px under a finger. Text in a button never wraps.
7. One page width, one level of card, tables before cards.
8. Text sits on `panel`, not on `glass`.
9. Two breakpoints: `sm` (40rem) and `wide` (60rem). No sideways page scroll from 320 px up.
10. Four states for every region that loads data.
11. Dates, money, durations and enum words go through `@/lib/format`, texts through `tr()`.
12. Nothing empty is drawn.
13. Keep focus rings, reduced motion, shortcuts, `aria-*` and test ids when you change a component.

Two labels of [ADR-0022](adr/0022-label-and-type-rules.md) are cited together with this section:

- **D8:** under 40rem a table shows its rows as labeled blocks, so it never scrolls sideways.
- **F14:** a missing deadline draws nothing, and an overdue one counts in days from 48 hours on.

### 8.2 Text

`PageHeader` for a page title, `SectionLabel` over a group, `FIELD_LABEL` for a field, `text-data` for rows, `font-mono tabular-nums` for figures.

### 8.3 Layout and surfaces

`PageContainer` for a page, `panel rounded-panel` for a card, dividers instead of cards inside cards, `wide:` for two columns, `torrelume-hscroll` around a table that is wider than a phone.

### 8.4 Status and metadata

`StatusPill` with a `kind` and a `status`, `MetaText` and `MetaGroup` for the rest, `Chip` for filters. The words and tones of every status are in one table in `@/lib/format`.

### 8.5 Controls

`BUTTON_PRIMARY` once per view, `BUTTON`, `BUTTON_QUIET`, `BUTTON_DANGER` only to confirm something destructive, `FIELD` for inputs, `Kbd` with `aria-keyshortcuts` for a shortcut.

### 8.6 The four states

`Skeleton`, `EmptyState`, `ErrorState`, content.

### 8.7 Words and formats

`formatDateTime`, `formatDate`, `formatRelative`, `formatDeadline`, `formatSpan`, `formatMoney`, `formatNumber` follow the instance's language and time zone. Pass the same `now` on the server and in the browser, or the page will differ from its first render.

### 8.8 When you find older code

Move it to the kit when you touch it: `min-h-11` becomes `control`, a hand-made pill `StatusPill`, a spinner `Skeleton`, `glass` under text `panel`.
