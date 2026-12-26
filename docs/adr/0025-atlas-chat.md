# ADR-0025: the chat page is an admin-only proxy

Status: accepted, December 2026. Contract: docs/02 §10.

**Context.** The assistant lived in Telegram. The owner wanted the same conversation in the app, with streaming, stop and approvals. Hermes
offers an HTTP server with sessions.

## Decision

### D1. The same trust as Telegram

The assistant keeps its tools and permissions. **The web chat is not a sandbox**; it is a second window onto the same agent. Only the
owner may reach it.

### D2. A private address, and the key stays on the server

The app calls `ATLAS_API_URL` with `ATLAS_API_KEY`. The browser talks only to the app. That address belongs on a private network: it is an agent with
a terminal behind one key.

### D3. Each route checks access itself

Session, then the owner, then the sign-in mark. API keys and guests never reach these routes.

### D4. A short list of events

The stream passes on only `session`, `run`, `delta`, `tool` (name and state), `approval`, `done` and `error`. Tool arguments, reasoning and upstream error text are
dropped.

### D5. "Allow once" or "deny"

The web never offers a lasting permission. Closing the tab stops the run.

### D6. The app's own sessions

The app creates its sessions with a title prefix and lists only those.

### D7. Fail visibly

A wrong key or address says so (`502`), an unreachable assistant says so (`503`), and a failure after the start arrives as an event.
