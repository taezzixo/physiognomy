// 관상도감 계산 엔진: 사진별 얼굴 기준점 → 측정값 → 사진 품질 → 여러 장 합치기 → 분류 → 총평·강점·개운 처방.
// 화면 코드와 분리된 순수 함수만 둔다. 해석 문장·규칙 연결은 모두 DB(bindings.json)에서 온다.

import { ASSUMED_F35, cameraKindOf, focalPx as focalPxOf } from "./exif.js";

// MediaPipe Face Landmarker 478점 중 쓰는 기준점 (보고서 표 A4-1의 인덱스)
export const P = {
  foreheadTop: 10, glabella: 9, nasion: 168, noseTip: 1, subnasale: 2, chin: 152, pogonion: 199,
  faceR: 234, faceL: 454, foreheadR: 54, foreheadL: 284,
  eyeOutR: 33, eyeInR: 133, eyeOutL: 263, eyeInL: 362,
  lidUpR: 159, lidLoR: 145, lidUpL: 386, lidLoL: 374,
  browOutR: 70, browInR: 107, browOutL: 300, browInL: 336,
  alarR: 129, alarL: 358, jawR: 172, jawL: 397,
  mouthR: 61, mouthL: 291, lipTop: 0, lipUpIn: 13, lipLoIn: 14, lipLow: 17,
};

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const dist3 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const deg = (r) => (r * 180) / Math.PI;
const mean = (a, b) => (a + b) / 2;
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const scale = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const norm = (a) => scale(a, 1 / Math.hypot(...a));
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

export const ZONES = {
  "전체": { title: "얼굴의 틀", sub: "얼굴형과 삼정의 균형" },
  "상정": { title: "상정 — 이마·눈썹·미간", sub: "전통적으로 초년운과 지성을 읽는 자리" },
  "중정": { title: "중정 — 눈·코", sub: "전통적으로 중년운과 실행력·재물을 읽는 자리" },
  "하정": { title: "하정 — 입·턱", sub: "전통적으로 말년운과 포용력을 읽는 자리" },
};

// ---------- 사진 한 장 ----------

// 머리 기울기: MediaPipe 얼굴 변환 행렬(4×4, 열 우선)에서 회전각을 뽑는다. 없으면 2D 근사.
export function poseFrom(matrix, pts2d) {
  if (matrix && matrix.length === 16) {
    const R = (r, c) => matrix[c * 4 + r];
    return {
      yaw: deg(Math.asin(clamp(R(0, 2), -1, 1))),
      pitch: deg(Math.atan2(-R(1, 2), R(2, 2))),
      roll: deg(Math.atan2(-R(0, 1), R(0, 0))),
      source: "matrix",
    };
  }
  const g = (i) => pts2d[i];
  const fw = dist(g(P.faceR), g(P.faceL));
  const yawIdx = (dist(g(P.noseTip), g(P.faceR)) - dist(g(P.noseTip), g(P.faceL))) / fw;
  return { yaw: deg(Math.asin(clamp(yawIdx * 1.6, -1, 1))), pitch: 0, roll: 0, source: "2d" };
}

// 얼굴 좌표계(눈꼬리→눈꼬리 = x, 이마→턱 = y)에서 카메라 쪽으로 튀어나온 정도. 옆모습 사진에서 깊이를 잰다.
function depthMetrics(p3) {
  const ex = norm(sub(p3[P.eyeOutL], p3[P.eyeOutR]));
  const down = sub(p3[P.chin], p3[P.foreheadTop]);
  const ey = norm(sub(down, scale(ex, dot(down, ex))));
  const ez = cross(ex, ey); // 화면 안쪽(카메라에서 멀어지는 쪽)
  const o = p3[P.nasion];
  const f = (i) => -dot(sub(p3[i], o), ez);
  const eyeW = mean(dist3(p3[P.eyeOutR], p3[P.eyeInR]), dist3(p3[P.eyeOutL], p3[P.eyeInL]));
  return {
    nasalRoot: (f(P.nasion) - mean(f(P.eyeInR), f(P.eyeInL))) / eyeW,
    noseProjection: (f(P.noseTip) - mean(f(P.alarR), f(P.alarL))) / dist3(p3[P.nasion], p3[P.noseTip]),
    chinProjection: (f(P.pogonion) - f(P.lipLow)) / dist3(p3[P.subnasale], p3[P.chin]),
  };
}

