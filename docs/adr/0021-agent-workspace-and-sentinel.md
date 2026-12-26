# ADR-0021: mandates, the Sentinel, MCP and two meters

Status: accepted, November 2026. Data: docs/01 §9.14. Contracts: docs/02 §7 and §8.

## Context

Agents from several vendors work on one person's projects. Each kept its own task lists and reports, which went stale. The keys were
global: any agent could see and change everything. Nothing counted what they spent, and nothing stopped one that went wrong.

## Decision

### D1. Nothing runs without a mandate

A mandate is the owner's grant to one agent:

| Field | Meaning |
| --- | --- |
| agent | who |
| projects | which projects it may read and write; never "all" by default |
| capabilities | what it may do, from the fixed list in D3 |
| models | which models it may call |
| budget | euros per run, day and month, and tokens per minute |
| expiry | every mandate ends: 30 days by default, 90 for recurring checks |
| status | active, paused, revoked or expired |

Every key an agent holds is minted from a mandate. Pausing or revoking the mandate stops its keys. Role templates (builder,
reviewer, checker, coordinator, your own sessions, CI) fill in the form; they never contain a project.

### D2. Three choke points, all logged

- **D2.1 Models.** Every model call goes through one gateway. Agents never hold provider keys. The gateway checks the budget
  before each call and records model, tokens, cost and latency.
- **D2.2 The app.** Every read and write goes through MCP or the Agent API with the agent's own key, and is written to an append-only
  audit log, refusals included.
- **D2.3 The network.** Containers that run agents should reach the internet only through an allow-list. This part is not in the app;
  it is advice for whoever runs the agents.

A second fence, independent of the first: a monthly limit at each model provider.

### D2b. Two meters: subscription limits and API spend

A subscription costs the same however much it is used; what matters is its limits. API calls cost money. So there are two meters.

- **Subscription** (a Claude plan): the used share of the 5-hour and 7-day windows, sent by the Claude Code status line. Automation gives
  way to the person: jobs on the subscription pause above 70 % and 80 %. No money limit applies.
- **API**: euros per call through the gateway, summed per mandate, day and month. The monthly cap applies here, and starts as a warning
  for two weeks while real use is measured.

A Claude model can never be on the API meter, so a plan's usage is not mistaken for spend.

### D3. The capability list

`project.read`, `task.read`, `task.write`, `note.write`, `report.write`, `phase.write`, `approval.request`, `check.report`, `session.open`, and
later `calendar.read` and `calendar.write` (ADR-0023). **Never a capability:** deciding approvals, creating or changing mandates or keys,
reading another project.

### D4. The Sentinel

A separate service with its own database role. Rules decide, not a model. **It can pause and revoke. It can never grant.**

| Watches | Rule | Does |
| --- | --- | --- |
| Spend per mandate | 50 % → briefing, 80 % → alert, 100 % → the gateway refuses | pauses at 100 % |
| Spend in total | monthly cap per provider and overall | pauses every automated API mandate |
| Subscription windows | over 70 % of 5 hours or 80 % of 7 days | pauses automated jobs, never the owner's own sessions |
| Runaway agents | the same task again and again, or far more tokens than usual | pauses the mandate |
| Calls outside the mandate | several refusals in ten minutes | pauses the mandate and alerts: it can be prompt injection |
| Drift | keys without a live mandate, database protections changed | event, or alert when it concerns security |
| Liveness | the gateway, the ledger, the reconciler | alerts after 15 minutes |

Three processes share this work, so none has too much power: the **sentinel** reads the database, the **ledger puller** copies the
gateway's call log into `usage_ledger`, and the **reconciler** in the app makes the gateway's keys follow the mandates and only ever
takes access away.

**"Stop everything"** pauses every mandate, suspends every global key and turns the gateway keys off. Only the owner brings things
back, one mandate at a time. It cannot stop an agent that calls a provider with a key of its own.

### D5. Four reasons to interrupt a person

At once, grouped, at most six messages a day: a kill switch or a hard budget stop; a security finding; repeated calls outside a
mandate; a watcher that is down for more than 15 minutes. Everything else waits for the morning briefing.

### D6. One source of truth

- An **MCP server** in the app, so any agent tool can read and write projects and tasks.
- **Reports** are a versioned entity, markdown, rendered by the app, so they cannot go stale in someone's folder.
- **A project has a phase** (`idea`, `discovery`, `proposal`, `build`, `review`, `launch`, `maintain`, `paused`) with a line that says where it stands, and a
  history of who moved it and why.
- **A Claude Code pack** registers sessions and usage. Hooks never copy Claude's own to-do items into tasks.
- Every task says who created it.

### D7. The reviewer is never the maker

A review runs on another model family than the work it checks. Templates carry a default model per role.

## Risks that shaped this

| Risk | Answer |
| --- | --- |
| R1 Runaway cost | the gateway refuses over budget; provider limits behind it |
| R2 Prompt injection | least privilege, alerts on calls outside the mandate, no dangerous action without a person |
| R3 Leaked key | mandate keys expire, are hashed, and stop with their mandate |
| R4 Privileges that pile up | every mandate expires; no "all projects" default |
| R5 A companion service that phones home, or opens a hole | fixed outgoing destinations, implicit TLS on port 465 for its mail |
| R7 An agent approves its own work | agents can ask, never decide |
| R8 Too many alerts | four reasons only, a daily limit |
| R9 The sentinel fails silently | its heartbeat is a health check that something outside can read |

## Consequences

Global keys still exist, for a trusted assistant and for simple webhooks. They skip mandates and see every project; the interface says
so before it creates one. Give other people's agents a mandate key.

The gateway and the Sentinel service are optional. Without them, mandates, MCP, the audit log and "Stop everything" work, and
the API meter stays empty.
