import { analyzePhoto, combine, interpret, applySexScope, canonicalValues, distanceSensitiveItems, distanceSensitivity, setPitchBaseline, P, normBoxes, unmapResult, stabilize, canonicalCurvature } from "./engine.js";
import { readExif } from "./exif.js";
import { CaptureSession, inAppBrowser } from "./capture.js";

const $ = (s, el = document) => el.querySelector(s);
const PART = { FACE: "얼굴형", FORE: "이마·미간", BROW: "눈썹", EYE: "눈", NOSE: "코", CHEEK: "광대", MOUTH: "입", CHIN: "턱", EAR: "귀", MOLE: "점", BODY: "목소리·몸", QI: "기색" };
const STATUS_BADGE = { "표준": ["원전 일치", ""], "학파별 해석": ["학파별 해석", "alt"], "현대 해석": ["현대 해석", "alt"] };
const ICON = {
  front: '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2"><ellipse cx="24" cy="24" rx="13" ry="17"/><circle cx="19" cy="21" r="1.6" fill="currentColor"/><circle cx="29" cy="21" r="1.6" fill="currentColor"/><path d="M24 24v5h-2M20 33q4 2 8 0"/></svg>',
  side: '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2"><ellipse cx="25" cy="24" rx="12" ry="17"/><circle cx="21" cy="21" r="1.6" fill="currentColor"/><path d="M14 23l-3 5 3 1M17 33q3 1.5 6 0M34 21q3 3 0 6"/></svg>',
};
const SLOTS = [
  { key: "f1", slot: "front", name: "정면 (필수)", guide: "카메라를 똑바로 보고 무표정으로", required: true },
  { key: "f2", slot: "front", name: "정면 한 장 더", guide: "다른 때·다른 조명의 정면. 측정이 같은지 확인해요" },
  { key: "s1", slot: "side", name: "옆모습 45°", guide: "고개를 45° 돌려 한쪽 귀가 보이게" },
  { key: "s2", slot: "side", name: "반대쪽 45°", guide: "반대 방향으로 45° 돌려서" },
];

// 촬영 가이드: 고른 방식은 분석에 쓰지 않고 안내 문구만 바꾼다(실제 판단은 EXIF와 거리로 한다).
const SHOOT_GUIDE = {
  self: "폰을 거치대에 두고 1m 떨어져 타이머로. 어렵다면 팔을 쭉 뻗고 뷰티 모드는 꺼 주세요",
  other: "1~1.5m 떨어져 후면 카메라 2~3배 줌, 카메라는 눈높이로",
};

const state = { data: null, landmarker: null, slots: SLOTS.map((s) => ({ ...s })), last: null };

// ---------- 데이터·모델 ----------
async function loadData() {
  const get = (p) => fetch(p).then((r) => { if (!r.ok) throw new Error(p); return r.json(); });
  const [rules, remedies, bindings, manifest, canonical] = await Promise.all([
    get("./data/rules.json"), get("./data/remedies.json"), get("./data/bindings.json"), get("./data/manifest.json"),
    get("./config/canonical_face.json"),
  ]);
  setPitchBaseline(canonical.vertices);
  return {
    rules, bindings, manifest, canon: canonicalValues(canonical.vertices),
    // 굴곡 측정(기록만)의 비교 기준: 표준 얼굴 모형의 굴곡
    canonCurve: canonicalCurvature(canonical.vertices),
    // 표준 얼굴을 30cm에서 찍었을 때 오차가 큰 항목(시뮬레이션으로 정함, tests/undistort.test.mjs와 같은 계산)
    sensitive: distanceSensitiveItems(canonical.vertices, bindings.items),
    // 카메라 가이드 촬영: 항목마다 가까울수록 커지는지 작아지는지(거리 스윕 직선 기울기의 예상 부호)
    sensExpected: distanceSensitivity(canonical.vertices, 300),
    rulesById: Object.fromEntries(rules.map((r) => [r.rule_id, r])),
    remediesById: Object.fromEntries(remedies.filter((r) => r.active !== false).map((r) => [r.remedy_id, r])),
  };
}

async function loadLandmarker() {
  const { FilesetResolver, FaceLandmarker } = await import("./vendor/mediapipe/vision_bundle.mjs");
  const fileset = await FilesetResolver.forVisionTasks("./vendor/mediapipe/wasm");
  return FaceLandmarker.createFromOptions(fileset, {
    baseOptions: { modelAssetPath: "./models/face_landmarker.task", delegate: "CPU" },
    runningMode: "IMAGE",
    numFaces: 2,
    minFaceDetectionConfidence: 0.6,
    minFacePresenceConfidence: 0.6,
    outputFaceBlendshapes: true,
    outputFacialTransformationMatrixes: true,
  });
}

function setStatus(text, err = false) {
  const s = $("#status");
  s.textContent = text;
  s.classList.toggle("err", err);
}

const profile = () => {
  const v = (n) => document.querySelector(`input[name=${n}]:checked`).value;
  return { sex: v("sex"), age: v("age"), goal: v("goal") };
};

// ---------- 사진 ----------
// 큰 사진은 긴 변 1280px로 줄여 분석한다 (속도·메모리).
function toCanvas(img) {
  const k = Math.min(1, 1280 / Math.max(img.naturalWidth, img.naturalHeight));
  const c = document.createElement("canvas");
  c.width = Math.round(img.naturalWidth * k);
  c.height = Math.round(img.naturalHeight * k);
  c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
  return c;
}

// 얼굴 영역의 선명도(라플라시안 분산)·밝기·노출 뭉개짐 비율
function imageStats(canvas, lm) {
  if (!lm) return null;
  const xs = lm.map((p) => p.x * canvas.width), ys = lm.map((p) => p.y * canvas.height);
  const x0 = Math.max(0, Math.min(...xs)), x1 = Math.min(canvas.width, Math.max(...xs));
  const y0 = Math.max(0, Math.min(...ys)), y1 = Math.min(canvas.height, Math.max(...ys));
  const w = 160, h = Math.max(8, Math.round(((y1 - y0) / Math.max(1, x1 - x0)) * w));
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(canvas, x0, y0, Math.max(1, x1 - x0), Math.max(1, y1 - y0), 0, 0, w, h);
  const d = ctx.getImageData(0, 0, w, h).data;
  const g = new Float32Array(w * h);
  let sum = 0, clip = 0;
  for (let i = 0; i < w * h; i++) {
    const v = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
    g[i] = v; sum += v;
    if (v < 12 || v > 245) clip++;
  }
  let ls = 0, ls2 = 0, n = 0;
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    const L = g[i - 1] + g[i + 1] + g[i - w] + g[i + w] - 4 * g[i];
    ls += L; ls2 += L * L; n++;
  }
  const lm_ = ls / n;
  return { brightness: sum / (w * h), clipped: clip / (w * h), sharpness: ls2 / n - lm_ * lm_ };
}

