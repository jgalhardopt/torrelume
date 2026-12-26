# ADR-0026: an agent reads mail only in a window you open

Status: accepted, December 2026. Data: docs/01 §9.17 and §9.23. Contracts: docs/02 §4 "Mail" and "Drafts", §9.6 to §9.8.

## Context

The owner wants to ask the assistant "did they answer?". Three facts shape the answer:

1. **An agent cannot be trusted to restrain itself.** "Only read when asked" in a prompt is a request to a model. A hostile e-mail can make it
   ask anyway. The gate must sit where the agent has no say.
2. **The assistant may be able to decide approvals.** If a mail window were an ordinary approval, it could approve its own request.
3. **What an agent reads leaves the app.** It goes to the model's provider and into the agent's history. Reading less is the real protection.

## Decision

### D1. Only the assistant, never by template

Two permissions, `mail:read` and `mail:draft`. Only one key may hold them, and the database checks that on every call. **There is no permission to
send.** Holding `mail:read` reads nothing by itself; it only makes the key eligible for a window. The owner also chooses which accounts may
ever be opened.

### D2. A window with an end

A call is allowed only while an open, unexpired window covers that key and that account.

- **D2.1** The assistant asks, with the accounts, the scope and a reason. That records a pending request and opens nothing.
- **D2.2** The app, not the assistant, tells the owner.
- **D2.3 The owner decides** in the app, with a signed-in session and a fresh sign-in mark, or with one tap in Telegram (D10). The Agent API's approve route
  refuses mail requests.
- **D2.4 The owner can also open a window first**, from the Mail page.

A window closes at its end, when the owner closes it, on "Stop everything", or when the key is suspended or revoked. The default is 30
minutes. **Two hours is the longest.**

### D3. A schedule belongs to the owner, and the app runs it

A digest of new mail can run at set times. The app reads the mail itself and gives the assistant **sender, subject, date and account only**. No text ever
goes out this way.

### D4. Two scopes, headers first

`headers`: folder, sender, recipients, subject, date, flags. `content` adds the text, as plain text, capped, inside a fence that marks it as
untrusted. Attachments are never given to an agent. A request beyond the scope is refused, not trimmed.

### D5. Reading changes nothing

No message is marked as read, moved or flagged. The password never leaves server code. At most 50 messages per call, 20 texts per window and
10 calls a minute.

### D6. Every read is written down

Key, window, account, folder, message ids, allowed or refused. Never the content. The Sentinel page shows the open windows and what was read in them. A mail
call from any other key raises a critical alert. When a window closes, the owner gets one line with the counts.

### D7. Workers never

No worker key and no mandate can read mail or ask for a window. If a worker needs something from an e-mail, the owner makes a task from it.

### D8. What stays

The vault, the mail routes and sending stay as ADR-0024 made them.

### D9. Drafts, never sending

The assistant may save a plain-text reply in the Drafts folder, only to a message whose text it read in the same window, at most ten per window. The
owner reads, edits and sends it.

### D10. One tap, on the app's own bot

The buttons cannot come from the assistant's bot, because then the assistant would be the one reporting "they said yes". The app has a bot of its own.
It polls Telegram, so nothing needs to be open to the internet. The message names the accounts, the scope and the length. Each button carries a
one-use code, stored hashed, that grants exactly what the button says. A tap counts only from the owner's Telegram id.

## Amendments

### A1. The key, not a mandate

The assistant calls the Agent API with a global key, so the permissions are key scopes and not mandate capabilities, and there are no MCP mail tools.

### A2. The read routes

Search uses headers only; searching the text on a headers window would answer questions about the content. A fourth route lists accounts and windows
without reading mail, so the assistant can check without probing.

### A3. The owner's side

Deciding needs the same sign-in as the Mail page. Identical refusals within a minute are folded into one row. The closing line is sent at most once.

### A4. The digest

Each run opens a headers window for itself, marked as `schedule`, that the assistant cannot use. A setting has no scope to choose. The digest includes unread
counts. It is not served after 36 hours, and an account closed to the assistant disappears from it at once.

### A5. Drafts

Only replies. The assistant writes the text; recipients and threading come from the message, unless it names plain addresses. No hidden recipients, HTML or
attachments. The draft carries a header that says an agent wrote it.

### A6. The bot

The position in Telegram's queue is stored in the database, so a restart replays nothing. A decision in the app edits the message, and the
other way round. Whichever comes first wins.

### A7. The assistant's side

The command-line skill asks once, says so and stops. It never polls and never retries. A refusal prints the next step.

## Not chosen

A standing permission with "only when asked" in the prompt (fact 1). Giving the agent the mailbox password. Letting the agent run the schedule. The ordinary
approval flow (fact 2).
