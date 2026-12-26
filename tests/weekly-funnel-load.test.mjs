/**
 * 주간 퍼널 줄 읽기 테스트 (node --test)
 *   node --test tests/weekly-funnel-load.test.mjs
 *
 * 한 번에 두 줄만 주는 가짜 PostgREST 로, 나눠 읽는 사이 옛 줄이 바뀌어도 두 번 세거나 빠뜨리지 않는지 본다.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { loadFunnelInput, loadFunnelReport } from "../src/lib/weekly-funnel-load.ts";

process.env.SUPABASE_URL = "http://db.test";
process.env.SUPABASE_SERVICE_ROLE_KEY = "test";
const CAP = 2;

/** tables 의 줄은 저장된 순서대로. afterFirstRead 는 그 표의 첫 쪽을 준 직후 한 번 부른다 */
function fakeDb(tables, afterFirstRead) {
  const seen = new Set();
  globalThis.fetch = async (input) => {
    const url = new URL(typeof input === "string" ? input : input.url ?? input);
    const table = url.pathname.split("/").pop();
    assert.equal(url.searchParams.get("order")?.startsWith("created_at"), true, `${table} 은 저장된 순서로 읽는다`);
    const notNull = [...url.searchParams].filter(([, v]) => v === "not.is.null").map(([k]) => k);
    const rows = (tables[table] ?? []).filter((r) => notNull.every((k) => r[k] !== null));
    const from = Number(url.searchParams.get("offset") ?? 0);
    const page = rows.slice(from, from + Math.min(CAP, Number(url.searchParams.get("limit"))));
    const body = JSON.stringify(page);
    if (!seen.has(table)) {
      seen.add(table);
      afterFirstRead[table]?.();
    }
    return new Response(body, {
      headers: { "content-type": "application/json", "content-range": `${page.length ? `${from}-${from + page.length - 1}` : "*"}/${rows.length}` },
    });
  };
}

test("읽는 사이 옛 배정에 입금일, 옛 견적에 발송일이 들어와도 다른 줄을 두 번 세지 않는다", async () => {
  const at = "2026-12-15T03:00:00+00:00";
  const assignments = [null, at, at, at, at].map((client_paid_at, i) => ({ quote_id: `q${i}`, status: "done", client_amount: 100, client_paid_at }));
  const estimates = [null, at, at, at, at].map((sent_at, i) => ({ id: `e${i}`, quote_id: `q${i}`, sent_at }));
  fakeDb({ assignments, estimates }, {
    assignments: () => (assignments[0].client_paid_at = at),
    estimates: () => (estimates[0].sent_at = at),
  });

  const input = await loadFunnelInput(["2026-12-14"]);
  // 첫 쪽을 읽을 때 비어 있던 줄은 이번 집계에서 빠지고, 나머지는 한 번씩만 들어온다
  assert.deepEqual(input.assignments.map((a) => a.quoteId), ["q1", "q2", "q3", "q4"]);
  assert.deepEqual(input.estimates.map((e) => e.id), ["e1", "e2", "e3", "e4"]);
});

/** cc 가 받는 조건 (cc 저장소 src/lib/funnel.ts). 하나라도 어긋나면 cc 는 400 으로 전부 버린다 */
function assertAccepted(body, today) {
  const json = JSON.stringify(body);
  assert.ok(Buffer.byteLength(json) <= 60_000, "본문은 60KB 까지");
  const { steps, weeks } = JSON.parse(json);
  const keys = ["visits", "inquiries", "quoted", "contracted", "delivered", "settled"];
  const text = (v, max) => assert.ok(typeof v === "string" && v.trim() && v.length <= max && !/[\p{Cc}\p{Cs}]/u.test(v), `${max}자 이내의 글: ${v}`);

  assert.deepEqual(steps.map((s) => s.key), keys);
  for (const s of steps) {
    text(s.label, 20);
    text(s.about, 200);
  }
  assert.ok(weeks.length >= 1 && weeks.length <= 26);
  assert.equal(new Set(weeks.map((w) => w.week)).size, weeks.length, "겹친 주가 없다");
  for (const { week, values } of weeks) {
    assert.match(week, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(new Date(`${week}T00:00:00Z`).getUTCDay(), 1, `${week} 은 월요일`);
    assert.ok(week <= today, `${week} 은 시작한 주`);
    assert.deepEqual(Object.keys(values).sort(), [...keys].sort());
    for (const { count, extra } of Object.values(values)) {
      assert.ok(count === null || (Number.isInteger(count) && count >= 0 && count <= 1e9), `건수 ${count}`);
      if (extra === undefined) continue;
      text(extra.label, 20);
      text(extra.unit, 12);
      assert.ok(Number.isFinite(extra.value) && Math.abs(extra.value) <= 1e12, `값 ${extra.value}`);
    }
  }
}

test("보내는 본문이 cc 가 받는 조건을 지킨다 — 기록이 하나도 없을 때", async () => {
  fakeDb({}, {});
  const body = await loadFunnelReport(new Date("2026-12-26T12:00:00Z"));
  assertAccepted(body, "2026-12-26");
  // 모르는 값은 빼지 않고 null 로 보낸다
  for (const w of body.weeks) for (const v of Object.values(w.values)) assert.equal(JSON.parse(JSON.stringify(v)).count, null);
});

test("보내는 본문이 cc 가 받는 조건을 지킨다 — 모든 단계에 기록이 있고 옆에 적는 값이 붙을 때", async () => {
  const at = "2026-12-15T03:00:00+00:00";
  const quote = (id, over) => ({ id, source: "inbound", created_at: at, dropped_at: null, closed_at: null, ...over });
  fakeDb({
    analytics_events: [{ type: "pageview", session_id: "s", path: "/", source: "direct", medium: "direct", created_at: at }],
    quotes: [quote("q1", { closed_at: "2026-12-16T03:00:00+00:00" }), quote("q2", { dropped_at: at })],
    lead_activities: [{ quote_id: "q1", body: "신규 접수 → 계약 확정", occurred_at: at }],
    estimates: [{ id: "e1", quote_id: "q1", sent_at: at }],
    assignments: [{ quote_id: "q1", status: "done", client_amount: "1234567.5", client_paid_at: "2026-12-16" }],
  }, {});
  const body = await loadFunnelReport(new Date("2026-12-26T12:00:00Z"));
  assertAccepted(body, "2026-12-26");
  const { values } = body.weeks.find((w) => w.week === "2026-12-14");
  assert.deepEqual(Object.values(values).map((v) => v.count), [1, 1, 1, 1, 1, 1]);
  assert.equal(values.inquiries.extra.value, 1);
  assert.equal(values.settled.extra.value, 1234567.5);
});

test("주가 바뀌는 순간에도 시작하지 않은 주나 진행 중인 주를 보내지 않는다", async () => {
  fakeDb({}, {});
  for (const [now, today, last] of [
    ["2026-12-27T14:59:59.999Z", "2026-12-27", "2026-12-14"], // 일요일 밤 (한국)
    ["2026-12-27T15:00:00Z", "2026-12-28", "2026-12-21"], // 월요일 0시 (한국)
    ["2027-01-03T23:00:00Z", "2027-01-04", "2026-12-28"], // 해를 넘긴 월요일 08:00
  ]) {
    const body = await loadFunnelReport(new Date(now));
    assertAccepted(body, today);
    assert.equal(body.weeks.at(-1).week, last);
  }
});