// 정규화 좌표 → 픽셀 좌표. 2D 측정은 두 눈꼬리를 잇는 선이 수평이 되도록 돌린 뒤 잰다.
export function measure(landmarks, width, height) {
  const raw = landmarks.map((p) => [p.x * width, p.y * height]);
  const p3 = landmarks.map((p) => [p.x * width, p.y * height, (p.z || 0) * width]);
  const r = raw[P.eyeOutR], l = raw[P.eyeOutL];
  const roll = Math.atan2(l[1] - r[1], l[0] - r[0]);
  const cx = mean(r[0], l[0]), cy = mean(r[1], l[1]);
  const c = Math.cos(-roll), s = Math.sin(-roll);
  const pts = raw.map(([x, y]) => [cx + (x - cx) * c - (y - cy) * s, cy + (x - cx) * s + (y - cy) * c]);
  const g = (k) => pts[P[k]];
  const faceW = dist(g("faceR"), g("faceL"));
  const eyeWR = dist(g("eyeOutR"), g("eyeInR"));
  const eyeWL = dist(g("eyeOutL"), g("eyeInL"));
  const U = g("glabella")[1] - g("foreheadTop")[1];
  const M = g("subnasale")[1] - g("glabella")[1];
  const L = g("chin")[1] - g("subnasale")[1];
  const T = U + M + L;
  const droop = (o, i) => deg(Math.atan2(g(o)[1] - g(i)[1], Math.abs(g(o)[0] - g(i)[0])));
  const tilt = (o, i) => deg(Math.atan2(g(i)[1] - g(o)[1], Math.abs(g(o)[0] - g(i)[0])));
  const lipMidY = mean(g("lipUpIn")[1], g("lipLoIn")[1]);
  const cornerY = mean(g("mouthR")[1], g("mouthL")[1]);
  const mouthW = dist(g("mouthR"), g("mouthL"));
  const values = {
    thirds: M / (M + L),
    faceIndex: dist(g("nasion"), g("chin")) / faceW,
    forehead: dist(g("foreheadR"), g("foreheadL")) / faceW,
    intercanthal: dist(g("eyeInR"), g("eyeInL")) / mean(eyeWR, eyeWL),
    browLength: mean(dist(g("browOutR"), g("browInR")) / eyeWR, dist(g("browOutL"), g("browInL")) / eyeWL),
    browDroop: mean(droop("browOutR", "browInR"), droop("browOutL", "browInL")),
    eyeAspect: mean(dist(g("lidUpR"), g("lidLoR")) / eyeWR, dist(g("lidUpL"), g("lidLoL")) / eyeWL),
    eyeAsym: (Math.abs(eyeWR - eyeWL) / Math.max(eyeWR, eyeWL)) * 100,
    noseWidth: dist(g("alarR"), g("alarL")) / faceW,
    jaw: dist(g("jawR"), g("jawL")) / faceW,
    mouthWidth: mouthW / faceW,
    mouthCorner: deg(Math.atan2(lipMidY - cornerY, mouthW / 2)),
    philtrum: dist(g("subnasale"), g("lipTop")) / dist(g("subnasale"), g("chin")),
    ...depthMetrics(p3),
  };
  const extra = {
    thirdsParts: { upper: (U / T) * 100, middle: (M / T) * 100, lower: (L / T) * 100 },
    canthalTilt: mean(tilt("eyeOutR", "eyeInR"), tilt("eyeOutL", "eyeInL")),
  };
  return { values, extra, faceW, rollDeg: deg(roll), points: pts, rawPoints: raw };
}

// 표준 얼굴 모형(정점 468개, y가 위쪽·z가 앞쪽인 3D 좌표)을 정면에서 본 측정값. 앱의 '평균 얼굴'이다.
export function canonicalValues(vertices) {
  const lm = vertices.map(([x, y, z]) => ({ x: (x + 12) / 24, y: (-y + 12) / 24, z: -z / 24 }));
  return measure(lm, 1000, 1000).values;
}

// ---------- 촬영 거리 추정 · 원근 왜곡 보정 ----------
// 가까이 찍을수록 카메라에 가까운 코·입은 크게, 귀 쪽(얼굴 너비 기준점 234·454)은 작게 찍힌다.
// 홍채 지름(사람마다 거의 같은 약 11.7mm)으로 촬영 거리를 재고, 점마다 깊이에 맞춰 멀리서 찍은 모양으로 되돌린다.

export const IRIS = { R: [468, 469, 470, 471, 472], L: [473, 474, 475, 476, 477] }; // [중심, 테두리 4점]
export const IRIS_MM = 11.7;
export const DEPTH_KEYS = ["nasalRoot", "noseProjection", "chinProjection"]; // 옆모습 3D 항목: 보정하지 않는다
export const FRONT_KEYS = ["thirds", "faceIndex", "forehead", "intercanthal", "browLength", "browDroop", "eyeAspect", "eyeAsym", "noseWidth", "jaw", "mouthWidth", "mouthCorner", "philtrum"];
export const ABS_KEYS = { browDroop: "°", mouthCorner: "°", eyeAsym: "%p" }; // 0 근처 값이라 비율 대신 차이로 본다
// 좌우를 구분해 읽는 해석 항목(예: 왼쪽 눈썹, 오른쪽 점). 지금은 없다. eyeAsym처럼 좌우 크기 차이만 보는 항목은 넣지 않는다.
export const LATERAL_ITEMS = new Set();


// 홍채 가로 지름(px). 테두리 4점 중 마주 보는 두 쌍 가운데 눈꼬리 선과 더 나란한 쌍을 가로로 본다(인덱스 순서를 가정하지 않음).
function irisWidthPx(lm, W, H, ring, eHat) {
  const q = (i) => [lm[i].x * W, lm[i].y * H];
  const pairs = [[ring[1], ring[3]], [ring[2], ring[4]]].map(([a, b]) => {
    const d = [q(a)[0] - q(b)[0], q(a)[1] - q(b)[1]];
    return { len: Math.hypot(d[0], d[1]), along: Math.abs(d[0] * eHat[0] + d[1] * eHat[1]) };
  });
  return (pairs[0].along >= pairs[1].along ? pairs[0] : pairs[1]).len;
}