function analyzeSlot(s) {
  if (!s.res) return;
  const { data } = state;
  const biggest = (s.res.faceLandmarks || []).slice().sort((a, b) => spread(b) - spread(a))[0];
  s.stats = s.stats || imageStats(s.canvas, biggest);
  const read = (res) => analyzePhoto(res, s.canvas.width, s.canvas.height, s.stats, s.slot, data.bindings, profile(), data.canon,
    { exif: s.exif, sensitive: data.sensitive });
  const base = read(s.res);
  // 정면 사진은 틀 3장으로 다시 읽은 값의 평균을 쓴다 (판독 안정화, engine.js 참고)
  s.photo = s.normRes && s.normRes.length ? stabilize(base, s.normRes.map(read)) : base;
}

// 얼굴 크기 기준 틀 3가지로 다시 잘라 기준점을 다시 찾고, 원래 사진 좌표로 되돌려 둔다.
// 틀이 사진 밖으로 나가면 회색으로 채운다. 실패하면 빈 목록(원래 사진 값만 씀).
function normReads(s) {
  const lm = (s.res.faceLandmarks || []).slice().sort((a, b) => spread(b) - spread(a))[0];
  if (!lm) return [];
  const W = s.canvas.width, H = s.canvas.height;
  const out = [];
  for (const box of normBoxes(lm, W, H)) {
    try {
      const c = document.createElement("canvas");
      c.width = box.outW; c.height = box.outH;
      const ctx = c.getContext("2d");
      ctx.fillStyle = "rgb(128,128,128)";
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.drawImage(s.canvas, box.x0, box.y0, box.w, box.h, 0, 0, box.outW, box.outH);
      const res = state.landmarker.detect(c);
      if (res && res.faceLandmarks && res.faceLandmarks.length) out.push(unmapResult(res, box, W, H));
    } catch (err) { console.warn("틀 다시 읽기 실패", err); }
  }
  return out;
}
const spread = (lm) => Math.max(...lm.map((p) => p.x)) - Math.min(...lm.map((p) => p.x));

async function onFile(s, file) {
  if (!file) return;
  delete s.fromCamera;
  if (s.key === "f1") state.curvature = null; // 카메라로 잰 굴곡은 카메라로 찍은 정면과 함께만 보여 준다
  if (!state.landmarker) { setStatus("얼굴 인식 모델을 아직 불러오는 중이에요. 잠시 뒤 다시 넣어 주세요.", true); return; }
  const exif = await readExif(file); // 축소 전 원본 파일에서 초점거리·렌즈 이름을 읽는다
  const url = URL.createObjectURL(file);
  const img = new Image();
  try {
    img.src = url;
    await img.decode();
  } catch {
    s.photo = { ok: false, issues: [{ level: "error", text: "이 파일은 열 수 없어요. JPG나 PNG 사진을 넣어 주세요." }] };
    renderSlot(s);
    return;
  }
  if (s.url) URL.revokeObjectURL(s.url);
  Object.assign(s, { url, img, exif, canvas: toCanvas(img), stats: null, res: null, normRes: null, photo: null });
  renderSlot(s, true);
  await new Promise((r) => setTimeout(r, 20));
  try {
    s.res = state.landmarker.detect(s.canvas);
  } catch (err) {
    console.error(err);
    s.photo = { ok: false, issues: [{ level: "error", text: "분석 중 문제가 생겼어요. 다른 사진으로 해 볼까요?" }] };
    renderSlot(s);
    return;
  }
  analyzeSlot(s);
  if (s.slot === "front" && s.photo && s.photo.ok) {
    s.normRes = normReads(s);
    analyzeSlot(s);
  }
  renderSlot(s);
  run(true);
}

function removeSlot(s) {
  if (s.url) URL.revokeObjectURL(s.url);
  ["url", "img", "exif", "canvas", "stats", "res", "normRes", "photo", "fromCamera"].forEach((k) => delete s[k]);
  if (s.key === "f1") state.curvature = null;
  renderSlot(s);
  run(false);
}

// 카메라로 찍기: 전면/후면 카메라와 안내 문구의 말투만 바뀐다
const CAM_GUIDE = {
  self: "전면 카메라로 혼자 찍어요. 팔을 쭉 펴서 화면과 음성 안내대로 맞추면 정면이 저절로 찍히고, 이어서 고개를 천천히 돌려 굴곡을 재요",
  other: "후면 카메라로 다른 분이 찍어 줘요. 한 걸음 물러나 2배로 확대해 찍으면 얼굴이 덜 왜곡돼요. 안내는 찍는 분에게 하는 말로 나와요",
};
function setShootGuide() {
  const v = document.querySelector("input[name=shoot]:checked").value;
  const cam = document.querySelector("input[name=mode]:checked").value === "camera";
  $("#shoot-guide").textContent = (cam ? CAM_GUIDE : SHOOT_GUIDE)[v];
}

function buildSlots() {
  const wrap = $("#slots");
  state.slots.forEach((s) => {
    const el = $("#tpl-slot").content.firstElementChild.cloneNode(true);
    s.el = el;
    if (s.required) el.classList.add("required");
    $(".slot-icon", el).innerHTML = ICON[s.slot];
    $(".slot-name", el).textContent = s.name;
    $(".slot-guide", el).textContent = s.guide;
    const input = $("input", el);
    input.addEventListener("change", (e) => { onFile(s, e.target.files[0]); e.target.value = ""; });
    $(".change", el).addEventListener("click", () => input.click());
    $(".remove", el).addEventListener("click", () => removeSlot(s));
    wrap.append(el);
  });
}

