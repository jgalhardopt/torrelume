# Demo mode

The whole app on invented data, in one process, with no database, no accounts and no way out to the network. It is made for trying the app, for screenshots and for working on the interface. One is online at <https://demo.torrelume.com>.

```bash
npm run demo                  # builds, then serves http://localhost:4010
npm run demo -- --port 4100   # another port
npm run demo -- --start       # serves the last build
```

## How it works

- **It is a build, not a switch.** `NEXT_PUBLIC_DEMO_MODE=1` is fixed when the app is built. A normal image cannot be turned into a demo, and a demo cannot be pointed at real data: it refuses to start when it finds real settings.
- **The app is the real one.** Pages, actions and their API routes are the same code. Only the place where the app would call Supabase is different: a small in-memory store answers instead.
- **Every visitor gets a copy.** A random cookie picks the copy. What you change, only you see. It is thrown away after 30 minutes without activity, or when the process restarts.
- **Nothing leaves.** The demo has no keys, and it blocks outgoing connections. Mail, model calls, calls by voice and invitations are answered by stand-ins or refused with a message. The addresses for machines and guests (agent API, MCP, webhooks, scheduled jobs, share links) answer 404.
- **The Sentinel page is sample data too.** Its services report as healthy so that you see a page in use. The watcher they show is not part of the stack yet: see the [roadmap](../ROADMAP.md).
- **Dates move with the clock**, so something is always due today.
- **"See as"** in the line at the top shows the app as one of four invented colleagues gets it: a project lead, somebody with two projects, the one who keeps the accounts and sees Money, and a reader. Nobody signs in. The store applies the same rules as the database, written a second time (`src/lib/demo/store/rules.ts`) and tested against the same list of who reads and writes what (`supabase/tests/160-access-matrix.test.sql`). As the owner you can change what each of them was given under **Settings → People**; letting a new person in is refused, because there is nobody to send a code to.

## Host it

The image is published with every release. To build it yourself, from a clone: `docker build -f Dockerfile.demo -t torrelume-demo .`

```bash
docker run --rm -p 4010:4010 ghcr.io/jgalhardopt/torrelume-demo:latest
```

For a public demo, put a proxy with TLS in front and set two variables:

| Variable | What it is |
| --- | --- |
| `NEXT_PUBLIC_SITE_URL` | The public address |
| `DEMO_PROXY_HOPS` | How many proxies are in front, default 1. The limit on new copies per network relies on it: with a wrong number all visitors share one limit. The log says at the start how the address is read, and warns when the first five visitors all come from one private address |

`APP_LOCALE=pt` and `APP_TIMEZONE` work here too.

- One process holds up to 200 copies, each at most 1 MB and 48 MB together. After that, the copy that was idle longest makes room. Run one process only: a visitor's copy lives in memory.
- It needs no volume, no secret and no database. Give it a memory limit of 1 GB, a read-only file system and no outgoing network, and restart it once a day.
- Do not run it on the same host name as a real install.
- Search engines may list its front page, and a shared link shows the project's picture; both use `NEXT_PUBLIC_SITE_URL`. The other pages ask not to be listed, as every page of a real install does.

## Change the data

The invented studio lives in `src/lib/demo/seed/`. Use invented names and `example.com` addresses only.
