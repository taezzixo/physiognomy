// 관상도감 MVP 계산 엔진: 얼굴 기준점 → 측정값 → 분류 → 규칙 연결 → 개운 처방.
// 화면 코드와 분리된 순수 함수만 둔다 (node로도 검사할 수 있다).

// MediaPipe Face Landmarker 478점 중 쓰는 기준점 (보고서 표 A4-1의 인덱스)
export const P = {
  foreheadTop: 10, glabella: 9, nasion: 168, noseTip: 1, subnasale: 2, chin: 152,
  faceR: 234, faceL: 454, foreheadR: 54, foreheadL: 284,
  eyeOutR: 33, eyeInR: 133, eyeOutL: 263, eyeInL: 362,
  lidUpR: 159, lidLoR: 145, lidUpL: 386, lidLoL: 374,
  browOutR: 70, browInR: 107, browOutL: 300, browInL: 336,
  alarR: 129, alarL: 358, jawR: 172, jawL: 397,
  mouthR: 61, mouthL: 291, lipTop: 0, lipUpIn: 13, lipLoIn: 14,
};

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const deg = (r) => (r * 180) / Math.PI;
const mean = (a, b) => (a + b) / 2;

// 정규화 좌표 → 픽셀 좌표로 바꾼 뒤, 두 눈을 잇는 선이 수평이 되도록 돌린다.
export function toPoints(landmarks, width, height) {
  const raw = landmarks.map((p) => [p.x * width, p.y * height]);
  const r = raw[P.eyeOutR], l = raw[P.eyeOutL];
  const roll = Math.atan2(l[1] - r[1], l[0] - r[0]);
  const cx = mean(r[0], l[0]), cy = mean(r[1], l[1]);
  const c = Math.cos(-roll), s = Math.sin(-roll);
  const pts = raw.map(([x, y]) => [cx + (x - cx) * c - (y - cy) * s, cy + (x - cx) * s + (y - cy) * c]);
  return { raw, pts, rollDeg: deg(roll) };
}

export function blendScores(blendshapes) {
  const out = {};
  for (const c of blendshapes || []) out[c.categoryName] = c.score;
  return out;
}

export function measure(landmarks, width, height, blendshapes = []) {
  const { pts, raw, rollDeg } = toPoints(landmarks, width, height);
  const g = (k) => pts[P[k]];
  const faceW = dist(g("faceR"), g("faceL"));
  const eyeWR = dist(g("eyeOutR"), g("eyeInR"));
  const eyeWL = dist(g("eyeOutL"), g("eyeInL"));

  const U = g("glabella")[1] - g("foreheadTop")[1];
  const M = g("subnasale")[1] - g("glabella")[1];
  const L = g("chin")[1] - g("subnasale")[1];
  const T = U + M + L;

  // 눈썹 끝 처짐: 바깥 끝이 안쪽 시작보다 아래면 +각도
  const droop = (outer, inner) => deg(Math.atan2(g(outer)[1] - g(inner)[1], Math.abs(g(outer)[0] - g(inner)[0])));
  // 눈꼬리 기울기: 바깥 눈꼬리가 안쪽보다 위면 +각도
  const tilt = (outer, inner) => deg(Math.atan2(g(inner)[1] - g(outer)[1], Math.abs(g(outer)[0] - g(inner)[0])));
  const lipMidY = mean(g("lipUpIn")[1], g("lipLoIn")[1]);
  const cornerY = mean(g("mouthR")[1], g("mouthL")[1]);
  const mouthW = dist(g("mouthR"), g("mouthL"));

  const values = {
    thirds: { upper: (U / T) * 100, middle: (M / T) * 100, lower: (L / T) * 100, ml: M / (M + L) },
    faceIndex: dist(g("nasion"), g("chin")) / faceW,
    forehead: dist(g("foreheadR"), g("foreheadL")) / faceW,
    intercanthal: dist(g("eyeInR"), g("eyeInL")) / mean(eyeWR, eyeWL),
    browLength: mean(dist(g("browOutR"), g("browInR")) / eyeWR, dist(g("browOutL"), g("browInL")) / eyeWL),
    browDroop: mean(droop("browOutR", "browInR"), droop("browOutL", "browInL")),
    eyeAspect: mean(dist(g("lidUpR"), g("lidLoR")) / eyeWR, dist(g("lidUpL"), g("lidLoL")) / eyeWL),
    canthalTilt: mean(tilt("eyeOutR", "eyeInR"), tilt("eyeOutL", "eyeInL")),
    eyeAsym: (Math.abs(eyeWR - eyeWL) / Math.max(eyeWR, eyeWL)) * 100,
    noseWidth: dist(g("alarR"), g("alarL")) / faceW,
    jaw: dist(g("jawR"), g("jawL")) / faceW,
    mouthWidth: mouthW / faceW,
    mouthCorner: deg(Math.atan2(lipMidY - cornerY, mouthW / 2)),
    philtrum: dist(g("subnasale"), g("lipTop")) / dist(g("subnasale"), g("chin")),
  };

  const b = blendScores(blendshapes);
  const yaw = (dist(g("noseTip"), g("faceR")) - dist(g("noseTip"), g("faceL"))) / faceW;
  const quality = {
    rollDeg,
    yawIndex: yaw,
    faceWidthFrac: faceW / width,
    smile: Math.max(b.mouthSmileLeft || 0, b.mouthSmileRight || 0),
    jawOpen: b.jawOpen || 0,
    browDown: Math.max(b.browDownLeft || 0, b.browDownRight || 0),
    blink: Math.max(b.eyeBlinkLeft || 0, b.eyeBlinkRight || 0),
  };
  return { values, quality, points: pts, rawPoints: raw };
}

