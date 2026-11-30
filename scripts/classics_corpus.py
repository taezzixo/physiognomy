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
}
JUAN_KO = {"卷上": "권상", "卷中": "권중", "卷下": "권하", "提要": "제요"}
PUNCT = re.compile(r"[\s　¶/，。、；：！？「」『』“”‘’・·,.;:!?()（）]")


def norm(s: str) -> str:
    return PUNCT.sub("", s)


@lru_cache(maxsize=None)
def load(book: str) -> list[dict]:
    """권별로 [{juan, file, text(본문+주석), chars:[(문자, 쪽, 주석여부)]}]"""
    out = []
    for f in sorted((SRC / book).glob(f"{book}_*.txt")):
        juan = ""
        chars = []
        page = ""
        in_note = 0
        for line in f.read_text(encoding="utf-8").splitlines():
            if line.startswith("#"):
                m = re.match(r"#\+PROPERTY: JUAN (.+)", line)
                if m:
                    juan = m.group(1).strip()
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
        out.append({"file": f.name, "juan": juan, "chars": chars,
                    "full": "".join(c[0] for c in chars),
                    "main": "".join(c[0] for c in chars if not c[2]),
                    "main_idx": [i for i, c in enumerate(chars) if not c[2]]})
    return out


def juan_label(j: str) -> str:
    m = re.match(r"卷([一二三四五六七八九十]+)", j)
    if m:
        return f"권{m.group(1)}"
    return JUAN_KO.get(j, j)


def locate(quote: str, books=None) -> list[dict]:
    q = norm(quote)
    hits = []
    for book in books or BOOKS:
        for vol in load(book):
            for layer, hay in (("본문", vol["main"]), ("주석", vol["full"])):
                start = hay.find(q)
                if start < 0:
                    continue
                idx = vol["main_idx"][start] if layer == "본문" else start
                page = vol["chars"][idx][1]
                hits.append({"book": book, "title": BOOKS[book][0], "classic_id": BOOKS[book][1],
                             "juan": vol["juan"], "page": page, "layer": layer,
                             "cite": f"《{BOOKS[book][0]}》 {juan_label(vol['juan'])} (四庫全書 文淵閣本 {book}_{page})"})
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
