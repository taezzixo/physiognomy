// 실제 사진 측정(로컬 전용):  node quality/realphoto.mjs <기준점.json>  → quality/realphoto.json
// 사진과 얼굴 기준점은 저장소에 넣지 않는다. 합계 수치와 엔진 지문만 남기고, 엔진이 바뀌면 gate.mjs가 다시 재라고 막는다.
//   입력 형식: { "01F": { W, H, exif, stats, img: [원본W, 원본H], age?, res: MediaPipe 결과 } }  (이름의 세 번째 글자 = 성별)
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import { analyzePhoto, canonicalValues, combine, distanceSensitiveItems } from "../app/engine.js";
const root = fileURLToPath(new URL("..", import.meta.url));
export const fingerprint = () => createHash("sha256").update(["app/engine.js", "app/exif.js", "data/measure_items.csv", "app/models/face_landmarker.task"].map((p) => createHash("sha256").update(readFileSync(root + p)).digest("hex")).join()).digest("hex").slice(0, 16);

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const J = (p) => JSON.parse(readFileSync(p, "utf8"));
  const set = J(process.argv[2]), bindings = J(root + "app/data/bindings.json"), { vertices } = J(root + "app/config/canonical_face.json");
  const canon = canonicalValues(vertices), sensitive = distanceSensitiveItems(vertices, bindings.items);
  let photos = 0, all = 0, read = 0; const items = {}, holds = {};
  for (const [id, p] of Object.entries(set)) {
    const prof = { sex: id[2], age: p.age || "20-39" };
    const ph = analyzePhoto(p.res, p.W, p.H, p.stats, "front", bindings, prof, canon, { exif: p.exif, sensitive, fileW: p.img[0], fileH: p.img[1] });
    if (!ph.ok) continue;
    photos++;
    for (const r of combine([ph], bindings, prof, canon).rows) {
      if (!r.cat || r.category === "reference") continue;
      all++;
      if (r.hold) { holds[r.hold.kind] = (holds[r.hold.kind] || 0) + 1; continue; }
      read++; const b = (items[r.id] ??= {}); b[r.category] = (b[r.category] || 0) + 1;
    }
  }
  const skews = Object.entries(items).map(([id, b]) => [id, Object.values(b).reduce((x, y) => x + y, 0), Math.max(...Object.values(b))]).filter(([, n]) => n >= 10).map(([id, n, m]) => [id, m / n]);
  const out = { engine: fingerprint(), measured: new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10), result: { min_photos: photos, coverage: read / all, max_skew: skews.length ? Math.max(...skews.map((x) => x[1])) : null }, skew_items: Object.fromEntries(skews), measured_items: all, read, holds };
  writeFileSync(root + "quality/realphoto.json", JSON.stringify(out, null, 1) + "\n");
  console.log(out, items);
}
