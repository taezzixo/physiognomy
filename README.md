# 관상도감 표준 데이터

관상도감 개운 시뮬레이터가 쓰는 표준 데이터의 정본(source of truth)이다. 리서치 보고서를 받으면 스크립트로 표를 뽑아 `data/*.csv`에 합치고, 노션 데이터베이스는 이 CSV를 보고 편집하는 화면으로 쓴다.

## 구조

```
reports/            받은 리서치 보고서 원본 (모듈별), reports/classics/ 원전 대조형 규칙 입력
sources/kanripo/    四庫全書 文淵閣本 관상서 4종 + 四部叢刊·四庫 경·사·자·의서 45종(荀子·大戴禮記·孔子家語·白虎通義·淮南子·論衡·潛夫論·人物志·世說新語·素問·靈樞·諸病源候論·備急千金要方·說苑·劉子·呂氏春秋·顏氏家訓·藝文類聚·太平御覽·禮記·新書·中論·新序·遵生八牋·論語·孟子·管子·韓詩外傳·孔叢子·申鑒·新語·莊子·鬼谷子·中說·長短經·列子·金樓子·墨子·傅子·尹文子·帝範·素履子·伸蒙子·帝學·儒志編) 해당 권 원문 (Kanripo, 쪽 표시 포함)
sources/daizhige/   四庫 밖 상서 6종 간체 입력본 (殆知閣, 장·줄 표시)
data/               정본 데이터 (CSV, UTF-8 BOM, 목록은 ; 로 구분)
schema/tables.json  표마다 열 정의, 형식, 허용값, 참조 관계
scripts/            보고서 변환 · 검증 · 앱용 JSON 빌드
dist/standards/     앱이 내려받는 JSON (빌드 결과)
app/                개운 시뮬레이터 MVP (정적 웹앱, 사진은 브라우저 안에서만 분석)
CHANGELOG.md        보고서를 넣을 때마다 무엇이 바뀌었는지
```

## 표와 연결 관계

| 표 | 내용 | 기본키 | 연결 |
| --- | --- | --- | --- |
| `reports` | 리서치 보고서 원본 목록 | `RPT-A-001` | 모든 행의 `source_report` |
| `classics` | 관상 원전 | `CLS-01` | `rules.classic_ids` |
| `archives` | 디지털 원문 아카이브 | `ARC-01` | |
| `rules` | 정법 규칙 (부위·형태·해석·원문·번역·상태) | `NOSE-01` | 원전, 측정 지표, 개운 카드 |
| `remedies` | 개운·수양 카드 | `REM-MIND-01` | `rules.remedy_ids` |
| `location_defs` | 부위 위치 정의 | `LOC-01` | |
| `metrics` | MediaPipe 478점 측정 지표 | `MET-01` | `rules` |
| `kr_norms` | 한국인 안면 계측 기준치 | `NORM-01` | |
| `features` | 대중 관상 특징 50종 학파 비교 | `FEAT-01` | |
| `panel_candidates` | 패널 인상 실험 후보 | `PANEL-01` | `rules`, `remedies` |
| `measure_items` | 앱 측정 항목 (계산식·기준 범위·보정 방식·사진 방향) | `noseWidth` | `metrics`, `kr_norms` |
| `interpretations` | 측정-해석 연결 (결과 구간별 묘사·해석 문장·역할) | `INT-001` | `measure_items`, `rules` |
| `goal_remedies` | 목표별 개운 처방 | `GR-01` | `remedies` |
| `remedy_actions` | 개운 실천 카드 (단계·확인·주의) | `ACT-01` | `remedies` |

모든 행에는 `source_report`(어느 보고서에서 왔는지)와 `verification`(미검증 / 검증중 / 검증됨 / 수정필요)이 붙는다. 딥리서치 결과는 들어올 때 모두 `미검증`이다. 원문 구절, 서지, 계측 수치를 1차 자료로 확인한 뒤 `검증됨`으로 바꾼다.

## 보고서 추가하기

