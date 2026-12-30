# 02: API contracts

The reference for every HTTP interface. Code comments cite it by section (`docs/02 §4`), so section numbers never change. For a
first look, read [agent-api.md](agent-api.md), [mcp.md](mcp.md) or [webhooks-and-ingest.md](webhooks-and-ingest.md).

Bodies are JSON and at most 64 KB unless a section says otherwise. Times are ISO 8601; without an offset they are refused. Every error has one shape:

```json
{ "error": { "code": "validation_failed", "message": "…", "details": {} } }
```

| Status | Code | Meaning |
| --- | --- | --- |
| 400 | `invalid_request` | Not JSON, or an incoherent request |
| 401 | `unauthorized` | No key, or an unknown, revoked or suspended one |
| 403 | `forbidden` | The key lacks the scope, or a rule refused it; `details` says which |
| 404 | `not_found` | It does not exist, or this caller may not know that it does |
| 409 | `conflict` | Already decided, or an idempotency key used with another body |
| 413 | `payload_too_large` | Over the size limit |
| 422 | `validation_failed` | A field is wrong; `details.fieldErrors` lists them |
| 429 | `rate_limited` | Wait |
| 502 | `hermes_failed` | The agent host refused or did not answer |

A few names on the wire are Portuguese, from the project's first version: `text_pt`, `time_pt`, `seguimentos` (follow-ups), `sentinela`, the parts of
`ai_summary`, and the voice tools. They are identifiers. `text_pt` and `time_pt` carry text in the instance's language.

## 1. Authentication

### 1.1 The owner's browser

A Supabase Auth session in cookies, for the one account whose address is `ADMIN_EMAIL` and whose profile has the role `admin`, plus a sign-in mark less than seven days old (ADR-0015). Server Actions and pages
check it on every request.

### 1.2 Machines

`Authorization: Bearer gsk_<32 characters>`. The server looks the key up by its SHA-256 hash.

**Global keys** come from Settings and carry scopes. They see every project.

| Scope | Allows |
| --- | --- |
| `ingest` | `POST /api/webhooks/ingest`, for tasks this key created or its agent is assigned to |
| `agent:read` | Every `GET` under `/api/agent`, except contacts and mail |
| `agent:act` | Notes, edits, comments, status, delegation, calendar |
| `approvals:decide` | Answer an approval request. **Never one that the same key, agent or key name filed** (`own_request`) |
| `tasks:any` | With `ingest`: change tasks of other keys too, for a status sync |

A key's agent is the one it was created for, or the one its name stands for (`hermes:<profile>`, or an agent's slug). ADR-0031.

Five more scopes can exist only on the assistant's own key, and a database trigger checks that: `mail:read`, `mail:draft`, `contacts:read`, `interactions:write` and `contacts:write`. Settings does not offer them.

**Mandate keys** come from a mandate on the Sentinel page. They have no scopes, so every route in §2 and §4 answers `403`. They work on MCP (§7) and on the Claude Code endpoint (§8), where the mandate
decides project by project.

"Stop everything" suspends global keys and pauses mandates. A suspended key gets `401` until the owner brings it back.

### 1.3 The database webhook

The header `X-Torrelume-Secret` must equal `SUPABASE_WEBHOOK_SECRET`.

### 1.4 Calls to Hermes

Signed with HMAC-SHA256: `X-Webhook-Timestamp` (Unix seconds) and `X-Webhook-Signature-V2`, the hex digest of `<timestamp>.<raw body>`, with one secret per route. The receiver refuses a timestamp more than 300 seconds off.

### 1.5 Guests and limits

A guest's token is in the path. The server hashes it with `SHARE_TOKEN_PEPPER` and checks expiry and revocation.

| Who | Limit |
| --- | --- |
| Guest | 60 reads and 20 writes a minute, per address and per link |
| Global key | 240 requests a minute, and 30 interruptions an hour (urgent tasks, blocked tasks, approval requests) |
| Mandate key | 120 requests a minute per key, 240 per mandate |
| Failed keys | A budget per address, and a shared one for keys never seen before |

Counters live in the app's process and start over when it restarts. The caller's address is the last entry of `X-Forwarded-For`; `TRUSTED_PROXY_HOPS` says how many
trusted proxies there are. An IPv6 `/64` counts as one caller.

