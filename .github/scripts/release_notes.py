#!/usr/bin/env python3
"""Prints the changelog section of a tag; fails when the tag, package.json and the changelog differ.

  python3 .github/scripts/release_notes.py v0.1.0
"""

import json
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parents[2]


def notes(changelog: str, version: str) -> str:
    match = re.search(
        rf"^## \[{re.escape(version)}\][^\n]*\n(.*?)(?=^## \[|\Z)", changelog, re.M | re.S
    )
    return match.group(1).strip() if match else ""


def main() -> int:
    if len(sys.argv) != 2 or not sys.argv[1].startswith("v"):
        print("usage: release_notes.py v<version>", file=sys.stderr)
        return 2
    version = sys.argv[1][1:]
    package = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))["version"]
    if package != version:
        print(f"package.json says {package}, the tag says {version}", file=sys.stderr)
        return 1
    text = notes((ROOT / "CHANGELOG.md").read_text(encoding="utf-8"), version)
    if not text:
        print(f"CHANGELOG.md has no section for {version}", file=sys.stderr)
        return 1
    print(text)
    return 0


if __name__ == "__main__":
    sys.exit(main())