```bash
python3 scripts/ingest_module_a.py <보고서.md> --report-id RPT-A-002 --title "제목" --date 2026-12-01
python3 scripts/validate.py          # 오류 0이어야 다음 단계
python3 scripts/build_dist.py        # 앱용 JSON
python3 scripts/sync_notion.py       # 노션 생성·갱신 후
python3 scripts/sync_notion.py --verify   # 모든 칸이 CSV와 같은지 확인 (0 rows differ)
```

- 같은 규칙ID·원전명·특징명이 다시 나오면 새 행을 만들지 않고 기존 행을 갱신한다 (자연키 기준 upsert). ID는 한 번 붙으면 바뀌지 않는다.
- 보고서 원문 자체의 결함(깨진 표 등)은 `corrections/<보고서ID>.json`에 기록한다. 변환할 때마다 다시 적용되므로 같은 보고서를 다시 넣어도 보정이 유지된다.
- 모듈 B~E 보고서는 표 구성이 다르므로 모듈별 변환 스크립트(`ingest_module_b.py` 등), `schema/tables.json`의 표 정의, `sync_notion.py`의 SPECS를 추가한다.
- `validate.py`는 필수값, ID 형식, 허용값, 참조 무결성을 검사한다.

## 원전 대조형 규칙 추가하기 (도감)

```bash
python3 scripts/classics_corpus.py search 眉 --main          # 원문에서 찾기 (본문만)
python3 scripts/classics_corpus.py locate "眉過眼者富"         # 인용문 위치 확인
python3 scripts/ingest_classics.py reports/classics/RPT-A-002 --report-id RPT-A-002 --check   # 대조만
python3 scripts/ingest_classics.py reports/classics/RPT-A-002 --report-id RPT-A-002 --title "..." --date 2026-11-30
```

- 입력은 JSON 항목(부위·규칙명·원문 인용·직역·현대어 요약·판정·상태·신뢰점수·개운 카드·측정 등급). 형식은 `scripts/ingest_classics.py` 맨 위 설명.
- 인용문이 원문에 글자 그대로(공백·구두점 무시) 없으면 적재가 멈춘다. 찾으면 원전 ID, 권·쪽(예: `KR3g0045_005-8a`), 본문/주석 층위를 자동으로 채운다.
- 이렇게 들어간 규칙은 `verification=검증중`(인용문 일치는 기계 확인, 번역·해석은 검수 전).
- 지금 원문: 四庫全書 4종(月波洞中記·玉管照神局·太清神鑑·人倫大統賦, 권·쪽 위치), 四部叢刊·四庫 경·사·자·의서 45종(荀子 권1–4·9·14–17·19·20 勸學·修身·非相·大略 등·大戴禮記 권1·4·5·10 文王官人 등·孔子家語 권1–10·白虎通義 권1–11·淮南子 권1–21·論衡 권3 骨相篇 등·潛夫論 권6 相列·人物志 권상–하·世說新語 권하 容止 등·素問 권1–24·靈樞 권1–12·諸病源候論 권15·27–31·備急千金要方 권15–22·25·38·41–43·74·79–82·85·89·說苑 권1–3·6–8·10·16–20·劉子 권1·2·4–8·10·呂氏春秋 권1–5·7·9·11·13·14·17·18·20·23–26·顏氏家訓 전권·藝文類聚 권17 人部·권75 方術部·太平御覽 권364–394 人事部·권729–731 方術部 相·禮記 曲禮·內則·玉藻·少儀·樂記·祭義·表記·緇衣·間傳·儒行·大學·冠義·文王世子·學記·雜記·仲尼燕居·中庸·射義·聘義·新書 권6·8·10·中論 권상·新序 권3–5·7·遵生八牋 권1·2·4·10·論語 권1·2·4–17·19·20·孟子 권2·3·5·6·10–13·管子 권4·13·16·19·韓詩外傳 권1–7·9·10·孔叢子 권1–5·7·申鑒 권3–5·新語 권1–2·莊子 편2·4–6·12·13·15·19·21–24·26·27·31·鬼谷子 전권·中說 권1·3·5·6·8·長短經 권1·列子 권2·4·5·6·8·金樓子 권2·4·5·6·墨子 권1·12·傅子 전권·尹文子 전권·帝範 권2·3·素履子 권중·하·伸蒙子 권중·하·帝學 권4·7·儒志編 전권, 권·쪽 위치)과 殆知閣 입력본 6종(神相全編·柳莊相法·冰鑑·神相鐵關刀·公篤相法·許負相法, 장·줄 위치). 麻衣相法은 아직 없다.
- 중복 검사는 번체·간체·이체자를 맞춘 뒤 기존 인용문과 부분 겹침까지 본다(opencc 있으면 사용).