## 2. `POST /api/webhooks/ingest`

Scope `ingest`. One envelope, told apart by `type`.

```ts
{ type: "task.create", idempotency_key?, task: {
    title,                      // 1–200 characters
    description_md?,            // up to 20,000
    project?,                   // slug or id; without it the task goes to the inbox
    parent_task_id?, priority?, // urgent | high | medium (default) | low
    is_ai_blocker?,             // true: an agent waits for a person
    assignee?,                  // an agent's slug
    deadline_at?, external_ref?, metadata? } }

{ type: "task.update", idempotency_key?, task_id? | external_ref?, patch: {
    status?,                    // todo | in_progress | blocked | review | done | cancelled
    priority?, progress_note_md?, result_md?, deadline_at? } }

{ type: "approval.request", idempotency_key?, task_id? | external_ref?,
    question,                   // up to 4,000
    options?,                   // 1–6; default ["approve", "reject"]
    context_md?, priority?,     // urgent | high (default)
    deadline_at? }

{ type: "note", idempotency_key?, task_id? | external_ref?, note_md }
```

| Answer | When |
| --- | --- |
| `201 { task_id, approval_id? }` | Created |
| `200 { task_id }` | Updated |
| `200 { task_id, replayed: true }` | The same `idempotency_key` (8 to 128 characters) with the same body |
| `409` | The same key with another body, or an `external_ref` that a live task from another source holds (`external_ref_taken`) |
| `403`, `details.reason: "not_task_owner"` | The task is not this key's. Needs `tasks:any`; for updates and comments `agent:act` is enough, for an approval request it is not |

`approval.request` creates a task that waits for the owner, with the approval, in one transaction. Every call writes an event whose actor is the key's name.

## 3. `POST /api/jarvis/monitor`

The target of the database webhook (§1.3). Body: `{ type: "INSERT" | "UPDATE", table: "tasks", record, old_record? }`.

1. Check the secret and the body. Skip a task that was triaged in the last six hours.
2. Ask the configured model for `{ verdict, summary, action }`. An answer that cannot be read counts as `notify`.
3. Store the decision, then act:
   - `critical`: send the owner a plain Telegram message. With `ATLAS_ALERT_CHANNEL=hermes` the assistant gets it instead (§6.2), and the plain message is the fallback.
   - `notify`: keep it for the next briefing.
   - `ignore`: nothing.

The default is the plain message because the text of a task may come from another agent or a mail, and an alert should not start an agent on it (ADR-0031). At most 10 alerts an hour go out, and 2 in a quiet period. After `ATLAS_TRIAGE_DAILY_LIMIT` model calls in a day no
model is asked. Whatever is held back has the channel `briefing` and is in the next one. After the checks the answer is always `200 { verdict, notified, channel }`.

## 4. Agent API

| Method and path | Scope | What it does |
| --- | --- | --- |
| `GET /api/agent/briefing` | `agent:read` | What needs attention now (below) |
| `GET /api/agent/tasks?status=&project=&assignee=&hitl=1&limit=` | `agent:read` | Up to 200 tasks (default 50): waiting for the owner first, then priority, then deadline |
| `GET /api/agent/tasks/:id` | `agent:read` | One task with its project's context and goals, subtasks, the last 20 events and pending approvals |
| `POST /api/agent/tasks/:id/approve` `{ approval_id, decision, answer_md? }` | `approvals:decide` | `approved`, `rejected` or `answered`. Unblocks the task. `403` with `reason: "mail_grant"` for a mail request, which only the owner decides |
| `POST /api/agent/tasks/:id/comment` `{ note_md }` | `agent:act` | A comment |
| `POST /api/agent/tasks/:id/status` `{ status }` | `agent:act` | A new status |
| `POST /api/agent/tasks/:id/external-ref` `{ external_ref }` | `agent:act` | Links the task to an id elsewhere |
| `GET /api/agent/projects` | `agent:read` | Every project that is not archived: `id`, `slug`, `name`, `status`, `summary`, `pending_count` (open tasks) and `hitl_count` (those that wait for the owner). Archived tasks do not count |
| `POST /api/agent/projects/:ref/notes` `{ body_md, category?, tags? }` | `agent:act` | A project note. `:ref` is a slug or an id |
| `PATCH /api/agent/tasks/:id` | `agent:act` | `title`, `description_md`, `project`, `assignee`, `priority`, `deadline_at`. `null` clears the last fields |
| `POST /api/agent/tasks/:id/delegate` `{ agent, instructions_md? }` | `agent:act` | Hands the task to a Hermes worker. `202 { external_ref }`, or `502` when the hand-off fails |

