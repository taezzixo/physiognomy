// 원근 왜곡 보정 시뮬레이션 테스트:  node tests/undistort.test.mjs
// 표준 얼굴 모형(app/config/canonical_face.json)을 핀홀 카메라로 여러 거리에서 찍은 가짜 랜드마크를 만들고,
// 보정 전·후 measure() 값을 무한 거리(정사영) 값과 비교한다. 조건을 못 맞추면 종료 코드 1.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  canonicalValues, measure, simulateLandmarks, estimateDistance, undistortLandmarks, valueError,
  distanceSensitiveItems, FRONT_KEYS, ABS_KEYS,
} from "../app/engine.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const { vertices } = JSON.parse(readFileSync(root + "app/config/canonical_face.json", "utf8"));
const { items } = JSON.parse(readFileSync(root + "app/data/bindings.json", "utf8"));
const W = 960, H = 1280; // 세로 사진(3:4), 26mm 상당
const ref = canonicalValues(vertices);
const DIST = [250, 300, 400, 600, 1000, 1500];

const fmt = (k, e) => (ABS_KEYS[k] ? `${e >= 0 ? "+" : ""}${e.toFixed(2)}${ABS_KEYS[k]}` : `${e >= 0 ? "+" : ""}${(e * 100).toFixed(1)}%`);
const errs = (vals) => Object.fromEntries(FRONT_KEYS.map((k) => [k, valueError(k, vals[k], ref[k])]));

// 보정 한 번: 가짜 랜드마크 → 거리 추정(EXIF 26mm) → 역투영 → 측정. dScale: 추정 거리에 일부러 넣는 오차
function run({ distanceMm, pitchDeg = 0, depthScale = 1, dScale = 1 }) {
  const lm = simulateLandmarks(vertices, { distanceMm, width: W, height: H, pitchDeg, depthScale });
  const est = estimateDistance(lm, W, H, { focal35: 26 });
  const used = { ...est, distanceMm: est.distanceMm * dScale };
  return { est, raw: errs(measure(lm, W, H).values), cor: errs(measure(undistortLandmarks(lm, W, H, used), W, H).values) };
}

const fails = [];
const out = [];
const line = (s = "") => out.push(s);

// 1) 거리별 보정 전/후
const byD = DIST.map((d) => ({ d, ...run({ distanceMm: d }) }));
line("### 거리별 오차 (보정 전 → 보정 후, 무한 거리 대비)");
line();
line(`| 항목 | ${DIST.map((d) => `${d / 10}cm`).join(" | ")} |`);
line(`| --- | ${DIST.map(() => "---").join(" | ")} |`);
for (const k of FRONT_KEYS) line(`| ${k} | ${byD.map((r) => `${fmt(k, r.raw[k])} → ${fmt(k, r.cor[k])}`).join(" | ")} |`);
line();
line(`거리 추정: ${byD.map((r) => `${r.d / 10}cm → ${(r.est.distanceMm / 10).toFixed(1)}cm`).join(", ")}`);
for (const r of byD) {
  if (Math.abs(r.est.distanceMm - r.d) / r.d > 0.01) fails.push(`${r.d / 10}cm 거리 추정 ${(r.est.distanceMm / 10).toFixed(1)}cm`);
  for (const k of FRONT_KEYS) {
    const e = Math.abs(r.cor[k]);
    if (ABS_KEYS[k] ? e > 0.1 : e > 0.01) fails.push(`정확한 D, ${r.d / 10}cm ${k} ${fmt(k, r.cor[k])}`);
  }
}

// 2) 30cm에서 D ±10%, 깊이 ±10% 오차
line();
line("### 30cm에서 추정 오차가 있을 때 (보정 후, 4가지 조합 중 가장 큰 오차)");
line();
line("| 항목 | 보정 전 | D ±10% | 깊이 ±10% | D·깊이 함께 |");
line("| --- | --- | --- | --- | --- |");
const worst = (cases) => Object.fromEntries(FRONT_KEYS.map((k) => [k, cases.map((c) => c.cor[k]).reduce((a, b) => (Math.abs(b) > Math.abs(a) ? b : a), 0)]));
const dOnly = worst([0.9, 1.1].map((dScale) => run({ distanceMm: 300, dScale })));
const zOnly = worst([0.9, 1.1].map((depthScale) => run({ distanceMm: 300, depthScale })));
const both = worst([0.9, 1.1].flatMap((dScale) => [0.9, 1.1].map((depthScale) => run({ distanceMm: 300, dScale, depthScale }))));
const raw30 = byD.find((r) => r.d === 300).raw;
for (const k of FRONT_KEYS) {
  line(`| ${k} | ${fmt(k, raw30[k])} | ${fmt(k, dOnly[k])} | ${fmt(k, zOnly[k])} | ${fmt(k, both[k])} |`);
  // 각도·%p 항목은 상대 오차가 없으므로 '보정 전 오차의 25% 이하로 줄었는지'로 본다
  if (ABS_KEYS[k] ? Math.abs(both[k]) > Math.max(0.1, 0.25 * Math.abs(raw30[k])) : Math.abs(both[k]) > 0.05) fails.push(`30cm ±10% ${k} ${fmt(k, both[k])}`);
}

// 3) 카메라 높이 pitch ±15° — 세로 비율 항목. 비교 기준은 정면(pitch 0°) 정사영
line();
line("### 카메라 높이 ±15°(pitch): 세로 비율 항목 (정면 정사영 대비, 보정 전 → 보정 후)");
line();
const VERT = ["thirds", "faceIndex", "philtrum"];
const PD = [300, 600];
line(`| 항목 | ${PD.flatMap((d) => [`${d / 10}cm −15°`, `${d / 10}cm +15°`]).join(" | ")} |`);
line(`| --- | ${PD.flatMap(() => ["---", "---"]).join(" | ")} |`);
const pr = PD.flatMap((d) => [-15, 15].map((pitchDeg) => run({ distanceMm: d, pitchDeg })));
for (const k of VERT) line(`| ${k} | ${pr.map((r) => `${fmt(k, r.raw[k])} → ${fmt(k, r.cor[k])}`).join(" | ")} |`);
line();
line("원근 보정은 거리 때문에 생긴 오차만 되돌리고, 고개·카메라 각도 때문에 세로가 짧아 보이는 오차는 남는다. 그래서 정면 사진에서 |pitch| 10–22°는 감점·안내, 22° 초과는 세로 비율 항목을 뺀다.");

// 4) 거리 민감 항목(앱이 photoQuality에서 쓰는 목록)
const sens = distanceSensitiveItems(vertices, items);
line();
line(`거리 민감 항목(30cm 보정 전 오차 10% 초과, 각도는 판정 폭의 10% 초과): ${[...sens].join(", ")}`);

console.log(out.join("\n"));
if (fails.length) {
  console.error(`\n실패 ${fails.length}건:\n- ${fails.join("\n- ")}`);
  process.exit(1);
}
console.log("\n통과: 정확한 D에서 모든 항목 오차 < 1%(각도 < 0.1°), 30cm D·깊이 ±10%에서 < 5%(각도는 보정 전 오차의 25% 이하)");
