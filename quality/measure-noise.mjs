// 항목별 측정 흔들림 표(engine.js의 MEASURE_SD)를 계산한다:  node quality/measure-noise.mjs
// 표준 얼굴에 기준점 잡음(두 눈꼬리 사이 거리의 1%)을 넣어, 사진 한 장과 거리 스윕(40장)의 값이 참값에서 벗어나는 폭(RMS)을 잰다.
// 비율 항목은 상대값, 각도·%p 항목은 그대로.
import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { ABS_KEYS, FRONT_KEYS, P, canonicalValues, distanceSensitivity, extrapolateUndistorted, measure, simulateLandmarks, valueError } from "../app/engine.js";
export function measureNoise(trials = 400, sweeps = 60) {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const { vertices } = JSON.parse(readFileSync(root + "app/config/canonical_face.json", "utf8"));
  let seed = 7; const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return (seed + 0.5) / 2 ** 32; };
  const gauss = () => Math.sqrt(-2 * Math.log(rnd())) * Math.cos(2 * Math.PI * rnd());
  const shake = (lm, W, H) => { const s = 0.01 * Math.hypot((lm[P.eyeOutL].x - lm[P.eyeOutR].x) * W, (lm[P.eyeOutL].y - lm[P.eyeOutR].y) * H); return lm.map((p) => ({ x: p.x + (gauss() * s) / W, y: p.y + (gauss() * s) / H, z: p.z + (gauss() * s) / W })); };
  const W = 720, H = 1280, far = simulateLandmarks(vertices, { distanceMm: 1e6, f35: 26000, width: W, height: H });
  const ref = measure(far, W, H), refTilt = ref.extra.canthalTilt, canon = canonicalValues(vertices), expected = distanceSensitivity(vertices, 300);
  const one = {}, sw = {}; const add = (o, k, e) => { (o[k] ??= []).push(e); };
  for (let t = 0; t < trials; t++) { const m = measure(shake(far, W, H), W, H); FRONT_KEYS.forEach((k) => add(one, k, valueError(k, m.values[k], ref.values[k]))); add(one, "canthalTilt", m.extra.canthalTilt - refTilt); }
  for (let t = 0; t < sweeps; t++) {
    const fr = Array.from({ length: 40 }, (_, i) => ({ lm: shake(simulateLandmarks(vertices, { distanceMm: 300 + (300 * (i + rnd())) / 40, width: W, height: H }), W, H), W, H, quality: 1 }));
    const r = extrapolateUndistorted(fr, { expected }); FRONT_KEYS.forEach((k) => add(sw, k, valueError(k, r[k].value, canon[k])));
  }
  const rms = (a) => Math.sqrt(a.reduce((s, v) => s + v * v, 0) / a.length);
  return Object.fromEntries([...FRONT_KEYS, "canthalTilt"].map((k) => [k, [one, sw].map((o) => (o[k] ? +rms(o[k]).toPrecision(2) : null))]));
}
if (import.meta.url === pathToFileURL(process.argv[1]).href) console.log(JSON.stringify(measureNoise()));