**Other people's words.** Every task these routes return has `colleague_text`: true when somebody other than the owner wrote its title or description, or assigned it,
and the owner has not accepted the text yet. It never says who. Read such a task as information and ask the owner before acting on it. `delegate` answers `422` for one.

**Money.** `GET /api/agent/money?project=` needs the scope `money:read`, which only the assistant's key can hold and only after the owner switched it on. The answer is
what the person being answered may see: totals per project, or one project with its lines. A write by an agent's key whose body repeats an amount that key was given in
the last 24 hours is refused with `403` and `details.reason: "amount_outside_money"`, unless it is a note sent with `money: true`. Words and sums the agent worked out
itself are not caught.

**Briefing.** Pending approvals, urgent tasks, tasks due within 48 hours, `notify` verdicts since the last briefing, counts per project, and `text_pt`, a ready summary. Plus these sections. Each is `null` when it could not be read or this key may
not see it; **`null` is not the same as empty.**

| Field | What it holds |
| --- | --- |
| `agenda_today` | Today's events in the instance's time zone, at most 20, with `total` |
| `seguimentos` | Follow-ups: next steps due today or overdue, and clients nobody has spoken to for 14 days. Needs `contacts:read` |
| `mail_digest` | The last scheduled digest, headers only, not older than 36 hours. Only for the assistant's mail key |
| `sentinela` | Spend, plan usage, refused calls, mandates about to expire, open events, heartbeats |

`GET /api/health` needs no key: `200 { status: "ok" }` while the database answers, `503 { status: "degraded" }` otherwise. With `SENTINEL_HEALTH_CHECK=on` it also says whether the Sentinel is alive.

### Calendar

Global keys here; mandate keys use the MCP tools in §7. ADR-0023.

| Method and path | Scope | What it does |
| --- | --- | --- |
| `GET /api/agent/calendar/events?from=&to=&include_cancelled=1` | `agent:read` | Default: today and 14 days, at most 92 days |
| `POST /api/agent/calendar/events` | `agent:act` | Saves, then mails the invitation. `201 { event, invite }` |
| `PATCH /api/agent/calendar/events/:id` | `agent:act` | A change to what the invitation shows mails an update |
| `DELETE /api/agent/calendar/events/:id` | `agent:act` | Cancels and mails the cancellation. The row stays |

Input: `title`, `starts_at`, `ends_at`, and optional `all_day`, `timezone`, `description_md`, `location`, `remind_at` or `remind_minutes_before`, `project_id`, `task_id`. All-day events take dates, and `ends_at` is the last day. A mail that
fails is not an error: the event is saved and `invite.ok` is `false`.

Reminders are sent by `POST /api/cron/calendar-remind`, see [dev/cron-routes.md](dev/cron-routes.md).

### Mail

ADR-0026. Only the assistant's mail key. The database checks the key, the window, the account and the limits on every call, and records the call. An open window is always needed.

| Method and path | What it does |
| --- | --- |
| `GET /api/agent/mail/access` | The accounts open to the assistant, open windows, and its latest request. Reads no mail |
| `POST /api/agent/mail/access` `{ account_ids, scope?, minutes?, reason? }` | Asks the owner for a window. `202` with a pending request, which lapses after 15 minutes |
| `GET /api/agent/mail/messages?account=&folder=&from=&to=&subject=&since=&before=&unseen=&flagged=&limit=` | Searches headers, at most 50. There is no search in the text |
| `GET /api/agent/mail/messages/:uid?account=&folder=&content=1` | One message. `content=1` needs a `content` window and returns plain text inside a fence that marks it as untrusted |