function renderSlot(s, busy = false) {
  const el = s.el;
  const thumb = $(".slot-thumb", el);
  thumb.hidden = !s.url;
  if (s.url) thumb.src = s.url;
  el.classList.toggle("filled", !!s.url);
  $(".slot-btns", el).hidden = !s.url;
  const st = $(".slot-state", el);
  st.replaceChildren();
  if (busy) { st.textContent = "분석 중…"; return; }
  if (!s.photo) return;
  if (!s.photo.ok) {
    const p = document.createElement("span");
    p.className = "err";
    p.textContent = s.photo.issues[0].text;
    st.append(p);
    return;
  }
  const b = document.createElement("span");
  b.className = "score" + (s.photo.score < 60 ? " bad" : s.photo.score < 80 ? " mid" : "");
  b.textContent = `사진 점수 ${s.photo.score}`;
  st.append(b);
  if (s.photo.issues.length) {
    const ul = document.createElement("ul");
    s.photo.issues.forEach((i) => { const li = document.createElement("li"); li.textContent = i.text; ul.append(li); });
    st.append(ul);
  }
}

// 같은 사진을 두 칸에 넣으면 '반복 확인'이 부풀려지므로 뒤 칸을 뺀다.
function markDuplicates() {
  const ok = state.slots.filter((s) => s.photo && s.photo.ok);
  ok.forEach((s, j) => {
    const dup = ok.slice(0, j).find((o) => {
      const a = o.photo.face.lm, b = s.photo.face.lm;
      if (o.canvas.width / o.canvas.height !== s.canvas.width / s.canvas.height) return false;
      let d = 0;
      for (let i = 0; i < a.length; i += 7) d += Math.abs(a[i].x - b[i].x) + Math.abs(a[i].y - b[i].y);
      return d / (a.length / 7) < 0.0015;
    });
    if (dup) {
      s.photo = { ok: false, score: 0, issues: [{ level: "error", text: `「${dup.name}」 칸과 같은 사진이에요. 다른 때 찍은 사진을 넣어야 신뢰도가 올라가요.` }] };
      renderSlot(s);
    }
  });
}

// ---------- 분석 ----------
function run(scroll) {
  markDuplicates();
  const filled = state.slots.filter((s) => s.photo);
  if (!filled.length) {
    setGoalCheck(false);
    $("#result").hidden = true;
    $("#float-change").hidden = true;
    setStatus("정면 사진을 넣으면 바로 분석해요.");
    return;
  }
  const photos = state.slots.filter((s) => s.photo && s.photo.ok).map((s) => ({ ...s.photo, key: s.key }));
  const fronts = photos.filter((p) => p.slot === "front");
  $("#result").hidden = false;
  $("#float-change").hidden = false;
  if (!fronts.length) {
    setGoalCheck(false);
    renderNoFront();
    setStatus("정면 사진이 있어야 해석할 수 있어요.", true);
  } else {
    const p = profile();
    const combined = combine(photos, state.data.bindings, p, state.data.canon, { noFilter: $("#no-filter").checked });
    const { confidence } = combined;
    const rows = applySexScope(combined.rows, state.data.rulesById, p.sex); // 다른 성별 전용 규칙은 빼기
    const out = interpret(rows, state.data, p.goal);
    const main = state.slots.filter((s) => s.photo && s.photo.ok && s.slot === "front").sort((a, b) => b.photo.score - a.photo.score)[0];
    state.last = { profile: p, rows, confidence, out, main };
    render();
    setGoalCheck(true);
    setStatus(`분석 완료 · 사진 ${photos.length}장 사용. 사진을 바꾸거나 더 넣으면 바로 다시 계산해요.`);
  }
  if (scroll) $("#result").scrollIntoView({ behavior: "smooth", block: "start" });
}

function renderNoFront() {
  const c = $("#conf");
  c.className = "card conf error";
  c.replaceChildren();
  const h = document.createElement("h2");
  h.textContent = "해석할 수 없는 사진이에요";
  const ul = document.createElement("ul");
  state.slots.filter((s) => s.photo && !s.photo.ok).forEach((s) => {
    const li = document.createElement("li");
    li.textContent = `${s.name}: ${s.photo.issues[0].text}`;
    ul.append(li);
  });
  if (!ul.children.length) { const li = document.createElement("li"); li.textContent = "정면 사진 칸에 카메라를 똑바로 본 사진을 넣어 주세요."; ul.append(li); }
  c.append(h, ul);
  $("#body").hidden = true;
}

// ---------- 화면 ----------
function drawOverlay(canvas, src, lm) {
  const scale = Math.min(1, 720 / src.width);
  canvas.width = Math.round(src.width * scale);
  canvas.height = Math.round(src.height * scale);
  const ctx = canvas.getContext("2d");
  ctx.drawImage(src, 0, 0, canvas.width, canvas.height);
  const pt = (i) => [lm[i].x * canvas.width, lm[i].y * canvas.height];
  const u = Math.max(1, (pt(P.faceL)[0] - pt(P.faceR)[0]) / 120);
  ctx.fillStyle = "rgba(255,255,255,.55)";
  for (let i = 0; i < lm.length; i += 3) { const [x, y] = pt(i); ctx.fillRect(x - 0.6 * u, y - 0.6 * u, 1.2 * u, 1.2 * u); }
  const left = pt(P.faceR)[0], right = pt(P.faceL)[0], pad = (right - left) * 0.12;
  ctx.strokeStyle = "rgba(240,190,90,.95)";
  ctx.lineWidth = 1.2 * u;
  ctx.setLineDash([4 * u, 3 * u]);
  for (const i of [P.glabella, P.subnasale, P.chin]) { const y = pt(i)[1]; ctx.beginPath(); ctx.moveTo(left - pad, y); ctx.lineTo(right + pad, y); ctx.stroke(); }
  ctx.setLineDash([]);
  ctx.strokeStyle = "rgba(120,170,255,.95)";
  const seg = (a, b) => { const [x1, y1] = pt(a), [x2, y2] = pt(b); ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke(); };
  [[P.eyeOutR, P.eyeInR], [P.eyeOutL, P.eyeInL], [P.browOutR, P.browInR], [P.browOutL, P.browInL],
    [P.alarR, P.alarL], [P.mouthR, P.mouthL], [P.jawR, P.jawL], [P.faceR, P.faceL]].forEach(([a, b]) => seg(a, b));
  ctx.fillStyle = "rgba(120,170,255,1)";
  Object.values(P).forEach((i) => { const [x, y] = pt(i); ctx.beginPath(); ctx.arc(x, y, 1.6 * u, 0, Math.PI * 2); ctx.fill(); });
}

