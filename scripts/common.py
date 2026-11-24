"""Shared helpers: markdown table extraction, cell cleaning, CSV I/O, upsert with stable IDs."""
from __future__ import annotations

import csv
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
SCHEMA = ROOT / "schema" / "tables.json"
LIST_SEP = ";"


def load_schema() -> dict:
    return json.loads(SCHEMA.read_text(encoding="utf-8"))


# ---------- markdown tables ----------

def split_row(line: str) -> list[str]:
    s = line.strip()
    if s.startswith("|"):
        s = s[1:]
    if s.endswith("|"):
        s = s[:-1]
    return [c.strip() for c in re.split(r"(?<!\\)\|", s)]


def extract_tables(md_text: str) -> list[dict]:
    """Return every pipe table with the nearest heading above it."""
    lines = md_text.split("\n")
    tables, heading, i = [], "", 0
    while i < len(lines):
        ln = lines[i]
        if ln.startswith("#"):
            heading = ln.strip("# ").replace("**", "").strip()
        if ln.strip().startswith("|"):
            start, block = i, []
            while i < len(lines) and lines[i].strip().startswith("|"):
                block.append(lines[i])
                i += 1
            header = split_row(block[0])
            rows = []
            for b in block[1:]:
                cells = split_row(b)
                if all(re.fullmatch(r":?-{2,}:?", c or "--") for c in cells):
                    continue
                rows.append(cells)
            tables.append({"heading": heading, "line": start + 1, "header": header, "rows": rows})
            continue
        i += 1
    return tables


def find_table(tables: list[dict], prefix: str) -> dict:
    for t in tables:
        if t["heading"].startswith(prefix):
            return t
    raise KeyError(f"table not found: {prefix}")


# ---------- cell cleaning ----------

_LINK = re.compile(r"\[([^\]]+)\]\(([^)]+)\)")


def clean(cell: str) -> str:
    """Turn an exported markdown cell into plain text."""
    s = cell or ""
    s = re.sub(r"\\(.)", r"\1", s)          # backslash escapes: \_ \= \[ \: ...
    s = _LINK.sub(lambda m: m.group(1) if m.group(1) == m.group(2) else f"{m.group(1)} ({m.group(2)})", s)
    s = s.replace("**", "")
    s = re.sub(r"(?<![\w*])\*(\S[^*]*?\S|\S)\*(?![\w*])", r"\1", s)  # *italic*
    s = re.sub(r"<br\s*/?>", " / ", s)
    s = re.sub(r"\s+", " ", s).strip()
    return s


def first_url(cell: str) -> str:
    s = re.sub(r"\\(.)", r"\1", cell or "")
    m = re.search(r"https?://[^\s\]]+", s)
    if not m:
        return ""
    url = m.group(0)
    while url.endswith(")") and url.count(")") > url.count("("):
        url = url[:-1]
    return url


RULE_ID = re.compile(r"(?<![A-Za-z-])([A-Z]{2,5})-(\d{2})((?:\s*[–\-/~]\s*\d{2})*)")


def expand_rule_ids(text: str) -> list[str]:
    """'EAR-01–04' -> EAR-01..EAR-04, 'CHIN-01/03' -> CHIN-01, CHIN-03, 'FACE-02 / FACE-05' -> both."""
    out: list[str] = []
    for m in RULE_ID.finditer(text or ""):
        code, first, tail = m.group(1), int(m.group(2)), m.group(3)
        if code == "REM":
            continue
        nums = [first]
        for sep, n in re.findall(r"\s*([–\-/~])\s*(\d{2})", tail):
            n = int(n)
            if sep in "–-~":
                nums.extend(range(nums[-1] + 1, n + 1))
            else:
                nums.append(n)
        for n in nums:
            rid = f"{code}-{n:02d}"
            if rid not in out:
                out.append(rid)
    return out


def remedy_ids(text: str) -> list[str]:
    return list(dict.fromkeys(re.findall(r"REM-[A-Z]+-\d{2}", text or "")))


# ---------- CSV I/O ----------

def columns_for(table: str) -> list[str]:
    return [c["name"] for c in load_schema()["tables"][table]["columns"]]


def read_csv(table: str) -> list[dict]:
    path = DATA / f"{table}.csv"
    if not path.exists():
        return []
    with path.open(encoding="utf-8-sig", newline="") as f:
        return list(csv.DictReader(f))


def write_csv(table: str, rows: list[dict]) -> None:
    cols = columns_for(table)
    DATA.mkdir(parents=True, exist_ok=True)
    key = load_schema()["tables"][table]["primary_key"]
    rows = sorted(rows, key=lambda r: r[key])
    with (DATA / f"{table}.csv").open("w", encoding="utf-8-sig", newline="") as f:
        w = csv.DictWriter(f, fieldnames=cols, extrasaction="ignore")
        w.writeheader()
        for r in rows:
            w.writerow({c: _to_cell(r.get(c, "")) for c in cols})


def _to_cell(v) -> str:
    if isinstance(v, bool):
        return "TRUE" if v else "FALSE"
    if isinstance(v, (list, tuple)):
        return LIST_SEP.join(str(x) for x in v)
    return "" if v is None else str(v)


def upsert(table: str, new_rows: list[dict], natural_key, id_prefix: str | None = None) -> dict:
    """Merge rows into data/<table>.csv.

    Rows are matched on natural_key(row). A matched row keeps its existing primary key
    and gets its fields overwritten; an unmatched row gets the next free ID
    (when id_prefix is given) or keeps the ID it brought.
    Returns counts for the changelog.
    """
    key = load_schema()["tables"][table]["primary_key"]
    existing = read_csv(table)
    by_nat = {natural_key(r): r for r in existing}
    used = {r[key] for r in existing}

    def next_id() -> str:
        n = 1
        while f"{id_prefix}-{n:02d}" in used:
            n += 1
        used.add(f"{id_prefix}-{n:02d}")
        return f"{id_prefix}-{n:02d}"

    added = updated = 0
    for row in new_rows:
        nk = natural_key(row)
        if nk in by_nat:
            old = by_nat[nk]
            row[key] = old[key]
            old.update({k: _to_cell(v) for k, v in row.items()})
            updated += 1
        else:
            if id_prefix and not row.get(key):
                row[key] = next_id()
            used.add(row[key])
            rec = {k: _to_cell(v) for k, v in row.items()}
            existing.append(rec)
            by_nat[nk] = rec
            added += 1
    write_csv(table, existing)
    return {"table": table, "added": added, "updated": updated, "total": len(existing)}
