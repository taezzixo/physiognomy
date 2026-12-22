"""Build app-ready JSON from data/*.csv into dist/standards/.

Only rows the app may show are exported: rules with v1_included=TRUE and
remedies with active=TRUE. Lists become arrays, booleans and ints are typed.
"""
from __future__ import annotations

import json
from datetime import date

from common import LIST_SEP, ROOT, load_schema, read_csv

OUT = ROOT / "dist" / "standards"


def typed(table: str, row: dict) -> dict:
    cols = {c["name"]: c for c in load_schema()["tables"][table]["columns"]}
    out = {}
    for k, v in row.items():
        typ = cols.get(k, {}).get("type", "text")
        if typ == "list":
            out[k] = [x for x in v.split(LIST_SEP) if x]
        elif typ == "bool":
            out[k] = v == "TRUE"
        elif typ == "int":
            out[k] = int(v) if v else None
        else:
            out[k] = v
    # 표시용 문장이 없는 규칙(도감 전용)은 빈 칸을 싣지 않아 파일을 줄인다
    if table == "rules" and not out["display_ok"]:
        out.pop("display_ok"), out.pop("display_text")
    return out


def main() -> None:
    schema = load_schema()
    OUT.mkdir(parents=True, exist_ok=True)
    picks = {
        "rules": lambda r: r["v1_included"] == "TRUE",
        "remedies": lambda r: r["active"] == "TRUE",
        "metrics": lambda r: True,
        "kr_norms": lambda r: True,
        "location_defs": lambda r: True,
        # 앱 연결표 (RPT-APP-001~)
        "measure_items": lambda r: True,
        "interpretations": lambda r: True,
        "goal_remedies": lambda r: True,
        "remedy_actions": lambda r: True,
    }
    manifest = {"schema_version": schema["version"], "built": date.today().isoformat(),
                "reports": [r["report_id"] for r in read_csv("reports")],
                "warning": "verification=미검증 행은 1차 자료 확인 전 데이터다. 사용자 화면에 내보내기 전 검수하라.",
                "files": {}}
    for table, keep in picks.items():
        rows = [typed(table, r) for r in read_csv(table) if keep(r)]
        (OUT / f"{table}.json").write_text(json.dumps(rows, ensure_ascii=False, indent=1), encoding="utf-8")
        manifest["files"][f"{table}.json"] = {
            "rows": len(rows),
            "unverified": sum(1 for r in rows if r.get("verification") == "미검증"),
        }
    (OUT / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=1), encoding="utf-8")
    for f, m in manifest["files"].items():
        print(f"{f:<20} {m['rows']:>3} rows ({m['unverified']} 미검증)")


if __name__ == "__main__":
    main()
