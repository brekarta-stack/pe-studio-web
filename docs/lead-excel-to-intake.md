# 주간 리드 발굴 엑셀 → 인테이크 요청 본문

드라이브 「페이퍼토이 리드 발굴」의 `paper_toy_leads_YYYY-MM-DD.xlsx`(또는 그 Leads 시트 CSV)에서 **한 주의 행**을 골라
`POST /api/admin/outreach/intake` 가 받는 요청 본문 JSON 을 만든다. 운영 입구는 부르지 않는다 — 보내는 일은 사람 확인 뒤 따로 한다.

```bash
node scripts/lead-sheet-to-intake.mjs paper_toy_leads_2026-11-30.xlsx --week 2026-W49 > body.json 2> report.json
# 실행일 하나만: --date 2026-11-30 · 파일로: --out body.json --report report.json
```

- 입력: `.xlsx`(시트 `Leads`, 없으면 「기관·기업명」 머리글이 있는 첫 시트) 또는 `.csv`(첫 줄 머리글, UTF-8).
  **그 실행일에 저장된 파일**(`paper_toy_leads_<실행일>.xlsx`)을 쓴다. 루틴은 매주 지난 행을 이어 붙이지만, 같은 기관이 나중에 다시 갱신되면
  「최근 갱신일」이 덮여서 최신 파일로는 지난 주의 갱신 행을 찾지 못한다(신규 행은 찾는다). 1904 날짜 체계 통합 문서는 거절한다.
- 대상: `--week YYYY-Www`(ISO 주, 월~일) 또는 `--date YYYY-MM-DD`(실행일) 중 하나.
- Node 22.18 이상(`.ts` 를 옵션 없이 읽는 판).
- `--out`·`--report` 는 새 이름만 받는다 — 같은 이름(번호 붙은 `-2` 등 포함, 대소문자 무시)의 파일이 이미 있거나 입력 파일·서로와 겹치면 아무것도 쓰지 않고 멈춘다.
  지난 실행의 본문이 이번 결과처럼 남아 잘못 보내지는 일을 막기 위해서다.
- 표준출력: 한 줄에 요청 본문 하나. 보통 한 줄이다. 그 주에 실행일이 둘이거나(재실행) 100행이 넘으면 여러 줄이고, 줄마다 한 번씩 보낸다.
- 표준오류: 검사 보고 JSON(아래). Node 가 `.ts` 를 읽을 때 경고를 먼저 찍을 수 있어, 기계가 읽을 때는 `--report` 파일을 쓴다.
- 종료 코드: 0 성공(버린 행이 있어도 0 — 보고의 `dropped` 를 본다), 1 파일·머리글·출력 경로 오류 또는 한 기관이 한 실행일에 100행 초과, 2 사용법 오류,
  3 본문은 만들었지만 못 읽는 날짜가 있음(보고 `unreadableDates` 의 행 번호·원래 값을 보고 고친 뒤 다시 돌린다 — 그 행은 그 주에서 빠졌을 수 있다).

## 출력 모양 — 입구 API 의 `sheet` 요청

```json
{"sheet":{"runDate":"2026-11-30","file":"paper_toy_leads_2026-11-30.xlsx","rows":[{"발굴일":"2026-11-30","트랙":"brand","기관·기업명":"…","…":"…","최근 갱신일":"2026-11-30"}]}}
```

`leads` 가 아니라 `sheet` 로 내보내는 이유: 칸 → 필드 매핑과 「그 주 행」 판정의 정본은 서버(`src/lib/papertoy-leads.ts`)다.
여기서 매핑을 또 만들면 둘이 조용히 어긋난다. 그래서 이 스크립트는 행을 머리글 그대로 담고, 서버와 **같은 코드**
(`sheetToLeads` → `validateLead` → `planIntake`)로 행마다 미리 돌려 통과한 행만 본문에 넣는다. 출력은 테스트에서 같은 코드로 다시 검증한다.
`dryRun` 은 붙이지 않는다 — 보내는 쪽이 정한다.

## 입구 API 계약 (코드에서 읽은 것)

