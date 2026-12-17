/**
 * 주간 리드 발굴 엑셀 → 인테이크 요청 본문 변환기 테스트 (node --test)
 *   node --test tests/lead-sheet-to-intake.test.mjs
 *
 * 완료 기준: 출력이 서버와 같은 검증(sheetToLeads → validateLead)을 통과하고, 그 주 행 수 = 변환 + 버림,
 * 표기만 다른 같은 기관은 한 기관으로 세고, 같은 입력이면 바이트까지 같은 출력, 100행 넘으면 기관을 쪼개지 않고 나눈다.
 * 행 값은 가짜다(실제 기관·연락처를 저장소에 두지 않는다).
 */
import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { crc32 } from "node:zlib";

import {
  buildIntakeBodies,
  isoWeekRange,
  readCsv,
  readXlsx,
  signalAsOf,
  toDateOnly,
} from "../scripts/lead-sheet-to-intake.mjs";
import { sheetToLeads, SHEET_COLUMNS } from "../src/lib/papertoy-leads.ts";
import { validateLead } from "../src/lib/outreach-intake.ts";

const SCRIPT = new URL("../scripts/lead-sheet-to-intake.mjs", import.meta.url).pathname;

function lead(over = {}) {
  const base = {
    발굴일: "2026-11-30",
    트랙: "institution",
    "기관·기업명": "가상시",
    카테고리: "지자체 관광기념품 공모",
    "추정 담당부서": "관광 담당 부서(추정)",
    "담당자(추정)": "",
    "연락처(전화)": "",
    이메일: "",
    "제안 IP 아이디어": "랜드마크 조립 페이퍼토이",
    "신호 요약": "관광기념품 공모전 수상작 발표",
    "출처 URL": "https://example.com/news/1",
    "컨택 경로": "대표전화",
    점수: "3",
    "다음 액션": "담당 부서 확인",
    상태: "new",
    "최근 갱신일": "2026-11-30",
  };
  return { ...base, ...over };
}

function table(rows, headers = [...SHEET_COLUMNS]) {
  return {
    sheet: "Leads",
    rows: [
      { rowNum: 1, cells: headers },
      ...rows.map((r, i) => ({ rowNum: i + 2, cells: headers.map((h) => String(r[h] ?? "")) })),
    ],
  };
}

/** 압축 없는(stored) zip — 테스트용 xlsx 를 의존성 없이 만든다 */
function zip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, text] of entries) {
    const data = Buffer.from(text, "utf8");
    const nameBuf = Buffer.from(name, "utf8");
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBuf, data);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

/** Queries(먼저) · Leads(둘째) 두 시트. 공유 문자열 · 서식 섞인 공유 문자열 · 인라인 문자열 · 날짜 일련번호를 섞는다 */
function sampleXlsx() {
  const col = (i) => String.fromCharCode(65 + i);
  const shared = [...SHEET_COLUMNS, "가상시", "주식회사 가상몰 & 팝업"];
  const sst = shared
    .map((s, i) =>
      i === shared.length - 1
        ? `<si><r><t>주식회사 가상몰 </t></r><r><t xml:space="preserve">&amp; 팝업</t></r></si>`
        : `<si><t>${s}</t></si>`
    )
    .join("");
  const header = SHEET_COLUMNS.map((_, i) => `<c r="${col(i)}1" t="s"><v>${i}</v></c>`).join("");
  const r2 = [
    `<c r="A2"><v>46356</v></c>`, // 발굴일 = 2026-11-30 (날짜 일련번호)
    `<c r="C2" t="s"><v>${SHEET_COLUMNS.length}</v></c>`,
    `<c r="J2" t="inlineStr"><is><t>공모전 &lt;수상작&gt; 발표</t></is></c>`,
    `<c r="M2"><v>4</v></c>`,
    `<c r="P2" t="str"><v>2026-11-30</v></c>`,
  ].join("");
  const r3 = [
    `<c r="A3" t="inlineStr"><is><t>2026-11-23</t></is></c>`,
    `<c r="C3" t="s"><v>${SHEET_COLUMNS.length + 1}</v></c>`,
    `<c r="P3" t="inlineStr"><is><t>2026-11-23</t></is></c>`,
  ].join("");
  return zip([
    [
      "xl/workbook.xml",
      `<workbook><sheets><sheet name="Queries" sheetId="1" r:id="rId1"/><sheet name="Leads" sheetId="2" r:id="rId2"/></sheets></workbook>`,
    ],
    [
      "xl/_rels/workbook.xml.rels",
      `<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/></Relationships>`,
    ],
    ["xl/sharedStrings.xml", `<sst>${sst}</sst>`],
    ["xl/worksheets/sheet1.xml", `<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>트랙</t></is></c></row></sheetData></worksheet>`],
    ["xl/worksheets/sheet2.xml", `<worksheet><sheetData><row r="1">${header}</row><row r="2">${r2}</row><row r="3">${r3}</row></sheetData></worksheet>`],
  ]);
}