// 촬영 거리(홍채 평면까지, mm). exif: readExif() 결과 또는 null. yawDeg: 고개 돌림(가로 지름이 cos만큼 줄어든 것을 되돌림)
export function estimateDistance(landmarks, width, height, exif = null, yawDeg = 0) {
  const f35 = exif && exif.focal35 ? exif.focal35 : ASSUMED_F35;
  const source = exif && exif.focal35 ? "exif" : "assumed";
  const focalPx = focalPxOf(f35, width, height);
  const out = { distanceMm: null, focalPx, focal35: f35, source, reliability: 0, irisPx: null, irisMeanPx: null, cameraKind: "unknown", plausible: false };
  if (!landmarks || landmarks.length < 478) return out;
  const e = [(landmarks[P.eyeOutL].x - landmarks[P.eyeOutR].x) * width, (landmarks[P.eyeOutL].y - landmarks[P.eyeOutR].y) * height];
  const el = Math.hypot(e[0], e[1]) || 1;
  const eHat = [e[0] / el, e[1] / el];
  const cosYaw = Math.cos((Math.min(30, Math.abs(yawDeg || 0)) * Math.PI) / 180);
  const r = irisWidthPx(landmarks, width, height, IRIS.R, eHat) / cosYaw;
  const l = irisWidthPx(landmarks, width, height, IRIS.L, eHat) / cosYaw;
  const iris = (r + l) / 2;
  let reliability = 1;
  const diff = Math.abs(r - l) / Math.max(r, l);
  if (diff > 0.15) reliability *= 0.6;
  if (iris < 8) reliability *= 0.5;
  if (source === "assumed") reliability *= 0.7;
  const distanceMm = (focalPx * IRIS_MM) / iris;
  // EXIF 없이 가정한 초점거리로 15cm 미만·3m 초과가 나오면 가정이 틀린 것으로 본다
  const plausible = source === "exif" || (distanceMm >= 150 && distanceMm <= 3000);
  const cameraKind = cameraKindOf(exif, distanceMm, f35);
  return { ...out, distanceMm, reliability: Math.round(reliability * 100) / 100, irisPx: [r, l], irisMeanPx: iris, irisDiff: diff, cameraKind, plausible };
}

// 랜드마크 역투영: 이미지 중심을 주점으로 보고, 점마다 깊이 Z_i로 늘려 기준면(두 홍채 중심의 평균 깊이)에서 본 모양으로 되돌린다.
//   u' = u·Z_i/D, Z_i = D + (dz_i − dz_ref), dz = z·W·(11.7/홍채px)
export function undistortLandmarks(landmarks, width, height, est) {
  if (!est || !est.distanceMm || !est.irisMeanPx) return landmarks;
  const D = est.distanceMm;
  const mmpp = IRIS_MM / est.irisMeanPx;
  const dz = (p) => (p.z || 0) * width * mmpp;
  const ref = (dz(landmarks[IRIS.R[0]]) + dz(landmarks[IRIS.L[0]])) / 2;
  return landmarks.map((p) => {
    const k = Math.max(0.2, (D + dz(p) - ref) / D);
    return { x: ((p.x * width - width / 2) * k + width / 2) / width, y: ((p.y * height - height / 2) * k + height / 2) / height, z: p.z };
  });
}

// 표준 얼굴 모형(cm)을 핀홀 카메라로 찍은 가짜 랜드마크(478점, 홍채 포함). 거리 민감도 계산과 테스트에 쓴다.
//   distanceMm: 카메라→홍채 평면, pitchDeg: 얼굴을 x축으로 돌린 각도(카메라 높이 차이), depthScale: MediaPipe z 오차 흉내
export function simulateLandmarks(vertices, { distanceMm, width = 960, height = 1280, f35 = ASSUMED_F35, pitchDeg = 0, depthScale = 1 } = {}) {
  const v = vertices.map(([x, y, z]) => [x * 10, y * 10, z * 10]);
  const eye = (o, i, u, d) => {
    const c = [(v[o][0] + v[i][0]) / 2, (v[u][1] + v[d][1]) / 2, (v[u][2] + v[d][2]) / 2];
    const r = IRIS_MM / 2;
    return [c, [c[0] + r, c[1], c[2]], [c[0], c[1] + r, c[2]], [c[0] - r, c[1], c[2]], [c[0], c[1] - r, c[2]]];
  };
  const pts = [...v, ...eye(P.eyeOutR, P.eyeInR, P.lidUpR, P.lidLoR), ...eye(P.eyeOutL, P.eyeInL, P.lidUpL, P.lidLoL)];
  const n = v.length;
  const cen = [0, 1, 2].map((k) => v.reduce((s, p) => s + p[k], 0) / n);
  const a = (pitchDeg * Math.PI) / 180, ca = Math.cos(a), sa = Math.sin(a);
  const rot = pts.map(([x, y, z]) => {
    const yy = y - cen[1], zz = z - cen[2];
    return [x - cen[0], yy * ca - zz * sa, yy * sa + zz * ca];
  });
  const zRef = (rot[468][2] + rot[473][2]) / 2;
  const f = focalPxOf(f35, width, height);
  return rot.map(([x, y, z]) => {
    const Zc = distanceMm - (z - zRef);
    return { x: ((f * x) / Zc + width / 2) / width, y: ((-f * y) / Zc + height / 2) / height, z: (-(z - zRef) * (f / distanceMm) * depthScale) / width };
  });
}

