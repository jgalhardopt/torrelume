# Integrations

None of these is required. A feature without its settings stays off and says so. All variables are described in [configuration.md](configuration.md).

| You want | You need |
| --- | --- |
| Agents that read and write tasks | Nothing extra: [MCP](mcp.md), the [Agent API](agent-api.md) or the [webhook](webhooks-and-ingest.md) |
| A message when something urgent happens | [Telegram](#telegram) and a [model key](#triage) |
| To hand a task to an AI worker with one click | [Hermes](#hermes-and-atlas) |
| An assistant to chat with, in the app or on Telegram | [Hermes](#hermes-and-atlas) |
| Spoken conversations with it | [Voice calls](#voice-calls) |
| Events in your usual calendar | [Calendar invitations](#calendar-invitations) |
| Your mail next to your tasks | [Mail](#mail) |
| Budgets per agent | [Model gateway and Sentinel](#model-gateway-and-sentinel) |
| Uptime and error alerts | [n8n](#n8n), or any monitor that can read `/api/health` |

## Telegram

1. Talk to [@BotFather](https://t.me/BotFather), create a bot, and copy its token to `TELEGRAM_BOT_TOKEN`.
2. Send your bot a message, then open `https://api.telegram.org/bot<token>/getUpdates` and copy your numeric id to `TELEGRAM_ADMIN_CHAT_ID`.
3. Restart the app.

You get critical alerts, calendar reminders and notices about scheduled mail. **Messages contain task titles**, and Telegram's servers see them.

If you also run the assistant, give it this same bot and let the app only send with it: Telegram allows one reader per bot. The bot for mail approvals (`TORRELUME_BOT_TOKEN`) must be a different one.

## Triage

When a task becomes urgent, or an agent starts to wait for you, a model reads it once and decides whether to interrupt you. Set one of `DEEPSEEK_API_KEY`, `GEMINI_API_KEY`, `OPENROUTER_API_KEY` or `QWEN_API_KEY`, and choose the model under **Settings → Atlas triage models**, where you can also test it.

The provider receives the task's title and description. Every verdict and its cost is in the decision log on the same page.

## Hermes and Atlas

[Hermes Agent](https://github.com/NousResearch/hermes-agent) is a separate open-source program that runs AI agents. With it you can delegate a task to a worker, and talk to an assistant called **Atlas** on Telegram and on the app's Atlas page.

Set it up with [integrations/hermes](../integrations/hermes/README.md). Then:

| Set | To get |
| --- | --- |
| `HERMES_WEBHOOK_BASE_URL`, `HERMES_WEBHOOK_SECRET_KANBAN` | "Delegate" on a task |
| `ATLAS_API_URL`, `ATLAS_API_KEY` | The Atlas page |
| `HERMES_WEBHOOK_SECRET_ALERT`, `ATLAS_ALERT_CHANNEL=hermes` | Critical alerts told by the assistant instead of a plain message |

**Know what you connect.** The assistant is an agent with tools, often with a terminal, and it acts on what it reads. Keep its API on a private network, give its key only the scopes it needs, and leave `ATLAS_ALERT_CHANNEL` at its default unless you trust everything that can create a task.

## Mail

Add accounts in the app, under **Mail → Accounts**. You need the IMAP and SMTP address, the user name and a password. Gmail and others need an app password.

- Passwords go to Supabase Vault. They never reach the browser.
- A server on your own network must be named in `MAIL_PRIVATE_HOSTS`.
- Rules, scheduled sending and the digest need the [scheduled routes](dev/cron-routes.md).

**An agent reads mail only if you let it.** Under **Atlas and mail** you choose the accounts it may ever ask for. It then has to ask for a window of at most two hours. You decide in the app, or with one tap in Telegram if you set up the second bot. It can leave a draft, and can never send.

## Calendar invitations

The app sends an ordinary e-mail invitation for every event. You accept it in your calendar, and later changes follow by themselves. It does not connect to your calendar account and does not read it. Set the `CALENDAR_*` variables.

If invitations land in spam, set up SPF, DKIM and DMARC for the sender's domain.

## Voice calls

A live conversation with the assistant in the browser, through Google's live API. Set `GEMINI_VOICE_API_KEY`. Google receives your voice and what the assistant needs to answer: today's briefing, project names, and what you ask about.

Anything that changes something is read back to you first and needs a clear yes. Decisions also need a tap. The limits per call, day and month are in [configuration.md](configuration.md#voice-calls-optional). Set a budget at Google too.

## Model gateway and Sentinel

For people whose agents spend money by themselves. A [Bifrost](https://github.com/maximhq/bifrost) gateway stands between your agents and the model providers and refuses calls over a mandate's budget. A watcher that pauses an agent that misbehaves is planned and not part of the stack yet: see the [roadmap](../ROADMAP.md).

The app has the pages, the keys and the job that keeps the gateway in step with the mandates. Running the gateway is up to you; there is no ready-made package for it yet. Without it, mandates from the template **Laptop sessions**, MCP, the audit log and **Stop everything** work; templates paid by API are switched off, and spend stays empty.

## n8n

Three workflows are in [integrations/n8n](../integrations/n8n/README.md): uptime, errors and the archive. `N8N_ERROR_WEBHOOK_URL` can point at any receiver, not only n8n.

## Claude Code

The [Claude Code pack](../integrations/claude-code/README.md) adds the MCP server, session tracking and your plan's limits.