/** 서버 입구가 본문을 받는 그대로 돌려 본다 */
function assertServerAccepts(body) {
  assert.deepEqual(Object.keys(body), ["sheet"]);
  const conv = sheetToLeads(body.sheet);
  assert.ok(conv.ok, conv.ok ? "" : conv.error);
  assert.deepEqual(conv.value.errors, []);
  assert.equal(conv.value.ignoredRows, 0);
  assert.equal(conv.value.newRows + conv.value.updatedRows, body.sheet.rows.length);
  for (const l of conv.value.leads) assert.ok(validateLead(l).ok);
}

test("ISO 주 → 월~일", () => {
  assert.deepEqual(isoWeekRange("2026-W49"), { from: "2026-11-30", to: "2026-12-06" });
  assert.deepEqual(isoWeekRange("2026-W01"), { from: "2025-12-29", to: "2026-01-04" });
  assert.deepEqual(isoWeekRange("2020-W53"), { from: "2020-12-28", to: "2021-01-03" });
  assert.deepEqual(isoWeekRange("2026-W53"), { from: "2026-12-28", to: "2027-01-03" });
  assert.throws(() => isoWeekRange("2025-W53"), /없습니다/);
  assert.throws(() => isoWeekRange("2026-49"), /YYYY-Www/);
});

test("날짜 칸: 엑셀 일련번호·시각 붙은 문자열을 YYYY-MM-DD 로", () => {
  assert.equal(toDateOnly("46356"), "2026-11-30");
  assert.equal(toDateOnly("2026-11-30 00:00:00"), "2026-11-30");
  assert.equal(toDateOnly(""), "");
  assert.equal(toDateOnly("미정"), "");
  assert.equal(toDateOnly("2026-11-31"), "");
  assert.equal(toDateOnly("2026-02-29"), "");
});

test("CSV: 따옴표 안의 쉼표·줄바꿈·겹따옴표, BOM, CRLF", () => {
  const t = readCsv('﻿a,b\r\n"x, y","줄\n바꿈 ""인용"""\r\n\r\n');
  assert.deepEqual(
    t.rows.map((r) => r.cells),
    [
      ["a", "b"],
      ["x, y", '줄\n바꿈 "인용"'],
    ]
  );
  assert.equal(t.rows[1].rowNum, 2);
  assert.throws(() => readCsv('a,b\n"가상시,1\n가상몰,2\n'), /2행에서 연 따옴표/);
});

test("xlsx: Leads 시트를 찾아 공유·인라인·서식 문자열과 날짜 일련번호를 읽는다", () => {
  const t = readXlsx(sampleXlsx());
  assert.equal(t.sheet, "Leads");
  assert.deepEqual(t.rows[0].cells, [...SHEET_COLUMNS]);
  const [, r2, r3] = t.rows;
  assert.equal(r2.cells[2], "가상시");
  assert.equal(r2.cells[9], "공모전 <수상작> 발표");
  assert.equal(r2.cells[1], ""); // 빈 칸(B2)은 빈 문자열
  assert.equal(r3.cells[2], "주식회사 가상몰 & 팝업");

  const { bodies, report } = buildIntakeBodies(t, { file: "x.xlsx", week: "2026-W49" });
  assert.equal(report.weekRows, 1);
  assert.equal(bodies[0].sheet.rows[0]["발굴일"], "2026-11-30");
  assertServerAccepts(bodies[0]);
});

