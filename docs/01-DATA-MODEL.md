# 01: data model

The reference for the database. Code comments cite it by section (`docs/01 §9.17`), so section numbers never change. For a
first look, read [data-model.md](data-model.md).

The migrations in `supabase/migrations/` are the truth, and this file explains them. All tables are in the schema `public`, ids are `uuid`, times are
`timestamptz`, and texts that end in `_md` are Markdown.

## 1. Entities

```
profiles (the owner's account)        api_keys (machines)        share_links (guests)
agents (people and AI workers)
projects ──< project_edges            projects ──< tasks ──< tasks (parent_task_id)
tasks ──< task_events                 tasks ──< approvals        tasks ──< atlas_decisions
project_stats (view: counts, highest priority, nearest deadline)
```

## 2. Enums

| Enum | Values |
| --- | --- |
| `task_status` | `inbox`, `todo`, `in_progress`, `blocked`, `review`, `done`, `cancelled` |
| `task_priority` | `urgent`, `high`, `medium`, `low` (this order is also the sort order) |
| `assignee_type` | `admin`, `human`, `ai`, `guest`, `unassigned` |
| `task_origin` | `ui`, `webhook`, `hermes`, `atlas`, `share`, `seed`, `mcp` |
| `edge_kind` | `depends_on`, `relates_to`, `blocks` |
| `agent_kind` | `human`, `ai` |
| `approval_decision` | `pending`, `approved`, `rejected`, `answered` |
| `decided_via` | `web`, `telegram`, `atlas`, `api`, `voice` |
| `atlas_verdict` | `critical`, `notify`, `ignore` |
| `share_scope` | `project`, `task_list` |

## 3. Tables

| Table | What it holds |
| --- | --- |
| `profiles` | One row per Supabase Auth user, with `role` `admin` or `viewer`. Only `admin` sees anything |
| `agents` | Who can do work: people and AI workers. `slug` is the stable name, `hermes_profile` names a Hermes worker |
| `api_keys` | Keys for machines: name, `key_hash` (SHA-256), an 8-character prefix for the screen, `scopes`, optional agent, last use, revocation. The key itself is never stored |
| `projects` | Name, `slug`, one-line `summary`, `context_md` (what it is), `goals_md` (what done looks like), `status`, position on the canvas |
| `project_edges` | Lines between projects |
| `tasks` | Title, description, `status`, `priority`, `is_ai_blocker` (an agent waits for a person), assignee, `origin`, `source` (the key that made it), `external_ref` (an id elsewhere, for example a Kanban card), `idempotency_key`, deadline, `result_md`, `metadata`. No project means the inbox |
| `task_events` | An append-only trail per task: `created`, `status`, `assigned`, `comment`, `delegated`, `archived`, … with an actor and a payload |
| `approvals` | A question, its options, the decision, the answer, and how and when it was decided |
| `atlas_decisions` | Each triage verdict with its model, summary, tokens and what happened next |
| `share_links` | Guest links: `token_hash`, label, scope, permissions, expiry, revocation, use count. The token is never stored |

`agents` has one row for the owner. It is found by a reserved slug.

**Who asked.** `approvals.requested_by_key_id` and `requested_by_agent_id` say which key and agent filed a request. Neither may decide it.

**One card, one owner.** The trigger `tasks_external_ref_guard` refuses an `external_ref` that a live task from another source already holds, because status updates
and answers follow it.

## 4. Derived data

`project_stats` has one row per project: open tasks, blocked agents, running AI work, highest priority, nearest deadline, done and archived counts. The canvas
draws size, color and pulse from it. Archived and deleted tasks do not count.

Triggers keep `updated_at`, write a `status` event whenever a status changes, and set `completed_at`.

## 5. Row level security

Every table has row level security on. A signed-in user for whom `is_admin()` is true, the owner, may do everything. A person the owner let in has the `member_*`
policies of §9.25 on the tables that belong to a part of a project, and nothing on the rest. The anonymous role has no privileges at all.

