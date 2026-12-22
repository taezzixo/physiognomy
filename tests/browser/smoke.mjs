// 화면 테스트: 실제 Chrome에서 앱을 열고 얼굴 인식 모델까지 불러온 뒤, 표준 얼굴 모형의 기준점을 넣어 결과 화면을 확인한다.
//   npm i --no-save playwright-core && node tests/browser/smoke.mjs     (사람 사진은 쓰지 않는다)
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
const app = fileURLToPath(new URL("../../app/", import.meta.url));
const MIME = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".wasm": "application/wasm" };
const srv = createServer(async (q, r) => { try { const p = normalize(decodeURIComponent(new URL(q.url, "http://x").pathname)); const b = await readFile(join(app, p === "/" ? "index.html" : p)); r.writeHead(200, { "content-type": MIME[extname(p)] || (p === "/" ? "text/html" : "application/octet-stream") }); r.end(b); } catch { r.writeHead(404); r.end(); } });
await new Promise((ok) => srv.listen(0, "127.0.0.1", ok));
let fail = 0; const check = (ok, m) => { console.log(`${ok ? "통과" : "실패"}  ${m}`); if (!ok) fail++; };
const b = await chromium.launch({ channel: "chrome", args: ["--no-sandbox"] });
try {
  const pg = await b.newPage({ viewport: { width: 420, height: 900 } });
  const errs = []; pg.on("pageerror", (e) => errs.push(String(e)));
  await pg.goto(`http://127.0.0.1:${srv.address().port}/`);
  await pg.waitForFunction(() => window.__gw && window.__gw.landmarker, null, { timeout: 90000 });
  check(true, "데이터와 얼굴 인식 모델을 불러온다");
  const png = Buffer.from(await pg.evaluate(async () => { // 무늬만 있는 사진
    const c = document.createElement("canvas"); c.width = 960; c.height = 1280; const x = c.getContext("2d");
    for (let i = 0; i < 960; i += 8) for (let j = 0; j < 1280; j += 8) { const v = 90 + ((i * 7 + j * 13) % 90); x.fillStyle = `rgb(${v},${v},${v})`; x.fillRect(i, j, 8, 8); }
    return c.toDataURL("image/png").split(",")[1];
  }), "base64");
  await pg.evaluate(() => document.querySelector("input[name=mode][value=upload]").click());
  const up = async () => { await pg.evaluate(() => { window.__gw.slots[0].photo = null; }); await pg.setInputFiles("#slots input >> nth=0", { name: "t.png", mimeType: "image/png", buffer: png }); await pg.waitForFunction(() => window.__gw.slots[0].photo, null, { timeout: 30000 }); };
  await up();
  check(await pg.evaluate(() => !window.__gw.slots[0].photo.ok), "얼굴이 없는 사진은 거절한다");
  await pg.evaluate(async () => {
    const e = await import("./engine.js"); const { vertices } = await (await fetch("./config/canonical_face.json")).json();
    const lm = e.simulateLandmarks(vertices, { distanceMm: 1000, width: 960, height: 1280, f35: 60 });
    window.__gw.landmarker.detect = () => ({ faceLandmarks: [lm], faceBlendshapes: [], facialTransformationMatrixes: [] });
  });
  await up();
  const t = await pg.evaluate(() => ({ ok: window.__gw.slots[0].photo.ok, info: document.querySelector("#photo-info").textContent, cards: [...document.querySelectorAll("#strengths, #perspectives")].map((x) => x.textContent).join(" "), n: document.querySelectorAll("#strengths article, #perspectives article").length, body: !document.querySelector("#body").hidden, rows: document.querySelectorAll("#measures .m-row").length }));
  check(t.ok && t.body && t.rows > 10, `결과 화면이 나온다 (측정 ${t.rows}줄, 카드 ${t.n}장)`);
  check(t.n > 0, "강점이나 다듬을 곳 카드가 있다");
  check(/촬영 거리를 몰라요/.test(t.info), "거리를 모르는 사진이라고 알린다");
  const bad = t.cards.match(/수명|단명|요절|죽음|처자|부모|빈천|가난|여의|교활|재앙|전통 판정|undefined|NaN/g);
  check(!bad, `결과 카드에 금지 낱말이 없다 ${bad || ""}`);
  await pg.click(".tabs button[data-tab=dict]");
  check((await pg.locator("#dict-list article").count()) > 0, "도감 탭이 열린다");
  check(!errs.length, `화면 오류가 없다 ${errs.join(" / ")}`);
} finally { await b.close(); srv.close(); }
console.log(fail ? `\n실패 ${fail}건` : "\n모두 통과");
process.exit(fail ? 1 : 0);
