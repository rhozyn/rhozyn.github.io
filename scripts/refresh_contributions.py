#!/usr/bin/env python3
"""Refresh data.json for CONTRIBUTION RACER from the GitHub contribution graph.

Fetches https://github.com/<user>/contributions (SVG fragment), parses the
calendar cells and writes data.json next to the repository root.

Stdlib only, so it runs in plain GitHub Actions ubuntu runners.

Usage:
    refresh_contributions.py <user> [output] [--input FILE]
"""
import json
import re
import sys
import urllib.request
from datetime import datetime, timezone

UA = "Mozilla/5.0 (compatible; contribution-racer-refresh/1.0)"


def fetch_svg(user: str) -> str:
    url = f"https://github.com/users/{user}/contributions"
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=30) as resp:
        return resp.read().decode("utf-8", errors="replace")


def parse_cells(svg: str):
    """Return list of {date, weekday, level, count} from calendar day cells."""
    cells = []
    # Each day is: <td ... data-date="..." data-level="n" ... class="ContributionCalendar-day"></td>
    # followed by a <tool-tip ...>N contributions on Month Day.</tool-tip> carrying the count.
    pattern = re.compile(
        r'<td[^>]*data-date="(\d{4}-\d{2}-\d{2})"[^>]*data-level="(\d)"[^>]*class="ContributionCalendar-day">'
    )
    for m in pattern.finditer(svg):
        iso, level = m.group(1), int(m.group(2))
        try:
            d = datetime.strptime(iso, "%Y-%m-%d").date()
        except ValueError:
            continue
        body = svg[m.end() : m.end() + 800]
        count_m = re.search(r">\s*(No|\d[\d,]*)\s+contributions?\s+on\s", body, re.I)
        if count_m:
            token = count_m.group(1)
            count = 0 if token.lower() == "no" else int(token.replace(",", ""))
        else:
            count_m = re.search(r'(\d[\d,]*)\s+contribution', body)
            count = int(count_m.group(1).replace(",", "")) if count_m else (1 if level else 0)
        cells.append(
            {
                "date": iso,
                "weekday": d.weekday(),  # 0=Monday
                "level": min(level, 4),
                "count": count,
            }
        )
    return cells


def main() -> int:
    if len(sys.argv) < 2:
        print("usage: refresh_contributions.py <user> [output] [--input FILE]", file=sys.stderr)
        return 2
    user = sys.argv[1]
    if not re.fullmatch(r"[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}", user):
        print(f"invalid GitHub username: {user!r}", file=sys.stderr)
        return 2
    out = sys.argv[2] if len(sys.argv) > 2 and not sys.argv[2].startswith("--") else "data.json"
    inp = None
    if "--input" in sys.argv:
        inp = sys.argv[sys.argv.index("--input") + 1]

    if inp:
        with open(inp, encoding="utf-8") as fh:
            svg = fh.read()
    else:
        svg = fetch_svg(user)

    cells = parse_cells(svg)
    # Sanity gate: a real profile graph has ~360-380 day cells.
    if len(cells) < 300:
        print(f"refusing to write data.json: only {len(cells)} cells parsed", file=sys.stderr)
        return 1
    # Drop duplicates (same date appearing twice), keep last.
    by_date = {c["date"]: c for c in cells}
    cells = [by_date[k] for k in sorted(by_date)]

    min_date = min(c["date"] for c in cells)
    d0 = datetime.strptime(min_date, "%Y-%m-%d")
    for c in cells:
        d = datetime.strptime(c["date"], "%Y-%m-%d")
        c["week"] = (d - d0).days // 7

    payload = {
        "user": user,
        "generated": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "first_date": min_date,
        "last_date": max(c["date"] for c in cells),
        "total": sum(c["count"] for c in cells),
        "weeks": max(c["week"] for c in cells) + 1,
        "cells": cells,
    }
    with open(out, "w", encoding="utf-8") as fh:
        json.dump(payload, fh, separators=(",", ":"))
    print(f"wrote {out}: {len(cells)} cells, total={payload['total']}, weeks={payload['weeks']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