Guests, agents and webhooks never get a database session. Their requests go through server code that uses the service role and checks the token
or key itself (docs/02 §1).

Realtime publishes `tasks`, `projects`, `project_edges`, `approvals` and the canvas tables. Row level security applies to it, so a session receives the
changes of the rows it may read. A deletion is the exception: it reaches every subscriber, and carries the row's key and nothing else, which is ids in every published table.

A migration that adds a table states its grants. New Supabase projects give new tables none.

## 6. The database calls the app

When a task becomes urgent or blocks an agent, a trigger calls `atlas_notify`, which posts the row to `/api/jarvis/monitor` with
`pg_net`. The address and the shared secret come from Supabase Vault (`torrelume_monitor_url`, `torrelume_webhook_secret`), written by
`set_atlas_webhook()`. **If either is missing, nothing is sent.** A failed call never undoes the write that caused it, and logs the task's id, not its text.

## 7. Seed

`supabase/seed.sql` adds invented projects and tasks for development and browser tests. Do not run it on an install you use.
`seed-perf.sql` adds 30 projects with 300 tasks for speed tests.

## 9. Additions

Later features, each with its own migrations. (There is no section 8.)

### 9.1 Enums for media, tags and links

`tag_colour` (`teal`, `terracotta`, `orange`, `muted`: the palette, nothing else), `link_kind` (`github`, `website`, `docs`, `other`) and
`attachment_kind` (`image`, `file`, `url`).

### 9.2 New columns

`projects.cover_path` and `cover_thumb_path`, and `tasks.archived_at`. Covers are object paths in a private bucket, never URLs; the server signs a
link that lives for an hour.

### 9.3 Tags, links, attachments, purge queue

| Table | Notes |
| --- | --- |
| `tags`, `project_tags` | A tag is a node on the canvas with its own position. Its slug never changes, so links with `?tag=` keep working |
| `project_links` | Related addresses, `https://` only, in a hand-made order |
| `task_attachments` | An image or file owns an object in the bucket `task-media`; a link owns a URL. A check keeps the two apart |
| `archive_purge_queue` | Objects to delete. No foreign key on purpose: the row must outlive the attachment |

### 9.4 Archive

`archive_done_tasks(older_than)` archives tasks finished more than seven days ago and writes an event for each. `pg_cron` runs it every night, and so does
`POST /api/cron/archive`, which then empties the purge queue: object first, row second. A task you restored stays for another seven days.
See ADR-0008 §5.

### 9.5 `project_stats`, again

The view gained `archived_count`, and every other count ignores archived tasks. `create or replace view` cannot drop a column, so do not replay old
migrations by hand.

### 9.6 Storage

Two buckets, `project-covers` and `task-media`, both **private**, 10 MB per file. Only the owner's session and the service role can touch them. Guests
never see an object.

### 9.7 Boards

`boards` is a title card with an optional image, and `board_projects` says which projects it groups. An empty `position` means "never placed": the canvas puts
the card at the center of its members. Deleting a board never touches its projects.

### 9.8 Editable lines

`project_edges` and `board_projects` have a `label` and a `style` (`dash`, `colour`, `width`, `show_label`). An empty style means the default for that kind of
line. The database checks only that the style is an object; the app checks its keys, so an older version ignores what a newer one wrote.

### 9.9 Regions

`regions` are translucent rectangles behind the graph. They own nothing: no membership, no filter, no links. `z_index` orders regions among themselves
only.

### 9.10 Project notes

`project_notes`: Markdown, a `category` (`note`, `decision`, `meeting`, `idea`, `issue`), free tags, how it was written (`text`, `voice`, `api`) and who wrote it.
The author is a kind (`admin`, `guest`, `agent`) and a label for display. **The label is never used for access.** What a guest may edit
depends on `author_token_hash` (ADR-0011). `share_links.can_notes` is the permission.

### 9.11 Node style

