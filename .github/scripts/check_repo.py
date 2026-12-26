#!/usr/bin/env python3
"""Checks that no tool does for us. Run from anywhere: python3 .github/scripts/check_repo.py

1. Workflows: every action is pinned to a commit, no `pull_request_target`, GitHub-hosted runners only.
2. Documentation: every relative link leads to a file, and every `#anchor` to a heading.
3. Citations: when code cites `docs/02 §4` or `ADR-0024 D3`, that document and section exist.
"""

from __future__ import annotations

import functools
import pathlib
import re
import sys

ROOT = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else pathlib.Path(__file__).parents[2]).resolve()
SKIP = {".git", "node_modules", ".next", ".next-demo", "coverage", "playwright-report", "test-results"}
CODE_DIRS = ("src", "supabase", "e2e", "scripts", "docker", "integrations", "public")
CODE_FILES = ("next.config.ts", "Dockerfile", "Dockerfile.demo", "docker-compose.yml", ".env.example")
CODE_SUFFIXES = {".ts", ".tsx", ".mts", ".mjs", ".js", ".css", ".sql", ".psql", ".py", ".sh", ".yml",
                 ".toml", ".json", ".example", ""}

# Cited in comments, explained in docs/README.md, and not published.
WORKING_NOTES = {"04", "05", "06", "08", "10", "11", "12", "13"}
PRIVATE_ADRS = {"0002", "0004", "0007", "0018", "0019"}

LABEL = r"(?:§\s?\d+(?:\.\d+)*|(?:CR|D|A|F|H|R)\d+[a-z]?(?:\.\d+)?|[Rr]ule \d+|[Dd]ecision \d+)"
GAP = r"[\s,/·&+()–—-]*(?:and |to |addendum |amendment |amendments )?"
CITATION = re.compile(rf"(?:ADR-?(\d{{4}})|docs/(\d\d)(?:-[A-Z0-9-]+(?:\.md)?)?)((?:{GAP}{LABEL})*)")

problems: list[str] = []


def files(*tops: str):
    for top in tops:
        path = ROOT / top
        if path.is_file():
            yield path
        elif path.is_dir():
            for file in sorted(path.rglob("*")):
                if file.is_file() and not SKIP & set(file.relative_to(ROOT).parts):
                    yield file


def read(path: pathlib.Path) -> str:
    try:
        return path.read_text(encoding="utf-8")
    except UnicodeDecodeError:
        return ""


def say(path: pathlib.Path, line: int, text: str) -> None:
    problems.append(f"{path.relative_to(ROOT)}:{line}: {text}")


# ---------------------------------------------------------------------------- 1. workflows


def check_workflows() -> None:
    for path in files(".github/workflows"):
        for number, line in enumerate(read(path).splitlines(), 1):
            code = line.split(" #")[0]
            if code.lstrip().startswith("#"):
                continue
            used = re.search(r"\buses:\s*(\S+)", code)
            if used and not re.search(r"@[0-9a-f]{40}$", used.group(1)):
                say(path, number, f"{used.group(1)} is not pinned to a commit")
            if "pull_request_target" in code:
                say(path, number, "pull_request_target runs with write access on a stranger's code")
            runner = re.search(r"\bruns-on:\s*(.+)", code)
            if runner and runner.group(1).strip() != "ubuntu-latest":
                say(path, number, f"runs-on: {runner.group(1).strip()} is not ubuntu-latest")


# -------------------------------------------------------------------------------- 2. links


def without_code(text: str) -> str:
    """Blanks code, keeping the line numbers."""
    blank = lambda m: re.sub(r"[^\n]", " ", m.group(0))  # noqa: E731
    return re.sub(r"`[^`\n]*`", blank, re.sub(r"^ *```.*?^ *```", blank, text, flags=re.M | re.S))


@functools.lru_cache(maxsize=None)
def anchors(path: pathlib.Path) -> frozenset[str]:
    found: dict[str, int] = {}
    names = set()
    text = re.sub(r"^ *```.*?^ *```", "", read(path), flags=re.M | re.S)
    for heading in re.findall(r"^#{1,6} (.+?)\s*$", text, re.M):
        plain = re.sub(r"\[([^\]]*)\]\([^)]*\)", r"\1", heading).replace("`", "")
        slug = re.sub(r"[^\w\- ]", "", plain.lower()).replace(" ", "-")
        count = found.get(slug, 0)
        found[slug] = count + 1
        names.add(slug if count == 0 else f"{slug}-{count}")
    return frozenset(names)


def check_links() -> None:
    documents = [p for p in ROOT.rglob("*.md") if not SKIP & set(p.relative_to(ROOT).parts)]
    for path in sorted(documents):
        text = without_code(read(path))
        for match in re.finditer(r"\]\(([^)\s]+)\)|(?:src|href)=\"([^\"]+)\"", text):
            target = match.group(1) or match.group(2)
            line = text.count("\n", 0, match.start()) + 1
            if re.match(r"[a-z][a-z0-9+.-]*:", target):
                continue
            name, _, anchor = target.partition("#")
            resolved = (path.parent / name).resolve() if name else path
            if not resolved.is_relative_to(ROOT):
                # `../../issues` leads to this repository's pages on GitHub, seen from a file on it.
                if not re.fullmatch(r"(?:\.\./)+(?:issues|discussions|security|releases|actions)(?:/.*)?", name):
                    say(path, line, f"{target} leads out of the repository")
            elif not resolved.exists():
                say(path, line, f"{target} does not exist")
            elif anchor and resolved.suffix == ".md" and anchor not in anchors(resolved):
                say(path, line, f"{target}: no such heading")


# ---------------------------------------------------------------------------- 3. citations


def label_exists(text: str, label: str) -> bool:
    if label.startswith("§"):
        number = re.escape(label.lstrip("§ "))
        return re.search(rf"^#+ §?{number}(?!\.?\d)", text, re.M) is not None
    numbered = re.fullmatch(r"(?:rule|decision) (\d+)", label, re.I)
    if numbered and re.search(rf"^{numbered.group(1)}\. ", text, re.M):
        return True
    return re.search(rf"^[#\-*|\s\d.]*{re.escape(label)}\b", text, re.M | re.I) is not None


def check_citations() -> None:
    records = {p.name[:4]: read(p) for p in files("docs/adr")}
    numbered = {p.name[:2]: read(p) for p in (ROOT / "docs").glob("[0-9][0-9]-*.md")}
    for path in files(*CODE_DIRS, *CODE_FILES):
        if path.suffix not in CODE_SUFFIXES:
            continue
        text = read(path)
        # A citation can wrap over two comment lines.
        flat = re.sub(r"\n[ \t]*(?:\*|//|--|#)[ \t]", "\n", text)
        for match in CITATION.finditer(flat):
            record, document, rest = match.groups()
            name = f"ADR-{record}" if record else f"docs/{document}"
            line = flat.count("\n", 0, match.start()) + 1
            if (record or "") in PRIVATE_ADRS or (document or "") in WORKING_NOTES:
                continue
            body = records.get(record) if record else numbered.get(document)
            if body is None:
                say(path, line, f"{name} does not exist")
                continue
            for label in re.findall(LABEL, rest):
                if not label_exists(body, label):
                    say(path, line, f"{name} has no {label}")


check_workflows()
check_links()
check_citations()
if problems:
    print("\n".join(problems))
    print(f"\n{len(problems)} problem(s)")
    sys.exit(1)
print("ok")
