// 합격 판정:  node quality/gate.mjs synthetic|realphoto   → 기준(quality/gate.json) 미달이면 종료 코드 1
import { appendFileSync, existsSync, mkdtempSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { fingerprint } from "./realphoto.mjs";
const here = fileURLToPath(new URL(".", import.meta.url));
const kind = process.argv[2];
const rules = JSON.parse(readFileSync(here + "gate.json", "utf8"))[kind];
if (!rules) { console.error("synthetic 또는 realphoto를 적어 주세요"); process.exit(2); }
let result = {}, stale = "";
if (kind === "synthetic") {
  const f = join(mkdtempSync(join(tmpdir(), "bench-")), "b.json");
  const env = { ...process.env }; delete env.BENCH_SEED; // 판정은 정해 둔 얼굴로만
  execFileSync("node", [here + "benchmark.mjs", "--json", f], { env });
  result = JSON.parse(readFileSync(f, "utf8")).result;
} else if (!existsSync(here + "realphoto.json")) stale = "실제 사진 측정 기록이 없음";
else {
  const r = JSON.parse(readFileSync(here + "realphoto.json", "utf8"));
  result = r.result;
  if (r.engine !== fingerprint()) stale = "측정 뒤에 엔진이나 기준값이 바뀜. quality/README.md대로 실제 사진을 다시 재야 함";
}
const pct = (k, v) => (v === null || v === undefined || !isFinite(v) ? "잴 수 없음" : k === "min_photos" ? `${v}장` : `${(v * 100).toFixed(1)}%`);
let fail = stale ? 1 : 0;
const lines = [`### ${kind === "synthetic" ? "가상 얼굴 성능 기준" : "실제 사진 성능 기준"}`, "", "| 지표 | 결과 | 기준 | 판정 |", "| --- | --- | --- | --- |"];
for (const [k, r] of Object.entries(rules)) {
  const v = result[k];
  const ok = typeof v === "number" && isFinite(v) && (r.min === undefined || v >= r.min) && (r.max === undefined || v <= r.max);
  if (!ok) fail++;
  lines.push(`| ${r.label} | ${pct(k, v)} | ${r.min !== undefined ? `${pct(k, r.min)} 이상` : `${pct(k, r.max)} 이하`} | ${ok ? "통과" : "**미달**"} |`);
}
if (stale) lines.push("", `**${stale}**`);
lines.push("", fail ? `미달 ${fail}건 → 배포하지 않음` : "모두 통과");
console.log(lines.join("\n"));
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join("\n") + "\n");
process.exit(fail ? 1 : 0);
