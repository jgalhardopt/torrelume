# Changelog

Notable changes to this project. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and
versions follow [Semantic Versioning](https://semver.org). Before 1.0, a minor version may contain breaking changes;
they are listed here with what to do.

## [Unreleased]

### Changed

- Library updates, among them supabase-js 2.120.1, React 19.3.1, React Flow 12.12.1, TanStack Table 9.3.1, Tiptap 3.35.3
  and imapflow 2.15.1; for development Vitest 5.1.2 and Playwright 1.66.1. If you run the browser tests, fetch the new
  browser once: `npx playwright install chromium`.

### Fixed

- `v` pressed in the instant a project panel closes switches the view again; the key used to be lost.

## [0.2.0]

Other people can work in an install. With one owner and nobody else, the app works as before and needs nothing new.

### Added

- **People** (Settings → People): let somebody in by name and e-mail address. They sign in with a code of their own and see
  nothing until you give access. Access is per project, or for all projects, and per part of a project: work, documents,
  clients and money, each closed, read or write. Departments carry access too, and four roles fill a grant in.
- **Money** on every project: the agreed value, and lines of income and cost that are planned, invoiced or paid. Only the
  owner and the people who were given Money read it. A note can be filed under Money.
- Ending somebody's access signs them out everywhere at once and keeps what they wrote. When the same address is let in
  again, the app asks whether it is the same person.
- The assistant can answer questions about Money once you switch that on, with the rights of the person it is answering.
- A task whose words somebody other than the owner wrote is marked for agents (`colleague_text` in the Agent API and over
  MCP) and is not handed to a worker until the owner accepts the text.
- The demo has four invented colleagues, and "See as" shows the app as each of them gets it.

### Changed

- Sign-in codes and the pauses between them are counted per address. The people you let in share a number of codes an hour
  (18); the owner's are apart from it.
- Postgres keeps no samples of the columns in `public` any more (`set statistics 0`): its row estimates could give away
  pieces of rows that the asker may not read. Measured on 20,000 tasks, a query takes at most 1.5 ms longer. If you add a
  column of your own, or an index over an expression, give it the same setting; a test fails without it.
- A file is stored and served by what it is, not by what its link says: SVG, HTML and XML are kept as plain text and are
  saved, not opened in the browser.
- The mandate templates for laptop sessions and Claude Code in CI name Claude Opus 5.6 and Claude Sonnet 5.6. Templates
  you edited and mandates you already made stay as they are.

### When you update

- Make a backup, then update as usual ([self-hosting](docs/self-hosting.md#update)). The Docker stack applies the seven new
  migrations and runs the hardening script after them. If you run that script by hand, run this version's right after the
  migrations: an older copy takes away functions that the new rules call, and every read then fails until you do.
- Before you let anybody in, read [what it does not protect against](SECURITY.md#with-other-people-in-the-app). Codes need 8
  digits, and a gateway that is not the stack's own has to close what `docker/Caddyfile` closes.

## [0.1.1]

### Security

- The mail libraries are updated to the versions that fix the advisories published in December 2026: nodemailer 11.4.0
  (from 10.6.4), sanitize-html 2.19.0, postal-mime 4.3.0 and launder 1.7.3. If you run your own copy, update it.

### Changed

- Node 22.12 or later is needed (it was 22.0).
- A mail address is taken only when the mail goes to exactly what you typed. `ana(@example.com` used to be left out, and
  `ana@example.com(x.org)` was sent to `ana@example.com`, both without a word; now they are refused by name. The same
  goes for the drafts of the assistant.

## [0.1.0]

The first public release. The app had been in daily use by its author before this.

### Added

- **Canvas and list** of projects and tasks: sizes and pulses that follow the work, boards, tags, regions, edges, covers,
  a filterable list, subtasks, attachments, notes, an archive and full-text search.
- **Control room**: what waits for you, what is yours, where each project stands and what happened last.
- **Approvals**: agents ask, you decide in the browser. A decision and the unblocked task are one database
  transaction.
- **Ways in for agents**: an MCP server, a REST API and an ingest webhook, with scoped keys and idempotent writes.
- **Mandates and the Sentinel**: a key per agent, limited to projects, capabilities, models, a budget and an end date; an
  append-only audit log; and one button that stops everything.
- **Mail**: IMAP and SMTP accounts with a formatted editor, signatures, server-side drafts, scheduled sending, tags and
  rules. An agent reads only inside a window you open.
- **Calendar, contacts and conversations**, with invitations by e-mail and follow-ups.
- **Share links** for people without an account.
- **Atlas**, an optional assistant: triage of urgent work, chat and voice calls, when you connect a model or a Hermes
  agent.
- **Demo mode**: the whole app on invented data, in one process, with no outside service.
- **Self-hosting** with Docker or with a hosted Supabase project, English and Portuguese, any time zone.