## 도감 자동 확충 (5시간마다, 소진될 때까지)

예약 작업이 5시간마다 아래 순서로 돈다. 진행 상태는 `reports/classics/progress.json`(부위별 active/closed, 실행 기록).

**원전 우선순위 (학술 신뢰도)**
1. Tier 1–2 정본: 四庫全書·四部叢刊 원문(Kanripo), 正史·經子의 관상 대목(《人物志》 KR3j0011, 《世說新語·容止》 KR3l0002, 《藝文類聚·人部》 KR3k0003, 《太平御覽·人事部》 KR3k0012, 《黃帝內經·靈樞》 五色·陰陽二十五人 등 醫經, 《論衡》 다른 편)
2. 부족할 때만 Tier 3 명청 상서(殆知閣 입력본: 神相全編·柳莊相法·冰鑑·神相鐵關刀·公篤相法)
3. Tier 4(許負相法)는 쓰지 않는다.
새 Kanripo 원문은 add_repo(owner kanripo, repo <ID>, read)로 붙여 scratchpad에 clone한 뒤 필요한 권만 `sources/kanripo/<ID>/`에 복사하고, `classics_corpus.py` BOOKS·`data/classics.csv`(tier, 판본, source_report)에 추가한다.

**배분 규칙**
- 한 번 실행의 목표는 360개(부위 12×30). 진행 중(active) 부위 수로 똑같이 나눈다(내림).
- 어떤 부위가 할당만큼 못 모으면(원문 대조 통과 + 기존과 글자·주장 모두 안 겹침), 찾은 만큼만 넣고 그 부위를 closed로 바꾼다. 모자란 몫은 남은 active 부위에 똑같이 다시 나눠 같은 실행 안에서 더 찾는다. 다시 모자라는 부위가 생기면 같은 방법을 되풀이한다.
- 모든 부위가 closed면 마무리: CHANGELOG에 '도감 확충 완료' 기록 → 사용자 구글 캘린더에 완료 일정 등록 → 예약 작업 삭제.

**한 번 실행 순서**
1. 배치 번호: `data/reports.csv` 마지막 `RPT-A-NNN` + 1 → `reports/classics/RPT-A-NNN/`
2. 후보: `scripts/classics_corpus.py search <字> --main --book <ID>`(정본), 부족하면 `scripts/find_candidates.py <PART> --books 神相全编,柳庄相法,冰鉴,神相铁关刀,公笃相法 --pending reports/classics/RPT-A-NNN`
3. 기준: 원문 그대로 인용, 죽음·수명 예언·여성 전용·범죄 낙인 제외, 요약은 개운(바꿀 수 있는 것) 관점, 2차 인용(類書)은 원서 표기
4. `ingest_classics.py ... --check` 오류 0개 → 적재 → `validate.py`(0 errors) → `build_dist.py` → `build_app.py` → `sync_notion.py --tables reports,classics,rules` → `--verify`(차이 0건)
5. `progress.json`(closed 부위, 실행 기록)·CHANGELOG 갱신 → `main` 커밋·푸시 → Pages 배포 확인