test("그 주 행만 고르고, 행 수 = 변환 + 버림, 버린 행에는 사유가 있다", () => {
  const rows = [
    lead({ "기관·기업명": "가상시" }),
    lead({ "기관·기업명": "지난주기관", 발굴일: "2026-11-23", "최근 갱신일": "2026-11-23" }),
    lead({ "기관·기업명": "갱신기관", 발굴일: "2026-10-12", "최근 갱신일": "2026-11-30", "신호 요약": "옛 신호; [2026-11-30] 새 신호" }),
    lead({ "기관·기업명": "  " }),
  ];
  const { bodies, report } = buildIntakeBodies(table(rows), { file: "x.xlsx", week: "2026-W49" });
  assert.equal(report.sheetRows, 4);
  assert.equal(report.weekRows, 3);
  assert.equal(report.converted, 2);
  assert.equal(report.weekRows, report.converted + report.dropped.length);
  assert.deepEqual(
    report.dropped.map((d) => [d.row, d.reason]),
    [[5, "기관·기업명이 비어 있습니다."]]
  );
  for (const d of report.dropped) assert.match(d.rowKey, /^[0-9a-f]{12}$/);
  assert.equal(bodies.length, 1);
  assert.deepEqual(
    bodies[0].sheet.rows.map((r) => r["기관·기업명"]),
    ["가상시", "갱신기관"]
  );
  assertServerAccepts(bodies[0]);
});

test("표기만 다른 같은 기관은 한 기관으로 센다 — 행은 합치지 않는다(서버가 묶음 안에서 merge)", () => {
  const rows = ["문경시", "문경시청", " 문경시 (관광진흥과) "].map((org) => lead({ "기관·기업명": org }));
  const { bodies, report } = buildIntakeBodies(table(rows), { file: "x.xlsx", date: "2026-11-30" });
  assert.equal(report.converted, 3);
  assert.equal(report.orgs, 1);
  assert.equal(bodies[0].sheet.rows.length, 3);
});

test("같은 입력을 두 번 돌리면 바이트 단위로 같다", () => {
  const rows = [lead(), lead({ "기관·기업명": "가상몰" }), lead({ "기관·기업명": "" })];
  const a = buildIntakeBodies(table(rows), { file: "x.xlsx", week: "2026-W49" });
  const b = buildIntakeBodies(table(rows), { file: "x.xlsx", week: "2026-W49" });
  assert.equal(JSON.stringify(a), JSON.stringify(b));
  const x = readXlsx(sampleXlsx());
  assert.equal(
    JSON.stringify(buildIntakeBodies(x, { file: "x.xlsx", week: "2026-W49" })),
    JSON.stringify(buildIntakeBodies(readXlsx(sampleXlsx()), { file: "x.xlsx", week: "2026-W49" }))
  );
});

test("100행을 넘으면 나누되 같은 기관은 한 본문에 둔다", () => {
  const rows = [];
  for (let i = 0; i < 99; i++) rows.push(lead({ "기관·기업명": `종이상회${i}` }));
  rows.push(lead({ "기관·기업명": "문경시" }), lead({ "기관·기업명": "문경시청" }));
  for (let i = 99; i < 205; i++) rows.push(lead({ "기관·기업명": `종이상회${i}` }));
  const { bodies, report } = buildIntakeBodies(table(rows), { file: "x.xlsx", week: "2026-W49" });
  assert.equal(report.converted, 207);
  assert.equal(report.orgs, 206);
  assert.ok(bodies.length >= 3);
  for (const b of bodies) {
    assert.ok(b.sheet.rows.length <= 100);
    assertServerAccepts(b);
  }
  const withMungyeong = bodies.filter((b) => b.sheet.rows.some((r) => r["기관·기업명"].startsWith("문경")));
  assert.equal(withMungyeong.length, 1);
  assert.equal(bodies.reduce((n, b) => n + b.sheet.rows.length, 0), 207);
});

test("한 주에 실행일이 둘이면 실행일마다 본문 하나", () => {
  const rows = [lead(), lead({ "기관·기업명": "가상몰", 발굴일: "2026-12-02", "최근 갱신일": "2026-12-02" })];
  const { bodies, report } = buildIntakeBodies(table(rows), { file: "x.xlsx", week: "2026-W49" });
  assert.deepEqual(report.runDates, ["2026-11-30", "2026-12-02"]);
  assert.deepEqual(
    bodies.map((b) => b.sheet.runDate),
    ["2026-11-30", "2026-12-02"]
  );
  bodies.forEach(assertServerAccepts);
});

test("같은 주 월요일 발굴·수요일 갱신 행은 두 실행일 모두에 들어가고, 기관은 한 번만 센다", () => {
  const rows = [lead({ 발굴일: "2026-11-30", "최근 갱신일": "2026-12-02", "신호 요약": "첫 신호; [2026-12-02] 새 신호" })];
  const { bodies, report } = buildIntakeBodies(table(rows), { file: "x.xlsx", week: "2026-W49" });
  assert.deepEqual(report.runDates, ["2026-11-30", "2026-12-02"]);
  assert.equal(report.weekRows, 2);
  assert.equal(report.converted, 2);
  assert.equal(report.orgs, 1);
  assert.equal(bodies.length, 2);
  bodies.forEach(assertServerAccepts);
  const upd = sheetToLeads(bodies[1].sheet);
  assert.equal(upd.ok && upd.value.updatedRows, 1);
});

