/**
 * 제안 영업 보드 순수 헬퍼 테스트 (node --test)
 *   node --test tests/outreach.test.mjs
 *
 * 보드의 정렬·D-day 표시가 날짜 경계에서 하루씩 밀리면 "팔로업 지연"이 엉뚱한 건에 붙는다.
 * 로컬 자정 기준 비교와 정렬 순서를 못 박는다.
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  isDbUnavailableError,
  dueState,
  defaultFollowupDate,
  sortOutreach,
  isMissingColumnError,
  OUTREACH_FILTERS,
  OUTREACH_FILTER_LABELS,
  SALES_PATHS,
  localDate,
  kstDateKey,
  kstMonthKey,
  clip,
  LIMITS,
  safeHttpUrl,
  nextClosedAt,
  fmtDateKo,
} from "../src/lib/outreach.ts";

// 한국 시각 2026-10-13 23:30 — 자정 직전에도 "오늘"이 오늘이어야 한다.
// 헬퍼는 한국 달력(kst.ts)으로 계산하므로 기준 시각도 +09:00 으로 못 박는다.
// new Date(y, m, d, …) 는 테스트를 돌리는 기계의 시간대를 따라서, UTC 인 CI 에서는
// 이 시각이 한국 날짜로 하루 뒤(10-14 08:30)가 되어 테스트가 깨졌다.
const kst = (s) => new Date(`${s}+09:00`);
const TODAY = kst("2026-10-13T23:30:00");

test("dueState — 날짜 경계", () => {
  assert.equal(dueState(null, TODAY), "none");
  assert.equal(dueState("", TODAY), "none");
  assert.equal(dueState("엉뚱한값", TODAY), "none");
  assert.equal(dueState("2026-10-12", TODAY), "overdue");
  assert.equal(dueState("2026-10-13", TODAY), "today");
  assert.equal(dueState("2026-10-14", TODAY), "upcoming");
  assert.equal(dueState("2025-01-01", TODAY), "overdue");
});

test("dueState — 타임스탬프가 와도 날짜 부분만 본다", () => {
  assert.equal(dueState("2026-10-13T00:00:00+00:00", TODAY), "today");
  assert.equal(dueState("2026-10-12T23:59:59Z", TODAY), "overdue");
});

test("dueState — 자정 직후에도 같은 날짜는 today", () => {
  const earlyMorning = kst("2026-10-13T00:01:00");
  assert.equal(dueState("2026-10-13", earlyMorning), "today");
  assert.equal(dueState("2026-10-12", earlyMorning), "overdue");
});

test("defaultFollowupDate — 기본 7일, 월·연 넘김", () => {
  assert.equal(defaultFollowupDate(kst("2026-10-13T23:59:00")), "2026-10-20");
  assert.equal(defaultFollowupDate(kst("2026-10-28T09:00:00")), "2026-11-04");
  assert.equal(defaultFollowupDate(kst("2026-12-30T09:00:00"), 3), "2027-01-02");
  assert.equal(defaultFollowupDate(kst("2026-10-13T00:00:00"), 0), "2026-10-13");
});

test("defaultFollowupDate — ISO 문자열은 한국 날짜로 해석", () => {
  const iso = kst("2026-10-13T08:00:00").toISOString();
  assert.equal(defaultFollowupDate(iso), "2026-10-20");
});

test("localDate — 0 채움", () => {
  assert.equal(localDate(kst("2026-01-05T00:00:00")), "2026-01-05");
});

test("sortOutreach — 지연(오래된 순) → 오늘 → 예정(가까운 순) → 미지정(최근 등록 순)", () => {
  const rows = [
    { id: "none-old", nextActionAt: null, createdAt: "2026-09-01T00:00:00Z" },
    { id: "up-far", nextActionAt: "2026-11-01", createdAt: "2026-09-01T00:00:00Z" },
    { id: "over-recent", nextActionAt: "2026-10-12", createdAt: "2026-09-01T00:00:00Z" },
    { id: "today", nextActionAt: "2026-10-13", createdAt: "2026-09-01T00:00:00Z" },
    { id: "none-new", nextActionAt: null, createdAt: "2026-10-10T00:00:00Z" },
    { id: "over-old", nextActionAt: "2026-10-01", createdAt: "2026-09-01T00:00:00Z" },
    { id: "up-near", nextActionAt: "2026-10-15", createdAt: "2026-09-01T00:00:00Z" },
  ];
  const ids = sortOutreach(rows, TODAY).map((r) => r.id);
  assert.deepEqual(ids, ["over-old", "over-recent", "today", "up-near", "up-far", "none-new", "none-old"]);
});

test("sortOutreach — 같은 날짜면 원래 순서 유지, 원본 배열은 건드리지 않는다", () => {
  const rows = [
    { id: "a", nextActionAt: "2026-10-20", createdAt: "2026-09-01T00:00:00Z" },
    { id: "b", nextActionAt: "2026-10-20", createdAt: "2026-10-01T00:00:00Z" },
    { id: "c", nextActionAt: "2026-10-20", createdAt: "2026-08-01T00:00:00Z" },
  ];
  const before = rows.map((r) => r.id);
  assert.deepEqual(sortOutreach(rows, TODAY).map((r) => r.id), ["a", "b", "c"]);
  assert.deepEqual(rows.map((r) => r.id), before);
});

test("OUTREACH_FILTERS — 전체·지연 + 아웃바운드 4단계, 라벨 빠짐 없음", () => {
  assert.deepEqual([...OUTREACH_FILTERS], ["all", "overdue", "sourced", "drafted", "sent", "followup"]);
  assert.deepEqual(
    OUTREACH_FILTERS.map((f) => OUTREACH_FILTER_LABELS[f]),
    ["전체", "팔로업 지연", "발굴", "제안서 준비", "제안 발송", "팔로업"]
  );
});

test("SALES_PATHS — 단계 이동이 닿는 화면 전부", () => {
  for (const p of ["/admin", "/admin/quotes", "/admin/outreach", "/admin/completed", "/admin/settlements", "/admin/drops", "/admin/works"]) {
    assert.ok(SALES_PATHS.includes(p), p);
  }
});

test("isMissingColumnError — 마이그레이션 전 신호만 참", () => {
  assert.equal(isMissingColumnError({ code: "42703", message: "column quotes.org does not exist" }), true);
  assert.equal(isMissingColumnError({ code: "PGRST204", message: "Could not find the 'org' column" }), true);
  assert.equal(isMissingColumnError({ message: "column \"lost_reason\" does not exist" }), true);
  assert.equal(isMissingColumnError({ message: "Could not find the 'x' column of 'quotes' in the schema cache" }), true);
  assert.equal(isMissingColumnError({ code: "23505", message: "duplicate key value" }), false);
  assert.equal(isMissingColumnError(new Error("fetch failed")), false);
  assert.equal(isMissingColumnError(null), false);
  assert.equal(isMissingColumnError("does not exist"), false);
});

/* ── KST 달력 ─────────────────────────────────────────────────
 * 운영 서버(Vercel)는 UTC 다. 머신 타임존과 무관하게 한국 날짜가 나와야 한다. */

