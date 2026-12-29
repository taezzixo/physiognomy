// 관상도감 카메라 가이드 촬영
//   1/3 정면 촬영: 거리·위치·각도·표정·밝기·선명도를 실시간으로 재서 한 줄로 안내하고, 모두 맞은 채 1초 지나면 저절로 찍는다.
//       가까운 셀카는 코·입이 크게 찍히므로(원근 왜곡) 물러나서 찍게 하고, 얼굴이 작아지면 2배 확대를 쓰게 한다.
//   2/3 굴곡 측정: Face ID 화면처럼 고개를 천천히 원을 그리며 돌리면 얼굴 둘레 고리가 방향별로 채워진다.
//       선명한 프레임에서만 굴곡(코 높이·광대·턱 돌출 등) 숫자를 뽑는다. 이 값은 기록만 하고 판독 점수에는 넣지 않는다.
//   3/3 확인: 정면 썸네일·품질, 굴곡 측정 결과, [다시 찍기]·[분석하기]
// 영상·프레임은 이 기기 안에서 숫자(기준점)만 뽑고 버린다. 서버로 보내거나 저장하지 않는다.
// 계산은 engine.js의 순수 함수(liveChecks·frameQuality·burstToPhoto·headDirection·ringSector·curvatureOf·summarizeCurvature)를 쓴다.

import {
  measure, poseFrom, estimateDistance, liveChecks, frameQuality, burstToPhoto, guideShape, headDirection,
  ringSector, sectorWord, curvatureOf, summarizeCurvature, LIVE,
} from "./engine.js";

