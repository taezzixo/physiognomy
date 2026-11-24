# 관상도감 표준 데이터

관상도감 개운 시뮬레이터가 쓰는 표준 데이터의 정본(source of truth)이다. 리서치 보고서를 받으면 스크립트로 표를 뽑아 `data/*.csv`에 합치고, 노션 데이터베이스는 이 CSV를 보고 편집하는 화면으로 쓴다.

## 구조

```
reports/            받은 리서치 보고서 원본 (모듈별)
data/               정본 데이터 (CSV, UTF-8 BOM, 목록은 ; 로 구분)
schema/tables.json  표마다 열 정의, 형식, 허용값, 참조 관계
scripts/            보고서 변환 · 검증 · 앱용 JSON 빌드
dist/standards/     앱이 내려받는 JSON (빌드 결과)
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
python3 scripts/validate.py
python3 scripts/build_dist.py
```

- 같은 규칙ID·원전명·특징명이 다시 나오면 새 행을 만들지 않고 기존 행을 갱신한다 (자연키 기준 upsert). ID는 한 번 붙으면 바뀌지 않는다.
- 모듈 B~E 보고서는 표 구성이 다르므로 모듈별 변환 스크립트(`ingest_module_b.py` 등)와 `schema/tables.json`의 표 정의를 추가한다.
- `validate.py`는 필수값, ID 형식, 허용값, 참조 무결성을 검사한다. 오류가 0이어야 커밋한다.

## 규칙 상태

| 상태 | 뜻 | 앱 노출 |
| --- | --- | --- |
| 표준 | 정법 원전끼리 일치 | v1_included=TRUE 이면 노출 |
| 학파별 해석 | 원전·학파 간 해석이 갈림 | "다른 관점" 표시와 함께 노출 |
| 현대 해석 | 원전에 없고 근현대에 생긴 해석 | 현대 해석임을 표시하고 노출 |
| 서비스 사용 제외 | 수명·성차별·범죄 낙인·의료 오인 등 | 노출 안 함, 내부 아카이브 |
