"""四庫全書 관상서 4종(Kanripo 텍스트) 코퍼스: 원문 검색과 인용문 대조.

    python3 scripts/classics_corpus.py search 眉 [--book KR3g0045] [--window 30] [--main]
    python3 scripts/classics_corpus.py locate "眉要長過目"

원문: sources/kanripo/<ID>/<ID>_<卷>.txt  (Kanripo 漢籍リポジトリ, 底本 四庫全書 文淵閣本)
- 본문과 주석(괄호 안 小注)을 구분한다. 인용문이 괄호 밖에서 나오면 '본문', 괄호 안에서만 나오면 '주석'.
- 대조할 때는 공백·구두점·줄바꿈 표시를 무시한다. 이체자(㸔/看, 隂/陰 등)는 원문 그대로 인용해야 맞는다.
"""
from __future__ import annotations

import argparse
import re
import sys
from functools import lru_cache
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "sources" / "kanripo"
BOOKS = {
    "KR3g0043": ("月波洞中記", "CLS-04"),
    "KR3g0044": ("玉管照神局", "CLS-03"),
    "KR3g0045": ("太清神鑑", "CLS-02"),
    "KR3g0046": ("人倫大統賦", "CLS-01"),
    "KR3j0080": ("論衡", "CLS-17"),      # 卷三 骨相篇 등
    "KR3a0010": ("潛夫論", "CLS-18"),    # 卷六 相列
    "KR3k0012": ("太平御覽", "CLS-19"),  # 卷364–394 人事部, 卷729–731 方術部 相上·中·下
    "KR3j0011": ("人物志", "CLS-20"),    # 卷上–下 (九徵 등)
    "KR3l0002": ("世說新語", "CLS-21"),  # 卷下 容止第十四 등
    "KR3k0003": ("藝文類聚", "CLS-22"),  # 卷十七 人部一, 卷七十五 方術部 相
    "KR3e0002": ("靈樞經", "CLS-23"),    # 五閱五使·五色·陰陽二十五人·本藏·師傳 등
    "KR3a0002": ("荀子", "CLS-24"),      # 卷三 非相篇
    "KR1d0076": ("大戴禮記", "CLS-25"),  # 卷十 文王官人第七十二
    "KR3e0001": ("黃帝內經素問", "CLS-26"),  # 五藏生成·脉要精微·刺熱 등 面色 대목
    "KR3e0012": ("巢氏諸病源候論", "CLS-27"),  # 권15·27–31 髮毛·面體·目·鼻·耳·脣口·黑痣
    "KR3j0023": ("白虎通義", "CLS-28"),  # 性情·聖人 異表
    "KR3j0010": ("淮南鴻烈解", "CLS-29"),  # 墬形·精神·修務 등
    "KR3a0001": ("孔子家語", "CLS-30"),  # 七十二弟子解·困誓 등
    "KR3e0013": ("備急千金要方", "CLS-31"),  # 七竅病·面藥·養性 등
    "KR3a0007": ("說苑", "CLS-32"),
    "KR3j0013": ("劉子", "CLS-33"),
    "KR3j0009": ("呂氏春秋", "CLS-34"),
    "KR3j0014": ("顏氏家訓", "CLS-35"),
    "KR1d0052": ("禮記", "CLS-36"),
    "KR3a0005": ("新書", "CLS-37"),
    "KR3a0012": ("中論", "CLS-38"),
    "KR3a0008": ("新序", "CLS-39"),
    "KR3j0172": ("遵生八牋", "CLS-40"),
    "KR3c0001": ("管子", "CLS-41"),
    "KR1h0004": ("論語", "CLS-42"),
    "KR1h0001": ("孟子", "CLS-43"),
    "KR1c0066": ("韓詩外傳", "CLS-44"),
    "KR3a0003": ("孔叢子", "CLS-45"),
    "KR3a0011": ("申鑒", "CLS-46"),
    "KR3a0004": ("新語", "CLS-47"),
    "KR5c0126": ("莊子", "CLS-48"),
    "KR3j0008": ("鬼谷子", "CLS-49"),
    "KR3a0014": ("中說", "CLS-50"),
    "KR3j0015": ("長短經", "CLS-51"),
    "KR5c0124": ("列子", "CLS-52"),
    "KR3j0012": ("金樓子", "CLS-53"),
    "KR3j0002": ("墨子", "CLS-54"),
    "KR3a0013": ("傅子", "CLS-55"),
    "KR3j0004": ("尹文子", "CLS-56"),
    "KR3a0016": ("帝範", "CLS-57"),
    "KR3a0019": ("素履子", "CLS-58"),
    "KR3a0018": ("伸蒙子", "CLS-59"),
    "KR3a0021": ("帝學", "CLS-60"),
    "KR3a0022": ("儒志編", "CLS-61"),
    "KR3j0094": ("東坡志林", "CLS-62"),
    "KR2a0002": ("史記", "CLS-63"),
    "KR2a0007": ("漢書", "CLS-64"),
    "KR2a0009": ("後漢書", "CLS-65"),
    "KR2a0023": ("隋書", "CLS-66"),
    "KR2a0027": ("新唐書", "CLS-67"),
    "KR2a0024": ("南史", "CLS-68"),
}
EDITION = {"WYG": "四庫全書 文淵閣本", "SBCK": "四部叢刊本", "SKQS": "四庫全書"}
# 殆知閣 입력본(간체, 쪽 번호 없음): 파일명 → (책 제목, 원전 ID)
TYPED = {
    "神相全编": ("神相全編", "CLS-05"),
    "冰鉴": ("冰鑑", "CLS-06"),
    "柳庄相法": ("柳莊相法", "CLS-09"),
    "神相铁关刀": ("神相鐵關刀", "CLS-10"),
    "公笃相法": ("公篤相法", "CLS-15"),
    "许负相法": ("許負相法", "CLS-16"),
}
TYPED_DIR = ROOT / "sources" / "daizhige"
JUAN_KO = {"卷上": "권상", "卷中": "권중", "卷下": "권하", "提要": "제요", "鬼谷子": "전권", "傅子": "전권", "尹文子": "전권", "儒志編": "전권"}
PUNCT = re.compile(r"[\s　¶/，。、；：！？「」『』“”‘’・·,.;:!?()（）]")


