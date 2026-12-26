/**
 * 작업 공고(선착순 배정) 테스트 (node --test)
 *   node --test tests/job-board.test.mjs
 *
 * 틀리면 조용히 사고가 나는 것만 본다:
 *   · 공고 입력 검증 (작업비·마감일 필수, 지난 마감일 거부, 금액 표기)
 *   · 마감 알림 단계 (50·25·10%, 여러 단계를 한꺼번에 지났을 때 한 통만, 마감 후 침묵)
 *   · 작업자 화면에 고객 신원·견적가가 나갈 길이 없는가 (조회 컬럼·메일 본문)
 *   · 가져간 공고는 작업자에게 보이지 않는가
 *   · DB 제약·크론 설정이 코드와 맞는가
 */
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

import {
  ADMIN_WORKER,
  JOB_STATUSES,
  WORKER_ROSTER,
  deadlineMs,
  dueAlertStage,
  formatRemaining,
  isIsoDate,
  isVisibleToWorkers,
  parseWon,
  validatePosting,
  workerEmail,
  postingAlertArtistIds,
  postingAlertNames,
  postingRecipients,
  toFeedItem,
  workerEvents,
  workerName,
  rosterWorkerByEmail,
  safeArtistNext,
  packCalendarRef,
  unpackCalendarRef,
  LOGIN_LINK_MAX_PER_DAY,
  LOGIN_LINK_MAX_PER_WINDOW,
} from "../src/lib/job-board-types.ts";
import { dueAlertMail, loginLinkMail, newJobMail } from "../src/lib/job-mail-content.ts";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

/* ── 명단 ─────────────────────────────────────────────────── */

test("명단: 운영자가 준 세 사람과 메일 주소, 관리자 가져가기는 오세기", () => {
  const byName = Object.fromEntries(WORKER_ROSTER.map((w) => [w.name, w.email]));
  assert.deepEqual(byName, {
    오세기: "papercraft@stage.ai.kr",
    김철호: "finalpaper@naver.com",
    박형미: "dinonabi@naver.com",
  });
  assert.equal(ADMIN_WORKER.name, "오세기");
  assert.equal(ADMIN_WORKER.artistId, "artist-mru5nxr5", "운영 DB 의 id — 시드 artist-04 아님");
});

test("workerEmail: 명단이 우선, 없으면 포털 계정 이메일, 둘 다 없으면 null", () => {
  assert.equal(workerEmail("artist-01", "other@gmail.com"), "finalpaper@naver.com");
  assert.equal(workerEmail("artist-02", " moon@naver.com "), "moon@naver.com");
  assert.equal(workerEmail("artist-02", null), null);
  assert.equal(workerEmail("artist-02", ""), null);
});

/* ── 입력 검증 ────────────────────────────────────────────── */

test("parseWon: 쉼표·원·만 단위를 읽고, 이상한 값은 NaN", () => {
  assert.equal(parseWon("1,500,000"), 1_500_000);
  assert.equal(parseWon("150만"), 1_500_000);
  assert.equal(parseWon("1.5만"), 15_000);
  assert.equal(parseWon("38,000원"), 38_000);
  assert.equal(parseWon(""), null);
  assert.equal(parseWon("  "), null);
  assert.equal(parseWon(null), null);
  assert.ok(Number.isNaN(parseWon("12a")));
  assert.ok(Number.isNaN(parseWon("-100")));
});

test("isIsoDate: 존재하지 않는 날짜는 거부", () => {
  assert.ok(isIsoDate("2026-11-30"));
  assert.ok(!isIsoDate("2026-02-30"));
  assert.ok(!isIsoDate("2026-11-3"));
  assert.ok(!isIsoDate(""));
});

const TODAY = "2026-11-13";

test("validatePosting: 공고는 작업비·마감일이 있어야 하고, 지난 마감일은 거부", () => {
  const base = { clientAmount: "3,800,000", artistFee: "1,500,000", dueDate: "2026-11-20", memo: "  메모  " };
  const ok = validatePosting(base, { open: true, todayKst: TODAY });
  assert.deepEqual(ok, { ok: true, value: { clientAmount: 3_800_000, artistFee: 1_500_000, dueDate: "2026-11-20", memo: "메모" } });

  assert.equal(validatePosting({ ...base, artistFee: "" }, { open: true, todayKst: TODAY }).ok, false);
  assert.equal(validatePosting({ ...base, artistFee: "0" }, { open: true, todayKst: TODAY }).ok, false);
  assert.equal(validatePosting({ ...base, dueDate: "" }, { open: true, todayKst: TODAY }).ok, false);
  assert.equal(validatePosting({ ...base, dueDate: "2026-11-12" }, { open: true, todayKst: TODAY }).ok, false);
  // 오늘 마감은 허용 (그날 23:59 KST 까지)
  assert.equal(validatePosting({ ...base, dueDate: TODAY }, { open: true, todayKst: TODAY }).ok, true);
  // 견적가는 선택
  assert.equal(validatePosting({ ...base, clientAmount: "" }, { open: true, todayKst: TODAY }).ok, true);
});

