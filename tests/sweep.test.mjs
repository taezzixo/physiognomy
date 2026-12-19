// 거리 스윕(카메라 가이드 촬영) 시뮬레이션 테스트:  node tests/sweep.test.mjs
// 표준 얼굴 모형(app/config/canonical_face.json)을 30~60cm에서 핀홀 카메라로 찍은 가짜 프레임 40장에
// 랜드마크 노이즈를 넣고, extrapolateUndistorted()가 무한 거리(정사영) 값을 얼마나 되찾는지 본다. 기준 미달이면 종료 코드 1.
//   노이즈 1% = 점마다 x·y·z에 표준편차 '두 눈꼬리 사이 거리의 1%'인 정규 잡음 (얼굴 기준점 오차를 재는 통상 단위)
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  canonicalValues, measure, simulateLandmarks, estimateDistance, undistortLandmarks, valueError, distanceSensitivity,
  distanceSensitiveItems, extrapolateUndistorted, sweepToPhoto, fitLine, liveChecks, nodAngle, setPitchBaseline,
  FRONT_KEYS, ABS_KEYS, P,
} from "../app/engine.js";
import { inAppBrowser } from "../app/capture.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const { vertices } = JSON.parse(readFileSync(root + "app/config/canonical_face.json", "utf8"));
const bindings = JSON.parse(readFileSync(root + "app/data/bindings.json", "utf8"));
const W = 720, H = 1280; // 세로 영상 720×1280, 26mm 상당
const ref = canonicalValues(vertices);
const sensitive = distanceSensitiveItems(vertices, bindings.items);
const expected = distanceSensitivity(vertices, 300);
setPitchBaseline(vertices);

// 재현 가능한 난수
function rng(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; }; }
function gauss(r) { let u = 0; while (!u) u = r(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * r()); }

// 가까이(30cm)에서 멀리(60cm)로 움직이는 스윕 한 번
function sweep({ seed = 1, n = 40, d0 = 300, d1 = 600, noise = 0.01, depthScale = 1 } = {}) {
  const r = rng(seed);
  const frames = [];
  for (let i = 0; i < n; i++) {
    const D = d0 + (d1 - d0) * ((i + r()) / n);
    const lm = simulateLandmarks(vertices, { distanceMm: D, width: W, height: H, depthScale });
    const iod = Math.hypot((lm[P.eyeOutL].x - lm[P.eyeOutR].x) * W, (lm[P.eyeOutL].y - lm[P.eyeOutR].y) * H);
    const s = noise * iod;
    frames.push({ lm: lm.map((p) => ({ x: p.x + (gauss(r) * s) / W, y: p.y + (gauss(r) * s) / H, z: p.z + (gauss(r) * s) / W })), W, H, quality: 1, D });
  }
  return frames;
}
const run = (frames) => extrapolateUndistorted(frames, { sensitive, expected });
// 비교용: 프레임마다 역투영 보정만 하고 평균(앞 작업 방식)
const backOnly = (frames) => Object.fromEntries(FRONT_KEYS.map((k) => [k, frames.reduce((s, f) => {
  const est = estimateDistance(f.lm, W, H, null, 0);
  return s + measure(undistortLandmarks(f.lm, W, H, est), W, H).values[k];
}, 0) / frames.length]));

const fmt = (k, e) => (ABS_KEYS[k] ? `${e >= 0 ? "+" : ""}${e.toFixed(2)}${ABS_KEYS[k]}` : `${e >= 0 ? "+" : ""}${(e * 100).toFixed(2)}%`);
const fmtAbs = (k, e) => (ABS_KEYS[k] ? `${e.toFixed(2)}${ABS_KEYS[k]}` : `${(e * 100).toFixed(2)}%`);
const rms = (a) => Math.sqrt(a.reduce((s, v) => s + v * v, 0) / a.length);
const fails = [];
const out = [];
const line = (s = "") => out.push(s);
const tag = (k) => (sensitive.has(k) ? `**${k}**` : k);

