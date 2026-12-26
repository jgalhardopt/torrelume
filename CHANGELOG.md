# Changelog

Notable changes to this project. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and
versions follow [Semantic Versioning](https://semver.org). Before 1.0, a minor version may contain breaking changes;
they are listed here with what to do.

## [Unreleased]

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
