# Security

## Report a problem

Please report it privately: **Security → Report a vulnerability** on this repository, or [this form](../../security/advisories/new). Do not open an issue, and do not test on an install that is not yours.

Say what you did, what happened and what an attacker gains. A short script helps. One person reads these reports, in his own time, and they come before everything else. You will get an answer, a fix or a reason why not, and credit in the release notes if you want it. There is no bounty.

## Versions

Only the latest release gets fixes. Before 1.0 there are no older branches.

## How it is meant to be safe

| Who | Can do | Because |
| --- | --- | --- |
| A stranger | See the sign-in page | Only the owner and the people the owner let in can sign in, each with a code by e-mail. The page answers the same for every address. Attempts are limited. The database gives the anonymous role nothing |
| A person you let in | Read or change the parts of the projects you gave them: work, documents, clients, money, each one closed, read or write | The database decides every row for whoever is signed in, and lists the columns they may set. They see nothing until you give access, and nothing from the moment you end it. Mail, the assistant, agents, keys and settings are not theirs. With Work on a project they can read what an agent asked about one of its tasks and what was answered; only the owner answers |
| A guest with a link | See one project's open tasks or a list, and what the link allows | An unguessable token, stored as a hash, with an end date. No database session |
| An agent with a mandate key | Use the tools of its mandate, in its projects | Checked inside the database on every call, and written to an append-only log. It can ask for approval, never give it |
| A script with a global key | What its scopes say, **in every project** | Keys are stored as hashes. Deciding approvals is a separate scope, and never works on a request the same key made |
| The assistant | Read mail in a window you open, leave a draft | The database checks the window. There is no way to send |

Secrets stay on the server. Mail passwords and webhook secrets are in the database's vault. Every body is limited in size and checked. HTML from mail is sanitized and shown in a frame without scripts. Hosts that a user types, and images in mail, may not lead into your private network.

## What it does not protect against

These are known and accepted for now. Decide whether they fit you.

- **Prompt injection.** An agent can be misled by what it reads: a task, a mail, a web page. The app limits what a misled agent can reach. It cannot stop it from being misled. Give each agent a mandate with few projects, and keep `approvals:decide` off.
- **`agent:act` can start a worker.** A key with this scope can hand any task to one of your agents, with free text as the instructions. If that agent's worker runs code, the holder of the key decides what it is told to run. Give the scope only to programs you would let use a terminal on the worker's machine.
- **The assistant's own power.** Atlas runs on Hermes, outside this app, often with a terminal. The app does not sandbox it.
- **What leaves your server.** Model providers, Telegram and Google see what you send them through the features you switch on: task titles, mail text in a window, your voice in a call.
- **A stolen browser session.** Live updates need session cookies that scripts can read, and the content security policy allows inline scripts, so a script injection could take over the session. The seven-day sign-in mark is a timestamp and does not stop someone who has the cookies. There is no second factor yet.
- **Your mailbox.** Whoever reads your mail can sign in.
- **The service-role key and the server.** Whoever has either has everything, mail passwords included.
- **A share link in the wrong hands.** The link is the credential. Revoke it when it is no longer needed.
- **The database's webhook** proves itself with a shared secret and not with a signature. Keep that path on a private network or behind TLS.
- **Limits live in memory.** They start again when the app restarts, and they need a proxy in front that sets `X-Forwarded-For` correctly.
- **Deleted is not erased.** Deleted tasks and the audit log stay in the database.

## With other people in the app

New in this release. Two people signed in at once were tested in a browser on the Docker stack, and four reviewers who had not built it looked for ways round, one of them with a colleague's own token. That is not an independent audit.

- **The owner reads everything**, and so does whoever runs the server or holds the service-role key.
- **Money protects what is filed under Money.** An amount that somebody types into a task, a note or a conversation is read by everybody who reads that text.
- **A colleague can mislead your agents.** A task whose words a colleague wrote is marked for the agent, and is not handed to a worker until you accept the text. A project's context and goals, which a project lead may edit, carry no such mark.
- **A colleague can copy what they may see**, and a link to a file works for up to an hour after their access ended.
- **Their mailbox is their key.** There is no second factor.
- **A stranger who knows their addresses** can ask for codes in their names until the hour's share for people other than the owner is used up. They then wait for a code; nobody gets in, and the owner's codes are not affected.
- **Small things they can learn.** That an organization's name or a contact's address is already taken, also for one they cannot see. Ids of rows that were deleted in projects they cannot open, and nothing else about them. Two columns that no screen shows: a task's `metadata`, and the hash of the link a guest's note came through.
- **On a project at supabase.com**, where the app has no gateway of its own: roughly how many rows a table has; in an install from before this release, also what Postgres remembered about some thirty columns (ids, dates, states and a project's phase note; no names, titles, notes or amounts); and a person can give their own account a password or another address. The Docker stack refuses all three. This combination, and letting an address in again as another person there, have not been tried.
- **An address that comes back.** The app asks whether it is the same person. If not, the earlier account keeps its name on what it wrote and can never be opened again.

## Before you put it on the internet

1. Use HTTPS, and never publish the app's own port. Set `TRUSTED_PROXY_HOPS` to the number of proxies in front.
2. Close sign-up in Supabase Auth. The setup command does this, or tells you to.
3. Do not set `LOGIN_PREFILL_EMAIL`.
4. Use long random values for every secret, and back up the database.
5. Set a spending limit at every model provider. The app's own limits are the second fence, not the first.
6. If only you use it, a private network such as a VPN is safer than any of the above.
7. Before you let anybody else in: sign-in codes need 8 digits (the Docker stack has them; the People page says so when they are shorter), and a gateway that is not the stack's own has to close what `docker/Caddyfile` closes.

## The supply chain

CI runs with a read-only token on GitHub-hosted runners, with actions pinned to commits and a secret scan. The published demo image carries a build record that you can check:

```bash
gh attestation verify oci://ghcr.io/<owner>/<repository>-demo:<version> --repo <owner>/<repository>
```
