# cc 로 매출 보내기

cc(업무 관제, https://cc-opal-seven.vercel.app) 「방향」 화면의 페이퍼크래프트 칸에 올해 매출과 진행 중인 프로젝트 수가 보이게, 이 서비스가 하루 한 번 합계를 보낸다.
cc 쪽 규격: https://cc-opal-seven.vercel.app/api/v1/metrics/guide

| 무엇 | 값 |
|---|---|
| 라우트 | `/api/cron/cc-metrics` (`src/app/api/cron/cc-metrics/route.ts`) |
| 주기 | 매일 03:10 (한국 시간) — `vercel.json` `10 18 * * *` |
| 보내는 것 | 지난해 1월부터 이번 달까지 달마다의 매출(`revenue`), 이번 달 칸의 프로젝트 진행 수(`projects`). 지난해도 매번 보내 연말 마지막 실행 뒤에 고친 값이 빠지지 않는다. 아직 오지 않은 달은 보내지 않는다(cc 가 요청 전체를 거절한다) |
| 매출의 뜻 | 관리자 「이번 달 매출」·월 정산과 같은 `summarizeMonth().revenue` — 공급가액(부가세 별도), 납기의 달, 취소 배정 제외 |
| 진행 수의 뜻 | `/admin/quotes` 의 「진행 중 N건」 — Drop 이 아닌 활성 단계의 문의 |
| 계산 | `src/lib/cc-metrics.ts` (시험 `tests/cc-metrics.test.mjs`) |
| 켜고 끄기 | cc 「자동화」 스위치 `cc-metrics` (`cron_switches`) |

## 환경변수

| 이름 | 뜻 |
|---|---|
| `CC_METRICS_KEY` | cc 설정 › 데이터 연결에서 「페이퍼크래프트」로 만든 연결 열쇠(`ccm_…`). Vercel 에만 둔다 — 코드·로그에 적지 않는다. 없으면 라우트가 503 으로 끝난다 |
| `CC_METRICS_URL` | (없어도 됨) 보낼 곳을 바꿀 때만. 기본은 운영 cc |

## 손으로 부르기

- 지금 보내기: `curl -X POST https://papercraft.kr/api/cron/cc-metrics -H "x-intake-token: $OUTREACH_INTAKE_TOKEN"`
- 더 옛 해 채우기(한 번): 같은 명령에 `?year=2024`
- 확인: cc 설정 › 데이터 연결의 「받은 값」 표가 `/admin/settlements?month=YYYY-MM` 의 매출과 같아야 한다.

고객 이름·견적 내역 같은 낱건 자료는 보내지 않는다. 달마다의 합계와 건수만 보낸다.
