# ADR-0027: contacts and conversations

Status: accepted, December 2026. Data: docs/01 §9.18 and §9.22. Contract: docs/02 §4 "Contacts and conversations".

## Context

Projects involve people. The app knew nothing about them, could not link an e-mail to a project, and kept calls as loose notes. The need is
one person's: no sales pipeline, no team.

## Decision

### D1. Seven tables, admin only

Organizations and their domains, contacts and their addresses, who belongs to which project, conversations, and who took part. Agents reach them only through
the Agent API with their own scopes.

### D2. One owner per address and per domain

An e-mail address belongs to one person and a domain to one organization, as primary keys. "Who sent this?" must have one answer. Webmail
domains are refused, because they identify nobody.

### D3. Fixed where the meaning is fixed, free where people choose words

The kind, direction and outcome of a conversation are checked. A person's role in a project is free text with suggestions.

### D4. A linked e-mail stores headers only

A conversation of the kind `email` holds the message id, sender, subject and date. Opening it reads the message from the mailbox. The same message links to a
project once.

### D5. The owner's words and the assistant's words are separate

`summary_md` is the owner's. `ai_summary_md` is the assistant's, in four fixed parts: subject, what was said, decisions, next step.

### D6. Conversations outlive their context

Deleting a project, an event or an account leaves the conversation on the person's page. Deleting a person removes their links.

### D7. A proposal is a phase, not a pipeline

`proposal` joined the project phases, between `discovery` and `build`.

## Amendments

### A1. The contacts pages

A next step is open while its task is open, or, without a task, until a newer conversation with that person in that project replaces it. Search
ignores accents and also matches phone digits.

### A2. Links from the calendar and from mail

People on an event are a record of who a meeting was with. **They are never invited by it.** A finished event asks how it went. For mail, the app suggests
projects from who wrote it, first by address, then by the organization's domain.

### A3. What the assistant may do

`contacts:read` and `interactions:write`, only on the assistant's key, and no MCP tools: a project worker has no reason to read phone numbers. The
assistant sends the four parts and the app writes the shape. A follow-up task is proposed, and created when the owner agrees. The briefing
lists due next steps and clients nobody has spoken to for 14 days.

### A4. Import and call transcripts

A Google Contacts or vCard file is read in the browser, and only the rows you tick are sent. A match gains what it lacks; nothing is overwritten and no
address moves between people. A pasted call transcript is summarized by the triage model when you press the button, and is not kept unless you say so.

### A5. The assistant may add and edit people

A third scope, `contacts:write`, that no migration grants. No delete, merge or archive. A known e-mail address is refused; a shared phone needs an
explicit yes. Notes are added below the owner's, with a date. Each write is audited with field names, never values.
