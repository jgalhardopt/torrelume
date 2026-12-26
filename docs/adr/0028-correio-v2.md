# ADR-0028: mail, second part

Status: accepted, December 2026. Data: docs/01 §9.19 to §9.22. Contracts: docs/02 §9.

## Decision

### D1. A formatted editor with a plain-text twin

Bold, lists, quotes, links and a few fonts and sizes that every mail program shows. The server sanitizes the HTML with an outgoing allow-list and writes the
plain-text version itself.

### D2. One signature per account

Sanitized the same way, stored on the account and added by the server.

### D3. Drafts live in the mailbox

A draft is a full message in the account's own Drafts folder, so it is there on the phone too. The app stores nothing. Each save adds the new version before it
removes the old one: a failure leaves two copies, never none.

### D4. Scheduled sending is an outbox

The message is built at once and stored, and a job that runs every minute sends what is due. Claiming a row and changing its state is one
statement, so nothing is sent twice. More than 24 hours late, a message is held and the owner is told.

### D5. Tags belong to the app

They are keyed by message id, with headers only, and never written to the mail server. They look the same for every account.

### D6. Rules

When the sender, recipients or subject contain some text, or there is an attachment: tag, mark as read, move, or link to a project. **Rules never forward,
reply or delete.** They run when Mail opens and every five minutes, and see only mail that arrived after them.

### D7. Access

Admin only, as everywhere. The two jobs log counts, never addresses or subjects. The outbox bucket has no policy at all: only the service role reads
it.

## Amendments

### A1. Signature and quote stay outside the editor

They are shown under it and added by the server, so a stranger's text never enters the editor as HTML.

### A2. Only marked drafts are replaced

A draft written in another program is left alone beside the app's copy until you send or discard.

### A3. A sender name per account

### A4. Rules as built

A move needs one chosen account, because folders belong to accounts. Every action is safe to repeat.

### A5. Scheduled sending as built

The date header is set to the moment the message leaves. A send that was interrupted is marked as failed and never repeated by itself, because the server may
have accepted it. Hidden recipients stay in the row, never in the message.

### A6. Mail and projects

A rule may link a message to a project (ADR-0027 A2). Deleting a tag or a project that is a rule's only action turns the rule off instead of
failing.

### A7. No promise when nothing sends (December 2026)

The app has no scheduler of its own. The outbox and reminder jobs note when they were last called, in `cron_heartbeats`. If the outbox job was never
called, or not in the last 10 minutes, or `CRON_SECRET` is missing or too short, a scheduled send is refused with `422` and `details.reason: "no_runner"`, and nothing is stored.
`withoutRunner: true` schedules anyway; the composer sends it only after it has shown the warning. If the table cannot be read, the job counts as running. For
reminders the event form only warns.
