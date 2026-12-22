"""앱(app/)이 읽는 데이터를 만든다.

    python3 scripts/build_app.py

- dist/standards 의 규칙·처방 → app/data/
- DB 표 measure_items · interpretations · goal_remedies · remedy_actions → app/data/bindings.json
  (연결된 규칙이 v1 노출 대상인지, 처방이 활성인지 확인. 하나라도 틀리면 종료 코드 1)
- 모델 파일 속 표준 얼굴 모형 → app/config/canonical_face.json (측정 보정용)
"""
import json
import shutil
import struct
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DIST = ROOT / "dist" / "standards"
APP = ROOT / "app"
OUT = APP / "data"
VENDOR_FILES = [
    "vendor/mediapipe/vision_bundle.mjs",
    "vendor/mediapipe/wasm/vision_wasm_internal.js",
    "vendor/mediapipe/wasm/vision_wasm_internal.wasm",
    "vendor/mediapipe/wasm/vision_wasm_nosimd_internal.js",
    "vendor/mediapipe/wasm/vision_wasm_nosimd_internal.wasm",
    "models/face_landmarker.task",
]


def _varint(b, i):
    r = s = 0
    while True:
        c = b[i]
        i += 1
        r |= (c & 0x7F) << s
        s += 7
        if c < 0x80:
            return r, i


def _fields(b):
    i, out = 0, []
    while i < len(b):
        k, i = _varint(b, i)
        f, t = k >> 3, k & 7
        if t == 0:
            v, i = _varint(b, i)
        elif t == 2:
            n, i = _varint(b, i)
            v, i = b[i:i + n], i + n
        elif t == 5:
            v, i = b[i:i + 4], i + 4
        elif t == 1:
            v, i = b[i:i + 8], i + 8
        else:
            raise ValueError(f"protobuf wire type {t}")
        out.append((f, v))
    return out


def extract_canonical_face(task_path):
    """face_landmarker.task 안의 표준 얼굴 모형(468점, 3D)을 꺼낸다.

    geometry_pipeline_metadata_landmarks.binarypb → canonical_mesh(1) → vertex_buffer(3, x y z u v 반복).
    앱은 이 모형을 정면에서 본 측정값을 '평균 얼굴'로 삼아 기준치를 보정한다.
    """
    meta = zipfile.ZipFile(task_path).read("geometry_pipeline_metadata_landmarks.binarypb")
    mesh = next(v for f, v in _fields(meta) if f == 1)
    floats = [struct.unpack("<f", v)[0] for f, v in _fields(mesh) if f == 3]
    if len(floats) != 468 * 5:
        raise ValueError(f"표준 얼굴 정점 수가 다름: {len(floats)} floats")
    return [[round(floats[i * 5], 5), round(floats[i * 5 + 1], 5), round(floats[i * 5 + 2], 5)] for i in range(468)]


def load(name):
    return json.loads((DIST / f"{name}.json").read_text(encoding="utf-8"))


ROLE = {"강점": "strength", "보완": "improve", "다른 관점": "perspective", "서술": "describe"}


def parse_range(text):
    lo, hi = text.split("~")
    return [float(lo), float(hi)]