test("validatePosting: 저장만(open=false)은 빈 칸을 허용하되 형식 오류는 막는다", () => {
  assert.equal(validatePosting({ clientAmount: "", artistFee: "", dueDate: "", memo: "" }, { open: false, todayKst: TODAY }).ok, true);
  assert.equal(validatePosting({ clientAmount: "abc", artistFee: "", dueDate: "", memo: "" }, { open: false, todayKst: TODAY }).ok, false);
  assert.equal(validatePosting({ clientAmount: "", artistFee: "", dueDate: "2026-13-01", memo: "" }, { open: false, todayKst: TODAY }).ok, false);
  assert.equal(validatePosting({ clientAmount: "", artistFee: "", dueDate: "", memo: "x".repeat(2001) }, { open: false, todayKst: TODAY }).ok, false);
  assert.equal(validatePosting({ clientAmount: "99999999999", artistFee: "", dueDate: "", memo: "" }, { open: false, todayKst: TODAY }).ok, false);
});

/* ── 마감 알림 ────────────────────────────────────────────── */

test("deadlineMs: 마감일 23:59:59 KST", () => {
  assert.equal(new Date(deadlineMs("2026-11-20")).toISOString(), "2026-11-20T14:59:59.000Z");
});

/** 가져간 시각과 마감 사이를 100 으로 나눈 시각 */
function at(claimedAt, dueDate, pctElapsed) {
  const s = Date.parse(claimedAt);
  return s + ((deadlineMs(dueDate) - s) * pctElapsed) / 100;
}

const claimed = { claimedAt: "2026-11-10T00:59:59.000Z", dueDate: "2026-11-20", alert50At: null, alert25At: null, alert10At: null };

test("dueAlertStage: 50% → 25% → 10% 를 차례로 한 번씩", () => {
  assert.equal(dueAlertStage(claimed, at(claimed.claimedAt, claimed.dueDate, 49)), null, "아직 절반이 안 지났다");
  assert.deepEqual(dueAlertStage(claimed, at(claimed.claimedAt, claimed.dueDate, 50)), { send: 50, skip: [] });

  const after50 = { ...claimed, alert50At: "x" };
  assert.equal(dueAlertStage(after50, at(claimed.claimedAt, claimed.dueDate, 60)), null, "50% 는 이미 보냈다");
  assert.deepEqual(dueAlertStage(after50, at(claimed.claimedAt, claimed.dueDate, 76)), { send: 25, skip: [] });

  const after25 = { ...after50, alert25At: "x" };
  assert.deepEqual(dueAlertStage(after25, at(claimed.claimedAt, claimed.dueDate, 91)), { send: 10, skip: [] });
  assert.equal(dueAlertStage({ ...after25, alert10At: "x" }, at(claimed.claimedAt, claimed.dueDate, 95)), null);
});

test("dueAlertStage: 점검 공백으로 여러 단계를 지났으면 가장 급한 한 통만, 나머지는 건너뜀", () => {
  assert.deepEqual(dueAlertStage(claimed, at(claimed.claimedAt, claimed.dueDate, 92)), { send: 10, skip: [50, 25] });
  assert.deepEqual(dueAlertStage(claimed, at(claimed.claimedAt, claimed.dueDate, 80)), { send: 25, skip: [50] });
});

test("dueAlertStage: 마감이 지났거나 기간이 없으면 보내지 않는다", () => {
  assert.equal(dueAlertStage(claimed, deadlineMs(claimed.dueDate) + 1), null);
  // 마감 시각 이후에 가져간 경우
  assert.equal(dueAlertStage({ ...claimed, claimedAt: "2026-11-21T00:00:00Z" }, Date.parse("2026-11-21T01:00:00Z")), null);
  assert.equal(dueAlertStage({ ...claimed, claimedAt: null }, Date.now()), null);
  assert.equal(dueAlertStage({ ...claimed, dueDate: null }, Date.now()), null);
});

