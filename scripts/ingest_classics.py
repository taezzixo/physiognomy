"""원전 대조형 규칙 적재: reports/classics/<보고서ID>/*.json → data/rules.csv

    python3 scripts/ingest_classics.py reports/classics/RPT-A-002 --report-id RPT-A-002 \
        --title "..." --date 2026-11-30 [--check]

입력 항목(JSON 배열):
  p  부위(part_group)     t  규칙명            q  원문 인용 (문자열 또는 배열, 원문 그대로)
  tr 직역                 s  현대어 요약       v  전통 판정
  st 상태(표준/학파별 해석/…)  ts 신뢰점수(1–5)   r  개운 카드 ID 배열
  m  측정 등급            mt 측정 지표 ID 배열(선택)   f 특징 조건(선택, 없으면 규칙명)

- 인용문마다 sources/kanripo 원문에서 위치를 찾는다(공백·구두점 무시). 하나라도 못 찾으면 오류로 멈춘다.
- 찾은 위치로 원전 ID, 판본·위치(권·쪽), 본문/주석 층위를 자동으로 채운다.
- 같은 인용문(정규화 기준)은 같은 행으로 갱신되어 규칙 ID가 바뀌지 않는다.
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from classics_corpus import locate, norm, simp
from common import read_csv, upsert, write_csv

STATUS = {"표준", "학파별 해석", "현대 해석", "서비스 사용 제외"}


def build(entries: list[dict], report_id: str) -> tuple[list[dict], list[str]]:
    rows, errors = [], []
    for i, e in enumerate(entries, 1):
        where = f"#{i} {e.get('p')} {e.get('t', '')[:20]}"
        quotes = e["q"] if isinstance(e["q"], list) else [e["q"]]
        hits = []
        for q in quotes:
            h = locate(q)
            if not h:
                errors.append(f"{where}: 원문에서 못 찾음 — {q}")
            hits += h[:1]
        if e.get("st") not in STATUS:
            errors.append(f"{where}: 상태 {e.get('st')!r}")
        if not hits:
            continue
        cls = list(dict.fromkeys(h["classic_id"] for h in hits))
        titles = list(dict.fromkeys(f"《{h['title']}》" for h in hits))
        layers = list(dict.fromkeys(h["layer"] for h in hits))
        rows.append({
            "part_group": e["p"], "rule_title": e["t"], "status": e["st"],
            "v1_included": e["st"] != "서비스 사용 제외", "trust_score": e["ts"],
            "exclusion_reasons": e.get("x", []),
            "service_note": (("四庫全書 文淵閣本(Kanripo) 원문과 인용문 일치를 자동 확인함. 직역·현대어 요약은 검수 전" if all(h["book"].startswith("KR3g") or h["book"] == "KR3k0003" for h in hits) else "四部叢刊本 등 Kanripo 원문(판본은 위치 칸 참조)과 인용문 일치를 자동 확인함. 직역·현대어 요약은 검수 전") if all(h["book"].startswith("KR") for h in hits) else "殆知閣 입력본(간체) 원문과 인용문 일치를 자동 확인함. 판본 대조·직역 검수 전"),
            "classic_ids": cls, "classics_summary": "·".join(titles), "classics_unmapped": [],
            "feature_condition": e.get("f", e["t"]),
            "original_quote": "".join(f"「{q}」" for q in quotes),
            "edition_location": "; ".join(h["cite"] for h in hits),
            "text_layer": layers, "text_layer_raw": "·".join(layers),
            "first_source": "·".join(titles),
            "literal_translation": e["tr"], "modern_summary": e["s"], "translation_note": e.get("n", ""),
            "traditional_verdict": e["v"], "service_fit": e.get("fit", "사용 가능"),
            "measurability": e["m"], "measurability_raw": e["m"],
            "metric_ids": e.get("mt", []), "remedy_ids": e["r"],
            "panel_candidate": False, "compliance_check": "미검토",
            "source_report": report_id, "verification": "검증중",
        })
    return rows, errors


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("folder")
    ap.add_argument("--report-id", required=True)
    ap.add_argument("--title", default="")
    ap.add_argument("--date", default="")
    ap.add_argument("--check", action="store_true", help="원문 대조만 하고 쓰지 않음")
    a = ap.parse_args()
    entries = []
    for f in sorted(Path(a.folder).glob("*.json")):
        entries += json.loads(f.read_text(encoding="utf-8"))
    rows, errors = build(entries, a.report_id)
    seen = {}
    for r in rows:
        k = norm(r["original_quote"])
        if k in seen:
            errors.append(f"인용문 중복: {r['rule_title']} / {seen[k]}")
        seen[k] = r["rule_title"]
    import re as _re
    existing = []
    for r in read_csv("rules"):
        if r["source_report"] != a.report_id:
            existing += [simp(q) for q in _re.findall(r"「([^」]+)」", r["original_quote"])]
    for r in rows:
        for q in _re.findall(r"「([^」]+)」", r["original_quote"]):
            nq = simp(q)
            clash = next((e for e in existing if nq in e or e in nq), None)
            if clash:
                errors.append(f"기존 규칙 인용문과 겹침: {r['rule_title']} — {q} / {clash[:20]}")
    for e in errors:
        print("ERROR", e)
    by_part: dict[str, int] = {}
    for r in rows:
        by_part[r["part_group"]] = by_part.get(r["part_group"], 0) + 1
    print(f"{len(entries)}개 항목, 원문 대조 통과 {len(rows) - 0}개, 오류 {len(errors)}개 | " +
          ", ".join(f"{k} {v}" for k, v in sorted(by_part.items())))
    if errors or a.check:
        return 1 if errors else 0

    if a.title:
        reports = [r for r in read_csv("reports") if r["report_id"] != a.report_id]
        reports.append({"report_id": a.report_id, "module": a.report_id.split("-")[1], "title": a.title,
                        "file": f"{a.folder}/*.json (원문: sources/kanripo)", "received_date": a.date,
                        "generator": "Claude 작성 (Kanripo 四庫全書 文淵閣本 원문 대조, 인용문 자동 검증)",
                        "verification": "검증중",
                        "note": "인용문은 원문과 기계 대조로 일치 확인. 직역·현대어 요약·판정은 전문가 검수 전"})
        write_csv("reports", reports)
    for part in sorted(by_part):
        res = upsert("rules", [r for r in rows if r["part_group"] == part],
                     natural_key=lambda r: norm(r["original_quote"]), id_prefix=part)
        print(f"rules {part}: +{res['added']} 갱신 {res['updated']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
