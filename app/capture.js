// 관상도감 카메라 가이드 촬영 (페이스 아이디 등록처럼 단계별 안내)
//   S1 정면 맞추기 → S2 거리 스윕(가까이에서 멀리) → S3 옆모습 양쪽 → S4 확인
// 영상·프레임은 이 기기 안에서 숫자(기준점)만 뽑고 버린다. 서버로 보내거나 저장하지 않는다.
// 측정 계산은 engine.js의 순수 함수(liveChecks·frameQuality·extrapolateUndistorted·sweepToPhoto·mergeSideFrames)를 쓴다.

import {
  measure, poseFrom, estimateDistance, liveChecks, frameQuality, extrapolateUndistorted, sweepToPhoto,
  mergeSideFrames, analyzePhoto, guideShape, LIVE,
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
    s1: "얼굴을 가이드 얼굴 모양에 맞추고 카메라를 똑바로 봐 주세요",
    s1done: "좋아요. 그대로 있어 주세요",
    s2: "폰을 얼굴 가까이에서 천천히 멀리 해 주세요",
    s2retry: "조금 더 천천히, 더 멀리 해 주세요",
    s2done: "정면은 다 찍었어요",
    s3a: "천천히 왼쪽으로 고개를 돌려 주세요",
    s3b: "이번엔 반대쪽으로 천천히 고개를 돌려 주세요",
    s3wrong: "반대쪽으로 고개를 돌려 주세요",
    s3hold: "그대로 잠깐만요",
    s3done: "다 찍었어요. 사진을 확인해 주세요",
  },
  rear: {
    s1: "한 걸음 뒤로 가서 찍히는 분 얼굴을 가이드 얼굴 모양에 맞춰 주세요",
    s1done: "좋아요. 그대로 잡아 주세요",
    s2: "폰을 찍히는 분 얼굴 가까이 댔다가 천천히 뒤로 물러나 주세요",
    s2retry: "조금 더 천천히, 더 멀리 물러나 주세요",
    s2done: "정면은 다 찍었어요",
    s3a: "찍히는 분이 천천히 왼쪽으로 고개를 돌리게 해 주세요",
    s3b: "이번엔 반대쪽으로 천천히 돌리게 해 주세요",
    s3wrong: "찍히는 분이 반대쪽으로 고개를 돌리게 해 주세요",
    s3hold: "그대로 잠깐만요",
    s3done: "다 찍었어요. 사진을 확인해 주세요",
  },
};

const STEPS = { front: "1/4 정면 맞추기", sweep: "2/4 거리 바꿔 가며 찍기", side: "3/4 옆모습", review: "4/4 확인" };
const SWEEP = { ratio: 1.6, minFrames: 30, timeoutMs: 12000, maxFrames: 150 };
const SIDE = { stableMs: 500, frames: 5 };
const FRONT_OK_MS = 1000;
const REPEAT_MS = 2000;

const $ = (s, el) => el.querySelector(s);
const copyLm = (lm) => lm.map((p) => ({ x: p.x, y: p.y, z: p.z }));
const blend = (cats) => Object.fromEntries((cats || []).map((c) => [c.categoryName, c.score]));

