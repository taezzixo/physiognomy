"""Ingest a module A (정법 규칙) research report into data/*.csv.

Usage:
    python scripts/ingest_module_a.py <report.md> --report-id RPT-A-001 \
        --title "..." --date 2026-11-24 [--generator "..."]

The report is copied to reports/module-a/, every table is parsed, and rows are
upserted by natural key so a later report updates existing records instead of
duplicating them. New rows come in as verification=미검증.
"""
from __future__ import annotations

import argparse
import re
import shutil
from pathlib import Path

from common import (ROOT, clean, expand_rule_ids, extract_tables, find_table, first_url,
                    read_csv, remedy_ids, upsert, write_csv)

CLASSIC_ALIASES = {
    "人倫大統賦": ["人倫大統賦", "大統賦"],
    "太清神鑑": ["太清神鑑", "太清"],
    "玉管照神局": ["玉管照神局", "玉管"],
    "月波洞中記": ["月波洞中記", "月波"],
    "神相全編": ["神相全編", "神異賦"],
    "冰鑑": ["冰鑑"],
    "麻衣相法": ["麻衣相法", "麻衣"],
    "相理衡真": ["相理衡真"],
    "柳莊相法": ["柳莊相法", "柳莊"],
    "神相鐵關刀": ["神相鐵關刀", "鐵關刀"],
    "神相水鏡集": ["神相水鏡集", "水鏡集"],
    "南北相法·修身錄": ["南北相法", "修身錄"],
    "人政·測人": ["人政", "測人"],
    "心相篇 / 荀子·非相篇": ["心相篇", "非相"],
}

EXCLUSION_KEYWORDS = [("수명", "수명·사망 단정"), ("성차별", "성차별·극부"),
                      ("범죄", "범죄·장애 비하"), ("의료", "의료진단·유인"), ("미확인", "원문 미확인")]


def norm_measurability(raw: str) -> str:
    s = clean(raw)
    if "정지사진 불가" in s or "모달" in s:
        return "별도모달(음성/영상)"
    if "불가" in s:
        return "측정불가(정성)"
    if s.startswith("반정량") or s.startswith("정량/반정량"):
        return "반정량"
    if s.startswith("정량"):
        return "정량"
    if s.startswith("비랜드마크"):
        return "비랜드마크(보조CV)"
    if "모달" in s:
        return "별도모달(음성/영상)"
    if s.startswith("정성") or s.startswith("측정불가"):
        return "측정불가(정성)"
    return ""


def text_layers(raw: str) -> list[str]:
    s = clean(raw)
    out = []
    for token, label in [("본문", "본문"), ("주석", "주석"), ("論", "증보"), ("증보", "증보"),
                         ("도설", "도설"), ("인용", "인용"), ("현대", "현대 덧붙임")]:
        if token in s and label not in out:
            out.append(label)
    return out


def split_translation(raw: str) -> tuple[str, str, str]:
    s = clean(raw)
    lit = re.search(r"직역\s*[:：]\s*(.*?)(?=요약\s*[:：]|불확실|$)", s)
    summ = re.search(r"요약\s*[:：]\s*(.*?)(?=불확실|$)", s)
    unc = re.search(r"(불확실[^:：]*[:：]?\s*.*)$", s)
    if not lit and not summ:
        return s, "", ""
    return (lit.group(1).strip(" /") if lit else "",
            summ.group(1).strip(" /") if summ else "",
            unc.group(1).strip() if unc else "")


def hanja_of(title_cell: str) -> tuple[str, str]:
    s = clean(title_cell)
    m = re.search(r"\(([^)]+)\)", s)
    hanja = m.group(1).strip() if m else s
    ko = s[: m.start()].strip() if m else s
    return ko, hanja