Refusals carry a reason: `not_mail_key`, `account_not_allowed`, `no_open_window`, `scope_headers_only`, `window_limit_reached`, `pending_exists`, `retry`. Limits: 10 calls a minute and 20 texts per window.
Reading marks nothing as read.

### Drafts

`POST /api/agent/mail/drafts` `{ account_id, in_reply_to_uid, text, folder?, subject?, to?, cc?, reply_all? }` saves a plain-text reply in the Drafts folder. It needs `mail:draft`, an open `content` window, and that the message's text was read in that window (`reply_not_read`
otherwise). At most 10 per window. **Nothing is sent.**

### Contacts and conversations

ADR-0027. Only the assistant's key.

| Method and path | Scope | What it does |
| --- | --- | --- |
| `GET /api/agent/contacts?q=&limit=` | `contacts:read` | Search people |
| `GET /api/agent/contacts/:id` | `contacts:read` | One person, recent conversations, open next steps |
| `GET /api/agent/situation?contact=` or `?project=` | `contacts:read` | Everything needed to say where things stand |
| `POST /api/agent/interactions` | `interactions:write` | Logs a call, meeting, message or visit |
| `POST /api/agent/interactions/:id/follow-up` | `interactions:write` | Creates the follow-up task; a second call returns the same one |
| `POST /api/agent/contacts` | `contacts:write` | Adds a person |
| `PATCH /api/agent/contacts/:id` | `contacts:write` | Changes details. Lists are added to and removed from, notes are appended |

A logged conversation needs `ai_summary` with `assunto` (subject), `o_que_se_falou` (what was said), and optional `decisoes` (decisions) and `proximo_passo` (next step). It never touches the owner's own summary. `follow_up` is `propose` (default),
`create` or `none`.

A write that meets an existing person answers `409` with a reason: `contact_exists`, `email_taken`, `phone_shared` (send `allow_shared_phone: true` only after the owner agreed), `contact_archived`, `notes_full`. There is no delete.

## 5. Guest share

| Route | What it does |
| --- | --- |
| `GET /share/:token` | The page: open tasks of a project, or a chosen list. Title, description, priority, deadline |
| `GET /api/share/:token` | The same as JSON |
| `POST /api/share/:token/tasks/:id/complete` `{ done, note? }` | Ticks a task, if the link allows it. `done: false` reopens only a task whose last change was a tick through this link; otherwise `403`, or `404` when the link no longer lists the task |
| `POST /api/share/:token/tasks/:id/note` `{ note }` | A comment, up to 2,000 characters |

Guests never see agents, internal notes, events or other projects. An expired or revoked link is `410` on the API and a plain "not found" on the page. Pages and answers are `noindex` and send no referrer. A new link expires after **30 days** unless the owner
chooses otherwise.

### 5.1 Notes through a link

Only with `can_notes` on a project link; such a link lasts three hours unless chosen otherwise.

| Route | What it does |
| --- | --- |
| `GET /api/share/:token/notes` | Up to 200 notes, newest first. `mine` says which ones this visitor may change |
| `POST /api/share/:token/notes` `{ body_md, category?, tags?, author? }` | Adds a note |
| `PATCH`, `DELETE /api/share/:token/notes/:noteId` | Only the visitor's own |

An agent signs with the header `X-Agent-Name`, a person with `author` or `X-Author`. Names are for display. What makes a note yours is an `HttpOnly` cookie that comes with your first note (ADR-0011), so a script keeps its
cookie jar:

```bash
curl -c jar -b jar -H "X-Agent-Name: reviewer" -H "Content-Type: application/json" \
  -X POST "$TORRELUME_URL/api/share/$TOKEN/notes" \
  -d '{"body_md":"Checked the invoice list.","category":"note","tags":["billing"]}'
```

## 6. Hermes bridge

Optional. Setup: [integrations/hermes](../integrations/hermes/README.md).

### 6.1 Route `torrelume-kanban`

The app posts to `<HERMES_WEBHOOK_BASE_URL>/webhooks/torrelume-kanban`, signed as in §1.4. The script that answers makes no model call.