test("kstDateKey/kstMonthKey — UTC 16:00 은 한국 다음 날·다음 달", () => {
  const instant = new Date("2026-10-31T16:00:00Z"); // KST 2026-11-01 01:00
  assert.equal(kstDateKey(instant), "2026-11-01");
  assert.equal(kstMonthKey(instant), "2026-11");
  assert.equal(localDate(instant), "2026-11-01");
  assert.equal(kstDateKey(new Date("2026-10-31T14:59:59Z")), "2026-10-31");
});

test("dueState·defaultFollowupDate — UTC 새벽(한국 오전)에도 한국 날짜 기준", () => {
  const instant = new Date("2026-10-12T15:30:00Z"); // KST 10-13 00:30
  assert.equal(dueState("2026-10-13", instant), "today");
  assert.equal(dueState("2026-10-12", instant), "overdue");
  assert.equal(defaultFollowupDate(instant), "2026-10-20");
});

test("defaultFollowupDate — 날짜만 있는 값은 그 날짜 그대로(밀리지 않음)", () => {
  assert.equal(defaultFollowupDate("2026-10-05", 0), "2026-10-05");
  assert.equal(defaultFollowupDate("2026-10-05"), "2026-10-12");
});

test("fmtDateKo — 한국 날짜로 찍고, 빈 값·엉뚱한 값은 대시", () => {
  assert.equal(fmtDateKo("2026-10-31T16:00:00Z"), "26. 11. 01.");
  assert.equal(fmtDateKo(null), "—");
  assert.equal(fmtDateKo("nope"), "—");
});

/* ── 입력 정리 ─────────────────────────────────────────────── */

test("clip — trim 후 상한까지, 한글·이모지도 글자 단위", () => {
  assert.equal(clip("  abc  ", 10), "abc");
  assert.equal(clip("가나다라", 2), "가나");
  assert.equal(clip("😀😀😀", 2), "😀😀");
  assert.equal(clip(null, 5), "");
  assert.equal(clip("x".repeat(600), LIMITS.reason).length, 500);
});

test("safeHttpUrl — http(s) 만 통과, 나머지는 빈 문자열", () => {
  assert.equal(safeHttpUrl(" https://docs.google.com/x "), "https://docs.google.com/x");
  assert.equal(safeHttpUrl("http://a.kr"), "http://a.kr");
  assert.equal(safeHttpUrl("javascript:alert(1)"), "");
  assert.equal(safeHttpUrl("ftp://a.kr"), "");
  assert.equal(safeHttpUrl("docs.google.com/x"), "");
  assert.equal(safeHttpUrl(""), "");
  assert.equal(safeHttpUrl(42), "");
});

/* ── 완료 시각 ─────────────────────────────────────────────── */

test("nextClosedAt — 완료 진입은 지금, 완료끼리는 유지, 완료 밖으로 나가면 지움", () => {
  const now = new Date("2026-10-13T03:00:00Z");
  assert.equal(nextClosedAt(null, "delivered", now), now.toISOString());
  assert.equal(nextClosedAt(undefined, "settled", now), now.toISOString());
  assert.equal(nextClosedAt("2026-09-01T00:00:00Z", "settled", now), "2026-09-01T00:00:00Z");
  assert.equal(nextClosedAt("2026-09-01T00:00:00Z", "producing", now), null);
  assert.equal(nextClosedAt(null, "followup", now), null);
});

test("isMissingColumnError — PGRST002(DB 연결 실패)는 컬럼 없음이 아니다", () => {
  const down = { code: "PGRST002", message: "Could not query the database for the schema cache. Retrying." };
  assert.equal(isMissingColumnError(down), false);
  assert.equal(isDbUnavailableError(down), true);
  const missing = { code: "PGRST204", message: "Could not find the 'org_key' column of 'quotes' in the schema cache" };
  assert.equal(isMissingColumnError(missing), true);
  assert.equal(isDbUnavailableError(missing), false);
});
