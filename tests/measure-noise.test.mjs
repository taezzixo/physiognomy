// 경계 완충대 표(MEASURE_SD)가 지금 엔진으로 다시 계산한 값과 맞는지:  node tests/measure-noise.test.mjs
import { MEASURE_SD } from "../app/engine.js";
import { measureNoise } from "../quality/measure-noise.mjs";
const now = measureNoise(); let fail = 0;
for (const [k, v] of Object.entries(now)) v.forEach((x, i) => { const t = MEASURE_SD[k][i]; if (x === null && t === null) return; if (!(Math.abs(x / t - 1) <= 0.15)) { fail++; console.log(`실패 ${k}[${i}] 표 ${t}, 계산 ${x}`); } });
console.log(fail ? `실패 ${fail}건: node quality/measure-noise.mjs 결과로 표를 고치세요` : "통과: MEASURE_SD 표가 계산값과 15% 안");
process.exit(fail ? 1 : 0);