| 항목 | 값 | 근거 |
|---|---|---|
| 본문 | `leads` 배열 또는 `sheet` 객체 중 하나(둘 다면 400). 선택 `dryRun: true` | `route.ts` |
| `sheet` | `runDate`(YYYY-MM-DD, 필수) · `rows`(배열, 필수, **100행 상한**) · `file`(선택, 200자) | `sheetToLeads` |
| `leads` | 200건 상한(넘으면 413). `org` 만 필수 | `route.ts` `MAX_LEADS`, `validateLead` |
| 길이(넘으면 자름) | `org`·`segment`·`contactName`·`contactEmail`·`phone`·`sourceFile` 200 · `subject` 300 · `nextAction` 500 · `signal` 2000. 주소 칸은 2000자를 넘거나 http(s)가 아니면 그 칸만 버림 | `STRING_FIELDS`, `LIMITS` |
| 점수 | 1..5 정수만, 아니면 `null` | `validateLead` |
| 기관 동일성 | `normalizeOrgKey(org)` — NFKC·소문자, 괄호 안 지움, (주)·주식회사 같은 접두어와 시청·재단 같은 접미어 정리, 문장부호·공백 제거 | `lead-activity-types.ts` |
| 판정 | 처음 보는 기관 `create`, 있던 기관(Drop 포함) `merge`(활동 기록 한 줄), 같은 묶음 재전송 `already`, 정규화 불가·검증 실패 `skip` | `planIntake`, `applyBatchDedupe` |
| 응답 | `{ ok, summary:{created,merged,already,skipped}, sheet:{runDate,batch,newRows,updatedRows,ignoredRows}, results:[{org,orgKey,action,id?,existingId?,reason?}] }` — 전부 정상이면 200, 하나라도 skip·error 면 207 | `route.ts` |
| 건수 대조 | `GET ?batch=papertoy-weekly:<runDate>` 의 `records` = 엑셀 그 주 행 수 | `route.ts` GET |

180일 중복 「경고」는 이 입구에 없다 — 입구는 같은 기관을 기간과 상관없이 기존 행에 합친다. 경고는 보드에서 사람이 리드를 직접 등록할 때만 뜬다(`src/app/admin/outreach/actions.ts` 의 `isRecentlyProposed(…, 180)`).

## 열 → 필드 대응

서버(`sheetToLeads`)가 하는 매핑을 옮겨 적었다. 이 스크립트는 날짜 칸만 손댄다.

| 엑셀 열 | 인테이크 필드 | 규칙 |
|---|---|---|
| 발굴일 | (그 주 판정) · `createdAt`=runDate | 이 스크립트가 YYYY-MM-DD 로 맞춘다(엑셀 날짜 일련번호·시각 붙은 문자열). 발굴일이 runDate 면 **신규** |
| 최근 갱신일 | (그 주 판정) | 발굴일이 그날이 아니고 최근 갱신일이 그날이면 **갱신** |
| 기관·기업명 | `org` | 비면 버림. 정규화는 서버가 `normalizeOrgKey` 로 |
| 카테고리 | `segment` | 비면 트랙으로: brand → 기업, institution → 기관 |
| 트랙 | (`segment` 대체값) | |
| 담당자(추정) | `contactName` | 비면 키를 뺀다 |
| 연락처(전화) | `phone` | 〃 |
| 이메일 | `contactEmail` | 〃 |
| 제안 IP 아이디어 | `subject` | 300자에서 자름 |
| 신호 요약 | `signal` | 이 스크립트가 실행일 뒤에 붙은 `[날짜]` 신호를 뗀다(월요일 기록에 수요일 신호가 섞이지 않게). 서버는 갱신 행에서 `[runDate]` 뒤의 그 주 몫만 쓴다 |
| 출처 URL | `sourceUrl` | |
| 점수 | `score` | 1..5 정수가 아니면 `null` |
| 다음 액션 | `nextAction` | |
| (파일 이름) | `sourceFile` | 입력 파일 이름 |
| — | `stage`=`sourced`, `batch`=`papertoy-weekly:<runDate>` | 서버가 붙인다 |

버리는 열: **추정 담당부서 · 컨택 경로 · 상태** — 인테이크 필드가 없다. 본문에는 담기지만 서버가 읽지 않는다.
머리글에 없는 다른 열은 본문에 담지 않는다. 다른 시트(Queries · Runs)는 읽지 않는다.

## 행 처리 규칙