`projects.node_size`, `cover_opacity`, and the same idea for boards (`node_width`, `node_height`, `image_opacity`, `status`). An empty size means automatic: the
cloud keeps growing with its work. A paused node stays on the canvas, dim and still. Archiving is something else and has its own action.

### 9.12 App settings

`app_settings` is a key and a JSON value. Each key has a schema in the code, and a value that does not match is ignored. It never holds a secret. Known keys: `llm.triage`
(ADR-0010) and `mail_digest` (§9.23).

### 9.13 Project repositories

`project_repos` holds at most two GitHub repositories per project, by a position of 1 or 2. The first is the default. `tasks.repo_id` pins one, and empty means the
Kanban board's own folder. The app checks that the repository belongs to the task's project. ADR-0017.

### 9.14 Agent workspace

ADR-0021. Nothing an agent does with a mandate key goes unrecorded.

```
agents ──< mandates ──< api_keys          mandate_templates (one per role)
mandates ──< usage_ledger                 mandates ──< sentinel_events
projects ──< reports, project_phase_history       audit_log (no foreign keys: it outlives everything)
```

#### 9.14.1 Roles in the database

Two roles without a password belong to the companion services: `torrelume_sentinel` may read mandates, the ledger, the audit log and its own events, write events, and call the
functions that pause or revoke; `torrelume_gateway` may only record usage. Neither can become the owner, and no signed-in user can become them.

`supabase/hardening/harden-supabase-admin.sql` closes what a migration cannot, because the objects belong to `supabase_admin`: it takes `pg_net` away from every role
except the one that sends the webhook, and moves ownership of the audit log out of reach. It is safe to run again, and should be run after an upgrade of the
Postgres image. It needs a superuser, so it is for self-hosted databases, not for a hosted project.

#### 9.14.2 Mandates and templates

`mandates`: agent, role, project list, capabilities, allowed models, budgets, tokens per minute, meter (`api` or `subscription`), status, expiry. A trigger
enforces the rules:

- Expiry defaults to 30 days, 90 for checkers, and is at most 366 days away.
- An `api` mandate needs a daily or monthly budget and an explicit list of models. A `subscription` mandate has no budget in euros.
- `revoked` is final, and revokes every key of the mandate.
- Mandate keys are born only in the function `mint_mandate_key`. Such a key has no scopes, so the Agent API and ingest refuse it; it works on MCP.
- Every change writes an audit row with the values before and after.

`mandate_templates` holds the defaults per role: `builder`, `reviewer`, `checker`, `coordinator`, `mac_sessions` (your own interactive sessions) and
`ci_claude`. You can edit them. A template never names a project.

#### 9.14.3 Audit log

`audit_log`: when, who (kind, key prefix, mandate, agent), the action, the resource, `allowed` or `refused` with a reason, and small metadata. Never the
content of what was read or written.

It is append-only for every role: a trigger refuses updates and deletes even in replica mode, another refuses back-dated rows, no role has the privilege, and after the
hardening script the table belongs to a role the app cannot use. A superuser can still change anything.

#### 9.14.4 Usage ledger and Sentinel events

`usage_ledger` has one row per model call or plan sample: mandate, meter, provider, model, tokens, cost in euros, latency and outcome (`ok`, `refused_budget`,
`refused_rate`, `refused_mandate`, `refused_paused`, …). Cost belongs to the `api` meter, and to `voice` (§9.24). `sentinel_events` holds what the Sentinel found, how serious it
is, what it did, and whether you were told.

#### 9.14.5 Reports

`reports` are long Markdown texts in versions. A new version supersedes the last one in its series; nothing is edited in place.

#### 9.14.6 Project phase

`projects.phase` (`idea`, `discovery`, `proposal`, `build`, `review`, `launch`, `maintain`, `paused`) with a one-line `phase_note`. A trigger stamps who moved it and
writes `project_phase_history`, with an evidence link when an agent did it.

#### 9.14.7 Functions

