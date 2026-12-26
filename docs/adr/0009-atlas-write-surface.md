# ADR-0009: a write surface on the Agent API

Status: accepted, September 2026. Contract: docs/02 §4.

## Context

The assistant could read the board but not act on "add a note to that project". It should be able to do what the owner tells
it, not only read.

## Decision

1. **Creation reuses the ingest webhook.** The assistant's key gets the scope `ingest`; there is no second create route.
2. **Four routes are added**, for keys with `agent:act`: list projects, write a project note, edit a task's fields, and
   delegate a task. Delegation runs the same code as the button in the app.
3. **The command-line skill maps one command to one route.**
4. **Judgment stays in the agent's instructions**: act only on an explicit order, confirm each write, ask when the target is
   ambiguous.

## Consequences

Point 4 is a request to a model, not a control. Where that is not enough, the server decides: mail windows (ADR-0026) and approvals
(ADR-0031).

## Amendments

### A1. What the project reads count (December 2026)

Listing projects needs `agent:read`, not `agent:act`. A global key reads every project that is not archived.

The counts come from the view `project_stats` and not from a list of tasks, which the database API cuts at 1,000 rows. They count open tasks that are neither
deleted nor archived, and the briefing uses the same numbers. Task lists leave out archived tasks and the tasks of archived projects.
