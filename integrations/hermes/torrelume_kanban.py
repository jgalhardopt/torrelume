#!/usr/bin/env python3
"""torrelume_kanban.py — the Hermes webhook script behind the route `torrelume-kanban`.

Torrelume posts a signed JSON payload when a task is delegated, answered, commented or cancelled
(docs/02-API-CONTRACTS.md §6.1). Hermes checks the signature and runs this script with the payload
on stdin. It costs no model call: on success it prints `[SILENT]`, which tells Hermes to stop there.
On failure it exits non-zero, and the app records the delegation error on the task.

Payload fields used here:
  action (create | unblock | comment | cancel), task_id, title, description_md, priority,
  deadline_at, project{slug,name,context_md,goals_md}, repo{url,name}, assignee_profile,
  max_runtime, skills, external_ref, answer_md, note_md, reason, callback{ingest_url}

After `create` it writes the Kanban id back with `POST /api/agent/tasks/<id>/external-ref`.

Standard library only. One JSON log line to stderr per run.

Environment (the Hermes profile's `.env`):
  TORRELUME_BASE_URL     your install, e.g. https://torrelume.example.com (required for `create`)
  TORRELUME_API_KEY      gsk_… with the scope agent:act (required for `create`)
  TORRELUME_KANBAN_BOARD board slug, default `torrelume`
  TORRELUME_HERMES_BIN   hermes executable, default `hermes`
  TORRELUME_MAX_RUNTIME  runtime cap when the payload names none, default `2h`
  TORRELUME_WORKSPACE    Kanban workspace kind, default `worktree` (it inherits the board's default
                        working directory); `scratch` gives each card an empty folder
  TORRELUME_PRIORITY_MAP JSON, e.g. {"urgent":0,"high":1,"medium":2,"low":3}
  TORRELUME_HTTP_TIMEOUT seconds for the API call, default 15
  TORRELUME_CLI_TIMEOUT  seconds per `hermes kanban` call, default 60

Only when the task pins a GitHub repository (`payload.repo`):
  TORRELUME_REPOS_ROOT   where clones are cached, default `~/torrelume-repos`
  TORRELUME_GITHUB_TOKEN fine-grained token for clone and fetch. It is passed to those two commands
                        as GH_TOKEN/GITHUB_TOKEN and never written to `.git/config`
  TORRELUME_GH_BIN       gh executable, default `gh`

Usage:
  echo '<json>' | ./torrelume_kanban.py            # the payload on stdin
  echo '<json>' | ./torrelume_kanban.py --dry-run  # print the commands, touch nothing
"""

from __future__ import annotations

import json
import os
import re
import subprocess  # running the `hermes` CLI is the whole point
import sys
import time
import urllib.error
import urllib.request

VALID_ACTIONS = ("create", "unblock", "comment", "cancel")

# Task priority → `hermes kanban --priority <n>`. Override with TORRELUME_PRIORITY_MAP if your
# board uses another scale.
DEFAULT_PRIORITY_MAP = {"urgent": 1, "high": 2, "medium": 3, "low": 4}

# Marker at the top of every card, so `create` stays idempotent even with a Hermes that has no
# `--idempotency-key`, and so a worker knows which task it is working on.
MARKER_PREFIX = "torrelume-task:"


class ScriptError(RuntimeError):
    """Anything that must make the script exit non-zero."""


# --------------------------------------------------------------------------- env


def env(name: str, default: str = "") -> str:
    return (os.environ.get(name) or default).strip()


def priority_map() -> dict:
    raw = env("TORRELUME_PRIORITY_MAP")
    if not raw:
        return dict(DEFAULT_PRIORITY_MAP)
    try:
        parsed = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise ScriptError(f"TORRELUME_PRIORITY_MAP is not valid JSON: {exc}") from exc
    if not isinstance(parsed, dict):
        raise ScriptError("TORRELUME_PRIORITY_MAP must be a JSON object")
    return parsed


# ------------------------------------------------------------------------- repo

# `owner/name`, as the app stores it. The name becomes a directory under TORRELUME_REPOS_ROOT and an
# argument of `gh`, so a traversal, a stray slash or a leading dash is refused before any I/O.
REPO_NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9-]*/(?!\.{1,2}$)[A-Za-z0-9_.][A-Za-z0-9_.-]*$")

