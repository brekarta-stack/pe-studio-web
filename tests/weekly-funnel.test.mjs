/**
 * 주간 퍼널 집계 테스트 (node --test)
 *   node --test tests/weekly-funnel.test.mjs
 */
import assert from "node:assert/strict";
import test from "node:test";

import { resolvePeriod, summarize } from "../src/lib/analytics.ts";
import { summarizeMonth } from "../src/lib/settlement.ts";
import { FUNNEL_STEPS, lastFullWeeks, weeklyFunnel, weekStartOf } from "../src/lib/weekly-funnel.ts";

const W1 = "2026-12-07";
const W2 = "2026-12-14";
const EMPTY = { events: [], quotes: [], stageEvents: [], estimates: [], assignments: [] };
const run = (input, weeks = [W1, W2]) => weeklyFunnel({ ...EMPTY, ...input }, weeks).map((w) => w.values);

const quote = (id, over = {}) => ({ id, source: "inbound", createdAt: "2026-12-08T03:00:00Z", droppedAt: null, closedAt: null, ...over });
const moved = (quoteId, body, occurredAt) => ({ quoteId, body, occurredAt });
const paid = (over) => ({
  id: "a", quoteId: "q", status: "done", artistFee: 0, clientAmount: 1_000_000, feeTaxMode: "none", clientVat: true,
  depositAmount: null, depositPaidAt: null, balancePaidAt: null, clientPaidAt: "2026-12-09", dueDate: "2026-12-01", createdAt: "2026-11-01T00:00:00Z",
  ...over,
});

test("한 주는 월요일~일요일, 끝난 주만 — 한국 달력", () => {
  assert.equal(weekStartOf("2026-12-13"), W1); // 일요일
  assert.equal(weekStartOf(W2), W2); // 월요일
  // UTC 로는 아직 일요일이지만 한국은 월요일 00:30 → 방금 끝난 주가 들어간다
  assert.deepEqual(lastFullWeeks(new Date("2026-12-20T15:30:00Z"), 2), [W1, W2]);
  assert.deepEqual(lastFullWeeks(new Date("2026-12-20T14:30:00Z"), 2), ["2026-11-30", W1]);
  assert.deepEqual(lastFullWeeks(new Date("2027-01-05T00:00:00Z"), 1), ["2026-12-28"]);
});

test("방문 — 같은 방문은 한 번, 직접 유입을 따로, 통째로 빈 주는 기록 없음", () => {
  const view = (session_id, source, created_at) => ({ type: "pageview", path: "/", session_id, source, medium: source === "direct" ? "direct" : "organic", created_at });
  const [w1, w2] = run({
    events: [
      view("s1", "naver", "2026-12-08T01:00:00Z"),
      view("s1", "naver", "2026-12-09T01:00:00Z"),
      view("s2", "direct", "2026-12-13T14:59:59Z"), // 일요일 23:59 KST
      view(null, "direct", "2026-12-09T01:00:00Z"), // 식별자 없는 줄 — 어느 쪽에도 세지 않는다
    ],
  });
  assert.deepEqual(w1.visits, { count: 2, extra: { label: "직접 유입", value: 1, unit: "건" } });
  assert.deepEqual(w2.visits, { count: null });
});

test("방문 — 같은 주를 유입·클릭 분석 화면에서 조회한 숫자와 같다", () => {
  const events = Array.from({ length: 50 }, (_, i) => ({
    type: i % 5 ? "pageview" : "click", path: "/", session_id: `s${i % 20}`, source: "direct", medium: "direct",
    created_at: new Date(Date.parse("2026-12-06T15:00:00Z") + i * 4 * 3_600_000).toISOString(), // 월 00:00 KST 부터 다음 주까지
  }));
  const p = resolvePeriod({ from: W1, to: "2026-12-13" }, Date.parse("2026-12-26T00:00:00Z"));
  const inPeriod = events.filter((e) => e.created_at >= p.fromISO && e.created_at <= p.toISO);
  assert.ok(inPeriod.length < events.length);
  const screen = summarize(inPeriod, { from: Date.parse(p.fromISO), to: Date.parse(p.toISO), unit: p.unit });
  assert.equal(run({ events }, [W1])[0].visits.count, screen.totalSessions);
});

test("문의 — 먼저 보낸 제안은 빼고, Drop 은 제외로 따로", () => {
  const [w1, w2] = run({
    quotes: [quote("a"), quote("b", { droppedAt: "2026-12-08T04:00:00Z" }), quote("c", { source: "outbound" }), quote("d", { createdAt: "2026-12-13T15:00:00Z" })],
  });
  assert.deepEqual(w1.inquiries, { count: 1, extra: { label: "제외(Drop)", value: 1, unit: "건" } });
  assert.deepEqual(w2.inquiries, { count: 1 }); // 월요일 00:00 KST
});

