# Perf budget

Checks the docs/00-TECH-SHEET.md §7 budget: Lighthouse performance ≥ 85 on `/` with 30
projects / 300 tasks seeded (`supabase/seed-perf.sql`).

## 1. Load the perf fixture

Against a real Supabase project (run the base seed first if you have not):

```bash
psql "$SUPABASE_DB_URL" -f supabase/seed.sql
psql "$SUPABASE_DB_URL" -f supabase/seed-perf.sql
```

Tear down afterwards so the perf rows don't linger in a real environment:

```bash
psql "$SUPABASE_DB_URL" -c "delete from public.projects where slug like 'perf-project-%';"
```

## 2. Start the app against that project

```bash
npm run build
npx next start --port 3311
```

Make sure `.env.local` (or the shell env) points `NEXT_PUBLIC_SUPABASE_URL` /
`NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` / `ADMIN_EMAIL` at the seeded project, and that the
browser Lighthouse drives already holds a valid admin session cookie for `$PERF_URL` — this
script does not log in (not every environment has a Supabase project,
so login is out of scope here; see `e2e/fixtures/auth.ts` for the
e2e suite's admin session instead).

## 3. Run the budget

```bash
PERF_URL=http://localhost:3311/ npm run perf:budget
```

Optional: `PERF_BUDGET` overrides the pass threshold (default `85`, matching docs/00 §7).

The report lands at `perf-results/lighthouse-<date>.json`. Do not commit it.
