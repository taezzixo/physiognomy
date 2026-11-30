import { measure, qualityChecks, classify, interpret, canonicalValues, P } from "./engine.js";

const $ = (s, el = document) => el.querySelector(s);
const PART = { FACE: "얼굴형", FORE: "이마·미간", BROW: "눈썹", EYE: "눈", NOSE: "코", CHEEK: "광대", MOUTH: "입", CHIN: "턱", EAR: "귀", MOLE: "점", BODY: "목소리·몸", QI: "기색" };
const STATUS_BADGE = { "표준": ["원전 일치", ""], "학파별 해석": ["학파별 해석", "alt"], "현대 해석": ["현대 해석", "alt"] };

const state = { data: null, landmarker: null, image: null, last: null };

async function loadData() {
  const get = (p) => fetch(p).then((r) => { if (!r.ok) throw new Error(p); return r.json(); });
  const [rules, remedies, bindings, manifest, canonical] = await Promise.all([
    get("./data/rules.json"), get("./data/remedies.json"), get("./config/bindings.json"), get("./data/manifest.json"),
    get("./config/canonical_face.json"),
  ]);
  return {
    rules, bindings, manifest,
    canon: canonicalValues(canonical.vertices),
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
    numFaces: 1,
    outputFaceBlendshapes: true,
  });
}

function setStatus(text, err = false) {
  const s = $("#status");
  s.textContent = text;
  s.classList.toggle("err", err);
}

function updateGo() {
  $("#go").disabled = !(state.landmarker && state.image);
}

// ---------- 입력 ----------
$("#file").addEventListener("change", (e) => {
  const f = e.target.files[0];
  if (!f) return;
  const url = URL.createObjectURL(f);
  const img = new Image();
  img.onload = () => {
    state.image = img;
    const pv = $("#preview");
    pv.src = url;
    pv.hidden = false;
    $(".drop-main").textContent = "사진 바꾸기";
    if (state.landmarker) setStatus("준비됐어요. 분석하기를 눌러 주세요.");
    updateGo();
  };
  img.onerror = () => setStatus("이 파일은 열 수 없어요. JPG나 PNG 사진을 골라 주세요.", true);
  img.src = url;
});

$("#form").addEventListener("submit", (e) => {
  e.preventDefault();
  if (!state.image || !state.landmarker) return;
  const fd = new FormData(e.target);
  const profile = { sex: fd.get("sex"), age: fd.get("age"), goal: fd.get("goal") };
  setStatus("분석하는 중…");
  requestAnimationFrame(() => setTimeout(() => run(profile), 10));
});

$("#again").addEventListener("click", () => {
  $("#result").hidden = true;
  $("#intro").hidden = false;
  window.scrollTo({ top: 0 });
});

// ---------- 분석 ----------
function run(profile) {
  let res;
  try {
    res = state.landmarker.detect(state.image);
  } catch (err) {
    console.error(err);
    setStatus("분석 중 문제가 생겼어요. 다른 사진으로 해 볼까요?", true);
    return;
  }
  if (!res.faceLandmarks || !res.faceLandmarks.length) {
    setStatus("얼굴을 찾지 못했어요. 얼굴이 크고 밝게 나온 정면 사진을 골라 주세요.", true);
    return;
  }
  const W = state.image.naturalWidth, H = state.image.naturalHeight;
  const lm = res.faceLandmarks[0];
  const bs = res.faceBlendshapes && res.faceBlendshapes[0] ? res.faceBlendshapes[0].categories : [];
  const m = measure(lm, W, H, bs);
  const qc = qualityChecks(m.quality);
  const { data } = state;
  const rows = classify(m.values, data.bindings, profile, qc.block, data.canon);
  const out = interpret(rows, data.rulesById, data.remediesById, data.bindings, profile.goal);
  state.last = { profile, m, qc, rows, out, lm, W, H };
  render();
  setStatus("");
}

