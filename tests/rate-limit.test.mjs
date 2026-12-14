/**
 * IP 요청 한도 테스트 (node --test)
 *   node --test tests/rate-limit.test.mjs
 *
 * 이 로직은 원래 라우트 안에 숨어 있어 테스트가 불가능했고, 그 사이
 * "실패한 시도까지 한도를 깎는" 사고가 났다 — 고객이 오류를 보고 다시 누를수록
 * 429 에 가까워져서, 고칠 수 없는 오류가 됐다. 그 규칙을 여기서 못 박는다.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { createRateLimiter } from "../src/lib/rate-limit.ts";

const OPTS = { acceptLimit: 5, totalLimit: 60, windowMs: 60_000 };
const T0 = 1_700_000_000_000; // 고정 기준시각 (Date.now 에 의존하지 않게)

test("실패한 시도는 한도를 깎지 않는다 — 이 폼이 겪은 바로 그 사고", () => {
  const rl = createRateLimiter(OPTS);
  // 20번 연속 실패(= allow 뒤 release)해도 계속 받아준다
  for (let i = 0; i < 20; i++) {
    const slot = rl.allow("1.1.1.1", T0);
    assert.ok(slot, `${i + 1}번째 시도에서 막혔다`);
    rl.release(slot);
  }
});

test("접수 성공 5건을 넘으면 막는다 — 중복 제출 방지", () => {
  const rl = createRateLimiter(OPTS);
  for (let i = 0; i < 5; i++) {
    assert.ok(rl.allow("2.2.2.2", T0));
  }
  assert.equal(rl.allow("2.2.2.2", T0), null, "6번째 접수는 막혀야 한다");
});

test("총 요청 상한이 남용을 막는다", () => {
  const rl = createRateLimiter(OPTS);
  // 실패한 시도(자리를 돌려줌)만 계속 들어와도 총량에서 막힌다
  for (let i = 0; i < 60; i++) {
    const slot = rl.allow("3.3.3.3", T0);
    assert.ok(slot);
    rl.release(slot);
  }
  assert.equal(rl.allow("3.3.3.3", T0), null, "61번째부터는 막혀야 한다");
});

test("창이 지나면 초기화된다", () => {
  const rl = createRateLimiter(OPTS);
  for (let i = 0; i < 5; i++) {
    rl.allow("4.4.4.4", T0);
  }
  assert.equal(rl.allow("4.4.4.4", T0), null);
  assert.ok(rl.allow("4.4.4.4", T0 + 60_001), "다음 창에서는 다시 받아야 한다");
});

test("IP 마다 따로 센다", () => {
  const rl = createRateLimiter(OPTS);
  for (let i = 0; i < 5; i++) {
    rl.allow("5.5.5.5", T0);
  }
  assert.equal(rl.allow("5.5.5.5", T0), null);
  assert.ok(rl.allow("6.6.6.6", T0), "다른 IP 까지 막으면 안 된다");
});

test("만료 항목을 청소한다 — 오래 사는 인스턴스에서 맵만 커지던 문제", () => {
  const rl = createRateLimiter({ ...OPTS, maxEntries: 10 });
  for (let i = 0; i < 10; i++) rl.allow(`old-${i}`, T0);
  assert.equal(rl.size(), 10);
  // 창이 지난 뒤 새 IP 가 들어오면 만료 항목이 정리된다
  rl.allow("new", T0 + 60_001);
  assert.equal(rl.size(), 1, "만료된 10개가 정리되고 새 항목만 남아야 한다");
});

test("peek 은 살아 있는 창만 보여준다", () => {
  const rl = createRateLimiter(OPTS);
  rl.allow("7.7.7.7", T0);
  assert.equal(rl.peek("7.7.7.7", T0).total, 1);
  assert.equal(rl.peek("7.7.7.7", T0 + 60_001), null);
  assert.equal(rl.peek("없는아이피", T0), null);
});

test("동시에 들어온 요청도 접수 한도를 넘지 못한다 — 자리를 먼저 잡는다", () => {
  const rl = createRateLimiter(OPTS);
  // 저장이 끝나기 전(= release 도 없이) 6건이 한꺼번에 들어온다
  const slots = Array.from({ length: 6 }, () => rl.allow("8.8.8.8", T0));
  assert.deepEqual(slots.map(Boolean), [true, true, true, true, true, false]);
  rl.release(slots[0]); // 한 건이 실패하면 자리가 돌아온다
  assert.ok(rl.allow("8.8.8.8", T0));
});

test("옛 창에서 잡은 자리를 돌려줘도 새 창의 한도는 줄지 않는다", () => {
  const rl = createRateLimiter(OPTS);
  const old = rl.allow("9.9.9.9", T0);
  for (let i = 0; i < 5; i++) assert.ok(rl.allow("9.9.9.9", T0 + 60_001));
  rl.release(old); // 창이 바뀐 뒤 실패한 옛 요청
  assert.equal(rl.allow("9.9.9.9", T0 + 60_001), null, "새 창은 여전히 5건으로 꽉 차 있어야 한다");
});
