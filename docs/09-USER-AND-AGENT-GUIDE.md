# 09: user and agent guide

What each part of the app is for. The app has a longer manual: open **Manual**, or press `?` for the short version. Installing it is in [self-hosting.md](self-hosting.md).

## 1. The idea

Projects are clouds on a canvas. A cloud grows with its open work and pulses at the pace of its most urgent task. Agents work through the same tasks as you do, and when one needs a decision, the task turns orange and waits for you.

- **Teal** means that work is flowing.
- **Orange** means urgent, waiting for you, or an agent at work.

## 2. The pages

| Page | What it is for |
| --- | --- |
| **Control room** | The first page: what waits for you, what is yours, how each project stands, what happened last, today's events and new mail |
| **List** | Every task in a table, with filters that stay in the address |
| **Canvas** | The picture. Drag, connect, group with boards, mark areas with regions |
| **Approvals** | Questions from agents. Approve, reject or answer |
| **Triage** | Tasks without a project |
| **Atlas** | Chat with the assistant, calls and their transcripts |
| **Mail** | Your accounts in one inbox |
| **Calendar** | Your agenda; each event goes out as an invitation |
| **Contacts** | People, organizations and what you last talked about |
| **Activity**, **Analytics** | What happened, and the numbers |
| **Sentinel** | Mandates, spend, events, and **Stop everything** |
| **Settings** | API keys, triage models, tags, boards, the mail digest |

### Shortcuts

| Key | |
| --- | --- |
| `⌘K` or `Ctrl K` | Go anywhere |
| `v` | List or canvas |
| `0` | Show the whole canvas |
| `n` | Add tasks to the open project |
| `Esc` | Close, or clear the focus |
| `?` | Help |

### A project

Its panel has two sides. On the left is what the project is: phase, context, goals, people, links, reports, notes. On the right are its tasks. **Write the context and the goals well**: they are the first thing an agent reads.

### Sharing

**Share** makes a link for someone without an account. Choose how long it lasts (30 days unless you change it), and whether they may tick tasks or write notes. The link is shown once. Whoever has it can use it, so send it like a key, and revoke it when it is no longer needed.

### On a phone

Install the app from the browser's menu. Approvals, the control room, the list, mail and calls are made for a phone. The canvas is for looking.

## 3. Other people

You own the install. Under **Settings → People** you let others in, up to about ten.

1. **Let somebody in**: a name and an e-mail address. No invitation is sent. Tell them the address of the app; they enter their e-mail there and get a code. They see nothing yet.
2. **Give access**: one project or all of them, and for each part of a project whether it is closed, read or write. The parts are **Work** (tasks, calendar), **Documents** (notes, reports, links), **Clients** (contacts, conversations) and **Money**. Before you save, the form says how many tasks, notes, reports and conversations that opens: they were written when nobody else could read them.
3. Four roles fill the form in for you: project lead, team, accounts and reader. Money is never ticked by a role except accounts.
4. **Departments** carry access too: give one a project, and everybody in it has it from the moment they join.

**Money** is a part of every project: the agreed value, and lines of income and cost that are planned, invoiced or paid. A note can be filed under Money, and is then read with that right and not with Documents. It is a record, not invoicing.

A person you let in gets the canvas, the list, contacts, search, and the calendar to read, each with their projects only. A part that is closed says so. What they write carries their name. A task they wrote or changed is marked for you and for your agents, and no worker starts on it until you accept the text. They cannot delete a task for good, hand work to an agent, or open mail, the assistant or the settings. With Work on a project they can read what an agent asked about one of its tasks; answering is yours.

**End all access** signs them out everywhere at once and asks who takes their open tasks. Nothing they wrote is deleted. If the same address is let in again later, the app asks whether it is the same person: the same person gets the account back, somebody else gets a new one, and the earlier name stays on what was written.

## 4. The assistant

Atlas is optional ([integrations.md](integrations.md#hermes-and-atlas)). It tells you what is urgent, reads you the briefing, and does what you ask: create a task, write a note, log a call. It says what it did. It cannot send mail or delete anything, and it can decide an approval only if you gave its key that scope.

## 5. AI workers

1. You write a task with enough detail for someone who was not there.
2. You press **Delegate**, or the agent takes the task itself over MCP.
3. It reads the project's context and starts. The cloud shows a turning ring.
4. It comments as it goes. If it has to ask you something, the task waits under Approvals.
5. It hands in a result in the task. You read it and close it, or say what is missing.

An agent with a mandate sees only its projects, and stops when the mandate is paused or ends.

## 6. Other systems

[Webhooks](webhooks-and-ingest.md) bring work in. The [Agent API](agent-api.md) and [MCP](mcp.md) do the rest.

## 7. When something is wrong

| You see | It means |
| --- | --- |
| The dot in the top bar is orange | Live updates are interrupted; it tries again by itself |
| An error in one block | Only that part could not be read |
| "Not configured" | A setting is missing, see [configuration.md](configuration.md) |
| An agent gets 401 | Its key was revoked, or **Stop everything** is on |
| Nothing happens at the set time | The [scheduled routes](dev/cron-routes.md) are not being called |

More in [self-hosting.md](self-hosting.md).