test("dueAlertStage: 당일 마감도 비율대로 (오전 9시에 가져가 23:59 마감)", () => {
  const sameDay = { ...claimed, claimedAt: "2026-11-20T00:00:00Z", dueDate: "2026-11-20" }; // 09:00 KST
  // 15시간 구간의 절반 = 16:30 KST
  assert.equal(dueAlertStage(sameDay, Date.parse("2026-11-20T07:00:00Z")), null);
  assert.deepEqual(dueAlertStage(sameDay, Date.parse("2026-11-20T07:31:00Z")), { send: 50, skip: [] });
});

test("formatRemaining", () => {
  assert.equal(formatRemaining(0), "마감 지남");
  assert.equal(formatRemaining(40 * 60_000), "40분");
  assert.equal(formatRemaining(3 * 3600_000 + 5 * 60_000), "3시간");
  assert.equal(formatRemaining(2 * 86400_000 + 5 * 3600_000), "2일 5시간");
  assert.equal(formatRemaining(2 * 86400_000), "2일");
});

/* ── 작업자 노출 ──────────────────────────────────────────── */

test("isVisibleToWorkers: 공고 중 + 문의 진행 중 + 마감 전일 때만", () => {
  const open = { status: "open", artistFee: 100, dueDate: "2026-11-20" };
  const live = { active: true, dropped: false };
  const today = "2026-11-13";
  assert.ok(isVisibleToWorkers(open, live, today));
  assert.ok(isVisibleToWorkers(open, live, "2026-11-20"), "마감 당일은 아직 보인다");
  assert.ok(!isVisibleToWorkers(open, live, "2026-11-21"), "마감이 지난 공고는 숨긴다");
  assert.ok(!isVisibleToWorkers({ ...open, status: "claimed" }, live, today), "가져간 공고는 다른 작업자에게 안 보인다");
  assert.ok(!isVisibleToWorkers({ ...open, status: "draft" }, live, today));
  assert.ok(!isVisibleToWorkers({ ...open, artistFee: null }, live, today));
  assert.ok(!isVisibleToWorkers(open, { active: true, dropped: true }, today), "Drop 한 문의");
  assert.ok(!isVisibleToWorkers(open, { active: false, dropped: false }, today), "완료 단계로 옮긴 문의");
  assert.ok(!isVisibleToWorkers(open, null, today), "삭제된 문의");
});

test("가져가기: 회수된 같은 작업자 배정은 새로 넣지 않고 다시 쓴다(유니크 23505 회피), 연결은 캘린더보다 먼저", () => {
  const src = read("src/lib/job-board.ts");
  const claim = src.slice(src.indexOf("export async function claimPosting"), src.indexOf("/** 캘린더 일정 등록"));
  assert.match(claim, /existing\.find\(\(a\) => a\.artistId === artistId\)/);
  assert.ok(claim.indexOf("assignment_id: assignmentId") < claim.indexOf("recordCalendar("), "배정 연결이 캘린더 뒤에 있다");
  assert.match(claim, /\.eq\("claimed_by", artistId\)\s*\.select\("id"\)/);
});

test("이메일 로그인: 막힌 계정은 authorize 에서 null (상대 URL 거부 응답으로 버튼이 멈추지 않게)", () => {
  const src = read("src/lib/auth.ts");
  assert.match(src, /if \(!canSignIn\(account\)\) return null;/);
});

test("작업자 조회 컬럼에 고객 신원·견적가가 없다", () => {
  const src = read("src/lib/job-board.ts");
  const cols = (name) => {
    const m = new RegExp(`const ${name} =\\s*"([^"]+)"`).exec(src);
    assert.ok(m, `${name} 를 찾지 못했다`);
    return m[1].split(",").map((c) => c.trim());
  };
  const quoteCols = cols("QUOTE_JOB_COLUMNS");
  for (const banned of ["name", "email", "phone", "acquisition", "*"]) {
    assert.ok(!quoteCols.includes(banned), `quotes.${banned} 가 작업자 조회에 들어 있다`);
  }
  const postingCols = cols("POSTING_WORKER_COLUMNS");
  assert.ok(!postingCols.includes("client_amount"), "견적가가 작업자 조회에 들어 있다");
  assert.ok(!postingCols.includes("*"));
});

