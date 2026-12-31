#!/usr/bin/env python3
"""Render CI release notes for a tag by filling SHA-256 placeholders from SHA256SUMS.txt."""
from __future__ import annotations

import argparse
from pathlib import Path
import re
import sys


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--tag", required=True)
    ap.add_argument("--stage-dir", required=True)
    ap.add_argument("--repo-root", default=str(Path(__file__).resolve().parents[1]))
    ap.add_argument("--output", required=True)
    args = ap.parse_args()

    stage = Path(args.stage_dir).resolve()
    sums_path = stage / "SHA256SUMS.txt"
    if not sums_path.is_file():
        raise SystemExit(f"Missing {sums_path}")
    sums: dict[str, str] = {}
    for line in sums_path.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        digest, name = line.split(None, 1)
        sums[name.strip()] = digest.strip().upper()

    apks = [v for k, v in sums.items() if k.endswith(".apk")]
    exes = [v for k, v in sums.items() if k.endswith(".exe")]
    if len(apks) != 1 or len(exes) != 1:
        raise SystemExit(f"Expected one APK and one EXE in SHA256SUMS.txt, got {sums}")

    tpl_path = Path(args.repo_root).resolve() / "release-notes" / f"{args.tag}.md"
    if not tpl_path.is_file():
        raise SystemExit(f"Missing tracked release notes template: {tpl_path}")
    text = tpl_path.read_text(encoding="utf-8").replace("\r\n", "\n")
    expected_ver = args.tag[1:] if args.tag.startswith("v") else args.tag
    if expected_ver not in text:
        raise SystemExit(f"Template {tpl_path} does not mention expected version {expected_ver}")

    rendered = (
        text.replace("{{TAG}}", args.tag)
        .replace("{{VERSION}}", expected_ver)
        .replace("{{APK_SHA256}}", apks[0])
        .replace("{{EXE_SHA256}}", exes[0])
    )
    leftover = re.findall(r"\{\{[^}]+\}\}", rendered)
    if leftover:
        raise SystemExit(f"Unresolved placeholders remain in {tpl_path}: {leftover}")
    out = Path(args.output)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(rendered.rstrip() + "\n", encoding="utf-8", newline="\n")
    print(f"Rendered release notes for {args.tag}: {out} ({len(rendered)} chars)")


if __name__ == "__main__":
    main()