// ---------- 화면 ----------
function drawOverlay(canvas, img, lm, W, H) {
  const maxW = 900;
  const scale = Math.min(1, maxW / W);
  canvas.width = Math.round(W * scale);
  canvas.height = Math.round(H * scale);
  const ctx = canvas.getContext("2d");
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  const pt = (i) => [lm[i].x * canvas.width, lm[i].y * canvas.height];
  const u = canvas.width / 300;

  ctx.fillStyle = "rgba(255,255,255,.55)";
  for (let i = 0; i < lm.length; i += 3) {
    const [x, y] = pt(i);
    ctx.fillRect(x - 0.6 * u, y - 0.6 * u, 1.2 * u, 1.2 * u);
  }
  // 삼정 경계선
  const left = pt(P.faceR)[0], right = pt(P.faceL)[0], pad = (right - left) * 0.12;
  ctx.strokeStyle = "rgba(240,190,90,.95)";
  ctx.lineWidth = 1.2 * u;
  ctx.setLineDash([4 * u, 3 * u]);
  for (const i of [P.foreheadTop, P.glabella, P.subnasale, P.chin]) {
    const y = pt(i)[1];
    ctx.beginPath(); ctx.moveTo(left - pad, y); ctx.lineTo(right + pad, y); ctx.stroke();
  }
  ctx.setLineDash([]);
  // 측정 선
  ctx.strokeStyle = "rgba(120,170,255,.95)";
  const seg = (a, b) => { const [x1, y1] = pt(a), [x2, y2] = pt(b); ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke(); };
  [[P.eyeOutR, P.eyeInR], [P.eyeOutL, P.eyeInL], [P.browOutR, P.browInR], [P.browOutL, P.browInL],
    [P.alarR, P.alarL], [P.mouthR, P.mouthL], [P.jawR, P.jawL], [P.faceR, P.faceL]].forEach(([a, b]) => seg(a, b));
  ctx.fillStyle = "rgba(120,170,255,1)";
  Object.values(P).forEach((i) => { const [x, y] = pt(i); ctx.beginPath(); ctx.arc(x, y, 1.8 * u, 0, Math.PI * 2); ctx.fill(); });
}

function ruleCard(rule, { why = "", badge = null, extra = null } = {}) {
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
  if (extra) el.insertBefore(extra, $("details", el));
  return el;
}

function rxCard(p, i) {
  const r = p.remedy;
  const el = document.createElement("article");
  el.className = "card rule rx";
  el.innerHTML = `
    <div class="rule-top"><span class="num"></span><span class="badge"></span></div>
    <h4></h4>
    <p class="summary"></p>
    <ul class="reasons"></ul>
    <p class="evidence"></p>
    <details><summary>원문과 출전</summary>
      <blockquote class="quote"></blockquote><p class="trans"></p><p class="src small muted"></p>
    </details>`;
  $(".num", el).textContent = String(i + 1);
  $(".badge", el).textContent = p.immediate ? "오늘 바로" : "꾸준히";
  $("h4", el).textContent = r.domain;
  $(".summary", el).textContent = r.modern_summary;
  const ul = $(".reasons", el);
  p.reasons.forEach((t) => { const li = document.createElement("li"); li.textContent = t; ul.append(li); });
  $(".evidence", el).textContent = r.cross_evidence ? `연구 참고(미검증): ${r.cross_evidence}` : "";
  if (!r.cross_evidence) $(".evidence", el).remove();
  $(".quote", el).textContent = r.original_quote;
  $(".trans", el).textContent = r.literal_translation;
  $(".src", el).textContent = `${r.stance} · 출전 ${r.edition_location} · ${r.verification}`;
  return el;
}

