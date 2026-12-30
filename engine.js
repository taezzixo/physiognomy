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
//   yawDeg: 얼굴을 y축으로 돌린 각도(양수 = 코가 화면 오른쪽으로, 찍히는 사람의 왼쪽으로 고개를 돌림)
export function simulateLandmarks(vertices, { distanceMm, width = 960, height = 1280, f35 = ASSUMED_F35, pitchDeg = 0, yawDeg = 0, depthScale = 1 } = {}) {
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
  const b = (yawDeg * Math.PI) / 180, cb = Math.cos(b), sb = Math.sin(b);
  const rot = pts.map(([x, y, z]) => {
    const xx = x - cen[0], yy = y - cen[1], zz = z - cen[2];
    const y1 = yy * ca - zz * sa, z1 = yy * sa + zz * ca;
    return [xx * cb + z1 * sb, y1, -xx * sb + z1 * cb];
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
    else if (d.source === "assumed") {
      // 추정 거리로는 원근 보정을 하지 않는다(analyzePhoto 참고)
      if (cm < 30) pen(10, "warn", `가까이서 찍은 사진 같아요(약 ${cm}cm로 추정). 가까울수록 코·입이 크게 찍혀요. 50cm 이상 떨어져 찍으면 더 정확해요.`);
      pen(8, "info", "EXIF가 없어 촬영 거리를 알 수 없어 원근 보정은 하지 않았어요. 카메라로 찍은 원본 사진을 넣으면 더 정확해요.");
    }
    else if (cm < 30) pen(10, "warn", `가까이서 찍은 사진이에요(약 ${cm}cm). 원근 보정을 했지만, 50cm 이상 떨어져 찍으면 더 정확해요.`);
    else if (cm < 50) pen(2, "info", `조금 가까이서 찍어서(약 ${cm}cm) 원근 보정을 적용했어요.`);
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
    // EXIF 초점거리가 없으면 보정하지 않는다. 가정한 초점거리(26mm)로 잰 거리는 사진을 자른 범위·크기에 따라
    // 달라져서, 같은 사진도 자르기만 바꾸면 보정 폭이 바뀐다(밸리데이션: 판독 흔들림 17% 중 대부분이 이 때문).
    if (slot === "front" && dist.distanceMm && dist.plausible && dist.source === "exif") {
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

// ---------- 판독 안정화 ----------
// 같은 사진도 자르는 범위·해상도에 따라 MediaPipe 기준점이 조금씩 달라져 경계 근처 항목의 판독이 바뀐다
// (밸리데이션 3차: 같은 사진 변형 5종에서 판독 17%가 바뀜). 그래서 정면 사진은
//   1) 원래 사진으로 거부 여부·사진 점수·뺄 항목을 정하고 (얼굴 70px 규칙 등은 원래 사진 기준)
//   2) 얼굴 크기 기준 일정한 틀 3가지로 다시 잘라 기준점을 다시 찾고
//   3) 그 기준점을 원래 사진 좌표로 되돌려 같은 계산(원근 보정 포함)을 한 뒤 값을 평균한다.
// 밸리데이션 4차 시험에서 흔들림 17% → 2.2%.
export const NORM_FRAMES = [0.9, 1.1, 1.3]; // 틀 반폭 = 얼굴 크기(기준점 범위의 긴 변) × 배수
export const NORM_FACE_PX = 360; // 다시 읽을 때 얼굴 크기

// 다시 자를 틀(원래 사진 픽셀 좌표). 사진 밖으로 나가는 부분은 화면 쪽에서 회색으로 채운다.
export function normBoxes(lm, imageW, imageH, mults = NORM_FRAMES, facePx = NORM_FACE_PX) {
  const xs = lm.map((p) => p.x * imageW), ys = lm.map((p) => p.y * imageH);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, s = Math.max(x1 - x0, y1 - y0);
  const k = facePx / s;
  return mults.map((m) => {
    const half = s * m;
    const bx0 = Math.round(cx - half), by0 = Math.round(cy - half * 1.1);
    const bx1 = Math.round(cx + half), by1 = Math.round(cy + half * 1.05);
    return { x0: bx0, y0: by0, w: bx1 - bx0, h: by1 - by0, k, outW: Math.max(1, Math.round((bx1 - bx0) * k)), outH: Math.max(1, Math.round((by1 - by0) * k)) };
  });
}

// 틀 사진에서 찾은 기준점(0~1)을 원래 사진 좌표(0~1)로 되돌린다. z도 원래 사진 폭 기준으로 바꾼다.
export function unmapLandmarks(lm, box, imageW, imageH) {
  const sx = box.outW / box.k, sy = box.outH / box.k;
  return lm.map((p) => ({ x: (box.x0 + p.x * sx) / imageW, y: (box.y0 + p.y * sy) / imageH, z: ((p.z || 0) * sx) / imageW }));
}

// 틀 사진의 MediaPipe 결과를 원래 사진 좌표의 결과로 바꾼다 (표정·변환 행렬은 그대로).
export function unmapResult(res, box, imageW, imageH) {
  return { ...res, faceLandmarks: (res.faceLandmarks || []).map((lm) => unmapLandmarks(lm, box, imageW, imageH)) };
}

// 원래 사진 기록(base)에 틀 사진 기록(reads)의 측정값 평균을 넣는다.
// 거부 여부·점수·안내·뺄 항목은 원래 사진 것을 그대로 쓴다. 쓸 만한 틀 사진이 없으면 base 그대로.
export function stabilize(base, reads) {
  if (!base || !base.ok || base.slot !== "front") return base;
  const cx = (f) => { const p = f.m.rawPoints; return [(p[P.faceR][0] + p[P.faceL][0]) / 2, (p[P.faceR][1] + p[P.faceL][1]) / 2]; };
  const [bx, by] = cx(base.face);
  // 같은 얼굴(가운데가 얼굴폭의 25% 안)을 읽은 틀 사진만
  const good = (reads || []).filter((r) => r && r.ok && r.face && Math.hypot(cx(r.face)[0] - bx, cx(r.face)[1] - by) < 0.25 * base.face.m.faceW);
  if (!good.length) return base;
  const keys = Object.keys(base.face.m.values);
  const avg = (get) => { const v = good.map(get).filter((x) => x !== undefined && x !== null && isFinite(x)); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : undefined; };
  const values = {}, spread = {};
  for (const k of keys) {
    const v = good.map((r) => r.face.m.values[k]).filter((x) => x !== undefined && isFinite(x));
    values[k] = v.length ? v.reduce((a, b) => a + b, 0) / v.length : base.face.m.values[k];
    spread[k] = v.length > 1 ? Math.max(...v) - Math.min(...v) : 0;
  }
  const e0 = base.face.m.extra;
  const extra = {
    ...e0,
    canthalTilt: avg((r) => r.face.m.extra.canthalTilt) ?? e0.canthalTilt,
    thirdsParts: Object.fromEntries(Object.keys(e0.thirdsParts).map((p) => [p, avg((r) => r.face.m.extra.thirdsParts[p]) ?? e0.thirdsParts[p]])),
  };
  return { ...base, face: { ...base.face, m: { ...base.face.m, values, extra, stabilized: good.length, frameSpread: spread } } };
}

// 판독값이 구간 경계 가까이(구간 폭의 10% 안)에 있으면 '경계'로 본다. 사진이 조금만 달라도 판독이 바뀔 수 있는 자리.
export const EDGE_FRAC = 0.1;
export function nearEdge(item, v, range) {
  if (v === undefined || v === null || !isFinite(v)) return false;
  if (range) return range.some((b) => Math.abs(v - b) < EDGE_FRAC * (range[1] - range[0]));
  if (item.threshold !== undefined) return Math.abs(v - item.threshold) < EDGE_FRAC * Math.abs(item.threshold || 1) * 0.3;
  if (item.band) return item.band.some((b) => Math.abs(v - b) < EDGE_FRAC * (item.band[1] - item.band[0]));
  return false;
}

// ---------- 보정·분류 ----------

const mid = ([lo, hi]) => (lo + hi) / 2;

function pickRange(item, profile) {
  const sex = profile.sex === "M" ? "M" : "F";
  const age = profile.age;
  let note = "";
  if (item.ranges) {
    const anchor = anchorOf([item.ranges.F, item.ranges.M]);
    if (item.ranges[sex]) return { range: item.ranges[sex], note, anchor };
    return { range: item.ranges.F, note: "남성 기준치 미확보 — 여성 기준 참고", anchor };
  }
  if (item.rangesByAge) {
    const at = (t) => (t ? t[age] || t["20-39"] : undefined);
    const anchor = anchorOf([at(item.rangesByAge.F), at(item.rangesByAge.M)]);
    if (!item.rangesByAge[sex]) note = "남성 기준치 미확보 — 여성 기준 참고";
    return { range: at(item.rangesByAge[sex] || item.rangesByAge.F), note, anchor };
  }
  return { range: null, note, anchor: null };
}

// 표준 얼굴 모형이 놓이는 자리(고정점). 성별과 상관없이 하나로 둔다: 여·남 기준 범위 가운데의 평균.
// 예전에는 '고른 성별' 범위의 가운데에 맞춰서, 남녀를 바꿔도 범위 대비 위치가 거의 같아 결과가 같았다.
function anchorOf(ranges) {
  const mids = ranges.filter(Boolean).map(mid);
  return mids.length ? mids.reduce((a, b) => a + b, 0) / mids.length : null;
}

// MediaPipe 기준점은 인체계측 기준점(mm)과 위치가 달라 비율이 체계적으로 어긋난다. 표준 얼굴 모형으로 보정한다.
//   scale    — 모형 값이 고정점(anchor, 남녀 공통)이 되도록 배율
//   delta    — 모형 값과의 차이
//   relative — 모형 값 대비 배율 (1.0 = 모형과 같음)
function calibrate(v, item, anchor, canon) {
  const c = canon ? canon[item.id] : undefined;
  if (!item.calib || c === undefined || !isFinite(c)) return v;
  if (item.calib === "scale" && anchor) return v * (anchor / c);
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
    const { range, anchor } = pickRange(item, profile);
    if (!range || values[item.id] === undefined) continue;
    const v = calibrate(values[item.id], item, anchor, canon);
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
    const { range, note, anchor } = pickRange(item, profile);
    const row = { id: item.id, item, range, refNote: note, n: used.length, need: item.view === "측면" && !sides.length ? "side" : null };
    if (!used.length) { row.blocked = !row.need; rows.push(row); continue; }
    const wsum = used.reduce((s, p) => s + p.score, 0);
    const vals = used.map((p) => calibrate(p.face.m.values[item.id], item, anchor, canon));
    row.raw = used.reduce((s, p) => s + p.face.m.values[item.id] * p.score, 0) / wsum;
    row.value = vals.reduce((s, v, i) => s + v * used[i].score, 0) / wsum;
    row.spread = used.length > 1 ? Math.max(...vals) - Math.min(...vals) : null;
    row.category = categorize(item, row.value, range);
    row.edge = nearEdge(item, row.value, range);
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
    // 카메라 가이드 촬영 기록은 항목마다 스윕 품질(itemConf)을 곱한다. 일반 사진은 1
    let conf = used.reduce((s, p) => s + p.score * (p.itemConf && p.itemConf[item.id] !== undefined ? p.itemConf[item.id] : 1), 0) / used.length;
    const sw = used.find((p) => p.sweep && p.sweep.items && p.sweep.items[item.id]);
    if (sw) row.sweep = sw.sweep.items[item.id];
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

// 성별 전용 규칙(rules.sex_scope: 남성·여성)은 고른 성별에만 쓴다. 다른 성별이면 그 판독의 규칙·처방을 빼고,
// 원전 판단이 들어간 해석 문장 대신 판독 말만 남긴다(역할은 '설명'). 비어 있거나 '공통'이면 그대로.
const SEX_LABEL = { M: "남성", F: "여성" };
export function ruleFitsSex(rule, sex) {
  const scope = rule && rule.sex_scope;
  return !scope || scope === "공통" || scope === SEX_LABEL[sex === "M" ? "M" : "F"];
}
export function applySexScope(rows, rulesById, sex) {
  return rows.map((r) => {
    if (!r.cat || !r.cat.rule) return r;
    const rule = rulesById[r.cat.rule];
    if (ruleFitsSex(rule, sex)) return r;
    return { ...r, cat: { ...r.cat, rule: null, role: "describe", reading: `${r.cat.word}입니다.`, sexSkipped: rule.sex_scope } };
  });
}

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

// ---------- 실시간 카메라 가이드 (app/capture.js가 쓰는 순수 함수) ----------
// 영상 프레임은 이 함수들로 숫자만 뽑고 버린다. 프레임을 저장하거나 밖으로 보내지 않는다.

export const LIVE = {
  faceWidth: [0.2, 0.6], // 얼굴 폭 ÷ 화면 폭 (멀리서 확대해 찍으면 0.2–0.5)
  minDistCm: { self: 40, rear: 60 }, // 이보다 가까우면 원근 왜곡(코·입이 크게 찍힘)이 커서 물러나게 한다. 혼자 찍기는 팔 길이가 한계
  yaw: 6, pitch: 8, roll: 6, // 정면 기준(°)
  smile: 0.35, jawOpen: 0.15, browDown: 0.35, blink: 0.5, // 무표정 기준: photoQuality와 같다
  sharp: 25, dark: 55, bright: 215, // 밝기·선명도: photoQuality의 경고 기준과 같다
  side: [35, 55], // 옆모습 고개 돌림(°)
  ring: { sectors: 16, min: 12, max: 40, maxSpeed: 90, need: 16, timeoutMs: 30000, partial: 10 }, // 굴곡 측정 고리: 칸 수, 고개 돌림 범위(°), 최대 회전 속도(°/s), 끝내는 칸 수, 시간 초과 시 끝낼 수 있는 칸 수
};

// ---------- 촬영 가이드 모양: 표준 얼굴 모형의 윤곽 + 귀 ----------
// MediaPipe 얼굴 윤곽(FACE_OVAL) 36점을 정면에서 본 모양. 10번 점은 이마 중간이라 눈높이 위쪽을 1.18배 늘려 이마 끝까지 덮는다.
const FACE_OVAL = [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109];
// 오른쪽 귀(화면 왼쪽, x 음수) 모양: 표준 모형 단위(cm). 위 붙는 곳(눈썹 높이) → 귀 윗부분 → 바깥 테두리 → 귓불 → 아래 붙는 곳(코밑 높이)
const EAR = {
  outer: [[-7.55, -3.9], [-8.1, -5.0, -9.2, -4.75, -9.35, -3.7], [-9.95, -2.4, -9.75, 0.5, -8.95, 1.45], [-8.5, 2.5, -7.8, 2.6, -7.4, 2.2]],
  inner: [[-8.2, -3.55], [-9.2, -2.6, -9.1, -0.3, -8.5, 0.9]],
};
let GUIDE = null;
export function setGuideFace(vertices) {
  const eyeY = -vertices[P.eyeOutR][1];
  const pts = FACE_OVAL.map((i) => { const x = vertices[i][0], y = -vertices[i][1]; return [x, y < eyeY ? eyeY + (y - eyeY) * 1.18 : y]; });
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  GUIDE = { pts, x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
}

// 가이드(px): 얼굴 윤곽 폭은 화면 폭의 46%(얼굴 크기 체크 25–60%의 가운데쯤), 높이는 화면 높이의 78%를 넘지 않게.
//   반환 { oval: [[x, y]...], ears: [{ outer: 시작점 + 3차 베지어들, inner }, ...], cx, cy, rx, ry }
export function guideShape(W, H) {
  if (!GUIDE) {
    const ry = 0.4 * H;
    return { oval: null, ears: [], cx: W / 2, cy: 0.47 * H, rx: Math.min(0.3 * W, ry / 1.3), ry };
  }
  const gw = GUIDE.x1 - GUIDE.x0, gh = GUIDE.y1 - GUIDE.y0;
  const k = Math.min((0.46 * W) / gw, (0.78 * H) / gh);
  const cx = W / 2, cy = 0.47 * H;
  const mx = (GUIDE.x0 + GUIDE.x1) / 2, my = (GUIDE.y0 + GUIDE.y1) / 2;
  const T = (x, y) => [cx + (x - mx) * k, cy + (y - my) * k];
  const seg = (list, flip) => list.map((a) => {
    const out = [];
    for (let i = 0; i < a.length; i += 2) out.push(...T(flip ? -a[i] : a[i], a[i + 1]));
    return out;
  });
  const ears = [false, true].map((flip) => ({ outer: seg(EAR.outer, flip), inner: seg(EAR.inner, flip) }));
  return { oval: GUIDE.pts.map(([x, y]) => T(x, y)), ears, cx, cy, rx: (gw * k) / 2, ry: (gh * k) / 2 };
}

// 가이드 얼굴 윤곽을 감싸는 타원(px). '얼굴이 가이드 가운데' 체크에 쓴다.
export function guideEllipse(W, H) {
  const g = guideShape(W, H);
  return { cx: g.cx, cy: g.cy, rx: g.rx, ry: g.ry };
}

// 랜드마크만으로 본 고개 끄덕임(°, 양수 = 고개를 숙임). 변환 행렬의 부호 관례와 상관없이 '들어/내려' 방향을 정한다.
//   이마 위(10)→턱끝(152) 선이 화면과 이루는 각도에서 표준 얼굴의 같은 각도를 뺀다.
let PITCH0 = null;
export function setPitchBaseline(vertices) {
  setGuideFace(vertices); // 가이드 모양도 같은 표준 얼굴 모형으로
  const lm = vertices.map(([x, y, z]) => ({ x: (x + 12) / 24, y: (-y + 12) / 24, z: -z / 24 }));
  PITCH0 = 0;
  PITCH0 = nodAngle(lm, 1000, 1000);
}
export function nodAngle(lm, W, H) {
  const a = lm[P.foreheadTop], b = lm[P.chin];
  const dy = (b.y - a.y) * H, dz = ((b.z || 0) - (a.z || 0)) * W;
  return deg(Math.atan2(dz, dy)) - (PITCH0 || 0);
}

// 홍채 지름 px(촬영 거리 추정과 같은 계산)와 두 눈꼬리 사이 px
export function irisAndIod(lm, W, H, yawDeg = 0) {
  const d = estimateDistance(lm, W, H, null, yawDeg);
  return { irisPx: d.irisMeanPx, iodPx: Math.hypot((lm[P.eyeOutL].x - lm[P.eyeOutR].x) * W, (lm[P.eyeOutL].y - lm[P.eyeOutR].y) * H) };
}

// 고개 방향(°): x = 좌우(양수 = 코가 영상 오른쪽 = 찍히는 사람이 자기 왼쪽으로 돌림), y = 상하(양수 = 고개를 숙임).
//   크기는 변환 행렬 각도, 좌우 부호는 랜드마크(코끝이 양쪽 얼굴 끝 중 어디에 가까운지)로 정한다. 행렬의 부호 관례에 기대지 않는다.
export function headDirection(face, W, H) {
  const pts = face.m.rawPoints;
  const fw = dist(pts[P.faceR], pts[P.faceL]) || 1;
  const idx = (dist(pts[P.noseTip], pts[P.faceR]) - dist(pts[P.noseTip], pts[P.faceL])) / fw;
  const mag = Math.abs(face.pose.yaw);
  const x = (idx >= 0 ? 1 : -1) * mag;
  const y = nodAngle(face.lm, W, H);
  return { x, y, mag: Math.hypot(x, y), angle: Math.atan2(y, x) };
}

// 찍히는 사람 기준 방향 말. x 양수 = 자기 왼쪽, y 양수 = 아래
function sideWord(x) { return x > 0 ? "왼쪽" : "오른쪽"; }

// 실시간 체크 한 프레임. faces: [{ lm, m(measure 결과), pose, expr }] (큰 얼굴 순), stats: imageStats 결과(없으면 건너뜀)
//   stage: "front"(정면 자동 촬영) | "ring"(굴곡 측정 고리) | "sweep"(예전 거리 스윕, 테스트용), rear: 찍어주기(후면) 모드면 문구를 촬영자에게 하는 말로
//   focal35: 영상의 35mm 환산 초점거리(1배 26mm × 확대 배율), zoom: 지금 확대 배율(1 또는 2)
// 반환: { ok, checks: [{ id, label, ok, hint }], hint: 가장 먼저 고칠 지시(한 줄), near: 너무 가까움, distCm }
export function liveChecks({ faces, W, H, stats, stage = "front", rear = false, focal35 = ASSUMED_F35, zoom = 1 }) {
  const checks = [];
  const add = (id, label, ok, hint) => checks.push({ id, label, ok, hint: ok ? "" : hint });
  const who = rear ? "찍히는 분이 " : "";
  const face = faces[0];
  const one = faces.length === 1 || (faces.length > 1 && faces[1].m.faceW < face.m.faceW * 0.5);
  add("one", "얼굴", !!face && one, !face ? (rear ? "찍히는 분 얼굴이 화면에 보이게 맞춰 주세요" : "얼굴이 화면에 보이게 폰을 맞춰 주세요") : "한 사람만 화면에 나오게 해 주세요");
  if (!face) return { ok: false, checks, hint: checks[0].hint, near: false, distCm: null };
  const pts = face.m.rawPoints;
  const ratio = face.m.faceW / W;
  let near = false, distCm = null;
  if (stage === "front") {
    const d = estimateDistance(face.lm, W, H, { focal35 }, face.pose.yaw);
    distCm = d.distanceMm ? d.distanceMm / 10 : null;
    const min = rear ? LIVE.minDistCm.rear : LIVE.minDistCm.self;
    near = distCm !== null && distCm < min;
    add("dist", "거리", !near, rear
      ? (zoom < 2 ? "너무 가까워요. 한 걸음 물러나서 2배로 확대해 주세요" : "너무 가까워요. 한 걸음 더 물러나 주세요")
      : "너무 가까워요. 팔을 쭉 펴서 폰을 더 멀리 해 주세요");
    const [lo, hi] = LIVE.faceWidth;
    const g = guideEllipse(W, H);
    const cx = (pts[P.faceR][0] + pts[P.faceL][0]) / 2, cy = (pts[P.foreheadTop][1] + pts[P.chin][1]) / 2;
    const inGuide = ((cx - g.cx) / g.rx) ** 2 + ((cy - g.cy) / g.ry) ** 2 <= 1;
    const small = ratio < lo, big = ratio > hi;
    const sizeHint = small
      ? (zoom < 2 ? "얼굴이 작게 보여요. 아래 '2배 확대'를 눌러 주세요" : rear ? "반 걸음 다가가 주세요" : "폰을 조금만 더 가까이 해 주세요")
      : big ? (rear ? "한 걸음 뒤로 가 주세요" : "폰을 조금 더 멀리 해 주세요")
        : "얼굴을 가이드 얼굴 모양 안에 맞춰 주세요";
    add("place", "위치", !small && !big && inGuide, sizeHint);
  } else if (stage === "sweep") {
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    const inside = Math.min(...xs) > 0.02 * W && Math.max(...xs) < 0.98 * W && Math.min(...ys) > 0.02 * H && Math.max(...ys) < 0.98 * H;
    add("size", "얼굴 전체가 화면 안", inside, rear ? "얼굴 전체가 화면에 들어오게 조금 물러나 주세요" : "얼굴 전체가 화면에 들어오게 폰을 조금 멀리 해 주세요");
  }
  const b = face.expr;
  if (stage === "ring") {
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    const inside = Math.min(...xs) > 0.02 * W && Math.max(...xs) < 0.98 * W && Math.min(...ys) > 0.02 * H && Math.max(...ys) < 0.98 * H;
    add("place", "위치", inside, rear ? "얼굴 전체가 화면에 들어오게 맞춰 주세요" : "얼굴 전체가 화면에 들어오게 폰을 맞춰 주세요");
    const ex = b.jawOpen > LIVE.jawOpen || b.smile > LIVE.smile ? `${who}입을 다물고 무표정으로 해 주세요` : "";
    add("neutral", "표정", !ex, ex);
  } else {
    const { yaw, pitch, roll } = face.pose;
    const dir = headDirection(face, W, H);
    // 좌우: 코가 영상 오른쪽(자기 왼쪽으로 돌림)이면 자기 오른쪽으로 돌려 달라고 한다. 상하: 숙였으면 턱을 들고, 들었으면 내린다.
    const turn = Math.abs(yaw) > LIVE.yaw ? sideWord(-dir.x) : "";
    const nod = Math.abs(pitch) > LIVE.pitch ? (Math.abs(dir.y) < 2 ? "eye" : dir.y > 0 ? "up" : "down") : "";
    let hint = "";
    if (turn || nod) {
      if (rear) {
        const t = turn ? `고개를 자기 ${turn}으로 조금 돌리` : "";
        const n = { up: "턱을 살짝 들", down: "턱을 살짝 내리", eye: "" }[nod] || "";
        if (nod === "eye" && !turn) hint = "카메라를 찍히는 분 눈높이에 맞춰 주세요";
        else hint = `${who}${[t, n].filter(Boolean).join("고 ")}게 해 주세요`;
      } else {
        const n = { up: "턱을 살짝 들어 주세요", down: "턱을 살짝 내려 주세요", eye: "카메라를 눈높이에 두고 똑바로 봐 주세요" }[nod];
        if (turn && n) hint = `고개를 ${turn}으로 조금 돌리고, ${n}`;
        else hint = turn ? `고개를 ${turn}으로 조금 돌려 주세요` : n;
      }
    } else if (Math.abs(roll) > LIVE.roll) hint = `${who}고개를 기울이지 말고 똑바로 세워 주세요`;
    add("pose", "각도", !hint, hint);
    const ex = b.blink > LIVE.blink ? `${who}눈을 떠 주세요`
      : b.smile > LIVE.smile || b.jawOpen > LIVE.jawOpen ? `${who}웃지 말고 입을 다문 무표정으로 해 주세요`
        : b.browDown > LIVE.browDown ? `${who}미간에 힘을 빼 주세요` : "";
    add("neutral", "표정", !ex, ex);
  }
  if (stats) {
    const lightBad = stats.brightness < LIVE.dark ? (rear ? "조금 더 밝은 곳에서 찍어 주세요" : "조금 더 밝은 곳으로 가 주세요")
      : stats.brightness > LIVE.bright ? "빛이 너무 강해요. 조금 그늘진 곳으로 가 주세요" : "";
    add("light", "밝기", !lightBad, lightBad);
    add("sharp", "선명도", stats.sharpness >= LIVE.sharp, stage === "ring" ? "조금 더 천천히 돌려 주세요. 흔들린 장면은 쓰지 않아요" : "폰을 흔들리지 않게 잡아 주세요");
  }
  const first = checks.find((c) => !c.ok);
  return { ok: !first, checks, hint: first ? first.hint : "", near, distCm };
}

// 프레임 품질(0–1): 거리 스윕의 가중치. 얼굴 해상도·선명도·밝기·정면에서 벗어난 정도·표정
export function frameQuality(face, stats) {
  let q = 1;
  const px = face.m.faceW;
  if (px < 180) q *= clamp(px / 180, 0.3, 1);
  if (stats) {
    if (stats.sharpness < 25) q *= 0.6; else if (stats.sharpness < 60) q *= 0.88;
    if (stats.brightness < 55 || stats.brightness > 215) q *= 0.8;
  }
  const { yaw, pitch, roll } = face.pose;
  q *= clamp(1 - 0.025 * (Math.abs(yaw) + Math.abs(pitch) / 1.5 + Math.abs(roll)), 0.5, 1);
  const b = face.expr;
  q *= 1 - 0.3 * clamp(Math.max(b.smile / 0.35, b.jawOpen / 0.15, b.browDown / 0.35) - 0.5, 0, 1);
  return clamp(q, 0.05, 1);
}

// 가중 최소제곱 직선 y = a + b·x. 반환 { a, b, r2 }(가중 결정계수)
export function fitLine(xs, ys, ws) {
  const n = xs.length;
  const w = ws || xs.map(() => 1);
  const sw = w.reduce((s, v) => s + v, 0);
  const mx = xs.reduce((s, x, i) => s + w[i] * x, 0) / sw, my = ys.reduce((s, y, i) => s + w[i] * y, 0) / sw;
  let sxx = 0, sxy = 0, syy = 0;
  for (let i = 0; i < n; i++) { const dx = xs[i] - mx, dy = ys[i] - my; sxx += w[i] * dx * dx; sxy += w[i] * dx * dy; syy += w[i] * dy * dy; }
  const b = sxx > 0 ? sxy / sxx : 0;
  const a = my - b * mx;
  const r2 = syy > 0 && sxx > 0 ? (sxy * sxy) / (sxx * syy) : 0;
  return { a, b, r2 };
}

// 기본 거리 민감 항목(표준 얼굴 30cm 시뮬레이션 결과, distanceSensitiveItems와 같다). 앱은 켜질 때 다시 계산해 넘긴다.
export const SWEEP_SENSITIVE = new Set(["faceIndex", "forehead", "browDroop", "noseWidth", "mouthWidth", "mouthCorner"]);

// 얼굴 전체 점으로 잰 깊이 배율 κ(실제 원근 왜곡 ÷ 역투영이 예측한 왜곡).
//   프레임마다 두 눈꼬리 선을 수평으로 돌리고 눈꼬리 사이 거리로 나눈 모양 q와, 역투영 보정 후 같은 방식의 모양 q'를 만든다.
//   q = Q(무한 거리 모양) + κ·(q − q') 를 점·좌표·프레임 전체에서 최소제곱으로 맞춘다(사전값 1, 폭 ±30%).
//   MediaPipe 깊이(z)가 실제보다 얕게 잡히면 κ > 1, 깊게 잡히면 κ < 1이 된다.
function normShape(lm, W, H) {
  const r = [lm[P.eyeOutR].x * W, lm[P.eyeOutR].y * H], l = [lm[P.eyeOutL].x * W, lm[P.eyeOutL].y * H];
  const a = -Math.atan2(l[1] - r[1], l[0] - r[0]), c = Math.cos(a), s = Math.sin(a);
  const cx = (r[0] + l[0]) / 2, cy = (r[1] + l[1]) / 2, d = Math.hypot(l[0] - r[0], l[1] - r[1]) || 1;
  const out = new Float64Array(lm.length * 2);
  lm.forEach((p, i) => { const x = p.x * W - cx, y = p.y * H - cy; out[2 * i] = (x * c - y * s) / d; out[2 * i + 1] = (x * s + y * c) / d; });
  return out;
}
export function faceDepthScale(frames) {
  const fs = frames.filter((f) => f.lm && f.lmCorrected);
  if (fs.length < 5) return 1;
  const q = fs.map((f) => normShape(f.lm, f.W, f.H));
  const dl = fs.map((f, i) => { const c = normShape(f.lmCorrected, f.W, f.H); return q[i].map((v, j) => v - c[j]); });
  const w = fs.map((f) => f.quality || 1), sw = w.reduce((s, v) => s + v, 0);
  const m = q[0].length;
  let sdd = 0, sdq = 0, rss = 0, cnt = 0;
  for (let j = 0; j < m; j++) {
    let mq = 0, md = 0;
    for (let i = 0; i < fs.length; i++) { mq += w[i] * q[i][j]; md += w[i] * dl[i][j]; }
    mq /= sw; md /= sw;
    for (let i = 0; i < fs.length; i++) { const dd = dl[i][j] - md, qq = q[i][j] - mq; sdd += w[i] * dd * dd; sdq += w[i] * dd * qq; }
  }
  if (!(sdd > 0)) return 1;
  const k = sdq / sdd;
  for (let j = 0; j < m; j++) {
    let mq = 0, md = 0;
    for (let i = 0; i < fs.length; i++) { mq += w[i] * q[i][j]; md += w[i] * dl[i][j]; }
    mq /= sw; md /= sw;
    for (let i = 0; i < fs.length; i++) { rss += w[i] * (q[i][j] - mq - k * (dl[i][j] - md)) ** 2; cnt++; }
  }
  const v = (rss / Math.max(1, cnt - m - 1)) / sdd;
  const tau2 = 0.3 * 0.3;
  return (k / v + 1 / tau2) / (1 / v + 1 / tau2);
}

// 거리 스윕 → 왜곡 없는 값.
//   frames: [{ lm(랜드마크 478점), W, H, quality(0–1), pose? }] 또는 lm 없이 { irisPx, iodPx, values, corrected, quality }
//   항목마다 x = 홍채 px(1/거리에 비례), y = 측정값(measure 원값)으로 가중 최소제곱 직선을 맞춘다(slope·r2로 보고).
//   잔차가 큰 프레임 10%를 버리고 다시 맞춘다. r2가 minR2보다 낮거나 기울기 부호가 시뮬레이션 예상(expected[k])과 반대면
//   가장 먼 프레임들(farShare)의 역투영 보정(undistortLandmarks) 평균으로 대신한다("far"). 거리에 둔감한 항목은 역투영 보정값의 프레임 평균("mean").
//   x → 0 외삽값("sweep"): y를 역투영이 예측한 왜곡량 d(= 원값 − 보정값)에 맞춘 직선의 d → 0 절편.
//      d는 x에 거의 비례하므로(1/거리 곡률까지 담은 x) x → 0 외삽과 같은 뜻이다. 기울기 κ(깊이 배율)는 항목 데이터로 맞추되,
//      프레임 흔들림이 클수록 얼굴 전체 점으로 잰 κ(faceDepthScale) 쪽으로 당긴다. 항목 하나만으로 맞추면 흔들림 1%에서 오차가 3%까지 난다.
//   x 값: 프레임마다 잰 홍채 px는 테두리 흔들림이 커서(눈꼬리 사이 거리의 1% 흔들림 → 홍채 지름 약 6%) 스윕 전체의
//      '홍채 px ÷ 눈꼬리 px' 중앙값 × 프레임의 눈꼬리 px를 쓴다(크기는 홍채 px 그대로). opts.x = "iris"면 프레임별 홍채 px.
//   focal35: 역투영 보정에 쓰는 초점거리(35mm 환산). 영상에는 EXIF가 없어 기본 26mm로 가정한다(κ가 이 가정 오차도 흡수한다).
// 반환: { [항목]: { value, slope, r2, n, method: "sweep" | "far" | "mean" } } (sweep 항목에는 kappa)
export function extrapolateUndistorted(frames, opts = {}) {
  const { sensitive = SWEEP_SENSITIVE, expected = {}, minR2 = 0.15, trim = 0.1, farShare = 0.3, keys = FRONT_KEYS, x: xMode = "iris-iod", focal35 = ASSUMED_F35 } = opts;
  const prep = frames.filter(Boolean).map((f) => {
    if (!f.lm) return { ...f };
    const { irisPx, iodPx } = irisAndIod(f.lm, f.W, f.H, f.pose ? f.pose.yaw : 0);
    return { ...f, irisPx, iodPx, values: f.values || measure(f.lm, f.W, f.H).values };
  });
  const ok = prep.filter((f) => f.irisPx > 0 && f.values);
  const out = {};
  if (!ok.length) return out;
  let xOf = (f) => f.irisPx;
  if (xMode === "iris-iod" && ok.every((f) => f.iodPx > 0)) {
    const r = ok.map((f) => f.irisPx / f.iodPx).sort((a, b) => a - b);
    const k = r[Math.floor(r.length / 2)];
    xOf = (f) => f.iodPx * k;
  }
  for (const f of ok) {
    if (!f.lm) continue;
    const xp = xOf(f);
    const D = (focalPxOf(focal35, f.W, f.H) * IRIS_MM) / xp;
    f.lmCorrected = undistortLandmarks(f.lm, f.W, f.H, { distanceMm: D, irisMeanPx: xp });
    f.corrected = measure(f.lmCorrected, f.W, f.H).values;
    f.distanceMm = D;
  }
  const kappaFace = faceDepthScale(ok);
  const wq = (f) => f.quality || 1;
  const wMean = (fs, get) => fs.reduce((s, f) => s + wq(f) * get(f), 0) / fs.reduce((s, f) => s + wq(f), 0);
  const byFar = [...ok].sort((a, b) => xOf(a) - xOf(b));
  for (const k of keys) {
    const fs = ok.filter((f) => isFinite(f.values[k]));
    if (!fs.length) continue;
    const corr = (f) => (f.corrected && isFinite(f.corrected[k]) ? f.corrected[k] : f.values[k]);
    if (!sensitive.has(k)) {
      out[k] = { value: wMean(fs, corr), slope: null, r2: null, n: fs.length, method: "mean" };
      continue;
    }
    const fitOf = (arr) => fitLine(arr.map(xOf), arr.map((f) => f.values[k]), arr.map(wq));
    let use = fs;
    let fit = fitOf(use);
    const drop = Math.floor(use.length * trim);
    if (drop > 0 && use.length - drop >= 5) {
      const res = use.map((f) => Math.abs(f.values[k] - (fit.a + fit.b * xOf(f))));
      const gone = new Set(res.map((r, i) => [r, i]).sort((p, q) => q[0] - p[0]).slice(0, drop).map(([, i]) => i));
      use = use.filter((f, i) => !gone.has(i));
      fit = fitOf(use);
    }
    const sign = expected[k] === undefined ? 1 : Math.sign(expected[k]);
    if (!(use.length >= 8 && fit.r2 >= minR2 && (sign === 0 || fit.b * sign > 0))) {
      const far = byFar.filter((f) => isFinite(f.values[k])).slice(0, Math.max(3, Math.ceil(fs.length * farShare)));
      out[k] = { value: wMean(far, corr), slope: fit.b, r2: fit.r2, n: far.length, method: "far" };
      continue;
    }
    const ws = use.map(wq), ys = use.map((f) => f.values[k]), ds = use.map((f) => f.values[k] - corr(f));
    const sw = ws.reduce((s, v) => s + v, 0), nU = use.length;
    const my = ys.reduce((s, y, i) => s + ws[i] * y, 0) / sw, md = ds.reduce((s, d, i) => s + ws[i] * d, 0) / sw;
    let sdd = 0, sdy = 0;
    ds.forEach((d, i) => { sdd += ws[i] * (d - md) ** 2; sdy += ws[i] * (d - md) * (ys[i] - my); });
    let kap = kappaFace;
    if (sdd > 0) {
      const kFit = sdy / sdd;
      let rss = 0;
      ds.forEach((d, i) => { rss += ws[i] * (ys[i] - my - kFit * (d - md)) ** 2; });
      const v = Math.max(rss / Math.max(1, nU - 2) / sdd, 1e-12); // κ 추정 분산
      const tau2 = 0.07 * 0.07; // 부위마다 깊이 오차가 다를 수 있는 폭
      kap = (kFit / v + kappaFace / tau2) / (1 / v + 1 / tau2);
    }
    out[k] = { value: my - kap * md, slope: fit.b, r2: fit.r2, n: nU, method: "sweep", kappa: kap, kappaFace };
  }
  return out;
}

// 거리 스윕 결과 → combine()이 받는 사진 기록(정면 1장 상당).
//   frames: 스윕에 쓴 프레임 [{ lm, W, H, m, pose, expr, dist, quality }], est: extrapolateUndistorted 결과
//   opts: { rep: 대표 프레임(썸네일·기준점 표시용, 없으면 가장 먼 좋은 프레임), bindings, profile, canon }
// 신뢰도에는 스윕 품질(r2 평균, 프레임 수)을 넣는다: 사진 점수 = 프레임 품질 평균 × (0.85 + 0.15·min(1, n/40)) × (0.8 + 0.2·r2 평균)
export function sweepToPhoto(frames, est, opts = {}) {
  const fs = frames.filter((f) => f && f.lm);
  if (!fs.length || !est) return { ok: false, score: 0, slot: "front", block: new Set(), face: null, issues: [{ level: "error", text: "정면 프레임을 모으지 못했어요. 다시 찍어 주세요." }] };
  const iris = (f) => (f.dist && f.dist.irisMeanPx) || irisAndIod(f.lm, f.W, f.H).irisPx;
  const qMax = Math.max(...fs.map((f) => f.quality || 1));
  const rep = opts.rep || [...fs].filter((f) => (f.quality || 1) >= 0.7 * qMax).sort((a, b) => iris(a) - iris(b))[0];
  const W = rep.W, H = rep.H;
  const raw = rep.m || measure(rep.lm, W, H);
  const repDist = rep.dist || estimateDistance(rep.lm, W, H, null, rep.pose ? rep.pose.yaw : 0);
  const repC = repDist.distanceMm ? measure(undistortLandmarks(rep.lm, W, H, repDist), W, H) : raw;
  const values = { ...raw.values };
  const block = new Set();
  for (const k of FRONT_KEYS) {
    if (est[k] && isFinite(est[k].value)) values[k] = est[k].value;
    else block.add(k);
  }
  const sweepItems = Object.entries(est).filter(([, r]) => r.method === "sweep");
  const far = Object.entries(est).filter(([, r]) => r.method === "far").map(([k]) => k);
  const r2m = sweepItems.length ? sweepItems.reduce((s, [, r]) => s + r.r2, 0) / sweepItems.length : 0.5;
  const n = fs.length;
  const qMean = fs.reduce((s, f) => s + (f.quality || 1), 0) / n;
  let score = qMean * 100 * (0.85 + 0.15 * Math.min(1, n / 40)) * (0.8 + 0.2 * r2m);
  if (far.length) score *= 0.95;
  score = clamp(Math.round(score), 0, 100);
  const itemConf = Object.fromEntries(Object.entries(est).map(([k, r]) => [k, r.method === "sweep" ? 0.85 + 0.15 * clamp(r.r2, 0, 1) : r.method === "far" ? 0.8 : 1]));
  const dists = fs.map((f) => f.dist && f.dist.distanceMm).filter(Boolean);
  const rangeCm = dists.length ? [Math.round(Math.min(...dists) / 10), Math.round(Math.max(...dists) / 10)] : null;
  const irisR = fs.map(iris).filter(Boolean);
  const issues = [{ level: "info", text: `카메라 가이드로 정면 ${n}장을 찍어${rangeCm ? ` 약 ${rangeCm[0]}–${rangeCm[1]}cm 사이에서` : ""} 거리에 따라 달라지는 값을 걷어 냈어요.` }];
  const labels = opts.bindings ? Object.fromEntries(opts.bindings.items.map((i) => [i.id, i.label.replace(/\s*\(.*?\)/g, "")])) : {};
  if (far.length) issues.push({ level: "info", text: `${far.map((k) => labels[k] || k).join("·")}은 거리에 따른 변화가 고르지 않아 가장 멀리서 찍은 프레임들로 계산했어요.` });
  const sweep = { n, rangeCm, ratio: irisR.length ? Math.max(...irisR) / Math.min(...irisR) : null, r2: r2m, far, kappa: sweepItems.length ? sweepItems[0][1].kappaFace : null, items: est };
  const face = {
    lm: rep.lm, pose: rep.pose, expr: rep.expr, dist: repDist,
    m: { ...repC, values, extra: repC.extra, faceW: raw.faceW, rawPoints: raw.rawPoints, rawValues: raw.values, corrected: true, sweep },
  };
  const photo = { ok: true, score, issues, block, face, slot: "front", itemConf, sweep };
  if (opts.bindings && implausibleCount(values, opts.bindings.items, opts.profile || {}, opts.canon) >= 3) {
    return { ok: false, score: 0, slot: "front", block: new Set(), face: null, issues: [{ level: "error", text: "얼굴 비율이 사람과 많이 달라요. 얼굴이 가려지지 않게 다시 찍어 주세요." }] };
  }
  return photo;
}

// 옆모습 여러 프레임(analyzePhoto 결과, slot "side") → 한 장 상당. 옆모습 3D 항목은 프레임 평균, 나머지는 점수가 가장 높은 프레임.
export function mergeSideFrames(records) {
  const ok = records.filter((r) => r && r.ok);
  if (!ok.length) return records.find(Boolean) || null;
  const best = [...ok].sort((a, b) => b.score - a.score)[0];
  const values = { ...best.face.m.values };
  for (const k of DEPTH_KEYS) {
    const vs = ok.filter((r) => !r.block.has(k) && isFinite(r.face.m.values[k]));
    if (vs.length) values[k] = vs.reduce((s, r) => s + r.face.m.values[k] * r.score, 0) / vs.reduce((s, r) => s + r.score, 0);
  }
  const block = new Set([...best.block].filter((k) => !ok.some((r) => !r.block.has(k))));
  const score = Math.round(ok.reduce((s, r) => s + r.score, 0) / ok.length);
  const issues = [...best.issues];
  if (ok.length > 1) issues.unshift({ level: "info", text: `옆모습 ${ok.length}장을 평균했어요.` });
  return { ...best, score, block, issues, face: { ...best.face, m: { ...best.face.m, values } }, frames: ok.length };
}

// ---------- 카메라 가이드: 정면 자동 촬영 ----------
// 조건을 1초 지킨 동안 모은 정면 프레임들 → combine()이 받는 사진 기록(정면 1장 상당).
//   frames: [{ lm, W, H, m, pose, expr, dist, quality }] (dist는 영상 초점거리로 잰 거리), opts: { rep: 대표 프레임, focal35, zoom, bindings, profile, canon, sensitive, stats }
// 영상에는 EXIF가 없지만 화면 확대 배율과 1배 26mm 가정으로 초점거리를 안다. 그래서 프레임마다 홍채로 잰 거리로 원근 보정을 하고,
// 항목마다 프레임 중앙값을 쓴다. 40cm(찍어주기 60cm) 넘게 떨어져 찍게 안내하므로 보정 폭 자체가 작다.
export function burstToPhoto(frames, opts = {}) {
  const fs = frames.filter((f) => f && f.lm);
  const fail = (text) => ({ ok: false, score: 0, slot: "front", block: new Set(), face: null, issues: [{ level: "error", text }] });
  if (!fs.length) return fail("정면 사진을 찍지 못했어요. 다시 찍어 주세요.");
  const rep = opts.rep && opts.rep.lm ? opts.rep : [...fs].sort((a, b) => (b.quality || 0) - (a.quality || 0))[0];
  const W = rep.W, H = rep.H;
  const video = (f) => ({ ...(f.dist || estimateDistance(f.lm, f.W, f.H, { focal35: opts.focal35 || ASSUMED_F35 }, f.pose ? f.pose.yaw : 0)), source: "video" });
  const repDist = { ...video(rep), plausible: true };
  // 사진 점수·뺄 항목·안내는 대표 프레임으로 정한다(사진 올리기와 같은 규칙)
  const q = photoQuality({ faces: [{ ...rep, dist: repDist }], imageW: W, imageH: H, stats: opts.stats || null, slot: "front", sensitive: opts.sensitive, labels: {} });
  if (!q.ok) return { ...q, slot: "front" };
  const corrected = fs.map((f) => {
    const d = video(f);
    const raw = f.m || measure(f.lm, f.W, f.H);
    if (!d.distanceMm || d.distanceMm < 150 || d.distanceMm > 3000) return { raw, values: raw.values, d };
    return { raw, values: measure(undistortLandmarks(f.lm, f.W, f.H, d), f.W, f.H).values, d };
  });
  const med = (xs) => { const a = xs.filter(isFinite).sort((x, y) => x - y); if (!a.length) return NaN; const k = (a.length - 1) / 2; return (a[Math.floor(k)] + a[Math.ceil(k)]) / 2; };
  const raw = rep.m || measure(rep.lm, W, H);
  const repC = measure(undistortLandmarks(rep.lm, W, H, repDist), W, H);
  const values = { ...raw.values };
  for (const k of FRONT_KEYS) values[k] = med(corrected.map((c) => c.values[k]));
  const rawValues = { ...raw.values };
  for (const k of FRONT_KEYS) rawValues[k] = med(corrected.map((c) => c.raw.values[k]));
  const cms = corrected.map((c) => c.d.distanceMm).filter(Boolean).map((v) => v / 10);
  const distanceCm = cms.length ? Math.round(med(cms)) : null;
  const n = fs.length;
  const qMean = fs.reduce((s, f) => s + (f.quality || 1), 0) / n;
  const score = clamp(Math.round(q.score * (0.7 + 0.3 * qMean) * (0.9 + 0.1 * Math.min(1, n / 10))), 0, 100);
  const issues = [{ level: "info", text: `카메라 가이드로 정면 ${n}장을 찍어${distanceCm ? ` 약 ${distanceCm}cm에서` : ""} 원근 보정한 뒤 항목마다 가운데 값을 썼어요.` },
    ...q.issues.filter((i) => !/원근 보정|EXIF/.test(i.text))];
  const burst = { n, distanceCm, focal35: opts.focal35 || ASSUMED_F35, zoom: opts.zoom || 1 };
  const face = {
    lm: rep.lm, pose: rep.pose, expr: rep.expr, dist: repDist,
    m: { ...repC, values, extra: repC.extra, faceW: raw.faceW, rawPoints: raw.rawPoints, rawValues, corrected: true, burst },
  };
  if (opts.bindings && implausibleCount(values, opts.bindings.items, opts.profile || {}, opts.canon) >= 3) {
    return fail("얼굴 비율이 사람과 많이 달라요. 얼굴이 가려지지 않게 다시 찍어 주세요.");
  }
  return { ok: true, score, issues, block: q.block, face, slot: "front", burst };
}

// ---------- 카메라 가이드: 굴곡 측정 (Face ID처럼 고개를 돌려 고리 채우기) ----------
// 일반 카메라 영상에서 MediaPipe가 추정한 점별 깊이로 잰다. 깊이 센서가 아니라 추정값이라 오차가 크고 표준 모형 쪽으로 끌리는 경향이 있다.
// 그래서 지금은 기록만 하고 판독 점수(combine)에는 넣지 않는다. 영상·프레임은 남기지 않고 프레임마다 숫자 5개만 남긴다.
export const CURVE_ITEMS = [
  { id: "nasalRoot", label: "콧뿌리 높이", desc: "눈 안쪽보다 콧뿌리가 앞으로 나온 정도" },
  { id: "noseProjection", label: "코 높이", desc: "콧볼보다 코끝이 앞으로 나온 정도" },
  { id: "cheekProjection", label: "광대 돌출", desc: "얼굴 옆선보다 광대가 앞으로 나온 정도" },
  { id: "chinProjection", label: "턱끝 돌출", desc: "아랫입술보다 턱끝이 앞으로 나온 정도" },
  { id: "faceDepth", label: "얼굴 입체감", desc: "얼굴 옆선에서 코끝까지의 깊이 ÷ 얼굴 폭" },
];
const CHEEK = { R: 116, L: 345 }; // 광대뼈 부근 기준점(잠정)

// 얼굴 좌표계(눈꼬리→눈꼬리 = x, 이마→턱 = y)에서 잰 굴곡 5가지. 고개를 돌려도 같은 얼굴이면 같은 값이 나오도록 얼굴 기준으로 잰다.
export function curvatureOf(lm, W, H) {
  const p3 = lm.map((p) => [p.x * W, p.y * H, (p.z || 0) * W]);
  const ex = norm(sub(p3[P.eyeOutL], p3[P.eyeOutR]));
  const down = sub(p3[P.chin], p3[P.foreheadTop]);
  const ey = norm(sub(down, scale(ex, dot(down, ex))));
  const ez = cross(ex, ey);
  const o = p3[P.nasion];
  const f = (i) => -dot(sub(p3[i], o), ez);
  const along = (i) => dot(sub(p3[i], o), ex);
  const faceW3 = Math.abs(along(P.faceL) - along(P.faceR)) || 1;
  const d = depthMetrics(p3);
  const edge = mean(f(P.faceR), f(P.faceL));
  return {
    nasalRoot: d.nasalRoot, noseProjection: d.noseProjection, chinProjection: d.chinProjection,
    cheekProjection: (mean(f(CHEEK.R), f(CHEEK.L)) - edge) / faceW3,
    faceDepth: (f(P.noseTip) - edge) / faceW3,
  };
}

// 표준 얼굴 모형의 굴곡(비교 기준). 한국인 평균이 아니라 MediaPipe 모형이다.
export function canonicalCurvature(vertices) {
  const lm = vertices.map(([x, y, z]) => ({ x: (x + 12) / 24, y: (-y + 12) / 24, z: -z / 24 }));
  return curvatureOf(lm, 1000, 1000);
}

// 고개 방향 → 고리 칸 번호(영상 좌표 기준 각도. 0번 = 코가 영상 오른쪽, 시계 방향). 범위 밖이면 -1
export function ringSector(dir, sectors = LIVE.ring.sectors) {
  if (!dir || dir.mag < LIVE.ring.min || dir.mag > LIVE.ring.max) return -1;
  const a = (dir.angle + 2 * Math.PI) % (2 * Math.PI);
  return Math.floor(a / ((2 * Math.PI) / sectors)) % sectors;
}

// 칸 번호 → 찍히는 사람 기준 방향 말(예: "왼쪽 위")
export function sectorWord(i, sectors = LIVE.ring.sectors) {
  const a = ((i + 0.5) * 360) / sectors; // 영상 좌표 각도(°), 0 = 영상 오른쪽, 90 = 아래
  const words = ["왼쪽", "왼쪽 아래", "아래", "오른쪽 아래", "오른쪽", "오른쪽 위", "위", "왼쪽 위"];
  return words[Math.round(a / 45) % 8];
}

// 고리를 돌며 모은 굴곡 표본 → 기록. samples: [{ values: curvatureOf 결과, sector, quality }], canonRef: canonicalCurvature 결과
// 항목마다 표본 중앙값, 흔들림(사분위 범위 ÷ |중앙값|), 표준 모형 대비 배율. 점수에는 넣지 않는다(recordOnly).
export function summarizeCurvature(samples, { sectors = LIVE.ring.sectors, filled = null, canonRef = null } = {}) {
  const ok = samples.filter((s) => s && s.values);
  const covered = filled ? filled.filter(Boolean).length : new Set(ok.map((s) => s.sector)).size;
  const q = (a, p) => { const k = (a.length - 1) * p; return a[Math.floor(k)] + (a[Math.ceil(k)] - a[Math.floor(k)]) * (k - Math.floor(k)); };
  const items = CURVE_ITEMS.map(({ id, label, desc }) => {
    const a = ok.map((s) => s.values[id]).filter(isFinite).sort((x, y) => x - y);
    if (!a.length) return { id, label, desc, value: null, n: 0 };
    const value = q(a, 0.5);
    const spread = a.length >= 4 ? (q(a, 0.75) - q(a, 0.25)) / (Math.abs(value) || 1) : null;
    const ref = canonRef && isFinite(canonRef[id]) && Math.abs(canonRef[id]) > 1e-6 ? canonRef[id] : null;
    return { id, label, desc, value, n: a.length, spread, ratio: ref ? value / ref : null };
  });
  return { recordOnly: true, frames: ok.length, covered, sectors, coverage: covered / sectors, items, source: "일반 카메라 영상의 깊이 추정(MediaPipe)" };
}
