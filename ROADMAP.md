# Roadmap

What is likely to come next, in rough order. It is a direction, not a promise: there are no dates, and real use
changes the order. Discuss it in [Discussions](../../discussions).

## Next

- Smoother first install: checks that say what is missing, and an upgrade path that is tested in CI.
- The Sentinel watcher: a small service that checks every minute, pauses a mandate that misbehaves and can never grant
  anything. The app already shows its reports; the service is not part of the stack yet.
- A stronger second factor: passkeys or an authenticator app beside the code by e-mail.
- Mandate keys for the assistant and for delegated workers, so global keys are no longer needed.
- More languages. English and Portuguese are complete; [adding one](docs/i18n.md) is a single file per area.

- One app image for everybody: the public addresses read when the app starts, not when it is built.

## Known gaps

- Other people in the app have been tried on the Docker stack only. On a project at supabase.com two things are open that only a
  gateway of your own can close: see [SECURITY.md](SECURITY.md#with-other-people-in-the-app).
- A person you let in works in projects, contacts and the calendar. Mail, the assistant and agents are the owner's, and only the owner
  answers an agent's question.

- A request with the agent's own options can still be approved without choosing one through the API or by voice. On screen
  it cannot.
- The database stores a few texts in Portuguese (the reason of "Stop everything", the mail digest) whatever the language.
- Mandates paid by API need a price list in `gateway_priced_models`. The repository has no loader for it yet.
- A project on supabase.com has not been tried end to end by the maintainer.

## Later

- For the people you let in: a mailbox, a calendar and an assistant of their own; project leads who answer agents' questions and
  hand work to agents; keys made by others; "only the tasks assigned to me"; files stored under Money.

- Recurring checks (code, security, accessibility, links) whose findings become tasks.
- Agent sessions inside the app: the plan, the changes and the permission questions, next to the project.
- Reading calendar invitations back, not only sending them.
- A light theme, if it can carry the same meaning as the dark one.

## Not planned

- **More than one owner, or separate organizations in one install.** One person owns an install and reads everything in it.
- **A hosted service or a paid edition.**
- **Agents that send mail.** They may read inside a window you open and leave a draft. Sending stays yours.
- **A mobile app.** The web app installs on a phone and works there.