// 1) 노이즈 1%, 40장, 시드 100개
const T = 100;
const agg = Object.fromEntries(FRONT_KEYS.map((k) => [k, { sweep: [], back: [], one: [], methods: {} }]));
for (let t = 0; t < T; t++) {
  const fr = sweep({ seed: 1000 + t });
  const res = run(fr);
  const back = backOnly(fr);
  const near = fr[0];
  const one = measure(near.lm, W, H).values;
  for (const k of FRONT_KEYS) {
    agg[k].sweep.push(valueError(k, res[k].value, ref[k]));
    agg[k].back.push(valueError(k, back[k], ref[k]));
    agg[k].one.push(valueError(k, one[k], ref[k]));
    agg[k].methods[res[k].method] = (agg[k].methods[res[k].method] || 0) + 1;
  }
}
const single = run(sweep({ seed: 7 }));
line("### 노이즈 1%, 30~60cm 프레임 40장 (시드 100개, 무한 거리 대비 오차)");
line();
line("굵은 항목이 거리 민감 항목(직선 외삽). 나머지는 역투영 보정값의 프레임 평균.");
line();
line("| 항목 | 30cm 1장 보정 전(RMS) | 역투영만 40장(RMS) | 스윕 RMS | 스윕 최대 | 고정 시드 1회 | 계산 방식(100회) |");
line("| --- | --- | --- | --- | --- | --- | --- |");
for (const k of FRONT_KEYS) {
  const a = agg[k];
  const m = Object.entries(a.methods).map(([x, c]) => `${x} ${c}`).join(", ");
  line(`| ${tag(k)} | ${fmtAbs(k, rms(a.one))} | ${fmtAbs(k, rms(a.back))} | ${fmtAbs(k, rms(a.sweep))} | ${fmtAbs(k, Math.max(...a.sweep.map(Math.abs)))} | ${fmt(k, valueError(k, single[k].value, ref[k]))} | ${m} |`);
  if (sensitive.has(k)) {
    const e = rms(a.sweep);
    if (ABS_KEYS[k] ? e > 0.6 : e > 0.02) fails.push(`노이즈 1% ${k} RMS ${fmtAbs(k, e)}`);
  }
}

// 2) 노이즈 없음: 모든 항목 오차 < 1%(각도 < 0.3°)
const clean = run(sweep({ seed: 3, noise: 0 }));
line();
line("### 노이즈 없음 (40장)");
line();
line(`| 항목 | ${FRONT_KEYS.join(" | ")} |`);
line(`| --- | ${FRONT_KEYS.map(() => "---").join(" | ")} |`);
line(`| 오차 | ${FRONT_KEYS.map((k) => fmt(k, valueError(k, clean[k].value, ref[k]))).join(" | ")} |`);
for (const k of FRONT_KEYS) {
  const e = Math.abs(valueError(k, clean[k].value, ref[k]));
  if (ABS_KEYS[k] ? e > 0.3 : e > 0.01) fails.push(`노이즈 없음 ${k} ${fmt(k, e)}`);
}

// 3) MediaPipe 깊이(z)가 실제보다 20% 얕거나 깊을 때: 역투영만으로는 남는 오차를 스윕이 걷어 내는지
line();
line("### MediaPipe 깊이 오차 ±20% (노이즈 없음 / 노이즈 1% 시드 30개 RMS), 거리 민감 항목");
line();
line("| 깊이 배율 | 방식 | " + [...sensitive].join(" | ") + " |");
line("| --- | --- | " + [...sensitive].map(() => "---").join(" | ") + " |");
for (const ds of [0.8, 1.2]) {
  const fr = sweep({ seed: 5, noise: 0, depthScale: ds });
  const res = run(fr), back = backOnly(fr);
  line(`| ×${ds} | 역투영만 | ${[...sensitive].map((k) => fmt(k, valueError(k, back[k], ref[k]))).join(" | ")} |`);
  line(`| ×${ds} | 스윕 | ${[...sensitive].map((k) => fmt(k, valueError(k, res[k].value, ref[k]))).join(" | ")} |`);
  for (const k of sensitive) {
    const e = Math.abs(valueError(k, res[k].value, ref[k]));
    if (ABS_KEYS[k] ? e > 0.3 : e > 0.01) fails.push(`깊이 ×${ds} ${k} ${fmt(k, e)}`);
  }
  const noisy = Object.fromEntries([...sensitive].map((k) => [k, []]));
  for (let t = 0; t < 30; t++) { const r2 = run(sweep({ seed: 2000 + t, depthScale: ds })); for (const k of sensitive) noisy[k].push(valueError(k, r2[k].value, ref[k])); }
  line(`| ×${ds} | 스윕 + 노이즈 1% (RMS) | ${[...sensitive].map((k) => fmtAbs(k, rms(noisy[k]))).join(" | ")} |`);
  line(`| | 추정 깊이 배율 κ | ${(res[[...sensitive][0]].kappa || 0).toFixed(3)} (정답 ${(1 / ds).toFixed(3)}) | | | | | |`);
}

