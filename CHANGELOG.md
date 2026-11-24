# 변경 기록

## 2026-11-24 · RPT-A-001 모듈 A 정법 규칙 DB 고도화 리서치

첫 적재. 모든 행 `verification=미검증`.

| 표 | 추가 | 비고 |
| --- | --- | --- |
| classics | 14 | Tier 1~4 |
| archives | 7 | |
| rules | 64 | v1 포함 52, 서비스 사용 제외 12 |
| remedies | 13 | 유효 12, 비활성 1 (REM-EXCL-01) |
| location_defs | 9 | |
| metrics | 20 | 규칙 ID 범위 표기를 개별 ID로 풀어 연결 |
| kr_norms | 15 | 출처 논문 확인 필요 |
| features | 50 | |
| panel_candidates | 20 | |

적재 후 수정
- 원전 URL 중 괄호가 들어간 주소의 끝이 잘리던 문제 수정 (CLS-02~04)
- 측정 등급 정규화 보완: '측정 불가', '단일 정지사진 불가' 표기 처리 (MET-17, MET-20 등)
- MET-08: 보고서 211행 표가 원문에서 깨져 '정상 판정 기준'·'왜곡 위험'이 빠짐 → `corrections/RPT-A-001.json`으로 수식 복원, `verification=수정필요`
- 노션 데이터베이스 8개에 217행 동기화, `sync_notion.py --verify` 결과 차이 0건

검토할 것
- 원전 목록에 없는 《약칭》 4건: 五總龜(BROW-03), 石室賦(CHIN-02), 東坡志林(EAR-03), 公篤(FACE-05)
- A-2 상세(원문·번역)가 없는 규칙 5건: FACE-05, BROW-06, EYE-04, NOSE-06, MOLE-06 (A-6 통합표에만 있음)
- kr_norms의 출처 논문(Park et al. 2023, Kwon et al. 2021, Choe et al. 2004 등) 원문 대조
