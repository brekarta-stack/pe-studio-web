/**
 * 유입·클릭 기록 읽기 테스트 (node --test)
 *   node --test tests/analytics-load.test.mjs
 *
 * 있었던 버그: DB 가 한 번에 1,000줄까지만 주는데 화면은 다 받은 줄 알고 세어, 주·월·올해 숫자가 하루씩 더한 것보다 작았다.
 * 줄 수 한도가 있는 가짜 PostgREST 응답을 돌려주며 실제 조회 코드로 확인한다.
 */
import assert from "node:assert/strict";
import test, { after, beforeEach } from "node:test";

import { resolvePeriod } from "../src/lib/analytics.ts";
import { loadAnalyticsSummary } from "../src/lib/analytics-load.ts";

const DAYS = ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18", "2026-12-19", "2026-12-20"];
const NOW = Date.parse("2026-12-26T03:00:00Z");

const event = (type, session_id, created_at) => ({
  type, session_id, created_at, path: "/", source: "direct", medium: "direct", utm_campaign: null, keyword: null,
  label: type === "click" ? "문의" : null, href: null, duration_ms: type === "dwell" ? 1000 : null, device: "desktop",
});
const EVENTS = DAYS.flatMap((day, d) =>
  Array.from({ length: 200 + d }, (_, i) => {
    const at = new Date(Date.parse(`${day}T00:00:00+09:00`) + i * 60_000).toISOString();
    return ["pageview", "click", "dwell"].map((type) => event(type, `${day}-${i}`, at));
  }).flat()
);
// 자정을 넘긴 방문 하나 — 이틀에 걸쳐 있지만 한 방문이다
EVENTS.push(event("pageview", "midnight", "2026-12-15T14:59:00.000Z"), event("pageview", "midnight", "2026-12-15T15:01:00.000Z"));
// 하루의 마지막 1ms 안 — DB 시각은 마이크로초까지 있다
EVENTS.push(event("pageview", "last-moment", "2026-12-16T14:59:59.999500+00:00"));
EVENTS.forEach((e, id) => (e.id = id));

let cap = 1000;
let failFrom = Infinity;
/** 첫 조회 직후 저장되는 기록 */
let late = null;
/** 시각 → 마이크로초 (Date 는 밀리초까지만 읽는다) */
const micros = (iso) => Date.parse(iso) * 1000 + Number(/\.\d{3}(\d{3})/.exec(iso)?.[1] ?? 0);

function respond(url, headers) {
  const q = new URL(url).searchParams;
  const offset = Number(q.get("offset") ?? 0);
  if (offset >= failFrom) return Response.json({ message: "읽기 실패", code: "XX000" }, { status: 400 });
  const compare = { gte: (a, b) => a >= b, gt: (a, b) => a > b, lte: (a, b) => a <= b, lt: (a, b) => a < b };
  const bounds = q.getAll("created_at").map((v) => [compare[v.split(".")[0]], micros(v.slice(v.indexOf(".") + 1))]);
  const direction = q.get("order").startsWith("created_at.desc") ? -1 : 1;
  const rows = (late && offset > 0 ? [...EVENTS, late] : EVENTS)
    .filter((e) => bounds.every(([ok, limit]) => ok(micros(e.created_at), limit)))
    .sort((a, b) => direction * (micros(a.created_at) - micros(b.created_at) || a.id - b.id));
  const page = rows.slice(offset, offset + Math.min(cap, Number(q.get("limit") ?? Infinity)));
  const total = new Headers(headers).get("prefer")?.includes("count=exact") ? rows.length : "*";
  return Response.json(page, {
    headers: { "content-range": `${page.length ? `${offset}-${offset + page.length - 1}` : "*"}/${total}` },
  });
}

process.env.SUPABASE_URL = "http://db.test";
process.env.SUPABASE_SERVICE_ROLE_KEY = "test";
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => respond(url, init?.headers);
after(() => {
  globalThis.fetch = realFetch;
});
beforeEach(() => {
  cap = 1000;
  failFrom = Infinity;
  late = null;
});

/** 화면이 하는 그대로 — 주소의 from/to → 기간 → 집계 */
async function view(from, to) {
  const p = resolvePeriod({ from, to }, NOW);
  return loadAnalyticsSummary(p.fromISO, p.toISO, p.unit);
}
const sum = (list, pick) => list.reduce((n, x) => n + pick(x.summary), 0);

test("한 주를 한 번에 본 숫자와 하루씩 본 숫자가 같은 뜻이다", async () => {
  const week = await view(DAYS[0], DAYS[6]);
  const days = await Promise.all(DAYS.map((d) => view(d, d)));

  assert.equal(week.rowCount, EVENTS.length);
  assert.ok(week.rowCount > 4 * cap, "한도를 여러 번 넘는 자료여야 한다");
  // 추이의 하루 = 그 하루만 조회한 화면
  assert.deepEqual(week.summary.daily, days.map((d) => d.summary.daily[0]));
  assert.deepEqual(week.summary.daily.map((d) => d.sessions), days.map((d) => d.summary.totalSessions));
  // 페이지뷰·클릭은 그대로 더해지고, 방문은 자정을 넘긴 한 건만 이틀에 한 번씩 잡힌다
  assert.equal(week.summary.totalPageviews, sum(days, (s) => s.totalPageviews));
  assert.equal(week.summary.totalClicks, sum(days, (s) => s.totalClicks));
  assert.equal(week.summary.totalSessions, sum(days, (s) => s.totalSessions) - 1);
});

test("서버 한도가 1,000보다 작아도 끝까지 읽는다", async () => {
  cap = 300;
  assert.equal((await view(DAYS[0], DAYS[6])).rowCount, EVENTS.length);
});

test("기록이 없는 기간은 0줄", async () => {
  assert.equal((await view("2026-11-01", "2026-11-02")).rowCount, 0);
});

test("읽는 사이 새 기록이 저장돼도 이미 있던 기록을 두 번 세거나 빠뜨리지 않는다", async () => {
  const before = await view(DAYS[0], DAYS[6]);
  late = { ...event("pageview", "late", "2026-12-20T14:59:59.000Z"), id: EVENTS.length };
  const during = await view(DAYS[0], DAYS[6]);
  const seen = during.summary.totalSessions - before.summary.totalSessions; // 새 기록은 들어가도, 다음에 들어가도 된다
  assert.ok(seen === 0 || seen === 1);
  assert.equal(during.summary.totalPageviews - before.summary.totalPageviews, seen);
  assert.equal(during.summary.totalClicks, before.summary.totalClicks);
  assert.equal(during.rowCount - before.rowCount, seen);
});

test("중간에 못 읽으면 일부만 센 숫자를 내지 않고 오류를 알린다", async () => {
  failFrom = 2000;
  await assert.rejects(view(DAYS[0], DAYS[6]), { message: "읽기 실패", code: "XX000" });
});
