# Host it yourself

Torrelume is one Next.js app and one Supabase (Postgres, sign-in, live updates, files). Choose where Supabase runs:

| Target | Supabase | The app | Good for |
| --- | --- | --- | --- |
| [`compose`](#everything-in-docker) | in Docker, next to the app | in Docker | a server or a computer of your own |
| [`cloud`](#a-supabase-cloud-project) | a project on supabase.com | wherever Node 22 runs | no database to look after |
| [`local`](#development) | the Supabase CLI's local stack | `npm run dev` | working on the code |

One command does the same for all three: it asks for what only you know, generates the secrets, brings the database up to date, creates your account and prints a link to sign in with.

```bash
npm run setup -- compose      # or cloud, or local
```

You can run it again at any time. It never replaces a value, and it skips what is done. `--dry-run` shows what it would do. `--help` lists the options.

> **How well tested is this?** Every change starts the Docker stack on a clean machine with the commands below, signs in, opens every page and checks live updates, file storage, the database's call to the app and the scheduler. The migrations also run on the database of the Supabase CLI. **Not yet tried by us:** a project on supabase.com, a certificate for a real domain, and an upgrade between two released versions. Please report what you find.

## Everything in Docker

You need Docker with Compose 2.24 or newer, and Node 22 for the setup script. Building the app is the heaviest step; 4 GB of memory is a sensible minimum (an estimate).

```bash
# in a clone of this repository
npm run setup -- compose --email you@example.com
```

The script writes `.env`, builds and starts the stack, and prints a link. Open it and you are in. The app is at <http://localhost:3000>, on this machine only.

Without Node, the script runs in a container. It then writes `.env` and leaves the start to you:

```bash
docker run --rm -it -v "$PWD":/app -w /app node:22.24.0-alpine node scripts/setup.mjs compose
docker compose up -d --build
docker compose run --rm setup code        # prints the sign-in link
```

| To | Run |
| --- | --- |
| get a new sign-in link | `npm run admin:code` |
| see what runs | `docker compose ps` |
| read the app's log | `docker compose logs -f app` |
| apply a change in `.env` | `docker compose up -d --build` |
| stop | `docker compose down` (your data stays; `down -v` deletes it) |

### On a domain

If ports 80 and 443 of the domain reach this machine, the stack gets its own certificate:

```bash
npm run setup -- compose --email you@example.com --url https://app.example.com --https
```

### Behind a proxy of your own

Give the `https://` address without `--https`:

```bash
npm run setup -- compose --email you@example.com --url https://app.example.com
```

Send everything for that name to `http://127.0.0.1:3000`, WebSockets included. For nginx:

```nginx
location / {
  proxy_pass http://127.0.0.1:3000;
  proxy_set_header Host $host;
  proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
  proxy_set_header X-Forwarded-Proto https;
  proxy_http_version 1.1;
  proxy_set_header Upgrade $http_upgrade;
  proxy_set_header Connection "upgrade";
  client_max_body_size 50m;
}
```

`TRUSTED_PROXIES` in `.env` says whose `X-Forwarded-For` the stack believes. The script writes `private_ranges`, because your proxy reaches the stack from a private address. If people on your own network should not be able to pretend another address, name the proxy's exact address instead.

### On your home network, without a certificate

Use `--url http://192.168.1.10:3000` and add `BIND_ADDRESS=0.0.0.0` to `.env`. Everything then travels unencrypted, sign-in codes included. A VPN is the better way.

## A Supabase cloud project

1. **Create a project** on [supabase.com](https://supabase.com/dashboard). Keep the database password.
2. **Close sign-up** under *Authentication → Sign In / Providers*: turn off **Allow new users to sign up**. Setup refuses to continue while it is on.
3. **Run setup.** It asks for the project URL, the publishable key and the secret key (*Project Settings → API keys*) and for the database address (*Connect → Session pooler*, with your password in it).

   ```bash
   npm ci
   npm run setup -- cloud
   ```

4. **Start the app**, and keep the scheduler running next to it:

   ```bash
   npm run build && npm start
   npm run cron
   ```

With a [Supabase access token](https://supabase.com/dashboard/account/tokens) in `SUPABASE_ACCESS_TOKEN`, setup does step 2 itself, and also sets the [email template](#email-template) and the length and life of the codes.

The app must not be reachable without a proxy that sets `X-Forwarded-For`, or a caller can invent an address for every request. `TRUSTED_PROXY_HOPS` says how many proxies are in front of it (1 unless you set it). `X-Real-IP` is not read.

A cloud project cannot run the [hardening script](#database-hardening).

## Sign-in

Your address can sign in (`ADMIN_EMAIL`), and so can the people you let in under **Settings → People**. There is no password. You get a code by email, or a link on the server with `npm run admin:code`, which is for your address only. A session asks for a new code after 7 days.

Codes have 8 digits, work once and live for 10 minutes. On a cloud project set the same under *Authentication → Emails* (or let setup do it): the app counts on the 10 minutes.

What the app does against guessing:

- 5 codes and 8 attempts per caller in 15 minutes.
- 10 attempts for each code, counted for the browser that asked for it.
- 20 attempts in 15 minutes for everybody else together, which is what "I already have a code" uses.
- A growing pause between codes, up to 8 minutes.
- The same answer, cookies and time whether or not an address is the admin's. While mail does not work, the admin sees an error and others do not.
- Each address has its own codes and pauses. All the people you let in share 18 codes an hour, so somebody who knows their addresses and keeps asking can make them wait for a code; yours are not counted in that.
- Nobody is let in while codes have fewer than 8 digits: every address is one more to guess at.

What remains:

- Whoever knows your address can ask for codes too. You then get mail you did not ask for, and a newer code replaces the one you are about to type. Type the newest, or use `npm run admin:code`: its link is not affected by any limit.
- The counters live in the app's memory. After a restart they are empty, and a code on its way still works through the shared budget.
- On a cloud project the auth server is public. Guesses sent straight to it meet only Supabase's own limit per address. In the Docker stack the routes for codes are not published.

### Email template

The mail must show the code, not a link. On a cloud project, open *Authentication → Emails → Magic Link* and paste `supabase/templates/sign-in-code.html`. The part that matters is `{{ .Token }}`. Supabase's built-in mail server sends only to members of your team and only a few messages an hour; for anything else, set up SMTP there.

### Mail in the Docker stack

Set `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` and `SMTP_FROM` in `.env`, then `docker compose up -d`. Without them, the login page says how to get a code on the server.

## Scheduler

The app has no clock of its own. Reminders, scheduled mail, mail rules, the digest and the deletion of archived files happen when something calls its [timed routes](dev/cron-routes.md). The Docker stack has a service for that. Elsewhere keep `npm run cron` running, for example with systemd, or call the routes yourself with the header `X-Cron-Secret`.

## Agents

A new install knows two: you, and the assistant (`atlas`). Add everybody else who works for you in **Settings → Agents** before you assign them tasks or create a mandate: a name, AI agent or person, and a slug, which is made from the name if you leave it empty and cannot change later.

A Hermes profile is only needed to delegate tasks to a [Hermes](integrations.md) agent host. An agent is never deleted, because tasks and the audit log point at it: deactivate it, and revoke its keys in Sentinel. The slugs `owner` and `atlas` are reserved.

## Integrations

All optional. Set the variables in `.env.local` (`.env` for Docker) and restart. `.env.example` names each one; [integrations.md](integrations.md) has the steps.

| Integration | Set |
| --- | --- |
| Triage of urgent tasks | one of `DEEPSEEK_API_KEY`, `GEMINI_API_KEY`, `OPENROUTER_API_KEY`, `QWEN_API_KEY`; `ATLAS_TRIAGE_DAILY_LIMIT` caps the model calls. The database also has to reach the app: setup writes that address when it is public |
| Telegram | `TELEGRAM_BOT_TOKEN`, `TELEGRAM_ADMIN_CHAT_ID` |
| Mail approvals with one tap | `TORRELUME_BOT_TOKEN`, a second bot |
| Delegation to Hermes | `HERMES_WEBHOOK_BASE_URL`, `HERMES_WEBHOOK_SECRET_KANBAN` |
| Alerts told by the assistant | `HERMES_WEBHOOK_SECRET_ALERT`, `ATLAS_ALERT_CHANNEL=hermes` |
| Chat with Atlas | `ATLAS_API_URL`, `ATLAS_API_KEY` |
| Voice calls | `GEMINI_VOICE_API_KEY`; `ATLAS_CALL_VOCABULARY` for names it should understand |
| Mail | nothing: add accounts on the Mail page. A mail server with a private address is refused unless `MAIL_PRIVATE_HOSTS` has its exact host name |
| Calendar invitations | `CALENDAR_SMTP_HOST`, `_PORT`, `_USER`, `_PASS`, `CALENDAR_FROM`, `CALENDAR_INVITE_TO`. `CALENDAR_UID_DOMAIN` if event ids should not carry the host of `NEXT_PUBLIC_SITE_URL` |
| Phone numbers without a country code | `DEFAULT_PHONE_COUNTRY`, for example `44`. Without it such numbers are kept as written |
| Error messages to a webhook | `N8N_ERROR_WEBHOOK_URL`, `N8N_ERROR_WEBHOOK_SECRET` |
| Model gateway | `LLM_ADMIN_URL`, `LLM_ADMIN_USER`, `LLM_ADMIN_PASSWORD` |

### Sentinel

The Sentinel page works without anything else: mandates, keys, what was refused, and **Stop everything**.

The Sentinel *worker* is a separate process that watches spending and behaviour every minute, pauses a mandate by itself and sends critical alerts. It is **not part of the Docker stack yet**: it needs a database login of its own, its own Telegram bot and mail account, and a network that lets it reach nothing else, and there is no package that sets this up. Until there is one, the page shows it as never seen, and nothing pauses a mandate but you.

If you run one, `SENTINEL_HEALTH_CHECK=on` adds its heartbeat to `/api/health`, and `SENTINEL_KILL_COMMAND` and `SENTINEL_LOGS_HINT` are shown where the app tells you what to run on the server.

## Make it yours

In `.env.local` (`.env` for Docker): `APP_LOCALE` (`en` or `pt`), `APP_TIMEZONE`, `APP_NAME` and `OWNER_NAME`. They apply after a restart.

Two more are read by the build, so build again after a change: `NEXT_PUBLIC_LOGO_URL`, a logo in place of the mark (a file under `public/`), and `NEXT_PUBLIC_KANBAN_TASK_URL`, where your agent runtime shows a task. The page that appears when the app itself crashes also takes its language from the build.

`DEV_GALLERY=1` shows every interface component at `/dev/components`.

## Update

```bash
git pull
npm run setup -- compose     # builds, applies new migrations, starts
```

For the other targets: `git pull && npm ci && npm run setup -- cloud`, then build and restart. Make a backup first. Migrations only go forward.

## Backup

The Docker stack keeps everything in three volumes and `.env`. Copy them while the stack is stopped, so that they belong together:

```bash
docker compose stop
for v in db-data db-config storage-data; do
  docker run --rm -v "torrelume-stack_$v":/from:ro -v "$PWD/backup":/to alpine tar -czf "/to/$v.tgz" -C /from .
done
cp .env backup/
docker compose up -d
```

- `db-config` holds the key that decrypts the mail passwords. Without it a copy of the database cannot be read in full.
- The backup opens everything. Keep it encrypted and off this machine.
- To restore, unpack each file into an empty volume of the same name, put `.env` back, and start **the same version** of the stack.

For a cloud project, see [Supabase's backups](https://supabase.com/docs/guides/platform/backups); files in storage are not in them.

## Database hardening

Row level security keeps every visitor but you out of the tables, on every target. `supabase/hardening/harden-supabase-admin.sql` goes further and protects the database from the app's own server role:

- The audit log belongs to another role. Not even the role that runs the migrations can change, empty or drop it, and event triggers guard it.
- Only the triage trigger may make the database send requests. By default every API role can.
- Functions are callable by the roles on one written list, and by nobody else.

The script checks its own work and fails if anything is still open. The Docker stack runs it after the migrations at every start (`DB_HARDENING=off` in the environment skips it). It needs the superuser `supabase_admin`, which a cloud project does not give you, so there the audit log is append-only by triggers alone.

After `ALTER EXTENSION pg_net UPDATE`, a restore or a new database image, run it again: `docker compose up -d`.

## Development

```bash
npm ci
npm run setup -- local       # needs Docker, for `supabase start`
npm run dev
```

Mail of the local stack ends up at <http://127.0.0.1:54324>. For demo data, load `supabase/seed.sql` with `psql` and the database address that `npx supabase status` shows.

`npm run test:db` runs all migrations and the database tests on a throwaway Postgres 17, without Docker. [supabase/README.md](../supabase/README.md) says more.

## Problems

| You see | Do |
| --- | --- |
| "This install is not set up yet" | Run setup. If you did, build the app again: `NEXT_PUBLIC_…` values are fixed at build time |
| "No access" after signing in | Your account has no admin role: run setup again |
| The code never comes | `npm run admin:code`, then check the SMTP settings and the auth server's log |
| The email has a link, not a code | [Email template](#email-template) |
| You are sent back to the login page every time | `NEXT_PUBLIC_SITE_URL` must be exactly the address in your browser, `http` or `https` included; build again after a change |
| Pages do not update by themselves | The proxy in front does not pass WebSockets on |
| `permission denied for table …` | The database is missing a migration: run setup again |
| Urgent tasks are not triaged | The database must reach the app: run setup after the app has its public address |
| Something in the stack does not start | `docker compose logs migrate setup auth` |