test("메일 본문: 작업자에게 가는 메일은 견적가를 인자로도 받지 않고, HTML 을 이스케이프한다", () => {
  const job = { product: "페이퍼토이", quantity: "500개", artistFee: 1_500_000, dueDate: "2026-11-20", memo: "<b>주의</b> 색상" };
  const m = newJobMail(job, "https://www.papercraft.kr/artist/jobs/abc");
  assert.match(m.subject, /새 작업 공고/);
  assert.match(m.text, /1,500,000원/);
  assert.ok(!m.html.includes("<b>주의</b>"), "메모 HTML 이 그대로 들어갔다");
  assert.ok(m.html.includes("&lt;b&gt;주의&lt;/b&gt;"));
  assert.ok(m.html.startsWith("<!doctype html><html><head><meta charset=\"utf-8\">"));
  assert.ok(!m.html.includes("₩"));

  const a = dueAlertMail({ ...job, workerName: "김철호" }, 25, 2 * 86400_000, "https://x/artist/works/1");
  assert.match(a.subject, /마감 25% 남음/);
  assert.match(a.text, /2일/);
  assert.match(a.text, /김철호/);

  const l = loginLinkMail("https://x/artist/login/verify?token=t", 15);
  assert.match(l.text, /15분/);
  assert.match(l.text, /verify\?token=t/);
});

/* ── 설정 정합성 ─────────────────────────────────────────── */

test("DB 상태 제약이 코드의 상태 목록과 같다", () => {
  const sql = read("supabase/migrations/20261113_job_board.sql");
  const m = /status IN \(([^)]+)\)/.exec(sql);
  assert.ok(m);
  const dbStatuses = m[1].split(",").map((s) => s.trim().replace(/'/g, ""));
  assert.deepEqual(dbStatuses, [...JOB_STATUSES]);
});

test("마이그레이션이 김철호·박형미 계정을 명단과 같은 아티스트로 넣는다", () => {
  // 줄맞춤 공백은 무시한다
  const sql = read("supabase/migrations/20261113_job_board.sql").replace(/,\s+/g, ", ");
  for (const w of WORKER_ROSTER.filter((x) => !x.admin)) {
    assert.ok(sql.includes(`('${w.email}', '${w.artistId}', '${w.name}')`), `${w.name} 계정 시드가 명단과 다르다`);
  }
});

test("vercel.json: 알림 크론은 하루 1회(Hobby 제한), 마이그레이션은 실행 허용 목록에 있다", () => {
  const { crons } = JSON.parse(read("vercel.json"));
  const cron = crons.find((c) => c.path === "/api/cron/job-alerts");
  assert.ok(cron, "job-alerts 크론이 없다");
  const [minute, hour] = cron.schedule.split(/\s+/);
  assert.match(minute, /^\d+$/);
  assert.match(hour, /^\d+$/);
  assert.ok(read("src/app/api/admin/migrate/route.ts").includes('"migrations/20261113_job_board.sql"'));
});

test("이메일 로그인 공급자는 관리자 이메일을 통과시키지 않는다", () => {
  const src = read("src/lib/auth.ts");
  const block = src.slice(src.indexOf('id: "email-link"'), src.indexOf('id: "email-link"') + 800);
  assert.match(block, /isAdminEmail\(email, ADMIN_EMAILS\)\) return null/);
});

/* ── 작업비 부가세 (2026-11-13 운영자 결정) ─────────────────── */