README_CANDIDATES = ("README.md", "readme.md", "README.MD", "Readme.md", "README")
README_MAX_LINES = 30


def repos_root() -> str:
    return os.path.expanduser(env("TORRELUME_REPOS_ROOT", "~/torrelume-repos")).rstrip("/")


def repo_clone_path(repo_name: str) -> str:
    """`owner/name` → `${TORRELUME_REPOS_ROOT}/owner__name` (ADR-0017)."""
    return os.path.join(repos_root(), repo_name.replace("/", "__"))


def gh_env() -> dict | None:
    """`gh`/`git` env with the fine-grained token, or `None` to inherit unchanged.

    The token is exported to the subprocess only — never persisted to `.git/config`
    (`gh repo clone` wires an `https://` remote and auths through the helper)."""
    token = env("TORRELUME_GITHUB_TOKEN")
    if not token:
        return None
    merged = dict(os.environ)
    merged["GH_TOKEN"] = token
    merged["GITHUB_TOKEN"] = token
    return merged


def parse_repo(payload: dict) -> dict | None:
    """Validate `payload.repo`; `None` when absent. Raises `ScriptError` when malformed."""
    repo = payload.get("repo")
    if repo is None:
        return None
    if not isinstance(repo, dict):
        raise ScriptError("payload.repo must be an object")
    name = str(repo.get("name") or "").strip()
    url = str(repo.get("url") or "").strip()
    if not REPO_NAME_RE.match(name):
        raise ScriptError(f"payload.repo.name is not 'owner/name': {name!r}")
    if url != f"https://github.com/{name}":
        raise ScriptError(f"payload.repo.url is not https://github.com/{name}: {url!r}")
    return {"name": name, "url": url}


def read_readme_excerpt(clone: str, max_lines: int = README_MAX_LINES) -> str:
    """First `max_lines` of the repo's README, or `""` when there is none.

    Best effort by design: a missing README is normal (a scaffolded repo may have none),
    and a card must still be created. Never raises."""
    for candidate in README_CANDIDATES:
        path = os.path.join(clone, candidate)
        if not os.path.isfile(path):
            continue
        try:
            with open(path, encoding="utf-8", errors="replace") as handle:
                text = handle.read()
        except OSError:
            return ""
        return "\n".join(text.splitlines()[:max_lines]).strip()
    return ""


def ensure_repo(repo: dict, runner: "Runner") -> dict:
    """Clone the repo on demand and fetch before the worktree, returning the brief info.

    A clone or fetch failure raises, the script exits non-zero and the app shows the error."""
    clone = repo_clone_path(repo["name"])
    if not os.path.isdir(os.path.join(clone, ".git")):
        runner.run(
            [
                env("TORRELUME_GH_BIN", "gh"),
                "repo",
                "clone",
                repo["name"],
                clone,
                "--",
                "--depth",
                "50",
            ],
            subprocess_env=gh_env(),
        )
    runner.run(["git", "-C", clone, "fetch", "--depth", "50", "origin"], subprocess_env=gh_env())
    return {
        "url": repo["url"],
        "name": repo["name"],
        "clone": clone,
        "readme": read_readme_excerpt(clone),
    }


# ----------------------------------------------------------------- brief building