| `action` | Extra fields | What happens |
| --- | --- | --- |
| `create` | `title`, `description_md`, `priority`, `deadline_at`, `project { slug, name, context_md, goals_md }`, `repo { url, name }`, `assignee_profile`, `max_runtime`, `skills` | A Kanban card with the whole brief. Its id comes back through `external-ref` |
| `unblock` | `external_ref`, `answer_md` | The owner's answer as a comment, then the card is unblocked |
| `comment` | `external_ref`, `note_md` | A comment |
| `cancel` | `external_ref`, `reason` | The card is blocked and archived |

Every payload has `task_id` and `callback.ingest_url`. The task id is the card's idempotency key, so a retry makes no second card. An `unblock` or `cancel` is sent only for a card that a delegation put on the task.

### 6.2 Route `atlas-alert`

Only with `ATLAS_ALERT_CHANNEL=hermes`. One turn of the assistant for a critical task: `{ task_id, title, summary, action, priority, is_ai_blocker, project, deadline_at, url }`.

### 6.3 The command-line client

[`integrations/skills/torrelume`](../integrations/skills/torrelume/SKILL.md) wraps §2 and §4 for workers and for the assistant.

### 6.4 Status back-stop

`torrelume-kanban-sync.sh` copies Kanban status to tasks every five minutes, so a dead worker does not look alive. Its key needs `ingest` and `tasks:any`.

## 7. MCP server `/api/mcp`

MCP over streamable HTTP, without sessions: one JSON-RPC message per `POST`, one JSON answer. `GET` and `DELETE` answer `405`. Protocol versions `2025-11-25`, `2025-06-18` and `2025-03-26`. Methods: `initialize`, `ping`, `tools/list`, `tools/call`, and notifications. No batches.

**Only mandate keys.** Before a key is looked up, the server checks the origin, the content type, the protocol version and the shape of the key, and limits how many unknown keys may be tried. The body may be 1 MB, because a report can be long.

Two kinds of failure:

- **The request could not run** (bad key, unknown tool, too large): a JSON-RPC `error`, with a reason in `error.data`.
- **The tool said no**: a normal result with `isError: true` and `structuredContent: { ok: false, reason, message }`, so the model can correct itself.

| Tool | Capability | What it does |
| --- | --- | --- |
| `project_get` | `project.read` | Without an id: the mandate's projects. With one: context, goals, phase, open work, reports |
| `task_list` | `task.read` | Filter by status, priority, assignee, text. Up to 100, or 10 with full texts |
| `task_create` | `task.write` | A new task, at most 20 an hour, never `urgent` |
| `task_update` | `task.write` | Only tasks this agent created or is assigned to |
| `task_comment` | `note.write` | A comment on any task in the mandate |
| `report_attach` | `report.write` | A report of up to 200,000 characters, or the next version of its own |
| `phase_set` | `phase.write` | Moves the project's phase, with a note and an evidence link |
| `approval_request` | `approval.request` | Asks the owner. At most 3 waiting per mandate. It never decides |

`tools/list` shows only the tools the mandate allows. `idempotency_key` works on `task_create`, `task_comment`, `report_attach`, `approval_request` and `calendar_create`, and belongs to the mandate.

Common reasons: `capability_missing`, `project_not_in_mandate`, `task_not_in_mandate` (also for a task that does not exist, so nothing can be probed), `not_task_owner`, `task_is_hitl`, `awaiting_approval`, `reopen_not_allowed`, `priority_lower_not_allowed`,
`urgent_not_allowed`, `rate_task_create`, `too_many_open_approvals`, `not_series_owner`, `external_ref_taken`, `idempotency_conflict`, `invalid_input`. A key can be refused with `mandate_paused`, `mandate_expired`, `mandate_revoked`, `key_revoked`, `key_suspended`,
`agent_inactive` or `no_mandate`.

Every tool call writes one audit row, allowed or refused. If that row cannot be written, the call fails. Calls without a valid key are counted together, one row per address and minute.

### Calendar tools

`calendar_list` (`calendar.read`), and `calendar_create`, `calendar_update` and `calendar_cancel` (`calendar.write`). No template grants them. Reading shows the whole agenda. An event linked to a project outside the mandate cannot be changed. A reminder set here
reaches the owner.

## 8. `POST /api/hooks/claude-code`

For the [Claude Code pack](../integrations/claude-code/README.md). A mandate key, 64 KB, unknown fields refused.

