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

    # 앱 연결표: 측정 항목 × 결과 구간은 한 번만, 연결 규칙은 앱에 노출되는 규칙(v1)이어야 한다
    v1 = {r["rule_id"] for r in data.get("rules", []) if r["v1_included"] == "TRUE"}
    seen_ic = set()
    for row in data.get("interpretations", []):
        k = (row["item_id"], row["category"])
        if k in seen_ic:
            errors.append(f"interpretations {row['interp_id']}: {k} 중복")
        seen_ic.add(k)
        if row["rule_id"] and row["rule_id"] not in v1:
            errors.append(f"interpretations {row['interp_id']}: 규칙 {row['rule_id']}은 v1 노출 대상이 아님")
        if row["role"] != "서술" and not row["rule_id"]:
            errors.append(f"interpretations {row['interp_id']}: 역할 {row['role']}에는 rule_id가 필요")
    rng = re.compile(r"^[FM](@(20-39|40-59|60\+))?:-?\d+(\.\d+)?~-?\d+(\.\d+)?$")
    num = re.compile(r"^-?\d+(\.\d+)?$")
    for row in data.get("measure_items", []):
        for item in filter(None, row["ranges"].split(LIST_SEP)):
            if not rng.match(item):
                errors.append(f"measure_items {row['item_id']}: ranges 항목 {item!r} 형식 오류 (예: F:0.2~0.3, F@20-39:0.3~0.4)")
        if row["threshold"] and not num.match(row["threshold"]):
            errors.append(f"measure_items {row['item_id']}: threshold {row['threshold']!r} 숫자 아님")
        if row["band"] and not re.match(r"^-?\d+(\.\d+)?~-?\d+(\.\d+)?$", row["band"]):
            errors.append(f"measure_items {row['item_id']}: band {row['band']!r} 형식 오류")
        if sum(bool(row[c]) for c in ("ranges", "threshold", "band")) > 1:
            errors.append(f"measure_items {row['item_id']}: ranges·threshold·band 중 하나만")
        if not any((r["item_id"] == row["item_id"]) for r in data.get("interpretations", [])):
            warnings.append(f"measure_items {row['item_id']}: 해석 문장이 하나도 없음")

    for w in warnings:
        print("WARN ", w)
    for e in errors:
        print("ERROR", e)
    counts = ", ".join(f"{n} {len(rows)}" for n, rows in data.items())
    print(f"\n{len(errors)} errors, {len(warnings)} warnings | {counts}")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
