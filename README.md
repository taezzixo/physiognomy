# 관상도감 표준 데이터

관상도감 개운 시뮬레이터가 쓰는 표준 데이터의 정본(source of truth)이다. 리서치 보고서를 받으면 스크립트로 표를 뽑아 `data/*.csv`에 합치고, 노션 데이터베이스는 이 CSV를 보고 편집하는 화면으로 쓴다.

## 구조

```
reports/            받은 리서치 보고서 원본 (모듈별)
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

## 노션 동기화

- 대상: 노션 페이지 "관상도감 표준 데이터 DB" 아래 데이터베이스 8개 (`notion/config.json`). 행 ID ↔ 노션 페이지 ID는 `notion/page_ids.json`.
- `sync_notion.py`는 각 데이터베이스의 제목 열(ID)로 행을 찾아, 다르면 갱신하고 없으면 만든다. CSV에 없는 노션 행은 지우지 않고 알려만 준다.
- 노션 키는 이 클라우드 환경의 네트워크 설정에 저장되어 자동으로 붙는다. 다른 곳에서 돌릴 때는 `NOTION_TOKEN` 환경 변수에 노션 통합 토큰을 넣고, 통합을 허브 페이지에 연결해야 한다.
- 노션에서 직접 고친 내용은 다음 동기화 때 CSV 값으로 덮어써진다. 노션에서 검수한 수정은 먼저 CSV(또는 corrections)에 반영한다.

## 앱 (개운 시뮬레이터 MVP)

공개 주소: https://taezzixo.github.io/physiognomy/ — `main`에서 `app/`이 바뀌면 `.github/workflows/pages.yml`이 검사 후 `gh-pages` 브랜치로 자동 배포한다.

```bash
python3 scripts/build_app.py                       # dist → app/data 복사, 연결표 검사, 표준 얼굴 모형 추출
cd app && python3 -m http.server 8000              # http://localhost:8000
```

- 정적 파일만으로 돈다 (GitHub Pages·Netlify 등에 `app/` 폴더를 그대로 올리면 된다). 사진은 서버로 가지 않는다.
- `app/engine.js`: 478점 → 측정값 13종 → 보정 → 분류 → 규칙 연결 → 강점 3 · 다른 관점 · 개운 처방 3 (화면과 분리된 순수 함수).
- `app/config/bindings.json`: 측정값과 규칙·처방을 잇는 연결표. 기준 범위, 보정 방식(calib), 목표별 처방이 여기 있다. 규칙을 바꾸려면 이 파일만 고치고 `build_app.py`로 검사한다.
- 보정: MediaPipe 기준점은 인체계측 기준점과 위치가 달라(예: 10번은 머리선이 아니라 이마 중간) 비율이 체계적으로 어긋난다. 모델 파일에 든 표준 얼굴 모형(`app/config/canonical_face.json`)을 평균 얼굴로 보고, 그 값이 기준 범위 가운데에 오도록 맞춘다. 모형은 한국인 평균이 아니므로 한국인 사진 표본이 모이면 다시 맞춰야 한다.
- 처방 점수: 다듬을 곳 +3, 다른 관점 +2, 강점 살리기 +1, 목표 +2, 오늘 바로 할 수 있는 처방 +1 → 상위 3개.
- `app/vendor/mediapipe/`, `app/models/face_landmarker.task`: `@mediapipe/tasks-vision` 0.10.35 (Apache-2.0)와 공식 모델 파일을 그대로 넣었다 (CDN 없이 동작).

## 규칙 상태

| 상태 | 뜻 | 앱 노출 |
| --- | --- | --- |
| 표준 | 정법 원전끼리 일치 | v1_included=TRUE 이면 노출 |
| 학파별 해석 | 원전·학파 간 해석이 갈림 | "다른 관점" 표시와 함께 노출 |
| 현대 해석 | 원전에 없고 근현대에 생긴 해석 | 현대 해석임을 표시하고 노출 |
| 서비스 사용 제외 | 수명·성차별·범죄 낙인·의료 오인 등 | 노출 안 함, 내부 아카이브 |