export class CaptureSession {
  // root: #cam-panel, imageStats: app.js의 imageStats(canvas, lm), context(): { bindings, profile, canon, sensitive, expected }
  // onDone({ front: { photo, canvas }, sides: [{ photo, canvas }] }), onFallback(text): 업로드 방식으로 넘길 때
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
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: this.facing, width: { ideal: 1280 }, height: { ideal: 720 } } });
    } catch (err) {
      console.warn(err);
      const name = err && err.name;
      if (name === "NotAllowedError" || name === "SecurityError") return this.fallback("카메라 권한이 꺼져 있어요. 브라우저 설정에서 카메라를 허용하거나, 사진으로 올려 주세요.");
      if (name === "NotFoundError" || name === "OverconstrainedError" || name === "DevicesNotFoundError") return this.fallback("이 기기에서 카메라를 찾지 못했어요. 사진으로 올려 주세요.");
      if (name === "NotReadableError") return this.fallback("다른 앱이 카메라를 쓰고 있어요. 그 앱을 닫고 다시 해 보거나, 사진으로 올려 주세요.");
      return this.fallback("카메라를 열지 못했어요. 사진으로 올려 주세요.");
    }
    const track = this.stream.getVideoTracks()[0];
    const st = track && track.getSettings ? track.getSettings() : {};
    // 영상에는 EXIF가 없다. 폰 1배 카메라 26mm 상당으로 가정하고, 브라우저가 줌 배율을 알려 주면 곱한다.
    this.focal35 = 26 * (st.zoom && st.zoom > 0 ? st.zoom : 1);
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

  fallback(text) {
    this.running = false;
    this.root.classList.remove("live");
    if (this.onFallback) this.onFallback(text);
    return false;
  }

  stopStream() {
    if (this.stream) this.stream.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.video.srcObject = null;
  }

  stop() {
    this.running = false;
    cancelAnimationFrame(this.raf);
    this.stopStream();
    this.root.classList.remove("live");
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
    this.frameNo = 0;
    this.stats = null;
    this.sweep = null;
    this.sides = [];
    this.side = null;
    this.snapFront = null;
    this.setStep(STEPS.front, this.text.s1, true);
    $("#cam-progress", this.root).hidden = true;
    $("#cam-skip", this.root).hidden = true;
    $("#cam-review", this.root).hidden = true;
  }

  advance(stage) {
    this.stage = stage;
    if (navigator.vibrate) navigator.vibrate(60);
    if (stage === "sweep") {
      this.sweep = { frames: [], t0: performance.now(), min: Infinity, max: 0, far: null };
      $("#cam-progress", this.root).hidden = false;
      this.setProgress(0);
      this.setStep(STEPS.sweep, this.text.s2, true);
    } else if (stage === "side") {
      $("#cam-progress", this.root).hidden = true;
      $("#cam-skip", this.root).hidden = false;
      this.side = { want: 0, since: null, grab: null };
      this.setStep(STEPS.side, this.text.s3a, true);
    } else if (stage === "review") {
      this.running = false;
      cancelAnimationFrame(this.raf);
      this.stopStream();
      this.root.classList.remove("live");
      $("#cam-skip", this.root).hidden = true;
      this.setStep(STEPS.review, this.text.s3done, true);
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
    const W = v.videoWidth, H = v.videoHeight;
    if (this.work.width !== W || this.work.height !== H) {
      this.work.width = W; this.work.height = H; this.guide.width = W; this.guide.height = H;
      // 미리보기 틀을 영상 비율에 맞춰 잘리는 곳이 없게 한다(가이드 타원과 체크 기준이 같은 화면을 본다)
      const stage = this.video.parentElement;
      stage.style.aspectRatio = `${W} / ${H}`;
      stage.style.maxWidth = `calc(70vh * ${W} / ${H})`;
    }
    const t0 = performance.now();
    this.wctx.drawImage(v, 0, 0, W, H);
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
      $("#cam-fps", this.root).textContent = `처리 ${f.value.toFixed(1)}fps · 프레임당 ${Math.round(f.proc)}ms · ${this.delegate}`;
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
    // 밝기·선명도는 5프레임마다 (얼굴 영역만, imageStats 재사용)
    if (faces[0] && (this.frameNo % 5 === 0 || !this.stats)) this.stats = this.imageStats(this.work, faces[0].lm);
    const check = liveChecks({ faces, W, H, stats: this.stats, stage: this.stage, rear: this.rear });
    this.renderChecks(check);
    this.drawGuide(W, H, check.ok, faces[0]);
    if (this.stage === "front") this.stepFront(check, now);
    else if (this.stage === "sweep") this.stepSweep(check, faces, res, W, H, now);
    else if (this.stage === "side") this.stepSide(check, faces, res, W, H, now);
  }

  stepFront(check, now) {
    if (!check.ok) { this.okSince = null; this.say(check.hint); return; }
    if (this.okSince === null) { this.okSince = now; this.say(this.text.s1done); }
    if (now - this.okSince >= FRONT_OK_MS) this.advance("sweep");
  }

  stepSweep(check, faces, res, W, H, now) {
    const s = this.sweep;
    if (now - s.t0 > SWEEP.timeoutMs) {
      // 12초 안에 못 모으면 다시 시도
      this.sweep = { frames: [], t0: now, min: Infinity, max: 0, far: null, retryUntil: now + 3000 };
      this.setProgress(0);
      this.say(this.text.s2retry, true);
      return;
    }
    if (!check.ok) { this.say(check.hint); return; }
    const face = faces[0];
    const dist = estimateDistance(face.lm, W, H, { focal35: this.focal35 }, face.pose.yaw);
    if (!dist.irisMeanPx) return;
    const frame = { lm: copyLm(face.lm), W, H, m: face.m, pose: face.pose, expr: face.expr, dist, quality: frameQuality(face, this.stats) };
    if (s.frames.length >= SWEEP.maxFrames) s.frames.shift();
    s.frames.push(frame);
    // 홍채 px 범위: 테두리 흔들림에 덜 휘둘리게 최근 3프레임 중앙값으로 잰다
    const last = s.frames.slice(-3).map((f) => f.dist.irisMeanPx).sort((a, b) => a - b);
    const ip = last[Math.floor(last.length / 2)];
    s.max = Math.max(s.max, ip);
    if (ip < s.min) {
      s.min = ip;
      // 가장 먼 프레임을 대표 사진으로 (썸네일·기준점 표시). 메모리 안에서만 쓴다.
      s.far = frame;
      this.snapFront = this.snapshot(this.snapFront);
    }
    const ratio = s.max / s.min;
    const prog = Math.min(1, Math.log(Math.max(1, ratio)) / Math.log(SWEEP.ratio)) * 0.7 + Math.min(1, s.frames.length / SWEEP.minFrames) * 0.3;
    this.setProgress(prog);
    if (ratio >= SWEEP.ratio && s.frames.length >= SWEEP.minFrames) {
      this.say(this.text.s2done, true);
      this.advance("side");
      return;
    }
    this.say(now < (s.retryUntil || 0) ? this.text.s2retry : this.text.s2);
  }

  stepSide(check, faces, res, W, H, now) {
    const sd = this.side;
    const face = faces[0];
    if (!face || !check.checks.find((c) => c.id === "one").ok) { sd.since = null; this.say(check.hint); return; }
    const yaw = face.pose.yaw;
    const sign = Math.sign(yaw);
    const inBand = Math.abs(yaw) >= LIVE.side[0] && Math.abs(yaw) <= LIVE.side[1];
    const want = this.sides.length === 0 ? 0 : -this.sides[0].sign; // 첫 쪽은 어느 쪽이든, 둘째는 반대쪽
    if (inBand && want && sign !== want) { sd.since = null; this.say(this.text.s3wrong); return; }
    if (sd.grab) {
      if (!inBand) { sd.grab = null; sd.since = null; return; }
      const r = this.sideRecord(face, res, W, H);
      sd.grab.records.push(r);
      if (!sd.grab.canvas || (r.ok && r.score >= sd.grab.best)) { sd.grab.canvas = this.snapshot(sd.grab.canvas); sd.grab.best = r.ok ? r.score : -1; }
      if (sd.grab.records.length >= SIDE.frames) {
        this.sides.push({ sign, photo: mergeSideFrames(sd.grab.records), canvas: sd.grab.canvas });
        if (navigator.vibrate) navigator.vibrate(60);
        sd.grab = null; sd.since = null;
        if (this.sides.length >= 2) { this.advance("review"); return; }
        this.say(this.text.s3b, true);
      }
      return;
    }
    if (!check.ok) { sd.since = null; this.say(check.hint || (this.sides.length ? this.text.s3b : this.text.s3a)); return; }
    if (sd.since === null) { sd.since = now; this.say(this.text.s3hold); }
    if (now - sd.since >= SIDE.stableMs) sd.grab = { records: [], canvas: null, best: -1 };
  }

  sideRecord(face, res, W, H) {
    const ctx = this.context();
    const one = {
      faceLandmarks: [face.lm],
      faceBlendshapes: res.faceBlendshapes ? [res.faceBlendshapes[face.i]] : [],
      facialTransformationMatrixes: res.facialTransformationMatrixes ? [res.facialTransformationMatrixes[face.i]] : [],
    };
    const rec = analyzePhoto(one, W, H, this.stats, "side", ctx.bindings, ctx.profile, ctx.canon, {});
    if (rec.face) rec.face = { ...rec.face, lm: copyLm(rec.face.lm) };
    return rec;
  }

  skipSide() { if (this.stage === "side") this.advance("review"); }

  // 지금 작업 캔버스를 사진 크기 캔버스로 복사(메모리 안에서만)
  snapshot(reuse) {
    const c = reuse || document.createElement("canvas");
    c.width = this.work.width; c.height = this.work.height;
    c.getContext("2d").drawImage(this.work, 0, 0);
    return c;
  }

  // ---------- 결과 ----------
  buildFront() {
    const ctx = this.context();
    const s = this.sweep;
    if (!s || !s.frames.length) return null;
    const est = extrapolateUndistorted(s.frames, { sensitive: ctx.sensitive, expected: ctx.expected, focal35: this.focal35 });
    const photo = sweepToPhoto(s.frames, est, { rep: s.far, bindings: ctx.bindings, profile: ctx.profile, canon: ctx.canon });
    return { photo, canvas: this.snapFront, est };
  }

  renderReview() {
    const front = this.buildFront();
    this.result = { front, sides: this.sides.map(({ photo, canvas }) => ({ photo, canvas })) };
    const wrap = $("#cam-thumbs", this.root);
    const card = (canvas, name, lines, bad) => {
      const el = document.createElement("figure");
      el.className = "cam-thumb" + (bad ? " bad" : "");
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
      const sw = front.photo.sweep;
      const level = front.photo.score >= 80 ? "좋음" : front.photo.score >= 60 ? "보통" : "낮음";
      items.push(card(front.canvas, "정면", [`품질 ${front.photo.score}점 · ${level}`, `${sw.n}장${sw.rangeCm ? ` · 약 ${sw.rangeCm[0]}–${sw.rangeCm[1]}cm` : ""} · 직선 맞춤 r² ${sw.r2.toFixed(2)}`]));
    } else items.push(card(null, "정면", [front ? front.photo.issues[0].text : "정면을 찍지 못했어요"], true));
    this.sides.forEach((s, i) => {
      const p = s.photo;
      items.push(card(s.canvas, i === 0 ? "옆모습" : "반대쪽 옆모습", p && p.ok ? [`품질 ${p.score}점`, `${p.frames || 1}장 평균`] : [p ? p.issues[0].text : "찍지 못했어요"], !(p && p.ok)));
    });
    if (this.sides.length < 2) items.push(card(null, "옆모습", ["건너뛰었어요. 옆모습이 없으면 콧뿌리·코끝·턱끝은 읽지 않아요."], true));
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
    $("#cam-progress span", this.root).style.width = `${Math.round(p * 100)}%`;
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

  // 표준 얼굴 모양(윤곽 + 양쪽 귀) 가이드. 바깥은 어둡게, 윤곽선 색: 맞음 초록 · 얼굴은 있는데 조건 미달 주황 · 얼굴 없음 흰색
  drawGuide(W, H, ok, face) {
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
    ctx.strokeStyle = ok ? "rgba(90,210,140,.95)" : face ? "rgba(240,190,90,.95)" : "rgba(255,255,255,.8)";
    outline();
    ctx.stroke();
    ctx.lineWidth = 1.5 * u;
    for (const ear of g.ears) {
      const [s0, ...cs] = ear.inner;
      ctx.beginPath();
      ctx.moveTo(s0[0], s0[1]);
      cs.forEach((c) => ctx.bezierCurveTo(...c));
      ctx.stroke();
    }
    ctx.restore();
  }
}
