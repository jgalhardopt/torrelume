# ADR-0030: how this repository is made

Status: accepted, December 2026

## Context

The app was built for one person's own use, in a private repository that also holds one install's
configuration. It should be open source without a second code base.

## Decision

- **D1. One code base, one-way export.** A script builds this repository from the private `main`: an allow-list of paths, the public files
  (documentation, licence, workflows) on top, then a check that stops the export when something does not belong here.
- **D2. Cleaned at the source.** Shared code names no person, host or machine. What an install says about itself is configuration:
  `APP_NAME`, `OWNER_NAME`, `APP_LOCALE`, `APP_TIMEZONE`.
- **D3. Some internal names differ** from the private code base. The export maps them one to one. Migrations that were
  already applied are never edited; a check proves that each one here does the same as the original.
- **D4. English is the source language.** `tr("…")` holds the English text. One install has one language, read when it starts, so one build
  serves all of them.
- **D5. Demo mode is a build, not a switch.** It runs on invented data in one process, with a copy for each visitor and no way out to the
  network. A production image cannot become a demo, and a demo image refuses real settings.
- **D6. Public CI runs on GitHub-hosted runners only.** A self-hosted runner on a public repository would run the code of any fork.

## Consequences

Pull requests are reviewed here and applied through the private repository, with their author kept ([CONTRIBUTING](../../CONTRIBUTING.md)).
Commit history here is one commit per export, not one per change.