- **그 주 행**: 범위 안의 발굴일·최근 갱신일을 실행일 후보로 두고, 서버 `classifyRow` 가 그 실행일의 신규·갱신으로 보는 행만 고른다. 실행일마다 본문 하나.
  같은 주에 월요일 발굴·수요일 갱신이면 그 행은 두 실행일에 한 번씩 들어간다(실행일마다 활동 기록 한 줄). 그래서 `weekRows` 는 (행, 실행일) 쌍의 수다.
- **버리는 행**(보고 `dropped`, 행 번호·실행일·출처 키·기관명·사유): 기관명이 빈 행, 서버 검증에 떨어지는 행, 정규화할 수 없는 기관명.
  나머지 행은 그대로 변환된다. 항상 `weekRows = converted + dropped.length`.
- **같은 기관 여러 행은 합치지 않는다.** 서버가 한 묶음 안에서 첫 행은 create, 다음 행은 merge 로 붙이고, 엑셀 한 행 = 활동 기록 한 줄이어야
  `records` 대조가 맞기 때문이다. 보고의 `orgs` 는 서버가 쓸 기관 키(200자로 자른 뒤 정규화) 기준, 기간 전체에서 중복 없이 센 기관 수라 행 수보다 작을 수 있다(「문경시」「문경시청」 → 1).
- **100행 넘으면 나눈다.** 같은 기관 행(서버 기관 키 기준)은 한 본문에 둔다 — 갈라지면 뒤 요청의 행이 「이미 들어감」으로 빠져 활동 기록이 빠진다.
  한 기관이 한 실행일에 100행을 넘으면 나눌 방법이 없어 본문을 만들지 않고 멈춘다.
- **멱등**: 같은 파일·같은 대상이면 출력이 바이트까지 같다(행 순서는 시트 순서, 키 순서는 고정).
  서버 쪽 멱등은 묶음 꼬리표(`papertoy-weekly:<runDate>`)가 맡는다 — 같은 본문을 다시 보내도 `already` 로 건너뛴다.
- **출처 키**: 행마다 `sha256(시트 이름 + 셀 값)` 앞 12자를 만들지만 **보고에만** 싣는다. `sheet.rows` 에 그 값을 받을 칸이 없다
  (모르는 키는 서버가 무시해 저장되지 않는다).

## 보고 모양

```json
{ "file": "…", "sheet": "Leads", "range": {"from":"2026-11-30","to":"2026-12-06"}, "runDates": ["2026-11-30"],
  "sheetRows": 8, "weekRows": 3, "converted": 3,
  "dropped": [ {"row": 5, "runDate": "2026-11-30", "rowKey": "…", "org": "", "reason": "기관·기업명이 비어 있습니다."} ],
  "unreadableDates": [ {"row": 9, "column": "발굴일", "value": "11/30/26"} ],
  "orgs": 3, "bodies": 1, "missingColumns": [] }
```

## 확인 필요

- 엑셀이 아니라 Drive 의 텍스트 내보내기에서 만든 CSV 로 시범을 돌렸다(아래). 루틴이 만든 xlsx 원본을 이 스크립트로 직접 읽어 본 적은 아직 없다 — 같은 형식의 테스트용 xlsx 로만 확인했다.
- 2026-12-07 · 12-14 날짜 파일이 드라이브에 없다(2026-12-14 확인). 루틴이 그 두 주에 돌지 않았거나 저장에 실패한 것으로 보인다.
- 과거 주(2026-10-12 ~ 11-30, 리드 8곳) 보드 반영과 루틴 연결(토큰·지시문·운영 반영)은 대표님 확인 사항(C-20261130-04)에 묶여 있다.

## 시범 변환 (2026-12-14)

`paper_toy_leads_2026-11-30.xlsx` 의 Leads 시트(8행)를 `--week 2026-W49` 로 돌렸다: 그 주 행 3 · 변환 3 · 버림 0 · 기관 3.
출력은 서버 코드로 다시 돌려 신규 3 · 갱신 0 · 무시 0 · 오류 0, 판정은 전부 create(빈 보드 기준)였다. Runs 시트의 그 주 「신규 3 · 갱신 0」과 같다.
W48 은 행 4 · 변환 4 · 기관 4(Runs 「신규 4」와 같음), W50 은 행 0 이다. 고객 정보가 든 본문은 저장소에 두지 않았다.