function fmt(v, item) {
  if (/각도|°/.test(item.label)) return `${item.calib === "delta" && v > 0 ? "+" : ""}${v.toFixed(1)}°`;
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
  if (row.blocked) label.insertAdjacentHTML("beforeend", '<span class="tag off">사진 조건으로 제외</span>');
  const val = document.createElement("div");
  val.className = "m-val";
  val.textContent = row.value === undefined ? "–" : fmt(row.value, item);
  el.append(label, val);
  if (!row.blocked && row.value !== undefined) {
    if (row.range) {
      const [a, b] = row.range;
      const v = row.value;
      let span;
      if (item.threshold !== undefined) {
        const d = Math.max(Math.abs(a) * 0.8, Math.abs(v - a) * 1.25, 1e-3);
        span = [a - d, a + d];
        el.append(bar(v, [a, span[1]], span));
      } else {
        const w = Math.max(b - a, 1e-3);
        span = [Math.min(a - w, v - w * 0.25), Math.max(b + w, v + w * 0.25)];
        el.append(bar(v, row.range, span));
      }
    }
  }
  const word = document.createElement("div");
  word.className = "m-word";
  const thirdsNote = item.kind === "thirds" && row.parts
    ? `삼정 원측정 ${row.parts.upper.toFixed(0)} : ${row.parts.middle.toFixed(0)} : ${row.parts.lower.toFixed(0)} (상정은 머리선 기준점이 없어 참고)` : "";
  const rawNote = item.calib && !row.blocked && row.raw !== undefined && row.raw !== row.value
    ? `보정 전 ${typeof row.raw === "number" ? row.raw.toFixed(3) : ""}` : "";
  const notes = [row.word, thirdsNote, row.refNote, item.range_note, item.caution, rawNote].filter(Boolean);
  word.textContent = notes.join(" · ");
  el.append(word);
  return el;
}