test("한 기관이 한 실행일에 100행을 넘으면 본문을 만들지 않고 멈춘다", () => {
  const rows = Array.from({ length: 101 }, () => lead({ "기관·기업명": "문경시" }));
  assert.throws(() => buildIntakeBodies(table(rows), { file: "x", week: "2026-W49" }), /상한 100행/);
});

test("실행일 뒤에 붙은 신호는 그 실행일 기록에서 뺀다", () => {
  const obj = { "신호 요약": "첫 신호; [2026-12-02] 수요일 신호; [2026-12-09] 다음 주 신호" };
  assert.equal(signalAsOf(obj, "2026-11-30")["신호 요약"], "첫 신호");
  assert.equal(signalAsOf(obj, "2026-12-02")["신호 요약"], "첫 신호; [2026-12-02] 수요일 신호");
  assert.equal(signalAsOf(obj, "2026-12-09"), obj);
  assert.equal("출처 URL" in signalAsOf({ ...obj, "출처 URL": "https://example.com/wed" }, "2026-11-30"), false);
  const event = { "신호 요약": "[2026-12-20] 겨울 팝업 개막 예정" };
  assert.equal(signalAsOf(event, "2026-11-30"), event);
  const rows = [lead({ "최근 갱신일": "2026-12-02", "신호 요약": "첫 신호; [2026-12-02] 수요일 신호" })];
  const { bodies } = buildIntakeBodies(table(rows), { file: "x", week: "2026-W49" });
  assert.equal(bodies[0].sheet.rows[0]["신호 요약"], "첫 신호");
  const wed = sheetToLeads(bodies[1].sheet);
  assert.equal(wed.ok && wed.value.leads[0].signal, "수요일 신호");
});

test("못 읽는 날짜는 행 번호·원래 값으로 보고한다", () => {
  const rows = [lead({ 발굴일: "11/30/26", "최근 갱신일": "11/30/26" })];
  const { report } = buildIntakeBodies(table(rows), { file: "x", week: "2026-W49" });
  assert.equal(report.weekRows, 0);
  const impossible = buildIntakeBodies(table([lead({ 발굴일: "2026-11-31", "최근 갱신일": "2026-11-31" })]), { file: "x", week: "2026-W49" });
  assert.equal(impossible.bodies.length, 0);
  assert.equal(impossible.report.unreadableDates.length, 2);
  const undated = buildIntakeBodies(table([lead({ 발굴일: "", "최근 갱신일": "" }), lead({ "기관·기업명": "", 발굴일: "", "최근 갱신일": "" })]), { file: "x", week: "2026-W49" });
  assert.deepEqual(undated.report.unreadableDates, [{ row: 2, column: "발굴일", value: "" }]);
  assert.deepEqual(report.unreadableDates, [
    { row: 2, column: "발굴일", value: "11/30/26" },
    { row: 2, column: "최근 갱신일", value: "11/30/26" },
  ]);
});

test("xlsx: 닫는 태그 없는 빈 행이 다음 행 번호를 가져가지 않는다", () => {
  const z = zip([
    ["xl/workbook.xml", `<workbook><sheets><sheet name="Leads" r:id="rId1"/></sheets></workbook>`],
    ["xl/_rels/workbook.xml.rels", `<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`],
    [
      "xl/worksheets/sheet1.xml",
      `<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>기관·기업명</t></is></c></row><row r="2" ht="15"/><row r="3"><c r="A3" t="inlineStr"><is><t>가상시</t></is></c></row></sheetData></worksheet>`,
    ],
  ]);
  const t = readXlsx(z);
  assert.deepEqual(
    t.rows.map((r) => [r.rowNum, r.cells.join("|")]),
    [
      [1, "기관·기업명"],
      [2, ""],
      [3, "가상시"],
    ]
  );
});

test("1904 날짜 체계 통합 문서는 거절한다", () => {
  const z = zip([["xl/workbook.xml", `<workbook><workbookPr date1904="1"/><sheets/></workbook>`]]);
  assert.throws(() => readXlsx(z), /1904/);
});

