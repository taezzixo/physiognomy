# 배포 합격 기준

`gate.json`의 기준을 모두 넘어야 배포된다. 기준은 측정하기 전에 정했고, 낮추려면 이유를 CHANGELOG에 적는다.

| 파일 | 하는 일 |
| --- | --- |
| `gate.json` | 지표와 합격 수치 |
| `benchmark.mjs` | 가상 얼굴 200명으로 거리·자르기·잡음에 대한 안정성을 잰다 (CI에서 매번) |
| `realphoto.mjs` | 실제 사진 결과를 합계로만 남긴다 (로컬에서만) |
| `gate.mjs` | 기준과 비교해 합격·미달을 정한다 |
| `measure-noise.mjs` | 경계 완충대에 쓰는 `MEASURE_SD` 표를 계산한다 |

재는 것은 측정의 안정성이다. 관상 해석이 맞는지는 재지 않는다. 가상 얼굴의 비율은 앱이 쓰는 기준 범위에서 뽑으므로, 기준 범위 자체가 틀렸는지도 알 수 없다.

## 실제 사진 다시 재기 (엔진·`measure_items.csv`가 바뀔 때마다)

1. 사진을 저장소 밖 폴더에 둔다. 이름은 `01F.jpg`, `02M.jpg`처럼 번호 두 자리 + 성별. 본인 동의를 받은 휴대폰 원본(자르지 않고, 메신저를 거치지 않은 것)이 좋다.
2. `python3 quality/extract_landmarks.py ~/사진폴더 ~/lm.json`
3. `node quality/realphoto.mjs ~/lm.json` → `quality/realphoto.json`(합계만)을 커밋한다.

저장소가 공개라서 사진과 얼굴 기준점은 올리지 않는다. 완충대 폭(`EDGE.k`)을 조정할 때는 `BENCH_SEED=11 node quality/benchmark.mjs`처럼 다른 얼굴을 쓴다.
