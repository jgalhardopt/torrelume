# MCP

Torrelume is an [MCP](https://modelcontextprotocol.io) server at `/api/mcp`. Any agent that speaks MCP over HTTP can read your projects, take tasks, report, and ask you for decisions.

## 1. Make a mandate

An agent connects with a key that belongs to a **mandate**: your written permission for one agent. Add the agent first in **Settings → Agents**. Then open **Sentinel → New mandate**, choose a template and the agent, tick the projects, and press **Create and generate key**. The key is shown once.

**Laptop sessions** works on every install. The other templates are paid by API: they need the [model gateway](integrations.md#model-gateway-and-sentinel), and are switched off in the dialog until it is set up.

| A mandate says | |
| --- | --- |
| Projects | The agent sees these and no others |
| Capabilities | What it may do. It is never shown a tool it may not use |
| Models and budget | Only if you run the [model gateway](integrations.md#model-gateway-and-sentinel) |
| End | The template's last day, 30 days away (90 for the checker), unless you pick another, up to a year |

For your own Claude Code sessions, use **Laptop sessions**. It has no budget, because your plan has its own limits.

## 2. Connect

Keep the key in an environment variable, never in a file you share.

**Claude Code:**

```bash
export TORRELUME_KEY=gsk_…
claude mcp add --transport http torrelume https://torrelume.example.com/api/mcp \
  --header "Authorization: Bearer ${TORRELUME_KEY}"
```

For a whole team repository, commit this `.mcp.json`; each person sets their own variable:

```json
{
  "mcpServers": {
    "torrelume": {
      "type": "http",
      "url": "https://torrelume.example.com/api/mcp",
      "headers": { "Authorization": "Bearer ${TORRELUME_KEY}" }
    }
  }
}
```

**opencode** (`opencode.json`):

```json
{
  "mcp": {
    "torrelume": {
      "type": "remote",
      "url": "https://torrelume.example.com/api/mcp",
      "enabled": true,
      "headers": { "Authorization": "Bearer {env:TORRELUME_KEY}" }
    }
  }
}
```

**Anything else:** streamable HTTP, that address, that header. No OAuth, no session.

**Check it with curl:**

```bash
curl -sS https://torrelume.example.com/api/mcp \
  -H "Authorization: Bearer $TORRELUME_KEY" -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

The [Claude Code pack](../integrations/claude-code/README.md) goes further: sessions register themselves, and your plan's limits show on the Sentinel page.

## 3. The tools

| Tool | What it does |
| --- | --- |
| `project_get` | Lists the mandate's projects, or one with its context, goals, phase and open work |
| `task_list` | Finds tasks |
| `task_create`, `task_update`, `task_comment` | Works on them. An agent edits only tasks it made or was given, and comments anywhere in its projects |
| `report_attach` | Stores a long write-up, with versions |
| `phase_set` | Moves the project's phase, with evidence |
| `approval_request` | Asks you to decide, then waits |
| `calendar_list`, `calendar_create`, `calendar_update`, `calendar_cancel` | Your agenda. Needs `calendar.read` and `calendar.write` on the mandate. No template has them and the app has no switch for them yet, so an agent does not see these tools |

A good first instruction:

> Call `project_get` to see your projects. Take work from `task_list`, comment as you go, and put the result in the task. For a decision that is mine, call `approval_request` and stop.

## What an agent cannot do

- See or name a project outside its mandate. The answer is the same as for something that does not exist.
- **Approve anything.** It can only ask, with at most three questions waiting.
- Mark work as urgent, create more than 20 tasks an hour, delete, or edit someone else's task.
- Keep going after you press **Pause**, **Revoke** or **Stop everything**.

Every call, allowed or refused, is one row in the audit log, without the content.

## When it says no

A refusal is a normal tool result with `isError: true` and a `reason`, so the agent can adapt.

| Reason | Meaning |
| --- | --- |
| `project_not_in_mandate`, `task_not_in_mandate` | Outside its projects, or it does not exist |
| `capability_missing` | The mandate does not allow this |
| `not_task_owner` | Comment instead of editing |
| `task_is_hitl`, `awaiting_approval` | It waits for you |
| `too_many_open_approvals` | Three questions are waiting already |
| `mandate_paused`, `mandate_expired`, `key_suspended` | Look at the Sentinel page |

Writes take an `idempotency_key`, so a retry never makes a second task. All rules: [02 §7](02-API-CONTRACTS.md).
