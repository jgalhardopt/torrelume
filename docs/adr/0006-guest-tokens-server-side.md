# ADR-0006: share links are checked on the server

Status: accepted, September 2026

**Context.** People without an account need to see and tick a few tasks. One option was anonymous database sessions.

**Decision.** Opaque 256-bit tokens in the URL, stored as `sha256(token || pepper)` and checked in server code that uses the
service role. Row level security denies the anonymous role everywhere. Guest routes are rate-limited and `noindex`.

**Rule: the server decides, the client never holds a key.**

**Consequences.** Row level security stays simple (admin or nothing), there is no anonymous sign-in to attack, and revoking a
link works at once. The token is the whole credential: whoever has the URL has the access.

## Amendments

### A1. A default expiry, and what a guest may undo (December 2026)

A new link lasts 30 days unless you choose otherwise, or 3 hours if it may write notes. "Never" is still there, but it has to be chosen. Links made before keep what
they had.

A guest can reopen a task only if its last change was a tick made through the same link. What the owner closed, blocked or cancelled stays as it is. The link
is the identity: two people with one link can undo each other's ticks. Archived tasks cannot be seen or changed through a link.

The reason: a leaked URL worked until somebody revoked it, and a guest who kept a task's id could reopen work the owner had closed.
