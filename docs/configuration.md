# Configuration

Settings are environment variables. `.env.example` lists them all.

- Most are read when the app starts: change one, then restart.
- **Names that start with `NEXT_PUBLIC_` are written into the app when it is built.** After a change, build again (`docker compose up -d --build`). They end up in the browser, so they must never hold a secret.

If you use the setup command from [self-hosting.md](self-hosting.md), it writes the required ones for you.

## Required

| Variable | What it is |
| --- | --- |
| `NEXT_PUBLIC_SITE_URL` | The address of your install, for example `https://torrelume.example.com`. Links, invitations and origin checks use it |
| `NEXT_PUBLIC_SUPABASE_URL` | The address of the Supabase API, as the browser reaches it |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Supabase's publishable (or `anon`) key |
| `SUPABASE_SERVICE_ROLE_KEY` | **Secret.** Opens the whole database |
| `ADMIN_EMAIL` | The one address that can sign in |
| `SHARE_TOKEN_PEPPER` | **Secret.** Mixed into the hash of share links. Changing it breaks every existing link |
| `CRON_SECRET` | **Secret**, at least 16 characters. Whatever calls the scheduled routes sends it |

Create secrets with `openssl rand -hex 32`.

## Your install

| Variable | Default | What it does |
| --- | --- | --- |
| `APP_NAME` | `Torrelume` | The name in the interface |
| `OWNER_NAME` | "the owner" | How the interface and the agents refer to you |
| `APP_LOCALE` | `en` | `en` or `pt` |
| `APP_TIMEZONE` | `UTC` | An IANA name such as `Europe/Berlin`. Days, reminders, digests and quiet hours follow it |
| `DEFAULT_PHONE_COUNTRY` | empty | The calling code of phone numbers written without one, such as `44`. Empty: a number with a code and one without count as two |
| `NEXT_PUBLIC_LOGO_URL` | empty | Your own logo: a file under `public/`, such as `/brand/logo.png` |

You can change all of these later. They change what is shown and when, not your data.

## Network

| Variable | Default | What it does |
| --- | --- | --- |
| `SUPABASE_INTERNAL_URL` | empty | The address the app itself uses for Supabase when it cannot reach the public one, for example inside Docker |
| `TRUSTED_PROXY_HOPS` | `1` | How many proxies you run in front of the app. The caller's address for rate limits comes from there |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn` or `error`. Logs are JSON lines, without keys |
| `NEXT_PUBLIC_FLAG_REALTIME` | on | `0` turns live updates off |

**Do not expose the app's port without a proxy.** Without one, a caller can write its own address into the header that the limits rely on.

## Sign-in

| Variable | Default | What it does |
| --- | --- | --- |
| `LOGIN_CODE_LENGTH` | `6` | How many digits the sign-in codes have. It must match the auth server; the Docker stack and the setup command set both to 8. With fewer than 8, a stranger who knows your address can keep you from signing in with a mailed code, and you need `npm run admin:code` |
| `LOGIN_PREFILL_EMAIL` | off | `1` fills in your address on the sign-in page. Only for a private network: it tells every visitor who the owner is |
| `LOGIN_MAIL_HOST` | empty | `none` says that this install sends no mail, so the page asks for a code you already have |

The mail with the code is sent by Supabase Auth, with its own mail settings.

## Triage and alerts (optional)

Without a model key, urgent tasks are listed in the next briefing and nobody is paged.

| Variable | Default | What it does |
| --- | --- | --- |
| `SUPABASE_WEBHOOK_SECRET` | | **Secret.** The database sends it when it reports an urgent task. The setup stores the same value in the database |
| `DEEPSEEK_API_KEY`, `GEMINI_API_KEY`, `OPENROUTER_API_KEY`, `QWEN_API_KEY` | | **Secrets.** One is enough. You choose provider and model in Settings |
| `QWEN_BASE_URL` | by key type | Another Qwen address |
| `ATLAS_LLM_PROVIDER`, `GEMINI_MODEL`, `DEEPSEEK_MODEL`, `QWEN_MODEL` | | Used only until you save a choice in Settings |
| `ATLAS_QUIET_HOURS` | `23:00-08:00` | When only the most critical alerts pass |
| `ATLAS_TRIAGE_DAILY_LIMIT` | `200` | Model calls for triage per day |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_ADMIN_CHAT_ID` | | The bot that sends you alerts and reminders, and your own Telegram id |
| `ATLAS_ALERT_CHANNEL` | `telegram` | `hermes` hands critical alerts to the assistant instead of sending a plain message |

## Delegation and the assistant (optional)

| Variable | What it does |
| --- | --- |
| `HERMES_WEBHOOK_BASE_URL` | The address of your Hermes webhooks |
| `HERMES_WEBHOOK_SECRET_KANBAN`, `HERMES_WEBHOOK_SECRET_ALERT` | **Secrets** that sign the two routes |
| `NEXT_PUBLIC_KANBAN_TASK_URL` | Where one of its tasks can be seen, for example `https://kanban.example.com/tasks/`. Empty: no link |
| `ATLAS_API_URL`, `ATLAS_API_KEY` | The Hermes API server behind the Atlas page. The key is a **secret** |
| `ATLAS_CHAT_TIMEOUT_MS` | How long one turn may take. Default 300000 |
| `ATLAS_SESSION_KEY` | A name for the assistant's memory, if you want one |