// 결과 화면 사진 정보: 정면 사진마다 추정 촬영 거리와 거리 보정 여부
const KIND = { selfie: "셀카", "selfie(추정)": "셀카(추정)", rear: "후면 카메라" };
function renderPhotoInfo() {
  const ul = $("#photo-info");
  ul.replaceChildren(...state.slots.filter((s) => s.photo && s.photo.ok && s.slot === "front").map((s) => {
    const d = s.photo.face.dist, m = s.photo.face.m;
    const li = document.createElement("li");
    let t;
    const sw = m.sweep, bu = m.burst;
    if (bu) t = `카메라 가이드 촬영 · 정면 ${bu.n}장${bu.distanceCm ? ` · 약 ${bu.distanceCm}cm` : ""}${bu.zoom > 1 ? ` · ${bu.zoom}배 확대` : ""} · 원근 보정 후 항목별 가운데 값`;
    else if (sw) t = `카메라 가이드 촬영 · 정면 ${sw.n}장${sw.rangeCm ? ` · 약 ${sw.rangeCm[0]}–${sw.rangeCm[1]}cm` : ""} · 거리에 따른 왜곡을 걷어 낸 값`;
    else if (!d || !d.distanceMm) t = "촬영 거리를 잴 수 없어 거리 보정은 하지 않았어요";
    else if (!m.corrected) t = `추정 촬영 거리 약 ${Math.round(d.distanceMm / 10)}cm · 거리를 가늠하기 어려워 거리 보정은 건너뛰었어요`;
    else t = `추정 촬영 거리 약 ${Math.round(d.distanceMm / 10)}cm · 거리 보정 적용(${d.source === "exif" ? "EXIF" : "추정"})`;
    li.textContent = `${s.name}: ${t}${!sw && !bu && KIND[d && d.cameraKind] ? ` · ${KIND[d.cameraKind]}` : ""}`;
    return li;
  }), ...curvatureInfo());
}

// 굴곡 측정(카메라 가이드 2단계): 참고로 보여 주기만 하고 판독 점수에는 넣지 않는다
function curvatureInfo() {
  const cv = state.curvature;
  const f1 = state.slots.find((x) => x.key === "f1");
  if (!cv || !cv.frames || !(f1 && f1.fromCamera && f1.photo)) return [];
  const li = document.createElement("li");
  const vals = cv.items.filter((i) => i.ratio).map((i) => `${i.label} ${i.ratio.toFixed(2)}배`).join(" · ");
  li.textContent = `굴곡 측정(참고, 점수에 넣지 않음): 고리 ${cv.sectors}칸 중 ${cv.covered}칸 · 장면 ${cv.frames}개${vals ? ` · 표준 얼굴 모형 대비 ${vals}` : ""}. 일반 카메라 영상으로 추정한 값이라 오차가 커요.`;
  return [li];
}

function renderConf(c) {
  const el = $("#conf");
  el.className = "card conf";
  const cls = c.level === "높음" || c.level === "보통" ? "" : c.level === "낮음" ? "low" : "bad";
  el.innerHTML = `
    <p class="eyebrow">이 사진들의 관상 해석 신뢰도</p>
    <div class="conf-top"><span class="conf-num"></span><span class="conf-level ${cls}"></span><span class="muted small conf-what"></span></div>
    <div class="conf-bar"><span></span></div>
    <div class="conf-grid">
      <div>사진 품질<b class="g1"></b></div>
      <div>측정한 항목<b class="g2"></b></div>
      <div>반복 확인<b class="g3"></b></div>
      <div>옆모습<b class="g4"></b></div>
    </div>
    <ul class="tips"></ul>
    <p class="muted small">신뢰도는 사진 조건과 측정 범위를 나타냅니다. 해석에 쓰는 규칙은 원전 기반 전통 해석(미검증)이라, 신뢰도가 높아도 과학적 예측은 아닙니다.</p>`;
  $(".conf-num", el).textContent = c.overall;
  $(".conf-level", el).textContent = c.level;
  $(".conf-what", el).textContent = `정면 ${c.fronts}장 · 옆모습 ${c.sides}장`;
  $(".conf-bar span", el).style.width = `${c.overall}%`;
  $(".g1", el).textContent = `${c.photoQ}점`;
  $(".g2", el).textContent = `${c.measured} / ${c.total}`;
  $(".g3", el).textContent = c.fronts >= 2 ? (c.agree === null ? "정면 2장" : `일치 ${Math.round(c.agree * 100)}%`) : "정면 1장";
  $(".g4", el).textContent = c.sides ? `${c.sides}장` : "없음";
  const ul = $(".tips", el);
  c.tips.forEach((t) => { const li = document.createElement("li"); li.textContent = t; ul.append(li); });
  if (!c.tips.length) ul.remove();
}

function renderSummary(sum) {
  $("#headline").textContent = sum.headline;
  $("#closing").textContent = sum.closing;
  const wrap = $("#sections");
  wrap.replaceChildren(...sum.sections.filter((s) => s.sentences.length || s.missing.length).map((s) => {
    const sec = document.createElement("section");
    sec.className = "zone";
    const h = document.createElement("h4");
    h.textContent = s.title;
    const sm = document.createElement("small");
    sm.textContent = s.sub;
    h.append(sm);
    sec.append(h);
    s.sentences.forEach((x) => { const p = document.createElement("p"); p.className = x.role; p.textContent = x.text; sec.append(p); });
    if (s.missing.length) {
      const p = document.createElement("p");
      p.className = "missing";
      p.textContent = `옆모습 사진을 넣으면 ${s.missing.join(", ")}도 읽어요.`;
      sec.append(p);
    }
    return sec;
  }));
}

function ruleCard(rule, { why = "", badge = null } = {}) {
  const el = $("#tpl-rule").content.firstElementChild.cloneNode(true);
  $(".part", el).textContent = PART[rule.part_group] || rule.part_group;
  const [txt, cls] = badge || STATUS_BADGE[rule.status] || [rule.status, ""];
  const b = $(".badge", el);
  b.textContent = txt;
  if (cls) b.classList.add(cls);
  $("h4", el).textContent = rule.rule_title;
  $(".why", el).textContent = why;
  $(".summary", el).textContent = rule.modern_summary;
  $(".quote", el).textContent = rule.original_quote;
  $(".trans", el).textContent = rule.literal_translation;
  const verdict = rule.traditional_verdict ? `전통 판정: ${rule.traditional_verdict} · ` : "";
  $(".src", el).textContent = `${verdict}출전 ${rule.edition_location || rule.classics_summary} · ${rule.verification}`;
  return el;
}

const whyOf = (row) => `내 측정: ${row.item.label} — ${row.cat.word}${row.n > 1 ? ` (사진 ${row.n}장)` : ""} · 항목 신뢰도 ${row.confidence}`;

