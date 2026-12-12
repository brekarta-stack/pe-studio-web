/**
 * cc 지표 연결로 보낼 값 테스트 (node --test)
 *   node --test tests/cc-metrics.test.mjs
 *
 * cc 「방향」 화면의 매출이 관리자 「이번 달 매출」(summarizeMonth)과 같은 숫자인지, 보내는 달의 범위가 맞는지 본다.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { ccMetricPoints, ccPointsForYears, countActiveQuotes, parseYear, sendYears } from "../src/lib/cc-metrics.ts";
import { summarizeMonth } from "../src/lib/settlement.ts";

/** 배정 뷰 한 벌 — 지정한 필드만 덮어쓴다 (tests/settlement.test.mjs 와 같은 모양) */
function row(over = {}) {
  return {
    id: "a1", quoteId: "q1", artistId: "ar1", status: "working", progress: 0,
    artistFee: 1_000_000, clientAmount: 3_000_000, feeTaxMode: "none", clientVat: false,
    depositAmount: null, depositPaidAt: null, balancePaidAt: null, clientPaidAt: null,
    payoutStatus: "unpaid", paidAt: null, dueDate: "2026-10-20", startedAt: null, memo: "",
    offerStatus: "accepted", offeredAt: null, respondedAt: null, declineReason: "", deliverables: [],
    createdAt: "2026-09-01T03:00:00.000Z", updatedAt: "2026-09-01T03:00:00.000Z",
    artistName: "문재호", quoteName: "국립생태원", quoteProduct: "eco-kit",
    quoteCreatedAt: "2026-08-30T00:00:00.000Z", quoteStage: "producing",
    ...over,
  };
}

// 2026-12-02 03:10 KST — 크론이 도는 시각
const NOW = new Date("2026-12-01T18:10:00.000Z");
const quotes = [
  { stage: "new", dropped_at: null },
  { stage: "producing", dropped_at: null },
  { stage: "contracted", dropped_at: "2026-11-01T00:00:00Z" }, // Drop 은 세지 않는다
  { stage: "delivered", dropped_at: null }, // 완료는 진행 중이 아니다
  { stage: "sent", dropped_at: null }, // 아웃바운드 단계도 아니다
];

test("올해 — 1월부터 이번 달까지 달마다 매출, 이번 달 칸에 진행 수", () => {
  const all = [
    row({ id: "a", dueDate: "2026-10-20", clientAmount: 3_000_000 }),
    row({ id: "b", dueDate: "2026-10-05", clientAmount: 500_000, clientVat: true }), // 부가세는 더하지 않는다(공급가액)
    row({ id: "c", dueDate: "2026-12-24", clientAmount: 1_200_000 }), // 이번 달 납기 — 아직 납품 전이어도 관리자 화면처럼 센다
    row({ id: "d", dueDate: "2026-11-11", clientAmount: 9_000_000, status: "cancelled" }), // 취소 제외
    row({ id: "e", dueDate: null, createdAt: "2026-02-28T16:00:00.000Z", clientAmount: 700_000 }), // 납기 없음 → 생성일의 한국 달(3월 1일 01시)
    row({ id: "f", dueDate: "2027-01-15", clientAmount: 4_000_000 }), // 내년 납기 — 보내지 않는다
    row({ id: "g", dueDate: "2025-12-30", clientAmount: 800_000 }),
  ];
  const points = ccMetricPoints(all, quotes, NOW, 2026);
  const revenue = points.filter((p) => p.metric === "revenue");
  assert.deepEqual(revenue.map((p) => p.period), Array.from({ length: 12 }, (_, i) => `2026-${String(i + 1).padStart(2, "0")}`));
  const by = Object.fromEntries(revenue.map((p) => [p.period, p.value]));
  assert.equal(by["2026-03"], 700_000);
  assert.equal(by["2026-10"], 3_500_000);
  assert.equal(by["2026-11"], 0);
  assert.equal(by["2026-12"], 1_200_000);
  // 관리자 화면의 계산과 달마다 같다
  for (const p of revenue) assert.equal(p.value, summarizeMonth(all, p.period).revenue, p.period);
  assert.deepEqual(points.filter((p) => p.metric === "projects"), [{ metric: "projects", period: "2026-12", value: 2 }]);
});

