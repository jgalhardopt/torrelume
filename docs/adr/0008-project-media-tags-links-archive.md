# ADR-0008: covers, tags, links, attachments and an archive that deletes files

Status: accepted, September 2026. Migrations `20260916000013` to `20260916000017`. Tables: docs/01 §9.

## Context

Projects needed pictures, floating tags and related links; tasks needed files; and finished work should stop paying for
storage. A file should not outlive the task it belonged to.

## Decision

### §1. Covers

`projects.cover_path` and `cover_thumb_path` hold object paths, not URLs, in a **private** bucket. The server signs
short-lived URLs. A public bucket was rejected: a cover can carry a client's logo or an unannounced project, and a public
storage URL has no sign-in, cannot be revoked and can be crawled.

### §2. Tags

A tag is a node of its own on the canvas, with its own position and a many-to-many table to projects. Its color comes from
the four palette names (`teal`, `terracotta`, `orange`, `muted`). There is no free-form color.

### §3. Project links

`project_links` holds related repositories and sites, `https://` only, in a hand-made order, with cached metadata.

### §4. Task attachments

An attachment is an image, a file or a URL, and a check constraint keeps the two worlds apart: images and files own bytes and
no URL, a link owns a URL and no bytes. That makes "this row owns bytes" one reliable question, which the purge depends on.

### §5. Archive

`archive_done_tasks()` stamps `archived_at` on work finished more than seven days ago, every night. A trigger copies each
byte-owning attachment into `archive_purge_queue`, and `POST /api/cron/archive` deletes the objects, then the rows. **The purge is
a queue, not a fire-and-forget request**: a lost request would leave bytes in the bucket that nothing points at. The task and
its history stay; only the files go. The interface says so before you archive by hand.

## Addendum: boards

A board is a title card, with an optional image, that groups projects. It is its own table, not a kind of tag: a tag is a
property of a project, a board is a container for projects. It is not a React Flow group node either, because parenting
would allow only one board per project. Its position may be empty; then the card sits at the center of its members.

## Addendum: notes, and links that can write them

- `project_notes` is its own table. Task events are an append-only trail of one task; a note is content that people edit.
- `share_links.can_notes` is a second permission beside `can_complete`. "May tick a task" and "may read and write notes" are
  different powers, and existing links did not gain the new one.
- A link edits only what was written through it (tightened in ADR-0011).
- A link that can write notes expires after three hours unless you choose otherwise.

## Consequences

An archived task's files cannot be recovered. `project_stats` ignores archived tasks. Because `create or replace view` cannot
drop a column, old migrations cannot be replayed by hand on a newer database.