def build_bindings(errors):
    """DB 표(측정 항목·측정-해석 연결·목표별 처방·실천 카드)를 앱 엔진이 읽는 하나의 JSON으로 묶는다."""
    rules = {r["rule_id"]: r for r in load("rules")}
    remedies = {r["remedy_id"]: r for r in load("remedies")}
    items = sorted(load("measure_items"), key=lambda r: r["sort"])
    interps = load("interpretations")
    out_items = []
    for it in items:
        o = {"id": it["item_id"], "label": it["label"], "part": it["part_group"], "zone": it["zone"],
             "view": it["view"], "metric": it["metric_id"], "calib": None if it["calib"] == "없음" else it["calib"],
             "provisional": it["provisional"], "grade": it["evidence_grade"], "formula": it["formula"],
             "rangeNote": it["range_note"], "caution": it["caution"], "verification": it["verification"], "cats": {}}
        for r in it["ranges"]:
            key, val = r.split(":", 1)
            if "@" in key:
                sex, age = key.split("@")
                o.setdefault("rangesByAge", {}).setdefault(sex, {})[age] = parse_range(val)
            else:
                o.setdefault("ranges", {})[key] = parse_range(val)
        if it["photo_ref"]:
            o["photoRef"] = float(it["photo_ref"])
            o["photoRefNote"] = it["photo_ref_note"]
        if it["threshold"]:
            o["threshold"] = float(it["threshold"])
        if it["band"]:
            o["band"] = parse_range(it["band"])
        for row in interps:
            if row["item_id"] != it["item_id"]:
                continue
            if row["rule_id"] and row["rule_id"] not in rules:
                errors.append(f"{row['interp_id']}: 규칙 {row['rule_id']}이 앱 데이터에 없음")
            elif row["rule_id"] and not (rules[row["rule_id"]].get("display_ok") and rules[row["rule_id"]].get("display_text")):
                errors.append(f"{row['interp_id']}: 규칙 {row['rule_id']}에 검토된 표시 문장이 없음")
            o["cats"][row["category"]] = {"id": row["interp_id"], "word": row["word"], "reading": row["reading"],
                                          "rule": row["rule_id"] or None, "role": ROLE[row["role"]]}
        out_items.append(o)

    goals = {}
    for g in sorted(load("goal_remedies"), key=lambda r: (r["goal_id"], r["priority"])):
        if g["remedy_id"] not in remedies:
            errors.append(f"{g['gr_id']}: 처방 {g['remedy_id']} 없음 또는 비활성")
        goals.setdefault(g["goal_id"], {"label": g["goal_label"], "remedies": []})["remedies"].append(
            {"id": g["remedy_id"], "priority": g["priority"], "reason": g["reason"]})

    actions = {}
    for a in load("remedy_actions"):
        if a["remedy_id"] not in remedies:
            errors.append(f"{a['action_id']}: 처방 {a['remedy_id']} 없음 또는 비활성")
        actions[a["remedy_id"]] = {"id": a["action_id"], "title": a["title"], "timing": a["timing"],
                                   "steps": a["steps"], "check": a["self_check"], "caution": a["caution"]}
    for rid in remedies:
        if rid not in actions:
            print(f"참고: 처방 {rid}에 실천 카드가 없음")

    manifest = load("manifest")
    return {"version": f"{manifest['schema_version']} · {manifest['built']}", "reports": manifest["reports"],
            "items": out_items, "goals": goals, "actions": actions}


def main():
    errors = []
    bindings = build_bindings(errors)
    missing = [f for f in VENDOR_FILES if not (APP / f).exists()]
    for f in missing:
        errors.append(f"app/{f} 없음 (MediaPipe 파일, README의 '앱' 절 참고)")
    if errors:
        print("오류:")
        for e in errors:
            print(" -", e)
        sys.exit(1)

    canon = extract_canonical_face(APP / "models" / "face_landmarker.task")
    (APP / "config" / "canonical_face.json").write_text(
        json.dumps({"source": "MediaPipe face_landmarker.task canonical_mesh (y가 위쪽인 3D 좌표)", "vertices": canon},
                   separators=(",", ":")), encoding="utf-8")

    OUT.mkdir(exist_ok=True)
    for name in ("rules", "remedies", "manifest"):
        shutil.copy2(DIST / f"{name}.json", OUT / f"{name}.json")
    for stale in ("metrics", "kr_norms", "location_defs"):
        (OUT / f"{stale}.json").unlink(missing_ok=True)
    (OUT / "bindings.json").write_text(json.dumps(bindings, ensure_ascii=False, indent=1), encoding="utf-8")
    n = sum(len(i["cats"]) for i in bindings["items"])
    print(f"app/data: rules·remedies·manifest 복사, bindings.json 생성 (측정 {len(bindings['items'])}개 · 해석 {n}개 · "
          f"목표 {len(bindings['goals'])}개 · 실천 카드 {len(bindings['actions'])}개)")


if __name__ == "__main__":
    main()
