# Agent API

A REST API for scripts, bots and assistants. If your agent speaks MCP, use [MCP](mcp.md) instead: its keys are limited to projects and every call is audited.

## A key

Open **Settings → API keys**, name the key after what will use it, and choose scopes:

| Scope | Allows |
| --- | --- |
| `ingest` | Create tasks, and update its own, through the [webhook](webhooks-and-ingest.md) |
| `agent:read` | Read tasks, projects, the briefing and the calendar |
| `agent:act` | Edit, comment, delegate, write notes and events |
| `approvals:decide` | Answer approval requests for you. Leave it off unless you relay your own answers through an assistant |
| `tasks:any` | Change tasks of other keys, for a status sync |

The key is shown once. It starts with `gsk_`. For an agent that gets tasks assigned, name the key after the agent (its slug, or `hermes:<profile>`): that is how the app knows which tasks are its own. **A key with these scopes is global: it sees every project.** Do not give one to somebody else's agent.

```bash
export TORRELUME_URL=https://torrelume.example.com
export TORRELUME_KEY=gsk_…

curl -sS "$TORRELUME_URL/api/agent/briefing" -H "Authorization: Bearer $TORRELUME_KEY"
```

## Read

Every one of these needs the scope `agent:read`.

```bash
# What needs attention now
GET /api/agent/briefing

# Tasks that wait for a decision
GET /api/agent/tasks?hitl=1

# Open work in one project
GET /api/agent/tasks?project=<slug>&status=todo&limit=20

# One task with its project's context, subtasks and history
GET /api/agent/tasks/<id>

# Every project that is not archived, with its count of open tasks
GET /api/agent/projects
```

## Write

```bash
# Create a task: this one goes through the webhook, with the scope `ingest`
curl -sS -X POST "$TORRELUME_URL/api/webhooks/ingest" \
  -H "Authorization: Bearer $TORRELUME_KEY" -H "Content-Type: application/json" \
  -d '{"type":"task.create","idempotency_key":"backup-2027-01-04",
       "task":{"title":"Check the backup","priority":"high"}}'
# → 201 {"task_id":"…"}

export TASK=…      # the task_id from the answer
export PROJECT=…   # the slug of one of your projects

# Edit it, with the scope `agent:act`
curl -sS -X PATCH "$TORRELUME_URL/api/agent/tasks/$TASK" \
  -H "Authorization: Bearer $TORRELUME_KEY" -H "Content-Type: application/json" \
  -d '{"priority":"medium","deadline_at":"2027-01-08T17:00:00Z"}'

# Leave a note on a project, with the scope `agent:act`
curl -sS -X POST "$TORRELUME_URL/api/agent/projects/$PROJECT/notes" \
  -H "Authorization: Bearer $TORRELUME_KEY" -H "Content-Type: application/json" \
  -d '{"body_md":"Restored a backup in 12 minutes.","category":"note","tags":["backup"]}'
```

Also: `POST /api/agent/tasks/<id>/comment`, `/status` and `/delegate`, and `GET`, `POST`, `PATCH` and `DELETE` under `/api/agent/calendar/events`.

## Answers

Errors have one shape: `{ "error": { "code", "message", "details" } }`.

| Status | What to do |
| --- | --- |
| 401 | The key is wrong, revoked, or suspended by "Stop everything" |
| 403 | A scope is missing, or a rule says no. `details` says which. Do not repeat the call |
| 409 | It changed meanwhile, or the idempotency key was used for something else |
| 422 | `details.fieldErrors` names the fields |
| 429 | Slow down: 240 requests a minute per key, and 30 an hour that can interrupt a person |

`null` in the briefing means "could not be read". It does not mean "nothing there".

## A ready client

[`integrations/skills/torrelume`](../integrations/skills/torrelume/) is a command-line client in one Python file, with a skill file that teaches an agent to use it:

```bash
export TORRELUME_API_URL="$TORRELUME_URL" TORRELUME_API_KEY="$TORRELUME_KEY"
python3 integrations/skills/torrelume/scripts/torrelume.py briefing
```

## Mail and contacts

The routes under `/api/agent/mail` and `/api/agent/contacts` work only for one key, the assistant's, with scopes that Settings does not offer. Mail also needs a window that you open. See [02 §4](02-API-CONTRACTS.md#mail) and [ADR-0026](adr/0026-agent-mail-access.md).

Every field and rule: [02 API contracts](02-API-CONTRACTS.md).
