/**
 * The manual in English, the source language. `content.pt.ts` has the same sections, blocks, code
 * and links in the same order (`content.test.ts` compares them); change both together.
 *
 * Every control is written exactly as on the screen: the test looks each one up in
 * `src/i18n/messages`, so renaming a button in the app fails here until the manual follows.
 * See `types.ts` for the text conventions.
 */
import "server-only";

import { SAMPLES } from "./samples";
import { systemMap } from "./system-map";
import type { Manual } from "./types";

const MAP = systemMap({
  title: "{app} and what connects to it",
  zones: {
    people: "You and your guests",
    mail: "Mail",
    automation: "Automation",
    install: "Your install",
    agents: "Agents",
    gateway: "Models",
    watch: "Assistant and alerts",
  },
  nodes: {
    guests: { label: "Guests", sub: ["a link, no account"] },
    you: { label: "You", sub: ["browser, or the", "app on your phone"] },
    mail: { label: "Mail accounts", sub: ["IMAP and SMTP"] },
    automation: { label: "n8n, scripts, cron", sub: ["create tasks and", "run scheduled jobs"] },
    app: { label: "{app}", sub: ["pages, agent API", "and MCP server"] },
    supabase: { label: "Supabase", sub: ["data, sign-in, files", "and live updates"] },
    agents: { label: "Agents", sub: ["over MCP or the API,", "each with its key"] },
    atlas: { label: "Atlas", sub: ["assistant on your", "own Hermes server"] },
    sentinel: { label: "Sentinel", sub: ["checks every minute,", "can pause, never grant"] },
    gateway: { label: "LLM gateway", sub: ["models with a budget", "per mandate"] },
    telegram: { label: "Telegram", sub: ["alerts, reminders", "and quick answers"] },
  },
  edges: {
    "you-app":
      "You work in the browser, or in the app installed on your phone. One admin account signs in, with a code sent by email.",
    "guests-app": "A guest opens a link and sees only what that link covers.",
    "app-supabase":
      "Everything is stored in your own Supabase project, hosted or self-hosted. Changes reach the open pages live.",
    "agents-app":
      "Agents read and write tasks with a key. A mandate key only works on the projects and capabilities you chose.",
    "automation-app":
      "Other systems create and update tasks through the webhook. A scheduler calls the timed jobs.",
    "app-mail": "Mail reads and sends through the accounts you add.",
    "atlas-app":
      "Atlas reads tasks and acts on your request, with its own keys. The app sends it the alerts.",
    "atlas-telegram": "You talk to Atlas in a Telegram chat.",
    "app-gateway":
      "The app creates the gateway key of each API mandate, sets its budget and turns it off when you pause.",
    "agents-gateway":
      "An agent with an API mandate asks the gateway for its models. Models outside the mandate, or over budget, are refused.",
    "sentinel-supabase":
      "The Sentinel compares spend and activity with the mandates. It can pause one; only you can resume it.",
    "sentinel-telegram":
      "It sends critical alerts at once, at most 6 messages a day, and by email if Telegram fails.",
    "telegram-you": "Alerts and reminders reach your phone, and you can answer there.",
  },
  note: "Dashed arrows are optional integrations. The app works without them; [Optional integrations](#integrations) says how to turn each one on.",
});