function render() {
  const { m, qc, rows, out, profile, lm, W, H } = state.last;
  drawOverlay($("#overlay"), state.image, lm, W, H);

  const parts = [...new Set(out.strengths.map((s) => PART[s.rule.part_group]))];
  $("#headline").textContent = parts.length ? `강점은 ${parts.join(" · ")}` : "고르게 다듬어 가는 얼굴";
  const thirds = rows.find((r) => r.id === "thirds");
  const face = rows.find((r) => r.id === "faceIndex");
  $("#subline").textContent = [face && face.word ? `얼굴형 ${face.word}` : "", thirds && thirds.word ? `삼정 ${thirds.word}` : ""].filter(Boolean).join(" · ");

  const q = $("#quality");
  q.replaceChildren(...qc.issues.map((i) => { const li = document.createElement("li"); li.className = i.level; li.textContent = i.text; return li; }));

  const s = $("#strengths");
  s.replaceChildren(...out.strengths.map(({ rule, row }) => ruleCard(rule, { why: `내 측정: ${row.item.label} — ${row.word}` })));
  if (!out.strengths.length) {
    const p = document.createElement("p");
    p.className = "muted";
    p.textContent = "이 사진에서는 원전 기준에 딱 맞는 강점 부위를 확정하지 못했어요. 무표정 정면 사진으로 다시 해 보면 달라질 수 있어요.";
    s.append(p);
  }

  $("#goal-label").textContent = `목표: ${state.data.bindings.goals[profile.goal].label}`;
  $("#prescriptions").replaceChildren(...out.prescriptions.map(rxCard));

  const persp = [...out.improves, ...out.perspectives];
  $("#persp-wrap").hidden = !persp.length;
  $("#perspectives").replaceChildren(...persp.map(({ rule, row }) => ruleCard(rule, {
    why: `내 측정: ${row.item.label} — ${row.word}`,
    badge: row.match.role === "improve" ? ["다듬을 곳", "alt"] : null,
  })));

  $("#measures").replaceChildren(...rows.map(measureRow));
  $("#intro").hidden = true;
  $("#result").hidden = false;
  window.scrollTo({ top: 0 });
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
  const { out, profile } = state.last;
  const c = document.createElement("canvas");
  c.width = 1080; c.height = 1350;
  const ctx = c.getContext("2d");
  const serif = '"Noto Serif KR", "Nanum Myeongjo", serif', sans = '"Apple SD Gothic Neo", "Noto Sans KR", sans-serif';
  ctx.fillStyle = "#f6f4ef"; ctx.fillRect(0, 0, 1080, 1350);
  ctx.fillStyle = "#9b3d1e"; ctx.fillRect(80, 80, 64, 64);
  ctx.fillStyle = "#fff"; ctx.font = `700 40px ${serif}`; ctx.textAlign = "center"; ctx.fillText("相", 112, 127);
  ctx.textAlign = "left"; ctx.fillStyle = "#1d2230"; ctx.font = `700 34px ${serif}`; ctx.fillText("관상도감 개운 카드", 164, 124);
  ctx.font = `700 64px ${serif}`;
  let y = wrapText(ctx, $("#headline").textContent, 80, 260, 920, 80);
  ctx.font = `400 30px ${sans}`; ctx.fillStyle = "#5d6372";
  y = wrapText(ctx, $("#subline").textContent, 80, y + 4, 920, 42);
  y += 30;
  ctx.fillStyle = "#9a6b1f"; ctx.font = `700 28px ${sans}`; ctx.fillText("나의 강점", 80, y); y += 50;
  ctx.fillStyle = "#1d2230"; ctx.font = `600 34px ${serif}`;
  out.strengths.forEach(({ rule }) => { y = wrapText(ctx, `· ${rule.rule_title}`, 80, y, 920, 46); });
  y += 30;
  ctx.fillStyle = "#23407a"; ctx.font = `700 28px ${sans}`;
  ctx.fillText(`개운 처방 · ${state.data.bindings.goals[profile.goal].label}`, 80, y); y += 50;
  out.prescriptions.forEach((p, i) => {
    ctx.fillStyle = "#1d2230"; ctx.font = `600 32px ${sans}`;
    y = wrapText(ctx, `${i + 1}. ${p.remedy.domain}`, 80, y, 920, 44);
    ctx.fillStyle = "#5d6372"; ctx.font = `400 26px ${sans}`;
    y = wrapText(ctx, p.remedy.modern_summary, 110, y, 890, 36) + 14;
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
function renderDict(part) {
  document.querySelectorAll("#dict-parts button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.part === part)));
  const list = state.data.rules.filter((r) => part === "ALL" || r.part_group === part);
  $("#dict-list").replaceChildren(...list.map((r) => ruleCard(r)));
}

function initDict() {
  const parts = ["ALL", ...Object.keys(PART).filter((k) => state.data.rules.some((r) => r.part_group === k))];
  $("#dict-parts").replaceChildren(...parts.map((k) => {
    const b = document.createElement("button");
    b.type = "button";
    b.dataset.part = k;
    const n = k === "ALL" ? state.data.rules.length : state.data.rules.filter((r) => r.part_group === k).length;
    b.textContent = `${k === "ALL" ? "전체" : PART[k]} ${n}`;
    b.addEventListener("click", () => renderDict(k));
    return b;
  }));
  renderDict("ALL");
}

document.querySelectorAll(".tabs button").forEach((b) => b.addEventListener("click", () => {
  document.querySelectorAll(".tabs button").forEach((x) => x.setAttribute("aria-selected", String(x === b)));
  $("#tab-sim").hidden = b.dataset.tab !== "sim";
  $("#tab-dict").hidden = b.dataset.tab !== "dict";
  window.scrollTo({ top: 0 });
}));

// ---------- 시작 ----------
(async () => {
  try {
    state.data = await loadData();
    $("#data-ver").textContent = `${state.data.bindings.version} · ${state.data.manifest.reports.join(", ")}`;
    initDict();
  } catch (err) {
    console.error(err);
    setStatus("데이터를 불러오지 못했어요. 새로고침해 주세요.", true);
    return;
  }
  try {
    state.landmarker = await loadLandmarker();
    setStatus(state.image ? "준비됐어요. 분석하기를 눌러 주세요." : "준비됐어요. 사진을 골라 주세요.");
  } catch (err) {
    console.error(err);
    setStatus("얼굴 인식 모델을 불러오지 못했어요. 최신 브라우저에서 다시 열어 주세요.", true);
  }
  updateGo();
  window.__gw = state;
})();