def norm(s: str) -> str:
    return PUNCT.sub("", s)


VARIANTS = str.maketrans({"㸔": "看", "夀": "寿", "壽": "寿", "靣": "面", "隂": "阴", "黒": "黑", "凖": "准", "準": "准",
                          "頥": "颐", "䑕": "鼠", "爲": "为", "㐫": "凶", "麄": "粗", "麤": "粗", "踈": "疏", "濶": "阔",
                          "髙": "高", "顋": "腮", "腮": "腮", "栁": "柳", "竒": "奇", "逺": "远", "䘮": "丧", "㑹": "会"})


@lru_cache(maxsize=1)
def _t2s():
    try:
        import opencc
        return opencc.OpenCC("t2s").convert
    except ImportError:  # 변환기가 없으면 이체자 표만 적용
        return lambda x: x


def simp(s: str) -> str:
    """중복 검사용: 이체자·번체를 간체로 맞춘 정규형."""
    return _t2s()(norm(s).translate(VARIANTS)).translate(VARIANTS)


# tls본 중 권 번호가 0부터 매겨진 책: 파일 번호를 권으로 쓴다
FILE_NO_JUAN = {"KR5c0124"}


@lru_cache(maxsize=None)
def load(book: str) -> list[dict]:
    """권별로 [{juan, file, text(본문+주석), chars:[(문자, 쪽, 주석여부)]}]"""
    out = []
    for f in sorted((SRC / book).glob(f"{book}_*.txt")):
        juan = ""
        juans = []
        base = "WYG"
        chars = []
        page = ""
        in_note = 0
        for line in f.read_text(encoding="utf-8").splitlines():
            if line.startswith("#"):
                m = re.match(r"#\+PROPERTY: JUAN (.+)", line)
                if m:
                    juan = m.group(1).strip()
                    juans.append(juan)
                m = re.match(r"#\+PROPERTY: BASEEDITION (\S+)", line)
                if m:
                    base = m.group(1).strip()
                continue
            for m in re.finditer(r"<pb:[^>]*_(\d{3}-\d+[ab])>|(.)", line):
                if m.group(1):
                    page = m.group(1)
                    continue
                ch = m.group(2)
                if ch == "(":
                    in_note += 1
                    continue
                if ch == ")":
                    in_note = max(0, in_note - 1)
                    continue
                if PUNCT.match(ch):
                    continue
                chars.append((ch, page, in_note > 0))
        if (len(set(juans)) > 1 and all(j.isdigit() for j in juans)) or book in FILE_NO_JUAN:
            # 머리말에 권 번호가 여럿(예: 論語 CHANT본)이면 파일 번호를 권으로 쓴다
            juan = str(int(f.stem.rsplit("_", 1)[1]))
        out.append({"file": f.name, "juan": juan, "base": base, "chars": chars,
                    "full": "".join(c[0] for c in chars),
                    "main": "".join(c[0] for c in chars if not c[2]),
                    "main_idx": [i for i, c in enumerate(chars) if not c[2]]})
    return out


