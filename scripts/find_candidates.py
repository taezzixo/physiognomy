"""도감 확충용 후보 대목 찾기: 아직 규칙에 쓰지 않은 원문 문장을 부위별로 뽑는다.

    python3 scripts/find_candidates.py MOUTH                      # 입력본 6종 전체
    python3 scripts/find_candidates.py EAR --books 公笃相法,柳庄相法 --max 80 --skip 80
    python3 scripts/find_candidates.py QI --pending reports/classics/RPT-A-006

- 이미 rules.csv 인용문(와 --pending 폴더의 JSON 인용문)에 들어간 대목은 뺀다 (번체·간체·이체자 맞춘 부분 겹침).
- 죽음·수명·여성 전용·범죄 낙인 어휘가 든 문장은 뺀다.
- 四部叢刊·四庫 원문(Kanripo)은 `classics_corpus.py search` 로 따로 찾는다.
출력: 책|장 제목|줄| 문장  (마지막 줄에 전체 후보 수)
"""
from __future__ import annotations

import argparse
import csv
import json
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from classics_corpus import ROOT, TYPED, TYPED_DIR, norm, simp  # noqa: E402

KW = {
    "FACE": ["三停", "五岳", "形", "面", "骨", "神", "相貌", "五官"],
    "FORE": ["额", "天庭", "印堂", "天中", "司空", "中正", "日角", "月角", "伏犀"],
    "BROW": ["眉"],
    "EYE": ["眼", "目", "睛", "瞳"],
    "NOSE": ["鼻", "准头", "山根", "年寿", "兰台", "廷尉"],
    "CHEEK": ["颧", "颊", "法令", "命门", "腮"],
    "MOUTH": ["口", "唇", "齿", "舌", "人中"],
    "CHIN": ["颐", "颏", "地阁", "承浆", "颔", "地角", "须", "髯"],
    "EAR": ["耳"],
    "MOLE": ["痣", "黑子", "靥", "麻", "斑", "疤", "痕", "瘢", "黶"],
    "QI": ["气色", "色", "气"],
    "BODY": ["声", "行", "坐", "手", "足", "背", "腰", "腹", "脐", "肩", "项", "乳", "掌", "指", "胸", "卧", "食", "发"],
}
BAN = "死夭妻夫妇女淫杀盗贼狱刑寡克妨亡娼妾孀嫁凶葬棺丧"


def used_quotes(pending: list[str]) -> list[str]:
    out = []
    for r in csv.DictReader(open(ROOT / "data" / "rules.csv", encoding="utf-8-sig")):
        out += [simp(q) for q in re.findall(r"「([^」]+)」", r["original_quote"])]
    for folder in pending:
        for f in Path(folder).glob("*.json"):
            for e in json.loads(f.read_text(encoding="utf-8")):
                qs = e["q"] if isinstance(e["q"], list) else [e["q"]]
                out += [simp(q) for q in qs]
    return out


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("part", choices=sorted(KW))
    ap.add_argument("--books", default=",".join(TYPED), help="쉼표로 구분한 입력본 파일 이름")
    ap.add_argument("--max", type=int, default=200)
    ap.add_argument("--skip", type=int, default=0)
    ap.add_argument("--pending", action="append", default=[], help="아직 적재 전인 배치 폴더")
    a = ap.parse_args()
    used = used_quotes(a.pending)
    seen, out = set(), []
    for name in a.books.split(","):
        head = ""
        for n, line in enumerate((TYPED_DIR / f"{name}.txt").read_text(encoding="utf-8").splitlines(), 1):
            t = line.strip().strip("　")
            if 1 < len(t) <= 14 and not re.search(r"[，。；：！？]$", t) and "：" not in t:
                head = t
            for sent in re.split(r"[。；！？]", t):
                sent = sent.strip("，、 　“”")
                if not (6 <= len(sent) <= 48):
                    continue
                if not any(k in sent for k in KW[a.part]) or any(b in sent for b in BAN):
                    continue
                k = simp(sent)
                frags = [simp(f) for f in re.split(r"[，、：]", sent) if len(norm(f)) >= 6]
                if k in seen or any(k in u or (len(u) >= 6 and u in k) or any(f in u for f in frags) for u in used):
                    continue
                seen.add(k)
                out.append(f"{name}|{head[:8]}|{n}| {sent}")
    for o in out[a.skip:a.skip + a.max]:
        print(o)
    print("total", len(out))
    return 0


if __name__ == "__main__":
    sys.exit(main())
