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

- A request with the agent's own options can still be approved without choosing one through the API or by voice. On screen
  it cannot.
- The database stores a few texts in Portuguese (the reason of "Stop everything", the mail digest) whatever the language.
- Mandates paid by API need a price list in `gateway_priced_models`. The repository has no loader for it yet.
- A project on supabase.com has not been tried end to end by the maintainer.

## Later

- Recurring checks (code, security, accessibility, links) whose findings become tasks.
- Agent sessions inside the app: the plan, the changes and the permission questions, next to the project.
- Reading calendar invitations back, not only sending them.
- A light theme, if it can carry the same meaning as the dark one.

## Not planned

- **Teams, roles and accounts for several people.** The app has one owner. Other people get share links.
- **A hosted service or a paid edition.**
- **Agents that send mail.** They may read inside a window you open and leave a draft. Sending stays yours.
- **A mobile app.** The web app installs on a phone and works there.
