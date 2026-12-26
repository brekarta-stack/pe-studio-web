/**
 * 주간 퍼널 전송 라우트 테스트 (node --test)
 *   node --test tests/cc-funnel-route.test.mjs
 *
 * 실제 라우트를 가짜 DB · 가짜 cc 에 붙여 부른다. 누가 부르면 보내고 누가 부르면 보기만 하는지, 실패가 드러나는지 본다.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test, { beforeEach, mock } from "node:test";

// Next 가 풀어 주는 이름(@/ · 확장자 없는 경로 · server-only)을 node 가 읽게 한다
registerHooks({
  resolve(name, context, next) {
    if (name === "server-only") return { url: "data:text/javascript,", shortCircuit: true };
    if (name === "next/server") return next("next/server.js", context);
    if (name.startsWith("@/")) name = new URL(`../src/${name.slice(2)}`, import.meta.url).href;
    else if (name.startsWith("./") && context.parentURL?.includes("/src/")) name = new URL(name, context.parentURL).href;
    if (name.startsWith("file:") && !existsSync(new URL(name)) && existsSync(new URL(`${name}.ts`))) name += ".ts";
    return next(name, context);
  },
});

const CC = "http://cc.test/api/v1/funnel";
Object.assign(process.env, {
  SUPABASE_URL: "http://db.test",
  SUPABASE_SERVICE_ROLE_KEY: "db",
  CRON_SECRET: "cron-secret",
  OUTREACH_INTAKE_TOKEN: "worker-token",
  CC_METRICS_KEY: "cc-key",
});
const { GET, POST } = await import("../src/app/api/cron/cc-funnel/route.ts");

let sent;
let switchRow;
let ccAnswer;
let dbStatus;
globalThis.fetch = async (input, init) => {
  const url = new URL(input.url ?? input);
  if (url.href === CC) {
    sent.push({ key: new Headers(init.headers).get("authorization"), body: JSON.parse(init.body) });
    return ccAnswer();
  }
  if (url.pathname.endsWith("/cron_switches")) return Response.json(switchRow ? [switchRow] : []);
  if (dbStatus !== 200) return Response.json({ message: "읽기 실패" }, { status: dbStatus });
  return Response.json([], { headers: { "content-range": "*/0" } });
};
const errors = mock.method(console, "error", () => {});

beforeEach(() => {
  process.env.CC_FUNNEL_URL = CC;
  sent = [];
  switchRow = { enabled: true };
  ccAnswer = () => Response.json({ ok: true });
  dbStatus = 200;
  errors.mock.resetCalls();
});

const call = (handler, headers = {}) => handler(new Request("http://site.test/api/cron/cc-funnel", { headers }));
const CRON = { authorization: "Bearer cron-secret" };
const WORKER = { "x-intake-token": "worker-token" };

test("예약이 부르면 한 번 보낸다", async () => {
  const res = await call(GET, CRON);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).sent.length, 8);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].key, "Bearer cc-key");
  assert.equal(sent[0].body.weeks.length, 8);
});

test("cc 에서 꺼 두면 예약은 보내지 않는다. 손으로 보내는 길은 열려 있다", async () => {
  switchRow = { enabled: false };
  assert.deepEqual(await (await call(GET, CRON)).json(), { ok: true, skipped: "off" });
  assert.equal(sent.length, 0);
  assert.equal((await call(POST, WORKER)).status, 200);
  assert.equal(sent.length, 1);
});

test("작업자 토큰의 GET 은 보기만 한다", async () => {
  const res = await call(GET, WORKER);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).weeks.length, 8);
  assert.equal(sent.length, 0);
});

test("열쇠가 없거나 틀리면 막는다. 예약의 비밀값으로 POST 는 열리지 않는다", async () => {
  for (const [handler, headers] of [[GET, {}], [POST, {}], [GET, { authorization: "Bearer wrong" }], [POST, CRON]]) {
    assert.equal((await call(handler, headers)).status, 401);
  }
  const secret = process.env.CRON_SECRET;
  delete process.env.CRON_SECRET;
  assert.equal((await call(GET, { authorization: "Bearer " })).status, 401);
  process.env.CRON_SECRET = secret;
  assert.equal(sent.length, 0);
});

test("예약 전송이 실패하면 실패 상태와 오류 로그를 남긴다", async () => {
  const failures = [
    [502, () => (ccAnswer = () => Response.json({ error: "weeks[0] is missing visits" }, { status: 400 }))],
    [502, () => (ccAnswer = () => new Response("<html>", { status: 200 }))],
    [500, () => (ccAnswer = () => Promise.reject(new Error("연결 실패")))],
    [500, () => ((ccAnswer = () => Response.json({ ok: true })), (dbStatus = 400))],
    [503, () => delete process.env.CC_FUNNEL_URL],
  ];
  for (const [status, breakIt] of failures) {
    errors.mock.resetCalls();
    breakIt();
    const res = await call(GET, CRON);
    assert.equal(res.status, status);
    assert.equal((await res.json()).ok, false);
    assert.equal(errors.mock.callCount(), 1);
  }
});

test("예약은 매주 월요일 08:00(한국 시간) 한 번이다", () => {
  const { crons } = JSON.parse(readFileSync(new URL("../vercel.json", import.meta.url), "utf8"));
  // 크론은 UTC — 일요일 23:00 이 한국 월요일 08:00
  assert.deepEqual(crons.filter((c) => c.path === "/api/cron/cc-funnel"), [{ path: "/api/cron/cc-funnel", schedule: "0 23 * * 0" }]);
});
