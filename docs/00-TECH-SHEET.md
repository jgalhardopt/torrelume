# 00: tech sheet

What the system is made of and the rules it keeps. Code comments cite it by section (`docs/00 §6`), so section numbers never change. For a picture
of how the parts fit, read [architecture.md](architecture.md).

## 1. What it is

A project canvas and control room for one person who runs AI agents. Projects are clouds on a canvas, and tasks live inside them. Agents and other systems put work in, take work out and ask for decisions through an API. The owner decides.

Two kinds of tasks always look different: one where **an agent is waiting for a person**, and all the others.

## 2. Context

See the diagram in [architecture.md](architecture.md). The app needs a Supabase stack. Everything else is optional.

## 3. Stack

| Layer | Choice |
| --- | --- |
| Framework | Next.js 16 (App Router), React 19, TypeScript strict |
| Canvas | `@xyflow/react` 12 |
| Styling | Tailwind CSS 4, tokens as CSS variables |
| Data | Supabase: Postgres 17, Auth, Realtime, Storage, Vault |
| Validation | Zod 4 on every external payload |
| Table | TanStack Table |
| Mail | imapflow, nodemailer, postal-mime, sanitize-html |
| Editor | Tiptap, for mail |
| Tests | Vitest, Playwright, pgTAP |
| Runtime | Node 22 |

Left out on purpose: a state library, an ORM, a component library, and an MCP library (five methods and JSON answers did not justify it).

## 4. Where it runs

Anywhere that runs Node 22 or a container, next to a Supabase stack: hosted, or on the same machine. See [self-hosting.md](self-hosting.md).

## 5. Parts

### 5.1 The web app

| Path | What it is |
| --- | --- |
| `src/app/(app)/(admin)/` | The owner's pages |
| `src/app/share/[token]` | A guest's page, without a session |
| `src/app/api/webhooks/ingest` | Work from outside |
| `src/app/api/agent/`, `src/app/api/mcp` | The two APIs for agents |
| `src/app/api/cron/` | Jobs that something outside must call |
| `src/actions/` | Server Actions behind the pages |

### 5.2 The database

Schema, access rules and functions: [01-DATA-MODEL.md](01-DATA-MODEL.md).

### 5.3 The agent host

Optional. Hermes Agent receives delegated work and runs the assistant: [integrations.md](integrations.md).

### 5.4 Triage

1. A task becomes urgent, or an agent starts to wait. The database calls `/api/jarvis/monitor`.
2. The route checks the secret, skips what it has seen in the last six hours, and looks at the quiet hours.
3. A model returns a verdict, a summary and a suggested action, which are stored.
4. `critical` reaches the owner as a Telegram message, or through the assistant if you choose that. `notify` waits for the next briefing. `ignore` does nothing.

Without a model key, step 3 cannot run: the task counts as `notify`.

## 6. Security

- **One owner.** Only `ADMIN_EMAIL` can sign in, with a code sent by e-mail. Row level security checks the role again in the database.
- **Guests** hold an opaque token, stored as a hash, with a scope and an end. They never get a database session.
- **Agents** hold keys, stored as hashes. Mandate keys are limited to projects and capabilities, expire, and are audited on every call.
- **The service-role key** stays on the server. The browser gets the publishable key and the access rules.
- **Every external body** is capped in size and checked with a schema. Webhooks carry a secret or a signature.
- **Text from outside** (mail, webhooks, guests, agents) is data. It is marked as untrusted before a model reads it.
- **Headers:** a content security policy with exact origins, no framing, no referrer from guest pages, which are also `noindex`.

What this does not protect against is in [SECURITY.md](../SECURITY.md).

## 7. Quality bar

- `npm run check` passes before anything is merged.
- Browser tests cover signing in, a task from creation to done, ingest to canvas, and a guest link.
- With 30 projects and 300 tasks, the canvas pans smoothly and the page scores at least 85 in Lighthouse.
- Text has a contrast of at least 4.5 to 1. Motion respects the system setting.
- Every route handler has a test with a valid, an invalid and an unauthenticated request.
- Settings and secrets come from the environment, so a build needs none of them.

## 8. Out of scope

Accounts for several people, a hosted service, a native mobile app. See the [roadmap](../ROADMAP.md).
