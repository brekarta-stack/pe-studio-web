#!/usr/bin/env node
/**
 * 주간 리드 발굴 엑셀 → 인테이크 요청 본문 (Node >= 22.18 — .ts 를 옵션 없이 읽는 판, 의존성 없음, 네트워크 호출 없음)
 *
 *   node scripts/lead-sheet-to-intake.mjs <paper_toy_leads_YYYY-MM-DD.xlsx | leads.csv> \
 *       (--week 2026-W49 | --date 2026-11-30) [--out body.json] [--report report.json]
 *
 * 표준출력: 한 줄에 요청 본문 하나 — `{"sheet":{"runDate","file","rows":[…]}}`.
 *   보통 한 줄이다. 그 주에 실행일이 둘이거나(재실행) 100행을 넘으면 여러 줄이 되고, 줄마다 그대로 한 번씩 POST 한다.
 *   --out 을 주면 파일에 쓴다(여러 개면 body.json, body-2.json …).
 * 표준오류: 검사 보고(JSON) — 시트 행 수, 그 주 행 수, 변환 건수, 버린 행과 사유, 기관 수. --report 로 파일에도 쓴다.
 *
 * 왜 `leads` 가 아니라 `sheet` 로 내보내나: 칸 매핑과 "그 주 행" 판정은 서버(src/lib/papertoy-leads.ts)가 정본이다.
 * 여기서 매핑을 또 만들면 둘이 조용히 어긋난다. 이 스크립트는 파일을 읽고, 그 주 행만 고르고,
 * 서버와 같은 코드(sheetToLeads → validateLead → planIntake)로 미리 돌려 통과한 행만 본문에 담는다.
 *
 * 같은 기관 여러 행은 합치지 않는다 — 서버가 같은 묶음 안에서 첫 행은 create, 다음 행은 merge 로 붙이고,
 * 엑셀 한 행 = 활동 기록 한 줄이어야 GET ?batch= 의 records 와 건수 대조가 맞는다.
 * 행마다 출처 키(rowKey)는 보고에만 싣는다 — sheet.rows 에는 그 값을 받을 칸이 없다(모르는 키는 서버가 무시).
 *
 * 운영 입구를 부르지 않는다. 보내는 일은 사람 확인 뒤 scripts/import-outreach.mjs 처럼 따로 한다.
 */
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { inflateRawSync } from "node:zlib";
import { createHash } from "node:crypto";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { sheetToLeads, classifyRow, dateOnly, SHEET_COLUMNS, MAX_SHEET_ROWS } from "../src/lib/papertoy-leads.ts";
import { validateLead, planIntake } from "../src/lib/outreach-intake.ts";

const LEADS_SHEET = "Leads";
const ORG_COL = "기관·기업명";
const FOUND_COL = "발굴일";
const SIGNAL_COL = "신호 요약";
const SOURCE_COL = "출처 URL";
const DATE_COLS = [FOUND_COL, "최근 갱신일"];

/* ── 파일 읽기 ─────────────────────────────────────────────── */

/** xlsx(zip) 안의 파일들 — 중앙 디렉터리만 믿는다(로컬 헤더의 크기 칸은 0 일 수 있다) */
function unzip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("xlsx(zip) 형식이 아닙니다.");
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const files = new Map();
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error("zip 중앙 디렉터리가 깨졌습니다.");
    const method = buf.readUInt16LE(p + 10);
    const size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nameLen);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    if (method !== 0 && method !== 8) throw new Error(`지원하지 않는 압축 방식(${method}): ${name}`);
    files.set(name, { method, raw: buf.subarray(start, start + size) });
    p += 46 + nameLen + extraLen + commentLen;
  }
  // 필요한 파일만 그때 푼다(스타일·테마 등은 읽지 않는다)
  return (name) => {
    const f = files.get(name);
    if (!f) return undefined;
    return (f.method === 8 ? inflateRawSync(f.raw) : f.raw).toString("utf8");
  };
}