test("꼭 있어야 할 머리글(기관명·발굴일·최근 갱신일)이 없으면 멈춘다", () => {
  for (const col of ["기관·기업명", "발굴일", "최근 갱신일"]) {
    const headers = SHEET_COLUMNS.filter((c) => c !== col);
    assert.throws(() => buildIntakeBodies(table([lead()], headers), { file: "x", week: "2026-W49" }), new RegExp(col));
  }
});

test("CLI: CSV 를 읽어 표준출력에 본문 한 줄, 표준오류에 보고, --out 은 파일로", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "lead-sheet-"));
  const csv = path.join(dir, "leads.csv");
  const q = (v) => `"${String(v).replace(/"/g, '""')}"`;
  const rows = [lead(), lead({ "기관·기업명": "" }), lead({ "기관·기업명": "지난주", 발굴일: "2026-11-23", "최근 갱신일": "" })];
  writeFileSync(csv, [SHEET_COLUMNS.map(q).join(","), ...rows.map((r) => SHEET_COLUMNS.map((c) => q(r[c])).join(","))].join("\r\n"));

  const run = (...args) => spawnSync(process.execPath, ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", SCRIPT, csv, ...args], { encoding: "utf8" });
  const r1 = run("--week", "2026-W49");
  assert.equal(r1.status, 0, r1.stderr);
  const lines = r1.stdout.trim().split("\n");
  assert.equal(lines.length, 1);
  const body = JSON.parse(lines[0]);
  assert.equal(body.sheet.file, "leads.csv");
  assertServerAccepts(body);
  const report = JSON.parse(r1.stderr);
  assert.equal(report.weekRows, 2);
  assert.equal(report.converted, 1);
  assert.equal(report.dropped.length, 1);

  assert.equal(run("--week", "2026-W49").stdout, r1.stdout);

  const out = path.join(dir, "body.json");
  const r2 = run("--date", "2026-11-30", "--out", out, "--report", path.join(dir, "rep.json"));
  assert.equal(r2.status, 0, r2.stderr);
  assert.equal(r2.stdout, "");
  assert.equal(readFileSync(out, "utf8"), r1.stdout);
  assert.ok(existsSync(path.join(dir, "rep.json")));

  // 이미 있는 출력 이름(지난 실행의 번호 붙은 본문 포함)이나 입력 파일로는 쓰지 않는다
  const before = readFileSync(out, "utf8");
  assert.equal(run("--week", "2026-W48", "--out", out).status, 1);
  assert.equal(readFileSync(out, "utf8"), before);
  writeFileSync(path.join(dir, "fresh-2.json"), "old");
  assert.equal(run("--week", "2026-W49", "--out", path.join(dir, "fresh.json")).status, 1);
  assert.equal(run("--week", "2026-W49", "--out", csv).status, 1);
  assert.equal(run("--week", "2026-W49", "--report", csv).status, 1);
  assert.equal(run("--week", "2026-W49", "--report", csv.replace("leads.csv", "LEADS.CSV")).status, 1);
  assert.equal(run("--week", "2026-W49", "--out", path.join(dir, "a.json"), "--report", path.join(dir, "A.json")).status, 1);
  assert.ok(!existsSync(path.join(dir, "a.json")));
  // 보고 폴더가 없으면 본문도 남기지 않는다
  assert.equal(run("--week", "2026-W49", "--out", path.join(dir, "b.json"), "--report", path.join(dir, "no", "r.json")).status, 1);
  assert.ok(!existsSync(path.join(dir, "b.json")));
  assert.ok(readFileSync(csv, "utf8").startsWith('"발굴일"'));

  // 못 읽는 날짜가 있으면 종료 코드 3 — 본문은 끝까지 나온다
  const csv2 = path.join(dir, "bad-date.csv");
  const rows2 = [...Array.from({ length: 60 }, (_, i) => lead({ "기관·기업명": `종이상회${i}` })), lead({ 발굴일: "11/30/26", "최근 갱신일": "11/30/26" })];
  writeFileSync(csv2, [SHEET_COLUMNS.map(q).join(","), ...rows2.map((r) => SHEET_COLUMNS.map((c) => q(r[c])).join(","))].join("\n"));
  const r3 = spawnSync(process.execPath, ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", SCRIPT, csv2, "--week", "2026-W49"], { encoding: "utf8" });
  assert.equal(r3.status, 3);
  assert.equal(JSON.parse(r3.stdout).sheet.rows.length, 60);

  assert.equal(run().status, 2);
  assert.equal(run("--week", "2026-W49", "--date", "2026-11-30").status, 2);
});
