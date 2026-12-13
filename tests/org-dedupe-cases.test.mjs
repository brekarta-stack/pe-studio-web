/**
 * 같은 기관이 보드에서 한 행으로 합쳐지는지 — 이름 차이별 경우표 (node --test)
 *
 * 인테이크(POST /api/admin/outreach/intake)의 계획 → 실행을 메모리 보드로 흉내 내
 * 경우마다 "행 수 · 활동 기록 수"의 전후를 못 박는다. 실행 규칙은 route.ts 의 execute 와 같다:
 *   create  → 행 1 + 활동 기록 1
 *   merge   → 활동 기록 1 (행은 그대로)
 *   already → 아무것도 안 씀
 * 「현재는 갈라진다」로 적은 경우는 고칠 대상이지 바라는 동작이 아니다 — 정규화를 보강하면 기대값을 바꾼다.
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  planIntake,
  applyBatchDedupe,
  activityBodyForCreate,
  activityBodyForDraft,
  batchTag,
} from "../src/lib/outreach-intake.ts";
import { normalizeOrgKey } from "../src/lib/lead-activity-types.ts";

/** 보드(outbound 행 + 활동 기록)를 메모리로 — existing 은 planIntake 가 받는 모양 */
function board(orgs = []) {
  const rows = orgs.map((o, i) => ({
    id: `q${i}`,
    org: o.org,
    orgKey: normalizeOrgKey(o.org),
    createdAt: o.createdAt ?? "2026-06-01",
    proposalUrl: "",
    stage: "sourced",
    droppedAt: null,
  }));
  return { rows, activities: rows.map((r) => ({ quoteId: r.id, body: "수기 등록" })) };
}

/** 활동 기록 추가 — 실제 DB 처럼 없는 행을 가리키면 거부한다 */
function addActivity(b, quoteId, body) {
  assert.ok(b.rows.some((r) => r.id === quoteId), `없는 행에 활동 기록: ${quoteId}`);
  b.activities.push({ quoteId, body });
}

/** 인테이크 한 번 — route.ts 와 같은 순서(계획 → 묶음 재전송 막기 → 순서대로 실행) */
function intake(b, leads) {
  // route.ts loadBatchDone 처럼 저장된 본문의 묶음 꼬리표로 찾는다
  const batches = new Set(leads.map((l) => l.batch).filter(Boolean));
  const done = new Map(
    [...batches].map((batch) => [
      batch,
      new Set(b.activities.filter((a) => a.body.includes(batchTag(batch))).map((a) => a.quoteId)),
    ])
  );
  const actions = applyBatchDedupe(planIntake(leads, b.rows), done);
  const idByKey = new Map();
  for (const a of actions) {
    if (a.kind === "create") {
      const id = `q${b.rows.length}`;
      b.rows.push({ id, org: a.lead.org, orgKey: a.orgKey, createdAt: a.lead.createdAt ?? "", proposalUrl: "", stage: a.stage, droppedAt: null });
      addActivity(b, id, activityBodyForCreate(a.lead));
      idByKey.set(a.orgKey, id);
    } else if (a.kind === "merge") {
      addActivity(b, a.existingId || idByKey.get(a.orgKey), activityBodyForDraft(a.lead));
    }
  }
  return actions.map((a) => a.kind);
}

/** 기존 행 하나(before) 위에 새 이름(after)을 넣었을 때의 결과 */
function pair(before, after) {
  const b = board([{ org: before }]);
  const kinds = intake(b, [{ org: after }]);
  return { kinds, rows: b.rows.length, activities: b.activities.length };
}

const MERGED = { kinds: ["merge"], rows: 1, activities: 2 };
const SPLIT = { kinds: ["create"], rows: 2, activities: 2 };

/* ── 이름 차이별 ──────────────────────────────────────────── */

test("이름 완전 일치 → 합침 (행 1 → 1, 기록 1 → 2)", () => {
  assert.deepEqual(pair("서울상상나라", "서울상상나라"), MERGED);
});

test("공백·대소문자·전각 차이 → 합침", () => {
  assert.deepEqual(pair("HDC아이파크몰", "hdc 아이파크몰"), MERGED);
  assert.deepEqual(pair("더핑크퐁컴퍼니", "더핑크퐁 컴퍼니"), MERGED);
  assert.deepEqual(pair("ABC재단", "ＡＢＣ 재단"), MERGED);
});

test("법인 표기 차이 → 합침 ((주)·주식회사·(재)·재단법인·Inc.)", () => {
  assert.deepEqual(pair("더핑크퐁컴퍼니", "(주)더핑크퐁컴퍼니"), MERGED);
  assert.deepEqual(pair("더핑크퐁컴퍼니", "주식회사 더핑크퐁컴퍼니"), MERGED);
  assert.deepEqual(pair("경기문화재단", "(재)경기문화재단"), MERGED);
  assert.deepEqual(pair("경기문화재단", "재단법인 경기문화재단"), MERGED);
  assert.deepEqual(pair("Pinkfong", "Pinkfong Inc."), MERGED);
});

