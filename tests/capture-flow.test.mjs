// 카메라 가이드 단계 진행 테스트(브라우저 없이):  node tests/capture-flow.test.mjs
// 화면 요소·캔버스는 빈 껍데기로 대신하고, 표준 얼굴 모형으로 만든 가짜 프레임을 CaptureSession.handle()에 넣어
// S1 정면 맞추기 → S2 거리 스윕 → S3 옆모습 양쪽 → S4 확인까지 넘어가는지, 12초 재시도·반대쪽 안내·찍어주기 문구를 본다.
// 카메라 권한, 실제 프레임 속도, 음성, 진동은 실기기에서만 확인할 수 있다(README의 실기기 확인 목록).
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { canonicalValues, simulateLandmarks, setPitchBaseline, distanceSensitiveItems, distanceSensitivity } from "../app/engine.js";

// ---- 화면 껍데기 ----
const ctx2d = new Proxy({}, { get: () => () => {} });
const el = () => ({
  textContent: "", hidden: false, disabled: false, style: {}, dataset: {},
  classList: { add() {}, remove() {}, toggle() {} },
  replaceChildren(...c) { this.children = c; }, append() {}, setAttribute() {},
  getContext: () => ctx2d, toDataURL: () => "data:image/jpeg;base64,", width: 0, height: 0,
});
globalThis.window = globalThis;
globalThis.document = { createElement: () => el() };
globalThis.requestAnimationFrame = () => 0;
globalThis.cancelAnimationFrame = () => {};
const nodes = {};
const stage = el();
const video = { ...el(), parentElement: stage };
const root = { ...el(), querySelector: (s) => (s === "#cam-video" ? video : (nodes[s] ||= el())) };

const { CaptureSession, TEXT } = await import("../app/capture.js");

const rootDir = fileURLToPath(new URL("..", import.meta.url));
const { vertices } = JSON.parse(readFileSync(rootDir + "app/config/canonical_face.json", "utf8"));
const bindings = JSON.parse(readFileSync(rootDir + "app/data/bindings.json", "utf8"));
setPitchBaseline(vertices);
const canon = canonicalValues(vertices);
const context = () => ({ bindings, profile: { sex: "F", age: "20-39" }, canon, sensitive: distanceSensitiveItems(vertices, bindings.items), expected: distanceSensitivity(vertices, 300) });
const W = 720, H = 1280;

// 고개 돌림(yaw)만 담은 변환 행렬(열 우선 4×4): engine.poseFrom이 읽는 형식
const matrix = (yawDeg) => {
  const a = (yawDeg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  return { data: [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1] };
};
function rng(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; }; }
const r = rng(5);
const frame = (distanceMm, yaw = 0) => {
  const lm = simulateLandmarks(vertices, { distanceMm, width: W, height: H }).map((p) => ({ x: p.x + (r() - 0.5) * 0.0008, y: p.y + (r() - 0.5) * 0.0006, z: p.z }));
  return { faceLandmarks: [lm], facialTransformationMatrixes: [matrix(yaw)], faceBlendshapes: [{ categories: [] }] };
};

const fails = [];
const log = [];
function session(facing = "user") {
  const done = [];
  const s = new CaptureSession({ root, imageStats: () => ({ brightness: 120, sharpness: 120, clipped: 0 }), context, onDone: (x) => done.push(x), onFallback: () => {} });
  s.facing = facing;
  s.reset();
  s.running = true;
  s.focal35 = 26;
  s.done = done;
  return s;
}
const say = () => nodes["#cam-say"].textContent;

