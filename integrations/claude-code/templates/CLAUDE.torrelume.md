# Torrelume: where tasks, plans and reports live

This repository's tasks, plans, project phase and reports live in Torrelume, not in files or artifacts.
Use the `torrelume` MCP tools for them.

- Start with `project_get` (no arguments lists your projects), then `task_list` for open work.
- Track work with `task_create`, `task_update` and `task_comment`. Pass `idempotency_key` on writes
  you might retry.
- Do not produce task lists, plans or status reports as artifacts or files. Long write-ups go to
  Torrelume with `report_attach`.
- When the project's phase changes, set it with `phase_set` and an https evidence link.
- For a decision only the owner can make, use `approval_request`, then stop and wait.
- The owner's agenda (only if the mandate holds `calendar.*`): `calendar_list`, `calendar_create`,
  `calendar_update`, `calendar_cancel`. A create or change can e-mail the owner an invitation.
- At the end of a session, record what changed and what is next with `task_comment` (or
  `report_attach`) on the task you worked on. If `TORRELUME_TASK_ID` is set, that is the session's task.
- If Torrelume is unreachable, say so and carry on. Never invent task ids.