// 4) 노이즈별 거리 민감 항목 RMS (시드 30개)
line();
line("### 노이즈 크기별 스윕 RMS (시드 30개)");
line();
line("| 노이즈 | " + [...sensitive].join(" | ") + " |");
line("| --- | " + [...sensitive].map(() => "---").join(" | ") + " |");
for (const noise of [0.0025, 0.005, 0.01, 0.02]) {
  const e = Object.fromEntries([...sensitive].map((k) => [k, []]));
  for (let t = 0; t < 30; t++) { const r2 = run(sweep({ seed: 3000 + t, noise })); for (const k of sensitive) e[k].push(valueError(k, r2[k].value, ref[k])); }
  line(`| ${(noise * 100).toFixed(2)}% | ${[...sensitive].map((k) => fmtAbs(k, rms(e[k]))).join(" | ")} |`);
}

// 5) 사진 기록 만들기(combine 입력 형식)
const fr = sweep({ seed: 9 });
const photo = sweepToPhoto(fr.map((f) => ({ ...f, m: measure(f.lm, W, H), pose: { yaw: 0, pitch: 0, roll: 0 }, expr: { smile: 0, jawOpen: 0, browDown: 0, blink: 0 }, dist: estimateDistance(f.lm, W, H, null, 0) })), run(fr), { bindings, profile: { sex: "F", age: "20-39" }, canon: ref });
if (!photo.ok || !photo.face || !photo.face.m.values || photo.slot !== "front") fails.push("sweepToPhoto 기록 형식");
if (!(photo.score > 0 && photo.score <= 100)) fails.push(`sweepToPhoto 점수 ${photo.score}`);
line();
line(`sweepToPhoto: ok=${photo.ok}, 점수 ${photo.score}, 프레임 ${photo.sweep.n}장, 거리 ${photo.sweep.rangeCm.join("–")}cm, r² 평균 ${photo.sweep.r2.toFixed(2)}, 먼 프레임으로 대신한 항목 ${photo.sweep.far.join(", ") || "없음"}`);

// 6) 고개 들기/숙이기 방향(변환 행렬 부호와 상관없이 랜드마크로 판단)
for (const [pitchDeg, want] of [[15, "들어"], [-15, "내려"]]) {
  const lm = simulateLandmarks(vertices, { distanceMm: 450, width: W, height: H, pitchDeg });
  const face = { lm, m: measure(lm, W, H), pose: { yaw: 0, pitch: 12, roll: 0 }, expr: { smile: 0, jawOpen: 0, browDown: 0, blink: 0 } };
  const c = liveChecks({ faces: [face], W, H, stats: null, stage: "sweep" });
  const hint = c.checks.find((x) => x.id === "pose").hint;
  if (!hint.includes(want)) fails.push(`pitch ${pitchDeg}° 안내 "${hint}" (기대: ${want})`);
  line(`pitch ${pitchDeg > 0 ? "+" : ""}${pitchDeg}°(${pitchDeg > 0 ? "숙임" : "듦"}): nodAngle ${nodAngle(lm, W, H).toFixed(1)}° → "${hint}"`);
}
const fl = fitLine([1, 2, 3, 4], [3, 5, 7, 9]);
if (Math.abs(fl.a - 1) > 1e-9 || Math.abs(fl.b - 2) > 1e-9 || Math.abs(fl.r2 - 1) > 1e-9) fails.push("fitLine");

// 7) 앱 안 브라우저 감지
const UA = {
  "카카오톡": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 KAKAOTALK 10.8.5",
  "네이버 앱": "Mozilla/5.0 (Linux; Android 14; SM-S918N) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36 NAVER(inapp; search; 2000; 12.5.3)",
  "인스타그램": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 330.0.0",
  null: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1",
};
for (const [want, ua] of Object.entries(UA)) {
  const got = inAppBrowser(ua);
  if (String(got) !== want) fails.push(`인앱 감지 ${want} → ${got}`);
}
if (inAppBrowser("Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36") !== null) fails.push("안드로이드 Chrome을 인앱으로 잘못 봄");

console.log(out.join("\n"));
if (fails.length) {
  console.error(`\n실패 ${fails.length}건:\n- ${fails.join("\n- ")}`);
  process.exit(1);
}
console.log("\n통과: 노이즈 1%에서 거리 민감 항목 RMS < 2%(각도 < 0.6°), 노이즈 없음 < 1%(각도 < 0.3°), 깊이 ±20%에서 스윕 < 1%");
