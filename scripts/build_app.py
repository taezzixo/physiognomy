"""앱(app/)이 읽는 데이터를 dist/standards에서 복사하고, 연결표(bindings.json)를 검사한다.

    python3 scripts/build_app.py

- dist/standards/*.json → app/data/
- 모델 파일 속 표준 얼굴 모형 → app/config/canonical_face.json (측정 보정용)
- app/config/bindings.json 의 규칙ID·처방ID·측정지표ID가 실제 데이터에 있는지,
  규칙이 v1 노출 대상인지, 처방이 활성 상태인지 확인한다. 하나라도 틀리면 종료 코드 1.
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


def main():
    errors = []
    rules = {r["rule_id"]: r for r in load("rules")}
    remedies = {r["remedy_id"]: r for r in load("remedies")}
    metrics = {m["metric_id"] for m in load("metrics")}
    bindings = json.loads((APP / "config" / "bindings.json").read_text(encoding="utf-8"))

    def check_rule(rid, where):
        if rid not in rules:
            errors.append(f"{where}: 규칙 {rid} 없음 (v1 노출 규칙만 dist에 들어감)")

    def check_remedy(rid, where):
        if rid not in remedies:
            errors.append(f"{where}: 처방 {rid} 없음 또는 비활성")

    ids = set()
    for item in bindings["items"]:
        where = f"items.{item['id']}"
        if item["id"] in ids:
            errors.append(f"{where}: id 중복")
        ids.add(item["id"])
        if item.get("metric") not in metrics:
            errors.append(f"{where}: 측정지표 {item.get('metric')} 없음")
        for cat, m in (item.get("bind") or {}).items():
            check_rule(m["rule"], f"{where}.bind.{cat}")
            if m["role"] not in ("strength", "improve", "perspective"):
                errors.append(f"{where}.bind.{cat}: role '{m['role']}' 허용 안 됨")
    for key, g in bindings["goals"].items():
        for rid in g["remedies"]:
            check_remedy(rid, f"goals.{key}")
    for rid in bindings["immediate"]:
        check_remedy(rid, "immediate")

    # 연결된 규칙이 가리키는 처방도 살아 있어야 한다
    for item in bindings["items"]:
        for m in (item.get("bind") or {}).values():
            for rem in rules.get(m["rule"], {}).get("remedy_ids", []):
                if rem not in remedies:
                    print(f"참고: {m['rule']}의 처방 {rem}은 비활성이라 앱에서 빠짐")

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
    for src in sorted(DIST.glob("*.json")):
        shutil.copy2(src, OUT / src.name)
    print(f"app/data에 {len(list(DIST.glob('*.json')))}개 파일 복사, 연결표 {len(bindings['items'])}개 항목 검사 통과")


if __name__ == "__main__":
    main()