test("작업비는 부가세 방식: 포함가 = 공급가 + 10%(원 미만 절사), 가져간 배정은 vat", async () => {
  const { feeBreakdown, feeVatText, JOB_FEE_TAX_MODE } = await import("../src/lib/job-board-types.ts");
  assert.equal(JOB_FEE_TAX_MODE, "vat");
  assert.deepEqual(feeBreakdown(1_500_000), { supply: 1_500_000, vat: 150_000, total: 1_650_000 });
  assert.deepEqual(feeBreakdown(12_345), { supply: 12_345, vat: 1_234, total: 13_579 });
  assert.equal(feeVatText(1_500_000), "1,650,000원 (부가세 포함 · 공급가 1,500,000원 + 부가세 150,000원)");
  assert.equal(feeVatText(null), "—");

  const src = read("src/lib/job-board.ts");
  const claim = src.slice(src.indexOf("export async function claimPosting"), src.indexOf("/** 캘린더 일정 등록"));
  assert.match(claim, /feeTaxMode: JOB_FEE_TAX_MODE/);

  const mail = newJobMail({ product: "p", quantity: "", artistFee: 1_500_000, dueDate: "2026-11-20", memo: "" }, "https://x");
  assert.match(mail.text, /작업비: 1,650,000원 \(부가세 포함/);
});

/* ── 운영자 계정 (2026-12-07 ask@papercraft.kr → papercraft@stage.ai.kr) ── */

test("운영자 계정: 캘린더·관리자 알림과 고객용 대표 주소 모두 새 계정", async () => {
  const { OPERATOR_ACCOUNT, CALENDAR_ACCOUNT } = await import("../src/lib/job-board-types.ts");
  assert.equal(OPERATOR_ACCOUNT, "papercraft@stage.ai.kr");
  assert.equal(CALENDAR_ACCOUNT, OPERATOR_ACCOUNT);
  assert.equal(ADMIN_WORKER.email, OPERATOR_ACCOUNT);
  // 캘린더 권한 안내 문구가 옛 계정을 가리키지 않는다
  assert.doesNotMatch(read("src/lib/google-drive.ts"), /ask@papercraft\.kr 로 다시 연결/);
  // 2026-12-18 papercraft.kr 구글 조직 해지 — 고객용 대표 주소도 새 계정으로 옮겼다
  assert.match(read("src/lib/site.ts"), /email: "papercraft@stage\.ai\.kr"/);
  for (const f of ["src/lib/site.ts", "src/lib/proposal-book/studio.ts", "src/app/api/quote/route.ts",
    "src/lib/job-mail.ts", "src/app/admin/estimates/actions.ts", "src/components/QuoteForm.tsx",
    "src/components/admin/EstimateActions.tsx"]) {
    assert.doesNotMatch(read(f), /ask@papercraft\.kr/, f);
  }
});

/* ── 팝업북 공고는 박형미에게만 메일 (2026-12-07 운영자 결정) ──── */

test("공고 메일 담당: 팝업북은 박형미(dinonabi@naver.com)만, 다른 제품은 담당 없음(=전원)", () => {
  assert.deepEqual([...postingAlertArtistIds("popup")], ["artist-03"]);
  assert.equal(workerEmail("artist-03", "other@gmail.com"), "dinonabi@naver.com");
  for (const p of ["papercraft", "action", "foamboard", "unsure", "education", "", null, undefined]) {
    assert.deepEqual([...postingAlertArtistIds(p)], [], String(p));
  }
});

test("작업자 메일은 운영자가 금액을 넣고 공고를 올린 뒤에만 — 문의 접수 때는 보내지 않는다", () => {
  const route = read("src/app/api/quote/route.ts");
  assert.doesNotMatch(route, /job-board|sendJobMail|notifyNewPosting/, "/api/quote 는 작업자에게 메일을 보내지 않는다");
  // 새 공고 메일은 saveJobPosting 이 공고를 처음 열었을 때만, 검증(작업비 필수) 뒤에 보낸다
  const actions = read("src/app/admin/jobs/actions.ts");
  const validate = actions.indexOf("validatePosting(input");
  const notify = actions.indexOf("notifyNewPosting(posting)");
  assert.ok(validate > 0 && notify > validate);
  assert.match(actions, /if \(newlyOpened && notify\)/);
  const v = validatePosting({ clientAmount: "", artistFee: "", dueDate: "2099-01-01", memo: "" }, { open: true, todayKst: "2026-12-07" });
  assert.equal(v.ok, false, "작업비 없이 공고를 올릴 수 없다");
});

test("postingRecipients: 팝업북은 박형미에게만, 다른 제품은 명단 + 포털 계정 전원(중복 없이)", () => {
  const accounts = new Map([
    ["artist-01", "ch850604@gmail.com"],
    ["artist-03", "dino@gmail.com"],
    ["artist-02", "Moon@Naver.com"],
  ]);
  assert.deepEqual(postingRecipients("popup", accounts), { to: ["dinonabi@naver.com"], missing: [] });
  const all = postingRecipients("papercraft", accounts);
  assert.deepEqual(all.missing, []);
  assert.deepEqual(new Set(all.to), new Set(["papercraft@stage.ai.kr", "finalpaper@naver.com", "dinonabi@naver.com", "moon@naver.com"]));
  assert.equal(all.to.length, 4);
  assert.equal(postingRecipients(undefined, new Map()).to.length, 3, "제품을 모르면(담당 없음) 명단 전원");
});

test("notifyNewPosting: 받는 사람은 postingRecipients 로, 문의를 못 읽으면 보내지 않는다 — 포털 노출은 제품과 무관", () => {
  const src = read("src/lib/job-board.ts");
  const fn = src.slice(src.indexOf("export async function notifyNewPosting"), src.indexOf("export interface AlertRunResult"));
  assert.match(fn, /if \(!quote\) return \{ sent: 0/);
  assert.match(fn, /postingRecipients\(quote\.product, accounts\)/);
  const list = src.slice(src.indexOf("function toOpenJobs"), src.indexOf("export async function listOpenJobs"));
  assert.doesNotMatch(list, /postingAlert|postingRecipients|product/, "포털 목록은 제품으로 거르지 않는다");
});

test("postingAlertNames: 공고 화면 체크박스에 보일 이름 — 명단 이름 우선", () => {
  assert.deepEqual(postingAlertNames("popup"), ["박형미"]);
  assert.deepEqual(postingAlertNames("popup", new Map([["artist-03", "다른이름"]])), ["박형미"]);
  assert.deepEqual(postingAlertNames("papercraft"), []);
});

/* ── 로그인: 명단 알림 주소 · 돌아갈 경로 · 발송 상한 ─────────── */

test("rosterWorkerByEmail: 알림 주소로 작업자를 찾는다 — 대소문자 무시, 관리자(오세기)는 제외", () => {
  assert.equal(rosterWorkerByEmail("finalpaper@naver.com")?.artistId, "artist-01");
  assert.equal(rosterWorkerByEmail(" FinalPaper@Naver.com ")?.artistId, "artist-01");
  assert.equal(rosterWorkerByEmail("dinonabi@naver.com")?.artistId, "artist-03");
  assert.equal(rosterWorkerByEmail("papercraft@stage.ai.kr"), null);
  assert.equal(rosterWorkerByEmail("nobody@naver.com"), null);
  assert.equal(rosterWorkerByEmail(""), null);
});

test("로그인 링크: 토큰에는 계정 이메일, 메일은 입력한 주소로 — 막힌 계정은 명단으로 우회하지 않는다", () => {
  const src = read("src/lib/login-links.ts");
  assert.match(src, /email: accountEmail/);
  assert.match(src, /sendJobMail\(email, loginLinkMail/);
  assert.match(src, /direct\.status === "disabled" \|\| direct\.status === "rejected"\)\) return null;/);
  assert.match(src, /nullsFirst: false/);
});

test("로그인 링크 상한: 15분 5통 + 하루 20통", () => {
  assert.equal(LOGIN_LINK_MAX_PER_WINDOW, 5);
  assert.equal(LOGIN_LINK_MAX_PER_DAY, 20);
  assert.match(read("src/lib/login-links.ts"), /countSince\(accountEmail, 24 \* 60\)\) >= LOGIN_LINK_MAX_PER_DAY/);
});

