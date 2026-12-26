# ADR-0005: the assistant is a separate agent; triage runs in the app

Status: accepted, September 2026

**Context.** The owner wants to be interrupted by voice or text only when it matters, on Telegram, with cheap models.
Telegram allows one consumer per bot.

**Decision.** Two parts. The cheap, repeatable part, triage (`critical`, `notify` or `ignore`), runs in the app at
`/api/jarvis/monitor` and is logged in `atlas_decisions`. The conversation is a Hermes profile named **Atlas** that owns its own
Telegram bot. A critical item is handed to it through a signed webhook, and it can act through the Agent API. The app uses
the bot's token only for a plain-text message when Hermes cannot be reached.

**Consequences.** The app works without Atlas. The route keeps the name `jarvis` from the first design; the persona is Atlas.