function rxCard(p, i) {
  const r = p.remedy, a = p.action;
  const el = document.createElement("article");
  el.className = "card rule rx" + (p.core ? "" : " extra");
  el.innerHTML = `
    <div class="rule-top"><span class="num"></span><span class="badge"></span></div>
    <h4></h4>
    <p class="summary"></p>
    <ol class="steps"></ol>
    <p class="check"></p>
    <ul class="reasons"></ul>
    <p class="evidence"></p>
    <details><summary>원문과 출전</summary>
      <blockquote class="quote"></blockquote><p class="trans"></p><p class="src small muted"></p>
    </details>`;
  $(".num", el).textContent = String(i + 1);
  // 목표를 바꾼 직후: 바뀐 목표로 새로 들어온 처방에 '새로' 표시
  const fresh = state.rxBefore && !state.rxBefore.has(r.remedy_id);
  if (fresh) el.classList.add("new");
  $(".badge", el).textContent = `${fresh ? "새로 · " : ""}${p.core ? "핵심" : "추가"} · ${a ? a.timing : "꾸준히"}`;
  $("h4", el).textContent = a ? a.title : r.domain;
  $(".summary", el).textContent = r.modern_summary;
  const ol = $(".steps", el);
  if (a) a.steps.forEach((t) => { const li = document.createElement("li"); li.textContent = t; ol.append(li); });
  else ol.remove();
  if (a && a.check) $(".check", el).textContent = `확인: ${a.check}${a.caution ? ` · 주의: ${a.caution}` : ""}`;
  else $(".check", el).remove();
  const ul = $(".reasons", el);
  p.reasons.forEach((t) => { const li = document.createElement("li"); li.textContent = t; ul.append(li); });
  if (r.cross_evidence) $(".evidence", el).textContent = `연구 참고(미검증): ${r.cross_evidence}`;
  else $(".evidence", el).remove();
  $(".quote", el).textContent = r.original_quote;
  $(".trans", el).textContent = r.literal_translation;
  $(".src", el).textContent = `${r.domain} · ${r.stance} · 출전 ${r.edition_location} · ${r.verification}`;
  return el;
}

function fmt(v, item) {
  if (/°/.test(item.label)) return `${item.calib === "delta" && v > 0 ? "+" : ""}${v.toFixed(1)}°`;
  if (/%/.test(item.label)) return `${v.toFixed(1)}%`;
  return v.toFixed(3);
}

function bar(v, range, span) {
  const wrap = document.createElement("div");
  wrap.className = "m-bar";
  const [lo, hi] = span;
  const pos = (x) => Math.max(0, Math.min(100, ((x - lo) / (hi - lo)) * 100));
  if (range) {
    const r = document.createElement("span");
    r.className = "rng";
    const a = pos(range[0]), b = pos(range[1]);
    r.style.left = `${a}%`;
    r.style.width = `${Math.max(1.5, b - a)}%`;
    wrap.append(r);
  }
  const d = document.createElement("span");
  d.className = "dot";
  d.style.left = `${pos(v)}%`;
  wrap.append(d);
  return wrap;
}

function measureRow(row) {
  const { item } = row;
  const el = document.createElement("div");
  el.className = "m-row";
  const label = document.createElement("div");
  label.className = "m-label";
  label.textContent = item.label;
  if (item.provisional) label.insertAdjacentHTML("beforeend", '<span class="tag">잠정</span>');
  if (item.view === "측면") label.insertAdjacentHTML("beforeend", '<span class="tag">옆모습</span>');
  if (row.blocked) label.insertAdjacentHTML("beforeend", '<span class="tag off">사진 조건으로 제외</span>');
  if (row.need) label.insertAdjacentHTML("beforeend", '<span class="tag off">옆모습 사진 필요</span>');
  const val = document.createElement("div");
  val.className = "m-val";
  val.textContent = row.value === undefined ? "–" : fmt(row.value, item);
  el.append(label, val);
  const lim = row.range || item.band || (item.threshold !== undefined ? [item.threshold, item.threshold] : null);
  if (row.value !== undefined && lim) {
    const [a, b] = lim;
    const v = row.value;
    if (item.threshold !== undefined && !row.range) {
      const d = Math.max(Math.abs(a) * 0.8, Math.abs(v - a) * 1.25, 1e-3);
      el.append(bar(v, [a, a + d], [a - d, a + d]));
    } else {
      const w = Math.max(b - a, 1e-3);
      el.append(bar(v, lim, [Math.min(a - w, v - w * 0.25), Math.max(b + w, v + w * 0.25)]));
    }
  }
  if (row.value !== undefined) {
    const meta = document.createElement("div");
    meta.className = "m-meta";
    const sweepNote = row.sweep ? (row.sweep.method === "sweep" ? ` · 거리 스윕 ${row.sweep.n}장(r² ${row.sweep.r2.toFixed(2)})` : row.sweep.method === "far" ? " · 가장 먼 프레임들의 보정값" : "") : "";
    meta.textContent = `사진 ${row.n}장에서 측정 · 항목 신뢰도 ${row.confidence}${sweepNote}${row.spread !== null && row.spread !== undefined ? (row.consistent ? " · 사진끼리 일치" : " · 사진마다 차이가 큼") : ""}`;
    el.append(meta);
  }
  const word = document.createElement("div");
  word.className = "m-word";
  const thirdsNote = item.id === "thirds" && row.parts
    ? `삼정 원측정 ${row.parts.upper.toFixed(0)} : ${row.parts.middle.toFixed(0)} : ${row.parts.lower.toFixed(0)} (상정은 머리선 기준점이 없어 참고)` : "";
  const rawNote = item.calib && row.raw !== undefined ? `보정 전 ${row.raw.toFixed(3)}` : "";
  const edgeNote = row.edge ? "경계값 근처라 사진에 따라 옆 구간으로 읽힐 수 있어요" : "";
  word.textContent = [row.cat ? row.cat.word : "", edgeNote, thirdsNote, row.refNote, item.rangeNote, item.caution, rawNote, `근거 ${item.grade}`].filter(Boolean).join(" · ");
  el.append(word);
  return el;
}

