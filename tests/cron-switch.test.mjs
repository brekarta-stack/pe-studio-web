import { test } from "node:test";
import assert from "node:assert/strict";
import { CRON_SWITCH_IDS, isEnabled, parseSwitch } from "../src/lib/cron-switch-shared.mjs";

test("서버 크론 스위치 — 줄이 없거나 false 가 아니면 켬", () => {
  assert.equal(isEnabled(undefined), true);
  assert.equal(isEnabled(null), true);
  assert.equal(isEnabled({ enabled: null }), true);
  assert.equal(isEnabled({ enabled: true }), true);
  assert.equal(isEnabled({ enabled: false }), false);
});

test("서버 크론 스위치 — 허용된 id 와 참·거짓만 받는다", () => {
  assert.deepEqual(CRON_SWITCH_IDS, ["blog-publish", "job-alerts", "cc-metrics", "cc-funnel"]);
  assert.deepEqual(parseSwitch({ id: "blog-publish", enabled: false }), { id: "blog-publish", enabled: false });
  assert.equal(parseSwitch({ id: "other", enabled: false }), null);
  assert.equal(parseSwitch({ id: "job-alerts", enabled: "false" }), null);
  assert.equal(parseSwitch(null), null);
  assert.equal(parseSwitch("x"), null);
});
