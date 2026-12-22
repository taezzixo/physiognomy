// 성별 기준 테스트:  node tests/sex-norms.test.mjs
// 같은 얼굴(측정값)을 여성·남성으로 바꿔 combine()에 넣고, 항목별 보정값·구간이 어떻게 달라지는지 본다.
//  1) 보정값(표준 얼굴 고정점 기준)은 성별과 상관없이 같아야 한다.
//  2) 남성 범위가 있는 항목은 범위만 바뀌므로, 여성 범위 끝 근처 얼굴은 남녀 구간이 달라져야 한다.
//  3) 예전 방식(고른 성별 범위 가운데에 맞춤)으로는 남녀 구간이 거의 같았음을 함께 보여 준다.
// 기준 미달이면 종료 코드 1.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { canonicalValues, combine } from "../app/engine.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const { vertices } = JSON.parse(readFileSync(root + "app/config/canonical_face.json", "utf8"));
const bindings = JSON.parse(readFileSync(root + "app/data/bindings.json", "utf8"));
const canon = canonicalValues(vertices);
const mid = ([a, b]) => (a + b) / 2;
const at = (t, age) => (t ? t[age] || t["20-39"] : undefined);
const rangeOf = (item, sex, age) => (item.ranges ? item.ranges[sex] : item.rangesByAge ? at(item.rangesByAge[sex], age) : undefined);
const scaleItems = bindings.items.filter((i) => i.calib === "scale" && (i.ranges || i.rangesByAge));

const refOf = (item) => item.photoRef ?? canon[item.id]; // 실사진 기준값이 있으면 모형 값 대신
let fail = 0;
const check = (ok, msg) => { if (!ok) { fail++; console.log("  실패:", msg); } };

// 1) 남성 기준치가 빠진 항목
const missingM = scaleItems.filter((i) => !rangeOf(i, "M", "20-39")).map((i) => i.id);
console.log("남성 기준치가 없는 비율 항목:", missingM.join(", ") || "없음");
check(missingM.length <= 1 && (!missingM.length || missingM[0] === "thirds"), "thirds 말고도 남성 범위가 빠진 항목이 있음");

// 얼굴 하나 = 항목별 '보정 후 값'을 정해 두고, 보정 전 값으로 되돌려 사진 기록을 만든다.
// 보정은 v × (고정점 ÷ 모형값)이므로 보정 전 값 = 보정 후 값 × 모형값 ÷ 고정점.
function anchor(item, age) {
  const ms = ["F", "M"].map((s) => rangeOf(item, s, age)).filter(Boolean).map(mid);
  return ms.reduce((a, b) => a + b, 0) / ms.length;
}
function photoFor(target, age) {
  const values = { ...canon };
  for (const item of scaleItems) if (target[item.id] !== undefined) values[item.id] = (target[item.id] * refOf(item)) / anchor(item, age);
  return { ok: true, slot: "front", score: 90, block: new Set(), face: { m: { values, extra: { canthalTilt: -1, thirdsParts: { upper: 30, middle: 36, lower: 34 } } } } };
}
// 예전 방식: 보정 고정점 = 고른 성별 범위의 가운데
function oldCategory(item, rawV, sex, age) {
  const r = rangeOf(item, sex, age) || rangeOf(item, "F", age);
  const v = rawV * (mid(r) / refOf(item));
  return v < r[0] ? "low" : v > r[1] ? "high" : "mid";
}
const KO = { low: "작은 편", mid: "보통", high: "큰 편", long_and_level: "보통" };

const faces = {
  "여성 평균 얼굴(각 항목 여성 범위 가운데)": (age) => Object.fromEntries(scaleItems.map((i) => [i.id, mid(rangeOf(i, "F", age))])),
  "남성 평균 얼굴(각 항목 남성 범위 가운데)": (age) => Object.fromEntries(scaleItems.map((i) => [i.id, mid(rangeOf(i, "M", age) || rangeOf(i, "F", age))])),
  "표준 얼굴 모형 그대로": (age) => Object.fromEntries(scaleItems.map((i) => [i.id, anchor(i, age)])),
};

let newDiffTotal = 0, oldDiffTotal = 0;
for (const age of ["20-39", "40-59"]) {
  for (const [name, make] of Object.entries(faces)) {
    const p = photoFor(make(age), age);
    const rowsF = combine([p], bindings, { sex: "F", age }, canon).rows;
    const rowsM = combine([p], bindings, { sex: "M", age }, canon).rows;
    console.log(`\n[${age}] ${name}`);
    console.log("  항목            보정값   여성 범위       → 구간 | 남성 범위       → 구간 | 예전 여/남");
    for (const item of scaleItems) {
      const f = rowsF.find((r) => r.id === item.id), m = rowsM.find((r) => r.id === item.id);
      check(Math.abs(f.value - m.value) < 1e-12, `${item.id}: 보정값이 성별에 따라 다름`);
      const raw = p.face.m.values[item.id];
      const of = oldCategory(item, raw, "F", age), om = oldCategory(item, raw, "M", age);
      const fr = f.range.map((x) => x.toFixed(3)).join("~"), mr = m.range.map((x) => x.toFixed(3)).join("~");
      const diff = f.category !== m.category;
      if (diff) newDiffTotal++;
      if (of !== om) oldDiffTotal++;
      console.log(`  ${item.id.padEnd(14)} ${f.value.toFixed(3)}  ${fr} → ${KO[f.category].padEnd(4)} | ${mr} → ${KO[m.category].padEnd(4)} | ${KO[of]}/${KO[om]}${diff ? "  ◀ 성별로 달라짐" : ""}`);
      if (diff) {
        const wf = f.cat ? f.cat.word : "-", wm = m.cat ? m.cat.word : "-";
        console.log(`                 해석: 여성 '${wf}' / 남성 '${wm}'`);
      }
    }
  }
}
console.log(`\n성별을 바꿨을 때 구간이 달라진 경우: 새 방식 ${newDiffTotal}건, 예전 방식 ${oldDiffTotal}건`);
check(newDiffTotal >= 6, "새 방식에서 성별 차이가 너무 적음");
check(newDiffTotal > oldDiffTotal, "새 방식이 예전보다 성별 차이를 더 잘 반영하지 못함");

// 2) 남성 평균 얼굴은 남성 기준으로 모두 '보통'이어야 한다 (thirds 제외)
for (const age of ["20-39", "40-59"]) {
  const p = photoFor(faces["남성 평균 얼굴(각 항목 남성 범위 가운데)"](age), age);
  for (const r of combine([p], bindings, { sex: "M", age }, canon).rows) {
    if (!scaleItems.some((i) => i.id === r.id)) continue;
    check(r.category === "mid" || r.category === "long_and_level", `[${age}] 남성 평균 얼굴 ${r.id}가 남성 기준으로 '${r.category}'`);
  }
}

console.log(fail ? `\n실패 ${fail}건` : "\n모두 통과");
process.exit(fail ? 1 : 0);