// 1) 전체 흐름(혼자 찍기)
let t = 0;
const dt = 1000 / 20; // 20fps
const s = session("user");
for (let i = 0; i < 30 && s.stage === "front"; i++) s.handle(frame(450), W, H, (t += dt));
log.push(`S1 → ${s.stage} (${Math.round(t)}ms)`);
if (s.stage !== "sweep") fails.push(`S1에서 넘어가지 않음: ${s.stage}, 안내 "${say()}"`);
if (say() !== TEXT.self.s2) fails.push(`S2 첫 안내 "${say()}"`);
const t2 = t;
for (let i = 0; i < 80 && s.stage === "sweep"; i++) s.handle(frame(300 + i * 5), W, H, (t += dt));
log.push(`S2 → ${s.stage} (${Math.round(t - t2)}ms, 프레임 ${s.sweep.frames.length}장, 홍채 px ${s.sweep.min.toFixed(1)}–${s.sweep.max.toFixed(1)})`);
if (s.stage !== "side") fails.push(`S2에서 넘어가지 않음: ${s.stage}`);
if (s.sweep.frames.length < 30 || s.sweep.max / s.sweep.min < 1.6) fails.push("S2 종료 조건");
for (let i = 0; i < 20 && s.sides.length === 0; i++) s.handle(frame(450, i < 3 ? 20 : 45), W, H, (t += dt));
log.push(`S3 한쪽 → 옆모습 ${s.sides.length}장, 안내 "${say()}"`);
if (s.sides.length !== 1) fails.push("S3 첫째 옆모습");
if (say() !== TEXT.self.s3b) fails.push(`S3 반대쪽 안내 "${say()}"`);
s.handle(frame(450, 45), W, H, (t += dt));
if (say() !== TEXT.self.s3wrong) fails.push(`같은 쪽으로 돌렸을 때 안내 "${say()}"`);
log.push(`같은 쪽으로 다시 돌림 → "${say()}"`);
for (let i = 0; i < 20 && s.stage === "side"; i++) s.handle(frame(450, -45), W, H, (t += dt));
log.push(`S3 반대쪽 → ${s.stage}`);
if (s.stage !== "review") fails.push(`S3에서 넘어가지 않음: ${s.stage}`);
const res = s.result;
if (!res || !res.front || !res.front.photo.ok) fails.push("S4 정면 기록 없음");
else log.push(`S4 정면: 점수 ${res.front.photo.score}, ${res.front.photo.sweep.n}장, ${res.front.photo.sweep.rangeCm.join("–")}cm, r² ${res.front.photo.sweep.r2.toFixed(2)}`);
if (!res || res.sides.length !== 2 || !res.sides.every((x) => x.photo && x.photo.ok && x.photo.slot === "side")) fails.push("S4 옆모습 기록");
else log.push(`S4 옆모습: 점수 ${res.sides.map((x) => x.photo.score).join(", ")}, 각 ${res.sides.map((x) => x.photo.frames).join("·")}장 평균`);
if (nodes["#cam-review"].hidden) fails.push("확인 화면이 안 열림");
s.finish();
if (s.done.length !== 1) fails.push("분석하기 → onDone");

// 2) 12초 안에 못 모으면 다시 시도
const s2 = session("user");
t = 0;
for (let i = 0; i < 30 && s2.stage === "front"; i++) s2.handle(frame(450), W, H, (t += dt));
for (let i = 0; i < 12.5 * 20; i++) s2.handle(frame(450), W, H, (t += dt));
log.push(`거리를 바꾸지 않고 12.5초 → 안내 "${say()}", 단계 ${s2.stage}`);
if (s2.stage !== "sweep" || say() !== TEXT.self.s2retry) fails.push(`12초 재시도 안내 "${say()}"`);

// 3) 찍어주기(후면): 촬영자에게 하는 말
const s3 = session("environment");
if (say() !== TEXT.rear.s1) fails.push(`찍어주기 첫 안내 "${say()}"`);
log.push(`찍어주기 S1 안내: "${say()}"`);
s3.handle(frame(1200), W, H, 50);
log.push(`찍어주기, 얼굴이 작을 때: "${say()}"`);
if (!/다가가/.test(say())) fails.push(`찍어주기 얼굴 작을 때 안내 "${say()}"`);

console.log(log.join("\n"));
if (fails.length) {
  console.error(`\n실패 ${fails.length}건:\n- ${fails.join("\n- ")}`);
  process.exit(1);
}
console.log("\n통과: S1→S2→S3→S4 진행, 12초 재시도, 반대쪽 안내, 찍어주기 문구");