All of them run with a fixed `search_path`, and each grant names one caller. Keys travel as hashes, never as text.

| Function | Who calls it | What it does |
| --- | --- | --- |
| `mandate_authorize` | other functions only | Decides whether a key may do something in a project, with a reason when not |
| `mint_mandate_key` | the owner | Creates a key and returns it once |
| `record_usage` | the ledger service | Adds one ledger row; the same call twice counts once |
| `append_audit` | the server | Adds one audit row |
| `sentinel_pause_mandate`, `sentinel_revoke_mandate` | the Sentinel | Take access away |
| `agent_set_phase` | the server, for an agent | Moves a project's phase, checked and audited |
| `mandate_spend` | server and services | Euros since the start of the UTC day or month |
| `expire_mandates` | `pg_cron` | Marks mandates past their date |

#### 9.14.8 Grants

The owner reads everything, and writes mandates, templates, reports and the "resolved" mark of an event. The service role reads, and writes only through functions. On `api_keys` it
may update `last_used_at` and nothing else. A key's hash and mandate can never change.

#### 9.14.9 Tests

`supabase/tests/*.test.sql` are pgTAP tests, each in a transaction that rolls back. `bash supabase/tests/local/run.sh` runs every migration and every test on a
throwaway Postgres.

#### 9.14.10 Functions behind MCP

Each MCP tool is one function that authorizes the key, does the work and writes the audit row, in one transaction. `agent_receipts` keeps the results of
writes that carried an idempotency key, per mandate. The limits live here too: no `urgent` priority, 20 new tasks an hour and 3 open approval requests per mandate, and edits only
on tasks the agent made or was given. A task outside the mandate gives the same answer as one that does not exist.

#### 9.14.11 Sentinel

`service_heartbeats` has one row per companion service, written only by that service. `kill_switch` pauses every active mandate and suspends every global key in one
transaction. `sentinel_briefing` returns the numbers for the morning briefing.

**Two clocks.** Budgets use the UTC day and month, because the gateway resets there. What a person sees, such as the daily alert limit and "yesterday" in the
briefing, uses the instance's time zone.

#### 9.14.12 Claude Code sessions

`agent_sessions` has one row per session that the Claude Code pack reports: when it started and ended, the model, the working folder's last name, and counts of
to-do items. **There is no column for a prompt, a path or a message.** Plan usage arrives through its own function, only from a mandate for your own sessions.

#### 9.14.13 Behind the Sentinel page

| Function or table | What it does |
| --- | --- |
| `gateway_priced_models` | The models the gateway has a price for. An API mandate can only name these: a model without a price would look free |
| `mandate_resume` | The owner only. Brings a paused mandate back, unless it is revoked or expired |
| `mandate_set_budget` | The owner only. Changes budgets; never resumes |
| `mandate_rotate_key` | The owner only. Revokes the old keys and mints a new one |
| `mandate_bind_gateway_key` | The owner only. Ties the gateway's key to the mandate, once |
| `sentinel_event_resolve` | The owner only. Marks an event as dealt with |
| `api_keys.suspended_at`, `global_keys_resume` | "Stop everything" suspends global keys; the owner brings them back |
| `sentinela_overview` | The sums for the page: today and this month by provider, agent, project and mandate |

A trigger writes an audit row for every global key that is created.

### 9.15 Mail accounts

`mail_accounts`: address, IMAP and SMTP host, port and encryption, user name, signature, sender name, and whether sent mail is copied to the Sent folder. **The password is a Vault secret.** Only the
service role can read it, through `mail_account_password`. Changing the server or the user name deletes the stored password. ADR-0024 D2.

### 9.16 Calendar events

`calendar_events`: title, description, place, start, end, all-day, time zone, reminder, state, the invitation's id and sequence, and whether the
last invitation was sent. Cancelling is a state, not a delete. For an all-day event the start and end are local midnight of the first and the last day, both inclusive.
ADR-0023 D6.

### 9.17 Mail windows for an agent

