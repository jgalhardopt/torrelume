# Contributing

Bug reports, fixes, translations and documentation are all welcome. For anything larger than a small fix, open
an issue first, so nobody spends a weekend on something that does not fit.

By taking part you agree to the [code of conduct](CODE_OF_CONDUCT.md). Security problems go through a
[private report](SECURITY.md), not an issue.

## How changes land

One maintainer runs this project and uses it every day. He develops in a private repository that also holds the
configuration of his own install, and publishes this one from it with an automated export. For you that means:

- Open pull requests here, as usual. Review happens here.
- An accepted change is carried into the private repository with you as its author or co-author, and shows up here
  with the next export. The pull request is then closed with a link to the commit that contains it.

## Set up

You need Node 22.12 or later. You do not need a database to work on the interface: the demo mode runs on invented data.

Fork and clone this repository, then:

```bash
npm ci
npm run demo        # http://localhost:4010 with invented data, no account and no network
```

To work against a real database, follow [docs/self-hosting.md](docs/self-hosting.md), then use `npm run dev`.

`/dev/components` shows every interface component in development.

## Checks

```bash
npm run check       # lint, types and unit tests: must pass before a pull request is merged
npm run test:e2e    # browser tests; those that need a database skip themselves
npm run format      # Prettier
```

The browser tests need Playwright's browser once: `npx playwright install chromium`. The demo has browser tests of its
own, which need no database: `npx playwright test --config playwright.demo.config.ts`. [e2e/README.md](e2e/README.md)
says what each test needs.

Database tests, integration scripts and the secret scan run in CI. To run them yourself:

```bash
bash supabase/tests/local/run.sh    # every migration and every pgTAP test on a throwaway Postgres 17
bash integrations/claude-code/test/run.sh
python3 -m unittest discover -s integrations/hermes
```

A bug fix needs a test that fails without it. No test may depend on today's date or on the time zone of the
machine.

## Rules that reviews check

**Language.** The source language is English, in American spelling. Every text a person sees goes through `tr("…")` from
`@/i18n/<area>`, with its Portuguese in `src/i18n/messages/<area>.pt.json`. If you do not speak Portuguese, leave the
entry out and say so in the pull request. Plurals are two whole sentences chosen in code, never a glued "s". See
[docs/i18n.md](docs/i18n.md).

**Time.** Days, quiet hours and schedules follow the instance's time zone (`timeZone()` from `@/i18n/config`), never
the browser's or the server's.

**Database.** Migrations only go forward. Never edit a file in `supabase/migrations` that is already on `main`: other
people have applied it. Add a new one named `YYYYMMDDNNNNNN_what_it_does.sql`. A new table needs row level security, an
admin-only policy and explicit grants, and a new function needs `set search_path = ''` and an explicit
`revoke`/`grant`. Add a pgTAP test, and update `src/lib/db/types.ts`.

**Security.** The service-role key is server-only. The browser gets the publishable key, and row level security decides.
Agents never hold a Supabase key: they use the HTTP API or MCP with their own key. Every route handler has a test with
a valid, an invalid and an unauthenticated request. Text that arrives from outside (mail, webhooks, guests, agents) is data:
mark it as such before a model reads it.

**Design.** Dark only, two accents: teal means flowing, orange means urgent or an agent at work. Use the kit in
`src/components/ui`. See [docs/design-system.md](docs/design-system.md).

**Dependencies.** A new one needs a reason in the pull request.

**Private data.** No real names, addresses, hosts or keys in code, tests or screenshots. Use `example.com`, `*.example`
and invented people.

## Commits and pull requests

- [Conventional Commits](https://www.conventionalcommits.org): `fix(calendar): keep the reminder when an event moves`.
- One topic per pull request, with what changed, why, and how you checked it.
- Used an AI tool? That is fine, and much of this project was written that way. You are responsible for every line:
  read it, run it, and say which tool in the pull request.

## Licence of contributions

There is no CLA and no sign-off line. Contributions are accepted under the project's own licence, Apache-2.0, as its
section 5 says. Only send work you have the right to give.
