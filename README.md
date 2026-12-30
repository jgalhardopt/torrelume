<p align="center"><img src="public/brand/icon.svg" alt="" width="96" height="96"></p>

<h1 align="center">Torrelume</h1>

<p align="center">
  <b>Every project in sight. Agents wait for your signal.</b><br>
  A self-hosted canvas for your projects and a control room for your AI agents, for you alone or with a few colleagues. Open source under Apache-2.0.
</p>

<p align="center">
  <sub>Say “TOR-eh-loom”. From the Portuguese <i>torre</i>, tower, and <i>lume</i>, light: the light in a watchtower.</sub>
</p>

<p align="center">
  <a href="../../actions/workflows/ci.yml"><img alt="CI" src="../../actions/workflows/ci.yml/badge.svg"></a>
  <a href="LICENSE"><img alt="Licence: Apache-2.0" src="https://img.shields.io/badge/licence-Apache--2.0-07e7cc"></a>
  <a href="../../releases"><img alt="Release" src="https://img.shields.io/github/v/release/jgalhardopt/torrelume?color=07e7cc"></a>
</p>

<p align="center">
  <img src="docs/images/canvas.png" alt="The canvas: projects as glowing clouds, larger with more open work and orange where something waits for you" width="900">
</p>

Your agents work on many things at once. Each has its own to-do list, and each stops at some point to ask you something. Torrelume puts their work and yours in the same tasks, and shows you where you are needed.

- **See it.** A project is a cloud. It grows with its open work and pulses with its urgency. Teal flows, orange waits for you.
- **Decide it.** Agents send approval requests. You answer in one place, and the work goes on.
- **Limit it.** Each agent gets its own key: these projects, these actions, until this date. Everything it does is logged, and one button stops them all.

## Try it

With invented data, no account and no database. You get your own copy of the data, so change anything.