ADR-0026. An agent reads mail only inside a window.

| Table | What it holds |
| --- | --- |
| `mail_agent_accounts` | The accounts the owner has opened to the assistant. None by default |
| `mail_grants` | A request or a window: accounts, scope, minutes, reason, state, how it was decided, and what was used of it. At most two hours |
| `mail_grant_uses` | Every use, allowed or refused, with message ids and never content |
| `torrelume_bot_nonces`, `torrelume_bot_messages`, `torrelume_bot_state` | One-use codes (hashed) behind the Telegram buttons, the messages to edit, and the bot's place in the queue |

| Function | Who calls it | What it does |
| --- | --- | --- |
| `mail_grant_request` | the server, for the assistant | Records a request; opens nothing |
| `mail_grant_decide`, `mail_grant_open`, `mail_grant_close` | the owner | Decide, open, close |
| `mail_grant_bot_decide` | the server, after checking the Telegram id | Decides exactly what one button says |
| `mail_grant_use` | the server, before each mailbox access | Checks key, account, scope and limits, counts and records |
| `mail_draft_use` | the server | The same for a draft, and only for a message whose text was read in that window |
| `mail_grant_closing_claim` | a job | Hands out each ended window once, for the closing message |

Only one live key can hold `mail:read`, and a trigger allows it only on the assistant's key.

### 9.18 Contacts and conversations

ADR-0027. `organizations`, `organization_domains`, `contacts`, `contact_emails`, `project_contacts`, `interactions`, `interaction_contacts`, and `interaction_transcripts` for a call
transcript you chose to keep.

- An e-mail address and a domain are primary keys, so each has one owner.
- `interactions` covers calls, meetings, e-mails, messages and visits. Checks say what fits which kind: direction for calls and messages, an outcome for calls only.
- `summary_md` is the owner's text, and `ai_summary_md` the assistant's.
- `created_by` says who added a person: `owner` or `atlas`.
- The scopes `contacts:read`, `interactions:write` and `contacts:write` are allowed only on the assistant's key.

### 9.19 Mail tags

`mail_tags` and `mail_message_tags`, keyed by message id. Stored headers only, never the body.

### 9.20 Mail rules

`mail_rules` (conditions and actions) and `mail_rule_cursors` (how far each inbox was read). A rule without an action cannot be switched on.

### 9.21 Mail outbox

`mail_outbox` holds scheduled messages: when, to whom, state and reason. The message itself is in the private bucket `mail-outbox` until it is sent. Every state
change is conditional on the old state, so nothing is sent twice.

### 9.22 Participants and mail links

`calendar_event_contacts` records who an event was with. They are not invited by it. A linked e-mail is an `interactions` row of the kind `email`, once per project.
Deleting a tag or a project that is a rule's only action switches the rule off.

### 9.23 Scheduled mail digest

`mail_digests` has one row per run: counts, top senders and the newest headers. The database refuses a digest with a field that looks like a body. Rows are deleted after 30 days. The
schedule is the setting `mail_digest`.

### 9.24 Voice calls

ADR-0029.

| Table | What it holds |
| --- | --- |
| `atlas_calls` | One call: length, limits, cost, transcript, the tools it used, the summary |
| `atlas_call_confirms` | One row per sentence read aloud: the hashed one-use code, the exact arguments, what was answered and what came of it |
| `atlas_call_handoffs` | Questions handed to the assistant, their state and result |

- One open confirmation per call. A new one cancels the older ones.
- `approval_voice_decide` and `mail_grant_voice_decide` spend a confirmation and decide in one transaction. No other path can record `voice` as the way a decision
  was made.
- A check refuses any text from a mail in a transcript or a result; only a marker may stand there.
- A call's cost is one `usage_ledger` row with the meter `voice`.
- "Stop everything" ends open calls through a trigger. The owner can delete an ended call; its cost stays.

### 9.25 People and access