// 정면 2D 항목별 오차: 비율 항목은 상대 오차, 각도·% 항목은 차이
export function valueError(id, v, ref) {
  return ABS_KEYS[id] ? v - ref : (v - ref) / ref;
}

// 표준 얼굴을 distanceMm에서 찍었을 때 항목별 보정 전 오차(무한 거리 대비). 이 값이 10%를 넘는 항목을 '거리 민감 항목'으로 쓴다.
export function distanceSensitivity(vertices, distanceMm = 300) {
  const ref = canonicalValues(vertices);
  const W = 960, H = 1280;
  const raw = measure(simulateLandmarks(vertices, { distanceMm, width: W, height: H }), W, H).values;
  return Object.fromEntries(FRONT_KEYS.map((k) => [k, valueError(k, raw[k], ref[k])]));
}

// 비율 항목은 상대 오차 10% 초과, 각도·% 항목은 판정 폭(기준 범위·band 폭, 문턱값이면 그 30%)의 10% 초과면 민감 항목.
export function judgeWidth(item) {
  if (!item) return 1;
  const r = item.ranges ? item.ranges.F || Object.values(item.ranges)[0] : null;
  if (r) return r[1] - r[0];
  if (item.band) return item.band[1] - item.band[0];
  return Math.abs(item.threshold || 1) * 0.3;
}

export function distanceSensitiveItems(vertices, items = [], threshold = 0.1) {
  const s = distanceSensitivity(vertices, 300);
  const byId = Object.fromEntries(items.map((i) => [i.id, i]));
  return new Set(Object.keys(s).filter((k) => (ABS_KEYS[k] ? Math.abs(s[k]) / judgeWidth(byId[k]) : Math.abs(s[k])) > threshold));
}

const blend = (cats) => Object.fromEntries((cats || []).map((c) => [c.categoryName, c.score]));

// 사진 한 장의 품질 점수(0–100)와 문제점. slot: "front" | "side"
// 정면 사진의 촬영 거리·카메라 규칙. 50cm 이상: 보정만 · 30–50cm: 보정+안내 · 20–30cm: 보정+경고·감점 · 20cm 미만: 거리 민감 항목 제외
function distanceRules(face, { imageW, imageH, sensitive, labels, lateral, pen, block }) {
  const d = face.dist;
  const sens = [...(sensitive && sensitive.size ? sensitive : new Set(["noseWidth"]))];
  const names = sens.map((k) => labels[k] || k).slice(0, 3).join("·") + (sens.length > 3 ? " 등" : "");
  if (!d || !d.distanceMm) {
    // 홍채 기준점이 없으면 예전 규칙으로
    if (face.m.faceW / imageW > 0.6) { pen(5, "warn", "카메라가 너무 가까워요. 가까운 셀카는 코가 크게 찍혀 코 너비 측정은 뺐어요."); block.add("noseWidth"); }
    return;
  }
  const cm = Math.round(d.distanceMm / 10);
  if (!d.plausible) {
    pen(15, "warn", `EXIF가 없어 거리를 추정했는데, 맞지 않아 보여요(약 ${cm}cm). 거리 보정을 건너뛰고 거리에 따라 달라지는 측정(${names})은 뺐어요.`);
    sens.forEach((k) => block.add(k));
  } else {
    if (cm < 20) { pen(15, "warn", `카메라가 너무 가까워요(약 ${cm}cm). 가까울수록 코·입이 크게 찍혀서 ${names} 측정은 뺐어요. 팔을 쭉 뻗어 50cm 이상 떨어져 찍어 주세요.`); sens.forEach((k) => block.add(k)); }
    else if (cm < 30) pen(10, "warn", `가까이서 찍은 사진이에요(약 ${cm}cm). 원근 보정을 했지만, 50cm 이상 떨어져 찍으면 더 정확해요.`);
    else if (cm < 50) pen(2, "info", `조금 가까이서 찍어서(약 ${cm}cm) 원근 보정을 적용했어요.`);
    if (d.source === "assumed") pen(8, "info", "EXIF가 없어 거리를 추정했어요. 카메라로 찍은 원본 사진을 넣으면 더 정확해요.");
  }
  if (d.irisDiff > 0.15 || (d.irisMeanPx || 0) < 8) pen(5, "info", "홍채가 작게 찍혔거나 두 눈이 다르게 잡혀서 촬영 거리 추정이 부정확할 수 있어요.");
  // 광각 가장자리 늘어남: 얼굴 중심이 화면 중심에서 반 대각선의 30% 넘게 벗어나면 안내
  const pts = face.m.rawPoints;
  const cx = (pts[P.faceR][0] + pts[P.faceL][0]) / 2, cy = (pts[P.foreheadTop][1] + pts[P.chin][1]) / 2;
  if (Math.hypot(cx - imageW / 2, cy - imageH / 2) > 0.3 * (Math.hypot(imageW, imageH) / 2)) pen(3, "info", "얼굴을 화면 가운데에 두고 찍어 주세요. 화면 가장자리에서는 얼굴이 늘어나 보일 수 있어요.");
  if (lateral && /^selfie/.test(d.cameraKind)) pen(0, "info", "셀카는 좌우가 뒤집혀 저장될 수 있어요. 왼쪽·오른쪽을 나눠 읽는 항목은 실제와 반대일 수 있어요.");
}