**v2 보강 규칙** (2026-12-14)
- (a) closed와 partial을 구분한다. closed: 해당 부위에서 Tier 1–3 원문을 끝까지 찾아도 원문 대조 통과 + 기존과 글자·주장 모두 안 겹치는 새 규칙이 할당보다 적을 때만(note에 찾아 본 원전·검색어 기록). partial: 시간·사용량이 모자라 할당을 못 채운 경우로, active로 두고 runs에 부위별 "미달 사유: 시간/사용량"을 적어 다음 실행에서 이어서 찾는다.
- (b) 한 실행 안의 재배분은 최대 3바퀴. 남은 몫은 버리고(다음 실행이 다시 360에서 시작) runs에 기록한다.
- (c) 사용량이 바닥나기 전에 마무리한다. 여유가 적으면 더 찾지 말고 지금까지 모은 것으로 검사→적재→동기화→푸시를 끝낸다.
- (d) 검색 기록: runs의 실행 항목에 부위별로 사용한 원전 ID와 검색어를 남겨 같은 검색을 되풀이하지 않는다.
- (e) 보조 표 확충(규칙 작업 뒤 여유가 있을 때만, 한 실행에 1개 표): progress.json `aux`에 표마다 status·연속 0건 횟수를 두고, 마지막 작업이 가장 오래된 active 표 1개를 고른다. 대상은 `classics.csv`(관상 관련 학술 정본), `remedies.csv`(원전의 개운·수양 구절만, `classics_corpus.py locate`로 원문 일치 확인, 현대 근거는 DOI가 확인되는 논문만), `kr_norms.csv`(한국인 안면 계측 논문만, 논문에 없는 백분위는 비움), `archives.csv`(원전 원문 제공 기관·디지털 아카이브, 저작권 조건 기재). 새 행은 verification 미검증. 새 행 0개가 2회 연속이면 그 표는 closed. `features.csv`·앱 연결표·metrics·panel_candidates는 자동 확충하지 않는다.
- 실행 상태: runs 항목은 status `running`으로 시작해 `done`/`failed`/`sync_pending`으로 끝낸다. 이전 실행이 `running`이고 5시간 이내면 새 실행은 바로 끝내고, 5시간이 지났으면 `abandoned`로 바꾸고 진행한다.

## 노션 동기화

- 대상: 노션 페이지 "관상도감 표준 데이터 DB" 아래 데이터베이스 8개 (`notion/config.json`). 행 ID ↔ 노션 페이지 ID는 `notion/page_ids.json`.
- `sync_notion.py`는 각 데이터베이스의 제목 열(ID)로 행을 찾아, 다르면 갱신하고 없으면 만든다. CSV에 없는 노션 행은 지우지 않고 알려만 준다.
- 노션 키는 이 클라우드 환경의 네트워크 설정에 저장되어 자동으로 붙는다. 다른 곳에서 돌릴 때는 `NOTION_TOKEN` 환경 변수에 노션 통합 토큰을 넣고, 통합을 허브 페이지에 연결해야 한다.
- 노션에서 직접 고친 내용은 다음 동기화 때 CSV 값으로 덮어써진다. 노션에서 검수한 수정은 먼저 CSV(또는 corrections)에 반영한다.

## 앱 (개운 시뮬레이터)

공개 주소: https://taezzixo.github.io/physiognomy/ — `main`에서 `app/`·`dist/`가 바뀌면 `.github/workflows/pages.yml`이 검사 후 `gh-pages` 브랜치로 자동 배포한다.

```bash
python3 scripts/build_app.py                       # DB 표 → app/data/bindings.json, 연결 검사, 표준 얼굴 모형 추출
cd app && python3 -m http.server 8000              # http://localhost:8000
```

화면 흐름
1. 사진 칸 4개: 정면(필수) · 정면 한 장 더 · 옆모습 45° · 반대쪽 45°. 칸마다 촬영 가이드, 바꾸기·빼기 버튼. 사진을 넣거나 바꾸면 바로 다시 계산한다.
2. 사진마다 품질 점수(얼굴 크기·선명도·밝기·각도·표정). 사람 얼굴이 없거나(동물·사물·그림), 여러 사람이거나, 칸과 방향이 다르거나, 같은 사진을 두 번 넣으면 그 사진은 쓰지 않고 이유를 알려 준다.
3. 해석 신뢰도 = 사진 품질 50% + 측정한 항목 비율 25% + 정면 여러 장 일치 15% + 옆모습 10%.
4. 전체 해석(얼굴의 틀 → 상정 → 중정 → 하정) → 나의 강점(전부) → 개운 처방(얼굴에서 나온 이유가 있거나 목표 1·2순위면 전부, 앞 3개가 핵심) → 다듬을 곳·다른 관점 → 측정값 상세.

