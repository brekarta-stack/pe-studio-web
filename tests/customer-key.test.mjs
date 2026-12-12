/**
 * 고객(기관) 키 · 같은 고객 묶음 테스트 (node --test)
 *   node --test tests/customer-key.test.mjs
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  customerKeyOf,
  effectiveCustomerKey,
  emailDomain,
  groupRelatedQuotes,
  isOrgDomain,
} from "../src/lib/customer-key.ts";
import { normalizeOrgKey } from "../src/lib/lead-activity-types.ts";

test("기관명이 있으면 아웃바운드와 같은 정규화 키를 쓴다", () => {
  assert.equal(customerKeyOf({ org: "(재)국립생태원", email: "a@nie.re.kr" }), normalizeOrgKey("국립생태원"));
});

test("기관명이 없으면 기관 메일 도메인으로 묶는다", () => {
  assert.equal(customerKeyOf({ org: "", email: "Kim@NIE.re.kr " }), "@nie.re.kr");
});

test("개인·공용 메일은 도메인이 아니라 주소로 묶는다", () => {
  assert.equal(customerKeyOf({ email: "Kim@Naver.com" }), "mail:kim@naver.com");
  assert.equal(customerKeyOf({ email: "lee@korea.kr" }), "mail:lee@korea.kr");
  assert.equal(customerKeyOf({ email: "x@gmail.com" }), "mail:x@gmail.com");
});

test("단서가 없거나 메일 형식이 아니면 빈 키", () => {
  assert.equal(customerKeyOf({ org: "", email: "" }), "");
  assert.equal(customerKeyOf({ org: "  ", email: "no-at-sign" }), "");
  assert.equal(customerKeyOf({ email: "a@localhost" }), "");
  assert.equal(customerKeyOf({}), "");
});

test("정규화 키와 도메인·메일 키는 서로 겹칠 수 없다(기호 유무)", () => {
  // normalizeOrgKey 는 기호를 지운다 → '@'·':' 가 남지 않는다
  assert.ok(!normalizeOrgKey("@nie.re.kr").includes("@"));
  assert.ok(!normalizeOrgKey("mail:kim@naver.com").includes(":"));
});

test("emailDomain · isOrgDomain", () => {
  assert.equal(emailDomain("a@b.co.kr"), "b.co.kr");
  assert.equal(emailDomain("@b.co.kr"), "");
  assert.equal(emailDomain("a@"), "");
  assert.equal(isOrgDomain("kaist.ac.kr"), true);
  assert.equal(isOrgDomain("hanmail.net"), false);
  assert.equal(isOrgDomain(""), false);
});

test("저장된 키가 있으면 그것을 우선한다", () => {
  assert.equal(effectiveCustomerKey({ orgKey: "현대백화점", email: "a@naver.com" }), "현대백화점");
  assert.equal(effectiveCustomerKey({ orgKey: "", email: "a@hyundai.com" }), "@hyundai.com");
  assert.equal(effectiveCustomerKey({ orgKey: null, email: "a@hyundai.com" }), "@hyundai.com");
});

test("같은 기관 도메인의 문의끼리 묶인다", () => {
  const r = groupRelatedQuotes([
    { id: "1", email: "a@nie.re.kr" },
    { id: "2", email: "b@nie.re.kr" },
    { id: "3", email: "c@kaist.ac.kr" },
  ]);
  assert.deepEqual(r.get("1"), ["2"]);
  assert.deepEqual(r.get("2"), ["1"]);
  assert.equal(r.has("3"), false, "혼자인 문의는 결과에 없다");
});

test("개인 메일은 같은 주소일 때만 묶이고, 도메인이 같다고 묶이지 않는다", () => {
  const r = groupRelatedQuotes([
    { id: "1", email: "kim@naver.com" },
    { id: "2", email: "KIM@naver.com" },
    { id: "3", email: "lee@naver.com" },
  ]);
  assert.deepEqual(r.get("1"), ["2"]);
  assert.equal(r.has("3"), false);
});

test("기관명을 적은 건과 안 적은 건이 메일 도메인으로 이어진다", () => {
  const r = groupRelatedQuotes([
    { id: "out", orgKey: normalizeOrgKey("국립생태원"), org: "국립생태원", email: "pr@nie.re.kr" },
    { id: "in1", email: "edu@nie.re.kr" },
    { id: "in2", org: "국립생태원 (본원)", email: "someone@gmail.com" },
  ]);
  assert.deepEqual(r.get("out"), ["in1", "in2"]);
  assert.deepEqual(r.get("in2"), ["out", "in1"]);
});

test("겹침이 사슬로 이어져도 한 묶음이 된다", () => {
  // A—B 는 같은 주소, B—C 는 같은 기관명
  const r = groupRelatedQuotes([
    { id: "A", email: "kim@naver.com" },
    { id: "B", org: "서울시립과학관", email: "kim@naver.com" },
    { id: "C", org: "서울시립 과학관", email: "park@daum.net" },
  ]);
  assert.deepEqual(r.get("A"), ["B", "C"]);
  assert.deepEqual(r.get("C"), ["A", "B"]);
});

test("단서가 없는 문의는 서로 묶이지 않는다", () => {
  const r = groupRelatedQuotes([
    { id: "1", email: "" },
    { id: "2", email: "" },
  ]);
  assert.equal(r.size, 0);
});

test("다른 건이 있는 화면 — Drop 이 단계보다 앞선다", async () => {
  const { relatedPlaceOf } = await import("../src/lib/customer-key.ts");
  assert.deepEqual(relatedPlaceOf({ id: "a", stage: "settled", droppedAt: "2026-01-01" }), { place: "dropped", href: "/admin/drops" });
  assert.deepEqual(relatedPlaceOf({ id: "a", stage: "delivered", droppedAt: null }), { place: "done", href: "/admin/completed" });
  assert.deepEqual(relatedPlaceOf({ id: "a", stage: "sent", droppedAt: null }), { place: "outreach", href: "/admin/outreach" });
  assert.deepEqual(relatedPlaceOf({ id: "a", stage: "consulting", droppedAt: null }), { place: "active", href: null });
});

test("서로 다른 기관명을 적은 건은 메일이 같아도 묶지 않는다(대행사)", () => {
  const r = groupRelatedQuotes([
    { id: "A", org: "국립중앙과학관", email: "pm@agency.co.kr" },
    { id: "B", org: "서울시립과학관", email: "pm@agency.co.kr" },
    { id: "C", email: "pm@agency.co.kr" },
  ]);
  assert.equal(r.get("A")?.includes("B") ?? false, false);
  assert.equal(r.get("B")?.includes("A") ?? false, false);
  // 기관명 없는 C 는 먼저 만난 A 쪽에 붙는다 — 사슬로 A·B 가 이어지지는 않는다
  assert.deepEqual(r.get("C"), ["A"]);
});

test("기관명 없는 새 건은 도메인만 같은 기관보다 메일 주소가 같은 기관에 붙는다(순서 무관)", () => {
  const rows = [
    { id: "B", org: "서울시립과학관", email: "kim@agency.co.kr" },
    { id: "A", org: "국립중앙과학관", email: "pm@agency.co.kr" },
    { id: "C", email: "pm@agency.co.kr" },
  ];
  const [b, a, c] = rows;
  for (const order of [[b, a, c], [a, b, c], [c, b, a], [c, a, b], [b, c, a], [a, c, b]]) {
    const r = groupRelatedQuotes(order);
    assert.deepEqual(r.get("C"), ["A"]);
    assert.equal(r.get("B")?.includes("C") ?? false, false);
  }
});

test("같은 기관명을 다르게 적은 건은 그대로 묶인다", () => {
  const r = groupRelatedQuotes([
    { id: "A", org: "(재)국립생태원", email: "a@gmail.com" },
    { id: "B", org: "국립생태원", email: "b@daum.net" },
  ]);
  assert.deepEqual(r.get("A"), ["B"]);
});