// sensitive: 거리 민감 항목 Set(없으면 noseWidth만), labels: 항목 이름, lateral: 좌우를 구분해 읽는 항목이 있는지
export function photoQuality({ faces, imageW, imageH, stats, slot, sensitive, labels = {}, lateral = false }) {
  const issues = [];
  const block = new Set();
  const fail = (text) => ({ ok: false, score: 0, issues: [{ level: "error", text }], block, face: null });
  if (!faces.length) return fail("사람 얼굴을 찾지 못했어요. 동물·사물·그림은 분석하지 않아요. 얼굴이 크고 밝게 나온 사람 사진을 넣어 주세요.");

  const sorted = [...faces].sort((a, b) => b.m.faceW - a.m.faceW);
  const face = sorted[0];
  if (sorted.length > 1 && sorted[1].m.faceW > face.m.faceW * 0.5) return fail("여러 사람이 함께 나온 사진이에요. 한 사람만 나온 사진을 넣어 주세요.");
  let score = 100;
  const pen = (pts, level, text) => { score -= pts; if (text) issues.push({ level, text }); };
  if (sorted.length > 1) pen(5, "info", "뒤쪽의 작은 얼굴은 빼고 가장 큰 얼굴만 분석했어요.");

  const px = face.m.faceW;
  if (px < 70) return fail("얼굴이 너무 작게 찍혔어요. 얼굴이 화면의 절반쯤 차도록 다시 찍어 주세요.");
  if (px < 180) pen(Math.round(((180 - px) / 110) * 30), "warn", `얼굴 해상도가 낮아요(얼굴 폭 ${Math.round(px)}px). 더 가까이·고화질로 찍으면 정확해져요.`);

  if (stats) {
    if (stats.sharpness < 25) pen(30, "warn", "사진이 흐려요. 초점이 맞은 사진이면 정확해져요.");
    else if (stats.sharpness < 60) pen(12, "info", "사진이 조금 흐려요.");
    if (stats.brightness < 55) pen(18, "warn", "얼굴이 어두워요. 밝은 곳에서 정면으로 빛을 받으며 찍어 주세요.");
    else if (stats.brightness > 215) pen(15, "warn", "얼굴이 너무 밝게 날아갔어요.");
    if (stats.clipped > 0.25) pen(10, "warn", "빛이 강해 얼굴 일부가 하얗거나 까맣게 뭉개졌어요.");
  }

  const { yaw, pitch, roll } = face.pose;
  const ay = Math.abs(yaw);
  if (slot === "front") {
    if (ay > 16) return fail(`이 사진은 옆을 보고 있어요(약 ${Math.round(ay)}°). 정면 칸에는 카메라를 똑바로 본 사진을, 이 사진은 옆모습 칸에 넣어 주세요.`);
    if (ay > 8) { pen(15, "warn", "고개가 조금 돌아가 있어 좌우 비교 측정은 뺐어요."); ["eyeAsym", "noseWidth", "jaw", "forehead"].forEach((k) => block.add(k)); }
    if (Math.abs(pitch) > 22) { pen(15, "warn", "고개를 들거나 숙인 사진이라 세로 비율 측정은 뺐어요."); ["thirds", "faceIndex", "philtrum"].forEach((k) => block.add(k)); }
    else if (Math.abs(pitch) >= 10) pen(8, "warn", `카메라가 눈높이보다 높거나 낮아요(약 ${Math.round(Math.abs(pitch))}°). 카메라를 눈높이에 두고 찍어 주세요.`);
    if (Math.abs(roll) > 15) pen(3, "info", "고개가 기울어 있어 바로 세워 계산했어요.");
    distanceRules(face, { imageW, imageH, sensitive, labels, lateral, pen, block });
    const b = face.expr;
    if (b.smile > 0.35 || b.jawOpen > 0.15) { pen(8, "warn", "웃거나 입을 벌린 사진이라 입꼬리·입 너비는 뺐어요. 무표정으로 입을 다물면 정확해져요."); ["mouthCorner", "mouthWidth"].forEach((k) => block.add(k)); }
    if (b.browDown > 0.35) { pen(5, "warn", "미간을 찡그린 사진이라 미간·눈썹 측정은 뺐어요."); ["intercanthal", "browDroop"].forEach((k) => block.add(k)); }
    if (b.blink > 0.5) { pen(15, "warn", "눈을 감은 사진이라 눈 측정은 뺐어요."); ["eyeAspect", "eyeAsym"].forEach((k) => block.add(k)); }
  } else {
    if (ay < 14) return fail("정면에 가까운 사진이에요. 옆모습 칸에는 고개를 45° 정도 돌려 한쪽 귀가 보이게 찍은 사진을 넣어 주세요.");
    if (ay > 70) pen(15, "warn", "너무 옆으로 돌아가 기준점이 부정확할 수 있어요. 45° 정도가 가장 좋아요.");
    if (face.expr.jawOpen > 0.15) { pen(10, "warn", "입을 벌린 사진이라 턱끝 측정은 뺐어요."); block.add("chinProjection"); }
  }
  score = clamp(Math.round(score), 0, 100);
  return { ok: true, score, issues, block, face };
}

