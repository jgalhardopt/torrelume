# ADR-0022: one type scale, sentence-case labels, pills for status only

Status: accepted, November 2026. The kit that implements it: docs/03 §8.

## Context

An audit of the interface found the palette and the motion sound, and the rest not: most text was 10 or 11 px, every label was in spaced
capitals in the mono face, status, author, assignee and filters all looked like pills, half the controls were too small to
hit, and a failed read looked like an empty list. Code comments still cite its findings:

| Finding | What it was |
| --- | --- |
| F6 | A keyboard hint that read like a typo |
| F10 | Shapes showing through glass behind text; bare empty states |
| F11 | Cards inside cards |
| F12 | Every page with its own width |
| F14 | Overdue counted in hours; empty bars drawn for missing deadlines |
| F17 | Text under 12 px |
| F18 | Labels in spaced mono capitals; a decorative line over each title |
| F19 | Everything a pill |
| F20 | Controls too small to hit |
| F21 | Raw enum values and mixed formats |
| F22 | Missing loading, empty and error states |
| F23 | Colors written outside the tokens |

## Decision

Comments that cite a rule by number mean the checklist in docs/03 §8.1. The ones cited most:

- **Rule 4:** pills are for status only.
- **Rule 9:** two breakpoints, no sideways page scroll.
- **Rule 10:** four states for every region that loads data.

### D1. One type scale, nothing under 12 px

Six sizes: 12, 13, 14, 16, 20 and 24 px. No arbitrary sizes.

### D2. Labels in sentence case, in the sans face

12 px, medium, muted, no letter-spacing and no capitals. Mono only for ids, hashes, timestamps, figures, code and keyboard hints.

### D3. No line above a page title

### D4. Pills are for status only

Author, assignee, scope and counts are plain text. A filter is a control: filled with a check when selected, outlined when not, so the
difference does not rest on color.

### D5. Controls

36 px high, 32 px in dense rows, and at least 44 px on a touch screen. Text you can click never wraps.

### D6. Containers

One page-width recipe. One level of card. Tables before cards.

### D7. Panels are opaque

Nothing behind a panel competes with the text on it. Glass stays for the top bar.

### D8. Two breakpoints

40rem and 60rem. No sideways page scroll from 320 to 1920 px.

### D9. Four states for every region that loads data

A skeleton, an empty state that says how to add the first item, an error with a way to retry, and the content. A failed read is never
shown as an empty list.

### D10. Words and formats

No raw enum value on screen. Dates, money and durations go through one module and follow the instance's language and time zone. Money has two
decimals. Deadlines read in minutes, then hours, then days from 48 hours on. No strings joined with a middle dot.

### D11. Nothing empty is drawn

No placeholder bar, no zero that says nothing.

## Amendments

### A1. A wider page on large screens

The control room, Mail and Calendar widen to 100rem from a 100rem window, and the control room shows three columns there. No other layout
uses that width.
