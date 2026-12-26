# Cron routes

The app has no scheduler of its own. Something outside it (a cron container, systemd timers, n8n)
calls these routes. The app works without them, but what a route does (see "What it does") then never
happens: no reminders, no scheduled mail, no nightly archive.

## The call

- Method: `POST`, no body. Any other method answers 405.
- Header: `X-Cron-Secret: <the value of CRON_SECRET>`, on every route below.
- `CRON_SECRET` must be at least 16 characters (`openssl rand -hex 32`). Unset or shorter, every route
  answers 500 and does nothing. A missing or wrong header answers 401.
- Call the app directly (`http://<app host>:3000`), not through a public proxy.
- Every route is safe to call again and safe to overlap: a run that arrives while another is working
  answers 200 with zeros, or finds nothing left to do.
- Answers are JSON with counts only: no names, subjects or addresses. Treat any status other than 200 as
  a failure, log it, and wait for the next turn; do not retry in a loop.

## The table

| Route | Method | Header | Every | Client timeout | What it does | If its integration is not set up |
| --- | --- | --- | --- | --- | --- | --- |
| `/api/cron/calendar-remind` | POST | `X-Cron-Secret` | 1 minute | 40 s | Sends due calendar reminders to the owner on Telegram | No Telegram: 200, `notConfigured: true`; nothing is looked up or marked as sent |
| `/api/cron/mail-outbox` | POST | `X-Cron-Secret` | 1 minute | 50 s | Sends scheduled mail that is due; holds what is over 24 hours late | No mail account: 200 with zeros. Never called: the app warns before it schedules a message. No Telegram: mail still goes, failures show only in the app |
| `/api/cron/mail-windows` | POST | `X-Cron-Secret` | 1 minute | 50 s | Tells the owner on Telegram what an agent read in each mail window that ended | No Telegram: 200, `notConfigured: true` |
| `/api/cron/atlas-calls` | POST | `X-Cron-Secret` | 1 minute | 50 s | Closes voice calls that never ended, books their cost, delivers late results | No voice calls: 200 with zeros |
| `/api/cron/gateway-reconcile` | POST | `X-Cron-Secret` | 1 minute | 40 s | Makes the LLM gateway's keys follow the mandates (only ever takes access away) | No `LLM_ADMIN_URL`: 200, `gateway: "not_configured"`. Skip this job if you have no gateway |
| `/api/cron/mail-rules` | POST | `X-Cron-Secret` | 5 minutes | 240 s | Applies the mail rules to new inbox messages | No rules or accounts: 200 with zeros |
| `/api/cron/mail-digest` | POST | `X-Cron-Secret` | 5 minutes | 170 s | Runs the scheduled mail digest when one of its times is due | Digest off: 200 with zeros |
| `/api/cron/archive` | POST | `X-Cron-Secret` | once a day | 150 s | Archives tasks finished more than 7 days ago and deletes the files of archived tasks | Always available |
| `/api/internal/torrelume-bot/poll` | POST | `X-Cron-Secret` | in a loop | 80 s | One long poll (25 s) of the app's own Telegram bot: the owner's taps on approval messages | No `TORRELUME_BOT_TOKEN` or `TELEGRAM_ADMIN_CHAT_ID`: 200, `notConfigured: true` at once |

## The bot loop

`/api/internal/torrelume-bot/poll` is not a timer job. Call it again as soon as it answers, one call at a
time, and pick the pause from the answer:

| Answer | Next call |
| --- | --- |
| 200 | at once |
| 200 with `busy: true` | after 2 seconds |
| 200 with `notConfigured: true` | after 60 seconds |
| 200 with `telegramFailed: true`, any other status, or no answer | after 10 seconds |

The position in Telegram's queue is kept in the database, so the loop can restart at any time.

## Times

Intervals do not depend on a time zone. The routes decide what is due from the data: reminders and
scheduled mail are stored as instants, and the digest times are read in the instance's time zone
(`APP_TIMEZONE`). Run the daily archive at any quiet hour.

## Adding a route

Read the secret with `cronSecret()` from `src/lib/cron/secret.ts`, check it before building any client,
answer counts only, and add a row to the table. `src/app/api/cron/auth.test.ts` fails when a route is
missing from the table or accepts a call without the secret.