// MediaPipe 결과 한 장 → 사진 기록 {ok, score, issues, block, face, slot}
// opts: { exif: readExif() 결과, sensitive: 거리 민감 항목 Set }
export function analyzePhoto(res, imageW, imageH, stats, slot, bindings, profile, canon, opts = {}) {
  const faces = (res.faceLandmarks || []).map((lm, i) => {
    const raw = measure(lm, imageW, imageH);
    const mtx = res.facialTransformationMatrixes && res.facialTransformationMatrixes[i] ? res.facialTransformationMatrixes[i].data : null;
    const b = blend(res.faceBlendshapes && res.faceBlendshapes[i] ? res.faceBlendshapes[i].categories : []);
    const pose = poseFrom(mtx, raw.rawPoints);
    const dist = estimateDistance(lm, imageW, imageH, opts.exif || null, pose.yaw);
    let m = { ...raw, rawValues: raw.values, corrected: false };
    // 정면 사진만 원근 보정한다. 옆모습 3D 항목(depthMetrics)은 보정 전 값을 그대로 쓴다.
    if (slot === "front" && dist.distanceMm && dist.plausible) {
      const c = measure(undistortLandmarks(lm, imageW, imageH, dist), imageW, imageH);
      const values = { ...c.values };
      DEPTH_KEYS.forEach((k) => { values[k] = raw.values[k]; });
      m = { ...c, values, faceW: raw.faceW, rawPoints: raw.rawPoints, rawValues: raw.values, corrected: true };
    }
    return {
      lm, m, pose, dist,
      expr: {
        smile: Math.max(b.mouthSmileLeft || 0, b.mouthSmileRight || 0), jawOpen: b.jawOpen || 0,
        browDown: Math.max(b.browDownLeft || 0, b.browDownRight || 0), blink: Math.max(b.eyeBlinkLeft || 0, b.eyeBlinkRight || 0),
      },
    };
  });
  const items = (bindings && bindings.items) || [];
  const labels = Object.fromEntries(items.map((i) => [i.id, i.label.replace(/\s*\(.*?\)/g, "")]));
  const lateral = items.some((i) => i.lateral || LATERAL_ITEMS.has(i.id));
  const q = photoQuality({ faces, imageW, imageH, stats, slot, sensitive: opts.sensitive, labels, lateral });
  q.slot = slot;
  if (q.ok && slot === "front" && implausibleCount(q.face.m.values, bindings.items, profile, canon) >= 3) {
    return { ok: false, score: 0, slot, block: new Set(), face: null,
      issues: [{ level: "error", text: "얼굴 비율이 사람과 많이 달라요. 사람 얼굴 사진이 아니거나(그림·조각·동물) 얼굴이 가려졌을 수 있어요." }] };
  }
  return q;
}

// ---------- 보정·분류 ----------

const mid = ([lo, hi]) => (lo + hi) / 2;

function pickRange(item, profile) {
  const sex = profile.sex === "M" ? "M" : "F";
  let note = "";
  if (item.ranges) {
    if (item.ranges[sex]) return { range: item.ranges[sex], note };
    return { range: item.ranges.F, note: "남성 기준치 미확보 — 여성 기준 참고" };
  }
  if (item.rangesByAge) {
    if (!item.rangesByAge[sex]) note = "남성 기준치 미확보 — 여성 기준 참고";
    const t = item.rangesByAge[sex] || item.rangesByAge.F;
    return { range: t[profile.age] || t["20-39"], note };
  }
  return { range: null, note };
}

// MediaPipe 기준점은 인체계측 기준점(mm)과 위치가 달라 비율이 체계적으로 어긋난다. 표준 얼굴 모형으로 보정한다.
//   scale    — 모형 값이 기준 범위 가운데가 되도록 배율
//   delta    — 모형 값과의 차이
//   relative — 모형 값 대비 배율 (1.0 = 모형과 같음)
function calibrate(v, item, range, canon) {
  const c = canon ? canon[item.id] : undefined;
  if (!item.calib || c === undefined || !isFinite(c)) return v;
  if (item.calib === "scale" && range) return v * (mid(range) / c);
  if (item.calib === "delta") return v - c;
  if (item.calib === "relative") return v / c;
  return v;
}

const band3 = (v, [lo, hi]) => (v < lo ? "low" : v > hi ? "high" : "mid");

function categorize(item, v, range) {
  if (range) return band3(v, range);
  if (item.threshold !== undefined) return v >= item.threshold ? "high" : "low";
  if (item.band) return band3(v, item.band);
  return "reference";
}

// 사람 얼굴답지 않은 비율이 여러 개면(조각상·그림·동물 오검출 등) 걸러낸다.
export function implausibleCount(values, items, profile, canon) {
  let n = 0;
  for (const item of items) {
    if (item.view !== "정면") continue;
    const { range } = pickRange(item, profile);
    if (!range || values[item.id] === undefined) continue;
    const v = calibrate(values[item.id], item, range, canon);
    const w = range[1] - range[0];
    if (v < range[0] - 4 * w || v > range[1] + 4 * w) n++;
  }
  return n;
}

