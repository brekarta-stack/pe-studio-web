/**
 * 주간 리드 발굴 엑셀(드라이브 「페이퍼토이 리드 발굴」 paper_toy_leads_YYYY-MM-DD.xlsx) → 인테이크 리드.
 * 순수 함수 (DB·Next 의존 없음).
 *
 * 왜 서버가 엑셀 행을 직접 받는가:
 *  - 발굴은 Claude 클라우드 루틴이 돌린다(저장소 체크아웃이 없다). 루틴 지시문에 매핑 규칙을 적어 두면
 *    지시문을 고칠 때마다 조용히 어긋난다. 그래서 루틴은 시트의 행을 **머리글 그대로** 보내고,
 *    어떤 행이 "그 주" 것인지·어느 칸이 어느 필드인지는 여기서 정하고 테스트로 못 박는다.
 *  - 서버의 구글 연결은 drive.file 권한이라 루틴이 만든 파일을 읽을 수 없다 — 그래서 서버가 당겨 오지 않고 루틴이 민다.
 *
 * "그 주" 행 = 발굴일이 실행일인 행(신규) + 최근 갱신일이 실행일인 행(갱신 — 루틴이 기존 행에 새 신호를 덧붙인 것).
 * 엑셀의 신규+갱신 건수와 보드의 생성+합침 건수가 같아야 한다(작업 완료 기준).
 */

/** 루틴 지시문의 Leads 시트 컬럼(순서 고정) */
export const SHEET_COLUMNS = [
  "발굴일",
  "트랙",
  "기관·기업명",
  "카테고리",
  "추정 담당부서",
  "담당자(추정)",
  "연락처(전화)",
  "이메일",
  "제안 IP 아이디어",
  "신호 요약",
  "출처 URL",
  "컨택 경로",
  "점수",
  "다음 액션",
  "상태",
  "최근 갱신일",
] as const;

/** 한 번에 받는 행 상한 — 루틴은 회당 신규 20개까지라 넉넉하다. 인테이크 상한(200)보다 작게 */
export const MAX_SHEET_ROWS = 100;

/** 묶음 이름 — 활동 기록 본문 끝의 [papertoy-weekly:2026-11-30] 로 그 주 건수를 세고 재전송을 막는다 */
export function weeklyBatchId(runDate: string): string {
  return `papertoy-weekly:${runDate}`;
}

/** 묶음 이름 허용 모양 — 활동 기록을 LIKE 로 찾으므로 % _ [ ] 가 들어오면 안 된다 */
export const BATCH_PATTERN = /^[a-z0-9-]{1,40}:[0-9]{4}-[0-9]{2}-[0-9]{2}$/;

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** 셀 값 → 다듬은 문자열. 엑셀이 숫자·날짜로 줄 수 있어 문자열로 바꾼다 */
function cell(row: Record<string, unknown>, key: string): string {
  const v = row[key];
  if (v === null || v === undefined) return "";
  return String(v).trim();
}

/** "2026-11-30", "2026-11-30 00:00:00", "2026-11-30T00:00:00" → "2026-11-30". 못 읽으면 "" */
export function dateOnly(v: string): string {
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(v);
  return m && DATE_ONLY.test(m[1]) && !Number.isNaN(Date.parse(m[1])) ? m[1] : "";
}

/** 신호 요약은 갱신될 때마다 "; [YYYY-MM-DD] 새 신호" 가 붙는다 — 그 주 몫만 떼어 낸다 */
export function latestSignal(summary: string, runDate: string): string {
  const marker = `[${runDate}]`;
  const i = summary.lastIndexOf(marker);
  if (i < 0) return summary;
  return summary.slice(i + marker.length).trim() || summary;
}

/**
 * 그 실행일의 행인가 — 발굴일이 그날이면 신규, 아니면 최근 갱신일이 그날일 때 갱신, 둘 다 아니면 null.
 * 엑셀 → 본문 변환기(scripts/lead-sheet-to-intake.mjs)도 이 함수로 주 단위 행을 고른다.
 */
export function classifyRow(row: Record<string, unknown>, runDate: string): "new" | "updated" | null {
  if (dateOnly(cell(row, "발굴일")) === runDate) return "new";
  if (dateOnly(cell(row, "최근 갱신일")) === runDate) return "updated";
  return null;
}

export interface SheetInput {
  runDate: string;
  file?: string;
  rows: unknown[];
}

export interface SheetConversion {
  runDate: string;
  batch: string;
  /** 인테이크 validateLead 에 그대로 넣을 원시 리드 */
  leads: Record<string, unknown>[];
  newRows: number;
  updatedRows: number;
  /** 그 주 행이 아니라서 뺀 행 수 — 루틴이 시트 전체를 보내도 안전하게 */
  ignoredRows: number;
  errors: string[];
}

export function sheetToLeads(
  input: unknown
): { ok: true; value: SheetConversion } | { ok: false; error: string } {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, error: "sheet 는 객체여야 합니다." };
  }
  const s = input as Record<string, unknown>;
  const runDate = typeof s.runDate === "string" ? dateOnly(s.runDate.trim()) : "";
  if (!runDate) return { ok: false, error: "sheet.runDate 는 YYYY-MM-DD 날짜여야 합니다." };
  if (!Array.isArray(s.rows)) return { ok: false, error: "sheet.rows 배열이 필요합니다." };
  if (s.rows.length > MAX_SHEET_ROWS) {
    return { ok: false, error: `sheet.rows 는 ${MAX_SHEET_ROWS}행까지 받습니다. 그 주 행만 보내 주세요.` };
  }
  const file = typeof s.file === "string" ? s.file.trim().slice(0, 200) : "";
  const batch = weeklyBatchId(runDate);

  const leads: Record<string, unknown>[] = [];
  const errors: string[] = [];
  let newRows = 0;
  let updatedRows = 0;
  let ignoredRows = 0;

  s.rows.forEach((raw, i) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      errors.push(`#${i}: 행은 머리글을 키로 한 객체여야 합니다.`);
      return;
    }
    const r = raw as Record<string, unknown>;
    const org = cell(r, "기관·기업명");
    const kind = classifyRow(r, runDate);
    if (!kind) {
      ignoredRows++;
      return;
    }
    if (!org) {
      errors.push(`#${i}: 기관·기업명이 비어 있습니다.`);
      return;
    }
    const isUpdated = kind === "updated";
    if (!isUpdated) newRows++;
    else updatedRows++;

    const track = cell(r, "트랙");
    const summary = cell(r, "신호 요약");
    const scoreText = cell(r, "점수");
    const lead: Record<string, unknown> = {
      org,
      stage: "sourced",
      createdAt: runDate,
      batch,
      segment: cell(r, "카테고리") || (track === "brand" ? "기업" : track === "institution" ? "기관" : ""),
      contactName: cell(r, "담당자(추정)"),
      phone: cell(r, "연락처(전화)"),
      contactEmail: cell(r, "이메일"),
      subject: cell(r, "제안 IP 아이디어"),
      signal: isUpdated ? latestSignal(summary, runDate) : summary,
      sourceUrl: cell(r, "출처 URL"),
      nextAction: cell(r, "다음 액션"),
      sourceFile: file,
    };
    if (scoreText) lead.score = Number(scoreText);
    // 빈 칸은 키째 뺀다 — 인테이크가 "" 를 값으로 저장하지 않게
    for (const k of Object.keys(lead)) if (lead[k] === "") delete lead[k];
    leads.push(lead);
  });

  return { ok: true, value: { runDate, batch, leads, newRows, updatedRows, ignoredRows, errors } };
}