// 촬영 품질 점검: 어떤 측정을 믿을 수 없는지 알려준다.
export function qualityChecks(q) {
  const issues = [];
  const block = new Set();
  if (Math.abs(q.yawIndex) > 0.12) {
    issues.push({ level: "warn", text: "얼굴이 옆으로 돌아가 있어요. 정면을 보고 찍으면 좌우 비교가 정확해져요." });
    ["eyeAsym", "noseWidth", "jaw"].forEach((k) => block.add(k));
  }
  if (Math.abs(q.rollDeg) > 8) issues.push({ level: "info", text: "고개가 기울어 있어 자동으로 바로 세워 계산했어요." });
  if (q.faceWidthFrac > 0.55) {
    issues.push({ level: "warn", text: "카메라가 너무 가까워요. 가까운 셀카는 코가 크게 찍혀 코 측정은 뺐어요." });
    block.add("noseWidth");
  }
  if (q.smile > 0.35 || q.jawOpen > 0.15) {
    issues.push({ level: "warn", text: "웃거나 입을 벌린 사진이라 입꼬리·입 너비 측정은 뺐어요. 무표정으로 입을 다물면 정확해져요." });
    ["mouthCorner", "mouthWidth"].forEach((k) => block.add(k));
  }
  if (q.browDown > 0.35) {
    issues.push({ level: "warn", text: "미간을 찡그린 사진이라 미간·눈썹 측정은 뺐어요." });
    ["intercanthal", "browDroop"].forEach((k) => block.add(k));
  }
  if (q.blink > 0.5) {
    issues.push({ level: "warn", text: "눈을 감은 사진이라 눈 측정은 뺐어요." });
    ["eyeAspect", "eyeAsym"].forEach((k) => block.add(k));
  }
  return { issues, block };
}

function band3(v, [lo, hi]) {
  return v < lo ? "low" : v > hi ? "high" : "mid";
}

// 표준 얼굴 모형(정점 468개, y가 위쪽인 3D 좌표)을 정면에서 본 측정값. 앱의 '평균 얼굴' 기준점이 된다.
export function canonicalValues(vertices) {
  const lm = vertices.map(([x, y]) => ({ x: (x + 12) / 24, y: (-y + 12) / 24 }));
  return measure(lm, 1000, 1000, []).values;
}

const mid = ([lo, hi]) => (lo + hi) / 2;
const metricValue = (values, item) => (item.kind === "thirds" ? values.thirds.ml : values[item.id]);

// 보정: MediaPipe 기준점은 인체계측 기준점(mm)과 위치가 달라 비율이 체계적으로 어긋난다.
//   scale    — 표준 얼굴 모형 값이 기준 범위의 가운데가 되도록 배율을 곱한다
//   delta    — 표준 얼굴 모형 값과의 차이(각도)로 본다
//   relative — 표준 얼굴 모형 값 대비 배율로 본다 (1.0 = 모형과 같음)
function calibrate(v, item, range, canon) {
  const c = canon ? metricValue(canon, item) : undefined;
  const method = item.calib;
  if (!method || c === undefined || !isFinite(c)) return v;
  if (method === "scale" && range) return v * (mid(range) / c);
  if (method === "delta") return v - c;
  if (method === "relative") return v / c;
  return v;
}