def build_brief(payload: dict, repo_info: dict | None = None) -> str:
    """The `--body` markdown handed to the worker: the task, the project and how to report.

    `repo_info` adds the repository, its clone and the top of its README."""
    task_id = payload.get("task_id", "")
    project = payload.get("project") or {}
    base_url = env("TORRELUME_BASE_URL").rstrip("/")
    ingest_url = (payload.get("callback") or {}).get("ingest_url", "")

    lines = [
        f"{MARKER_PREFIX} {task_id}",
        "",
        f"# {payload.get('title') or '(untitled)'}",
        "",
        payload.get("description_md") or "",
        "",
        "## Project",
    ]
    if project:
        lines += [
            f"- **Project**: {project.get('name', '')} (`{project.get('slug', '')}`)",
            "",
            project.get("context_md") or "",
            "",
            "### Goals",
            project.get("goals_md") or "",
        ]
    else:
        lines.append("- No project (inbox).")

    if repo_info:
        lines += [
            "",
            "## GitHub repository",
            f"- Repository: `{repo_info['name']}` ({repo_info['url']})",
            f"- Clone: `{repo_info['clone']}`; this card's worktree is cut from it.",
            "- Work and commit **only** in this repository.",
        ]
        if repo_info.get("readme"):
            lines += ["", "### README (excerpt)", "", "```", repo_info["readme"], "```"]

    deadline = payload.get("deadline_at")
    lines += [
        "",
        "## Link to Torrelume",
        f"- Task id: `{task_id}`",
        f"- Task URL: {base_url}/?task={task_id}" if base_url else "- Task URL: (TORRELUME_BASE_URL not set)",
        f"- Ingest URL: {ingest_url}" if ingest_url else "- Ingest URL: (not given)",
        f"- Priority: {payload.get('priority') or 'medium'}",
        f"- Deadline: {deadline}" if deadline else "- Deadline: none",
        "",
        "## How to report",
        f"1. Progress: `torrelume report {task_id} \"<note>\"` at every step that matters.",
        f"2. Blocked on a decision: `torrelume ask-human {task_id} \"<question>\"`. It blocks this"
        " card with `needs_input`; stop and wait for the answer.",
        f"3. Done: `torrelume complete {task_id} --result-file <file.md>` with the result in markdown.",
        "4. Never invent a state, and never print an API key.",
    ]
    return "\n".join(lines).rstrip() + "\n"


# ------------------------------------------------------------------ CLI commands


def kanban_base() -> list:
    """`hermes kanban --board <slug>`: the board flag goes before the subcommand."""
    return [env("TORRELUME_HERMES_BIN", "hermes"), "kanban", "--board", env("TORRELUME_KANBAN_BOARD", "torrelume")]


def create_command(payload: dict, brief: str, workspace: str | None = None) -> list:
    """`workspace` pins a repository as `worktree:<clone>`; `None` uses TORRELUME_WORKSPACE."""
    prio = priority_map().get(payload.get("priority") or "medium")
    cmd = kanban_base() + ["create", payload.get("title") or "(untitled)"]
    assignee = payload.get("assignee_profile")
    if assignee:
        cmd += ["--assignee", str(assignee)]
    if prio is not None:
        cmd += ["--priority", str(prio)]
    cmd += ["--idempotency-key", f"torrelume:{payload.get('task_id', '')}"]
    for skill in payload.get("skills") or ["torrelume"]:
        cmd += ["--skill", str(skill)]
    cmd += ["--max-runtime", str(payload.get("max_runtime") or env("TORRELUME_MAX_RUNTIME", "2h"))]
    cmd += ["--workspace", workspace or env("TORRELUME_WORKSPACE", "worktree")]
    cmd += ["--body", brief, "--json"]
    return cmd


def list_command() -> list:
    return kanban_base() + ["list", "--json"]


def comment_command(ref: str, text: str) -> list:
    return kanban_base() + ["comment", str(ref), text]


def unblock_command(ref: str) -> list:
    return kanban_base() + ["unblock", str(ref)]


def block_command(ref: str, reason: str) -> list:
    # `block [--kind …] task_id [reason …]`: the reason is positional.
    return kanban_base() + ["block", str(ref), reason]


def archive_command(ref: str) -> list:
    return kanban_base() + ["archive", str(ref)]


# ------------------------------------------------------------------- CLI running


class Runner:
    """Thin wrapper so `--dry-run` and the unit tests can intercept every call."""

    def __init__(self, dry_run: bool = False):
        self.dry_run = dry_run
        self.commands = []

    def run(
        self, cmd: list, check: bool = True, subprocess_env: dict | None = None
    ) -> subprocess.CompletedProcess:
        self.commands.append(list(cmd))
        if self.dry_run:
            print("DRY-RUN cmd: " + " ".join(shell_quote(part) for part in cmd))
            return subprocess.CompletedProcess(cmd, 0, "", "")
        timeout = int(env("TORRELUME_CLI_TIMEOUT", "60") or 60)
        proc = subprocess.run(
            cmd, capture_output=True, text=True, timeout=timeout, check=False, env=subprocess_env
        )
        if check and proc.returncode != 0:
            raise ScriptError(
                f"`{cmd[0]} {' '.join(cmd[1:3])}` exited {proc.returncode}: "
                f"{(proc.stderr or proc.stdout or '').strip()[:500]}"
            )
        return proc