function xmlText(s) {
  return s
    .replace(/_x([0-9A-Fa-f]{4})_/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&#x([0-9A-Fa-f]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

/** <si>·<is> 안의 모든 <t> 를 잇는다(서식이 섞인 글은 <r><t> 여러 개) */
function joinT(xml) {
  return [...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => xmlText(m[1])).join("");
}

const ATTR_RE = new Map();
function attr(tag, name) {
  if (!ATTR_RE.has(name)) ATTR_RE.set(name, new RegExp(`\\s${name}="([^"]*)"`));
  return ATTR_RE.get(name).exec(tag)?.[1];
}

function colIndex(ref) {
  const letters = /^[A-Z]+/.exec(ref)?.[0] ?? "";
  let n = 0;
  for (const c of letters) n = n * 26 + (c.charCodeAt(0) - 64);
  return n - 1;
}

/** xlsx 의 한 시트 → 2차원 문자열 배열(행 번호 포함). 시트 이름이 없으면 「기관·기업명」 머리글이 있는 첫 시트 */
export function readXlsx(buf, sheetName = LEADS_SHEET) {
  const get = unzip(buf);
  const workbook = get("xl/workbook.xml") ?? "";
  // 1904 날짜 체계면 날짜 일련번호가 1462일 어긋난다 — 조용히 다른 주를 고르지 않게 거절한다
  if (/<workbookPr\b[^>]*\sdate1904="(?:1|true)"/.test(workbook)) {
    throw new Error("1904 날짜 체계 통합 문서는 지원하지 않습니다. CSV 로 내보내 주세요.");
  }
  const rels = get("xl/_rels/workbook.xml.rels") ?? "";
  const shared = [...(get("xl/sharedStrings.xml") ?? "").matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => joinT(m[1]));

  const target = new Map(
    [...rels.matchAll(/<Relationship\b[^>]*>/g)].map((m) => [attr(m[0], "Id"), attr(m[0], "Target") ?? ""])
  );
  const sheets = [...workbook.matchAll(/<sheet\b[^>]*>/g)].map((m) => {
    const t = target.get(attr(m[0], "r:id")) ?? "";
    const file = t.startsWith("/") ? t.slice(1) : `xl/${t}`;
    return { name: xmlText(attr(m[0], "name") ?? ""), file };
  });

  const parse = (file) => {
    const xml = get(file) ?? "";
    const out = [];
    for (const rm of xml.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
      const rowNum = Number(attr(rm[1], "r")) || out.length + 1;
      const cells = [];
      for (const cm of (rm[2] ?? "").matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const type = attr(cm[1], "t");
        const body = cm[2] ?? "";
        const v = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
        let value = "";
        if (type === "s") value = shared[Number(v)] ?? "";
        else if (type === "inlineStr") value = joinT(body);
        else if (v !== undefined) value = xmlText(v);
        const ref = attr(cm[1], "r");
        cells[ref ? colIndex(ref) : cells.length] = value;
      }
      out.push({ rowNum, cells: Array.from(cells, (c) => c ?? "") });
    }
    return out;
  };

  const named = sheets.find((s) => s.name === sheetName);
  if (named) return { sheet: named.name, rows: parse(named.file) };
  for (const s of sheets) {
    const rows = parse(s.file);
    if (rows[0]?.cells.includes(ORG_COL)) return { sheet: s.name, rows };
  }
  throw new Error(`「${sheetName}」 시트도, 「${ORG_COL}」 머리글이 있는 시트도 없습니다.`);
}

/** RFC 4180 CSV → 2차원 배열(행 번호 포함). 따옴표 안의 쉼표·줄바꿈, BOM, CRLF 를 다룬다 */
export function readCsv(text) {
  const src = text.replace(/^﻿/, "");
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  let line = 1;
  let rowStart = 1;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else {
        if (c === "\n") line++;
        field += c;
      }
    } else if (c === '"' && field === "") quoted = true;
    else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(field);
      rows.push({ rowNum: rowStart, cells: row });
      row = [];
      field = "";
      rowStart = ++line;
    } else field += c;
  }
  if (quoted) throw new Error(`CSV ${rowStart}행에서 연 따옴표가 파일 끝까지 닫히지 않았습니다.`);
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push({ rowNum: rowStart, cells: row });
  }
  return { sheet: "csv", rows: rows.filter((r) => r.cells.some((c) => c.trim() !== "")) };
}

/* ── 그 주 고르기 ──────────────────────────────────────────── */

/** 엑셀 날짜 일련번호(45000 대)도 읽는 서버 dateOnly. 못 읽으면 "" */
export function toDateOnly(v) {
  const s = String(v ?? "").trim();
  if (/^\d{5}(\.\d+)?$/.test(s)) {
    const n = Math.floor(Number(s));
    if (n > 20000 && n < 80000) return new Date(Date.UTC(1899, 11, 30) + n * 86400000).toISOString().slice(0, 10);
  }
  const d = dateOnly(s);
  // 달력에 없는 날(11월 31일)은 서버가 다음 달로 넘겨 묶음 날짜와 기록 날짜가 어긋난다 — 못 읽는 날짜로 본다
  return d && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d ? d : "";
}

