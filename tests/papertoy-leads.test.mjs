/**
 * 주간 리드 발굴 엑셀 → 보드 인테이크 테스트 (node --test)
 *   node --test tests/papertoy-leads.test.mjs
 *
 * 완료 기준: 한 주의 발굴 결과가 「발굴」 단계로 들어가고, 같은 기관은 기존 행의 활동 기록으로 합쳐지며,
 * 엑셀(그 주 신규+갱신)과 보드(생성+합침)의 건수가 맞는다. 같은 주를 두 번 보내도 기록이 두 번 쌓이지 않는다.
 * 행 모양은 드라이브 paper_toy_leads_2026-11-30.xlsx 의 실제 머리글·값을 줄여 옮겼다.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { sheetToLeads, latestSignal, weeklyBatchId, MAX_SHEET_ROWS } from "../src/lib/papertoy-leads.ts";
import {
  validateLead,
  planIntake,
  applyBatchDedupe,
  summarizeActions,
  activityBodyForCreate,
  activityBodyForDraft,
  batchTag,
} from "../src/lib/outreach-intake.ts";
import { normalizeOrgKey } from "../src/lib/lead-activity-types.ts";

function row(over = {}) {
  return {
    발굴일: "2026-11-30",
    트랙: "brand",
    "기관·기업명": "HDC아이파크몰",
    카테고리: "복합쇼핑몰(IP 팝업 운영)",
    "추정 담당부서": "MD·팝업 기획 / 마케팅팀(추정)",
    "담당자(추정)": "",
    "연락처(전화)": "",
    이메일: "",
    "제안 IP 아이디어": "산리오·크리스마스 시즌 조립 페이퍼토이(팝업 체험 한정 키트)",
    "신호 요약": "용산 아이파크몰이 리빙파크 6층에서 IP 팝업을 연속 운영(기사 2026-11-25).",
    "출처 URL": "https://www.ftimes.kr/news/articleView.html?idxno=41350",
    "컨택 경로": "아이파크몰 공식 홈페이지 입점·제휴 문의 창구",
    점수: 4,
    "다음 액션": "2027 상반기 팝업 기획 담당 확인 후 제안서 발송",
    상태: "new",
    "최근 갱신일": "2026-11-30",
    ...over,
  };
}

const RUN = "2026-11-30";

test("그 주 행만 고른다 — 신규(발굴일)와 갱신(최근 갱신일), 나머지는 ignoredRows", () => {
  const r = sheetToLeads({
    runDate: RUN,
    file: "paper_toy_leads_2026-11-30.xlsx",
    rows: [
      row(),
      row({ "기관·기업명": "문경시", 트랙: "institution", 카테고리: "", 점수: 3 }),
      row({ "기관·기업명": "인천광역시", 발굴일: "2026-10-12", "최근 갱신일": "2026-10-12" }),
      row({
        "기관·기업명": "서울상상나라",
        발굴일: "2026-11-23",
        "최근 갱신일": "2026-11-30",
        "신호 요약": "상설전시 개막(11/07).; [2026-11-30] 겨울방학 만들기 교실 모집 시작.",
      }),
    ],
  });
  assert.equal(r.ok, true);
  const v = r.value;
  assert.equal(v.batch, "papertoy-weekly:2026-11-30");
  assert.equal(v.newRows, 2);
  assert.equal(v.updatedRows, 1);
  assert.equal(v.ignoredRows, 1);
  assert.equal(v.leads.length, 3);
  assert.deepEqual(v.errors, []);

  const [hdc, mungyeong, sangsang] = v.leads;
  assert.equal(hdc.stage, "sourced");
  assert.equal(hdc.createdAt, RUN);
  assert.equal(hdc.batch, v.batch);
  assert.equal(hdc.segment, "복합쇼핑몰(IP 팝업 운영)");
  assert.equal(hdc.score, 4);
  assert.equal(hdc.sourceFile, "paper_toy_leads_2026-11-30.xlsx");
  assert.ok(!("contactName" in hdc), "빈 칸은 키째 뺀다");
  // 카테고리가 비면 트랙으로
  assert.equal(mungyeong.segment, "기관");
  // 갱신 행은 그 주에 덧붙은 신호만
  assert.equal(sangsang.signal, "겨울방학 만들기 교실 모집 시작.");
});

test("변환된 리드는 인테이크 검증을 그대로 통과한다", () => {
  const { value } = sheetToLeads({ runDate: RUN, rows: [row()] });
  const r = validateLead(value.leads[0]);
  assert.equal(r.ok, true);
  assert.equal(r.lead.stage, "sourced");
  assert.equal(r.lead.batch, "papertoy-weekly:2026-11-30");
  assert.equal(r.lead.sourceUrl, "https://www.ftimes.kr/news/articleView.html?idxno=41350");
  assert.equal(r.lead.score, 4);
});

test("엑셀 날짜가 시각까지 와도 날짜로 읽는다, 점수 문자열도", () => {
  const { value } = sheetToLeads({
    runDate: "2026-11-30T09:00:00+09:00",
    rows: [row({ 발굴일: "2026-11-30 00:00:00", 점수: "5" })],
  });
  assert.equal(value.runDate, RUN);
  assert.equal(value.newRows, 1);
  assert.equal(validateLead(value.leads[0]).lead.score, 5);
});

test("기관명이 빈 그 주 행은 오류로 보고하고, 모양이 틀린 입력은 거절", () => {
  const r = sheetToLeads({ runDate: RUN, rows: [row({ "기관·기업명": " " }), "문자열", null] });
  assert.equal(r.ok, true);
  assert.equal(r.value.leads.length, 0);
  assert.equal(r.value.errors.length, 3);

  assert.equal(sheetToLeads(null).ok, false);
  assert.equal(sheetToLeads({ runDate: "11월 30일", rows: [] }).ok, false);
  assert.equal(sheetToLeads({ runDate: RUN }).ok, false);
  assert.equal(sheetToLeads({ runDate: RUN, rows: new Array(MAX_SHEET_ROWS + 1).fill(row()) }).ok, false);
});

test("latestSignal — 그 날짜 꼬리가 없으면 전체", () => {
  assert.equal(latestSignal("a; [2026-11-23] b; [2026-11-30] c", RUN), "c");
  assert.equal(latestSignal("처음 신호", RUN), "처음 신호");
});

test("batch 모양 검증 — LIKE 와일드카드가 섞이면 거절", () => {
  assert.equal(validateLead({ org: "a기관", batch: "papertoy-weekly:2026-11-30" }).ok, true);
  assert.equal(validateLead({ org: "a기관", batch: "papertoy%:2026-11-30" }).ok, false);
  assert.equal(validateLead({ org: "a기관", batch: "x_y:2026-11-30" }).ok, false);
  assert.equal(validateLead({ org: "a기관", batch: 3 }).ok, false);
});

/* ── 보드에 들어가는 모양 ─────────────────────────────────── */

