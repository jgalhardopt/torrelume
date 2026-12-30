# Architecture

Torrelume is one Next.js application over one Supabase stack. Everything else is optional and talks to it over HTTP.

```mermaid
flowchart LR
  subgraph people["People"]
    you["You<br/>browser or phone"]
    guest["Guests<br/>share link"]
  end
  subgraph agents["Agents and systems"]
    mcp["MCP clients<br/>Claude Code and others"]
    rest["Scripts, CI, n8n"]
    hermes["Hermes agents<br/>(optional)"]
  end
  subgraph install["Your install"]
    app["Torrelume<br/>pages, Server Actions, APIs, MCP"]
    db[("Supabase<br/>Postgres, Auth, Realtime,<br/>Storage, Vault")]
    jobs["Scheduler<br/>calls /api/cron/*"]
    sentinel["Sentinel and model gateway<br/>(optional)"]
  end
  out["Optional services<br/>Telegram, mail servers, model providers"]

  you --> app
  guest --> app
  mcp -->|mandate key| app
  rest -->|scoped key| app
  app <-->|delegate, report| hermes
  app <--> db
  db -->|urgent task| app
  you <-->|live updates| db
  jobs --> app
  sentinel <--> db
  hermes -.->|model calls| sentinel
  app --> out
```

## The parts

| Part | Where | Notes |
| --- | --- | --- |
| Pages | `src/app/page.tsx`, `src/app/(app)`, `src/components` | Server components read, small client components interact |
| Server Actions | `src/actions` | Every change you make in the browser. Each one checks the session, validates, writes and refreshes |
| APIs | `src/app/api` | Thin routes. The logic is in `src/lib/<area>`, with its storage behind an interface, so tests run without a database |
| Database | `supabase/migrations` | Tables, access rules, and the functions that must be atomic or audited |
| Contracts | `src/lib/contracts` | Zod schemas for everything that crosses a boundary |
| Demo | `src/lib/demo` | An in-memory stand-in for Supabase, only in demo builds |

## How work flows

**A task from outside.** A script posts to the ingest webhook with its key. The app validates, writes the task and an event. The database announces the change, and the open canvas shows it within about two seconds.

**An agent that needs a decision.** It calls `approval_request` over MCP, or sends `approval.request` to ingest. That creates a task that waits for you, with the question and the options, in one transaction. It shows in Approvals and in the control room. Your
answer unblocks the task in the same transaction, and a delegated worker gets the answer on its card.

**Something urgent.** A trigger in the database calls the app. A model reads the task once and says whether it is worth interrupting you. The verdict and its cost are logged, whatever it is.

**An agent that misbehaves.** Its mandate limits what it can reach, and the function behind each tool checks that inside the database. Refusals are written to the audit log. If the Sentinel runs, repeated refusals pause the mandate and you get one message.

## Who may do what

| Caller | Credential | Reaches |
| --- | --- | --- |
| You | A session after a code by e-mail | Everything |
| A person you let in | The same, with a code of their own | The parts of the projects you gave them ([ADR-0032](adr/0032-several-people.md)) |
| Guest | A token in a link | One project or a list of tasks, until it ends |
| Agent with a mandate | A key per mandate | Its projects and capabilities, over MCP |
| Assistant, scripts | A global key with scopes | Every project, within the scopes |
| Companion services | A database role each | A few functions |

The browser talks to Supabase with the session of whoever signed in, and row level security decides each row: everything for the owner, and for a person the owner let in what their access says. Everybody else goes through server code. The service-role key never leaves the server.

## Choices worth knowing

- **The database holds the rules that matter.** Approving, mail windows, mandate checks and the audit log are SQL functions, so a mistake in a route cannot skip them.
- **The app has no scheduler.** Something calls [its scheduled routes](dev/cron-routes.md). Each call is safe to repeat.
- **One process.** Rate limits and a few caches live in memory. The app is meant to run as a single instance.
- **Optional means absent.** A feature without its settings says so and gets out of the way. Nothing falls back to someone else's server.

More: [data model](data-model.md), [decision records](adr/README.md), [tech sheet](00-TECH-SHEET.md).