def apply_corrections(report_id: str) -> list[str]:
    """Apply corrections/<report_id>.json: hand fixes for defects in the source report.

    Format: [{"table": "metrics", "id": "MET-08", "set": {"col": "value"}, "reason": "..."}]
    They run after every ingest of that report, so re-ingesting keeps the fixes.
    """
    import json
    from common import load_schema
    path = ROOT / "corrections" / f"{report_id}.json"
    if not path.exists():
        return []
    done = []
    for fix in json.loads(path.read_text(encoding="utf-8")):
        table = fix["table"]
        pk = load_schema()["tables"][table]["primary_key"]
        rows = read_csv(table)
        hit = next((r for r in rows if r[pk] == fix["id"]), None)
        if not hit:
            done.append(f"{table}/{fix['id']}: NOT FOUND")
            continue
        hit.update(fix["set"])
        write_csv(table, rows)
        done.append(f"{table}/{fix['id']}: {', '.join(fix['set'])} ({fix['reason']})")
    return done


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("report")
    ap.add_argument("--report-id", required=True)
    ap.add_argument("--title", required=True)
    ap.add_argument("--date", required=True)
    ap.add_argument("--generator", default="")
    a = ap.parse_args()

    src = Path(a.report)
    md = src.read_text(encoding="utf-8")
    dest = ROOT / "reports" / "module-a" / f"{a.date}_{a.report_id}.md"
    dest.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(src, dest)

    tables = extract_tables(md)
    rid = a.report_id
    base = {"source_report": rid, "verification": "미검증"}
    log = []

    log.append(upsert("reports", [{
        "report_id": rid, "module": "A", "title": a.title,
        "file": str(dest.relative_to(ROOT)), "received_date": a.date,
        "generator": a.generator, "verification": "미검증",
        "note": "딥리서치 결과. 수치·서지·원문은 1차 자료로 확인 전까지 미검증",
    }], lambda r: r["report_id"]))

    # A1-1 classics
    t = find_table(tables, "표 A1-1")
    rows = []
    for r in t["rows"]:
        ko, hanja = hanja_of(r[0])
        tier = re.search(r"Tier\s*(\d)", clean(r[5]))
        rows.append({**base, "title_ko": ko, "title_hanja": hanja,
                     "aliases": CLASSIC_ALIASES.get(hanja, [hanja]),
                     "region_period": clean(r[1]), "traditional_author": clean(r[2]),
                     "attribution_note": clean(r[3]), "editions": clean(r[4]),
                     "tier": tier.group(1) if tier else "", "tier_label": clean(r[5]),
                     "url": first_url(r[6]), "note": clean(r[6])})
    log.append(upsert("classics", rows, lambda r: r["title_hanja"], "CLS"))

    # A1-2 archives
    t = find_table(tables, "표 A1-2")
    rows = [{**base, "name": clean(r[0]), "url": clean(r[1]), "holdings": clean(r[2]),
             "quality_note": clean(r[3]), "copyright_note": clean(r[4])} for r in t["rows"]]
    log.append(upsert("archives", rows, lambda r: r["name"], "ARC"))

    # A3-1 remedies
    t = find_table(tables, "표 A3-1")
    rows = []
    for r in t["rows"]:
        lit, summ, _ = split_translation(r[6])
        code = clean(r[0])
        rows.append({**base, "remedy_id": code, "domain": clean(r[1]), "stance": clean(r[2]),
                     "active": not code.startswith("REM-EXCL"),
                     "original_quote": clean(r[3]), "edition_location": clean(r[4]),
                     "layer": clean(r[5]), "literal_translation": lit, "modern_summary": summ,
                     "cross_evidence": clean(r[7])})
    log.append(upsert("remedies", rows, lambda r: r["remedy_id"]))

    # A2-2 location definitions
    t = find_table(tables, "표 A2-2")
    rows = [{**base, "concept": clean(r[0]), "def_primary": clean(r[1]),
             "def_alternative": clean(r[2]), "adopted_standard": clean(r[3])} for r in t["rows"]]
    log.append(upsert("location_defs", rows, lambda r: r["concept"], "LOC"))

    # A4-1 metrics
    t = find_table(tables, "표 A4-1")
    rows = []
    for r in t["rows"]:
        rows.append({**base, "rule_ids": expand_rule_ids(clean(r[0])), "rule_ids_raw": clean(r[0]),
                     "target_feature": clean(r[1]), "measurability": norm_measurability(r[2]),
                     "measurability_raw": clean(r[2]), "formula": clean(r[3]),
                     "normal_criterion": clean(r[4]), "distortion_risk": clean(r[5])})
    log.append(upsert("metrics", rows, lambda r: (r["rule_ids_raw"], r["target_feature"]), "MET"))

    # A4-2 Korean norms
    t = find_table(tables, "표 A4-2")
    rows = [{**base, "metric_name": clean(r[0]), "population": clean(r[1]), "mean_sd": clean(r[2]),
             "p20": clean(r[3]), "p25": clean(r[4]), "p50": clean(r[5]), "p75": clean(r[6]),
             "p80": clean(r[7]), "source_note": clean(r[8])} for r in t["rows"]]
    log.append(upsert("kr_norms", rows, lambda r: (r["metric_name"], r["population"]), "NORM"))

    # A5-1 features
    t = find_table(tables, "표 A5-1")
    rows = []
    for r in t["rows"]:
        agr = clean(r[7])
        m = re.match(r"(\S+)\s*\((.*)\)", agr)
        rows.append({**base, "part_group": clean(r[1]), "feature": clean(r[2]),
                     "classic_reading": clean(r[3]), "korea_modern": clean(r[4]),
                     "japan_modern": clean(r[5]), "china_hk_modern": clean(r[6]),
                     "agreement_level": m.group(1) if m else agr,
                     "agreement_type": m.group(2) if m else ""})
    log.append(upsert("features", rows, lambda r: r["feature"], "FEAT"))

    # A-5 panel candidates (numbered blockquote list in the prose)
    panel_rows, in_panel = [], False
    for line in md.split("\n"):
        if "패널 인상 일치도 실증 실험 후보" in line:
            in_panel = True
            continue
        if in_panel and line.startswith("#"):
            break
        m = re.match(r">\s*(\d+)\.\s*\*\*(.+?)\*\*\s*[—-]\s*(.+)$", line.strip()) if in_panel else None
        if m:
            body = clean(m.group(3))
            panel_rows.append({**base, "title": clean(m.group(2)), "hypothesis": body,
                               "rule_ids": expand_rule_ids(body), "remedy_ids": remedy_ids(body)})
    log.append(upsert("panel_candidates", panel_rows, lambda r: r["title"], "PANEL"))
    panel_rule_ids = {x for r in panel_rows for x in r["rule_ids"]}

    # exclusion reasons by rule (v1 aggregate table)
    excl = {}
    for t in tables:
        if t["header"] and clean(t["header"][0]).startswith("제외 주 사유"):
            for r in t["rows"]:
                label = next((lab for kw, lab in EXCLUSION_KEYWORDS if kw in clean(r[0])), None)
                if label:
                    for x in expand_rule_ids(clean(r[3])):
                        excl.setdefault(x, []).append(label)

    # alias -> classic_id
    alias = {}
    for c in read_csv("classics"):
        for al in filter(None, c["aliases"].split(";")):
            alias[al] = c["classic_id"]

    metrics_by_rule = {}
    for m_ in read_csv("metrics"):
        for x in filter(None, m_["rule_ids"].split(";")):
            metrics_by_rule.setdefault(x, []).append(m_["metric_id"])

    # A2-1 details + A6-1 master -> rules
    detail = {clean(r[0]): r for r in find_table(tables, "표 A2-1")["rows"]}
    master = find_table(tables, "표 A6-1")["rows"]
    rows = []
    for r in master:
        rule = clean(r[0])
        d = detail.get(rule)
        toks = re.findall(r"《([^》]+)》", r[3])
        cls_ids, unmapped = [], []
        for tok in toks:
            hit = next((alias[al] for al in sorted(alias, key=len, reverse=True) if al in tok), None)
            if hit and hit not in cls_ids:
                cls_ids.append(hit)
            elif not hit and tok not in unmapped:
                unmapped.append(tok)
        status = clean(r[4])
        row = {**base, "rule_id": rule, "part_group": clean(r[1]), "rule_title": clean(r[2]),
               "status": status, "v1_included": "포함" in clean(r[8]),
               "trust_score": clean(r[5]), "exclusion_reasons": excl.get(rule, []),
               "service_note": clean(r[9]), "classic_ids": cls_ids,
               "classics_summary": clean(r[3]), "classics_unmapped": unmapped,
               "measurability": norm_measurability(r[6]), "measurability_raw": clean(r[6]),
               "metric_ids": metrics_by_rule.get(rule, []),
               "remedy_ids": remedy_ids(r[7]), "panel_candidate": rule in panel_rule_ids,
               "compliance_check": "차단(제외)" if status == "서비스 사용 제외" else "미검토"}
        if d:
            lit, summ, unc = split_translation(d[7])
            row.update({"feature_condition": clean(d[2]), "original_quote": clean(d[3]),
                        "edition_location": clean(d[4]), "text_layer": text_layers(d[5]),
                        "text_layer_raw": clean(d[5]), "first_source": clean(d[6]),
                        "literal_translation": lit, "modern_summary": summ,
                        "translation_note": unc, "traditional_verdict": clean(d[8]),
                        "service_fit": clean(d[9])})
        rows.append(row)
    log.append(upsert("rules", rows, lambda r: r["rule_id"]))

    fixes = apply_corrections(rid)

    print(f"report {rid} -> {dest.relative_to(ROOT)}")
    for f in fixes:
        print(f"  correction {f}")
    for e in log:
        print(f"  {e['table']:<17} +{e['added']:<3} ~{e['updated']:<3} total {e['total']}")
    missing = [clean(r[0]) for r in master if clean(r[0]) not in detail]
    if missing:
        print("  rules without A2-1 detail (A-6 only):", ", ".join(missing))


if __name__ == "__main__":
    main()
