# ADR-0017: projects can name GitHub repositories

Status: accepted, September 2026. Table: docs/01 §9.13.

**Context.** Every delegated card used the board's one working directory. A project needs its own repositories, and a task a way
to pick one.

**Decision.** The table `project_repos` holds at most two repositories per project; the first is the default. `tasks.repo_id` pins one, and
empty means the board's default. The delegation payload gains an optional `repo` with its name and URL. The bridge clones it once,
fetches before each card, cuts the worktree there and adds the top of the README to the brief. The server checks that the
repository belongs to the task's project.

**Consequences.** The worker's GitHub token needs write access to each repository. The token reaches `gh` through the environment
and is never written to `.git/config`.
