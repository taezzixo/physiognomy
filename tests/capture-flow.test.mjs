// 카메라 가이드 단계 진행 테스트(브라우저 없이):  node tests/capture-flow.test.mjs
// 화면 요소·캔버스는 빈 껍데기로 대신하고, 표준 얼굴 모형으로 만든 가짜 프레임을 CaptureSession.handle()에 넣어 본다.
//   1/3 정면 촬영: 실시간 한 줄 안내(거리·위치·각도·표정·밝기·선명도), 모든 조건을 1초 지키면 자동 촬영, 원근 보정
//   2/3 굴곡 측정: 고개를 원을 그리며 돌리면 고리 16칸이 채워지고, 굴곡 숫자만 남긴다(기록만, 점수에 안 넣음)
//   3/3 확인 → 분석하기
// 카메라 권한, 실제 프레임 속도, 음성, 진동, 확대 버튼은 실기기에서만 확인할 수 있다(README의 실기기 확인 목록).
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  canonicalValues, canonicalCurvature, simulateLandmarks, setPitchBaseline, distanceSensitiveItems, distanceSensitivity,
  measure, liveChecks, combine, LIVE, valueError,
} from "../app/engine.js";

// ---- 화면 껍데기 ----
const ctx2d = new Proxy({}, { get: () => () => {} });
const el = () => ({
  textContent: "", hidden: false, disabled: false, style: {}, dataset: {}, offsetWidth: 0,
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
const html = readFileSync(rootDir + "app/index.html", "utf8");
setPitchBaseline(vertices);
const canon = canonicalValues(vertices);
const canonCurve = canonicalCurvature(vertices);
const profile = { sex: "F", age: "20-39" };
const sensitive = distanceSensitiveItems(vertices, bindings.items);
const context = () => ({ bindings, profile, canon, sensitive, expected: distanceSensitivity(vertices, 300), canonCurve });
const W = 720, H = 1280;

// 고개 돌림(yaw)만 담은 변환 행렬(열 우선 4×4): engine.poseFrom이 읽는 형식
const matrix = (yawDeg) => {
  const a = (yawDeg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  return { data: [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1] };
};
function rng(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; }; }
const r = rng(5);
// 가짜 프레임: distanceMm 거리, yaw(양수 = 코가 영상 오른쪽), pitch(양수 = 고개 숙임), f35 = 확대 배율 × 26mm
const frame = (distanceMm, { yaw = 0, pitch = 0, f35 = 26 } = {}) => {
  const lm = simulateLandmarks(vertices, { distanceMm, width: W, height: H, yawDeg: yaw, pitchDeg: pitch, f35 })
    .map((p) => ({ x: p.x + (r() - 0.5) * 0.0008, y: p.y + (r() - 0.5) * 0.0006, z: p.z }));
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
const dt = 1000 / 20; // 20fps

// 1) 정면 자동 촬영(혼자 찍기, 45cm): 모든 조건을 1초 지키면 저절로 찍혀 굴곡 측정으로 넘어간다
let t = 0;
const s = session("user");
let holdSaid = false, countShown = false;
for (let i = 0; i < 40 && s.stage === "front"; i++) {
  s.handle(frame(450), W, H, (t += dt));
  if (say() === TEXT.self.hold) holdSaid = true;
  if (nodes["#cam-count"].textContent === "1") countShown = true;
}
log.push(`1/3 정면 → ${s.stage} (${Math.round(t)}ms)`);
if (s.stage !== "ring") fails.push(`정면에서 넘어가지 않음: ${s.stage}, 안내 "${say()}"`);
if (!holdSaid) fails.push("조건이 맞을 때 '곧 자동으로 찍혀요' 안내가 없음");
if (!countShown) fails.push("자동 촬영 카운트다운 숫자가 없음");
if (t < 1000) fails.push(`1초 안 돼서 찍힘(${t}ms)`);
const fr = s.frontRec;
if (!fr || !fr.ok || fr.slot !== "front" || !fr.burst || fr.burst.n < 5) fails.push("정면 기록 형식");
else {
  // 원근 보정: 거리 민감 항목은 보정 전보다 표준 얼굴(무한 거리)에 가까워야 한다
  const rows = [...sensitive].map((k) => ({ k, raw: valueError(k, fr.face.m.rawValues[k], canon[k]), fix: valueError(k, fr.face.m.values[k], canon[k]) }));
  log.push(`   정면 ${fr.burst.n}장, 약 ${fr.burst.distanceCm}cm, 점수 ${fr.score} · ${rows.map((x) => `${x.k} ${(x.raw * 100).toFixed(1)}%→${(x.fix * 100).toFixed(1)}%`).join(", ")}`);
  for (const x of rows) if (Math.abs(x.fix) > Math.max(0.02, Math.abs(x.raw))) fails.push(`원근 보정 후 ${x.k} 오차 ${(x.fix * 100).toFixed(1)}%`);
  if (Math.abs(fr.burst.distanceCm - 45) > 3) fails.push(`추정 거리 ${fr.burst.distanceCm}cm (45cm)`);
}
if (say() !== TEXT.self.ring) fails.push(`굴곡 측정 첫 안내 "${say()}"`);

// 2) 굴곡 측정: 고개를 원을 그리며 천천히 돌린다(반지름 22°, 한 바퀴 60프레임 = 3초)
const t2 = t;
const R = 22, PER = 60;
let fastSaid = false;
for (let i = 0; i < 6 * PER && s.stage === "ring"; i++) {
  const a = (2 * Math.PI * i) / PER;
  s.handle(frame(450, { yaw: R * Math.cos(a), pitch: R * Math.sin(a) }), W, H, (t += dt));
  if (say() === TEXT.self.fast) fastSaid = true;
}
log.push(`2/3 굴곡 측정 → ${s.stage} (${((t - t2) / 1000).toFixed(1)}초)`);
if (s.stage !== "review") fails.push(`굴곡 측정에서 넘어가지 않음: ${s.stage}, 안내 "${say()}"`);
if (fastSaid) fails.push("천천히 돌렸는데 '천천히' 안내가 나옴");
const res = s.result;
const cv = res && res.curvature;
if (!cv || cv.covered !== LIVE.ring.sectors || !cv.recordOnly) fails.push(`고리 채움 ${cv ? cv.covered : "없음"}/${LIVE.ring.sectors}`);
else {
  log.push(`   고리 ${cv.covered}/${cv.sectors}칸, 장면 ${cv.frames}개 · ${cv.items.map((i) => `${i.label} ${i.ratio ? i.ratio.toFixed(2) + "배" : "–"}`).join(", ")}`);
  // 표준 얼굴로 만든 가짜 영상이므로 표준 모형 대비 배율이 1에 가까워야 한다(턱끝은 값이 0 근처라 배율 대신 차이로 본다)
  for (const i of cv.items) {
    if (i.value === null) { fails.push(`굴곡 ${i.label} 값 없음`); continue; }
    if (i.id === "chinProjection") { if (Math.abs(i.value - canonCurve.chinProjection) > 0.05) fails.push(`굴곡 ${i.label} 차이 ${(i.value - canonCurve.chinProjection).toFixed(3)}`); }
    else if (Math.abs(i.ratio - 1) > 0.15) fails.push(`굴곡 ${i.label} 배율 ${i.ratio.toFixed(2)}`);
  }
}
// 기기 밖으로 나가거나 남는 것: 영상·프레임·기준점은 없고 숫자 요약만
const leak = JSON.stringify(cv || {});
if (/"lm"|"x":|"y":/.test(leak)) fails.push("굴곡 기록에 기준점 좌표가 남음");
if (s.ring !== null || s.hold.length) fails.push("굴곡 측정 표본이 확인 화면 뒤에도 남음");
if (!res || res.sides.length !== 0) fails.push("옆모습 칸은 비워야 함(굴곡은 점수에 넣지 않음)");
if (nodes["#cam-review"].hidden) fails.push("확인 화면이 안 열림");
s.finish();
if (s.done.length !== 1) fails.push("분석하기 → onDone");
// 굴곡 값은 판독 점수에 들어가지 않는다: 콧뿌리·코끝·턱끝은 읽지 않고, 정면 항목만 판독
const combined = combine([res.front.photo], bindings, profile, canon, {});
const depthRead = (combined.rows || []).filter((row) => ["nasalRoot", "noseProjection", "chinProjection"].includes(row.id) && row.value !== null && row.value !== undefined);
log.push(`   판독: 항목 ${(combined.rows || []).length}개 중 옆모습 3D 항목 읽음 ${depthRead.length}개`);
if (depthRead.length) fails.push(`굴곡(깊이) 항목이 판독에 들어감: ${depthRead.map((x) => x.id).join(", ")}`);

// 3) 너무 빨리 돌리면 칸을 채우지 않고 '천천히' 안내
const sf = session("user");
t = 0;
for (let i = 0; i < 40 && sf.stage === "front"; i++) sf.handle(frame(450), W, H, (t += dt));
for (let i = 0; i < 12; i++) { const a = (2 * Math.PI * i) / 8; sf.handle(frame(450, { yaw: R * Math.cos(a), pitch: R * Math.sin(a) }), W, H, (t += dt)); }
const fastFilled = sf.ring ? sf.ring.filled.filter(Boolean).length : -1;
log.push(`빨리 돌림(한 바퀴 0.4초) → 안내 "${say()}", 채운 칸 ${fastFilled}`);
if (say() !== TEXT.self.fast || fastFilled > 1) fails.push(`빨리 돌릴 때 안내 "${say()}", 칸 ${fastFilled}`);
// 건너뛰기
sf.skipRing();
if (sf.stage !== "review" || !sf.result.front.photo.ok) fails.push("굴곡 측정 건너뛰기");

// 4) 너무 가까움: 혼자 찍기 25cm → 팔을 펴라고, 찍어주기 40cm(1배) → 물러나서 2배 확대, 2배일 때 → 한 걸음 더
const near = (facing, d, zoom = 1) => {
  const x = session(facing);
  x.zoom = zoom; x.focal35 = 26 * zoom;
  x.handle(frame(d, { f35: 26 * zoom }), W, H, 50);
  return x;
};
near("user", 250);
log.push(`혼자 찍기 25cm → "${say()}"`);
if (say() !== "너무 가까워요. 팔을 쭉 펴서 폰을 더 멀리 해 주세요") fails.push(`혼자 찍기 가까움 안내 "${say()}"`);
near("environment", 400);
log.push(`찍어주기 40cm(1배) → "${say()}"`);
if (say() !== "너무 가까워요. 한 걸음 물러나서 2배로 확대해 주세요") fails.push(`찍어주기 가까움 안내 "${say()}"`);
near("environment", 400, 2);
log.push(`찍어주기 40cm(2배) → "${say()}"`);
if (say() !== "너무 가까워요. 한 걸음 더 물러나 주세요") fails.push(`2배일 때 가까움 안내 "${say()}"`);
// 찍어주기 1.6m(1배): 거리는 충분하고 얼굴이 작으니 2배 확대
near("environment", 1600);
log.push(`찍어주기 1.6m(1배) → "${say()}"`);
if (!/2배 확대/.test(say())) fails.push(`멀 때 확대 안내 "${say()}"`);
// 찍어주기 80cm(2배): 조건이 맞아 자동 촬영 쪽으로
near("environment", 800, 2);
log.push(`찍어주기 80cm(2배) → "${say()}"`);
if (say() !== TEXT.rear.hold) fails.push(`찍어주기 2배 80cm 안내 "${say()}"`);

// 5) 각도: 방향을 말로(찍히는 사람 기준). 코가 영상 오른쪽 = 자기 왼쪽으로 돌린 것 → 오른쪽으로 돌려 달라고
const face = (yaw, pitch) => {
  const lm = simulateLandmarks(vertices, { distanceMm: 500, width: W, height: H, yawDeg: yaw, pitchDeg: pitch });
  return { lm, m: measure(lm, W, H), pose: { yaw, pitch, roll: 0 }, expr: { smile: 0, jawOpen: 0, browDown: 0, blink: 0 } };
};
const hintOf = (yaw, pitch, rear = false) => liveChecks({ faces: [face(yaw, pitch)], W, H, stats: null, stage: "front", rear }).checks.find((c) => c.id === "pose").hint;
const cases = [
  [15, 0, false, "고개를 오른쪽으로 조금 돌려 주세요"],
  [-15, 0, false, "고개를 왼쪽으로 조금 돌려 주세요"],
  [-15, -15, false, "고개를 왼쪽으로 조금 돌리고, 턱을 살짝 내려 주세요"],
  [0, 15, false, "턱을 살짝 들어 주세요"],
  [15, 15, true, "찍히는 분이 고개를 자기 오른쪽으로 조금 돌리고 턱을 살짝 들게 해 주세요"],
  [0, 0, false, ""],
];
for (const [yaw, pitch, rear, want] of cases) {
  const got = hintOf(yaw, pitch, rear);
  log.push(`각도 yaw ${yaw}° pitch ${pitch}°${rear ? " (찍어주기)" : ""} → "${got}"`);
  if (got !== want) fails.push(`각도 안내 yaw ${yaw} pitch ${pitch}: "${got}" (기대 "${want}")`);
}
// 표정·밝기·선명도
const exprHint = liveChecks({ faces: [{ ...face(0, 0), expr: { smile: 0.6, jawOpen: 0, browDown: 0, blink: 0 } }], W, H, stats: null }).hint;
if (!/웃지 말고/.test(exprHint)) fails.push(`표정 안내 "${exprHint}"`);
const dark = liveChecks({ faces: [face(0, 0)], W, H, stats: { brightness: 30, sharpness: 120 } });
const blur = liveChecks({ faces: [face(0, 0)], W, H, stats: { brightness: 120, sharpness: 10 } });
if (!/밝은 곳/.test(dark.hint) || !/흔들리지/.test(blur.hint)) fails.push(`밝기·선명도 안내 "${dark.hint}" / "${blur.hint}"`);
const labels = dark.checks.map((c) => c.label).join(",");
log.push(`체크 칩: ${labels}`);
for (const l of ["거리", "위치", "각도", "표정", "밝기", "선명도"]) if (!labels.includes(l)) fails.push(`체크 칩 '${l}' 없음`);

// 6) 화면 문구: '얼굴 등록'·'저장'·'Face ID'처럼 들리는 말을 쓰지 않는다
const words = [...Object.values(TEXT.self), ...Object.values(TEXT.rear)].map((v) => (typeof v === "function" ? v("위") : v));
const camHtml = html.slice(html.indexOf('id="cam-panel"'), html.indexOf('id="slots"'));
for (const w of [...words, camHtml]) if (/등록|저장|페이스 ?아이디|Face ?ID/i.test(w)) fails.push(`쓰지 않을 말: "${w.slice(0, 60)}"`);
if (!/굴곡 측정/.test(camHtml)) fails.push("화면에 '굴곡 측정' 문구 없음");
if (TEXT.self.left("위") !== "고개를 위로도 천천히 돌려 주세요" || TEXT.self.left("왼쪽 아래") !== "고개를 왼쪽 아래로도 천천히 돌려 주세요" || TEXT.self.left("오른쪽") !== "고개를 오른쪽으로도 천천히 돌려 주세요") fails.push("방향 조사(로/으로)");

console.log(log.join("\n"));
if (fails.length) {
  console.error(`\n실패 ${fails.length}건:\n- ${fails.join("\n- ")}`);
  process.exit(1);
}
console.log("\n통과: 실시간 안내(거리·위치·각도·표정·밝기·선명도), 1초 자동 촬영·원근 보정, 굴곡 고리 16칸·기록만, 빨리 돌림 안내, 화면 문구");