/** "2026-W49" → 그 ISO 주의 월요일~일요일 날짜("YYYY-MM-DD") */
export function isoWeekRange(week) {
  const m = /^(\d{4})-W(\d{2})$/.exec(week ?? "");
  if (!m) throw new Error(`--week 는 YYYY-Www 모양이어야 합니다: ${week}`);
  const year = Number(m[1]);
  const w = Number(m[2]);
  const jan4 = Date.UTC(year, 0, 4);
  const monday1 = jan4 - ((new Date(jan4).getUTCDay() + 6) % 7) * 86400000;
  const start = monday1 + (w - 1) * 7 * 86400000;
  // 12월 28일이 든 주가 그 해의 마지막 ISO 주다
  const weeksInYear = Math.floor((Date.UTC(year, 11, 28) - monday1) / (7 * 86400000)) + 1;
  if (w < 1 || w > weeksInYear) throw new Error(`${year}년에는 ${week} 가 없습니다.`);
  const day = (t) => new Date(t).toISOString().slice(0, 10);
  return { from: day(start), to: day(start + 6 * 86400000) };
}

/* ── 변환 ──────────────────────────────────────────────────── */

function rowKey(sheet, cells) {
  return createHash("sha256").update(`${sheet}\u0000${cells.join("\u0001")}`).digest("hex").slice(0, 12);
}

/**
 * 표 → 요청 본문들 + 보고. 순수 함수 — 같은 입력이면 같은 출력.
 * opts: { file, week } 또는 { file, date }
 */
export function buildIntakeBodies(table, opts) {
  const [head, ...data] = table.rows;
  if (!head) throw new Error("시트가 비어 있습니다.");
  const headers = head.cells.map((h) => String(h).trim());
  const missing = SHEET_COLUMNS.filter((c) => !headers.includes(c));
  if ([ORG_COL, ...DATE_COLS].some((c) => missing.includes(c))) {
    throw new Error(`머리글에 꼭 있어야 할 칸이 없습니다: ${missing.join(", ")}`);
  }
  const cols = SHEET_COLUMNS.map((c) => [c, headers.indexOf(c)]).filter(([, i]) => i >= 0);

  let from;
  let to;
  if (opts.date) {
    from = to = toDateOnly(opts.date);
    if (!from) throw new Error(`--date 는 YYYY-MM-DD 날짜여야 합니다: ${opts.date}`);
  } else ({ from, to } = isoWeekRange(opts.week));
  const inRange = (d) => d !== "" && d >= from && d <= to;

  /* 행 → 머리글 객체. 날짜 칸은 YYYY-MM-DD 로 맞추고, 나머지는 셀 문자열 그대로(서버가 다듬는다).
     실행일 후보는 범위 안의 발굴일·최근 갱신일이고, 그 주 행인지는 서버 classifyRow 가 정한다 */
  const byRunDate = new Map();
  const unreadableDates = [];
  for (const { rowNum, cells } of data) {
    const obj = {};
    const dates = [];
    for (const [col, i] of cols) {
      const v = String(cells[i] ?? "");
      if (!DATE_COLS.includes(col)) obj[col] = v;
      else {
        const d = toDateOnly(v);
        obj[col] = d || v.trim();
        if (d) dates.push(d);
        // 못 읽는 날짜는 그 주 판정에서 조용히 빠진다 — 「정말 0건」과 구분되게 보고한다
        if (v.trim() && !toDateOnly(v)) unreadableDates.push({ row: rowNum, column: col, value: v.trim().slice(0, 40) });
      }
    }
    // 같은 주 월요일 발굴·수요일 갱신이면 두 실행일 모두에 넣는다 — 실행일마다 활동 기록 한 줄
    // 기관명은 있는데 날짜가 하나도 없으면 어느 주에도 안 잡힌다 — 「정말 0건」과 구분되게 보고한다
    if (dates.length === 0 && obj[ORG_COL]?.trim() && !unreadableDates.some((u) => u.row === rowNum)) {
      unreadableDates.push({ row: rowNum, column: FOUND_COL, value: "" });
    }
    // 실행일 후보는 읽힌 날짜만 — 못 읽은 원문(11월 31일 등)이 묶음 날짜가 되지 않게
    for (const runDate of new Set(dates)) {
      if (!inRange(runDate) || !classifyRow(obj, runDate)) continue;
      if (!byRunDate.has(runDate)) byRunDate.set(runDate, []);
      byRunDate.get(runDate).push({ rowNum, cells, obj: signalAsOf(obj, runDate) });
    }
  }

  const runDates = [...byRunDate.keys()].sort();
  const dropped = [];
  const bodies = [];
  const orgs = new Set();
  let weekRows = 0;
  for (const runDate of runDates) {
    const rows = byRunDate.get(runDate);
    weekRows += rows.length;
    const ok = [];
    for (const r of rows) {
      const c = checkRow(r.obj, runDate);
      if (c.orgKey) ok.push({ ...r, orgKey: c.orgKey });
      else dropped.push({ row: r.rowNum, runDate, rowKey: rowKey(table.sheet, r.cells), org: r.obj[ORG_COL]?.trim() ?? "", reason: c.reason });
    }
    const groups = Map.groupBy(ok, (r) => r.orgKey);
    for (const k of groups.keys()) orgs.add(k);
    for (const chunk of chunkGroups(groups, MAX_SHEET_ROWS, runDate)) {
      bodies.push({ sheet: { runDate, file: opts.file, rows: chunk.map((r) => r.obj) } });
    }
  }

  return {
    bodies,
    report: {
      file: opts.file,
      sheet: table.sheet,
      range: { from, to },
      runDates,
      sheetRows: data.length,
      weekRows,
      converted: weekRows - dropped.length,
      dropped,
      unreadableDates,
      orgs: orgs.size,
      bodies: bodies.length,
      missingColumns: missing,
    },
  };
}

