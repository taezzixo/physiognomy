// 촬영 거리를 모르는 사진·신뢰도·표시 문장 테스트:  node tests/focal-trust.test.mjs
// 표준 얼굴을 망원으로 멀리서 찍고 잘라 낸 사진(행사장 사진 상황)과 30cm 셀카를 만들어, 잘못된 보정이 걸리지 않는지 본다.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { analyzePhoto, canonicalValues, combine, distanceSensitiveItems, interpret, simulateLandmarks, MIN_ITEM_CONF } from "../app/engine.js";
import { focalTrust } from "../app/exif.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const J = (p) => JSON.parse(readFileSync(root + p, "utf8"));
const { vertices } = J("app/config/canonical_face.json");
const bindings = J("app/data/bindings.json");
const rulesById = Object.fromEntries(J("app/data/rules.json").map((r) => [r.rule_id, r]));
const remediesById = Object.fromEntries(J("app/data/remedies.json").map((r) => [r.remedy_id, r]));
const canon = canonicalValues(vertices);
const sensitive = distanceSensitiveItems(vertices, bindings.items);
const prof = { sex: "F", age: "20-39" };
let fail = 0;
const check = (ok, msg) => { console.log(`${ok ? "통과" : "실패"}  ${msg}`); if (!ok) fail++; };

// 1) 초점거리 신뢰 판정
const ex = (o) => ({ focal35: 26, pixelW: 4032, pixelH: 3024, ...o });
check(focalTrust(ex(), 4032, 3024).ok, "원본 사진은 믿는다");
check(focalTrust(ex(), 3024, 4032).ok, "세로로 돌린 원본도 믿는다");
check(focalTrust(ex(), 1280, 960).ok, "같은 비율로 줄인 사진은 믿는다");
check(!focalTrust(ex(), 1500, 1500).ok, "잘라 낸 사진은 믿지 않는다");
check(!focalTrust(ex({ pixelW: 723, pixelH: 1039 }), 723, 1039).ok, "자른 뒤 EXIF 크기까지 고쳐 쓴 사진은 믿지 않는다");
check(!focalTrust(ex({ focal35: null }), 4032, 3024).ok, "초점거리가 없으면 믿지 않는다");
check(!focalTrust(ex({ pixelW: null }), 4032, 3024).ok, "원본 크기가 없으면 믿지 않는다");
check(!focalTrust(null, 4032, 3024).ok, "EXIF가 없으면 믿지 않는다");

// 얼굴 사진 한 장. crop: 얼굴 폭이 화면의 40%가 되게 가운데를 잘라 낸다
function shot({ distanceMm, f35, crop = false, exif = null, stats = null }) {
  let W = 3024, H = 4032;
  let lm = simulateLandmarks(vertices, { distanceMm, width: W, height: H, f35 });
  if (crop) {
    const fw = (Math.max(...lm.map((p) => p.x)) - Math.min(...lm.map((p) => p.x))) * W;
    const k = fw / 0.4 / W;
    lm = lm.map((p) => ({ x: (p.x - 0.5) / k + 0.5, y: (p.y - 0.5) / k + 0.5, z: p.z / k }));
    W *= k; H *= k;
  }
  return analyzePhoto({ faceLandmarks: [lm] }, W, H, stats, "front", bindings, prof, canon, { exif, sensitive, fileW: W, fileH: H });
}
const rowsOf = (...ph) => Object.fromEntries(combine(ph, bindings, prof, canon).rows.map((r) => [r.id, r]));

// 2) 3m에서 200mm로 찍어 잘라 낸 사진: 예전에는 30cm대 셀카로 보고 얼굴 길이를 15% 깎았다
const tele = shot({ distanceMm: 3000, f35: 200, crop: true });
check(!tele.face.m.corrected, "망원·잘린 사진은 보정하지 않는다");
check(Math.abs(tele.face.m.values.faceIndex / canon.faceIndex - 1) < 0.03, `망원 사진의 얼굴 길이비가 모형과 3% 안 (차이 ${((tele.face.m.values.faceIndex / canon.faceIndex - 1) * 100).toFixed(1)}%)`);
check(!tele.issues.some((i) => /가까이|가까워/.test(i.text)), "거리를 모르는 사진에 '가깝다'고 하지 않는다");
const t = rowsOf(tele);
check(t.faceIndex.hold && t.faceIndex.hold.kind === "distance", "보정 전·후 구간이 다른 얼굴형은 보류");
check(!t.thirds.hold, "거리에 둔감한 중정:하정은 읽는다");

// 3) 원본 EXIF가 있는 30cm 셀카는 지금처럼 보정한다
const selfie = shot({ distanceMm: 300, f35: 26, exif: { focal35: 26, pixelW: 4032, pixelH: 3024 } });
check(selfie.face.m.corrected, "EXIF가 온전한 셀카는 보정한다");
check(Math.abs(selfie.face.m.values.noseWidth / canon.noseWidth - 1) < 0.01, "보정한 콧방울 너비가 모형과 1% 안");
check(!Object.values(rowsOf(selfie)).some((r) => r.hold && r.hold.kind === "distance"), "EXIF가 온전하면 거리 보류가 없다");

// 4) EXIF가 지워진 같은 셀카: 부풀어 오른 코를 '풍성한 편'으로 단정하지 않는다
const bare = shot({ distanceMm: 300, f35: 26 });
const b = rowsOf(bare);
check(!!b.faceIndex.hold, "EXIF 없는 30cm 셀카의 얼굴형은 보류");
check(Math.abs(bare.face.m.altValues.faceIndex / canon.faceIndex - 1) < 0.02, "실제 값이 두 계산 사이에 있다");

// 5) 거리를 아는 사진이 함께 있으면 그것으로 읽는다
const both = rowsOf(bare, selfie);
check(!both.faceIndex.hold && both.faceIndex.n === 1, "믿을 수 있는 사진이 있으면 보류를 푼다");

// 6) 신뢰도가 낮으면 강점·보완·얼굴 처방이 나오지 않는다
const goal = Object.keys(bindings.goals)[0];
const data = { rulesById, remediesById, bindings };
const poor = shot({ distanceMm: 1000, f35: 26, exif: { focal35: 26, pixelW: 4032, pixelH: 3024 }, stats: { sharpness: 5, brightness: 40, clipped: 0.4 } });
const lowRows = combine([poor], bindings, prof, canon).rows;
const low = interpret(lowRows, data, goal);
check(poor.score < MIN_ITEM_CONF, `흐리고 어두운 사진의 점수 ${poor.score} < ${MIN_ITEM_CONF}`);
check(low.strengths.length + low.improves.length + low.perspectives.length === 0, "낮은 신뢰도: 강점·보완·다른 관점 0건");
check(low.prescriptions.every((p) => p.reasons.every((r) => r.startsWith("목표("))), "낮은 신뢰도: 처방은 목표에서 나온 것만");
const good = interpret(combine([selfie], bindings, prof, canon).rows, data, goal);
check(good.strengths.length > 0, `좋은 사진: 강점 ${good.strengths.length}건`);

// 7) 결과에 연결된 규칙은 모두 표시용 문장이 있다
const linked = new Set(bindings.items.flatMap((i) => Object.values(i.cats).map((c) => c.rule)).filter(Boolean));
check([...linked].every((id) => rulesById[id].display_ok && rulesById[id].display_text), `연결 규칙 ${linked.size}개 모두 표시용 문장이 있음`);

console.log(fail ? `\n실패 ${fail}건` : "\n모두 통과");
process.exit(fail ? 1 : 0);