def shell_quote(part: str) -> str:
    part = str(part)
    if part and all(ch.isalnum() or ch in "-_./:=@" for ch in part):
        return part
    return "'" + part.replace("'", "'\\''") + "'"


def extract_kanban_id(stdout: str):
    """The card's id from `--json` output, in any of the shapes Hermes versions have used."""
    text = (stdout or "").strip()
    if not text:
        return None
    try:
        data = json.loads(text)
    except json.JSONDecodeError:
        # Some CLIs print a log line before the JSON; try the last line.
        last = text.splitlines()[-1].strip()
        try:
            data = json.loads(last)
        except json.JSONDecodeError:
            return None
    return dig_id(data)


def dig_id(data):
    if isinstance(data, list):
        return dig_id(data[0]) if data else None
    if not isinstance(data, dict):
        return None
    for key in ("id", "task_id", "key", "slug"):
        value = data.get(key)
        if isinstance(value, (str, int)) and str(value):
            return str(value)
    for key in ("task", "result", "data"):
        if isinstance(data.get(key), (dict, list)):
            found = dig_id(data[key])
            if found:
                return found
    return None


def find_existing(runner: Runner, task_id: str):
    """Emulated idempotency: scan the board for our `torrelume-task: <id>` marker."""
    proc = runner.run(list_command(), check=False)
    if proc.returncode != 0:
        return None
    try:
        data = json.loads((proc.stdout or "").strip() or "[]")
    except json.JSONDecodeError:
        return None
    tasks = data.get("tasks", data) if isinstance(data, dict) else data
    if not isinstance(tasks, list):
        return None
    needle = f"{MARKER_PREFIX} {task_id}"
    for task in tasks:
        if not isinstance(task, dict):
            continue
        haystack = json.dumps(task, ensure_ascii=False)
        if needle in haystack or f"torrelume:{task_id}" in haystack:
            found = dig_id(task)
            if found:
                return found
    return None


# ------------------------------------------------------------------- Agent API


def post_external_ref(task_id: str, external_ref: str, dry_run: bool = False) -> None:
    """`POST /api/agent/tasks/:id/external-ref`."""
    base = env("TORRELUME_BASE_URL").rstrip("/")
    key = env("TORRELUME_API_KEY")
    url = f"{base}/api/agent/tasks/{task_id}/external-ref"
    if dry_run:
        print(f"DRY-RUN http: POST {url or '<TORRELUME_BASE_URL unset>'} "
              f"body={json.dumps({'external_ref': external_ref})} auth=Bearer <TORRELUME_API_KEY>")
        return
    if not base:
        raise ScriptError("TORRELUME_BASE_URL is not set")
    if not key:
        raise ScriptError("TORRELUME_API_KEY is not set")

    body = json.dumps({"external_ref": external_ref}).encode("utf-8")
    request = urllib.request.Request(
        url,
        data=body,
        method="POST",
        headers={
            "Authorization": f"Bearer {key}",
            "Content-Type": "application/json",
            "Accept": "application/json",
            "User-Agent": "torrelume-kanban-script/1",
        },
    )
    timeout = int(env("TORRELUME_HTTP_TIMEOUT", "15") or 15)
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            if response.status >= 300:
                raise ScriptError(f"external-ref write-back returned {response.status}")
    except urllib.error.HTTPError as exc:
        detail = ""
        try:
            detail = exc.read().decode("utf-8", "replace")[:300]
        except Exception:  # pragma: no cover - best effort
            pass
        raise ScriptError(f"external-ref write-back HTTP {exc.code}: {detail}") from exc
    except urllib.error.URLError as exc:
        raise ScriptError(f"external-ref write-back failed: {exc.reason}") from exc


# --------------------------------------------------------------------- actions


def require(payload: dict, field: str) -> str:
    value = payload.get(field)
    if value is None or str(value).strip() == "":
        raise ScriptError(f"missing required field `{field}`")
    return str(value)


