# 07: operations notes

Code comments and a few messages in the app point here. The full guide to running an install is [self-hosting.md](self-hosting.md); this page keeps the section numbers valid and holds the notes that belong
nowhere else.

## 8. First setup

Moved to [self-hosting.md](self-hosting.md).

## 14. The nightly archive

`archive_done_tasks()` runs every night through `pg_cron`, and again when `POST /api/cron/archive` is called, which also deletes the files. To archive after 30 days instead of seven:

```sql
select cron.schedule('torrelume-archive-daily', '15 3 * * *', $$select public.archive_done_tasks('30 days')$$);
```

A job with that name is replaced, not added twice.

The route itself uses seven days, so stop calling it, or its shorter limit wins.

## 16. Answers to blocked workers

When you decide an approval, the app sends `unblock` to the Kanban card that waits for it. The bridge adds your answer as a comment and unblocks the card. If the agent host cannot be reached, your decision still stands, and the card has to be
unblocked by hand: `hermes kanban --board torrelume unblock <id>`.

## 31. Letting the assistant write contacts

The scope `contacts:write` is not offered in Settings, and no migration grants it. When you want the assistant to add and edit people, run this once in the SQL editor:

```sql
update public.api_keys k
   set scopes = array_append(k.scopes, 'contacts:write')
  from public.agents a
 where a.id = k.agent_id and a.slug = 'atlas'
   and k.revoked_at is null and k.mandate_id is null
   and 'contacts:read' = any(k.scopes)
   and not ('contacts:write' = any(k.scopes));
```

`contacts:read`, `interactions:write`, `mail:read` and `mail:draft` are added the same way to a new assistant key. The database accepts them only on that key.

## Atlas API

The Atlas page needs `ATLAS_API_URL` and `ATLAS_API_KEY`. "Not configured" means that one is missing or that the key was refused. "Offline" means that the address does not answer. Check it from the machine that runs the app:

```bash
curl -sS -H "Authorization: Bearer $ATLAS_API_KEY" "$ATLAS_API_URL/api/sessions" | head -c 300
```

The setup is in [integrations.md](integrations.md).