**In your browser:** [demo.torrelume.com](https://demo.torrelume.com)

**On your machine**, with Node 22.12 or later, then open <http://localhost:4010>:

```bash
git clone https://github.com/jgalhardopt/torrelume.git && cd torrelume
npm ci && npm run demo
```

**With Docker only**, from the first release, on the same address:

```bash
docker run --rm -p 4010:4010 ghcr.io/jgalhardopt/torrelume-demo
```

## What it does

| | |
| --- | --- |
| <img src="docs/images/control-room.png" alt="Control room" width="440"> | **Control room.** What waits for you, what is yours, how each project stands, today's events and new mail. |
| <img src="docs/images/approvals.png" alt="Approvals" width="440"> | **Approvals.** The question, its context and its options. Your answer unblocks the task in the same step. An agent can ask, and can never approve its own request. |
| <img src="docs/images/sentinel.png" alt="Sentinel" width="440"> | **Mandates.** Who may do what, until when, and what was refused. **Stop everything** pauses every mandate and suspends every key. The picture has sample data: spend needs a model gateway, and the watcher is on the [roadmap](ROADMAP.md). |
| <img src="docs/images/canvas-detail.png" alt="A project on the canvas" width="440"> | **Projects.** Context and goals that your agents read first, tasks, notes, reports, people, repositories, attachments. Group them with boards and tags. |
| <img src="docs/images/list.png" alt="List" width="440"> | **List.** Every task, with filters that stay in the address, so a view is a link. |
| <img src="docs/images/mail.png" alt="Mail" width="440"> | **Mail** (optional). Your IMAP accounts in one inbox, with rules and scheduled sending. An agent reads only in a window you open, and can never send. |
| <img src="docs/images/calendar.png" alt="Calendar" width="440"> | **Calendar.** Events go to your usual calendar as invitations. No account is connected. |
| <img src="docs/images/contacts.png" alt="Contacts" width="440"> | **Contacts.** Who is involved, what you last talked about, and what comes next. |

It installs on your phone from the browser, and speaks English and Portuguese.

<p align="center">
  <img src="docs/images/phone-canvas.png" alt="The canvas on a phone" width="240">
  <img src="docs/images/phone-control-room.png" alt="The control room on a phone" width="240">
</p>

**It is for** one person who runs several projects, uses AI agents, and wants to host the overview themselves, alone or with a few colleagues. You can let up to about ten people in: each signs in with a code of their own and sees the projects, and the parts of each project, that you gave them. What a project is worth is a part of its own, closed unless you open it. **It is not for** larger organizations: there is one owner, mail, the assistant and the agents are the owner's alone, and only the owner answers an agent's question.

## Host it yourself

You need Docker with Compose, and Node 22.12 or later for the setup script.

```bash
git clone https://github.com/jgalhardopt/torrelume.git && cd torrelume
npm run setup -- compose
npm run admin:code
```

The second command writes a settings file with fresh secrets, builds the app and starts it with its database. The third prints a sign-in link whenever you need one, so you can start without a mail server.

For a domain with a certificate, a hosted Supabase project, mail, backups and updates, read the [self-hosting guide](docs/self-hosting.md).

**Required:** the app and a Supabase stack, which the command above runs for you. **Optional, each off until you set it up:** a model key for triage, Telegram, mail, calendar invitations, voice calls, a [Hermes](https://github.com/NousResearch/hermes-agent) agent host, a model gateway. See [integrations](docs/integrations.md) and [configuration](docs/configuration.md).

## Connect an agent

1. **Settings → Agents:** add the agent, with a name and its kind.
2. **Sentinel → New mandate:** choose the template **Laptop sessions**, which works on every install, then the agent and its projects. The key is shown once.

**Claude Code**, or any agent that speaks MCP:

```bash
claude mcp add --transport http torrelume https://torrelume.example.com/api/mcp \
  --header "Authorization: Bearer $TORRELUME_KEY"
```

**Anything that can send a request**, with a key from **Settings → API keys** that has the scope `ingest`:

```bash
curl -X POST https://torrelume.example.com/api/webhooks/ingest \
  -H "Authorization: Bearer $TORRELUME_KEY" -H "Content-Type: application/json" \
  -d '{ "type": "task.create", "idempotency_key": "cert-2027-01",
        "task": { "title": "Renew the certificate", "priority": "high" } }'
```

The task appears in **Triage** within seconds. Add `"project": "<slug>"` to file it in a project you already have. More: [MCP](docs/mcp.md), [REST API](docs/agent-api.md), [webhooks](docs/webhooks-and-ingest.md), [Claude Code pack](integrations/claude-code/README.md).

## How it works

```mermaid
flowchart LR
  you["You"] --> app["Torrelume<br/>Next.js"]
  guest["Guests<br/>share link"] --> app
  agents["Agents<br/>MCP, REST, webhooks"] -->|own key, own limits| app
  app <--> db[("Supabase<br/>Postgres, Auth, Realtime, Storage")]
  db -->|live updates| you
  app -.->|optional| more["Telegram, mail, models, Hermes"]
```

One Next.js application over Supabase. The rules that matter, such as who may approve and what a key may reach, are enforced in the database. [Architecture](docs/architecture.md) · [data model](docs/data-model.md) · [decision records](docs/adr/README.md)

## Status and honest limits

- **Young.** This is version 0.1. Its author uses it every day, but few others have. Expect rough edges and read the [changelog](CHANGELOG.md) before you update.
- **One maintainer**, in his own time. Answers can take a while.
- **One owner per install**, one process. [Other people](docs/09-USER-AND-AGENT-GUIDE.md#3-other-people) work in the projects you give them; this part is new, so read [what it does not protect against](SECURITY.md#with-other-people-in-the-app) first.
- **Written with AI.** Most of this code was written by AI coding agents under one person's direction. It has a large test suite and had a security review before its release, which AI agents also did. **Nobody independent has audited it.** Read [what it does and does not protect against](SECURITY.md) before you put it on the internet.
- **Free, all of it.** There is no paid edition and no hosted service. The app sends no telemetry.

## Take part

[Roadmap](ROADMAP.md) · [Contributing](CONTRIBUTING.md) · [Getting help](SUPPORT.md) · [Security](SECURITY.md) · [Code of conduct](CODE_OF_CONDUCT.md) · [Governance](GOVERNANCE.md)

Coding agents: start with [AGENTS.md](AGENTS.md).

## Licence

[Apache-2.0](LICENSE). Fonts and other work by others are listed in [NOTICE](NOTICE).