export const MANUAL: Manual = {
  title: "Manual",
  subtitle: "How {app} works, from the first sign-in to agents that work for you",
  sections: [
    /* ---------------------------------------------------------------- overview */
    {
      id: "overview",
      label: "Overview",
      title: "What {app} is",
      intro:
        "A control room for one person: projects on a canvas, tasks, AI agents and guests without an account.",
      blocks: [
        {
          kind: "text",
          text: "Each **project** is a cloud on the canvas. **Tasks** live inside projects and also appear together in the `List`. AI agents and other systems can create, update and finish tasks through an API. When an agent needs a decision it stops and asks you. The install has one admin; other people only get links to what you share.",
        },
        {
          kind: "cards",
          items: [
            {
              title: "Projects and tasks",
              badge: "core",
              text: "The canvas, the list, notes, reports and phases. This part needs nothing but the app and its Supabase project.",
            },
            {
              title: "Agents",
              badge: "API and MCP",
              text: "Any agent that speaks MCP or HTTP can work on your tasks. Each one gets a key with limits you set.",
            },
            {
              title: "Guests",
              badge: "link",
              text: "People without an account open a link. They see one project or a few tasks, and nothing else.",
            },
            {
              title: "Mail, calendar and contacts",
              badge: "optional",
              text: "Your mail accounts, your agenda and the people behind each project, next to the work.",
            },
            {
              title: "Atlas",
              badge: "optional",
              text: "An assistant you run on your own Hermes server. It reads urgent tasks, alerts you and acts when you ask.",
            },
          ],
        },
        {
          kind: "legend",
          items: [
            { tone: "teal", name: "Teal", text: "healthy, moving or done." },
            {
              tone: "orange",
              name: "Orange",
              text: "an agent is working, or something needs attention soon.",
            },
            {
              tone: "terracotta",
              name: "Terracotta",
              text: "urgent, blocked or destructive. `HITL` marks and delete buttons use it.",
            },
            { tone: "muted", name: "Neutral", text: "no work waiting and nothing to report." },
          ],
        },
        {
          kind: "callout",
          tone: "terracotta",
          title: "What HITL means",
          text: "Human in the loop: an agent has stopped and waits for **your decision**. The task gets a `HITL` mark, the request appears in [Approvals](/approvals) and the project's cloud pulses. The agent can go on once you answer.",
        },
      ],
      help: [
        {
          kind: "text",
          text: "**Projects** are clouds on the canvas, with **tasks** inside. The `List` shows every task. Agents work through an API, and guests get links without an account.",
        },
        {
          kind: "legend",
          items: [
            { tone: "teal", name: "Teal", text: "healthy, moving or done." },
            { tone: "orange", name: "Orange", text: "an agent is working." },
            { tone: "terracotta", name: "Terracotta", text: "urgent, blocked or destructive." },
            { tone: "muted", name: "Neutral", text: "nothing to report." },
          ],
        },
        {
          kind: "bullets",
          items: [
            "**HITL** means an agent has stopped and waits for your decision. Answer in [Approvals](/approvals).",
          ],
        },
      ],
    },

    /* --------------------------------------------------------------------- map */
    {
      id: "map",
      label: "How it fits",
      title: "How it fits together",
      intro: "The parts of an install, and who talks to whom.",
      blocks: [
        MAP,
        {
          kind: "flow",
          title: "One piece of work, start to finish",
          steps: [
            {
              label: "You ask",
              text: "Create a task and assign it, or hand it to an agent.",
            },
            {
              label: "The agent works",
              text: "It reads the project's context, moves the task and adds comments.",
            },
            {
              label: "It asks",
              text: "If it needs a decision, it files an approval request and stops.",
            },
            { label: "You decide", text: "Approve, reject or reply in Approvals." },
            {
              label: "It finishes",
              text: "The result stays on the task and long reports stay in the project.",
            },
          ],
        },
        {
          kind: "table",
          head: ["Credential", "Who holds it", "What it opens", "How you stop it"],
          rows: [
            [
              "Your session",
              "you, in the browser",
              "the whole app, for 7 days",
              "`Sign in` again after it ends",
            ],
            [
              "Global key (`gsk_…`)",
              "a system or assistant you trust",
              "every project, within its scopes",
              "`Revoke key` in Settings",
            ],
            [
              "Mandate key (`gsk_…`)",
              "one agent",
              "MCP, on the mandate's projects and capabilities",
              "`Pause`, `New key` or `Revoke` in Sentinel",
            ],
            [
              "Guest link",
              "whoever has the address",
              "one project or a few tasks",
              "`Revoke` in the share dialog",
            ],
          ],
        },
      ],
      help: [
        MAP,
        {
          kind: "bullets",
          items: [
            "The core is the app and its Supabase project. Dashed arrows are optional.",
            "Every agent has its own key. `Stop everything` in [Sentinel](/sentinela) suspends them all at once.",
          ],
        },
      ],
    },

    /* ------------------------------------------------------------------- start */
    {
      id: "start",
      label: "First steps",
      title: "First steps on a new install",
      intro:
        "From an empty database to a first project. Installing itself is in `docs/self-hosting.md`.",
      blocks: [
        {
          kind: "steps",
          items: [
            {
              title: "Sign in",
              text: "Open `/login`, enter your email and press `Send code`. Type the code from the email and press `Sign in`. There are no passwords, and only the address in `ADMIN_EMAIL` gets a code. The session lasts 7 days.",
            },
            {
              title: "Become the admin",
              text: "If the app answers `No access`, your account does not have the admin role yet. Run `npm run setup` on the server, then sign in again. It is safe to run more than once.",
            },
            {
              title: "Check the language and the time zone",
              text: "The server settings `APP_LOCALE` (`en` or `pt`) and `APP_TIMEZONE` (such as `Europe/Paris`) apply to the whole install. `APP_NAME` and `OWNER_NAME` set the names the app shows. Restart the app after a change.",
            },
            {
              title: "Create a project",
              text: "Choose `New` and then `New project`. It appears as a cloud on the canvas. Click it to open its panel.",
            },
            {
              title: "Write the context",
              text: "Fill in `Context` and `Goals`. Agents read them before they start, so say what the project is and what done looks like.",
            },
            {
              title: "Add tasks",
              text: "Press `Add tasks` and write one per line. Assign them to yourself or leave them open.",
            },
            {
              title: "Connect an agent, when you want one",
              text: "Create a mandate in [Sentinel](/sentinela), copy its key and follow [Connect with MCP](#mcp).",
            },
          ],
        },
        {
          kind: "callout",
          tone: "muted",
          title: "Public or private",
          text: "The app can run on a public address over HTTPS, or only inside a VPN or private network. Everything works the same way, but guests and agents must be able to reach the address `{site}`.",
        },
      ],
      help: [
        {
          kind: "bullets",
          items: [
            "Sign in at `/login`: `Send code`, then type the code from the email. The session lasts 7 days.",
            "`New` and then `New project` creates the first cloud. Click it, fill in `Context` and `Goals`, and press `Add tasks`.",
            "The language, time zone and names come from the server: `APP_LOCALE`, `APP_TIMEZONE`, `APP_NAME` and `OWNER_NAME`.",
            "To connect an agent, create a mandate in [Sentinel](/sentinela) and follow [Connect with MCP](#mcp).",
          ],
        },
      ],
    },

    /* ------------------------------------------------------------ integrations */
    {
      id: "integrations",
      label: "Integrations",
      title: "Optional integrations",
      intro: "Each one is off until you set it up. The steps are in `docs/self-hosting.md`.",
      blocks: [
        {
          kind: "table",
          head: ["Integration", "What it adds", "What turns it on"],
          rows: [
            ["Guest links", "Sharing without an account", "`SHARE_TOKEN_PEPPER`"],
            [
              "Scheduled jobs",
              "Scheduled mail, mail rules and digest, reminders, the nightly archive",
              "`CRON_SECRET`, and a scheduler that calls `/api/cron/…`",
            ],
            [
              "Triage of urgent tasks",
              "A model reads urgent and blocked tasks and decides whether to alert you",
              "`SUPABASE_WEBHOOK_SECRET` and one of `GEMINI_API_KEY`, `DEEPSEEK_API_KEY`, `OPENROUTER_API_KEY`, `QWEN_API_KEY`",
            ],
            [
              "Telegram",
              "Alerts and calendar reminders on your phone",
              "`TELEGRAM_BOT_TOKEN` and `TELEGRAM_ADMIN_CHAT_ID`",
            ],
            [
              "Delegation to Hermes",
              "The `Delegate` button hands a task to a Hermes agent",
              "`HERMES_WEBHOOK_BASE_URL` and `HERMES_WEBHOOK_SECRET_KANBAN`",
            ],
            ["Chat with Atlas", "The [Atlas](/atlas) page", "`ATLAS_API_URL` and `ATLAS_API_KEY`"],
            ["Voice calls", "`Call Atlas`", "`GEMINI_VOICE_API_KEY`"],
            ["Mail", "The [Mail](/correio) page", "nothing: add an account on the page"],
            [
              "Calendar invites",
              "Each event is also sent to your own calendar by email",
              "`CALENDAR_SMTP_HOST` and the other `CALENDAR_…` settings",
            ],
            [
              "LLM gateway",
              "Model keys with a budget per mandate",
              "`LLM_ADMIN_URL`, `LLM_ADMIN_USER` and `LLM_ADMIN_PASSWORD`",
            ],
            [
              "Sentinel worker",
              "Automatic pauses and critical alerts",
              "a separate process, with `SENTINEL_TELEGRAM_BOT_TOKEN` for its bot",
            ],
            [
              "Error alerts",
              "Server errors sent to an n8n webhook",
              "`N8N_ERROR_WEBHOOK_URL` and `N8N_ERROR_WEBHOOK_SECRET`",
            ],
          ],
        },
        {
          kind: "callout",
          tone: "orange",
          title: "The app has no clock of its own",
          text: "Something outside it must call the timed jobs, such as a cron container, system timers or n8n. Without that, a scheduled message stays scheduled and no reminder goes out.",
        },
      ],
      help: [
        {
          kind: "bullets",
          items: [
            "Projects, tasks, the canvas and the agent API need no integration.",
            "Guest links need `SHARE_TOKEN_PEPPER`. Timed jobs need `CRON_SECRET` and a scheduler outside the app.",
            "Triage needs a model key, Telegram needs a bot, and Atlas needs a Hermes server.",
            "The full list is in [Optional integrations](#integrations). The setup steps are in `docs/self-hosting.md`.",
          ],
        },
      ],
    },

    /* -------------------------------------------------------------- navigation */
    {
      id: "navigation",
      label: "Finding your way",
      title: "Finding your way",
      intro: "One bar, one search box and two keys to remember.",
      blocks: [
        {
          kind: "bullets",
          items: [
            "**The bar** groups the pages: `Work`, `Waiting for you`, `Communication`, `Oversight` and `System`. Pages that do not fit are under `More`.",
            "**Two numbers** sit in the bar. The one beside `Approvals` counts the requests you have not decided. The one beside `Triage` counts the tasks without a project.",
            "**New** creates things. `New task` and `New project` are there on every page; a new task goes to Triage. `New board` and `New region` appear on the canvas, on a computer.",
            "**The palette** opens with `⌘K` or `Ctrl+K`. Type part of a name to jump to a page or a project. On the canvas and the list it also finds tasks, boards and tags. The last row searches everything.",
            "**Help** opens with `?`. It has the short form of every section of this manual.",
          ],
        },
        {
          kind: "table",
          head: ["Page", "What it is for"],
          rows: [
            [
              "[Control room](/sala)",
              "Where you land: today, what waits for you, your tasks, recent activity",
            ],
            ["[Canvas](/?view=canvas)", "Projects as connected clouds"],
            ["[List](/?view=list)", "Every task, with filters and bulk actions"],
            ["[Approvals](/approvals)", "Requests that wait for your decision"],
            ["[Atlas](/atlas)", "Chat and voice calls with the assistant (optional)"],
            ["[Mail](/correio)", "Your mail accounts in one inbox (optional)"],
            ["[Calendar](/calendario)", "Events, reminders and invites"],
            ["[Contacts](/contactos)", "People and organizations, and what was said"],
            ["[Activity](/activity)", "What changed on the board, newest first"],
            ["[Analytics](/analytics)", "Totals, cycle time and workload"],
            ["[Sentinel](/sentinela)", "Mandates, spend, events and `Stop everything`"],
            ["[Search](/search)", "Projects, tasks, notes, boards and tags"],
            ["[Settings](/settings)", "Agents, API keys, triage models, mail digest, tags, boards"],
          ],
        },
        {
          kind: "callout",
          tone: "teal",
          title: "Keep a copy",
          text: "`Print or save as PDF`, at the top of this page, opens the print dialog of your browser. The page is laid out for paper.",
        },
      ],
      help: [
        {
          kind: "bullets",
          items: [
            "The bar groups the pages by theme. What does not fit is under `More`.",
            "`⌘K` or `Ctrl+K` opens the palette: type part of a name and jump there.",
            "`New` has `New project` on every page, and `New board` and `New region` on the canvas.",
            "`?` opens this help, and `v` switches between canvas and list.",
          ],
        },
      ],
    },

    /* ------------------------------------------------------------------ canvas */
    {
      id: "canvas",
      label: "Canvas",
      title: "The canvas",
      intro: "Each cloud is a project. Its size, glow and pulse tell you how it is doing.",
      blocks: [
        {
          kind: "cards",
          items: [
            {
              title: "Size and glow",
              badge: "open work",
              text: "A cloud grows with its open tasks and gets denser, up to 40 tasks.",
            },
            {
              title: "Pulse",
              badge: "urgency",
              text: "It takes the color of the most urgent open task. Any `HITL` task makes it pulse as urgent.",
            },
            {
              title: "Ring",
              badge: "agents",
              text: "A turning ring means agents are working. The mark `AI n` says how many.",
            },
            {
              title: "Cover",
              badge: "image",
              text: "Each project can have a picture. Drag it in, paste it or choose a file.",
            },
          ],
        },
        {
          kind: "steps",
          items: [
            {
              title: "Move",
              text: "Drag a cloud, board, tag or region. The position saves itself a moment after you let go.",
            },
            {
              title: "Connect",
              text: "Point at a cloud and **four dots** appear, one on each side. Drag from any dot and let go anywhere on the other cloud.",
            },
            {
              title: "Edit a line",
              text: "Double-click it, or select it and press `Enter`. Choose its type, such as `Depends on` or `Blocks`, the `Line style`, the `Color` and the `Thickness`.",
            },
            { title: "Cut a line", text: "Select it and press `Delete` or `Backspace`." },
            {
              title: "Group with boards and tags",
              text: "A **board** is a card you connect to projects. A **tag** is a label on a project. Click either one to light up its projects. `Esc` clears the focus.",
            },
            {
              title: "Mark an area",
              text: "`New region` draws a tinted box behind the clouds, with a title. Resize it by its corners.",
            },
            {
              title: "See everything",
              text: "`View all`, or the `0` key, zooms out as far as the names can still be read. Press it again to fit every project. The app remembers your view, separately for the phone and the computer.",
            },
          ],
        },
        {
          kind: "table",
          head: ["Line", "Looks like", "Means"],
          rows: [
            [
              "Project to project",
              "depends on the type you choose",
              "How two projects relate. You can edit it and cut it.",
            ],
            [
              "Board to project",
              "dashed, in the board's color",
              "The project is on that board. Cutting the line takes it off.",
            ],
            [
              "Tag to project",
              "thin and dotted",
              "The project has that tag. Change it in the project's panel.",
            ],
          ],
        },
      ],
      help: [
        {
          kind: "bullets",
          items: [
            "A cloud grows with its open tasks. The pulse shows the most urgent one, and a turning ring means agents are working.",
            "**Move**: drag. **Connect**: point at a cloud, drag from one of the **four dots** and let go on another cloud.",
            "**Edit a line**: double-click, or `Enter` when it is selected. **Cut it**: `Delete` or `Backspace`.",
            "Click a board or a tag to light up its projects. `Esc` clears the focus.",
            "`View all`, or `0`, zooms out. Press it again to fit every project.",
          ],
        },
      ],
    },

    /* ---------------------------------------------------------------- projects */
    {
      id: "projects",
      label: "Projects",
      title: "The project panel",
      intro: "Click a cloud to open what the project is and what is left to do.",
      blocks: [
        {
          kind: "text",
          text: "On a computer the panel has two columns: the project on the left and its tasks on the right. On a narrow screen it shows one at a time, with `Summary` and `Work` at the top. The address of an open panel can be saved or reloaded.",
        },
        {
          kind: "cards",
          items: [
            {
              title: "Phase",
              badge: "where it stands",
              text: "From idea through discovery, proposal, build, review and launch to maintenance, or paused. The line **Where we are / next** says it in words. `Phase history` keeps every change.",
            },
            {
              title: "Context and goals",
              badge: "for agents",
              text: "Written in Markdown. An agent that reads the project gets exactly this text.",
            },
            {
              title: "Repositories and links",
              badge: "references",
              text: "GitHub repositories and other addresses that belong to the project.",
            },
            {
              title: "Reports",
              badge: "results",
              text: "Long Markdown reports from agents, version by version. Older versions are marked as superseded.",
            },
            {
              title: "Notes",
              badge: "log",
              text: "A dated journal with categories (`Note`, `Decision`, `Meeting`, `Idea`, `Problem`) and tags. `Dictate` writes what you say, if your browser supports it.",
            },
            {
              title: "People and conversations",
              badge: "contacts",
              text: "Who is involved, and the calls, meetings and messages you logged with them.",
            },
          ],
        },
        {
          kind: "bullets",
          items: [
            "**Add several tasks**: press `Add tasks`, or `n`, and write one task per line. Start a line with `!!` for urgent, `!` for high or `~` for low. End it with `@` and a name to assign it, `#hitl` to mark it as waiting for a person, or a date such as `2026-09-30`.",
            "**Order**: `Sort` changes the order. The default is `Urgency`.",
            "**Whose tasks**: `All`, `Only mine` and `Only agents` filter by who created them.",
            "**Finished tasks** move to `Done (n)`, below the open ones.",
            "**Bulk actions**: tick several tasks to change their `Status…` or `Priority…`, or to delete them.",
            "**Look**: `Node appearance`, at the end of the left column, has the cover, its opacity and the node's status.",
            "**Archive**: `Archive` at the top takes the project off the canvas.",
          ],
        },
      ],
      help: [
        {
          kind: "bullets",
          items: [
            "Click a cloud to open its panel. On a narrow screen, `Summary` and `Work` switch between the project and its tasks.",
            "Agents read `Context` and `Goals`, so write them for someone new.",
            "`Add tasks`, or `n`: one task per line. `!!` urgent, `!` high, `~` low, `@` and a name, `#hitl`, a date.",
            "Set the phase and **Where we are / next**. Reports, notes, links and people are in the same column.",
            "Finished tasks move to `Done (n)`.",
          ],
        },
      ],
    },

    /* ------------------------------------------------------------------- tasks */
    {
      id: "tasks",
      label: "Tasks",
      title: "Tasks",
      intro: "What each status and priority means, and how the order is decided.",
      blocks: [
        {
          kind: "lifecycle",
          title: "The life of a task",
          states: [
            { name: "To triage", tone: "muted", text: "No project yet. It waits in Triage." },
            { name: "To do", tone: "muted", text: "Ready to start." },
            { name: "In progress", tone: "orange", text: "Someone, or an agent, is on it." },
            { name: "In review", tone: "orange", text: "Finished, and waiting for a check." },
            { name: "Done", tone: "teal", text: "Closed. It counts in the analytics." },
          ],
        },
        {
          kind: "bullets",
          items: [
            "`Blocked` means someone cannot go on. `Canceled` closes a task without counting it as done.",
            "**Priorities** are `Urgent`, `High`, `Medium` and `Low`.",
            "**Default order**: tasks that block an agent come first, then priority, then the nearest deadline, then the oldest.",
            "**Deadlines** count down in minutes, then hours, then days. They use the time zone of the install.",
            "**Subtasks** are normal tasks under another one. The parent shows how many are done, such as `2/3`.",
            "**Attachments** can be images, files or links, up to 10 MB each. Large images are resized in your browser.",
            "**Delete** can be undone with `Undo`, right after.",
          ],
        },
        {
          kind: "table",
          head: ["Finished tasks", "What happens"],
          rows: [
            ["Marked done by mistake", "Press `Undo`, or the round button again"],
            ["7 days after they are done or canceled", "They move to the archive"],
            [
              "When the archive job runs",
              "The files of archived tasks are deleted. The task and its history stay.",
            ],
            ["`Restore` in the archive", "The task comes back. Its deleted files do not."],
          ],
        },
      ],
      help: [
        {
          kind: "lifecycle",
          title: "The life of a task",
          states: [
            { name: "To triage", tone: "muted", text: "No project yet." },
            { name: "To do", tone: "muted", text: "Ready to start." },
            { name: "In progress", tone: "orange", text: "Someone is on it." },
            { name: "In review", tone: "orange", text: "Waiting for a check." },
            { name: "Done", tone: "teal", text: "Closed." },
          ],
        },
        {
          kind: "bullets",
          items: [
            "The default order puts tasks that block an agent first, then priority, then the nearest deadline.",
            "`Undo` appears after you finish or delete a task.",
            "Tasks go to the archive 7 days after they are done or canceled. `Restore` brings back the task, not its files.",
          ],
        },
      ],
    },

    /* -------------------------------------------------------------------- list */
    {
      id: "list",
      label: "List and Triage",
      title: "The list and Triage",
      intro: "Every task in one table, and a place for tasks that arrive without a project.",
      blocks: [
        {
          kind: "text",
          text: "The [List](/?view=list) starts with open work, most urgent first. Its filters are part of the address, so a filtered list is a link you can save. On a narrow screen they are behind `Filters`, or `More filters`.",
        },
        {
          kind: "table",
          head: ["Filter", "What it does"],
          rows: [
            ["`Search tasks`", "Looks in the title, the project and the assignee"],
            ["`Project`, `Assignee`", "One value, or the tasks without one"],
            ["`Tag`, `Board`", "Only the projects in that group"],
            ["`Created by`", "`All`, `Only mine` or `Only agents`"],
            ["`Status`", "One or more statuses"],
            ["`Show`", "`HITL` for tasks that wait for you, or `Archive` for archived tasks"],
            ["`Sort by`", "`Urgency`, name, created, updated or deadline"],
          ],
        },
        {
          kind: "bullets",
          items: [
            "**The square box** at the start of a row selects it. **The round button** at the end completes it.",
            "With rows selected you can change their status or priority, delete them, or use `Share selection` to make a guest link with only those tasks.",
            "**Triage** holds tasks without a project, usually from the webhook. Choose a project for each one and press `Move to project…`.",
            "**Archive** lists old tasks, with `Restore`. `Purge now` deletes the files of archived tasks without waiting for the nightly job.",
          ],
        },
      ],
      help: [
        {
          kind: "bullets",
          items: [
            "Filters are part of the address: save the link to keep a filtered list.",
            "The square box selects a row, and the round button completes it.",
            "Select several rows to change them together, or to share only those with `Share selection`.",
            "**Triage** holds tasks without a project. `Move to project…` files them.",
          ],
        },
      ],
    },

    /* --------------------------------------------------------------- approvals */
    {
      id: "approvals",
      label: "Approvals",
      title: "Approvals",
      intro: "When an agent cannot decide on its own, the question comes here.",
      blocks: [
        {
          kind: "flow",
          title: "A request, step by step",
          steps: [
            { label: "Ask", text: "The agent sends a question, with options if it has them." },
            { label: "Wait", text: "The task is marked `HITL` and the agent stops." },
            { label: "Decide", text: "You read the context and press the option you want." },
            { label: "Go on", text: "The answer is on the task, and the agent can continue." },
          ],
        },
        {
          kind: "bullets",
          items: [
            "[Approvals](/approvals) lists every open request and updates live.",
            "Each card has what you need to decide: the agent's context, a link to the task, and its options as buttons. When it only asks yes or no, the buttons are `Approve` and `Reject`.",
            "The same buttons are in the task's panel and, for a request without a project, in Triage.",
            "To answer in words, write in the field and press `Reply`. What you write there also goes with the option you press.",
            "Each decision is recorded, with when and how it was made. A request can be decided only once.",
            "If you connected mail to Atlas, its requests to read mail are on the same page. You choose how much it can read, and for how long.",
          ],
        },
        {
          kind: "callout",
          tone: "terracotta",
          title: "Who may decide",
          text: "You, in the app. An API key can decide only if it has the separate scope `approvals:decide`; `agent:act` is not enough. Give that scope only to an assistant that passes on your own answer. No key can decide a request it made itself, and keys made from a mandate can never decide.",
        },
      ],
      help: [
        {
          kind: "bullets",
          items: [
            "An agent that needs a decision files a request and stops. Press one of its options, `Approve`, `Reject` or `Reply`.",
            "The number beside `Approvals` in the bar counts the open requests.",
            "Through the API, only a key with the scope `approvals:decide` can decide.",
          ],
        },
      ],
    },

    /* ------------------------------------------------------------ control room */
    {
      id: "control-room",
      label: "Control room",
      title: "Control room, activity, analytics and search",
      intro: "The pages that tell you what is going on.",
      blocks: [
        {
          kind: "cards",
          items: [
            {
              title: "Today",
              badge: "control room",
              text: "Today's events from the calendar and how many messages are unread.",
            },
            {
              title: "Waiting on me",
              badge: "control room",
              text: "Approval requests and blocked tasks. From 5 on, it says `queue full`.",
            },
            {
              title: "For me",
              badge: "control room",
              text: "Your open tasks, with overdue ones and today's first.",
            },
            {
              title: "Projects",
              badge: "control room",
              text: "Projects with open work. `Stalled` means nothing was done for 7 days or more.",
            },
          ],
        },
        {
          kind: "bullets",
          items: [
            "The [Control room](/sala) opens after you sign in and updates live.",
            "[Activity](/activity) is the log: who or which agent did what, newest first.",
            "[Analytics](/analytics) shows totals, the median cycle and the workload of each assignee over 7, 30 or 90 days.",
            "[Search](/search) looks in projects, tasks, notes, boards and tags. Type at least two characters.",
          ],
        },
      ],
      help: [
        {
          kind: "bullets",
          items: [
            "The [Control room](/sala) shows today, what waits for you, your tasks and the projects with open work.",
            "[Activity](/activity) is the log, and [Analytics](/analytics) the numbers over 7, 30 or 90 days.",
            "[Search](/search) looks in projects, tasks, notes, boards and tags.",
          ],
        },
      ],
    },

    /* ----------------------------------------------------------------- sharing */
    {
      id: "sharing",
      label: "Sharing",
      title: "Sharing with guests",
      intro: "Give someone part of the work without giving them an account.",
      blocks: [
        {
          kind: "steps",
          items: [
            {
              title: "Create the link",
              text: "Press `Share` in a project to share its open tasks, or select tasks in the list and press `Share selection`. Give the link a name.",
            },
            {
              title: "Choose how long it lasts",
              text: "Under `Expiry`: 3 hours, 24 hours, 7 days, 30 days or `Never`. A link lasts **30 days** unless you choose something else. With notes allowed, the default is 3 hours.",
            },
            {
              title: "Choose what the guest can do",
              text: "`Allow completing tasks`, and for a project also `Allow notes (read + write)`. They are separate: you can allow one and not the other.",
            },
            {
              title: "Copy it",
              text: "The address is shown **once**. The app stores only a fingerprint of it, so nobody can look it up later.",
            },
            {
              title: "Take it back",
              text: "`Revoke` in the same dialog stops the link at once. The list also shows how often each link was used.",
            },
          ],
        },
        {
          kind: "bullets",
          items: [
            "The guest sees the title, description, status, priority and deadline of the shared tasks. They do not see agent names, your notes or other projects, unless you allowed notes on that project.",
            "Read the descriptions before you share: the guest can read them too.",
            "A guest can edit and delete only the notes they wrote with that link, and reopen only the tasks they completed with it.",
            "A link that was revoked, has expired or never existed shows the same page.",
            "Guest links need `SHARE_TOKEN_PEPPER` on the server.",
            "Agents can read and write the notes of a link over HTTP, at `/api/share/<token>/notes`. The limits are 60 reads and 20 writes a minute.",
          ],
        },
        {
          kind: "callout",
          tone: "terracotta",
          title: "The link is a credential",
          text: "Whoever has it gets in. Make one link per person, keep it short-lived and revoke it when the work is done.",
        },
      ],
      help: [
        {
          kind: "bullets",
          items: [
            "`Share` in a project, or `Share selection` in the list, makes a link for someone without an account.",
            "A link lasts 30 days unless you choose something else, or 3 hours when notes are allowed.",
            "The address is shown once. `Revoke` stops it at once.",
            "The guest sees only the shared tasks, descriptions included.",
          ],
        },
      ],
    },

    /* ------------------------------------------------------------------ agents */
    {
      id: "agents",
      label: "Agents and keys",
      title: "Agents and keys",
      intro: "How an agent gets in, and which kind of key to give it.",
      blocks: [
        {
          kind: "table",
          head: ["Compare", "Mandate key", "Global key"],
          rows: [
            ["Made in", "[Sentinel](/sentinela)", "[Settings](/settings)"],
            ["Works on", "the projects you tick", "every project"],
            ["Limited by", "capabilities, budget and an end date", "its scopes"],
            ["Used for", "MCP", "the webhook and the agent API"],
            ["Give it to", "any agent", "only systems you fully trust"],
          ],
        },
        {
          kind: "table",
          head: ["Scope of a global key", "What it allows"],
          rows: [
            [
              "`ingest`",
              "Create tasks through the webhook, and update the ones this key created or its agent is assigned to",
            ],
            ["`agent:read`", "Read tasks, projects, the calendar and the briefing"],
            ["`agent:act`", "Comment, change and delegate tasks, write notes and events"],
            ["`approvals:decide`", "Decide approval requests for you. Off unless you tick it."],
            [
              "`tasks:any`",
              "With `ingest`: update any task, for a job that keeps statuses in step. Off unless you tick it.",
            ],
          ],
        },
        {
          kind: "bullets",
          items: [
            "**Create a global key**: in [Settings](/settings), under `API keys`, name it, tick its scopes and press `Create key`. The key is shown once.",
            "**Revoke it**: `Revoke`, then `Revoke key`. It stops working on the next request.",
            "**Name keys after who uses them**. The name appears in the activity log as the author.",
            "**Delegate**, if you run Hermes: open a task and use `Delegate to`, add `Instructions (optional)` and press `Delegate`. The app sends the task and the project's context to your Hermes server. `Cancel delegation` takes it back.",
            "**Results**: a finished task shows the agent's result in Markdown. Progress appears as comments in the activity log.",
          ],
        },
        {
          kind: "callout",
          tone: "terracotta",
          title: "Keep keys out of files you share",
          text: "Put a key in an environment variable or a secrets manager, never in a repository. No agent ever needs the Supabase service key.",
        },
      ],
      help: [
        {
          kind: "bullets",
          items: [
            "**Mandate key**: made in [Sentinel](/sentinela) for one agent, on the projects you tick. Use it for MCP.",
            "**Global key**: made in [Settings](/settings), works on every project within its scopes. Only for systems you trust.",
            "Scopes: `ingest`, `agent:read`, `agent:act`, `approvals:decide` and `tasks:any`. Tick only what the system needs.",
            "A key is shown once. `Revoke` stops it on the next request.",
          ],
        },
      ],
    },

    /* ---------------------------------------------------------------- mandates */
    {
      id: "mandates",
      label: "Mandates",
      title: "Mandates",
      intro: "Your written permission to one agent: where, what, how much and until when.",
      blocks: [
        {
          kind: "flow",
          title: "A new mandate",
          steps: [
            {
              label: "Template",
              text: "In [Sentinel](/sentinela), press `New mandate` and choose a template. It brings capabilities, models, a budget and a last day, which you can change. Templates that need the model gateway are switched off until you set it up.",
            },
            { label: "Agent", text: "Choose the agent it is for." },
            { label: "Projects", text: "Tick the projects. None is ticked for you." },
            {
              label: "Key",
              text: "Press `Create and generate key`. The key is shown once.",
            },
          ],
          note: "The agent must exist first. Add it in [Settings](/settings), under `Agents`.",
        },
        {
          kind: "table",
          head: ["Capability", "What the agent can do"],
          rows: [
            ["`project.read`, `task.read`", "Read the project and its tasks"],
            ["`task.write`", "Create tasks, and change the ones it created or was given"],
            ["`note.write`", "Comment on tasks"],
            ["`report.write`, `check.report`", "Attach reports, and report the result of a check"],
            ["`phase.write`", "Change the project's phase"],
            ["`approval.request`", "Ask you for a decision"],
            ["`session.open`", "Report its work sessions"],
            [
              "`calendar.read`, `calendar.write`",
              "Read and change your calendar. No template includes them.",
            ],
          ],
        },
        {
          kind: "table",
          head: ["Button", "What it does"],
          rows: [
            ["`Pause`", "Stops its keys at once. You give a reason."],
            ["`Resume`", "Makes it active again. Only you can."],
            ["`Extend`", "Adds 30 or 90 days, up to 366 days from the day it was created"],
            ["`Edit budget`", "Changes the limits per day, per month and in tokens per minute"],
            ["`New key`", "Makes a new key and turns off the old ones"],
            ["`Revoke`", "Ends the mandate for good"],
          ],
        },
        {
          kind: "bullets",
          items: [
            "A mandate lasts 30 days by default, or 90 for a recurring check.",
            "A mandate on the API meter needs a budget and a list of models with known prices. These come from the LLM gateway (optional). A mandate on a subscription has no budget in euros.",
            "Deciding approvals, and changing mandates or keys, is never a capability.",
            "Every change is written to the audit log.",
          ],
        },
      ],
      help: [
        {
          kind: "bullets",
          items: [
            "A mandate says which projects an agent can use, what it can do, how much it can spend and until when.",
            "[Sentinel](/sentinela), `New mandate`: template, agent, projects, then `Create and generate key`. The key is shown once.",
            "`Pause` stops it at once, and only you can `Resume`. `New key` replaces the key. `Revoke` is final.",
          ],
        },
      ],
    },

    /* ---------------------------------------------------------------- sentinel */
    {
      id: "sentinel",
      label: "Sentinel",
      title: "Sentinel and the stop button",
      intro: "What agents cost, what they did, and how to stop them all.",
      blocks: [
        {
          kind: "text",
          text: "The [Sentinel](/sentinela) page always works: mandates, sessions and `Stop everything` need nothing extra. The Sentinel **worker** is an optional process that checks every minute and pauses a mandate when something is wrong. It can never resume one.",
        },
        {
          kind: "cards",
          items: [
            {
              title: "Spend",
              badge: "gateway",
              text: "What the mandates spent today and this month, by provider, agent and project. It needs the LLM gateway.",
            },
            {
              title: "Events",
              badge: "worker",
              text: "What the worker found and what it did. `Mark resolved` closes an event.",
            },
            {
              title: "Heartbeats",
              badge: "worker",
              text: "Whether the background services are alive. No signal for 15 minutes counts as down.",
            },
            {
              title: "Sessions",
              badge: "coding agents",
              text: "The last work session each mandate reported.",
            },
          ],
        },
        {
          kind: "table",
          head: ["The worker sees", "What it does"],
          rows: [
            ["A mandate at 100% of its budget", "Pauses it and alerts you"],
            ["3 refused requests in 10 minutes, outside the mandate", "Pauses it and alerts you"],
            ["The same task worked over and over, or a flood of new tasks", "Pauses it"],
            ["A service down for 15 minutes", "Alerts you"],
          ],
        },
        {
          kind: "steps",
          items: [
            {
              title: "Stop everything",
              text: "Press `Stop everything`, type the word the dialog asks for and confirm with `Stop everything now`.",
            },
            {
              title: "What stops",
              text: "Every active mandate is paused, every global key is suspended and the gateway keys are turned off.",
            },
            {
              title: "What does not",
              text: "An agent that calls a model with a provider key of its own keeps spending. Stop that at the provider.",
            },
            {
              title: "Start again",
              text: "`Resume` each mandate you still want. The page also offers to reactivate the global keys.",
            },
          ],
        },
        {
          kind: "callout",
          tone: "orange",
          title: "Before you resume",
          text: "If the worker paused a mandate, read its event first. If the cause is still there, it will be paused again within a minute. A mandate for your own coding sessions is only watched, never paused by the worker.",
        },
      ],
      help: [
        {
          kind: "bullets",
          items: [
            "`Stop everything` pauses every mandate and suspends every global key. It asks you to type a word first.",
            "It does not stop an agent that uses its own provider key. Set limits at the provider too.",
            "The worker (optional) pauses a mandate that reaches its budget, or keeps asking for things outside it. Only you can `Resume`.",
          ],
        },
      ],
    },

    /* --------------------------------------------------------------------- mcp */
    {
      id: "mcp",
      label: "Connect with MCP",
      title: "Connect an agent with MCP",
      intro:
        "Claude Code, opencode or any other MCP client can read and write tasks with a mandate key.",
      blocks: [
        {
          kind: "steps",
          items: [
            {
              title: "Create a mandate",
              text: "See [Mandates](#mandates). Tick only the projects the agent needs.",
            },
            {
              title: "Store the key",
              text: "Put it in the environment variable `TORRELUME_KEY` on the machine where the agent runs.",
            },
            {
              title: "Add the server",
              text: "Use one of the examples below. The address is this install's.",
            },
            {
              title: "Test it",
              text: "Ask the agent to call `project_get` with no arguments. It lists the projects of the mandate.",
            },
          ],
        },
        { kind: "code", label: "Claude Code", text: SAMPLES.mcpClaude },
        { kind: "code", label: "opencode (opencode.json)", text: SAMPLES.mcpOpencode },
        {
          kind: "table",
          head: ["Tool", "Capability", "What it does"],
          rows: [
            ["`project_get`", "`project.read`", "Context, goals, phase, open tasks and reports"],
            ["`task_list`", "`task.read`", "The tasks of a project, with filters"],
            ["`task_create`", "`task.write`", "A new task, never `urgent`, at most 20 an hour"],
            ["`task_update`", "`task.write`", "Changes a task it created or was given"],
            ["`task_comment`", "`note.write`", "A progress comment"],
            ["`report_attach`", "`report.write`", "A long Markdown report, with versions"],
            ["`phase_set`", "`phase.write`", "The phase and its note, with a link as evidence"],
            [
              "`approval_request`",
              "`approval.request`",
              "A question for you, at most 3 open at a time",
            ],
            [
              "`calendar_list`, `calendar_create`, `calendar_update`, `calendar_cancel`",
              "`calendar.read`, `calendar.write`",
              "Your calendar",
            ],
          ],
        },
        {
          kind: "bullets",
          items: [
            "A refusal says why, for example `project_not_in_mandate`, `capability_missing` or `mandate_paused`.",
            "The limits are 120 requests a minute per key and 240 per mandate.",
            "Retrying is safe with the same `idempotency_key`: the agent gets the first result again.",
          ],
        },
      ],
      help: [
        {
          kind: "bullets",
          items: [
            "Create a mandate, put its key in `TORRELUME_KEY` and point the client to `{site}/api/mcp`.",
            "Test it with `project_get`, which lists the projects of the mandate.",
            "A refusal says why, for example `capability_missing`.",
          ],
        },
        { kind: "code", label: "Claude Code", text: SAMPLES.mcpClaude },
      ],
    },

    /* --------------------------------------------------------------------- api */
    {
      id: "api",
      label: "Webhook and API",
      title: "The webhook and the agent API",
      intro: "For scripts, automation tools and assistants, with a global key.",
      blocks: [
        {
          kind: "text",
          text: "**The webhook** takes one JSON message per request, up to 64 KB. The `type` is `task.create`, `task.update`, `approval.request` or `note`. A task without a `project` goes to Triage.",
        },
        { kind: "code", label: "Create a task", text: SAMPLES.ingest },
        {
          kind: "table",
          head: ["Answer", "Meaning"],
          rows: [
            ["`201`", "Created, with the `task_id`"],
            ["`200`", "Updated, or the note was added"],
            [
              "`200` with `replayed`",
              "Same `idempotency_key` and same body: nothing was duplicated",
            ],
            ["`409`", "Same `idempotency_key` with another body"],
            ["`401`, `403`", "Wrong key, or a scope is missing"],
            ["`413`, `422`", "Too large, or the message is not valid"],
          ],
        },
        {
          kind: "table",
          head: ["Agent API", "Scope", "What it does"],
          rows: [
            [
              "`GET /api/agent/briefing`",
              "`agent:read`",
              "Open approvals, urgent tasks, deadlines within 48 hours and counts per project",
            ],
            ["`GET /api/agent/projects`", "`agent:read`", "The projects, with their open counts"],
            [
              "`GET /api/agent/tasks`",
              "`agent:read`",
              "Tasks, filtered by `status`, `project`, `assignee` or `hitl`, at most 200",
            ],
            [
              "`GET /api/agent/tasks/<id>`",
              "`agent:read`",
              "One task, with its context and recent events",
            ],
            ["`PATCH /api/agent/tasks/<id>`", "`agent:act`", "Change the task"],
            [
              "`POST /api/agent/tasks/<id>/comment`",
              "`agent:act`",
              "Add a comment. `/status` and `/delegate` work the same way.",
            ],
            [
              "`POST /api/agent/tasks/<id>/approve`",
              "`approvals:decide`",
              "Decide an approval request",
            ],
            ["`POST /api/agent/projects/<ref>/notes`", "`agent:act`", "Write a project note"],
            ["`GET /api/agent/calendar/events`", "`agent:read`", "Events in a period"],
          ],
        },
        { kind: "code", label: "Read the briefing", text: SAMPLES.briefing },
        {
          kind: "bullets",
          items: [
            "`GET /api/health` needs no key. It answers `200` while the database responds and `503` when it does not, so any uptime monitor can watch it.",
            "With an `agent:read` key a caller reads every project. For anyone else's agent, use a mandate key.",
            "The limits are 240 requests a minute per key, and 30 urgent tasks or approval requests an hour. Above them the answer is `429`.",
          ],
        },
      ],
      help: [
        {
          kind: "bullets",
          items: [
            "`POST /api/webhooks/ingest` creates and updates tasks, with a key that has the scope `ingest`.",
            "The same `idempotency_key` with the same body never creates a second task.",
            "`/api/agent/…` reads with `agent:read`, acts with `agent:act` and decides with `approvals:decide`.",
            "`GET /api/health` is open to uptime monitors.",
          ],
        },
      ],
    },

    /* ------------------------------------------------------------------- atlas */
    {
      id: "atlas",
      label: "Atlas",
      title: "Atlas, the assistant (optional)",
      intro:
        "Three separate parts: triage of urgent tasks, a chat and voice calls. Turn on only what you want.",
      blocks: [
        {
          kind: "flow",
          title: "From an urgent task to your phone",
          steps: [
            { label: "Task", text: "A task becomes urgent, or an agent is blocked." },
            { label: "Triage", text: "A model reads it and gives a verdict." },
            { label: "Verdict", text: "`critical`, `notify` or `ignore`." },
            {
              label: "Alert",
              text: "`critical` reaches you on Telegram at once. `notify` waits for the next briefing.",
            },
          ],
          note: "The same task is not triaged twice within 6 hours.",
        },
        {
          kind: "bullets",
          items: [
            "**Models**: under `Atlas triage models` in [Settings](/settings), choose a `Primary` and a `Fallback`. `Test` makes a real call and shows its time and cost.",
            "**Quiet hours**: the setting `ATLAS_QUIET_HOURS`, 23:00 to 08:00 by default, in the time zone of the install. During them the model is told that only production incidents are critical.",
            "**What triage sends out**: the task, with its description, and the name of its project go to the model provider you chose.",
            "**Chat**: the [Atlas](/atlas) page talks to your own Hermes server. If Atlas wants to run a command that needs your permission, the page shows the command and asks.",
            "**Voice**: `Call Atlas` opens the call screen, and the call starts when you press `Call`. Atlas reads back what it is about to do and waits for your yes.",
            "**Call limits**: 30 minutes per call, 120 minutes a day and €30 a month, unless you change `ATLAS_CALL_MAX_MINUTES`, `ATLAS_CALL_DAY_MINUTES` or `ATLAS_CALL_MONTH_EUR`.",
            "**Record**: `Calls` keeps the transcript, the tools used and the cost of each call. You can delete a call.",
          ],
        },
        {
          kind: "callout",
          tone: "orange",
          title: "Two models, two jobs",
          text: "The model that triages tasks is chosen in Settings. The model Atlas speaks with is set on your Hermes server.",
        },
      ],
      help: [
        {
          kind: "bullets",
          items: [
            "**Triage**: a model reads urgent and blocked tasks. `critical` alerts you on Telegram; `notify` waits for the briefing.",
            "**Chat**: the [Atlas](/atlas) page, connected to your own Hermes server.",
            "**Voice**: `Call Atlas`. It reads each action back and waits for your yes.",
            "Choose the triage models in [Settings](/settings).",
          ],
        },
      ],
    },

    /* -------------------------------------------------------------------- mail */
    {
      id: "mail",
      label: "Mail",
      title: "Mail (optional)",
      intro: "All your mail accounts in one inbox, next to the projects they belong to.",
      blocks: [
        {
          kind: "steps",
          items: [
            {
              title: "Add an account",
              text: "In [Mail](/correio), open `Accounts` and press `Add account`. Any provider with IMAP and SMTP works. `Test connection` checks the settings.",
            },
            {
              title: "Use an app password",
              text: "Gmail and some other providers need an app password instead of your normal one. The app stores it encrypted, in the Vault of your Supabase project.",
            },
            {
              title: "Read and answer",
              text: "The inbox shows every account together. Open a message to use `Reply`, `Reply all`, `Forward`, `Archive` or `Flag`.",
            },
          ],
        },
        {
          kind: "bullets",
          items: [
            "**From mail to work**: `Create task` turns a message into a task. `Link to project` connects it to a project.",
            "**Remote images** stay blocked until you press `Show images`.",
            "**Drafts** save themselves in the account's own drafts folder.",
            "**Send later**: `Schedule send`. The timed job for scheduled mail must be running. A message that is more than 24 hours late is held, not sent.",
            "**Tags and rules**: `Rules` tag, move, link or mark new messages as read. They never delete, forward or answer.",
            "**Attachments**: up to 20 MB in one message.",
          ],
        },
        {
          kind: "callout",
          tone: "terracotta",
          title: "Atlas and your mail",
          text: "Atlas cannot read mail unless you allow it, account by account. It then asks for a window: only headers or also the content, for at most 2 hours. You decide each request, see what it read and can close the window at any time.",
        },
      ],
      help: [
        {
          kind: "bullets",
          items: [
            "`Accounts` and then `Add account`: any provider with IMAP and SMTP. Gmail needs an app password.",
            "`Create task` and `Link to project` connect a message to your work.",
            "`Schedule send` needs the timed jobs to be running.",
            "Atlas can read mail only in a window you allowed, for at most 2 hours.",
          ],
        },
      ],
    },

    /* ---------------------------------------------------------------- calendar */
    {
      id: "calendar",
      label: "Calendar",
      title: "Calendar",
      intro: "Your agenda in {app}, with an optional copy in the calendar you already use.",
      blocks: [
        {
          kind: "bullets",
          items: [
            "**Views**: `Week`, `Month` or a list of the next days.",
            "**New event**: press `New event` and give it a title, a date and a time, or choose `All day`. You can link it to a project or a task.",
            "**Participants** are your contacts. They stay in {app} and are not invited. After the meeting, `How did it go?` logs what was said.",
            "**Invites** (optional): with the `CALENDAR_…` settings, each event is emailed to the address in `CALENDAR_INVITE_TO`, so it also appears in your usual calendar. `Resend` sends the invite again.",
            "**Reminders** (optional) arrive on Telegram. They need the bot and the timed jobs.",
            "**Times** use the time zone of the install, set in `APP_TIMEZONE`.",
          ],
        },
        {
          kind: "callout",
          tone: "muted",
          title: "One way only",
          text: "Changes go from {app} to your other calendar. An event you create or move there does not come back.",
        },
      ],
      help: [
        {
          kind: "bullets",
          items: [
            "`New event` adds an event. Link it to a project or a task if you like.",
            "With the `CALENDAR_…` settings, each event is also emailed to your own calendar. Changes made there do not come back.",
            "Reminders arrive on Telegram, if it is set up.",
          ],
        },
      ],
    },

    /* ---------------------------------------------------------------- contacts */
    {
      id: "contacts",
      label: "Contacts",
      title: "Contacts",
      intro: "People, organizations and what you talked about.",
      blocks: [
        {
          kind: "bullets",
          items: [
            "**People and organizations**: `New person` and `New organization`. An organization can have email domains, so people are matched to it.",
            "**Import**: `Import` reads a Google Contacts CSV or a vCard file, such as one exported from an iPhone. The file is read in your browser, and you see what will change before it is saved. Existing people only get what they are missing.",
            "**Conversations**: `Log conversation` records a call, meeting, message or visit, with the next step. It can also create the follow-up task.",
            "**Call transcripts**: `Paste transcript` logs a call from its text. `Summarize` sends the text to the model chosen in Settings, or you write the summary yourself.",
            "**Projects**: add people to a project with their role. Their conversations appear in the project's panel.",
          ],
        },
        {
          kind: "callout",
          tone: "muted",
          title: "Personal data",
          text: "Contacts are other people's data, stored in your Supabase project. Keep what you need, and delete people you no longer work with.",
        },
      ],
      help: [
        {
          kind: "bullets",
          items: [
            "`New person`, `New organization`, or `Import` from Google Contacts (CSV) or a vCard file.",
            "`Log conversation` records a call or meeting, with its next step.",
            "Add people to a project to see their conversations in its panel.",
          ],
        },
      ],
    },

    /* ------------------------------------------------------------------- phone */
    {
      id: "phone",
      label: "On your phone",
      title: "On your phone",
      intro: "The same app, laid out for one hand.",
      blocks: [
        {
          kind: "bullets",
          items: [
            "**Install it**: open `{site}` in the phone's browser and choose Add to Home Screen. This needs HTTPS. Signing in with a code works inside the installed app.",
            "**The bar at the bottom** has `Control room`, `Approvals`, `Triage` and `More`. The list and the canvas are under `More`.",
            "**The canvas is for viewing** on a phone. You can move around, zoom and open projects. Moving clouds and drawing lines need a larger screen.",
            "**Voice calls** need the microphone, so the browser asks for permission the first time.",
            "**On a private network**, connect the phone to the VPN before you open the app.",
          ],
        },
      ],
      help: [
        {
          kind: "bullets",
          items: [
            "Open `{site}` and choose Add to Home Screen to install the app. This needs HTTPS.",
            "The list and the canvas are under `More`. On a phone the canvas is for viewing only.",
          ],
        },
      ],
    },

    /* --------------------------------------------------------------- shortcuts */
    {
      id: "shortcuts",
      label: "Shortcuts",
      title: "Keyboard shortcuts",
      intro: "On Windows and Linux, use Ctrl instead of ⌘.",
      blocks: [
        {
          kind: "keys",
          rows: [
            { keys: ["⌘", "K"], does: "Open the palette" },
            { keys: ["?"], does: "Open the help" },
            { keys: ["v"], does: "Switch between canvas and list" },
            { keys: ["0"], does: "Canvas: `View all`. Again: fit every project" },
            { keys: ["n"], does: "Project panel: `Add tasks`" },
            {
              keys: ["Enter"],
              does: "Open the focused project or task, or edit the selected line",
            },
            { keys: ["Delete", "Backspace"], does: "Cut the selected line" },
            { keys: ["⌘", "V"], does: "Paste an image as the cover" },
            { keys: ["Esc"], does: "Close the top window, or clear the focus on a board or tag" },
          ],
        },
      ],
      help: [
        {
          kind: "keys",
          rows: [
            { keys: ["⌘", "K"], does: "Open the palette" },
            { keys: ["?"], does: "Open this help" },
            { keys: ["v"], does: "Switch between canvas and list" },
            { keys: ["0"], does: "Canvas: `View all`" },
            { keys: ["n"], does: "Project panel: `Add tasks`" },
            { keys: ["Esc"], does: "Close the top window, or clear the focus" },
          ],
        },
      ],
    },

    /* ------------------------------------------------------------- maintenance */
    {
      id: "maintenance",
      label: "Maintenance",
      title: "Keeping it running",
      intro: "Timed jobs, updates and copies of your data.",
      blocks: [
        {
          kind: "table",
          head: ["Timed job", "How often", "What it does"],
          rows: [
            ["`/api/cron/calendar-remind`", "every minute", "Sends calendar reminders"],
            ["`/api/cron/mail-outbox`", "every minute", "Sends scheduled mail"],
            [
              "`/api/cron/mail-windows`",
              "every minute",
              "Tells you what Atlas read in a mail window that ended",
            ],
            ["`/api/cron/atlas-calls`", "every minute", "Closes voice calls that were cut off"],
            [
              "`/api/cron/gateway-reconcile`",
              "every minute",
              "Keeps the gateway keys in step with the mandates",
            ],
            ["`/api/cron/mail-rules`", "every 5 minutes", "Applies the mail rules to new messages"],
            [
              "`/api/cron/mail-digest`",
              "every 5 minutes",
              "Prepares the mail digest when it is due",
            ],
            [
              "`/api/cron/archive`",
              "once a day",
              "Archives tasks finished 7 days ago and deletes the files of archived tasks",
            ],
          ],
        },
        {
          kind: "bullets",
          items: [
            "Each job is a POST request with the value of `CRON_SECRET` in the header `X-Cron-Secret`. You only need the jobs of the integrations you use.",
            "**Updates**: when the server runs a newer version, an open page offers `Update`. It reloads the page, so save what you are typing first. `Later` hides the offer for 30 minutes.",
            "**Backups**: your data is in Supabase, in the database and in file storage. Back up both, and test that you can restore them. The app does not make backups.",
            "**Secrets** live in the server's environment. Never put a key in a file you commit.",
            "**Watch it**: point an uptime monitor at `{site}/api/health`.",
          ],
        },
      ],
      help: [
        {
          kind: "bullets",
          items: [
            "Reminders, scheduled mail and the archive run only if a scheduler calls `/api/cron/…`.",
            "When a new version is running, `Update` reloads the page. Save what you are typing first.",
            "Back up the database and the file storage of your Supabase project.",
          ],
        },
      ],
    },

    /* --------------------------------------------------------- troubleshooting */
    {
      id: "troubleshooting",
      label: "Troubleshooting",
      title: "When something goes wrong",
      intro: "The usual causes, and what to check first.",
      blocks: [
        {
          kind: "cards",
          items: [
            {
              title: "No sign-in code arrives",
              badge: "sign-in",
              text: "The page gives the same answer for every address. Check that `ADMIN_EMAIL` on the server is yours, then the email settings of your Supabase project and the spam folder.",
            },
            {
              title: "The email has a link, not a code",
              badge: "sign-in",
              text: "The email template in Supabase must show the code. `docs/self-hosting.md` has the text to use.",
            },
            {
              title: "The code is refused",
              badge: "sign-in",
              text: "Use the code from the newest email. `Resend code` works again when the countdown ends.",
            },
            {
              title: "`No access` after signing in",
              badge: "sign-in",
              text: "The account does not have the admin role yet. See [First steps](#start).",
            },
            {
              title: "`Environment not configured`",
              badge: "server",
              text: "The Supabase settings or `ADMIN_EMAIL` are missing on the server.",
            },
            {
              title: "The dot in the bar is orange",
              badge: "live updates",
              text: "The live connection dropped and is coming back. You can keep working. If it stays that way, reload the page.",
            },
            {
              title: "A guest link does not open",
              badge: "sharing",
              text: "It expired, was revoked, or the guest cannot reach your network. Create a new one.",
            },
            {
              title: "An agent is refused",
              badge: "agents",
              text: "Read the `reason` in the answer. Check in [Sentinel](/sentinela) that the mandate is active, has not expired and covers that project.",
            },
            {
              title: "Scheduled mail or a reminder did not go",
              badge: "timed jobs",
              text: "The scheduler is probably not calling the jobs. Check `CRON_SECRET` and see [Keeping it running](#maintenance).",
            },
            {
              title: "Triage says `unavailable`",
              badge: "models",
              text: "No model answered. Press `Test` under `Atlas triage models` in [Settings](/settings) to see the error.",
            },
          ],
        },
        {
          kind: "callout",
          tone: "teal",
          title: "Failures are shown",
          text: "If a change could not be saved, a message says so where you made it. If you see none, it was saved.",
        },
      ],
      help: [
        {
          kind: "bullets",
          items: [
            "**No sign-in code**: check `ADMIN_EMAIL` on the server and the email settings of Supabase.",
            "**`No access` after signing in**: the account does not have the admin role yet. See [First steps](#start).",
            "**The dot in the bar is orange**: live updates dropped and are coming back.",
            "**An agent is refused**: read the `reason`, and check its mandate in [Sentinel](/sentinela).",
            "**A reminder or scheduled mail did not go**: the timed jobs are not running.",
          ],
        },
      ],
    },
  ],
};
