// 성능 측정:  node quality/benchmark.mjs [--json out.json]
// 한국인 기준 범위(P20–P80)에 맞춰 만든 가상 얼굴 200명을 여러 조건으로 '찍어', 왜곡 없는 정답과 앱 판독을 비교한다.
// 실제 사진·얼굴 정보는 쓰지 않는다. 재는 것은 촬영 거리·자르기·기준점 잡음에 대한 안정성이고, 관상 해석이 맞는지가 아니다.
//   기준점 잡음: 두 눈꼬리 사이 거리의 1% (tests/sweep.test.mjs와 같음). 난수는 고정이라 결과가 늘 같다.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  analyzePhoto, canonicalValues, combine, distanceSensitiveItems, distanceSensitivity, estimateDistance, extrapolateUndistorted,
  measure, simulateLandmarks, sweepToPhoto, setPitchBaseline, P,
} from "../app/engine.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const J = (p) => JSON.parse(readFileSync(root + p, "utf8"));
const { vertices } = J("app/config/canonical_face.json");
const bindings = J("app/data/bindings.json");
const canon = canonicalValues(vertices);
const sensitive = distanceSensitiveItems(vertices, bindings.items);
const expected = distanceSensitivity(vertices, 300);
setPitchBaseline(vertices);
const N = 200, NOISE = 0.01, DIST = [300, 500, 1000, 1500];
const front = bindings.items.filter((i) => i.view === "정면" && Object.keys(i.cats).some((c) => c !== "reference"));
const byId = Object.fromEntries(bindings.items.map((i) => [i.id, i]));
const mid = ([a, b]) => (a + b) / 2;

let seed = Number(process.env.BENCH_SEED || 20261222); // 합격 판정은 기본값으로만 한다. 조정할 때는 BENCH_SEED로 다른 얼굴을 쓴다
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return (seed + 0.5) / 2 ** 32; };
const gauss = () => Math.sqrt(-2 * Math.log(rnd())) * Math.cos(2 * Math.PI * rnd());

const rangeOf = (it, sex) => (it.ranges ? it.ranges[sex] || it.ranges.F : it.rangesByAge ? (it.rangesByAge[sex] || it.rangesByAge.F)["20-39"] : null);
const anchorOf = (it) => { const m = ["F", "M"].map((s) => (it.ranges ? it.ranges[s] : it.rangesByAge[s] && it.rangesByAge[s]["20-39"])).filter(Boolean).map(mid); return m.reduce((a, b) => a + b, 0) / m.length; };

// 가상 얼굴: 기준 범위가 P20–P80이 되는 정규분포에서 비율을 뽑아 표준 모형의 해당 기준점을 옮긴다
function makeFace(sex) {
  const target = (id) => {
    const it = byId[id], r = rangeOf(it, sex);
    const v = mid(r) + gauss() * ((r[1] - r[0]) / (2 * 0.8416));
    return (v * (it.photoRef ?? canon[id])) / anchorOf(it);
  };
  const v = vertices.map((p) => [...p]);
  const noseY = v[P.subnasale][1], topY = v[P.nasion][1];
  const setW = (a, b, w) => { const c = (v[a][0] + v[b][0]) / 2, s = Math.sign(v[b][0] - v[a][0]); v[a][0] = c - (s * w) / 2; v[b][0] = c + (s * w) / 2; };
  // 세로: 얼굴 전체 길이 → 중정·하정 배분
  const face = Math.abs(v[P.faceL][0] - v[P.faceR][0]);
  const ky = target("faceIndex") / canon.faceIndex;
  v.forEach((p) => { p[1] = topY + (p[1] - topY) * ky; });
  const g = v[P.glabella][1], ch = v[P.chin][1], th = target("thirds"), sn0 = v[P.subnasale][1], sn1 = g - (g - ch) * th;
  v.forEach((p) => {
    if (p[1] <= sn0) p[1] = ch + ((p[1] - ch) * (sn1 - ch)) / (sn0 - ch);
    else if (p[1] < topY) p[1] = topY + ((p[1] - topY) * (sn1 - topY)) / (sn0 - topY);
  });
  setW(P.foreheadR, P.foreheadL, target("forehead") * face);
  setW(P.jawR, P.jawL, target("jaw") * face);
  setW(P.alarR, P.alarL, target("noseWidth") * face);
  setW(P.mouthR, P.mouthL, target("mouthWidth") * face);
  // 눈: 눈꼬리는 두고 안쪽 눈구석을 옮겨 미간 비율을, 눈꺼풀로 눈 높이를 맞춘다
  const outer = Math.abs(v[P.eyeOutL][0] - v[P.eyeOutR][0]), ew = outer / (2 + target("intercanthal"));
  const sR = Math.sign(v[P.eyeInR][0] - v[P.eyeOutR][0]);
  v[P.eyeInR][0] = v[P.eyeOutR][0] + sR * ew; v[P.eyeInL][0] = v[P.eyeOutL][0] - sR * ew;
  const eh = target("eyeAspect") * ew;
  for (const [u, l] of [[P.lidUpR, P.lidLoR], [P.lidUpL, P.lidLoL]]) { const c = (v[u][1] + v[l][1]) / 2; v[u][1] = c + eh / 2; v[l][1] = c - eh / 2; }
  // 눈썹 길이·처짐, 입꼬리: 기준 범위가 없어 모형 둘레로 흩뜨린다
  const bl = 1 + gauss() * 0.08, bd = gauss() * 0.12, mc = gauss() * 0.1;
  for (const [o, i] of [[P.browOutR, P.browInR], [P.browOutL, P.browInL]]) { v[o][0] = v[i][0] + (v[o][0] - v[i][0]) * bl; v[o][1] += bd * Math.abs(v[o][0] - v[i][0]); }
  v[P.mouthR][1] += mc; v[P.mouthL][1] += mc;
  return v;
}

