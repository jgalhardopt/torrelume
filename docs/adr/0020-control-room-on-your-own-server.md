# ADR-0020: the control room, on your own server

Status: accepted, November 2026. Only the parts that explain the code are here.

## Context

The app started as a canvas. It became the place where one person governs the work of people and agents, so it needed a
first page that answers "what waits for me", and a way to run entirely on the owner's machine.

## Decision 8. The control room is the start page

Signing in lands on the control room, unless a deep link asked for another page. The canvas is one key away.

### CR1. The control room page

Four blocks: **Waiting on me** (pending approvals and blocked agents), **For me** (the owner's open tasks, overdue and due today first),
**Projects** (one row per active project, "stalled" after seven days without activity while work is open) and **Activity** (the last
twenty events). It reads what exists and refreshes itself in real time.

### CR6. A queue with a limit

At most five things should wait for one person. The page shows the queue as `n / 5` and says when it is full. The limit is shown,
not enforced.

## H2. Self-hosted Supabase, unchanged app

The app runs against Supabase's own open-source stack (Postgres, Auth, PostgREST, Realtime, Storage) as well as against a hosted
project. It was not rewritten for plain Postgres. The security header follows the configured Supabase address, and public
settings enter the browser bundle at build time or as page attributes, never as secrets.

## H7. The webhook target is configuration

The database calls the app when urgent work appears. The address of the app is a Vault secret, `torrelume_monitor_url`. Without it the
database sends nothing.

## Consequences

An install needs a database, an auth server and a proxy with TLS, not only a container. The
[self-hosting guide](../self-hosting.md) covers both ways.
