// 성별 전용 규칙 테스트:  node tests/sex-scope.test.mjs
// 남성 전용 규칙(FORE-04 인당 현침문·미간 협착)이 걸린 판독(미간이 좁은 편)이
//  - 남성이면 '다른 관점' 규칙과 처방으로 나오고
//  - 여성이면 규칙·처방이 빠지고 원전 판단 없는 문장만 남아야 한다.
// 그리고 지금 앱이 쓰는 모든 판독 규칙의 sex_scope 값이 공통·남성·여성 중 하나여야 한다.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { applySexScope, ruleFitsSex, interpret } from "../app/engine.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const J = (p) => JSON.parse(readFileSync(root + p, "utf8"));
const rules = J("app/data/rules.json"), remedies = J("app/data/remedies.json"), bindings = J("app/data/bindings.json");
const data = { bindings, rulesById: Object.fromEntries(rules.map((r) => [r.rule_id, r])), remediesById: Object.fromEntries(remedies.filter((r) => r.active !== false).map((r) => [r.remedy_id, r])) };
let fail = 0;
const check = (ok, msg) => { if (!ok) { fail++; console.log("  실패:", msg); } };

const item = bindings.items.find((i) => i.id === "intercanthal");
const cat = item.cats.low;
check(cat.rule === "FORE-04" && data.rulesById["FORE-04"].sex_scope === "남성", "시험 전제(미간 좁음 → 남성 전용 FORE-04)가 바뀜");
const rows = [{ id: item.id, item, cat, category: "low", confidence: 70, value: 1.1 }];

const m = interpret(applySexScope(rows, data.rulesById, "M"), data, "daily");
check(m.perspectives.some((e) => e.rule.rule_id === "FORE-04"), "남성인데 FORE-04가 다른 관점에 없음");
const f = interpret(applySexScope(rows, data.rulesById, "F"), data, "daily");
check(!f.perspectives.some((e) => e.rule.rule_id === "FORE-04"), "여성인데 FORE-04가 다른 관점에 나옴");
check(!f.prescriptions.some((p) => p.reasons.some((r) => r.includes("미간"))), "여성인데 미간 때문에 처방이 붙음");
const fr = applySexScope(rows, data.rulesById, "F")[0];
check(fr.cat.rule === null && fr.cat.role === "describe" && fr.cat.reading === "미간이 좁은 편입니다." && fr.cat.sexSkipped === "남성", "여성 판독 문장·역할이 기대와 다름");
check(applySexScope(rows, data.rulesById, "M")[0] === rows[0], "남성이면 판독을 그대로 둬야 함");
check(rows[0].cat.rule === "FORE-04", "원래 판독을 바꿔 버림");

check(ruleFitsSex({ sex_scope: "공통" }, "F") && ruleFitsSex({}, "M") && ruleFitsSex({ sex_scope: "여성" }, "F") && !ruleFitsSex({ sex_scope: "여성" }, "M"), "ruleFitsSex 판정이 틀림");
const used = new Set(bindings.items.flatMap((i) => Object.values(i.cats || {}).map((c) => c.rule).filter(Boolean)));
for (const id of used) check(["공통", "남성", "여성", undefined, ""].includes(data.rulesById[id] && data.rulesById[id].sex_scope), `${id}의 sex_scope 값이 이상함`);

if (fail) { console.log(`실패 ${fail}건`); process.exit(1); }
console.log(`통과: 남성 전용 규칙 FORE-04가 남성에게만 나오고, 여성은 규칙·처방 없이 판독 문장만. 앱이 쓰는 규칙 ${used.size}개 sex_scope 정상`);
