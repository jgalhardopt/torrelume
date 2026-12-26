# Changelog

Notable changes to this project. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and
versions follow [Semantic Versioning](https://semver.org). Before 1.0, a minor version may contain breaking changes;
they are listed here with what to do.

## [Unreleased]

### Changed

- The mandate templates for laptop sessions and Claude Code in CI name Claude Opus 5.6 and Claude Sonnet 5.6. Templates
  you edited and mandates you already made stay as they are.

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
