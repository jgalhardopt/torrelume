# Architecture decision records

Why the code is the way it is. Code comments cite these records by number and section, for example
`ADR-0024 D3`, so numbers and section labels never change. When a decision changes, the record gets an amendment
(`A1`, `A2`, …) or a new record replaces it.

| Record | Decision |
| --- | --- |
| [0001](0001-nextjs-react-flow.md) | Next.js App Router and React Flow |
| [0003](0003-hermes-kanban-as-the-worker-queue.md) | Delegation goes to a Hermes Kanban board |
| [0005](0005-atlas-is-a-separate-agent.md) | The assistant "Atlas" is a separate agent; triage runs in the app |
| [0006](0006-guest-tokens-server-side.md) | Share links are checked on the server |
| [0008](0008-project-media-tags-links-archive.md) | Covers, tags, links, attachments, archive, boards, notes |
| [0009](0009-atlas-write-surface.md) | A write surface on the Agent API |
| [0010](0010-llm-providers-and-app-settings.md) | Model providers as a registry, the choice as a setting |
| [0011](0011-guest-note-author-token.md) | A guest's notes belong to a token, not to a name |
| [0012](0012-ingest-idempotency-and-atomic-approval.md) | Idempotent ingest, atomic approval requests |
| [0013](0013-task-soft-delete.md) | Tasks are soft-deleted |
| [0014](0014-atomic-approval-decision.md) | An approval decision is one transaction |
| [0015](0015-email-otp-login.md) | Sign-in with a code by e-mail |
| [0016](0016-bridge-worktree-workspaces.md) | Delegated cards work in a git worktree |
| [0017](0017-project-repo-bridge.md) | Projects can name GitHub repositories |
| [0020](0020-control-room-on-your-own-server.md) | The control room, on your own server |
| [0021](0021-agent-workspace-and-sentinel.md) | Mandates, the Sentinel, MCP, two meters |
| [0022](0022-label-and-type-rules.md) | One type scale, sentence-case labels, pills for status only |
| [0023](0023-calendar-invites.md) | The calendar sends invitations; it does not connect to Google |
| [0024](0024-mail-panel.md) | A mail panel over IMAP and SMTP |
| [0025](0025-atlas-chat.md) | The chat page is an admin-only proxy |
| [0026](0026-agent-mail-access.md) | An agent reads mail only in a window you open |
| [0027](0027-contacts-and-conversations.md) | Contacts and conversations |
| [0028](0028-correio-v2.md) | Mail, second part: formatting, drafts, scheduling, tags, rules |
| [0029](0029-call-atlas.md) | Live voice calls with the assistant |
| [0030](0030-open-source-distribution.md) | How this repository is made |
| [0031](0031-key-scopes-and-task-ownership.md) | Key scopes, whose task it is, and what may interrupt you |
| [0032](0032-several-people.md) | Several people in one install: access per project and per part, money apart |

Numbers 0002, 0004, 0007, 0018 and 0019 are missing on purpose. They were about one install's hosting, about how the
private project was organized, or about a feature that is not part of this one.

These are shortened versions of the originals: the reasoning that still explains the code is here, and the history of
one person's install is not. "The owner" is the person whose install it is.