```json
{ "event": "session_start", "session_id": "…", "data": { "cwd_name": "website", "model": "…" } }
```

| `event` | `data` |
| --- | --- |
| `session_start` | `source?`, `cwd_name?` (a folder name, never a path), `model?`, `project_id?`, `task_id?` |
| `session_end` | `reason?` |
| `stop` | `task_id`, `stop_hook_active?`. The answer's `remind` is true at most once per session |
| `subscription_sample` | `five_hour_pct?`, `seven_day_pct?`, when each resets, `observed_at`. Only from a mandate for your own sessions |
| `task_event` | `kind`: `created` or `completed`. Never the text of the item |

Session events need the capability `session.open`. The clients fail open: whatever the server answers, Claude Code carries on.

## 9. Mail routes `/api/mail/*`

ADR-0024 and ADR-0028. For the owner's browser only: the session, the sign-in mark and, for writes, the origin are checked in the route. Errors carry a `mailCode` such as `auth_failed`, `tls_error`, `timeout` or `host_blocked`, never the mail server's
own text. Everything else in Mail is a Server Action.

### 9.1 `POST /api/mail/send`

`multipart/form-data`, up to 22 MB: `message` (JSON) and `files`.

```json
{ "accountId": "…", "to": ["robin@example.com"], "cc": [], "bcc": [], "subject": "…",
  "html": "…", "signature": true, "quote": { "kind": "reply", "intro": "…", "text": "…" },
  "inReplyTo": "<id@host>", "references": [], "forward": { "mailbox": "INBOX", "uid": 42, "attachments": [0] },
  "sendAt": "2027-01-04T09:00:00+01:00", "draft": { "mailbox": "Drafts", "uid": 7 } }
```

The server sanitizes `html` and writes the plain-text part. Without `html`, `text` is sent. `sendAt` stores the message instead of sending it. If the outbox job (§9.5) has not been called in the last 10 minutes, that is refused with `422` and
`details.reason: "no_runner"`; `withoutRunner: true` stores it anyway. `draft` is deleted afterwards. Answer: `{ ok, messageId, appended, rejected, scheduledAt? }`.

### 9.2 `GET /api/mail/attachment?account=&mailbox=&uid=&index=`

One attachment, always as a download with a neutral type.

### 9.3 `POST` and `DELETE /api/mail/draft`

Saves the message of §9.1 in the account's Drafts folder and removes the version it `replaces`, but only one that the app itself wrote. `DELETE` removes a message only if it is a draft.

### 9.4 `POST /api/cron/mail-rules`

The scheduled routes are listed, with their intervals and answers, in [dev/cron-routes.md](dev/cron-routes.md). They all need `X-Cron-Secret`, and answer counts only.

### 9.5 `POST /api/cron/mail-outbox`

Sends what is due. A row is claimed by changing its state, so it is sent once. More than 24 hours late, or interrupted, it is held and the owner is told.

### 9.6 `POST /api/cron/mail-windows`

Sends one line for each mail window that ended: how much was read, never what.

### 9.7 `POST /api/cron/mail-digest`

Runs the digest when one of its times has passed. It opens a headers window for itself and closes it.

### 9.8 `POST /api/internal/torrelume-bot/poll`

One long poll of the app's own Telegram bot. A tap counts only from `TELEGRAM_ADMIN_CHAT_ID`, and grants exactly what its button says.

### 9.9 `GET /api/mail/unread`

Unread counts per account, from the server's `STATUS`, so nothing is marked as read. Cached for a minute.

## 10. Atlas chat `/api/atlas/*`

ADR-0025. For the owner's browser only. A proxy to the Hermes API server at `ATLAS_API_URL`. Its key and its error texts never reach the browser.

| Route | What it does |
| --- | --- |
| `POST /api/atlas/chat` `{ session_id?, message }` | One turn, as server-sent events |
| `POST /api/atlas/runs/:run_id/stop` | Stops it |
| `POST /api/atlas/runs/:run_id/approval` `{ choice: "once" \| "deny" }` | Answers a command prompt |
| `GET /api/atlas/sessions`, `GET …/:id/messages`, `PATCH …/:id`, `DELETE …/:id` | Conversations started here |