test("연초 — 한국 달력으로 1월이면 1월 한 달만 보낸다 (서버는 UTC 라 아직 12월 31일)", () => {
  const newYear = new Date("2026-12-31T15:30:00.000Z"); // 2027-01-01 00:30 KST
  const points = ccMetricPoints([row({ dueDate: "2027-01-15", clientAmount: 4_000_000 })], quotes, newYear, 2027);
  assert.deepEqual(points, [
    { metric: "revenue", period: "2027-01", value: 4_000_000 },
    { metric: "projects", period: "2027-01", value: 2 },
  ]);
});

test("지난해 — 열두 달의 매출만, 진행 수는 보내지 않는다. 내년은 아무것도 보내지 않는다", () => {
  const points = ccMetricPoints([row({ dueDate: "2025-12-30", clientAmount: 800_000 })], quotes, NOW, 2025);
  assert.equal(points.length, 12);
  assert.ok(points.every((p) => p.metric === "revenue"));
  assert.equal(points.at(-1).value, 800_000);
  assert.deepEqual(ccMetricPoints([], quotes, NOW, 2027), []);
});

test("값은 cc 규격 — 정수, 달은 YYYY-MM", () => {
  for (const p of ccMetricPoints([row({ clientAmount: 1_000_000.4 })], quotes, NOW, 2026)) {
    assert.ok(Number.isInteger(p.value));
    assert.match(p.period, /^\d{4}-(0[1-9]|1[0-2])$/);
  }
});

test("진행 중 문의 — Drop 이 아닌 활성 단계만", () => {
  assert.equal(countActiveQuotes(quotes), 2);
  assert.equal(countActiveQuotes([]), 0);
  assert.equal(countActiveQuotes([{ stage: null, dropped_at: null }, { stage: "quoted", dropped_at: null }]), 1);
});

test("?year= — 없으면 올해, 2013~올해만", () => {
  assert.equal(parseYear(null, NOW), 2026);
  assert.equal(parseYear("", NOW), 2026);
  assert.equal(parseYear("2025", NOW), 2025);
  assert.equal(parseYear("2027", NOW), null);
  assert.equal(parseYear("2012", NOW), null);
  assert.equal(parseYear("25", NOW), null);
  assert.equal(parseYear("2025; drop", NOW), null);
});

test("크론은 지난해와 올해를 함께 보낸다 — 연말 뒤에 고친 지난해 값이 빠지지 않고, 같은 (지표·달)이 겹치지 않는다", () => {
  const newYear = new Date("2026-12-31T18:10:00.000Z"); // 2027-01-01 03:10 KST
  assert.deepEqual(sendYears(null, newYear), [2026, 2027]);
  assert.deepEqual(sendYears("", NOW), [2025, 2026]);
  assert.deepEqual(sendYears("2024", NOW), [2024]);
  assert.equal(sendYears("2027", NOW), null);
  const all = [
    row({ id: "a", dueDate: "2026-12-30", clientAmount: 2_500_000 }), // 12월 마지막 실행 뒤에 납기를 12월로 고친 배정
    row({ id: "b", dueDate: "2027-01-20", clientAmount: 4_000_000 }),
    row({ id: "c", dueDate: "2027-02-10", clientAmount: 9_000_000 }), // 아직 오지 않은 달 — 보내지 않는다
  ];
  const points = ccPointsForYears(all, quotes, newYear, [2026, 2027]);
  const of = (metric, period) => points.find((p) => p.metric === metric && p.period === period)?.value;
  assert.equal(points.filter((p) => p.metric === "revenue").length, 13);
  assert.equal(of("revenue", "2026-12"), 2_500_000);
  assert.equal(of("revenue", "2027-01"), 4_000_000);
  assert.deepEqual(points.filter((p) => p.metric === "projects"), [{ metric: "projects", period: "2027-01", value: 2 }]);
  assert.equal(new Set(points.map((p) => `${p.metric} ${p.period}`)).size, points.length);
  assert.ok(points.every((p) => p.period <= "2027-01"));
});