test("행정 접미어 차이 → 합침 (시·시청·광역시·특별시)", () => {
  assert.deepEqual(pair("문경시", "문경시청"), MERGED);
  assert.deepEqual(pair("인천광역시", "인천시"), MERGED);
  assert.deepEqual(pair("서울특별시", "서울시청"), MERGED);
});

test("지점·분관을 괄호로 쓰면 → 본관과 합침", () => {
  assert.deepEqual(pair("송파도서관", "송파도서관(분관)"), MERGED);
  assert.deepEqual(pair("국립중앙도서관", "국립중앙도서관(세종)"), MERGED);
});

test("현재는 갈라진다: 지점·분관을 띄어 쓰면 새 행", () => {
  assert.deepEqual(pair("송파도서관", "송파도서관 분관"), SPLIT);
  assert.deepEqual(pair("국립중앙도서관", "국립중앙도서관 세종관"), SPLIT);
  assert.deepEqual(pair("HDC아이파크몰", "HDC아이파크몰 용산점"), SPLIT);
  assert.deepEqual(pair("한국관광공사", "한국관광공사 서울지사"), SPLIT);
});

test("현재는 갈라진다: 부서명이 붙거나 줄임·별칭 표기", () => {
  assert.deepEqual(pair("문경시", "문경시 관광진흥과"), SPLIT);
  assert.deepEqual(pair("더핑크퐁컴퍼니", "핑크퐁컴퍼니"), SPLIT);
  assert.deepEqual(pair("HDC아이파크몰", "아이파크몰"), SPLIT);
  assert.deepEqual(pair("현대백화점(더현대 서울)", "더현대 서울"), SPLIT);
});

test("현재는 합쳐진다(잘못): 접미어만 다른 별개 기관", () => {
  // 공사·재단을 떼고 나면 같은 「한국관광」 — 서로 다른 기관이 한 행이 된다
  assert.deepEqual(pair("한국관광공사", "한국관광재단"), MERGED);
  assert.equal(normalizeOrgKey("한국관광공사"), normalizeOrgKey("한국관광재단"));
});

/* ── 180일 — 인테이크는 기간을 보지 않는다 ───────────────────── */

test("기존 행이 179·180·181일 전이어도, 3년 전이어도 합침 — 인테이크에는 180일 경계가 없다", () => {
  for (const createdAt of ["2026-06-18", "2026-06-17", "2026-06-16", "2023-12-14"]) {
    const b = board([{ org: "문경시", createdAt }]);
    const kinds = intake(b, [{ org: "문경시", createdAt: "2026-12-14" }]);
    assert.deepEqual([kinds, b.rows.length, b.activities.length], [["merge"], 1, 2], createdAt);
  }
});

/* ── 같은 요청 안의 중복 ──────────────────────────────────── */

test("같은 요청 안에 같은 기관 두 번 → 행 1, 기록 2", () => {
  const b = board();
  const kinds = intake(b, [{ org: "문경시" }, { org: "문경시청" }]);
  assert.deepEqual([kinds, b.rows.length, b.activities.length], [["create", "merge"], 1, 2]);
  assert.deepEqual(b.activities.map((a) => a.quoteId), ["q0", "q0"], "두 기록 모두 방금 만든 행에");
});

test("같은 요청 안의 중복이 기존 행과도 같으면 → 행 그대로, 기록 +2", () => {
  const b = board([{ org: "문경시" }]);
  const kinds = intake(b, [{ org: "문경시" }, { org: "문경시청" }]);
  assert.deepEqual([kinds, b.rows.length, b.activities.length], [["merge", "merge"], 1, 3]);
});

test("같은 주 묶음을 두 번 보내면 두 번째는 아무것도 안 쓴다", () => {
  const batch = "papertoy-weekly:2026-11-30";
  const b = board([{ org: "문경시" }]);
  const leads = [
    { org: "HDC아이파크몰", batch, createdAt: "2026-11-30" },
    { org: "문경시청", batch, createdAt: "2026-11-30" },
  ];
  assert.deepEqual(intake(b, leads), ["create", "merge"]);
  assert.deepEqual([b.rows.length, b.activities.length], [2, 3]);
  assert.deepEqual(intake(b, leads), ["already", "already"]);
  assert.deepEqual([b.rows.length, b.activities.length], [2, 3]);
});

/* ── 엑셀 누적분(2026-11-30, 8행) 그대로 ─────────────────────── */

const SHEET_ORGS = [
  "인천광역시",
  "서울특별시",
  "한국관광공사",
  "서울상상나라",
  "더핑크퐁컴퍼니",
  "HDC아이파크몰",
  "현대백화점(더현대 서울)",
  "문경시",
];

test("엑셀 8행 = 고유 기관 8곳 = 빈 보드에 행 8개", () => {
  const b = board();
  const kinds = intake(b, SHEET_ORGS.map((org) => ({ org })));
  assert.equal(new Set(SHEET_ORGS.map(normalizeOrgKey)).size, 8);
  assert.deepEqual([kinds.filter((k) => k === "create").length, b.rows.length, b.activities.length], [8, 8, 8]);
});
