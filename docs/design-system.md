# Design system

The interface answers one question at a glance: **where does my attention go?**

## Color means something

The page is black, and there are two accents.

- **Teal: flowing.** Healthy, done, selected, the main action.
- **Terracotta and orange: look here.** Urgent, waiting for you, or an agent at work.

There is no third accent. A color never decorates, and never carries a meaning alone: a word, a shape or an icon always says the same.

## Motion means urgency

A cloud pulses at the pace of its most urgent task: under a second when something waits for you, about five seconds when nothing is pressing, and not at all when the work is done. Someone who asked their system for less motion gets a steady glow.

## Size means work

A cloud grows with its open tasks. You see the busy projects before you read a word.

## Text is for reading

- Six sizes, from 12 to 24 px. Nothing smaller, also on the canvas.
- Space Grotesk for words, JetBrains Mono for ids, figures and code.
- Sentence case everywhere.
- Text sits on an opaque panel. Glass is only for the top bar.

## Shapes keep their promise

A square selects, a circle completes. A pill is a status. A chip is a filter.

## Every state is designed

Loading, empty, failed, full. An empty list says how to add the first item. A failed read says that it failed: showing it as an empty list would be a lie.

## Phone first, where it counts

Approvals, the control room, the list and calls work with a thumb. The canvas on a phone is for looking.

## Build with it

Take pieces from `@/components/ui` and words, dates and money from `@/lib/format`. Run `npm run dev` and open `/dev/components` to see all of it. The rules, one by one, are in [03-DESIGN-SYSTEM.md](03-DESIGN-SYSTEM.md).
