# Hermes Agent bridge

[Hermes Agent](https://github.com/NousResearch/hermes-agent) is a separate open-source agent runtime with a
Kanban board, webhooks and chat gateways. With it, Torrelume can:

- **delegate** a task to an AI worker: the task becomes a card on a Hermes Kanban board, and the worker reports
  back through the [`torrelume` skill](../skills/torrelume/);
- **answer** a blocked worker: when you decide its approval request, the card gets your answer and is unblocked;
- **page you**: a critical task becomes one turn of an assistant profile ("Atlas"), which can send you a
  Telegram message;
- **chat** with that assistant on the app's Atlas page.

None of this is required. Without Hermes the app hides nothing, but "Delegate" reports that it is not
configured, and the Atlas page says that it is offline.

These files were written against Hermes 0.21 to 0.23. Check command names with `hermes <command> --help` on other
versions.

| File | What it is |
| --- | --- |
| `torrelume_kanban.py` | The webhook script behind the route `torrelume-kanban`: `create`, `unblock`, `comment`, `cancel`. No model call |
| `torrelume-kanban-sync.sh` | A five-minute back-stop that copies Kanban status to Torrelume, so a dead worker does not look alive |

## 1. Keys

In Torrelume, open **Settings → API keys** and create:

| Name | Scopes | Used by |
| --- | --- | --- |
| `atlas` | `ingest`, `agent:read`, `agent:act` | the assistant profile and the bridge script |
| `hermes:<profile>` | `ingest`, `agent:read` | each worker profile |
| `kanban-sync` | `ingest`, `tasks:any` | the back-stop, which updates tasks of every worker |

**The names matter.** The app knows which tasks a worker may change by its key's name: `hermes:` and then the worker's profile, or
the slug of its agent. With another name, its reports are refused (`not_task_owner`). The assistant's key is called `atlas`.

Add `approvals:decide` to the assistant's key only if you want to answer approval requests by talking to it. Without that scope
it can tell you about them, and you decide in the app. With it, an instruction hidden in a task or a mail has one step fewer
between it and a decision.

These are global keys: they see every project. Give anybody else's agent a mandate key instead
([docs/mcp.md](../../docs/mcp.md)). Create the two webhook secrets with `openssl rand -hex 32`.

## 2. The assistant profile

```bash
hermes profile create atlas
hermes kanban boards create torrelume
```

The profile's `.env` (mode 600):

```ini
TORRELUME_API_URL=https://torrelume.example.com
TORRELUME_BASE_URL=https://torrelume.example.com
TORRELUME_API_KEY=gsk_…
TORRELUME_TIMEZONE=Europe/London
TELEGRAM_BOT_TOKEN=…
TELEGRAM_ALLOWED_USERS=<your own numeric Telegram id>
```

`TELEGRAM_ALLOWED_USERS` decides who can give the assistant orders. Set it to your id and nobody else's.

The parts of its `config.yaml` that matter here:

```yaml
platforms:
  webhook:
    enabled: true
    extra:
      port: 8644
      script_timeout_seconds: 45
kanban:
  dispatch_in_gateway: false   # the assistant watches the board; the worker profiles do the work
```

Copy [`../skills/torrelume/`](../skills/torrelume/) into the skills folder of the assistant and of every worker
profile, and put its `torrelume` wrapper on their `PATH`.

## 3. The webhook routes

Copy `torrelume_kanban.py` into the profile's `scripts/` folder, then:

```bash
hermes -p atlas webhook subscribe torrelume-kanban \
  --script torrelume_kanban.py --secret "$HERMES_WEBHOOK_SECRET_KANBAN"

hermes -p atlas webhook subscribe atlas-alert \
  --prompt "$(cat atlas-alert.prompt.md)" --skills torrelume \
  --deliver telegram --deliver-chat-id "<your Telegram id>" \
  --secret "$HERMES_WEBHOOK_SECRET_ALERT"
```

[`atlas-alert.prompt.md`](atlas-alert.prompt.md) is an example prompt. Every request is signed with HMAC-SHA256 over
the timestamp and the raw body, and Hermes refuses a timestamp more than five minutes off.

In the app's environment:

```ini
HERMES_WEBHOOK_BASE_URL=https://hermes.example.com
HERMES_WEBHOOK_SECRET_KANBAN=…
HERMES_WEBHOOK_SECRET_ALERT=…
```

If the app and Hermes are on different machines, put TLS in front of port 8644 or keep both on a private
network. The delegation payload contains the task and the project's context.

## 4. Test it

```bash
echo '{"action":"create","task_id":"11111111-2222-4333-8444-555555555555","title":"Test",
"callback":{"ingest_url":"https://torrelume.example.com/api/webhooks/ingest"}}' \
  | ./torrelume_kanban.py --dry-run
```

It prints the Hermes command and the API call it would make, and touches nothing.

## 5. The back-stop (optional)

`torrelume-kanban-sync.sh` runs from cron on the machine that can reach the Hermes command line. The top of the file
has the install steps and every variable.

## The chat page

The Atlas page talks to the Hermes API server of the same profile. Set `ATLAS_API_URL` and `ATLAS_API_KEY`
in the app ([docs/integrations.md](../../docs/integrations.md)). That server gives access to an agent with a
terminal: keep it on a private network, never on the internet.
