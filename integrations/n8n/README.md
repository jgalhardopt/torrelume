# n8n workflows

Three small workflows for an [n8n](https://n8n.io) server you already run. If you use the scheduled jobs that
come with the self-hosted stack, you only need the two alerts: the archive purge runs there already (see
[docs/self-hosting.md](../../docs/self-hosting.md)).

| File | What it does |
| --- | --- |
| `torrelume-uptime-monitor.workflow.json` | Calls `GET /api/health` every 5 minutes and sends a Telegram message after two failures in a row |
| `torrelume-error-alert.workflow.json` | Receives the app's error log lines on a webhook and sends each new one to Telegram, at most once per 30 minutes |
| `torrelume-archive-purge.workflow.json` | Calls `POST /api/cron/archive` every day at 03:30 UTC and reports a failure |

## Set up

1. Give the n8n process these environment variables:

   | Variable | Value |
   | --- | --- |
   | `TORRELUME_BASE_URL` | Your install, for example `https://torrelume.example.com`, with no slash at the end |
   | `TELEGRAM_BOT_TOKEN` | A bot token from BotFather |
   | `TELEGRAM_CHAT_ID` | The chat that gets the alerts |
   | `TORRELUME_LOG_SECRET` | Error alert only: a random value, the same as the app's `N8N_ERROR_WEBHOOK_SECRET` |

   The workflows read them with `$env`. If your n8n blocks that, set `N8N_BLOCK_ENV_ACCESS_IN_NODE=false`, or
   replace the expressions with n8n credentials and variables.
2. Import a file: **Workflows → Import from File**.
3. Archive purge only: create a **Header Auth** credential named `Torrelume Cron Secret` with the header
   `X-Cron-Secret` and the value of the app's `CRON_SECRET`, and select it on the node
   `POST /api/cron/archive`.
4. Error alert only: copy the workflow's production URL into the app's `N8N_ERROR_WEBHOOK_URL` and restart the
   app.
5. Activate the workflow.

The cron secret opens every scheduled route of your install. It goes only to `TORRELUME_BASE_URL`; check that value
before you activate the purge.

## Test the error alert

```bash
curl -sS -X POST "$N8N_ERROR_WEBHOOK_URL" \
  -H "content-type: application/json" \
  -H "x-torrelume-log-secret: $N8N_ERROR_WEBHOOK_SECRET" \
  -d '{"event":"smoke","message":"hello"}'
```

You get one Telegram message. The same call again within 30 minutes sends nothing, and a wrong secret is
ignored.