// 여러 장의 사진을 항목별로 합친다. 정면 항목은 정면 사진들, 측면 항목은 옆모습 사진들에서.
// opts: { noFilter: '뷰티·보정 필터 없이 찍었어요'에 체크했는지 }
export function combine(photos, bindings, profile, canon, opts = {}) {
  const fronts = photos.filter((p) => p.ok && p.slot === "front");
  const sides = photos.filter((p) => p.ok && p.slot === "side");
  const rows = [];
  for (const item of bindings.items) {
    const pool = item.view === "측면" ? sides : fronts;
    const used = pool.filter((p) => !p.block.has(item.id) && p.face.m.values[item.id] !== undefined);
    const { range, note } = pickRange(item, profile);
    const row = { id: item.id, item, range, refNote: note, n: used.length, need: item.view === "측면" && !sides.length ? "side" : null };
    if (!used.length) { row.blocked = !row.need; rows.push(row); continue; }
    const wsum = used.reduce((s, p) => s + p.score, 0);
    const vals = used.map((p) => calibrate(p.face.m.values[item.id], item, range, canon));
    row.raw = used.reduce((s, p) => s + p.face.m.values[item.id] * p.score, 0) / wsum;
    row.value = vals.reduce((s, v, i) => s + v * used[i].score, 0) / wsum;
    row.spread = used.length > 1 ? Math.max(...vals) - Math.min(...vals) : null;
    row.category = categorize(item, row.value, range);
    // 눈: 길고(보통 이하) 눈꼬리가 처지지 않으면 '세장수목'
    if (item.id === "eyeAspect" && row.category !== "high") {
      const tilt = used.reduce((s, p) => s + p.face.m.extra.canthalTilt, 0) / used.length;
      if (tilt >= 0) row.category = "long_and_level";
      row.tilt = tilt;
    }
    if (item.id === "thirds") row.parts = used[0].face.m.extra.thirdsParts;
    row.cat = item.cats[row.category] || null;
    // 항목 신뢰도: 쓰인 사진 품질 × 기준의 확실성 × 사진끼리의 일치
    const width = range ? range[1] - range[0] : item.band ? item.band[1] - item.band[0] : Math.abs(item.threshold || 1) * 0.3;
    let conf = wsum / used.length;
    if (item.provisional) conf *= 0.8;
    if (item.view === "측면") conf *= 0.85;
    if (row.spread !== null) {
      const rel = row.spread / (width || 1);
      row.consistent = rel <= 0.5;
      conf *= row.consistent ? 1.08 : 0.7;
    }
    row.confidence = clamp(Math.round(conf), 0, 100);
    rows.push(row);
  }

  // 전체 해석 신뢰도
  const scored = rows.filter((r) => r.item.cats && Object.keys(r.item.cats).some((k) => k !== "reference"));
  const measured = scored.filter((r) => r.value !== undefined).length;
  const coverage = measured / scored.length;
  const photoQ = fronts.length ? Math.max(...fronts.map((p) => p.score)) : 0;
  const multi = rows.filter((r) => r.spread !== null && r.spread !== undefined);
  const agree = multi.length ? multi.filter((r) => r.consistent).length / multi.length : null;
  const repeat = fronts.length >= 2 ? (agree === null ? 0.8 : 0.4 + 0.6 * agree) : 0.5;
  const sideBonus = sides.length ? 1 : 0;
  let overall = clamp(Math.round(0.5 * photoQ + 25 * coverage + 15 * repeat + 10 * sideBonus), 0, 100);
  if (!opts.noFilter) overall = Math.round(overall * 0.85); // 필터 확인이 없으면 전체 신뢰도 × 0.85
  const level = overall >= 85 ? "높음" : overall >= 65 ? "보통" : overall >= 45 ? "낮음" : "매우 낮음";
  const tips = [];
  if (fronts.length < 2) tips.push("정면 사진을 한 장 더 넣으면 측정이 사진마다 같은지 확인해 신뢰도가 올라가요.");
  if (!sides.length) tips.push("45° 옆모습을 넣으면 콧뿌리·코끝·턱끝까지 읽을 수 있어요.");
  if (photoQ < 80) tips.push("밝은 곳에서 무표정으로, 앞머리를 넘기고 찍으면 사진 점수가 올라가요.");
  if (agree !== null && agree < 0.7) tips.push("사진끼리 측정 차이가 커요. 같은 거리·같은 각도로 찍은 사진을 넣어 주세요.");
  const dists = fronts.map((p) => p.face.dist && p.face.dist.plausible && p.face.dist.distanceMm).filter(Boolean);
  if (dists.length >= 2 && Math.max(...dists) / Math.min(...dists) > 1.5)
    tips.push(`정면 사진끼리 촬영 거리가 많이 달라요(약 ${dists.map((d) => Math.round(d / 10)).join("cm · ")}cm). 같은 거리에서 찍은 사진을 넣어 주세요.`);
  if (!opts.noFilter) tips.push("뷰티·보정 필터는 눈·코·턱 비율을 바꿔요. 필터 없이 찍은 사진이면 사진 칸 아래 '뷰티·보정 필터 없이 찍었어요'에 체크해 주세요.");
  return {
    rows,
    confidence: { overall, level, photoQ, coverage, measured, total: scored.length, fronts: fronts.length, sides: sides.length, agree, tips, noFilter: !!opts.noFilter, distances: dists },
  };
}

