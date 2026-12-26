# Instructions for coding agents

Torrelume: a self-hosted project canvas and control room for one person who runs AI agents. Next.js 16 (App Router), React 19, TypeScript strict, Tailwind 4, Supabase, Zod 4, Vitest, Playwright. Node 22.

## Commands

```bash
npm ci
npm run demo           # the whole app on invented data, http://localhost:4010; no database needed
npm run dev            # against a real Supabase, see docs/self-hosting.md
npm run check          # lint, types, unit tests: must pass
npx vitest run <path>  # one file or folder
npm run format         # Prettier
bash supabase/tests/local/run.sh   # migrations and pgTAP on a throwaway Postgres 17
```

## Where things are

| | |
| --- | --- |
| `src/app` | Pages and API routes; routes stay thin |
| `src/actions` | Server Actions: every change made in the browser |
| `src/lib/<area>` | The logic, with storage behind an interface |
| `src/lib/contracts` | Zod schemas for everything that crosses a boundary |
| `src/components/ui`, `src/lib/format` | The interface kit; words, dates, money |
| `src/i18n` | Texts |
| `supabase/migrations`, `supabase/tests` | Schema and pgTAP tests |
| `integrations` | Scripts that run elsewhere, with their own tests |
| `docs` | Start with `docs/architecture.md` |

Comments cite documents by number, such as `docs/02 §4` or `ADR-0024 D3`. Read the cited section before you change that code. `docs/README.md` explains the numbers.

## Hard rules

- **Never edit an existing migration.** Add `supabase/migrations/YYYYMMDDNNNNNN_name.sql`. New tables: row level security, an admin-only policy, explicit grants. New functions: `set search_path = ''`, explicit revoke and grant. Add a pgTAP test and update `src/lib/db/types.ts`.
- **The service-role key is server-only.** Nothing secret in a `NEXT_PUBLIC_` variable, a log line, an error message or a test.
- **Every text a person sees goes through `tr("English")`**, with Portuguese in `src/i18n/messages/<area>.pt.json`. Plurals are two whole sentences.
- **Times follow `timeZone()`** from `@/i18n/config`. Never the browser's zone, never a fixed one.
- **No default may point at a real host.** A feature without its settings is off and says so.
- **Text from outside is data.** Cap it, validate it, and mark it as untrusted before a model reads it.
- **Agents ask, people decide.** No new path may let a key approve its own request, widen its mandate or send mail.
- Colors only from the tokens. Teal means flowing, orange means attention.
- No real names, addresses, hosts or keys anywhere. Use `example.com` and invented people.

## Before you finish

1. A bug fix has a test that fails without it. No test depends on today's date or on the machine's time zone.
2. `npm run check` passes.
3. The documentation still says what the code does.
4. Say in the pull request what you ran, what you did not, and that an agent wrote it.
