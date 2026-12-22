// 사진 원본(JPEG)의 EXIF에서 촬영 거리 추정에 필요한 값만 읽는 작은 파서. 외부 라이브러리·네트워크 없이 동작한다.
//   readExif(fileOrBuffer) → { focal35, focalMm, lensModel, make, model, pixelW, pixelH } (없는 값은 null)
//   focalPx(f35, W, H)     → 분석 캔버스(W×H) 기준 초점거리(px). 35mm 필름 대각선 43.27mm로 환산한다.
//   cameraKindOf(exif, distanceMm, f35) → "selfie" | "selfie(추정)" | "rear" | "unknown"

export const FILM_DIAG_MM = 43.27;
export const ASSUMED_F35 = 26; // EXIF가 없을 때: 폰 전면·후면 1배 카메라 모두 26mm 상당으로 본다

const TAG = { exifIfd: 0x8769, make: 0x010f, model: 0x0110, focal: 0x920a, focal35: 0xa405, lensModel: 0xa434, pixelW: 0xa002, pixelH: 0xa003 };
const TYPE_SIZE = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8 };

const empty = () => ({ focal35: null, focalMm: null, lensModel: null, make: null, model: null, pixelW: null, pixelH: null });

// File/Blob은 앞쪽 128KB만 읽는다(EXIF는 APP1 안에 있고 64KB를 넘지 않는다).
export async function readExif(src) {
  try {
    let buf = src;
    if (typeof Blob !== "undefined" && src instanceof Blob) buf = await src.slice(0, 131072).arrayBuffer();
    if (buf instanceof Uint8Array) buf = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    return parseJpegExif(new DataView(buf));
  } catch {
    return empty();
  }
}

export function parseJpegExif(dv) {
  const out = empty();
  if (dv.byteLength < 4 || dv.getUint16(0) !== 0xffd8) return out; // JPEG이 아니면(PNG·HEIC 등) 빈 값
  let p = 2;
  while (p + 4 <= dv.byteLength) {
    if (dv.getUint8(p) !== 0xff) break;
    const marker = dv.getUint8(p + 1);
    if (marker === 0xda || marker === 0xd9) break; // 영상 데이터 시작 → EXIF 없음
    const len = dv.getUint16(p + 2);
    if (marker === 0xe1 && p + 10 <= dv.byteLength && dv.getUint32(p + 4) === 0x45786966 && dv.getUint16(p + 8) === 0) {
      readTiff(dv, p + 10, Math.min(dv.byteLength, p + 2 + len), out);
      return out;
    }
    p += 2 + len;
  }
  return out;
}

function readTiff(dv, base, end, out) {
  const bo = dv.getUint16(base);
  const le = bo === 0x4949;
  if (!le && bo !== 0x4d4d) return;
  const u16 = (o) => dv.getUint16(o, le), u32 = (o) => dv.getUint32(o, le);
  if (u16(base + 2) !== 42) return;
  const readIfd = (off, visit) => {
    const at = base + off;
    if (off < 8 || at + 2 > end) return;
    const n = u16(at);
    for (let i = 0; i < n; i++) {
      const e = at + 2 + i * 12;
      if (e + 12 > end) return;
      const tag = u16(e), type = u16(e + 2), count = u32(e + 4);
      const size = (TYPE_SIZE[type] || 1) * count;
      const vo = size <= 4 ? e + 8 : base + u32(e + 8);
      if (vo + size > end) continue;
      visit(tag, type, count, vo);
    }
  };
  const num = (type, vo) => (type === 3 ? u16(vo) : type === 4 ? u32(vo) : type === 5 ? (u32(vo + 4) ? u32(vo) / u32(vo + 4) : null) : null);
  const str = (count, vo) => {
    let s = "";
    for (let i = 0; i < count; i++) { const c = dv.getUint8(vo + i); if (!c) break; s += String.fromCharCode(c); }
    return s.trim() || null;
  };
  let exifOff = 0;
  readIfd(u32(base + 4), (tag, type, count, vo) => {
    if (tag === TAG.exifIfd) exifOff = num(type, vo);
    else if (tag === TAG.make) out.make = str(count, vo);
    else if (tag === TAG.model) out.model = str(count, vo);
  });
  if (!exifOff) return;
  readIfd(exifOff, (tag, type, count, vo) => {
    if (tag === TAG.focal35) out.focal35 = num(type, vo) || null; // 0은 '모름'
    else if (tag === TAG.focal) out.focalMm = num(type, vo);
    else if (tag === TAG.lensModel) out.lensModel = str(count, vo);
    else if (tag === TAG.pixelW) out.pixelW = num(type, vo);
    else if (tag === TAG.pixelH) out.pixelH = num(type, vo);
  });
}

// f_px = f35 × √(W²+H²) / 43.27
export const focalPx = (f35, W, H) => (f35 * Math.hypot(W, H)) / FILM_DIAG_MM;

// 초점거리를 믿고 원근 보정을 해도 되는 사진인지. fileW·fileH: 축소하기 전 파일의 픽셀 크기.
//   ok = 35mm 환산 초점거리가 있고, 찍을 때 크기(EXIF pixelW·H)와 지금 파일의 가로세로비가 같고(잘라 내지 않음), 카메라가 만드는 비율일 때.
//   같은 비율로 줄인 사진은 화각이 그대로라 괜찮다. 편집 앱이 자른 뒤 EXIF 크기까지 고쳐 쓰는 경우가 있어 비율도 함께 본다.
const CAMERA_ASPECTS = [1, 4 / 3, 3 / 2, 16 / 9];
export function focalTrust(exif, fileW, fileH) {
  if (!exif || !exif.focal35) return { ok: false, reason: "no-focal" };
  if (!exif.pixelW || !exif.pixelH || !fileW || !fileH) return { ok: false, reason: "no-size" };
  const ratio = (a, b) => Math.max(a, b) / Math.min(a, b);
  const now = ratio(fileW, fileH), shot = ratio(exif.pixelW, exif.pixelH);
  const upscaled = Math.max(fileW, fileH) > Math.max(exif.pixelW, exif.pixelH) * 1.01;
  if (Math.abs(now / shot - 1) > 0.01 || upscaled) return { ok: false, reason: "cropped" };
  if (!CAMERA_ASPECTS.some((a) => Math.abs(now / a - 1) <= 0.015)) return { ok: false, reason: "cropped" };
  return { ok: true, reason: "exif" };
}

// 카메라 종류: 렌즈 이름(아이폰은 "… front camera …", "… back camera …")을 먼저 보고, 없으면 초점거리·거리로 짐작한다.
export function cameraKindOf(exif, distanceMm, f35) {
  const lens = ((exif && exif.lensModel) || "").toLowerCase();
  if (lens) {
    if (/front/.test(lens)) return "selfie";
    if (/back|rear/.test(lens)) return "rear";
  }
  if (f35 && f35 <= 30 && distanceMm && distanceMm < 600) return "selfie(추정)";
  return "unknown";
}
