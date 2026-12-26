// 판독 안정화 테스트:  node tests/stabilize.test.mjs
//  1) 틀 자르기 → 되돌리기(normBoxes·unmapLandmarks)를 거쳐도 기준점과 측정값이 그대로여야 한다.
//  2) stabilize()는 틀 사진 값의 평균을 쓰고, 거부 여부·점수·뺄 항목은 원래 사진 것을 둔다. 다른 얼굴을 읽은 틀은 버린다.
//  3) EXIF 초점거리가 없는 사진은 원근 보정을 하지 않고, 있는 사진만 보정한다.
//  4) nearEdge(): 구간 폭 10% 안이면 경계.
// 기준 미달이면 종료 코드 1.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { analyzePhoto, canonicalValues, measure, simulateLandmarks, normBoxes, unmapLandmarks, unmapResult, stabilize, nearEdge, setPitchBaseline, distanceSensitiveItems } from "../app/engine.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const { vertices } = JSON.parse(readFileSync(root + "app/config/canonical_face.json", "utf8"));
const bindings = JSON.parse(readFileSync(root + "app/data/bindings.json", "utf8"));
setPitchBaseline(vertices);
const canon = canonicalValues(vertices);
const sensitive = distanceSensitiveItems(vertices, bindings.items);
const profile = { sex: "F", age: "20-39", goal: "daily" };
let fail = 0;
const check = (ok, msg) => { if (!ok) { fail++; console.log("  실패:", msg); } };
const W = 960, H = 1280;
const lm = simulateLandmarks(vertices, { distanceMm: 600, width: W, height: H });
const res = (l) => ({ faceLandmarks: [l], faceBlendshapes: [], facialTransformationMatrixes: [] });

// 1) 틀 좌표로 옮겼다가 되돌리기
const boxes = normBoxes(lm, W, H);
check(boxes.length === 3, "틀이 3개가 아님");
check(boxes[0].w < boxes[1].w && boxes[1].w < boxes[2].w, "틀이 작은 것부터 큰 순서가 아님");
let maxErr = 0;
for (const b of boxes) {
  const sx = b.outW / b.k, sy = b.outH / b.k;
  const inCrop = lm.map((p) => ({ x: (p.x * W - b.x0) / sx, y: (p.y * H - b.y0) / sy, z: (p.z * W) / sx }));
  const back = unmapLandmarks(inCrop, b, W, H);
  back.forEach((p, i) => { maxErr = Math.max(maxErr, Math.abs(p.x - lm[i].x) * W, Math.abs(p.y - lm[i].y) * H, Math.abs(p.z - lm[i].z) * W); });
  const span = (a) => Math.max(...a) - Math.min(...a);
  const face = Math.max(span(lm.map((p) => p.x * W)), span(lm.map((p) => p.y * H))); // 기준점 범위의 긴 변
  check(Math.abs(face * b.k - 360) < 1, `틀 안 얼굴 크기가 360px이 아님 (${(face * b.k).toFixed(1)})`);
}
check(maxErr < 1e-6, `되돌린 기준점 오차 ${maxErr}px`);
const v0 = measure(lm, W, H).values;
const b1 = boxes[1], sx = b1.outW / b1.k, sy = b1.outH / b1.k;
const v1 = measure(unmapResult(res(lm.map((p) => ({ x: (p.x * W - b1.x0) / sx, y: (p.y * H - b1.y0) / sy, z: (p.z * W) / sx }))), b1, W, H).faceLandmarks[0], W, H).values;
for (const k of Object.keys(v0)) check(Math.abs(v0[k] - v1[k]) < 1e-9, `되돌린 뒤 ${k} 값이 달라짐`);

// 2) stabilize
const read = (l, exif = null) => analyzePhoto(res(l), W, H, { brightness: 120, clipped: 0, sharpness: 200 }, "front", bindings, profile, canon, { exif, sensitive });
const base = read(lm);
check(base.ok, "기준 얼굴이 통과하지 못함: " + (base.issues[0] || {}).text);
const jit = (dy) => lm.map((p, i) => (i === 152 ? { ...p, y: p.y + dy } : p)); // 턱끝만 조금 옮긴 틀 사진
const reads = [read(jit(0.002)), read(jit(-0.002)), read(jit(0))];
const st = stabilize(base, reads);
const want = reads.reduce((s, r) => s + r.face.m.values.faceIndex, 0) / 3;
check(Math.abs(st.face.m.values.faceIndex - want) < 1e-12, "평균이 틀 사진 값의 평균이 아님");
check(st.face.m.stabilized === 3, "쓴 틀 사진 수가 3이 아님");
check(st.score === base.score && st.block === base.block && st.issues === base.issues, "점수·뺄 항목·안내가 원래 사진 것이 아님");
const other = read(lm.map((p) => ({ ...p, x: p.x + 0.3 }))); // 다른 자리의 얼굴
check(stabilize(base, [other]).face.m.stabilized === undefined, "다른 얼굴을 읽은 틀을 버리지 않음");
check(stabilize(base, []) === base, "틀 사진이 없으면 원래 기록을 그대로 돌려줘야 함");
const bad = { ok: false, slot: "front", issues: [{ text: "x" }] };
check(stabilize(bad, reads) === bad, "거부된 사진에 값을 넣음");

// 3) 원근 보정은 EXIF가 있을 때만
const near = simulateLandmarks(vertices, { distanceMm: 350, width: W, height: H });
check(read(near).face.m.corrected === false, "EXIF 없는 사진을 원근 보정함");
check(read(near, { focal35: 26 }).face.m.corrected === true, "EXIF 있는 사진을 원근 보정하지 않음");

// 4) 경계
const item = { id: "t" };
check(nearEdge(item, 0.505, [0.5, 0.6]) && !nearEdge(item, 0.55, [0.5, 0.6]), "범위 경계 판정이 틀림");
check(!nearEdge(item, undefined, [0.5, 0.6]) && !nearEdge(item, 0.5, null), "값·범위가 없을 때 경계로 봄");

if (fail) { console.log(`실패 ${fail}건`); process.exit(1); }
console.log("통과: 틀 되돌리기 오차 < 1e-6px, 평균·원래 기록 유지·다른 얼굴 버림, EXIF 없을 때 원근 보정 안 함, 경계 판정");
