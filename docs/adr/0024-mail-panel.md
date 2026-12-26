# ADR-0024: a mail panel over IMAP and SMTP

Status: accepted, December 2026. Data: docs/01 §9.15. Contracts: docs/02 §9.

## Context

Mail becomes tasks, so it belongs next to them. That means storing passwords for systems the app does not own, and showing HTML written by
strangers.

## Decision

### D1. IMAP and SMTP, one connection per request

- TLS always: implicit, or STARTTLS required. Plain text is not offered. Ports come from a short list.
- **The mail host is untrusted input.** Someone types it, so each connection first resolves the name and refuses private, loopback, link-local and
  similar addresses, then connects to the address it checked. A second DNS answer cannot move it.
- The browser gets an error code with a fixed message, never the server's own text.
- A copy goes to the Sent folder, unless the provider files it itself.

### D2. Passwords in the database's vault

The password is a Supabase Vault secret, never a column. Two functions read and write it, for the service role only. Changing the server or the
user name **deletes the stored password**, so nobody can point an account at another server and receive it. The browser only learns whether
a password is set.

### D3. A stranger's HTML

- **D3.1 Sanitized on the server** with an allow-list of text and layout tags. No scripts, styles, frames, forms or event attributes.
- **D3.2 Remote images are held back.** They tell the sender that you opened the mail. Inline images are resolved from the message.
- **D3.3 Shown in a sandboxed frame** (`srcdoc`), without scripts and without the app's origin.
- **D3.4 The content security policy did not change.** The frame inherits the page's policy, which blocks remote images a second time.
- **D3.5 "Show images" fetches on the server** and puts the images in the page as data. Each address must be public, each redirect is checked again, the
  type is read from the bytes, and size and time are capped. SVG never counts as an image.

### D4. Two routes with the admin session

Sending goes through `POST /api/mail/send`, because Server Actions cap the body at 1 MB. Attachments come from `GET /api/mail/attachment`, always as a download.
Both check the session, the sign-in mark and, for writes, the origin themselves.

A task made from an e-mail says in its first line that what follows is external content, and holds the text in a fence the mail cannot
close. An agent may read that task later.

## Consequences

Each action costs an IMAP sign-in, about a second. Whoever steals the service-role key can also read the mail passwords; that key opens
everything already. Gmail needs an app password.
