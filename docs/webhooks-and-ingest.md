# Webhooks and ingest

One address takes work from any system that can send JSON: `POST /api/webhooks/ingest`. Create a key with the scope `ingest` in **Settings → API keys**, one per system, and name it after the system. The name appears on every task it makes.

## Create a task

```bash
curl -sS -X POST https://torrelume.example.com/api/webhooks/ingest \
  -H "Authorization: Bearer $TORRELUME_KEY" -H "Content-Type: application/json" \
  -d '{
    "type": "task.create",
    "idempotency_key": "invoice-2027-0001",
    "task": {
      "title": "Invoice 2027-0001 was refused",
      "description_md": "The bank says **insufficient reference**.",
      "priority": "high",
      "deadline_at": "2027-01-08T17:00:00Z",
      "external_ref": "invoice:2027-0001"
    }
  }'
# → 201 {"task_id":"…"}
```

- Without a `project` the task lands in **Triage**, as here. To file it at once, add `"project"` with the slug or the id of a project you already have; an unknown one is a `404`, never a guess.
- `priority` is `urgent`, `high`, `medium` or `low`. Urgent tasks can page you: use them for that.
- `external_ref` is your system's own id. Use it later instead of `task_id`.

## Update it

```json
{ "type": "task.update", "external_ref": "invoice:2027-0001",
  "patch": { "status": "in_progress", "progress_note_md": "Trying the card again." } }
```

`patch` also takes `priority`, `deadline_at` and, when the work is done, `result_md`. **A key can change only the tasks it created**, or those assigned to its agent. The scope `tasks:any` lifts that.

## Ask for a decision

```json
{ "type": "approval.request", "external_ref": "invoice:2027-0001",
  "question": "Charge invoice 2027-0001 once more?", "options": ["charge again", "wait"],
  "context_md": "The first try failed. The customer says the card is **new**." }
```

You see it under Approvals, with the context and one button per option. Leave `external_ref` out when the question belongs to no task. To learn the answer, read the task the reply names (`task_id`) with `GET /api/agent/tasks/<id>`, which needs a key with the scope `agent:read`: when it is no longer waiting, the decision is in its events. An option comes back as an answer with that option's text; plain `approve` and `reject` come back as approved and rejected.

## Add a comment

```json
{ "type": "note", "external_ref": "invoice:2027-0001", "note_md": "Customer called." }
```

## Send again without fear

Give every message an `idempotency_key` of 8 to 128 characters. The same key with the same body returns the first result with `replayed: true`. The same key with another body is `409`, because that is a mistake somewhere. So a sender may simply retry on a timeout or a `5xx`.

| Status | What to do |
| --- | --- |
| 200, 201 | Done |
| 401, 403 | Fix the key or its scopes; do not retry |
| 409, 422 | Fix the message; do not retry |
| 429, 5xx | Retry later |

The body may be 64 KB. A key gets 240 requests a minute, and 30 an hour that are urgent or ask for a decision.

## From common tools

- **n8n, Make, Zapier:** an HTTP request node with the header above. Ready workflows for alerts are in [integrations/n8n](../integrations/n8n/README.md).
- **GitHub Actions:** store the key as a secret and use `curl` in a step.
- **A form or a shop:** never put the key in a web page. Call the webhook from your server.

## Text you did not write

Whatever a webhook sends can end up in front of an AI agent. Titles and descriptions are treated as data, but a model can still be misled. Give a key only to systems you trust, and keep `approvals:decide` off.

## The other direction

The app does not send general webhooks. It calls out only for features you switch on: Telegram messages, a Hermes agent, calendar invitations and error alerts ([integrations.md](integrations.md)).

Every field: [02 §2](02-API-CONTRACTS.md).