function leadsFor(rows) {
  return sheetToLeads({ runDate: RUN, rows }).value.leads.map((l) => validateLead(l).lead);
}

test("처음 보는 기관은 발굴 단계로 생성, 이미 있는 기관(Drop 포함)은 합침", () => {
  const leads = leadsFor([row(), row({ "기관·기업명": "현대백화점(더현대 서울)" }), row({ "기관·기업명": "문경시청" })]);
  const existing = [
    // 옛 제안서 이관으로 들어간 기관 — normalizeOrgKey 로 같은 기관
    { id: "q-mg", orgKey: normalizeOrgKey("문경시"), createdAt: "2026-06-01", proposalUrl: "", stage: "drafted", droppedAt: "2026-09-01" },
  ];
  const actions = planIntake(leads, existing);
  const kinds = actions.map((a) => [a.lead.org, a.kind]);
  assert.deepEqual(kinds, [
    ["HDC아이파크몰", "create"],
    ["현대백화점(더현대 서울)", "create"],
    ["문경시청", "merge"],
  ]);
  assert.equal(actions[0].stage, "sourced");
  assert.equal(actions[2].existingId, "q-mg");
  assert.equal(actions[2].updateProposal, false, "제안서 링크가 없으니 기존 행을 덮지 않는다");
});

