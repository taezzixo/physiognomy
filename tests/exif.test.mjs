// EXIF 파서 테스트:  node tests/exif.test.mjs
// 작은 JPEG 머리(SOI + APP1 Exif)를 직접 만들어 FocalLengthIn35mmFormat·LensModel을 읽는지 본다.
import { readExif, focalPx, cameraKindOf } from "../app/exif.js";

function jpeg({ le, focal35, lens }) {
  const b = [];
  const u16 = (v) => (le ? b.push(v & 255, v >> 8) : b.push(v >> 8, v & 255));
  const u32 = (v) => (le ? b.push(v & 255, (v >> 8) & 255, (v >> 16) & 255, v >>> 24) : b.push(v >>> 24, (v >> 16) & 255, (v >> 8) & 255, v & 255));
  const lensBytes = [...Buffer.from(lens + "\0", "latin1")];
  // TIFF: 머리 8 + IFD0(항목 1개 = 2+12+4) → ExifIFD는 26에서 (항목 2개 = 2+24+4) → 렌즈 문자열은 56에서
  b.push(...(le ? [0x49, 0x49] : [0x4d, 0x4d])); u16(42); u32(8);
  u16(1); u16(0x8769); u16(4); u32(1); u32(26); u32(0);
  u16(2);
  u16(0xa405); u16(3); u32(1); u16(focal35); u16(0);
  u16(0xa434); u16(2); u32(lensBytes.length); u32(56);
  u32(0);
  b.push(...lensBytes);
  const app1 = [0x45, 0x78, 0x69, 0x66, 0, 0, ...b];
  const len = app1.length + 2;
  return new Uint8Array([0xff, 0xd8, 0xff, 0xe1, len >> 8, len & 255, ...app1, 0xff, 0xd9]);
}

const fails = [];
const eq = (name, a, b) => { if (a !== b) fails.push(`${name}: ${a} ≠ ${b}`); };
for (const le of [true, false]) {
  const e = await readExif(jpeg({ le, focal35: 23, lens: "iPhone 15 front camera 2.69mm f/1.9" }));
  eq(`${le ? "LE" : "BE"} focal35`, e.focal35, 23);
  eq(`${le ? "LE" : "BE"} lens`, e.lensModel, "iPhone 15 front camera 2.69mm f/1.9");
  eq(`${le ? "LE" : "BE"} kind`, cameraKindOf(e, 400, e.focal35), "selfie");
}
eq("rear", cameraKindOf({ lensModel: "iPhone 15 back camera 6.765mm f/1.78" }, 400, 26), "rear");
eq("selfie 추정", cameraKindOf({}, 450, 26), "selfie(추정)");
eq("unknown 거리", cameraKindOf({}, 800, 26), "unknown");
eq("unknown 망원", cameraKindOf({}, 450, 52), "unknown");
eq("PNG", (await readExif(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]))).focal35, null);
eq("깨진 JPEG", (await readExif(new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0, 4, 1]))).focal35, null);
eq("f_px", Math.round(focalPx(26, 960, 1280)), Math.round((26 * 1600) / 43.27));

if (fails.length) { console.error(fails.join("\n")); process.exit(1); }
console.log("EXIF 테스트 통과 (LE·BE 읽기, 셀카/후면/추정 구분, EXIF 없는 파일)");
