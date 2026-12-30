# End-to-end tests (Playwright)

The specs run against a built app: `npm run test:e2e` builds and starts one on port 3311, or
`PLAYWRIGHT_BASE_URL` points them at one that is already running (no build). One worker
(`playwright.config.ts`): the auth fixture mints one magic link per test, and a second link for
the same user invalidates the first.

## Tiers and what each needs

| Spec | Needs | Without it |
| --- | --- | --- |
| `smoke.spec.ts` (login page, anonymous redirect, `/api/health`) | nothing | always runs |
| `smoke.spec.ts` (`/dev/components`), `shell`, `admin-flow`, `mobile`, `share` | a Supabase project: `E2E_ADMIN_EMAIL`, `SUPABASE_SERVICE_ROLE_KEY`, `NEXT_PUBLIC_SUPABASE_URL` | skipped by the `adminPage` fixture (`fixtures/auth.ts`) |
| `realtime.spec.ts` | the above **and** `TORRELUME_INGEST_KEY` (below) | skipped with "requires TORRELUME_INGEST_KEY" |
| `people.spec.ts` (two people signed in at once) | a Supabase project as above, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` **and** `E2E_MAIL_URL`: the address of the Mailpit that catches the stack's mail | skipped with "requires E2E_MAIL_URL" |

Two specs have a config of their own, so `npm run test:e2e` leaves them out:

| Spec | Run it with |
| --- | --- |
| `demo.spec.ts` (the demo, with invented data) | `npx playwright test --config playwright.demo.config.ts`; it builds and starts the demo and needs nothing else |
| `stack.spec.ts` (a fresh Docker install) | the last job of the CI workflow; by hand: `npm run setup -- compose`, then `STACK_LINK=… npx playwright test --config playwright.stack.config.ts` |

The CI job "Signed-in browser tests" runs all of them on an empty local stack: `supabase start`,
`npm run setup -- local`, the settings above in the environment, and an ingest key. No spec may
count on data that is already there. The specs also need `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` in
the environment: `smoke.spec.ts` reads from it whether the install is set up.

A machine that has never run Playwright needs its browser once: `npx playwright install chromium`.

Every spec that writes data removes it again in a `finally` (the projects, tasks and links it
made); a test that fails half-way can still leave an "E2E …" project behind, which you delete by
hand.

## The instance they expect

The specs assert the Portuguese texts, so the app under test runs as a Portuguese instance with
every optional part of the shell switched on. The build that `npm run test:e2e` starts gets this
from `playwright.config.ts` (`INSTANCE`); an app you start yourself needs the same settings:

```sh
APP_LOCALE=pt APP_TIMEZONE=Europe/Lisbon APP_NAME="Torrelume" OWNER_NAME=Alex
DEV_GALLERY=1                                            # /dev/components in a production build
ATLAS_API_URL=http://127.0.0.1:9 ATLAS_API_KEY=e2e       # never called: the specs answer in the browser
GEMINI_VOICE_API_KEY=e2e                                 # the same, for the call button
```

## Running against an app that is already up

Point the specs at a throwaway stack with its own database, never at an install in use: they
create and delete projects, tasks and share links.

```sh
export PLAYWRIGHT_BASE_URL=http://127.0.0.1:3300         # the app
export NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:8000    # its Supabase gateway
export SUPABASE_SERVICE_ROLE_KEY=…   # that stack's service-role key
export E2E_ADMIN_EMAIL=…             # that stack's admin user
npx playwright test
```

A gateway with a private certificate authority also needs `NODE_EXTRA_CA_CERTS=/path/to/ca.pem`; the
browser of the specs then accepts that gateway's certificate without checking it.

`people.spec.ts` lets a new person in at every run and removes them again. The app mails other people at
most 18 codes an hour, so it runs about that often on one app; a restart of the app starts the count again.

### `TORRELUME_INGEST_KEY` (realtime.spec.ts)

The realtime spec posts a task through `POST /api/webhooks/ingest`, which takes a real API key
with the **Ingestão** (`ingest`) scope. Mint one on the throwaway stack:

1. Sign in to it as the admin and open **Definições → Chaves de
   API**.
2. Create a key with a recognisable name (for example `e2e-ingest`), tick only **Ingestão**, and
   tick the "Percebi: é uma chave global…" acknowledgement (an ingest key has no mandate).
3. The key's plaintext is shown **once**, in the "Copia agora" box. Copy it into the shell that
   runs the specs, not into a file in the repository:

   ```sh
   export TORRELUME_INGEST_KEY=…   # the plaintext from step 3
   npx playwright test e2e/realtime.spec.ts
   ```

4. Revoke the key afterwards (**Revogar** → **Revogar chave**). API keys cannot be deleted, only
   revoked; the revoked row stays in the list.

The spec creates an unfiled task titled `E2E Realtime Task <timestamp>`, checks that the list
shows it within 2 s without a reload, and deletes it again in its `finally`.