test("같은 주를 다시 보내면 already — 생성·합침이 다시 일어나지 않는다", () => {
  const batch = weeklyBatchId(RUN);
  const leads = leadsFor([row(), row({ "기관·기업명": "문경시" })]);
  // 첫 전송 뒤의 DB: 두 기관 모두 행이 있고, 그 묶음 활동이 있다
  const existing = [
    { id: "q-hdc", orgKey: normalizeOrgKey("HDC아이파크몰"), createdAt: RUN, proposalUrl: "", stage: "sourced", droppedAt: null },
    { id: "q-mg", orgKey: normalizeOrgKey("문경시"), createdAt: "2026-06-01", proposalUrl: "", stage: "drafted", droppedAt: null },
  ];
  const planned = planIntake(leads, existing);
  const done = new Map([[batch, new Set(["q-hdc", "q-mg"])]]);
  const actions = applyBatchDedupe(planned, done);
  assert.deepEqual(actions.map((a) => a.kind), ["already", "already"]);
  assert.deepEqual(summarizeActions(actions), { created: 0, merged: 0, already: 2, skipped: 0 });

  // 다른 주 묶음 기록만 있으면 이번 주는 합친다
  const other = applyBatchDedupe(planned, new Map([[weeklyBatchId("2026-11-23"), new Set(["q-hdc"])]]));
  assert.deepEqual(other.map((a) => a.kind), ["merge", "merge"]);
});

test("활동 기록 본문 — 발굴은 「제안 초안」이 아니라 「발굴 신호」, 끝에 묶음 꼬리표", () => {
  const [lead] = leadsFor([row()]);
  const created = activityBodyForCreate(lead);
  assert.ok(created.startsWith("발굴 리드 등록 · "));
  assert.ok(created.includes("https://www.ftimes.kr/"));
  assert.ok(created.endsWith(batchTag("papertoy-weekly:2026-11-30")));

  const merged = activityBodyForDraft(lead);
  assert.ok(merged.startsWith("발굴 신호 2026-11-30 · "));
  assert.ok(!merged.includes("제안 초안"));
  assert.ok(merged.endsWith("[papertoy-weekly:2026-11-30]"));

  // 묶음 없는 옛 경로는 그대로
  assert.equal(
    activityBodyForDraft({ org: "소방청", slug: "fire", createdAt: "2026-06-16" }),
    "제안 초안 2026-06-16 · fire"
  );
  assert.equal(activityBodyForCreate({ org: "소방청", slug: "fire" }), "발굴 리드 등록 · fire");
});

test("건수 대조 — 엑셀 신규+갱신 = 보드 생성+합침", () => {
  const conv = sheetToLeads({
    runDate: RUN,
    rows: [
      row(),
      row({ "기관·기업명": "문경시" }),
      row({ "기관·기업명": "서울상상나라", 발굴일: "2026-11-23" }),
      row({ "기관·기업명": "인천광역시", 발굴일: "2026-10-12", "최근 갱신일": "2026-10-12" }),
    ],
  }).value;
  const leads = conv.leads.map((l) => validateLead(l).lead);
  const existing = [
    { id: "q-ss", orgKey: normalizeOrgKey("서울상상나라"), createdAt: "2026-11-23", proposalUrl: "", stage: "sourced", droppedAt: null },
  ];
  const s = summarizeActions(planIntake(leads, existing));
  assert.equal(conv.newRows + conv.updatedRows, s.created + s.merged);
  assert.deepEqual(s, { created: 2, merged: 1, already: 0, skipped: 0 });
});

test("같은 주 두 행이 한 기관으로 합쳐져도 행마다 기록 하나 — records 대조는 행 수와 같다", () => {
  const conv = sheetToLeads({
    runDate: RUN,
    rows: [row({ "기관·기업명": "문경시" }), row({ "기관·기업명": "문경시청" })],
  }).value;
  const leads = conv.leads.map((l) => validateLead(l).lead);
  const actions = planIntake(leads, []);
  assert.deepEqual(actions.map((a) => a.kind), ["create", "merge"]);
  assert.equal(new Set(actions.map((a) => a.orgKey)).size, 1, "기관은 하나");
  // 실행기는 create·merge 마다 꼬리표 기록을 한 줄씩 남긴다 → records = 2 = 엑셀 행 수
  const s = summarizeActions(actions);
  assert.equal(s.created + s.merged, conv.newRows + conv.updatedRows);
});
