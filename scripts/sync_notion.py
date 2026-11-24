"""Sync data/*.csv into the Notion databases under "관상도감 표준 데이터 DB".

Usage:
    python scripts/sync_notion.py            # upsert every table, then verify
    python scripts/sync_notion.py --verify   # only compare Notion with the CSVs
    python scripts/sync_notion.py --tables rules,metrics

Rows are matched on the ID in each database's title column, so re-running is safe:
existing pages are updated when they differ, missing ones are created. Pages that
exist in Notion but not in the CSV are reported, never deleted.

Auth: the Notion token is injected by the session's network proxy, so the
Authorization header carries a placeholder. Outside that environment set
NOTION_TOKEN.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

from common import LIST_SEP, ROOT, read_csv

API = "https://api.notion.com/v1"
VERSION = "2022-06-28"
CONFIG = ROOT / "notion" / "config.json"
IDS = ROOT / "notion" / "page_ids.json"
TOKEN = os.environ.get("NOTION_TOKEN", "proxy-injected")


def call(method: str, path: str, body: dict | None = None) -> dict:
    for attempt in range(6):
        req = urllib.request.Request(
            API + path, method=method,
            data=json.dumps(body).encode() if body is not None else None,
            headers={"Authorization": f"Bearer {TOKEN}", "Notion-Version": VERSION,
                     "Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                time.sleep(0.34)  # stay under ~3 requests/second
                return json.loads(r.read())
        except urllib.error.HTTPError as e:
            if e.code in (429, 500, 502, 503, 504) and attempt < 5:
                time.sleep(float(e.headers.get("Retry-After", 2 ** attempt)))
                continue
            raise RuntimeError(f"{method} {path} -> {e.code}: {e.read().decode()[:400]}")
    raise RuntimeError("unreachable")


def lst(v: str) -> list[str]:
    return [x for x in (v or "").split(LIST_SEP) if x]


# ---------- property specs: (notion property, type, value from row) ----------

def V(col):
    return lambda r: r.get(col, "")


SPECS: dict[str, list] = {
    "classics": [
        ("원전ID", "title", V("classic_id")), ("원전명", "text", V("title_ko")),
        ("한자", "text", V("title_hanja")), ("별칭", "text", lambda r: ", ".join(lst(r["aliases"]))),
        ("권역·시기", "text", V("region_period")), ("전칭 저자", "text", V("traditional_author")),
        ("저자 귀속·논란", "text", V("attribution_note")), ("판본", "text", V("editions")),
        ("정법 등급", "select", lambda r: f"Tier {r['tier']}" if r["tier"] else ""),
        ("등급 설명", "text", V("tier_label")), ("원문 URL", "url", V("url")),
        ("검증 상태", "select", V("verification")), ("출처 보고서", "text", V("source_report")),
    ],
    "remedies": [
        ("개운코드", "title", V("remedy_id")), ("영역", "text", V("domain")),
        ("원전 태도", "text", V("stance")), ("사용", "checkbox", V("active")),
        ("원문", "text", V("original_quote")), ("판본·위치", "text", V("edition_location")),
        ("층위", "text", V("layer")), ("직역", "text", V("literal_translation")),
        ("현대어 요약", "text", V("modern_summary")), ("현대 근거", "text", V("cross_evidence")),
        ("검증 상태", "select", V("verification")), ("출처 보고서", "text", V("source_report")),
    ],
    "metrics": [
        ("지표ID", "title", V("metric_id")), ("측정 대상", "text", V("target_feature")),
        ("규칙ID 원문", "text", V("rule_ids_raw")), ("측정 등급", "select", V("measurability")),
        ("측정 등급 원문", "text", V("measurability_raw")), ("수식", "text", V("formula")),
        ("정상 판정 기준", "text", V("normal_criterion")), ("왜곡 위험·보정", "text", V("distortion_risk")),
        ("검증 상태", "select", V("verification")), ("출처 보고서", "text", V("source_report")),
    ],
    "rules": [
        ("규칙ID", "title", V("rule_id")), ("부위", "select", V("part_group")),
        ("규칙명", "text", V("rule_title")), ("상태", "select", V("status")),
        ("v1 포함", "checkbox", V("v1_included")), ("신뢰점수", "number", V("trust_score")),
        ("제외 사유", "multi", V("exclusion_reasons")), ("서비스 표시 지침", "text", V("service_note")),
        ("원전", "relation:classics", V("classic_ids")), ("원전 요약", "text", V("classics_summary")),
        ("원문", "text", V("original_quote")), ("판본·위치", "text", V("edition_location")),
        ("직역", "text", V("literal_translation")), ("현대어 요약", "text", V("modern_summary")),
        ("원전 길흉", "text", V("traditional_verdict")), ("측정 등급", "select", V("measurability")),
        ("측정 지표", "relation:metrics", V("metric_ids")), ("개운 카드", "relation:remedies", V("remedy_ids")),
        ("패널 실험 후보", "checkbox", V("panel_candidate")), ("법무 검토", "select", V("compliance_check")),
        ("검증 상태", "select", V("verification")), ("출처 보고서", "text", V("source_report")),
    ],
    "kr_norms": [
        ("기준ID", "title", V("norm_id")), ("계측 지표", "text", V("metric_name")),
        ("대상 집단", "text", V("population")), ("평균±SD", "text", V("mean_sd")),
        ("P20", "text", V("p20")), ("P25", "text", V("p25")), ("P50", "text", V("p50")),
        ("P75", "text", V("p75")), ("P80", "text", V("p80")), ("출처·한계", "text", V("source_note")),
        ("검증 상태", "select", V("verification")), ("출처 보고서", "text", V("source_report")),
    ],
    "features": [
        ("특징ID", "title", V("feature_id")), ("특징", "text", V("feature")),
        ("부위", "select", V("part_group")), ("원전 해석", "text", V("classic_reading")),
        ("한국 현대", "text", V("korea_modern")), ("일본 현대", "text", V("japan_modern")),
        ("중국·홍콩 현대", "text", V("china_hk_modern")), ("일치도", "select", V("agreement_level")),
        ("일치 유형", "text", V("agreement_type")),
        ("검증 상태", "select", V("verification")), ("출처 보고서", "text", V("source_report")),
    ],
    "archives": [
        ("ID", "title", V("archive_id")), ("구분", "select", lambda r: "아카이브"),
        ("이름·개념", "text", V("name")), ("URL·정법 정의", "text", V("url")),
        ("수록 원전·다른 정의", "text", V("holdings")), ("품질·실무 확정 기준", "text", V("quality_note")),
        ("저작권", "text", V("copyright_note")),
        ("검증 상태", "select", V("verification")), ("출처 보고서", "text", V("source_report")),
    ],
    "location_defs": [
        ("ID", "title", V("loc_id")), ("구분", "select", lambda r: "부위 정의"),
        ("이름·개념", "text", V("concept")), ("URL·정법 정의", "text", V("def_primary")),
        ("수록 원전·다른 정의", "text", V("def_alternative")),
        ("품질·실무 확정 기준", "text", V("adopted_standard")), ("저작권", "text", lambda r: ""),
        ("검증 상태", "select", V("verification")), ("출처 보고서", "text", V("source_report")),
    ],
    "panel_candidates": [
        ("후보ID", "title", V("panel_id")), ("실험 주제", "text", V("title")),
        ("가설·내용", "text", V("hypothesis")), ("관련 규칙", "relation:rules", V("rule_ids")),
        ("규칙ID", "text", lambda r: ", ".join(lst(r["rule_ids"]))),
        ("관련 개운 카드", "relation:remedies", V("remedy_ids")),
        ("검증 상태", "select", V("verification")), ("출처 보고서", "text", V("source_report")),
    ],
}
ORDER = ["classics", "remedies", "metrics", "rules", "panel_candidates",
         "kr_norms", "features", "archives", "location_defs"]
PK = {"classics": "classic_id", "remedies": "remedy_id", "metrics": "metric_id", "rules": "rule_id",
      "panel_candidates": "panel_id", "kr_norms": "norm_id", "features": "feature_id",
      "archives": "archive_id", "location_defs": "loc_id"}


def chunks(s: str, n: int = 1900) -> list[str]:
    return [s[i:i + n] for i in range(0, len(s), n)] if s else []


def to_prop(typ: str, value: str, ids: dict) -> dict:
    if typ == "title":
        return {"title": [{"text": {"content": value}}]}
    if typ == "text":
        return {"rich_text": [{"text": {"content": c}} for c in chunks(value)]}
    if typ == "select":
        return {"select": {"name": value} if value else None}
    if typ == "multi":
        return {"multi_select": [{"name": x} for x in lst(value)]}
    if typ == "checkbox":
        return {"checkbox": value == "TRUE"}
    if typ == "number":
        return {"number": float(value) if value else None}
    if typ == "url":
        return {"url": value or None}
    if typ.startswith("relation:"):
        target = typ.split(":", 1)[1]
        missing = [x for x in lst(value) if x not in ids.get(target, {})]
        if missing:
            raise RuntimeError(f"relation to {target} missing pages for {missing}")
        return {"relation": [{"id": ids[target][x]} for x in lst(value)]}
    raise ValueError(typ)


def from_prop(p: dict, typ: str):
    """Normalise a Notion property into the same shape as the CSV value, for comparison."""
    if typ == "title":
        return "".join(t["plain_text"] for t in p["title"])
    if typ == "text":
        return "".join(t["plain_text"] for t in p["rich_text"])
    if typ == "select":
        return p["select"]["name"] if p["select"] else ""
    if typ == "multi":
        return sorted(o["name"] for o in p["multi_select"])
    if typ == "checkbox":
        return p["checkbox"]
    if typ == "number":
        return p["number"]
    if typ == "url":
        return p["url"] or ""
    if typ.startswith("relation:"):
        return sorted(x["id"].replace("-", "") for x in p["relation"])
    raise ValueError(typ)


def expected(typ: str, value: str, ids: dict):
    if typ == "multi":
        return sorted(lst(value))
    if typ == "checkbox":
        return value == "TRUE"
    if typ == "number":
        return float(value) if value else None
    if typ.startswith("relation:"):
        t = typ.split(":", 1)[1]
        return sorted(ids[t][x].replace("-", "") for x in lst(value) if x in ids.get(t, {}))
    return value


def query_all(db: str) -> list[dict]:
    pages, cursor = [], None
    while True:
        body = {"page_size": 100, **({"start_cursor": cursor} if cursor else {})}
        res = call("POST", f"/databases/{db}/query", body)
        pages += res["results"]
        if not res.get("has_more"):
            return pages
        cursor = res["next_cursor"]


def title_of(page: dict, spec: list) -> str:
    name = spec[0][0]
    return "".join(t["plain_text"] for t in page["properties"][name]["title"])


def ensure_panel_db(cfg: dict) -> None:
    if cfg["databases"].get("panel_candidates"):
        return
    rules_db, rem_db = cfg["databases"]["rules"], cfg["databases"]["remedies"]
    sel = {"options": [{"name": n, "color": c} for n, c in
                       [("미검증", "gray"), ("검증중", "yellow"), ("검증됨", "green"), ("수정필요", "red")]]}
    body = {
        "parent": {"type": "page_id", "page_id": cfg["hub_page"]},
        "title": [{"text": {"content": "패널 실험 후보"}}],
        "description": [{"text": {"content": "한국인 패널 인상 일치도 실험 후보 (A-5). 정본: gwansang-data/data/panel_candidates.csv"}}],
        "properties": {
            "후보ID": {"title": {}}, "실험 주제": {"rich_text": {}}, "가설·내용": {"rich_text": {}},
            "관련 규칙": {"relation": {"database_id": rules_db, "type": "dual_property",
                                   "dual_property": {"synced_property_name": "패널 실험"}}},
            "규칙ID": {"rich_text": {}},
            "관련 개운 카드": {"relation": {"database_id": rem_db, "type": "dual_property",
                                      "dual_property": {"synced_property_name": "패널 실험"}}},
            "검증 상태": {"select": sel}, "출처 보고서": {"rich_text": {}},
        },
    }
    res = call("POST", "/databases", body)
    cfg["databases"]["panel_candidates"] = res["id"].replace("-", "")
    CONFIG.write_text(json.dumps(cfg, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print("created database 패널 실험 후보", res["id"])


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--verify", action="store_true", help="compare only, write nothing")
    ap.add_argument("--tables", default=",".join(ORDER))
    a = ap.parse_args()
    cfg = json.loads(CONFIG.read_text(encoding="utf-8"))
    ids = json.loads(IDS.read_text(encoding="utf-8")) if IDS.exists() else {}
    ids = {k: v for k, v in ids.items() if not k.startswith("_")}
    tables = [t for t in ORDER if t in a.tables.split(",")]
    if not a.verify and "panel_candidates" in tables:
        ensure_panel_db(cfg)

    # Map every table's existing pages first so relations resolve in any order.
    existing: dict[str, dict] = {}
    for t in ORDER:
        db = cfg["databases"].get(t)
        if not db:
            continue
        spec = SPECS[t]
        prefix = {"archives": "ARC-", "location_defs": "LOC-"}.get(t)
        for page in query_all(db) if t not in existing else []:
            key = title_of(page, spec)
            if prefix and not key.startswith(prefix):
                continue
            existing.setdefault(t, {})[key] = page
        ids[t] = {k: p["id"] for k, p in existing.get(t, {}).items()}

    problems = 0
    for t in tables:
        db, spec, pk = cfg["databases"].get(t), SPECS[t], PK[t]
        if not db:
            print(f"{t}: no database configured")
            continue
        rows = read_csv(t)
        created = updated = same = 0
        for r in rows:
            key = r[pk]
            page = existing.get(t, {}).get(key)
            diffs = []
            if page:
                for name, typ, fn in spec:
                    have = from_prop(page["properties"][name], typ) if name in page["properties"] else None
                    want = expected(typ, fn(r), ids)
                    if have != want:
                        diffs.append(name)
            if a.verify:
                if not page:
                    print(f"  MISSING {t}/{key}")
                    problems += 1
                elif diffs:
                    print(f"  DIFF    {t}/{key}: {', '.join(diffs)}")
                    problems += 1
                else:
                    same += 1
                continue
            if page and not diffs:
                same += 1
                continue
            props = {name: to_prop(typ, fn(r), ids) for name, typ, fn in spec
                     if not page or name in diffs}
            if page:
                call("PATCH", f"/pages/{page['id']}", {"properties": props})
                updated += 1
            else:
                res = call("POST", "/pages", {"parent": {"database_id": db}, "properties": props})
                ids.setdefault(t, {})[key] = res["id"]
                existing.setdefault(t, {})[key] = res
                created += 1
        extra = sorted(set(existing.get(t, {})) - {r[pk] for r in rows})
        label = "verify" if a.verify else "sync"
        print(f"{label} {t:<17} created {created:<3} updated {updated:<3} unchanged {same:<3}"
              + (f" | in Notion only: {', '.join(extra)}" if extra else ""))

    if not a.verify:
        out = {"_hub": {"config": "notion/config.json"}, **ids}
        IDS.write_text(json.dumps(out, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    if a.verify:
        print(f"\n{problems} rows differ from the CSVs")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