## Voice calls (optional)

| Variable | Default | What it does |
| --- | --- | --- |
| `GEMINI_VOICE_API_KEY` | | **Secret.** Without it there is no "Call" button |
| `ATLAS_CALL_MAX_MINUTES` | `30` | Per call |
| `ATLAS_CALL_DAY_MINUTES` | `120` | Per day |
| `ATLAS_CALL_MONTH_EUR` | `30` | Per month, in euros. Set a budget at Google as well |
| `ATLAS_CALL_DECISIONS_REQUIRE_TAP` | on | `false` lets a spoken "yes" decide an approval |
| `ATLAS_CALL_VOCABULARY` | | Names the speech recognition should know, separated by commas |
| `ATLAS_CALL_VOICE` | by language | A Gemini voice |

## Calendar invitations (optional)

All six are needed. Without them events are saved, and the invitation shows as failed.

| Variable | What it does |
| --- | --- |
| `CALENDAR_SMTP_HOST`, `CALENDAR_SMTP_PORT` | Your mail server. 465 means TLS from the start; any other port must offer STARTTLS |
| `CALENDAR_SMTP_USER`, `CALENDAR_SMTP_PASS` | The account. The password is a **secret** |
| `CALENDAR_FROM` | The sender, who is also the organizer: `"Calendar <calendar@example.com>"` |
| `CALENDAR_INVITE_TO` | Your own address, where the invitations go |
| `CALENDAR_UID_DOMAIN` | Optional. The domain in the invitations' ids; your site's host by default |

## Mail (optional)

Accounts and passwords are added in the app, not here.

| Variable | What it does |
| --- | --- |
| `MAIL_PRIVATE_HOSTS` | Names of mail servers on your own network, separated by commas. Every other private address is refused |
| `TORRELUME_BOT_TOKEN` | **Secret.** A second Telegram bot, only for the buttons that let the assistant read mail. Never the assistant's own bot ([ADR-0026](adr/0026-agent-mail-access.md)) |

## Model gateway and Sentinel (optional)

| Variable | What it does |
| --- | --- |
| `LLM_ADMIN_URL`, `LLM_ADMIN_USER`, `LLM_ADMIN_PASSWORD` | The admin API of a [Bifrost](https://github.com/maximhq/bifrost) gateway. The password is a **secret** |
| `SENTINEL_HEALTH_CHECK` | `on` adds the Sentinel's heartbeat to `/api/health` |
| `SENTINEL_KILL_COMMAND`, `SENTINEL_LOGS_HINT` | Text shown on the Sentinel page: the command that stops containers on your server, and where its logs are |

## Error alerts (optional)

| Variable | What it does |
| --- | --- |
| `N8N_ERROR_WEBHOOK_URL` | Where error log lines are sent, for example the [n8n workflow](../integrations/n8n/README.md). Any receiver that takes a JSON `POST` works |
| `N8N_ERROR_WEBHOOK_SECRET` | **Secret.** Sent as `X-Torrelume-Log-Secret` |

## Build, setup and development

| Variable | What it does |
| --- | --- |
| `SUPABASE_DB_URL`, `SUPABASE_ACCESS_TOKEN` | **Secrets**, for the setup command only: the database address with its password, and an access token for a hosted project. The app does not read them |
| `NEXT_PUBLIC_BUILD_ID` | Set by the image build. Open tabs offer to reload when it changes |
| `NEXT_OUTPUT_STANDALONE` | `1` builds the small server that the image runs |
| `NEXT_PUBLIC_DEMO_MODE` | `1` builds the demo. Never set it on an install with real data, see [demo.md](demo.md) |
| `DEV_GALLERY` | `1` shows `/dev/components` in a production build |