/**
 * 신호 요약은 갱신마다 "; [YYYY-MM-DD] 새 신호" 가 붙는다. 실행일 뒤에 붙은 신호는 그 실행일 기록에 넣지 않는다
 * — 월요일 발굴 기록에 수요일 신호가 미리 섞이지 않게(서버는 갱신 행에서 [실행일] 뒤만 떼어 쓴다).
 */
export function signalAsOf(obj, runDate) {
  const summary = obj[SIGNAL_COL];
  if (!summary) return obj;
  // 갱신 구분자는 "; [날짜]" 뿐이다 — 본문 속 [행사 날짜] 는 건드리지 않는다
  const later = [...summary.matchAll(/;\s*\[(\d{4}-\d{2}-\d{2})\]/g)].find((m) => m[1] > runDate);
  if (!later) return obj;
  // 그날의 출처 URL 은 알 수 없다(갱신 때 덮였을 수 있다) — 다른 날 출처가 붙지 않게 뺀다
  const { [SOURCE_COL]: _dropped, ...rest } = obj;
  return { ...rest, [SIGNAL_COL]: summary.slice(0, later.index).replace(/[\s;]+$/, "") };
}

/** 서버가 그 행을 받아 리드로 만들 수 있는지 — 같은 코드로 돌린다. 통과면 서버가 쓸 기관 키, 아니면 사유 */
function checkRow(obj, runDate) {
  const conv = sheetToLeads({ runDate, rows: [obj] });
  if (!conv.ok) return { reason: conv.error };
  const s = conv.value;
  if (s.errors.length > 0) return { reason: s.errors[0].replace(/^#\d+: /, "") };
  const v = validateLead(s.leads[0]);
  if (!v.ok) return { reason: v.error };
  const plan = planIntake([v.lead], [])[0];
  if (plan.kind === "skip") return { reason: "기관명을 정규화할 수 없음" };
  return { orgKey: plan.orgKey };
}

/** 기관 묶음을 100행씩 담되 한 기관은 한 본문에 둔다 — 다른 요청에 갈라지면 뒤 요청의 행이 「이미 들어감」으로 빠진다 */
function chunkGroups(groups, max, runDate) {
  const chunks = [];
  let cur = [];
  for (const [key, g] of groups) {
    if (g.length > max) throw new Error(`${runDate} 에 한 기관(${key}) 행이 ${g.length}개라 한 요청 상한 ${max}행을 넘습니다.`);
    if (cur.length > 0 && cur.length + g.length > max) {
      chunks.push(cur);
      cur = [];
    }
    cur.push(...g);
  }
  if (cur.length > 0) chunks.push(cur);
  // 원래 행 순서를 지킨다(서버는 같은 날짜면 입력 순서로 처리)
  return chunks.map((c) => c.sort((a, b) => a.rowNum - b.rowNum));
}

export function readTable(file) {
  const buf = readFileSync(file);
  return /\.csv$/i.test(file) ? readCsv(buf.toString("utf8")) : readXlsx(buf);
}

/* ── CLI ───────────────────────────────────────────────────── */

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function usage(msg) {
  if (msg) console.error(`오류: ${msg}\n`);
  console.error(
    "사용법: node scripts/lead-sheet-to-intake.mjs <엑셀.xlsx|시트.csv> (--week 2026-W49 | --date 2026-11-30) [--out body.json] [--report report.json]"
  );
  process.exit(2);
}

function main(argv) {
  const o = { input: "", week: "", date: "", out: "", report: "" };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--week" || a === "--date" || a === "--out" || a === "--report") o[a.slice(2)] = argv[++i] ?? usage(`${a} 값이 없습니다`);
    else if (a === "-h" || a === "--help") usage();
    else if (a.startsWith("--")) usage(`모르는 옵션 ${a}`);
    else if (!o.input) o.input = a;
    else usage(`입력 파일은 하나만: ${a}`);
  }
  if (!o.input) usage("입력 파일이 없습니다");
  if (!!o.week === !!o.date) usage("--week 와 --date 중 하나만 주세요");

  let result;
  try {
    result = buildIntakeBodies(readTable(o.input), { file: path.basename(o.input), week: o.week, date: o.date });
  } catch (e) {
    console.error(`오류: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
  const { bodies, report } = result;
  const lines = bodies.map((b) => JSON.stringify(b));
  const rep = JSON.stringify(report, null, 2);

  /* 쓰기 전에 모든 출력 경로를 검사한다 — 원본을 덮거나, 지난 실행의 본문(번호 붙은 것 포함)이 이번 결과처럼 남지 않게
     새 이름만 받는다. 맥은 대소문자를 가리지 않으므로 존재 여부와 이름 비교 모두 대소문자 무시로 한다 */
  let targets = [];
  if (o.out) {
    const ext = path.extname(o.out);
    const base = o.out.slice(0, o.out.length - ext.length);
    targets = lines.map((_, i) => (i === 0 ? o.out : `${base}-${i + 1}${ext}`));
    const dir = path.dirname(path.resolve(o.out));
    const stale = new RegExp(`^${escapeRe(path.basename(base))}(-\\d+)?${escapeRe(ext)}$`, "i");
    const taken = existsSync(dir) ? readdirSync(dir).filter((f) => stale.test(f)) : [];
    if (taken.length > 0) fail(`출력 파일 이름이 이미 쓰였습니다: ${taken.join(", ")} — 새 이름을 주세요.`);
  }
  const outputs = [...targets, ...(o.report ? [o.report] : [])];
  const key = (f) => path.resolve(f).toLowerCase();
  const keys = outputs.map(key);
  if (new Set(keys).size !== keys.length || keys.includes(key(o.input))) fail("출력·보고 파일이 입력 파일이나 서로와 겹칩니다.");
  const exists = outputs.filter((f) => existsSync(f));
  if (exists.length > 0) fail(`이미 있는 파일에는 쓰지 않습니다: ${exists.join(", ")}`);
  const noDir = outputs.filter((f) => !existsSync(path.dirname(path.resolve(f))));
  if (noDir.length > 0) fail(`출력 폴더가 없습니다: ${noDir.join(", ")}`);

  // wx — 검사와 쓰기 사이에 생긴 파일도 덮지 않는다. 쓰다 실패하면 이번에 만든 파일만 지운다
  const files = [...lines.map((l, i) => [targets[i], `${l}\n`]).filter(() => o.out), ...(o.report ? [[o.report, `${rep}\n`]] : [])];
  const made = [];
  try {
    for (const [f, text] of files) {
      try {
        writeFileSync(f, text, { flag: "wx" });
      } catch (e) {
        // 이미 있던 파일(EEXIST)은 남의 것이라 지우지 않는다. 그 밖의 실패는 잘린 채 남았을 수 있으니 지운다
        if (e?.code !== "EEXIST") made.push(f);
        throw e;
      }
      made.push(f);
    }
  } catch (e) {
    for (const f of made) rmSync(f, { force: true });
    fail(`파일을 쓰지 못했습니다: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (!o.out && lines.length > 0) process.stdout.write(`${lines.join("\n")}\n`);
  console.error(rep);
  // exit() 는 파이프로 나가는 중인 본문을 자를 수 있다 — 종료 코드만 정한다
  if (report.unreadableDates.length > 0) process.exitCode = 3;
}

function fail(msg) {
  console.error(`오류: ${msg}`);
  process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2));