function render() {
  const { rows, confidence, out, profile: p, main } = state.last;
  $("#body").hidden = false;
  renderConf(confidence);
  drawOverlay($("#overlay"), main.canvas, main.photo.face.lm);
  renderPhotoInfo();
  renderSummary(out.summary);

  $("#n-strengths").textContent = out.strengths.length;
  const s = $("#strengths");
  s.replaceChildren(...out.strengths.map(({ rule, row }) => ruleCard(rule, { why: whyOf(row) })));
  if (!out.strengths.length) {
    const el = document.createElement("p");
    el.className = "muted";
    el.textContent = "이 사진들에서는 원전 기준에 딱 맞는 강점 부위를 확정하지 못했어요. 무표정 정면 사진을 더 넣으면 달라질 수 있어요.";
    s.append(el);
  }

  $("#goal-label").textContent = `목표: ${state.data.bindings.goals[p.goal].label} · 앞의 3개가 핵심`;
  $("#n-rx").textContent = out.prescriptions.length;
  $("#prescriptions").replaceChildren(...out.prescriptions.map(rxCard));

  const persp = [...out.improves, ...out.perspectives];
  $("#n-persp").textContent = persp.length;
  $("#persp-wrap").hidden = !persp.length;
  $("#perspectives").replaceChildren(...persp.map(({ rule, row }) => ruleCard(rule, {
    why: whyOf(row),
    badge: row.cat.role === "improve" ? ["다듬을 곳", "alt"] : null,
  })));
  $("#measures").replaceChildren(...rows.map(measureRow));
}

// ---------- 결과 카드 (사진 없이) ----------
function wrapText(ctx, text, x, y, maxW, lh) {
  let line = "";
  for (const ch of text) {
    if (ctx.measureText(line + ch).width > maxW && line) { ctx.fillText(line, x, y); y += lh; line = ch; } else line += ch;
  }
  if (line) ctx.fillText(line, x, y);
  return y + lh;
}

$("#save-card").addEventListener("click", () => {
  const { out, profile: p, confidence } = state.last;
  const c = document.createElement("canvas");
  c.width = 1080; c.height = 1350;
  const ctx = c.getContext("2d");
  const serif = '"Noto Serif KR", "Nanum Myeongjo", serif', sans = '"Apple SD Gothic Neo", "Noto Sans KR", sans-serif';
  ctx.fillStyle = "#f6f4ef"; ctx.fillRect(0, 0, 1080, 1350);
  ctx.fillStyle = "#9b3d1e"; ctx.fillRect(80, 80, 64, 64);
  ctx.fillStyle = "#fff"; ctx.font = `700 40px ${serif}`; ctx.textAlign = "center"; ctx.fillText("相", 112, 127);
  ctx.textAlign = "left"; ctx.fillStyle = "#1d2230"; ctx.font = `700 34px ${serif}`; ctx.fillText("관상도감 개운 카드", 164, 124);
  ctx.font = `700 58px ${serif}`;
  let y = wrapText(ctx, out.summary.headline, 80, 250, 920, 74);
  ctx.font = `400 28px ${sans}`; ctx.fillStyle = "#5d6372";
  y = wrapText(ctx, `해석 신뢰도 ${confidence.overall} (${confidence.level}) · 정면 ${confidence.fronts}장 · 옆모습 ${confidence.sides}장`, 80, y + 4, 920, 40) + 24;
  ctx.fillStyle = "#9a6b1f"; ctx.font = `700 28px ${sans}`; ctx.fillText(`나의 강점 ${out.strengths.length}`, 80, y); y += 48;
  ctx.fillStyle = "#1d2230"; ctx.font = `600 32px ${serif}`;
  out.strengths.slice(0, 5).forEach(({ rule }) => { y = wrapText(ctx, `· ${rule.rule_title}`, 80, y, 920, 44); });
  y += 24;
  ctx.fillStyle = "#23407a"; ctx.font = `700 28px ${sans}`;
  ctx.fillText(`개운 처방 · ${state.data.bindings.goals[p.goal].label}`, 80, y); y += 48;
  out.prescriptions.slice(0, 4).forEach((x, i) => {
    if (y > 1200) return;
    ctx.fillStyle = "#1d2230"; ctx.font = `600 30px ${sans}`;
    y = wrapText(ctx, `${i + 1}. ${x.action ? x.action.title : x.remedy.domain}`, 80, y, 920, 42);
    if (x.action) { ctx.fillStyle = "#5d6372"; ctx.font = `400 24px ${sans}`; y = wrapText(ctx, x.action.steps[0], 110, y, 890, 34) + 8; }
  });
  ctx.fillStyle = "#8a8f9c"; ctx.font = `400 22px ${sans}`;
  ctx.fillText("인상·개운 참고용 · 의학적 진단 아님 · 사진은 기기 밖으로 나가지 않았어요", 80, 1290);
  c.toBlob((blob) => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "gwansang-card.png";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }, "image/png");
});