const RATIO = 3024 / 4032;
function shoot(face, { distanceMm, f35 = 26, exif = true, crop = 0, noise = NOISE }) {
  let W = 3024, H = 4032;
  let lm = simulateLandmarks(face, { distanceMm, width: W, height: H, f35 });
  const s = noise * Math.hypot((lm[P.eyeOutL].x - lm[P.eyeOutR].x) * W, (lm[P.eyeOutL].y - lm[P.eyeOutR].y) * H);
  lm = lm.map((p) => ({ x: p.x + (gauss() * s) / W, y: p.y + (gauss() * s) / H, z: p.z + (gauss() * s) / W }));
  return { lm, W, H, exif: exif ? { focal35: f35, pixelW: 4032, pixelH: 3024 } : null, crop };
}
function cropTo(ph, share) { // 얼굴 폭이 화면의 share가 되게 가운데를 정사각형에 가깝게 자른다
  const fw = Math.abs(ph.lm[P.faceL].x - ph.lm[P.faceR].x) * ph.W, w = Math.min(ph.W, fw / share), h = Math.min(ph.H, w * 1.15);
  return { ...ph, W: w, H: h, lm: ph.lm.map((p) => ({ x: ((p.x - 0.5) * ph.W) / w + 0.5, y: ((p.y - 0.5) * ph.H) / h + 0.5, z: (p.z * ph.W) / w })) };
}
const read = (ph, prof) => analyzePhoto({ faceLandmarks: [ph.lm] }, ph.W, ph.H, null, "front", bindings, prof, canon, { exif: ph.exif, sensitive, fileW: ph.W, fileH: ph.H });
const rowsOf = (rec, prof) => Object.fromEntries(combine([rec], bindings, prof, canon, { noFilter: true }).rows.map((r) => [r.id, r]));
const said = (r) => (r && r.cat && !r.hold ? r.category : null);

function camera(face, prof) {
  const frames = [];
  for (let i = 0; i < 40; i++) {
    const W = 720, H = 1280, D = 300 + (300 * (i + rnd())) / 40;
    let lm = simulateLandmarks(face, { distanceMm: D, width: W, height: H });
    const s = NOISE * Math.hypot((lm[P.eyeOutL].x - lm[P.eyeOutR].x) * W, (lm[P.eyeOutL].y - lm[P.eyeOutR].y) * H);
    lm = lm.map((p) => ({ x: p.x + (gauss() * s) / W, y: p.y + (gauss() * s) / H, z: p.z + (gauss() * s) / W }));
    frames.push({ lm, W, H, quality: 1, m: measure(lm, W, H), pose: { yaw: 0, pitch: 0, roll: 0 }, expr: { smile: 0, jawOpen: 0, browDown: 0, blink: 0 }, dist: estimateDistance(lm, W, H, null, 0) });
  }
  return sweepToPhoto(frames, extrapolateUndistorted(frames, { sensitive, expected }), { bindings, profile: prof, canon });
}