// 카메라 권한을 잘 못 다루는 앱 안 브라우저(카카오톡·네이버·인스타그램·페이스북·라인·밴드 등)
export function inAppBrowser(ua = "") {
  const rules = [
    [/KAKAOTALK/i, "카카오톡"], [/NAVER\(inapp|NAVER/i, "네이버 앱"], [/Instagram/i, "인스타그램"],
    [/FBAN|FBAV|FB_IAB/i, "페이스북"], [/\bLine\//i, "라인"], [/BAND\//i, "밴드"], [/DaumApps/i, "다음 앱"],
    [/everytimeApp/i, "에브리타임"], [/; wv\)/i, "앱 안 브라우저"],
  ];
  for (const [re, name] of rules) if (re.test(ua)) return name;
  return null;
}

// 단계별 안내 문구. self: 혼자 찍기(전면, 본인에게), rear: 찍어주기(후면, 촬영자에게)
export const TEXT = {
  self: {
    front: "얼굴을 가이드 얼굴 모양에 맞추고 카메라를 똑바로 봐 주세요",
    hold: "좋아요. 웃지 말고 그대로 계세요. 곧 자동으로 찍혀요",
    shot: "정면을 찍었어요",
    ring: "이제 고개를 천천히 원을 그리며 돌려 주세요. 얼굴 둘레 고리가 다 채워지면 끝나요",
    more: "고개를 조금 더 크게 돌려 주세요",
    less: "조금 덜 돌려 주세요. 눈은 화면을 봐요",
    fast: "조금 더 천천히 돌려 주세요",
    left: (w) => `고개를 ${w}${ro(w)}도 천천히 돌려 주세요`,
    ringDone: "굴곡 측정을 마쳤어요. 결과를 확인해 주세요",
    ringPartial: "고리를 다 채우지 못했지만 여기까지 잰 값으로 마칠게요",
  },
  rear: {
    front: "한 걸음 뒤로 가서 찍히는 분 얼굴을 가이드 얼굴 모양에 맞춰 주세요",
    hold: "좋아요. 찍히는 분이 웃지 말고 그대로 있게 해 주세요. 곧 자동으로 찍혀요",
    shot: "정면을 찍었어요",
    ring: "이제 찍히는 분이 고개를 천천히 원을 그리며 돌리게 해 주세요. 얼굴 둘레 고리가 다 채워지면 끝나요",
    more: "찍히는 분이 고개를 조금 더 크게 돌리게 해 주세요",
    less: "찍히는 분이 조금 덜 돌리게 해 주세요",
    fast: "찍히는 분이 조금 더 천천히 돌리게 해 주세요",
    left: (w) => `찍히는 분이 고개를 자기 ${w}${ro(w)}도 돌리게 해 주세요`,
    ringDone: "굴곡 측정을 마쳤어요. 결과를 확인해 주세요",
    ringPartial: "고리를 다 채우지 못했지만 여기까지 잰 값으로 마칠게요",
  },
};

const ro = (w) => (/쪽$/.test(w) ? "으로" : "로"); // 방향 말 뒤 조사: 왼쪽으로 · 위로
const STEPS = { front: "1/3 정면 촬영", ring: "2/3 굴곡 측정", review: "3/3 확인" };
const FRONT_OK_MS = 1000; // 모든 조건을 이만큼 지키면 자동 촬영
const BURST = { min: 5, max: 20 }; // 지키는 동안 모은 프레임 수
const REPEAT_MS = 2000;
const WORK_MAX = 1280; // 분석 캔버스 긴 변 상한(느린 기기 보호)

const $ = (s, el) => el.querySelector(s);
const copyLm = (lm) => lm.map((p) => ({ x: p.x, y: p.y, z: p.z }));
const blend = (cats) => Object.fromEntries((cats || []).map((c) => [c.categoryName, c.score]));

export class CaptureSession {
  // root: #cam-panel, imageStats: app.js의 imageStats(canvas, lm), context(): { bindings, profile, canon, sensitive, canonCurve }
  // onDone({ front: { photo, canvas }, sides: [], curvature }), onFallback(text): 업로드 방식으로 넘길 때
  constructor({ root, imageStats, context, onDone, onFallback }) {
    Object.assign(this, { root, imageStats, context, onDone, onFallback });
    this.video = $("#cam-video", root);
    this.guide = $("#cam-guide", root);
    this.work = document.createElement("canvas");
    this.wctx = this.work.getContext("2d", { willReadFrequently: true });
    this.voice = true;
    this.facing = "user";
    this.running = false;
    this.landmarker = null;
    this.spoken = new Map();
    this.lastSpeakAt = 0;
    this.fps = { n: 0, t0: 0, value: 0, proc: 0 };
    this.zoom = 1; // 화면 확대 배율(1·2). hwZoom: 카메라가 직접 확대, digital: 영상 가운데를 잘라 확대
    this.hwZoom = 1;
    this.digital = 1;
    this.focal35 = 26;
  }

  get rear() { return this.facing === "environment"; }
  get text() { return this.rear ? TEXT.rear : TEXT.self; }

  // ---------- 카메라·모델 ----------
  async start(facing = this.facing) {
    this.facing = facing;
    const app = inAppBrowser(navigator.userAgent);
    if (app) return this.fallback(`${app} 안에서는 카메라가 잘 열리지 않아요. 오른쪽 위 메뉴에서 'Safari로 열기'나 '다른 브라우저로 열기'를 누르거나, 아래에서 사진을 올려 주세요.`);
    if (!window.isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      return this.fallback("이 브라우저에서는 카메라를 쓸 수 없어요. 사진으로 올려 주세요.");
    }
    this.setStep("카메라를 켜는 중…", "");
    this.speakUnlock();
    try {
      // 멀리서 2배로 확대해도 얼굴이 선명하도록 가능하면 큰 해상도로 받는다(분석은 긴 변 1280px 안에서)
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: this.facing, width: { ideal: 1920 }, height: { ideal: 1080 } } });
    } catch (err) {
      console.warn(err);
      const name = err && err.name;
      if (name === "NotAllowedError" || name === "SecurityError") return this.fallback("카메라 권한이 꺼져 있어요. 브라우저 설정에서 카메라를 허용하거나, 사진으로 올려 주세요.");
      if (name === "NotFoundError" || name === "OverconstrainedError" || name === "DevicesNotFoundError") return this.fallback("이 기기에서 카메라를 찾지 못했어요. 사진으로 올려 주세요.");
      if (name === "NotReadableError") return this.fallback("다른 앱이 카메라를 쓰고 있어요. 그 앱을 닫고 다시 해 보거나, 사진으로 올려 주세요.");
      return this.fallback("카메라를 열지 못했어요. 사진으로 올려 주세요.");
    }
    this.track = this.stream.getVideoTracks()[0];
    const st = this.track && this.track.getSettings ? this.track.getSettings() : {};
    // 영상에는 EXIF가 없다. 폰 1배 카메라 26mm 상당으로 가정하고, 확대 배율을 곱한다.
    this.baseZoom = st.zoom && st.zoom > 0 ? st.zoom : 1;
    this.root.classList.toggle("mirror", this.facing === "user");
    this.video.srcObject = this.stream;
    this.video.muted = true;
    this.video.setAttribute("playsinline", "");
    try { await this.video.play(); } catch (err) { console.warn(err); }
    try {
      if (!this.landmarker) this.landmarker = await this.loadLandmarker();
    } catch (err) {
      console.error(err);
      this.stopStream();
      return this.fallback("얼굴 인식 모델을 불러오지 못했어요. 사진으로 올려 주세요.");
    }
    await this.setZoom(1);
    this.root.classList.add("live");
    this.reset();
    this.running = true;
    this.raf = requestAnimationFrame((t) => this.tick(t));
    return true;
  }

  async loadLandmarker() {
    const { FilesetResolver, FaceLandmarker } = await import("./vendor/mediapipe/vision_bundle.mjs");
    const fileset = await FilesetResolver.forVisionTasks("./vendor/mediapipe/wasm");
    const make = (delegate) => FaceLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: "./models/face_landmarker.task", delegate },
      runningMode: "VIDEO", numFaces: 2,
      minFaceDetectionConfidence: 0.6, minFacePresenceConfidence: 0.6, minTrackingConfidence: 0.6,
      outputFaceBlendshapes: true, outputFacialTransformationMatrixes: true,
    });
    try {
      const lmk = await make("GPU");
      this.delegate = "GPU";
      return lmk;
    } catch (err) {
      console.warn("GPU delegate 실패, CPU로", err);
      this.delegate = "CPU";
      return make("CPU");
    }
  }

  // 확대: 카메라가 직접 확대할 수 있으면 그것을 쓰고, 아니면 영상 가운데 절반을 잘라 확대한다(원근은 거리로만 정해지므로 같은 효과).
  async setZoom(level) {
    this.zoom = level;
    this.hwZoom = 1;
    this.digital = level;
    const caps = this.track && this.track.getCapabilities ? this.track.getCapabilities() : {};
    if (caps && caps.zoom && caps.zoom.max >= this.baseZoom * level) {
      try {
        await this.track.applyConstraints({ advanced: [{ zoom: this.baseZoom * level }] });
        this.hwZoom = level;
        this.digital = 1;
      } catch (err) { console.warn("카메라 확대 실패, 잘라서 확대", err); }
    }
    this.focal35 = 26 * level;
    const d = this.digital;
    this.video.style.transform = d > 1 ? `scale(${this.facing === "user" ? -d : d}, ${d})` : "";
    const btn = $("#cam-zoom", this.root);
    if (btn) {
      btn.textContent = level > 1 ? "1배로 보기" : "2배 확대";
      btn.setAttribute("aria-pressed", String(level > 1));
    }
    this.okSince = null;
    this.hold = [];
  }

  toggleZoom() {
    if (this.stage === "front") return this.setZoom(this.zoom > 1 ? 1 : 2);
  }

  fallback(text) {
    this.running = false;
    this.root.classList.remove("live");
    if (this.onFallback) this.onFallback(text);
    return false;
  }

  stopStream() {
    if (this.stream) this.stream.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.track = null;
    this.video.srcObject = null;
  }

  stop() {
    this.running = false;
    cancelAnimationFrame(this.raf);
    this.stopStream();
    this.root.classList.remove("live");
    this.ring = null;
    this.hold = [];
    if (window.speechSynthesis) speechSynthesis.cancel();
  }

  async switchFacing(facing) {
    if (facing === this.facing) return;
    const was = this.running;
    this.stop();
    this.facing = facing;
    if (was) await this.start(facing);
  }

  // ---------- 단계 ----------
  reset() {
    this.stage = "front";
    this.okSince = null;
    this.hold = [];
    this.frameNo = 0;
    this.stats = null;
    this.statsAt = -1;
    this.frontRec = null;
    this.snapFront = null;
    this.ring = null;
    this.curvature = null;
    this.setStep(STEPS.front, this.text.front, true);
    this.setCount("");
    $("#cam-progress", this.root).hidden = true;
    $("#cam-skip", this.root).hidden = true;
    $("#cam-review", this.root).hidden = true;
    const z = $("#cam-zoom", this.root);
    if (z) z.hidden = false;
  }

  advance(stage) {
    this.stage = stage;
    if (navigator.vibrate) navigator.vibrate(60);
    const z = $("#cam-zoom", this.root);
    if (stage === "ring") {
      if (z) z.hidden = true;
      this.setCount("");
      this.ring = { filled: new Array(LIVE.ring.sectors).fill(false), samples: [], t0: null, last: null };
      $("#cam-progress", this.root).hidden = false;
      $("#cam-skip", this.root).hidden = false;
      this.setProgress(0);
      this.setStep(STEPS.ring, this.text.ring, true);
    } else if (stage === "review") {
      this.running = false;
      cancelAnimationFrame(this.raf);
      this.stopStream();
      this.root.classList.remove("live");
      if (z) z.hidden = true;
      $("#cam-skip", this.root).hidden = true;
      $("#cam-progress", this.root).hidden = true;
      this.curvature = this.ring ? this.buildCurvature() : null;
      this.ring = null; // 표본 숫자도 요약만 남기고 버린다
      this.setStep(STEPS.review, this.curvature && this.curvature.covered >= LIVE.ring.need ? this.text.ringDone : "", true);
      this.renderReview();
    }
  }

  tick(now) {
    if (!this.running) return;
    this.raf = requestAnimationFrame((t) => this.tick(t));
    const v = this.video;
    if (v.readyState < 2 || !v.videoWidth) return;
    // 처리 시간이 길면(느린 기기) 다음 프레임 몇 개는 건너뛴다
    if (this.nextAt && now < this.nextAt) return;
    if (v.currentTime === this.lastTime) return;
    this.lastTime = v.currentTime;
    // 잘라서 확대하면 영상 가운데만 분석 캔버스에 옮긴다
    const d = this.digital || 1;
    const sw = v.videoWidth / d, sh = v.videoHeight / d;
    const sx = (v.videoWidth - sw) / 2, sy = (v.videoHeight - sh) / 2;
    const k = Math.min(1, WORK_MAX / Math.max(sw, sh));
    const W = Math.round(sw * k), H = Math.round(sh * k);
    if (this.work.width !== W || this.work.height !== H) {
      this.work.width = W; this.work.height = H; this.guide.width = W; this.guide.height = H;
      // 미리보기 틀을 영상 비율에 맞춰 잘리는 곳이 없게 한다(가이드와 체크 기준이 같은 화면을 본다)
      const stage = this.video.parentElement;
      stage.style.aspectRatio = `${W} / ${H}`;
      stage.style.maxWidth = `calc(70vh * ${W} / ${H})`;
    }
    const t0 = performance.now();
    this.wctx.drawImage(v, sx, sy, sw, sh, 0, 0, W, H);
    let res;
    try {
      res = this.landmarker.detectForVideo(this.work, t0);
    } catch (err) {
      console.error(err);
      return;
    }
    const dt = performance.now() - t0;
    this.fps.proc = this.fps.proc ? 0.9 * this.fps.proc + 0.1 * dt : dt;
    this.nextAt = this.fps.proc > 45 ? performance.now() + Math.min(250, this.fps.proc * 0.6) : 0;
    this.countFps(t0);
    this.handle(res, W, H, t0);
  }

  countFps(t) {
    const f = this.fps;
    if (!f.t0) f.t0 = t;
    f.n++;
    if (t - f.t0 >= 1000) {
      f.value = (f.n * 1000) / (t - f.t0);
      f.n = 0; f.t0 = t;
      $("#cam-fps", this.root).textContent = `처리 ${f.value.toFixed(1)}fps · 프레임당 ${Math.round(f.proc)}ms · ${this.delegate}${this.zoom > 1 ? ` · ${this.zoom}배(${this.hwZoom > 1 ? "카메라" : "잘라서"})` : ""}`;
    }
  }

  faces(res, W, H) {
    return (res.faceLandmarks || []).map((lm, i) => {
      const m = measure(lm, W, H);
      const mtx = res.facialTransformationMatrixes && res.facialTransformationMatrixes[i] ? res.facialTransformationMatrixes[i].data : null;
      const b = blend(res.faceBlendshapes && res.faceBlendshapes[i] ? res.faceBlendshapes[i].categories : []);
      return {
        i, lm, m, pose: poseFrom(mtx, m.rawPoints),
        expr: {
          smile: Math.max(b.mouthSmileLeft || 0, b.mouthSmileRight || 0), jawOpen: b.jawOpen || 0,
          browDown: Math.max(b.browDownLeft || 0, b.browDownRight || 0), blink: Math.max(b.eyeBlinkLeft || 0, b.eyeBlinkRight || 0),
        },
      };
    }).sort((a, b) => b.m.faceW - a.m.faceW);
  }

  handle(res, W, H, now) {
    const faces = this.faces(res, W, H);
    this.frameNo++;
    // 밝기·선명도: 정면은 5프레임마다, 굴곡 측정은 고개가 움직여 흔들리기 쉬우니 2프레임마다(얼굴 영역만)
    const every = this.stage === "ring" ? 2 : 5;
    if (faces[0] && (this.frameNo % every === 0 || !this.stats)) { this.stats = this.imageStats(this.work, faces[0].lm); this.statsAt = this.frameNo; }
    const check = liveChecks({ faces, W, H, stats: this.stats, stage: this.stage, rear: this.rear, focal35: this.focal35, zoom: this.zoom });
    this.renderChecks(check);
    let dir = null;
    if (this.stage === "ring" && faces[0]) dir = headDirection(faces[0], W, H);
    this.drawGuide(W, H, check, faces[0], dir);
    if (this.stage === "front") this.stepFront(check, faces, W, H, now);
    else if (this.stage === "ring") this.stepRing(check, faces, dir, W, H, now);
  }

  // 모든 조건을 1초 지키면 자동 촬영. 지키는 동안의 프레임(기준점 숫자)을 모아 원근 보정 뒤 가운데 값을 쓴다.
  stepFront(check, faces, W, H, now) {
    if (!check.ok) {
      if (this.okSince !== null) this.setCount("");
      this.okSince = null; this.hold = [];
      this.say(check.hint);
      return;
    }
    const face = faces[0];
    if (this.okSince === null) { this.okSince = now; this.hold = []; this.say(this.text.hold); }
    const dist = estimateDistance(face.lm, W, H, { focal35: this.focal35 }, face.pose.yaw);
    this.hold.push({ lm: copyLm(face.lm), W, H, m: face.m, pose: face.pose, expr: face.expr, dist: { ...dist, source: "video" }, quality: frameQuality(face, this.stats) });
    if (this.hold.length > BURST.max) this.hold.shift();
    const left = FRONT_OK_MS - (now - this.okSince);
    this.setCount(left > 0 ? String(Math.max(1, Math.ceil(left / 1000))) : "");
    if (left <= 0 && this.hold.length >= BURST.min) this.capture();
  }

  capture() {
    const ctx = this.context();
    const frames = this.hold;
    const rep = [...frames].sort((a, b) => b.quality - a.quality)[0];
    const rec = burstToPhoto(frames, { rep, focal35: this.focal35, zoom: this.zoom, bindings: ctx.bindings, profile: ctx.profile, canon: ctx.canon, sensitive: ctx.sensitive, stats: this.stats });
    this.hold = [];
    this.okSince = null;
    this.setCount("");
    // 쓸 수 없는 사진이면(사람 얼굴 비율이 아님 등) 정면 단계에 머물며 이유를 알려 준다
    if (!rec.ok) { this.say(rec.issues[0].text, true); return; }
    this.frontRec = rec;
    this.snapFront = this.snapshot(this.snapFront); // 썸네일(메모리 안의 캔버스만)
    this.flash();
    this.say(this.text.shot, true);
    this.advance("ring");
  }

  // 고리 채우기: 고개 방향(좌우·상하)을 16칸으로 나눠, 그 방향에서 선명한 프레임을 하나 얻으면 칸이 채워진다.
  stepRing(check, faces, dir, W, H, now) {
    const rg = this.ring;
    if (rg.t0 === null) rg.t0 = now;
    const prev = rg.last;
    rg.last = dir ? { x: dir.x, y: dir.y, t: now } : null;
    const filledN = rg.filled.filter(Boolean).length;
    if (now - rg.t0 > LIVE.ring.timeoutMs && filledN >= LIVE.ring.partial) { this.say(this.text.ringPartial, true); this.advance("review"); return; }
    if (!dir) { this.say(check.hint); return; }
    const speed = prev && now > prev.t ? (Math.hypot(dir.x - prev.x, dir.y - prev.y) * 1000) / (now - prev.t) : 0;
    const bad = check.checks.find((c) => !c.ok && c.id !== "sharp");
    if (bad) { this.say(bad.hint); return; }
    if (dir.mag < LIVE.ring.min) { this.say(filledN ? this.nextDirHint(rg) : this.text.ring); return; }
    if (dir.mag > LIVE.ring.max) { this.say(this.text.less); return; }
    if (speed > LIVE.ring.maxSpeed) { this.say(this.text.fast); return; }
    const fresh = this.statsAt === this.frameNo;
    const sharpOk = this.stats ? this.stats.sharpness >= LIVE.sharp : true;
    if (!fresh) return; // 선명도를 잰 프레임만 쓴다
    if (!sharpOk) { this.say(check.hint || this.text.fast); return; }
    const sector = ringSector(dir);
    if (sector < 0) return;
    const face = faces[0];
    rg.samples.push({ sector, values: curvatureOf(face.lm, W, H), quality: frameQuality(face, this.stats) });
    if (rg.samples.length > 240) rg.samples.splice(0, rg.samples.length - 240);
    if (!rg.filled[sector]) {
      rg.filled[sector] = true;
      if (navigator.vibrate) navigator.vibrate(15);
    }
    const n = rg.filled.filter(Boolean).length;
    this.setProgress(n / LIVE.ring.need);
    if (n >= LIVE.ring.need) { this.say(this.text.ringDone, true); this.advance("review"); return; }
    this.say(this.nextDirHint(rg));
  }

  // 아직 빈 칸 중 지금 방향에서 가장 가까운 쪽을 말로 안내
  nextDirHint(rg) {
    const n = LIVE.ring.sectors;
    const cur = rg.last ? ringSector({ ...rg.last, mag: LIVE.ring.min + 1, angle: Math.atan2(rg.last.y, rg.last.x) }) : 0;
    let best = -1, bestD = Infinity;
    for (let i = 0; i < n; i++) {
      if (rg.filled[i]) continue;
      const d = Math.min(Math.abs(i - cur), n - Math.abs(i - cur));
      if (d < bestD) { bestD = d; best = i; }
    }
    return best < 0 ? this.text.ringDone : this.text.left(sectorWord(best));
  }

  buildCurvature() {
    const ctx = this.context();
    return summarizeCurvature(this.ring.samples, { filled: this.ring.filled, canonRef: ctx.canonCurve || null });
  }

  skipRing() { if (this.stage === "ring") this.advance("review"); }
  skipSide() { this.skipRing(); } // 예전 이름

  // 지금 작업 캔버스를 사진 크기 캔버스로 복사(메모리 안에서만)
  snapshot(reuse) {
    const c = reuse || document.createElement("canvas");
    c.width = this.work.width; c.height = this.work.height;
    c.getContext("2d").drawImage(this.work, 0, 0);
    return c;
  }

  // ---------- 결과 ----------
  renderReview() {
    const front = this.frontRec ? { photo: this.frontRec, canvas: this.snapFront } : null;
    this.result = { front, sides: [], curvature: this.curvature };
    const wrap = $("#cam-thumbs", this.root);
    const card = (canvas, name, lines, bad) => {
      const el = document.createElement("figure");
      el.className = "cam-thumb" + (bad ? " bad" : "") + (canvas ? "" : " text");
      if (canvas) {
        const img = document.createElement("img");
        img.alt = name;
        img.src = canvas.toDataURL("image/jpeg", 0.8);
        if (this.facing === "user") img.classList.add("mirror");
        el.append(img);
      }
      const cap = document.createElement("figcaption");
      const b = document.createElement("b");
      b.textContent = name;
      cap.append(b);
      lines.forEach((t) => { const s = document.createElement("span"); s.textContent = t; cap.append(s); });
      el.append(cap);
      return el;
    };
    const items = [];
    if (front && front.photo.ok) {
      const bu = front.photo.burst;
      const level = front.photo.score >= 80 ? "좋음" : front.photo.score >= 60 ? "보통" : "낮음";
      items.push(card(front.canvas, "정면", [`품질 ${front.photo.score}점 · ${level}`, `${bu.n}장${bu.distanceCm ? ` · 약 ${bu.distanceCm}cm` : ""}${bu.zoom > 1 ? ` · ${bu.zoom}배 확대` : ""} · 원근 보정`]));
    } else items.push(card(null, "정면", [front ? front.photo.issues[0].text : "정면을 찍지 못했어요"], true));
    const cv = this.curvature;
    if (cv && cv.frames) {
      const lines = [`고리 ${cv.sectors}칸 중 ${cv.covered}칸 · 선명한 장면 ${cv.frames}개`];
      cv.items.filter((i) => i.ratio).slice(0, 5).forEach((i) => lines.push(`${i.label}: 표준 얼굴 모형의 ${i.ratio.toFixed(2)}배`));
      lines.push("일반 카메라로 추정한 참고값이라 판독 점수에는 넣지 않고 기록만 해요. 콧뿌리·코끝·턱끝 판독도 하지 않아요.");
      items.push(card(null, "굴곡 측정", lines, cv.covered < LIVE.ring.need));
    } else items.push(card(null, "굴곡 측정", ["건너뛰었어요. 판독에는 영향이 없어요."], true));
    wrap.replaceChildren(...items);
    $("#cam-review", this.root).hidden = false;
    $("#cam-analyze", this.root).disabled = !(front && front.photo.ok);
  }

  finish() {
    if (this.result && this.onDone) this.onDone(this.result);
  }

  async retake() {
    $("#cam-review", this.root).hidden = true;
    this.result = null;
    await this.start(this.facing);
  }

  // ---------- 화면·음성 ----------
  setStep(step, say, force = false) {
    $("#cam-step", this.root).textContent = step;
    if (say) this.say(say, force);
  }

  setProgress(p) {
    $("#cam-progress span", this.root).style.width = `${Math.round(Math.min(1, p) * 100)}%`;
  }

  // 자동 촬영 카운트다운 숫자(가이드 캔버스는 거울 반전되므로 글자는 따로 띄운다)
  setCount(t) {
    const el = $("#cam-count", this.root);
    if (el && el.textContent !== t) el.textContent = t;
  }

  flash() {
    const stage = this.video.parentElement;
    if (!stage || !stage.classList) return;
    stage.classList.remove("shot");
    void stage.offsetWidth;
    stage.classList.add("shot");
  }

  // 화면 문구는 바로 바꾸고, 음성은 같은 문구를 2초 안에 되풀이하지 않는다. force: 단계 안내(앞 음성을 끊고 바로)
  say(text, force = false) {
    if (!text) return;
    const el = $("#cam-say", this.root);
    if (el.textContent !== text) el.textContent = text;
    if (!this.voice || !window.speechSynthesis || typeof SpeechSynthesisUtterance === "undefined") return;
    const now = performance.now();
    const last = this.spoken.get(text) || -Infinity;
    if (now - last < REPEAT_MS) return;
    if (!force && (speechSynthesis.speaking || now - this.lastSpeakAt < 1200)) return;
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = "ko-KR";
    u.rate = 1.05;
    const ko = speechSynthesis.getVoices().find((v) => /^ko/i.test(v.lang));
    if (ko) u.voice = ko;
    speechSynthesis.speak(u);
    this.spoken.set(text, now);
    this.lastSpeakAt = now;
  }

  // iOS Safari는 사용자가 누른 순간에 한 번 말해야 그 뒤 음성이 나온다
  speakUnlock() {
    if (!this.voice || !window.speechSynthesis || typeof SpeechSynthesisUtterance === "undefined") return;
    const u = new SpeechSynthesisUtterance("카메라를 켤게요");
    u.lang = "ko-KR";
    speechSynthesis.speak(u);
    this.lastSpeakAt = performance.now();
  }

  setVoice(on) {
    this.voice = on;
    if (!on && window.speechSynthesis) speechSynthesis.cancel();
  }

  renderChecks(check) {
    const ul = $("#cam-checks", this.root);
    const key = check.checks.map((c) => `${c.id}${c.ok ? 1 : 0}`).join();
    if (ul.dataset.key === key) return;
    ul.dataset.key = key;
    ul.replaceChildren(...check.checks.map((c) => {
      const li = document.createElement("li");
      li.className = c.ok ? "ok" : "no";
      li.textContent = c.label;
      return li;
    }));
  }

  // 표준 얼굴 모양(윤곽 + 양쪽 귀) 가이드. 바깥은 어둡게.
  //   윤곽선 색: 맞음 초록 · 너무 가까움 빨강 · 얼굴은 있는데 조건 미달 주황 · 얼굴 없음 흰색
  //   굴곡 측정 단계에는 얼굴 둘레에 고리(16칸)를 그린다. 채운 칸 초록, 지금 고개 방향 칸 밝게.
  drawGuide(W, H, check, face, dir) {
    const ok = check.ok;
    const ctx = this.guide.getContext("2d");
    ctx.clearRect(0, 0, W, H);
    const g = guideShape(W, H);
    const u = Math.max(2, W / 320);
    // 윤곽 36점을 이웃 점의 가운데를 잇는 곡선으로 부드럽게
    const smooth = (pts) => {
      const n = pts.length, mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      const m0 = mid(pts[n - 1], pts[0]);
      ctx.moveTo(m0[0], m0[1]);
      for (let i = 0; i < n; i++) { const m = mid(pts[i], pts[(i + 1) % n]); ctx.quadraticCurveTo(pts[i][0], pts[i][1], m[0], m[1]); }
      ctx.closePath();
    };
    const outline = () => {
      ctx.beginPath();
      if (g.oval) smooth(g.oval);
      else ctx.ellipse(g.cx, g.cy, g.rx, g.ry, 0, 0, Math.PI * 2);
      for (const ear of g.ears) {
        const [s0, ...cs] = ear.outer;
        ctx.moveTo(s0[0], s0[1]);
        cs.forEach((c) => ctx.bezierCurveTo(...c));
      }
    };
    ctx.save();
    ctx.fillStyle = "rgba(10,12,18,.45)";
    ctx.fillRect(0, 0, W, H);
    ctx.globalCompositeOperation = "destination-out";
    ctx.fillStyle = "#000";
    // 얼굴 윤곽과 귀를 따로 채워(합집합) 겹친 곳이 뒤집히지 않게 한다
    const parts = g.oval ? [g.oval, ...g.ears] : [null];
    for (const part of parts) {
      ctx.beginPath();
      if (!part) ctx.ellipse(g.cx, g.cy, g.rx, g.ry, 0, 0, Math.PI * 2);
      else if (Array.isArray(part)) smooth(part);
      else { const [s0, ...cs] = part.outer; ctx.moveTo(s0[0], s0[1]); cs.forEach((c) => ctx.bezierCurveTo(...c)); }
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
    ctx.save();
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.lineWidth = 2.5 * u;
    const near = check.near;
    ctx.strokeStyle = ok ? "rgba(90,210,140,.95)" : near ? "rgba(235,95,95,.95)" : face ? "rgba(240,190,90,.95)" : "rgba(255,255,255,.8)";
    if (!ok && this.stage === "front") ctx.setLineDash([7 * u, 5 * u]);
    outline();
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.lineWidth = 1.5 * u;
    for (const ear of g.ears) {
      const [s0, ...cs] = ear.inner;
      ctx.beginPath();
      ctx.moveTo(s0[0], s0[1]);
      cs.forEach((c) => ctx.bezierCurveTo(...c));
      ctx.stroke();
    }
    ctx.restore();
    if (this.stage === "ring" && this.ring) this.drawRing(ctx, g, u, dir);
  }

  drawRing(ctx, g, u, dir) {
    const n = LIVE.ring.sectors;
    const R = Math.max(g.rx, g.ry) * 1.12;
    const cur = dir ? ringSector(dir) : -1;
    const step = (2 * Math.PI) / n;
    ctx.save();
    ctx.lineCap = "round";
    for (let i = 0; i < n; i++) {
      const filled = this.ring.filled[i];
      const a0 = i * step, ticks = 4;
      for (let k = 0; k < ticks; k++) {
        const a = a0 + ((k + 0.5) * step) / ticks;
        const len = (filled ? 14 : i === cur ? 12 : 8) * u;
        ctx.strokeStyle = filled ? "rgba(90,210,140,.98)" : i === cur ? "rgba(255,255,255,.95)" : "rgba(255,255,255,.35)";
        ctx.lineWidth = (filled ? 3 : 2) * u;
        ctx.beginPath();
        ctx.moveTo(g.cx + Math.cos(a) * R, g.cy + Math.sin(a) * R);
        ctx.lineTo(g.cx + Math.cos(a) * (R + len), g.cy + Math.sin(a) * (R + len));
        ctx.stroke();
      }
    }
    ctx.restore();
  }
}