test("견적 — 단계 기록과 견적서 발송이 같은 건이면 한 번, 이른 날로", () => {
  const [w1, w2] = run({
    stageEvents: [moved("q", "신규 접수 → 견적 발송", "2026-12-08T03:00:00Z")],
    estimates: [
      { id: "e1", quoteId: "q", sentAt: "2026-12-15T03:00:00Z" },
      { id: "e2", quoteId: "r", sentAt: "2026-12-15T03:00:00Z" },
      { id: "e3", quoteId: "r", sentAt: "2026-12-16T03:00:00Z" }, // 고쳐서 다시 보낸 견적
      { id: "e4", quoteId: null, sentAt: "2026-12-16T03:00:00Z" },
    ],
  });
  assert.equal(w1.quoted.count, 1);
  assert.equal(w2.quoted.count, 2);
});

test("잘못 눌러 되돌린 단계는 세지 않고, 다시 들어가면 그때로 센다", () => {
  const back = [moved("q", "신규 접수 → 견적 발송", "2026-12-08T03:00:00Z"), moved("q", "견적 발송 → 신규 접수", "2026-12-08T03:10:00Z")];
  assert.equal(run({ stageEvents: back })[0].quoted.count, null);
  const [w1, w2] = run({ stageEvents: [moved("q", "신규 접수 → 견적 발송", "2026-12-15T03:00:00Z"), ...back] });
  assert.equal(w1.quoted.count, null);
  assert.equal(w2.quoted.count, 1);
});

test("계약 — 계약 확정 또는 바로 제작중, 납품으로 건너뛴 건의 계약일은 지어내지 않는다", () => {
  const [w1, w2] = run({
    stageEvents: [
      moved("a", "견적 발송 → 계약 확정", "2026-12-08T03:00:00Z"),
      moved("a", "계약 확정 → 제작중", "2026-12-15T03:00:00Z"), // 같은 건 — 다시 세지 않는다
      moved("b", "견적 발송 → 제작중", "2026-12-08T03:00:00Z"),
      moved("c", "견적 발송 → 납품완료", "2026-12-15T03:00:00Z"),
    ],
  });
  assert.equal(w1.contracted.count, 2);
  assert.equal(w2.contracted.count, 0);
  // 뒤로 되돌린 기록은 새 계약·새 견적이 아니다
  const [back] = run({
    stageEvents: [moved("d", "납품완료 → 제작중", "2026-12-08T03:00:00Z"), moved("e", "계약 확정 → 견적 발송", "2026-12-08T03:00:00Z"),
      moved("f", "계약 확정 → 제작중", "2026-12-08T03:00:00Z")], // 확정한 날의 기록이 없는 옛 계약 — 이번 주 계약이 아니다
  });
  assert.equal(back.contracted.count, null);
  assert.equal(back.quoted.count, null);
});

test("기록이 한 번도 없던 단계는 null, 기록이 시작된 뒤의 빈 주는 0", () => {
  const stageEvents = [moved("a", "견적 발송 → 계약 확정", "2026-12-08T03:00:00Z")];
  assert.deepEqual(run({ stageEvents }, ["2026-11-30", W1, W2]).map((v) => v.contracted.count), [null, 1, 0]);
});

test("납품 — 완료일 기준, 접수일로 채워 둔 옛 완료일은 기록이 아니다", () => {
  const [w1] = run({
    quotes: [
      quote("a", { closedAt: "2026-12-10T00:00:00Z" }),
      quote("b", { createdAt: "2026-12-08T03:00:00.000Z", closedAt: "2026-12-08T03:00:00+00:00" }),
    ],
  });
  assert.equal(w1.delivered.count, 1);
});

test("정산 — 주간 입금액의 합이 월 정산의 수금과 같다", () => {
  const assignments = [
    paid({ id: "a", quoteId: "q1", clientAmount: 1_000_000 }),
    paid({ id: "b", quoteId: "q1", clientAmount: 500_000 }), // 같은 문의의 두 번째 배정 — 건수는 하나
    paid({ id: "c", quoteId: "q2", clientAmount: 300_000, clientPaidAt: "2026-12-20" }),
    paid({ id: "d", quoteId: "q3", clientAmount: 9_000_000, status: "cancelled" }),
    paid({ id: "e", quoteId: "q4", clientPaidAt: null }),
  ];
  // 입금 뒤 Drop 한 문의도 월 정산처럼 센다
  const [w1, w2] = run({ assignments, quotes: [quote("q2", { droppedAt: "2026-12-21T00:00:00Z" })] });
  assert.deepEqual(w1.settled, { count: 1, extra: { label: "입금", value: 1_500_000, unit: "KRW" } });
  assert.deepEqual(w2.settled, { count: 1, extra: { label: "입금", value: 300_000, unit: "KRW" } });
  assert.equal(w1.settled.extra.value + w2.settled.extra.value, summarizeMonth(assignments, "2026-12").received);
});

test("보내는 값에 문의 번호·이름이 실리지 않는다", () => {
  const out = JSON.stringify(
    weeklyFunnel({ ...EMPTY, quotes: [quote("quote-secret")], assignments: [paid({ quoteName: "고객이름", artistName: "작가이름" })] }, [W1])
  );
  assert.doesNotMatch(out, /quote-secret|고객이름|작가이름/);
  assert.deepEqual(Object.keys(JSON.parse(out)[0].values), FUNNEL_STEPS.map((s) => s.key));
});