test("safeArtistNext: 포털 안 단순 경로만 통과, 나머지는 /artist", () => {
  assert.equal(safeArtistNext("/artist/jobs/8c1d8abc-9e93-4a74-9156-fa9019dced2e"), "/artist/jobs/8c1d8abc-9e93-4a74-9156-fa9019dced2e");
  assert.equal(safeArtistNext("/artist/works/abc"), "/artist/works/abc");
  assert.equal(safeArtistNext("/artist"), "/artist");
  for (const bad of [
    "https://evil.example/artist", "//evil.example", "/artist/../admin", "/artist/jobs?x=1",
    "/admin", "/artist/login", "/artist/login/verify", "/artistx", "", null, undefined, 42,
  ]) {
    assert.equal(safeArtistNext(bad), "/artist", String(bad));
  }
});

test("프록시: 비로그인으로 포털 하위 경로에 오면 next 를 붙여 로그인으로 보낸다", () => {
  const src = read("src/proxy.ts");
  assert.match(src, /url\.pathname = "\/artist\/login";/);
  assert.match(src, /\?next=\$\{encodeURIComponent\(pathname\)\}/);
});

/* ── 캘린더 일정 참조 ─────────────────────────────────────── */

test("캘린더 참조: 계정#id 로 묶고 풀며, 예전 id 만 있는 기록도 읽는다", () => {
  assert.equal(packCalendarRef("Papercraft@Stage.ai.kr", "abc123"), "papercraft@stage.ai.kr#abc123");
  assert.equal(packCalendarRef(null, "abc123"), "abc123");
  assert.equal(packCalendarRef("  ", "abc123"), "abc123");
  assert.deepEqual(unpackCalendarRef("papercraft@stage.ai.kr#abc123"), { account: "papercraft@stage.ai.kr", eventId: "abc123" });
  assert.deepEqual(unpackCalendarRef("abc123"), { account: null, eventId: "abc123" });
  const src = read("src/lib/job-board.ts");
  assert.match(src, /conn\.email\.trim\(\)\.toLowerCase\(\) !== account/, "회수 때 연결 계정이 다르면 지우지 않고 알린다");
});

/* ── 슬랙 중계 피드 (/api/jobs/feed) ─────────────────────────── */

const posting = (over = {}) => ({
  id: "p1", quoteId: "q1", status: "claimed", clientAmount: 9_900_000, artistFee: 1_500_000, dueDate: "2026-12-30",
  memo: "", openedAt: "t0", claimedBy: "artist-03", claimedAt: "t1", assignmentId: "a1", calendarEventId: null,
  calendarError: null, alert50At: null, alert25At: null, alert10At: null, createdAt: "t", updatedAt: "t", ...over,
});