const acc = {};
const tally = (k, row, truth) => { const a = (acc[k] ??= { all: 0, read: 0, wrong: 0, items: {} }); const it = (a.items[row.id] ??= { all: 0, read: 0, wrong: 0, bins: {} }); a.all++; it.all++; const c = said(row); if (!c) return; a.read++; it.read++; it.bins[c] = (it.bins[c] || 0) + 1; if (c !== truth) { a.wrong++; it.wrong++; } };
let pairs = 0, same = 0, cropAll = 0, cropOk = 0;
for (let n = 0; n < N; n++) {
  const prof = { sex: n % 2 ? "M" : "F", age: "20-39" };
  const face = makeFace(prof.sex);
  const ideal = measure(simulateLandmarks(face, { distanceMm: 1e6, f35: 26 * 1000, width: 3024, height: 4032 }), 3024, 4032);
  const truth = rowsOf({ ok: true, slot: "front", score: 100, block: new Set(), face: { m: ideal } }, prof);
  const T = (id) => truth[id].trueCategory ?? truth[id].category;
  const shots = DIST.map((d) => shoot(face, { distanceMm: d }));
  const reads = shots.map((s) => rowsOf(read(s, prof), prof));
  for (const it of front) {
    reads.forEach((r) => tally("known", r[it.id], T(it.id)));
    for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) { const a = said(reads[i][it.id]), b = said(reads[j][it.id]); if (a && b) { pairs++; if (a === b) same++; } }
  }
  // 거리를 모르는 사진: EXIF 지워진 셀카(30·50·100cm), 망원으로 찍어 잘라 낸 사진(3m·200mm)
  const unknown = [shots[0], shots[1], shots[2]].map((s) => ({ ...s, exif: null })).concat(cropTo(shoot(face, { distanceMm: 3000, f35: 200, exif: false }), 0.4));
  unknown.forEach((u) => { const r = rowsOf(read(u, prof), prof); front.forEach((it) => tally("unknown", r[it.id], T(it.id))); });
  shots.forEach((s, i) => { const r = rowsOf(read(cropTo(s, 0.5), prof), prof); front.forEach((it) => { const a = said(reads[i][it.id]), b = said(r[it.id]); if (!a) return; cropAll++; if (!b || a === b) cropOk++; }); });
  const cam = rowsOf(camera(face, prof), prof);
  front.forEach((it) => tally("camera", cam[it.id], T(it.id)));
}
const skew = Object.entries(acc.known.items).filter(([id]) => rangeOf(byId[id], "F")).map(([id, i]) => [id, Math.max(...Object.values(i.bins)) / i.read]).sort((a, b) => b[1] - a[1]);
const result = {
  repeat_agreement: same / pairs, crop_consistency: cropOk / cropAll,
  error_known: acc.known.wrong / acc.known.read, error_unknown: acc.unknown.wrong / acc.unknown.read, error_camera: acc.camera.wrong / acc.camera.read,
  coverage_known: acc.known.read / acc.known.all, coverage_camera: acc.camera.read / acc.camera.all, coverage_unknown: acc.unknown.read / acc.unknown.all,
  max_skew: skew[0][1],
};
const detail = Object.fromEntries(["known", "unknown", "camera"].map((k) => [k, Object.fromEntries(Object.entries(acc[k].items).map(([id, i]) => [id, { read: +(i.read / i.all).toFixed(2), error: i.read ? +(i.wrong / i.read).toFixed(2) : null, bins: i.bins }]))]));
const out = process.argv.indexOf("--json");
if (out > 0) writeFileSync(process.argv[out + 1], JSON.stringify({ faces: N, noise: NOISE, result, detail }, null, 1));
else { console.log(result); console.log("항목".padEnd(14), "아는 거리(읽음/오판)  모름  카메라"); for (const it of front) console.log(it.id.padEnd(14), ["known", "unknown", "camera"].map((k) => `${detail[k][it.id].read}/${detail[k][it.id].error}`).join("   ")); console.log("쏠림", skew.map(([k, v]) => `${k} ${v.toFixed(2)}`).join(", ")); }