ADR-0032. One owner as before (`profiles.role = 'admin'`), and other people beside. In an install where nobody was let in, no query answers differently.

| Object | What it is |
| --- | --- |
| `profiles` with `role = 'member'`, `name`, `closed_at` | A person the owner let in. `closed_at` ends every right from the next query on, in open sessions too. The row stays, so history keeps its author |
| `agents.profile_id` | The person behind a `human` agent, so tasks can be assigned to them |
| `teams`, `team_members` | Departments |
| `access_grants` | For one person or one department, on one project or on all (`project_id` null): `lead`, and a level (`none`, `read`, `write`) for each of `work`, `docs`, `clients` and `money` |
| `tasks.created_by`, `tasks.edited_by`, `project_notes.author_profile_id` | Who made it, and whose words a task carries until the owner accepts them |

- **The rule** is one function, `member_projects(person, part, level)`. Grants add up and the strongest wins. The policies call it through `my_projects()`, `my_tasks()`,
  `my_contacts()` and `my_organizations()`, which answer for whoever is signed in.
- **Which table belongs to which part**, and what `write` allows on it, is written once, as JSON, in `supabase/tests/160-access-matrix.test.sql`. A table that is in no
  list fails that test, so a new table is a decision. The demo's store is tested against the same text.
- **Inside a row**, the trigger `member_write_guard` lists per table the columns a person may set; everything else is filled in or refused (`42501 not_yours_to_set`).
  `member_task_guard` adds what depends on other rows: a task that an agent holds is read-only, only the owner gives work to an agent, and a task is assigned only
  to somebody who can open it.
- **History** is written by functions, never by the person: `person_task_event()` names them as `person:<profile id>`.

### 9.26 Money

| Table | What it holds |
| --- | --- |
| `project_money` | One row per project: the currency, the agreed value and a note |
| `project_money_lines` | Income and cost: planned, invoiced or paid, with a label, an amount and dates |

- `project_notes.is_money` and `reports.is_money` file a text under Money: the Money right opens it, Documents does not.
- The service role has no right on the money tables. Server code reads them in the session of whoever asks.
- The assistant reads money only after the owner switches it on, and then with the rights of the person it is answering (`atlas_money_read()`). MCP, mandate keys, the
  briefing and share links never carry it. `audit_log` records who changed what, never an amount.

### 9.27 People come and go

| Function | Caller | Does |
| --- | --- | --- |
| `person_admit(profile_id, name)` | the owner | Makes the account a `member` with a name and a `human` agent. Gives no access by itself |
| `person_close(profile_id, tasks_to?)` | the owner | Sets `closed_at`, removes grants and departments, passes each open task to `tasks_to` where that person can open the project and to nobody otherwise. Deletes no person |

The account itself is made and blocked by the app at the auth server, with sign-up closed. An address that is let in again as another person gets a new account; the
earlier one gives the address up and keeps its name on what it wrote.

### 9.28 People at work

- `may_write_task(task)` says whether the caller may change a task and its files. The server asks it in the caller's session before it signs, stores or deletes a file with
  the service key.
- `person_new_contact(...)` makes a card, its addresses and its place in a project with the caller's own rights, or nothing.
- What an agent reads about a task has `colleague_text`: true while `tasks.edited_by` is set.
- Which server actions other people may call is listed in `src/test/open-actions.ts`, and which files use the service key and why in
  `src/lib/people/server-paths.test.ts`. Anything not listed fails there.

### 9.29 After the security review

- No column in `public` keeps planner samples (`set statistics 0`), and neither does an expression that an index is built on: Postgres makes its row estimates from
  them, and they were made from rows the asker may not read. **A new column, or a new index over an expression, needs the same**, and a test fails without it.
- When a person bins or restores tasks, the trigger `member_task_bin` takes whole branches or nothing and writes the line of history itself.
- The bucket `task-media` takes a list of types without SVG, HTML and XML. The app stores such a file as plain text.
- That an account's address changed is on record in `audit_log`, without the address.