@lru_cache(maxsize=None)
def load_typed(name: str) -> dict:
    """입력본 한 권: 본문 문자열과 글자마다 (줄 번호, 가장 가까운 앞 장 제목)."""
    text, meta, head = [], [], ""
    for n, line in enumerate((TYPED_DIR / f"{name}.txt").read_text(encoding="utf-8").splitlines(), 1):
        t = line.strip().strip("　")
        if 1 < len(t) <= 14 and not re.search(r"[，。；：！？]$", t) and "：" not in t:
            head = t.strip("《》 ")
        for ch in line:
            if PUNCT.match(ch):
                continue
            text.append(ch)
            meta.append((n, head))
    return {"text": "".join(text), "meta": meta}


def juan_label(j: str) -> str:
    if j.isdigit():
        return f"권{j}"
    m = re.match(r"卷([一二三四五六七八九十]+)", j)
    if m:
        return f"권{m.group(1)}"
    return JUAN_KO.get(j, j)


def locate(quote: str, books=None) -> list[dict]:
    q = norm(quote)
    hits = []
    if books is None or any(b in TYPED for b in books):
        for name, (title, cid) in TYPED.items():
            if books and name not in books:
                continue
            vol = load_typed(name)
            i = vol["text"].find(q)
            if i >= 0:
                line, head = vol["meta"][i]
                hits.append({"book": name, "title": title, "classic_id": cid, "juan": head, "page": f"L{line}",
                             "layer": "본문",
                             "cite": f"《{title}》 〈{head}〉 (殆知閣 입력본 {line}행)" if head else f"《{title}》 (殆知閣 입력본 {line}행)"})
        if books and all(b in TYPED for b in books):
            return hits
    for book in [b for b in (books or BOOKS) if b in BOOKS]:
        for vol in load(book):
            for layer, hay in (("본문", vol["main"]), ("주석", vol["full"])):
                start = hay.find(q)
                if start < 0:
                    continue
                idx = vol["main_idx"][start] if layer == "본문" else start
                page = vol["chars"][idx][1]
                hits.append({"book": book, "title": BOOKS[book][0], "classic_id": BOOKS[book][1],
                             "juan": vol["juan"], "page": page, "layer": layer,
                             "cite": f"《{BOOKS[book][0]}》 {juan_label(vol['juan'])} ({EDITION.get(vol['base'], vol['base'])} {book}_{page})"})
                break
    return hits


def search(term: str, books=None, window: int = 30, main_only: bool = False):
    for book in books or BOOKS:
        for vol in load(book):
            hay = vol["main"] if main_only else vol["full"]
            last = -10**9
            for m in re.finditer(re.escape(term), hay):
                if m.start() - last < window:
                    continue
                last = m.start()
                a, b = max(0, m.start() - window), min(len(hay), m.end() + window)
                idx = vol["main_idx"][m.start()] if main_only else m.start()
                yield f"{BOOKS[book][0]}|{vol['juan']}|{vol['chars'][idx][1]}| {hay[a:b]}"


def main() -> int:
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("search")
    s.add_argument("term")
    s.add_argument("--book", action="append")
    s.add_argument("--window", type=int, default=30)
    s.add_argument("--main", action="store_true", help="본문만 (주석 제외)")
    l_ = sub.add_parser("locate")
    l_.add_argument("quote")
    a = ap.parse_args()
    if a.cmd == "search":
        for line in search(a.term, a.book, a.window, a.main):
            print(line)
    else:
        hits = locate(a.quote)
        for h in hits:
            print(h["cite"], h["layer"])
        return 0 if hits else 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
