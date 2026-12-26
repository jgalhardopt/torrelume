# ADR-0003: delegation goes to a Hermes Kanban board

Status: accepted, September 2026

**Context.** Handing a task to an AI worker needs a queue with atomic claims, retries, review states and a way to run a
process on an event. Hermes Agent already has a durable Kanban with these, plus a webhook platform.

**Decision.** The app delegates by creating a card on a Hermes Kanban board, through a webhook script that makes no model
call. Workers report back through the app's own API. The app does not run or schedule agents itself.

**Consequences.** Delegation is optional: without Hermes the rest of the app works. Another backend can sit behind the same
`delegate` function. Agents that you start yourself do not need this path at all; they use MCP (ADR-0021 D6).