데이터 수정 흐름 (노션 → 홈페이지)
1. 노션의 `측정-해석 연결`, `개운 실천 카드`, `목표별 개운 처방`, `측정 항목`에서 문장·기준을 고친다.
2. `python3 scripts/sync_notion.py --pull --tables interpretations,remedy_actions,goal_remedies,measure_items` — 노션 수정분을 CSV로 가져온다.
3. `validate.py` → `build_dist.py` → `build_app.py` → 커밋·푸시하면 홈페이지가 자동으로 바뀐다.

계산 메모
- `app/engine.js`: 사진별 측정 → 품질 → 여러 장 합치기(품질 가중 평균, 사진끼리 차이로 일치 판정) → 분류 → 총평·강점·처방. 화면과 분리된 순수 함수.
- 보정: MediaPipe 기준점은 인체계측 기준점과 위치가 달라(예: 10번은 머리선이 아니라 이마 중간) 비율이 체계적으로 어긋난다. 모델 파일에 든 표준 얼굴 모형(`app/config/canonical_face.json`)을 평균 얼굴로 보고 보정한다. 모형은 한국인 평균이 아니므로 한국인 사진 표본으로 다시 맞춰야 한다.
- 옆모습 항목(콧뿌리·코끝·턱끝)은 얼굴 좌표계의 앞쪽 깊이로 잰다. MediaPipe 깊이는 학습된 추정값이라 표준 모형 쪽으로 끌리는 경향이 있어 잠정이다.
- 촬영 거리·원근 보정: 가까운 셀카는 코·입·얼굴 길이가 부풀어 보인다(30cm에서 코 너비 약 +25%). `app/exif.js`가 원본 JPEG의 35mm 환산 초점거리를 읽고(없으면 26mm 가정), `estimateDistance()`가 홍채 지름(11.7mm)으로 거리를 재고, `undistortLandmarks()`가 점마다 깊이로 멀리서 찍은 모양으로 되돌린다. 정면 사진만 보정하고 보정 전 값은 `rawValues`에 남긴다. 거리 민감 항목은 앱이 켜질 때 표준 얼굴 모형으로 계산한다.
- 테스트: `node tests/undistort.test.mjs`(거리별·pitch ±15° 보정 전/후 오차 표, 기준 미달이면 종료 코드 1), `node tests/exif.test.mjs`.
- 실사진으로 확인하기: 같은 사람을 같은 조명·무표정으로 30·50·100·150cm에서 찍는다(폰 카메라 원본, 1배 줌, 얼굴을 화면 가운데). 앱에서 한 장씩 넣고 브라우저 콘솔에서 `__gw.slots[0].photo.face.m.rawValues`(보정 전)와 `.values`(보정 후), `.dist.distanceMm`을 적는다. 항목별로 네 거리 값의 편차((최대−최소)/평균)를 보정 전/후로 비교해, 보정 후 편차가 줄면 보정이 맞는 것이다. 추정 거리는 줄자로 잰 거리(카메라→눈)와도 비교한다.
- `app/vendor/mediapipe/`, `app/models/face_landmarker.task`: `@mediapipe/tasks-vision` 0.10.35 (Apache-2.0)와 공식 모델 파일 (CDN 없이 동작).

## 규칙 상태

| 상태 | 뜻 | 앱 노출 |
| --- | --- | --- |
| 표준 | 정법 원전끼리 일치 | v1_included=TRUE 이면 노출 |
| 학파별 해석 | 원전·학파 간 해석이 갈림 | "다른 관점" 표시와 함께 노출 |
| 현대 해석 | 원전에 없고 근현대에 생긴 해석 | 현대 해석임을 표시하고 노출 |
| 서비스 사용 제외 | 수명·성차별·범죄 낙인·의료 오인 등 | 노출 안 함, 내부 아카이브 |