// ---------- 해석 ----------

// 강점·보완·다른 관점을 모두 고르고, 처방 점수를 매겨 필요한 만큼 추천한다.
export function interpret(rows, data, goal) {
  const { rulesById, remediesById, bindings } = data;
  const entries = rows.filter((r) => r.cat).map((r) => ({ row: r, cat: r.cat, rule: r.cat.rule ? rulesById[r.cat.rule] : null }));
  const pick = (role) => {
    const best = new Map();
    for (const e of entries.filter((x) => x.cat.role === role && x.rule)) {
      const prev = best.get(e.rule.rule_id);
      if (!prev || e.row.confidence > prev.row.confidence) best.set(e.rule.rule_id, e);
    }
    return [...best.values()].sort((a, b) => b.rule.trust_score - a.rule.trust_score || b.row.confidence - a.row.confidence);
  };
  const strengths = pick("strength");
  const improves = pick("improve");
  const perspectives = pick("perspective");

  const score = {}, reasons = {}, flags = {};
  const add = (id, pts, why, kind) => {
    if (!remediesById[id]) return;
    score[id] = (score[id] || 0) + pts;
    (reasons[id] = reasons[id] || []).push(why);
    (flags[id] = flags[id] || new Set()).add(kind);
  };
  improves.forEach(({ rule, row }) => rule.remedy_ids.forEach((id) => add(id, 3, `다듬을 곳: ${row.item.label} — ${row.cat.word}`, "face")));
  perspectives.forEach(({ rule, row }) => rule.remedy_ids.forEach((id) => add(id, 2, `다른 관점: ${row.item.label} — ${row.cat.word}`, "face")));
  strengths.forEach(({ rule, row }) => rule.remedy_ids.forEach((id) => add(id, 1, `강점 살리기: ${row.item.label} — ${row.cat.word}`, "strength")));
  const g = bindings.goals[goal];
  if (g) g.remedies.forEach((r) => add(r.id, Math.max(1, 4 - r.priority), `목표(${g.label}): ${r.reason}`, r.priority <= 2 ? "goal" : "goal-low"));
  Object.keys(score).forEach((id) => { if (bindings.actions[id] && bindings.actions[id].timing === "오늘 바로") score[id] += 0.5; });

  // 얼굴에서 나온 이유가 있거나, 목표 우선순위 1–2위거나, 점수가 3 이상이면 추천
  const prescriptions = Object.keys(score)
    .filter((id) => flags[id].has("face") || flags[id].has("goal") || score[id] >= 3)
    .sort((a, b) => score[b] - score[a] || a.localeCompare(b))
    .map((id, i) => ({ remedy: remediesById[id], action: bindings.actions[id] || null, score: score[id], reasons: reasons[id], core: i < 3 }));

  return { strengths, improves, perspectives, prescriptions, summary: summarize(rows, strengths, improves, perspectives, prescriptions) };
}

// 총평: 얼굴의 틀 → 상정 → 중정 → 하정 순서로 DB의 해석 문장을 엮는다.
export function summarize(rows, strengths, improves, perspectives, prescriptions) {
  const roleOrder = { strength: 0, improve: 1, perspective: 2, describe: 3 };
  const sections = Object.keys(ZONES).map((zone) => {
    const zr = rows.filter((r) => r.item.zone === zone && r.cat && r.cat.role && r.category !== "reference");
    zr.sort((a, b) => roleOrder[a.cat.role] - roleOrder[b.cat.role]);
    const missing = rows.filter((r) => r.item.zone === zone && r.need === "side").map((r) => r.item.label);
    return {
      zone, ...ZONES[zone],
      sentences: zr.map((r) => ({ text: r.cat.reading, role: r.cat.role, label: r.item.label })),
      strengths: zr.filter((r) => r.cat.role === "strength").length,
      improves: zr.filter((r) => r.cat.role === "improve" || r.cat.role === "perspective").length,
      missing,
    };
  });
  const face = rows.find((r) => r.id === "faceIndex");
  const thirds = rows.find((r) => r.id === "thirds");
  const ranked = sections.filter((s) => s.zone !== "전체" && s.strengths > 0).sort((a, b) => b.strengths - a.strengths);
  const shape = face && face.cat ? face.cat.word : "";
  let headline;
  if (thirds && thirds.category === "mid" && ranked.length >= 2) headline = "삼정이 고루 받쳐 주는 균형형 얼굴";
  else if (ranked.length) headline = `${ranked[0].zone}이 돋보이는 얼굴`;
  else headline = "다듬을수록 운이 트이는 얼굴";
  if (shape && !headline.startsWith("삼정")) headline = `${shape} 윤곽, ${headline}`;
  const closing = `강점 ${strengths.length}곳은 살리고, 다듬을 곳 ${improves.length + perspectives.length}곳은 아래 개운 처방 ${prescriptions.length}가지로 보완해 보세요.`;
  return { headline, sections, closing };
}
