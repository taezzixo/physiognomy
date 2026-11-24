"""Check every CSV in data/ against schema/tables.json.

Checks: required fields, ID patterns, enums, int ranges, booleans, unique primary
keys, and that every reference points at an existing row. Exits 1 on errors.
"""
from __future__ import annotations

import re
import sys

from common import LIST_SEP, load_schema, read_csv


def main() -> int:
    schema = load_schema()
    enums = schema["enums"]
    data = {name: read_csv(name) for name in schema["tables"]}
    keys = {name: {r[t["primary_key"]] for r in data[name]} for name, t in schema["tables"].items()}
    errors, warnings = [], []

    for name, t in schema["tables"].items():
        pk = t["primary_key"]
        seen = set()
        for i, row in enumerate(data[name], start=2):
            where = f"{name}.csv:{i} ({row.get(pk, '?')})"
            if row.get(pk) in seen:
                errors.append(f"{where}: duplicate {pk}")
            seen.add(row.get(pk))
            for col in t["columns"]:
                c, v = col["name"], (row.get(col["name"]) or "").strip()
                if not v:
                    if col.get("required"):
                        errors.append(f"{where}: {c} is required")
                    continue
                typ = col["type"]
                if "pattern" in col and not re.match(col["pattern"], v):
                    errors.append(f"{where}: {c}={v!r} does not match {col['pattern']}")
                if typ == "enum" and v not in enums[col["enum"]]:
                    errors.append(f"{where}: {c}={v!r} not in {col['enum']}")
                if typ == "bool" and v not in ("TRUE", "FALSE"):
                    errors.append(f"{where}: {c}={v!r} must be TRUE or FALSE")
                if typ == "int":
                    if not v.isdigit():
                        errors.append(f"{where}: {c}={v!r} must be an integer")
                    elif not (col.get("min", -10**9) <= int(v) <= col.get("max", 10**9)):
                        errors.append(f"{where}: {c}={v} out of range")
                if typ == "ref" and v not in keys[col["ref"]]:
                    errors.append(f"{where}: {c}={v!r} has no row in {col['ref']}")
                if typ == "list":
                    for item in filter(None, v.split(LIST_SEP)):
                        if "enum" in col and item not in enums[col["enum"]]:
                            errors.append(f"{where}: {c} item {item!r} not in {col['enum']}")
                        if "ref" in col and item not in keys[col["ref"]]:
                            warnings.append(f"{where}: {c} item {item!r} has no row in {col['ref']}")

    for row in data.get("rules", []):
        if row["status"] == "서비스 사용 제외":
            if row["v1_included"] == "TRUE":
                errors.append(f"rules {row['rule_id']}: 서비스 사용 제외 rule cannot be v1_included")
            if not row["exclusion_reasons"]:
                errors.append(f"rules {row['rule_id']}: 서비스 사용 제외 rule needs exclusion_reasons")
        if row.get("classics_unmapped"):
            warnings.append(f"rules {row['rule_id']}: unmapped classics {row['classics_unmapped']}")

    for w in warnings:
        print("WARN ", w)
    for e in errors:
        print("ERROR", e)
    counts = ", ".join(f"{n} {len(rows)}" for n, rows in data.items())
    print(f"\n{len(errors)} errors, {len(warnings)} warnings | {counts}")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