def action_create(payload: dict, runner: Runner) -> dict:
    task_id = require(payload, "task_id")

    # A pinned repository is cloned or fetched first, so the worktree has a base.
    repo = parse_repo(payload)
    repo_info = ensure_repo(repo, runner) if repo is not None else None
    workspace = f"worktree:{repo_info['clone']}" if repo_info is not None else None
    brief = build_brief(payload, repo_info)

    if runner.dry_run:
        runner.run(create_command(payload, brief, workspace))
        post_external_ref(task_id, "<kanban-id>", dry_run=True)
        return {"external_ref": "<kanban-id>", "reused": False}

    proc = runner.run(create_command(payload, brief, workspace), check=False)
    if proc.returncode != 0:
        stderr = (proc.stderr or "") + (proc.stdout or "")
        # If this CLI build has no --idempotency-key, the marker in the body
        # still lets us find a previous run.
        existing = find_existing(runner, task_id)
        if existing:
            post_external_ref(task_id, existing)
            return {"external_ref": existing, "reused": True}
        raise ScriptError(f"kanban create exited {proc.returncode}: {stderr.strip()[:500]}")
    external_ref = extract_kanban_id(proc.stdout) or find_existing(runner, task_id)
    if not external_ref:
        raise ScriptError("kanban create returned no task id")

    post_external_ref(task_id, external_ref)
    return {"external_ref": external_ref, "reused": False}


def action_unblock(payload: dict, runner: Runner) -> dict:
    ref = require(payload, "external_ref")
    answer = require(payload, "answer_md")
    runner.run(comment_command(ref, f"Answer from the owner (Torrelume):\n\n{answer}"))
    runner.run(unblock_command(ref))
    return {"external_ref": ref}


def action_comment(payload: dict, runner: Runner) -> dict:
    ref = require(payload, "external_ref")
    note = require(payload, "note_md")
    runner.run(comment_command(ref, note))
    return {"external_ref": ref}


def action_cancel(payload: dict, runner: Runner) -> dict:
    ref = require(payload, "external_ref")
    reason = str(payload.get("reason") or "cancelled in Torrelume")
    runner.run(block_command(ref, reason))
    runner.run(archive_command(ref), check=False)
    return {"external_ref": ref}


DISPATCH = {
    "create": action_create,
    "unblock": action_unblock,
    "comment": action_comment,
    "cancel": action_cancel,
}


def dispatch(payload: dict, runner: Runner) -> dict:
    if not isinstance(payload, dict):
        raise ScriptError("payload must be a JSON object")
    action = payload.get("action")
    if action not in VALID_ACTIONS:
        raise ScriptError(f"unknown action {action!r}; expected one of {', '.join(VALID_ACTIONS)}")
    return DISPATCH[action](payload, runner)


# ------------------------------------------------------------------------ main


def log(**fields) -> None:
    fields.setdefault("script", "torrelume_kanban")
    fields.setdefault("ts", time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()))
    print(json.dumps(fields, ensure_ascii=False, sort_keys=True), file=sys.stderr)


def main(argv=None, stdin=None) -> int:
    argv = list(sys.argv[1:] if argv is None else argv)
    dry_run = "--dry-run" in argv
    stream = stdin if stdin is not None else sys.stdin
    started = time.time()
    payload = {}
    try:
        raw = stream.read()
        if not (raw or "").strip():
            raise ScriptError("empty stdin payload")
        payload = json.loads(raw)
        result = dispatch(payload, Runner(dry_run=dry_run))
    except Exception as exc:  # noqa: BLE001 — every failure must exit non-zero
        log(
            level="error",
            action=(payload or {}).get("action"),
            task_id=(payload or {}).get("task_id"),
            dry_run=dry_run,
            ms=int((time.time() - started) * 1000),
            error=f"{type(exc).__name__}: {exc}",
        )
        return 1

    log(
        level="info",
        action=payload.get("action"),
        task_id=payload.get("task_id"),
        dry_run=dry_run,
        ms=int((time.time() - started) * 1000),
        **result,
    )
    # Tells Hermes to skip the model turn.
    print("[SILENT]")
    return 0


if __name__ == "__main__":  # pragma: no cover
    sys.exit(main())
