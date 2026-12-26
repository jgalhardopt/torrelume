# ADR-0011: a guest's notes belong to a token, not to a name

Status: accepted, September 2026. Contract: docs/02 §5.1.

**Context.** A share link that allows notes lets each author edit their own. "Their own" was decided by the name the request
carried, so anyone with the link could write under another name and then edit that person's notes.

**Decision.** The first note a visitor writes on a link creates a random 256-bit token, returned as an `HttpOnly` cookie. Only
`sha256(token || pepper)` is stored, on the note. Editing and deleting need the token. Names are for display only. The same rule holds
for an agent that sends `X-Agent-Name`: a script that wants to correct its note keeps the cookie.

**Consequences.** Notes written without a token can be edited by nobody but the owner. Binding notes to the link alone was
rejected, because one link is often given to several people.
