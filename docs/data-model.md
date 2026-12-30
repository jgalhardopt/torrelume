# Data model

The database in one page. The full reference, table by table, is [01-DATA-MODEL.md](01-DATA-MODEL.md); the truth is in `supabase/migrations/`.

```mermaid
erDiagram
  projects ||--o{ tasks : has
  tasks ||--o{ tasks : "subtasks"
  tasks ||--o{ task_events : "history"
  tasks ||--o{ approvals : "questions"
  tasks ||--o{ task_attachments : has
  projects ||--o{ project_notes : has
  projects ||--o{ reports : has
  projects ||--o{ share_links : "guests"
  projects }o--o{ boards : "grouped by"
  projects }o--o{ tags : "marked with"
  projects }o--o{ contacts : involves
  contacts }o--o{ interactions : "took part in"
  agents ||--o{ mandates : holds
  mandates ||--o{ api_keys : "mints"
  mandates ||--o{ usage_ledger : "spends"
```

| Group | Tables |
| --- | --- |
| Work | `projects`, `project_edges`, `tasks`, `task_events`, `approvals`, `task_attachments`, `project_notes`, `project_links`, `project_repos`, `reports`, `project_phase_history` |
| Canvas | `boards`, `board_projects`, `tags`, `project_tags`, `regions` |
| Access | `profiles`, `teams`, `team_members`, `access_grants`, `api_keys`, `share_links`, `mandates`, `mandate_templates` |
| Money | `project_money`, `project_money_lines` |
| Agents | `agents`, `agent_sessions`, `agent_receipts`, `usage_ledger`, `audit_log`, `sentinel_events`, `service_heartbeats`, `atlas_decisions` |
| Calendar and people | `calendar_events`, `organizations`, `contacts`, `interactions` and their link tables |
| Mail | `mail_accounts`, `mail_grants`, `mail_grant_uses`, `mail_digests`, `mail_tags`, `mail_rules`, `mail_outbox` |
| Voice | `atlas_calls`, `atlas_call_confirms`, `atlas_call_handoffs` |
| Settings | `app_settings` |

## Four ideas

1. **A task without a project is in the inbox.** The interface calls it Triage.
2. **`is_ai_blocker` means that an agent waits for a person.** It decides color, order and alerts.
3. **History is written, not rewritten.** Task events, the audit log and phase history only grow. Deleting and archiving set a date.
4. **The canvas is a view of the numbers.** `project_stats` counts, and size, color and pulse follow.

## Access

Row level security is on everywhere. The owner may do everything. A person the owner let in reads and writes the rows of the projects, and of the parts of each project, that they were given; a table that is not assigned to a part is the owner's alone ([01 §9.25](01-DATA-MODEL.md#925-people-and-access)). Guests, agents and webhooks have no database session. Server code acts for them after checking their token or key.

Secrets are not in tables: keys and tokens are stored as hashes, mail passwords and webhook secrets in Supabase Vault.

## Changing it

Add a migration, never edit one ([rules](../CONTRIBUTING.md#rules-that-reviews-check)). Then:

```bash
bash supabase/tests/local/run.sh    # applies everything to a throwaway Postgres 17 and runs the pgTAP tests
```