function pickRange(item, profile, row) {
  const sex = profile.sex === "M" ? "M" : "F";
  if (item.ranges) {
    if (item.ranges[sex]) return item.ranges[sex];
    row.refNote = "남성 기준치 미확보 — 여성 기준 참고";
    return item.ranges.F;
  }
  if (item.ranges_by_age) {
    if (!item.ranges_by_age[sex]) row.refNote = "남성 기준치 미확보 — 여성 기준 참고";
    const t = item.ranges_by_age[sex] || item.ranges_by_age.F;
    return t[profile.age] || t["20-39"];
  }
  return null;
}

// 측정값을 bindings.json 기준으로 분류하고, 연결된 규칙을 찾는다.
export function classify(values, bindings, profile, block = new Set(), canon = null) {
  const out = [];
  for (const item of bindings.items) {
    const raw = metricValue(values, item);
    const row = { id: item.id, item, value: raw, raw, blocked: block.has(item.id), category: null, word: "", range: null, refNote: "", match: null };
    if (row.blocked || raw === undefined) { out.push(row); continue; }

    const range = pickRange(item, profile, row);
    const v = calibrate(raw, item, range, canon);
    row.value = v;

    if (range) {
      row.range = range;
      row.category = band3(v, range);
    } else if (item.threshold !== undefined) {
      row.range = [item.threshold, item.threshold];
      row.category = v >= item.threshold ? "high" : "low";
    } else if (item.band) {
      row.range = item.band;
      row.category = band3(v, item.band);
    } else {
      row.category = "reference";
    }
    row.word = item.words ? item.words[row.category] || "" : "참고값";

    if (item.kind === "thirds") {
      row.parts = values.thirds;
      row.category = row.category === "mid" ? "balanced" : "unbalanced";
    }
    if (item.id === "eyeAspect") {
      const level = values.canthalTilt >= 0;
      if (row.category !== "high" && level) row.category = "long_and_level";
      row.word += level ? ", 눈꼬리 수평 이상" : ", 눈꼬리가 내려간 편";
    }
    row.match = (item.bind || {})[row.category] || null;
    out.push(row);
  }
  return out;
}

// 규칙 연결 결과에서 강점·다른 관점·보완점을 고르고, 개운 처방 3개를 매긴다.
export function interpret(rows, rulesById, remediesById, bindings, goal) {
  const seen = new Set();
  const strengths = [], perspectives = [], improves = [];
  for (const row of rows) {
    if (!row.match) continue;
    const rule = rulesById[row.match.rule];
    if (!rule) continue;
    const key = `${row.match.role}:${rule.rule_id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const entry = { rule, row };
    if (row.match.role === "strength") strengths.push(entry);
    else if (row.match.role === "perspective") perspectives.push(entry);
    else improves.push(entry);
  }
  strengths.sort((a, b) => b.rule.trust_score - a.rule.trust_score);

  const score = {};
  const reasons = {};
  const add = (id, pts, why) => {
    if (!remediesById[id]) return;
    score[id] = (score[id] || 0) + pts;
    (reasons[id] = reasons[id] || []).push(why);
  };
  improves.forEach(({ rule, row }) => rule.remedy_ids.forEach((id) => add(id, 3, `보완: ${row.item.label} — ${row.word}`)));
  perspectives.forEach(({ rule, row }) => rule.remedy_ids.forEach((id) => add(id, 2, `다른 관점: ${row.item.label} — ${row.word}`)));
  strengths.slice(0, 3).forEach(({ rule, row }) => rule.remedy_ids.forEach((id) => add(id, 1, `강점 살리기: ${row.item.label} — ${row.word}`)));
  const g = bindings.goals[goal];
  if (g) g.remedies.forEach((id) => add(id, 2, `목표: ${g.label}`));
  bindings.immediate.forEach((id) => { if (score[id]) score[id] += 1; });

  const prescriptions = Object.keys(score)
    .sort((a, b) => score[b] - score[a] || a.localeCompare(b))
    .slice(0, 3)
    .map((id) => ({ remedy: remediesById[id], score: score[id], reasons: reasons[id], immediate: bindings.immediate.includes(id) }));
  return { strengths: strengths.slice(0, 3), moreStrengths: strengths.slice(3), perspectives, improves, prescriptions };
}