test("피드: 작업비(부가세 포함)·담당·가져간 사람만, 고객 이름·견적가·연락처는 없다", () => {
  const item = toFeedItem(
    posting(),
    { name: "홍길동", product: "popup", quantity: "300", productLabel: "팝업북", email: "x@y", phone: "010" },
    { status: "working", progress: 40 },
    new Map(),
  );
  assert.equal(item.feeTotal, 1_650_000);
  assert.equal(item.claimedByName, "박형미", "artists 표에 이름이 없으면 명단 이름");
  assert.equal(item.notifyOnly, "박형미");
  assert.equal(item.progress, 40);
  assert.equal(item.assignmentStatus, "작업중", "배정 상태는 앱의 표시 이름으로");
  const json = JSON.stringify(item);
  assert.doesNotMatch(json, /홍길동|9900000|x@y|"010"/, "이름·견적가·이메일·전화는 피드에 없다");
  assert.ok(!("clientAmount" in item));
});

test("피드: 다른 제품은 담당 없음(null), 문의가 없어도 깨지지 않는다", () => {
  const item = toFeedItem(posting({ status: "draft", claimedBy: null, artistFee: null }), null, null, new Map());
  assert.equal(item.notifyOnly, null);
  assert.equal(item.feeTotal, null);
  assert.equal(item.product, "제작 의뢰");
  assert.equal(item.claimedByName, null);
});