Events: `session`, `run`, `delta`, `tool` (name and state only), `approval`, and one last `done` or `error`. An `approval` with `withheld` (`missing`, `clipped`, `hidden_characters`) can only be denied, because the command could not be shown whole. Closing the request stops the run. Ten messages a minute. `502 atlas_misconfigured` means a wrong or missing address or key, `503 atlas_offline` that
it cannot be reached.

## 11. Atlas calls `/api/atlas/call/*`

ADR-0029. For the owner's browser only, and only with `GEMINI_VOICE_API_KEY`.

| Route | What it does |
| --- | --- |
| `POST …/token` `{ call_id? }` | Starts a call or renews its token |
| `POST …/tool` | Runs one tool call |
| `GET …/handoff/:id` | The state and result of a hand-off |
| `POST …/transcript` | Adds turns to the transcript |
| `POST …/end` | Ends the call; may be repeated |
| `POST /api/cron/atlas-calls` | Closes calls that never ended |

### 11.1 Token and limits

The token is for one use and has the model, instructions and tools locked in. Before it is made, the server checks that nothing is stopped, that no other call is open, and the limits per month, day and call. Over a limit: `429 call_limit`. A call counts on
the day it started, in the instance's time zone; an open call counts at its upper limit.

### 11.2 The gate

A tool that only reads runs at once. Everything else takes two requests:

1. Without `confirm_id`, the server answers `{ outcome: "confirm", readback, confirm_id, expires_at }`. The model reads the sentence aloud and waits.
2. With `confirm_id`, the browser also sends what the owner said (`user_turn`, `user_turn_seq`) and what was heard (`readback_heard`, up to 4,000 characters). The server decides whether that is a yes. Only then does the tool run.
   `readback_cut: true` says that the browser had to shorten what was heard. For a spoken yes, a shortened text never counts: `readback_mismatch`. A decision that needs the tap goes by the tap alone.

The id lives 60 seconds, works once, and belongs to that call, that tool and those exact arguments. A new read-back cancels the older one. For decisions the owner also taps "Confirm", unless `ATLAS_CALL_DECISIONS_REQUIRE_TAP=false`.

Refusals: `confirm_required`, `confirm_invalid`, `confirm_used`, `confirm_expired`, `confirm_mismatch`, `no_user_turn`, `not_affirmed`, `readback_mismatch`, `stale_turn`, `tap_required`, `ui_nonce_invalid`, `call_ended`, `not_found`, `conflict`, `forbidden`,
`rate_limited`, `args_invalid`, `tool_unknown`, `atlas_offline`, `failed`.

### 11.3 Tools

Tool names are Portuguese on the wire.

| Kind | Tools |
| --- | --- |
| Read | `resumo_do_dia` (briefing), `agenda`, `tarefas` (tasks), `aprovacoes_pendentes` (pending approvals), `procurar_projeto`, `procurar_contacto` (find a project, a contact) |
| Write | `criar_tarefa`, `atualizar_tarefa`, `mudar_estado`, `adiar_tarefa`, `comentar_tarefa`, `resultado_da_tarefa`, `delegar_tarefa` (tasks), `nota_de_projeto` (note), `criar_evento`, `alterar_evento`, `cancelar_evento` (calendar), `registar_conversa`, `criar_seguimento`, `criar_contacto`, `editar_contacto` (contacts) |
| Decide | `decidir_aprovacao` (an approval), `decidir_pedido_correio` (a mail request), `decidir_comando_atlas` (a command prompt) |
| Hand off to the assistant | `ler_correio` (read mail, inside an open window), `perguntar_ao_atlas` (ask anything; confirmed first) |

Decisions are recorded as the owner's, made by `voice`. A hand-off belongs to the server: it finishes after you hang up, and its result goes to the assistant's chat. A command prompt raised after the call is denied.

### 11.4 Transcript and end

Turns are merged by number, so sending twice changes nothing. Text that was read from a mail is replaced by a marker before anything is stored, and the database refuses the rest. The server's clock decides how long the call was, and its cost goes to the ledger.

### 11.5 Messages

Each error has a fixed message in the instance's language, never the provider's text. Logs hold the route, status, call id and tool name, never what was said.