// ---------- 도감 ----------
// 번체·이체자 → 간체로 맞춰서, 원문이 번체(四庫本)든 간체(殆知閣본)든 같은 글자로 찾히게 한다.
const VAR = "額额顴颧頤颐頰颊頦颏頷颔聲声氣气貴贵壽寿夀寿財财紋纹齒齿髮发鬚须準准凖准靣面黒黑隂阴陰阴陽阳㸔看觀观相相顏颜頭头頸颈項项髙高濶阔踈疏麄粗麤粗竒奇逺远囗口紅红黃黄綠绿藍蓝靑青長长門门開开關关鳳凤龍龙龜龟鶴鹤馬马鳥鸟魚鱼豐丰隆隆滿满潤润澤泽瑩莹顯显動动靜静淨净聽听鑑鉴鑒鉴傳传經经論论說说書书賦赋編编錄录術术劍剑鐵铁銀银錢钱寶宝貧贫賤贱榮荣夭夭禍祸祿禄權权勢势將将軍军從从來来後后爲为為为無无與与舉举學学問问視视見见變变脈脉腦脑膽胆腎肾臟脏腸肠膚肤臉脸鬢鬓懸悬膽胆斷断續续兩两亂乱嶽岳廣广營营曉晓應应憂忧歡欢樂乐愛爱惡恶難难險险寬宽潛潜御御覽览誌志";
const V2S = {};
for (let i = 0; i < VAR.length; i += 2) V2S[VAR[i]] = VAR[i + 1];
const fold = (t) => Array.from((t || "").toLowerCase()).map((c) => V2S[c] || c).join("").replace(/[\s·,，。、；;:：「」《》〈〉()（）"'“”…\-]/g, "");
const DICT_FIELDS = ["rule_id", "rule_title", "feature_condition", "original_quote", "literal_translation", "modern_summary", "traditional_verdict", "edition_location", "classics_summary", "status"];
const HINTS = ["재물", "장수", "승진", "귀인", "건강", "개운", "자세", "목소리", "눈빛", "점", "수염", "마음", "冰鑑", "論衡", "懸膽"];
const dict = { part: "FACE", q: "", shown: 60, index: null };

function dictIndex() {
  if (!dict.index) dict.index = state.data.rules.map((r) => fold(DICT_FIELDS.map((f) => r[f] || "").join(" ")));
  return dict.index;
}

function dictMatches() {
  const terms = dict.q.trim().split(/\s+/).map(fold).filter(Boolean);
  const idx = dictIndex();
  return state.data.rules.filter((r, i) => terms.every((t) => idx[i].includes(t)));
}

function highlight(el, terms) {
  // 직역·현대어 풀이·제목에서 검색어(한글)를 표시한다. 원문 한자는 이체자 때문에 표시하지 않는다.
  if (!terms.length) return;
  const re = new RegExp(`(${terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "gi");
  el.querySelectorAll("h4, .summary, .trans").forEach((n) => {
    const text = n.textContent;
    if (!re.test(text)) return;
    re.lastIndex = 0;
    n.replaceChildren(...text.split(re).map((part, i) => {
      if (i % 2 === 0) return document.createTextNode(part);
      const m = document.createElement("mark");
      m.textContent = part;
      return m;
    }));
  });
}

function renderDict(part, keepShown = false) {
  if (part) dict.part = part;
  if (!keepShown) dict.shown = 60;
  const matches = dict.q.trim() ? dictMatches() : state.data.rules;
  const counts = {};
  matches.forEach((r) => { counts[r.part_group] = (counts[r.part_group] || 0) + 1; });
  document.querySelectorAll("#dict-parts button").forEach((b) => {
    b.setAttribute("aria-pressed", String(b.dataset.part === dict.part));
    const n = b.dataset.part === "ALL" ? matches.length : counts[b.dataset.part] || 0;
    b.textContent = `${b.dataset.part === "ALL" ? "전체" : PART[b.dataset.part]} ${n}`;
    b.disabled = !!dict.q.trim() && n === 0 && b.dataset.part !== "ALL";
  });
  const list = matches.filter((r) => dict.part === "ALL" || r.part_group === dict.part);
  const terms = dict.q.trim().split(/\s+/).filter((t) => t && !/[\u3400-\u9fff]/.test(t));
  const cards = list.slice(0, dict.shown).map((r) => { const c = ruleCard(r); highlight(c, terms); return c; });
  if (!list.length) {
    const p = document.createElement("p");
    p.className = "muted";
    p.textContent = dict.q.trim() ? `'${dict.q.trim()}'에 맞는 규칙이 없어요. 다른 낱말이나 한자로 찾아보세요.` : "규칙이 없어요.";
    cards.push(p);
  }
  $("#dict-list").replaceChildren(...cards);
  const more = $("#dict-more");
  more.hidden = list.length <= dict.shown;
  more.textContent = `더 보기 (${list.length - dict.shown}개 남음)`;
  $("#dict-count").textContent = dict.q.trim()
    ? `'${dict.q.trim()}' 검색 결과 ${matches.length}개${dict.part !== "ALL" ? ` · ${PART[dict.part]} ${list.length}개` : ""}`
    : `${dict.part === "ALL" ? "전체" : PART[dict.part]} ${list.length}개`;
}

function initDict() {
  const counts = {};
  for (const r of state.data.rules) counts[r.part_group] = (counts[r.part_group] || 0) + 1;
  const nums = Object.values(counts);
  const lo = Math.min(...nums), hi = Math.max(...nums);
  $("#dict-total").textContent = state.data.rules.length.toLocaleString("ko-KR");
  $("#dict-per").textContent = lo === hi ? String(lo) : `${lo}–${hi}`;
  const parts = ["ALL", ...Object.keys(PART).filter((k) => state.data.rules.some((r) => r.part_group === k))];
  $("#dict-parts").replaceChildren(...parts.map((k) => {
    const b = document.createElement("button");
    b.type = "button";
    b.dataset.part = k;
    b.addEventListener("click", () => renderDict(k));
    return b;
  }));
  $("#dict-hints").replaceChildren(...HINTS.map((h) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = h;
    b.addEventListener("click", () => { $("#dict-q").value = h; onDictQuery(); });
    return b;
  }));
  let timer;
  const onDictQuery = () => {
    dict.q = $("#dict-q").value;
    renderDict(dict.q.trim() ? "ALL" : dict.part);
  };
  $("#dict-q").addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(onDictQuery, 150); });
  $("#dict-more").addEventListener("click", () => { dict.shown += 60; renderDict(null, true); });
  window.__onDictQuery = onDictQuery;
  renderDict("FACE");
}

document.querySelectorAll(".tabs button").forEach((b) => b.addEventListener("click", () => {
  document.querySelectorAll(".tabs button").forEach((x) => x.setAttribute("aria-selected", String(x === b)));
  $("#tab-sim").hidden = b.dataset.tab !== "sim";
  $("#tab-dict").hidden = b.dataset.tab !== "dict";
  window.scrollTo({ top: 0 });
}));
document.querySelectorAll(".to-input").forEach((b) => b.addEventListener("click", () => $("#input").scrollIntoView({ behavior: "smooth" })));
document.querySelectorAll("input[name=sex], input[name=age], input[name=goal]").forEach((i) => i.addEventListener("change", () => {
  const goalChanged = i.name === "goal";
  const before = goalChanged && state.last && $("#result").hidden === false ? state.last.out.prescriptions.map((x) => x.remedy.remedy_id) : null;
  state.rxBefore = before ? new Set(before) : null;
  state.slots.forEach((s) => { analyzeSlot(s); renderSlot(s); });
  run(false);
  state.rxBefore = null;
  if (before && !$("#goal-check").hidden) goalChecked(before);
}));

// ---------- 목표를 바꾼 뒤 '개운 처방 확인하기' ----------
// 결과가 나와 있으면 목표 칸 아래에 확인하기 버튼을 둔다. 목표를 바꾸면 처방은 바로 다시 골라지지만
// 결과는 화면 아래에 있어 바뀐 줄 모르기 쉬워서, 무엇이 바뀌었는지 알리고 버튼으로 처방 영역까지 데려간다.
const GOAL_NOTE = "목표를 바꾸면 개운 처방이 바로 다시 골라져요.";
function setGoalCheck(show) {
  const box = $("#goal-check");
  const wasHidden = box.hidden;
  box.hidden = !show;
  if (show && wasHidden) {
    $("#goal-check-note").textContent = GOAL_NOTE;
    const b = $("#goal-check-btn");
    b.textContent = "개운 처방 확인하기";
    b.classList.remove("attn");
  }
}
function goalChecked(before) {
  const now = state.last.out.prescriptions.map((x) => x.remedy.remedy_id);
  const added = now.filter((id) => !before.includes(id)).length;
  const removed = before.filter((id) => !now.includes(id)).length;
  const coreSame = before.slice(0, 3).join() === now.slice(0, 3).join();
  const label = state.data.bindings.goals[profile().goal].label;
  const what = added || removed
    ? `새로 들어온 처방 ${added}개${removed ? `, 빠진 처방 ${removed}개` : ""}`
    : coreSame ? "처방 목록은 그대로예요" : "처방 순서가 바뀌었어요";
  $("#goal-check-note").textContent = `목표를 '${label}'(으)로 바꿔 개운 처방을 다시 골랐어요. ${what}.`;
  const b = $("#goal-check-btn");
  b.textContent = "바뀐 개운 처방 확인하기";
  b.classList.add("attn");
}
$("#goal-check-btn").addEventListener("click", (e) => {
  const list = $("#prescriptions");
  const head = list.previousElementSibling || list;
  head.scrollIntoView({ behavior: "smooth", block: "start" });
  list.classList.remove("flash");
  void list.offsetWidth; // 애니메이션을 처음부터 다시
  list.classList.add("flash");
  setTimeout(() => list.classList.remove("flash"), 1700);
  e.currentTarget.classList.remove("attn");
  e.currentTarget.textContent = "개운 처방 확인하기";
});

document.querySelectorAll("input[name=shoot]").forEach((i) => i.addEventListener("change", () => {
  setShootGuide();
  if (state.cam) state.cam.switchFacing(facing());
}));

// ---------- 카메라 가이드 촬영 ----------
const facing = () => (document.querySelector("input[name=shoot]:checked").value === "other" ? "environment" : "user");
const mode = () => document.querySelector("input[name=mode]:checked").value;

function setMode(m) {
  document.querySelector(`input[name=mode][value=${m}]`).checked = true;
  $("#cam-panel").hidden = m !== "camera";
  $("#slots").hidden = m !== "upload";
  if (m !== "camera" && state.cam) state.cam.stop();
  setShootGuide();
}

// 찍은 결과를 사진 칸(정면 f1, 옆모습 s1·s2)에 넣는다. 썸네일은 메모리 안의 캔버스에서 만든다.
function putCapture(s, rec) {
  if (s.url && s.url.startsWith("blob:")) URL.revokeObjectURL(s.url);
  ["url", "img", "exif", "canvas", "stats", "res", "normRes", "photo", "fromCamera"].forEach((k) => delete s[k]);
  if (!rec || !rec.photo) { renderSlot(s); return; }
  s.canvas = rec.canvas;
  s.url = rec.canvas ? rec.canvas.toDataURL("image/jpeg", 0.85) : "";
  s.photo = rec.photo;
  s.fromCamera = true;
  renderSlot(s);
}

function initCamera() {
  const root = $("#cam-panel");
  const cam = new CaptureSession({
    root,
    imageStats,
    context: () => ({ bindings: state.data.bindings, profile: profile(), canon: state.data.canon, sensitive: state.data.sensitive, expected: state.data.sensExpected, canonCurve: state.data.canonCurve }),
    onDone: ({ front, sides, curvature }) => {
      const slot = (k) => state.slots.find((x) => x.key === k);
      putCapture(slot("f1"), front);
      putCapture(slot("s1"), sides[0]);
      putCapture(slot("s2"), sides[1]);
      // 굴곡 측정값은 이 페이지 메모리에만 둔다(저장·전송 없음). 판독 점수에는 쓰지 않는다.
      state.curvature = curvature || null;
      $("#cam-review").hidden = true;
      run(true);
    },
    onFallback: (text) => {
      setMode("upload");
      setStatus(text, true);
    },
  });
  state.cam = cam;
  // 앱 안 브라우저·카메라 없는 브라우저는 처음부터 사진 올리기로
  const app = inAppBrowser(navigator.userAgent);
  if (app) { setMode("upload"); setStatus(`${app} 안에서는 카메라가 잘 열리지 않아서 사진 올리기로 바꿨어요. 카메라로 찍으려면 오른쪽 위 메뉴에서 'Safari로 열기'나 '다른 브라우저로 열기'를 눌러 주세요.`, true); }
  else if (!window.isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { setMode("upload"); setStatus("이 브라우저에서는 카메라를 쓸 수 없어 사진 올리기로 바꿨어요.", true); }
  $("#cam-start").addEventListener("click", () => cam.start(facing()));
  $("#cam-stop").addEventListener("click", () => cam.stop());
  $("#cam-skip").addEventListener("click", () => cam.skipRing());
  $("#cam-zoom").addEventListener("click", () => cam.toggleZoom());
  $("#cam-retake").addEventListener("click", () => cam.retake());
  $("#cam-analyze").addEventListener("click", () => cam.finish());
  $("#cam-voice").addEventListener("click", (e) => {
    const on = e.currentTarget.getAttribute("aria-pressed") !== "true";
    e.currentTarget.setAttribute("aria-pressed", String(on));
    e.currentTarget.textContent = on ? "음성 안내 켜짐" : "음성 안내 꺼짐";
    cam.setVoice(on);
  });
}
document.querySelectorAll("input[name=mode]").forEach((i) => i.addEventListener("change", () => setMode(mode())));
$("#no-filter").addEventListener("change", () => run(false));

// ---------- 시작 ----------
(async () => {
  buildSlots();
  setMode("camera");
  try {
    state.data = await loadData();
    $("#data-ver").textContent = `${state.data.bindings.version} · ${state.data.bindings.reports.join(", ")}`;
    initDict();
    initCamera();
    $("#cam-start").disabled = false;
  } catch (err) {
    console.error(err);
    setStatus("데이터를 불러오지 못했어요. 새로고침해 주세요.", true);
    return;
  }
  try {
    state.landmarker = await loadLandmarker();
    if (!$("#status").classList.contains("err")) setStatus(mode() === "camera" ? "준비됐어요. '카메라 켜기'를 누르면 단계별로 안내해요." : "준비됐어요. 정면 사진을 넣으면 바로 분석해요.");
  } catch (err) {
    console.error(err);
    setStatus("얼굴 인식 모델을 불러오지 못했어요. 최신 브라우저에서 다시 열어 주세요.", true);
  }
  window.__gw = state;
})();
