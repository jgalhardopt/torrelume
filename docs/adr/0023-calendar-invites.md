# ADR-0023: the calendar sends invitations; it does not connect to Google

Status: accepted, December 2026. Data: docs/01 §9.16. Contracts: docs/02 §4 "Calendar" and §7.

## Context

Events made in the app, by the owner or an agent, should appear in the owner's usual calendar. Writing into it through Google's API needs an
OAuth client and a long-lived token with access to the whole calendar.

## Decision

### D1. Invitations over SMTP

Each event is a row in `calendar_events` and is mailed as a standard invitation (iTIP, RFC 5546): `REQUEST` on creation and on each
change, `CANCEL` when it is cancelled. The calendar app that receives it does the rest. No account is connected.

### D2. One way

The app is the source of truth for its own events. It never reads the other calendar, and an answer to the invitation is ignored.

### D3. Its own mail settings

`CALENDAR_SMTP_*`, `CALENDAR_FROM` (also the organizer) and `CALENDAR_INVITE_TO`. If any is missing, the event is still saved and its
`invite_status` says `failed` with the name of what is missing.

### D4. Reminders come from the app

Calendar apps ignore the alarm inside an invitation they receive. So the app sends its own reminder on Telegram when `remind_at` falls due, once.
Moving the event moves the reminder by the same amount.

### D5. An agent may create, change and cancel without asking

A cancelled event is a status, never a deleted row, so a mistake stays visible.

### D6. Time rules

- Timed events keep the zone they were made in. The invitation describes the zone when it can, and otherwise uses UTC.
- All-day events store local midnight of the first and of the last day, inclusive. The invitation gets the exclusive end date the
  standard wants.
- The sequence number goes up by one with every change that is mailed, and only then.

### D7. Two capabilities

`calendar.read` and `calendar.write` for mandate keys, in no template. Global keys use `agent:read` and `agent:act` on the Agent API. Reading
means the whole agenda; writing is limited to events linked to the mandate's projects, or to none.

### D8. Four routes and four tools

Added to the Agent API and to MCP with the same shapes. An event made by an agent carries its slug.

### D10. MCP calls that send mail

A database function cannot send mail, so the calendar tools do in the route what the other tools do in SQL: check the capability, write one audit
row, and fail if that row cannot be written.

## Amendment

- The briefing carries `agenda_today`. `null` means it could not be read, which is not an empty day.
- An event linked only to an archived or deleted task counts as unlinked.
