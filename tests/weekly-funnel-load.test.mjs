/**
 * 주간 퍼널 줄 읽기 테스트 (node --test)
 *   node --test tests/weekly-funnel-load.test.mjs
 *
 * 한 번에 두 줄만 주는 가짜 PostgREST 로, 나눠 읽는 사이 옛 줄이 바뀌어도 두 번 세거나 빠뜨리지 않는지 본다.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { loadFunnelInput } from "../src/lib/weekly-funnel-load.ts";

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