test("workerName: 명단 이름 → artists 표 이름 → fallback(기본 id) — 화면·메일·슬랙이 같은 이름을 쓴다", () => {
  assert.equal(workerName("artist-03", new Map([["artist-03", "다른이름"]])), "박형미");
  assert.equal(workerName("artist-02", new Map([["artist-02", "문재호"]])), "문재호");
  assert.equal(workerName("artist-99"), "artist-99");
  assert.equal(workerName("artist-99", new Map(), "작업자"), "작업자");
  const src = read("src/lib/job-board.ts");
  assert.doesNotMatch(src, /names\.get\(/, "이름은 workerName 으로만 찾는다");
});

test("피드 라우트: 맥 작업자 토큰으로만, 읽기 전용(GET)", () => {
  const src = read("src/app/api/jobs/feed/route.ts");
  assert.match(src, /if \(!workerTokenMatches\(req\)\) return NextResponse\.json\(\{ error: "Unauthorized" \}, \{ status: 401 \}\)/);
  assert.doesNotMatch(src, /export (async )?function (POST|PUT|PATCH|DELETE)/);
});

/* ── 작업자 알림 사건 (슬랙 #pc-작업자알림) ──────────────────── */

const assignment = (over = {}) => ({
  id: "a1", quoteId: "q1", artistId: "artist-03", artistFee: 1_500_000, depositAmount: null, depositPaidAt: null,
  balancePaidAt: null, respondedAt: "r1", deliverables: [], ...over,
});
const popup = new Map([["q1", { product: "popup", quantity: "300부" }]]);
const eventsOf = ({ postings = [], assignments = [], quotes = popup } = {}) => workerEvents(postings, assignments, quotes, new Map(), "2026-12-26");
const keysOf = (input) => eventsOf(input).map((e) => e.key);
const OPENED = "2026-12-01T00:00:00+00:00";
const CLAIMED = "2026-12-01T14:59:59+00:00"; // 마감(12-11 23:59:59 KST)까지 정확히 10일
const claimedPosting = (over = {}) => posting({ openedAt: OPENED, claimedAt: CLAIMED, dueDate: "2026-12-11", ...over });

test("알림 사건: 다섯 가지 일이 시각 순서로 하나씩 나온다", () => {
  const events = eventsOf({
    postings: [claimedPosting({ alert50At: "2026-12-06T15:00:00+00:00" })],
    assignments: [assignment({
      depositAmount: 500_000, depositPaidAt: "2026-12-02", balancePaidAt: "2026-12-20",
      deliverables: [{ name: "f.pdf", url: "https://x/f.pdf", uploadedAt: "2026-12-08T00:00:00.000Z" }],
    })],
  });
  assert.deepEqual(events.map((e) => e.part ?? e.kind), ["opened", "claimed", "deposit", "due", "upload", "balance"]);
  const [opened, taken, , due] = events;
  assert.deepEqual(
    [opened.product, opened.quantity, opened.feeTotal, opened.dueDate, opened.notifyOnly],
    ["팝업북", "300부", 1_650_000, "2026-12-11", "박형미"],
  );
  assert.equal(taken.worker, "박형미");
  assert.equal(due.stage, 50);
});

test("알림 사건: 고객 이름·연락처·견적가·마진은 어느 칸에 있어도 실리지 않는다", () => {
  const secret = "홍길동 010-1234-5678 hong@corp.kr";
  const events = eventsOf({
    postings: [claimedPosting({ memo: secret, calendarError: secret, alert50At: "2026-12-06T15:00:00+00:00", clientAmount: 9_900_000 })],
    assignments: [{
      ...assignment({
        balancePaidAt: "2026-12-20",
        deliverables: [{ name: `${secret}.pdf`, url: `https://x/${secret}`, uploadedAt: "2026-12-08T00:00:00.000Z" }],
      }),
      memo: secret, declineReason: secret, clientAmount: 9_900_000, clientPaidAt: "2026-12-19",
    }],
    quotes: new Map([["q1", { name: secret, email: secret, phone: secret, product: secret, quantity: `300 ${secret}` }]]),
  });
  assert.equal(events.length, 5);
  // 9,900,000 견적가 · 8,400,000 마진
  assert.doesNotMatch(JSON.stringify(events), /홍길동|010|corp|9900000|8400000|2026-12-19/);
  assert.equal(events[0].product, "제작 의뢰");
});

test("알림 사건: 수량은 숫자 꼴만 싣는다", () => {
  const quantity = (q) => eventsOf({ postings: [claimedPosting()], quotes: new Map([["q1", { product: "popup", quantity: q }]]) })[0].quantity;
  for (const ok of ["300", "1,000부", "약 500개", "1 식"]) assert.equal(quantity(ok), ok);
  for (const bad of ["01012345678", "027001234", "15881234", "010-1234-5678", "300 홍길동", "", null]) assert.equal(quantity(bad), "");
});

test("알림 사건: 배정이 연결되기 전의 가져가기는 되돌려질 수 있어 알리지 않는다", () => {
  assert.deepEqual(eventsOf({ postings: [claimedPosting({ assignmentId: null })] }).map((e) => e.kind), ["opened"]);
});

test("알림 사건: 건너뛴 마감 단계는 빼고, 메일이 다시 나가도 같은 key", () => {
  const stages = (over) => eventsOf({ postings: [claimedPosting(over)] }).filter((e) => e.kind === "due").map((e) => e.stage);
  const late = "2026-12-09T14:59:59+00:00"; // 20% 남음 — 25% 만 보내고 50% 는 건너뜀
  assert.deepEqual(stages({ alert50At: late, alert25At: late }), [25]);
  // 25% 메일이 실패해 그 표시만 되돌려진 순간 — 건너뛴 50% 를 보낸 것으로 읽지 않는다
  assert.deepEqual(stages({ alert50At: late, alert25At: null }), []);
  const at = (alert25At) => keysOf({ postings: [claimedPosting({ alert50At: late, alert25At })] }).at(-1);
  assert.equal(at(late), at("2026-12-09T15:14:59+00:00"));
});

test("알림 사건: 같은 지급은 날짜를 고치거나 나중에 수락해도 같은 key", () => {
  const key = (over) => keysOf({ assignments: [assignment({ balancePaidAt: "2026-12-20", ...over })] })[0];
  assert.equal(key(), key({ balancePaidAt: "2026-12-21" }));
  assert.equal(key({ respondedAt: null }), key({ respondedAt: "r2" }), "수락 전에 준 선금");
  assert.equal(key({ balancePaidAt: "2026-12-26" }), key());
  assert.equal(key({ balancePaidAt: "2026-12-27" }), undefined, "앞날 지급일은 아직 지급이 아니다");
  assert.deepEqual(keysOf({ assignments: [assignment({ artistFee: null, balancePaidAt: "2026-12-20" })] }), [], "작업비가 없으면 지급도 없다");
  assert.deepEqual(keysOf({ assignments: [assignment({ depositPaidAt: "2026-12-20" })] }), [], "선금이 없으면 선금 지급도 없다");
});

test("알림 사건: 다시 올린 공고와 다시 가져간 공고는 새 일이다", () => {
  const first = keysOf({ postings: [claimedPosting()] });
  const again = keysOf({ postings: [claimedPosting({ openedAt: "2026-12-01T01:00:00+00:00", claimedAt: "2026-12-02T00:00:00+00:00" })] });
  assert.equal(new Set([...first, ...again]).size, 4);
});

test("피드 조회: 고객 이름·연락처를 DB 에서 읽지 않는다", () => {
  const src = read("src/lib/job-board.ts");
  const body = src.slice(src.indexOf("export async function listJobFeed"));
  assert.match(body, /from\("quotes"\)\.select\("id, product, quantity"\)/);
});
