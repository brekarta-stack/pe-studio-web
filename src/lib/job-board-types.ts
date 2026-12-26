/**
 * 작업 공고(선착순 배정) 타입·순수 로직 — 클라이언트/서버 공용.
 * (DB 접근은 server-only 인 src/lib/job-board.ts, 설계는 docs/job-board-plan.md)
 *
 * 공고 = "이 문의를 이 작업비·마감일로 맡을 사람" 을 작업자 전원에게 여는 것.
 * 가져가는 순간 assignments 에 수락 완료 배정이 생기고, 공고는 다른 작업자에게서 사라진다.
 *
 * 이 파일은 node --test 가 그대로 불러온다 — 런타임 import 는 똑같이 순수한 .ts 파일만 둔다.
 */

import {
  ASSIGNMENT_STATUS_LABELS,
  balanceOf,
  isAssignmentStatus,
  vatOf,
  type Assignment,
  type FeeTaxMode,
} from "./assignment-types.ts";
import { PRODUCT_LABELS } from "./quote-labels.ts";

/* ── 상태 ───────────────────────────────────────────────────── */

export const JOB_STATUSES = ["draft", "open", "claimed"] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

export const JOB_STATUS_LABELS: Record<JobStatus, string> = {
  draft:   "미공고",
  open:    "공고 중",
  claimed: "배정됨",
};

export const JOB_STATUS_COLORS: Record<JobStatus, string> = {
  draft:   "bg-slate-100 text-slate-500 border-slate-200",
  open:    "bg-amber-50 text-amber-700 border-amber-200",
  claimed: "bg-emerald-50 text-emerald-700 border-emerald-200",
};

export function isJobStatus(v: unknown): v is JobStatus {
  return typeof v === "string" && (JOB_STATUSES as readonly string[]).includes(v);
}

export interface JobPosting {
  id: string;
  quoteId: string;
  status: JobStatus;
  /** 견적가(고객 청구, 공급가액) — **작업자 화면으로 절대 넘기지 않는다** */
  clientAmount: number | null;
  /** 작업자에게 보이는 작업비 (세전) */
  artistFee: number | null;
  /** 마감일 YYYY-MM-DD */
  dueDate: string | null;
  /** 작업자 전달 메모 */
  memo: string;
  openedAt: string | null;
  /** 가져간 작업자 (artists.id) */
  claimedBy: string | null;
  claimedAt: string | null;
  assignmentId: string | null;
  calendarEventId: string | null;
  calendarError: string | null;
  alert50At: string | null;
  alert25At: string | null;
  alert10At: string | null;
  createdAt: string;
  updatedAt: string;
}

/* ── 작업자 명단 ─────────────────────────────────────────────
 * 알림 메일 주소와, 관리자 계정이 가져갈 때 누구로 칠지를 정한다.
 * 명단에 없는 작업자도 승인된 포털 계정이 있으면 공고를 보고 가져갈 수 있다(알림은 계정 이메일). */

export interface WorkerEntry {
  artistId: string;
  name: string;
  /** 알림 메일 */
  email: string;
  /** 관리자 로그인으로 가져가는 사람 — 포털이 아니라 /admin/jobs 에서 가져간다 */
  admin?: boolean;
}

/**
 * 운영자 구글 계정 — 구글 연결(드라이브·캘린더)과 운영자 알림 메일을 받는 계정.
 * 관리자 로그인 허용은 이 상수가 아니라 환경변수 ADMIN_EMAIL 이 정한다 — 계정을 바꾸면 거기에도 넣어야 한다.
 * 2026-12-07 ask@papercraft.kr 에서 papercraft@stage.ai.kr 로 옮겼다(cc 할 일 「PE 계정 변경」).
 * 고객에게 보이는 대표 주소(site.ts COMPANY.email · 견적서 담당자 · 발신 주소)는 이것과 별개 상수다 —
 * 2026-12-18 papercraft.kr 구글 조직 해지 결정으로 그쪽도 같은 papercraft@stage.ai.kr 로 바꿨다.
 */
export const OPERATOR_ACCOUNT = "papercraft@stage.ai.kr";

/* id 는 운영 DB artists 표의 값이다 — SEED_ARTISTS(artists.ts)의 id 와 다를 수 있다.
   오세기는 DB 에서 artist-mru5nxr5 (시드의 artist-04 는 DB 에 없다, 2026-11-27 확인) */
export const WORKER_ROSTER: readonly WorkerEntry[] = [
  { artistId: "artist-mru5nxr5", name: "오세기", email: OPERATOR_ACCOUNT, admin: true },
  { artistId: "artist-01", name: "김철호", email: "finalpaper@naver.com" },
  { artistId: "artist-03", name: "박형미", email: "dinonabi@naver.com" },
];

/** 관리자 계정이 "내가 가져가기"를 누르면 이 작업자로 배정된다 */
export const ADMIN_WORKER: WorkerEntry = WORKER_ROSTER.find((w) => w.admin)!;

/** 캘린더 일정을 기록할 계정 — 연결된 구글 계정이 이것과 다르면 관리자 화면에 경고 */
export const CALENDAR_ACCOUNT = OPERATOR_ACCOUNT;

/** 작업자 표시 이름 — 명단 이름이 우선, 없으면 artists 표 이름, 그것도 없으면 fallback(기본은 id). 화면·메일·슬랙 공통 */
export function workerName(artistId: string, names?: ReadonlyMap<string, string>, fallback: string = artistId): string {
  return WORKER_ROSTER.find((w) => w.artistId === artistId)?.name ?? names?.get(artistId) ?? fallback;
}

/** 작업자 알림 메일 — 명단이 우선, 없으면 포털 계정 이메일 */
export function workerEmail(artistId: string, accountEmail?: string | null): string | null {
  const entry = WORKER_ROSTER.find((w) => w.artistId === artistId);
  return entry?.email ?? (accountEmail?.trim() || null);
}

/**
 * 명단 이메일 → 그 작업자. 포털 계정 이메일과 알림 메일이 다른 작업자(김철호: 계정 gmail, 알림 naver)도
 * 알림 받는 주소로 로그인 링크를 받을 수 있게 한다. 관리자(오세기)는 구글로만 들어오므로 뺀다.
 */
export function rosterWorkerByEmail(email: string | null | undefined): WorkerEntry | null {
  const e = (email ?? "").trim().toLowerCase();
  if (!e) return null;
  return WORKER_ROSTER.find((w) => !w.admin && w.email.toLowerCase() === e) ?? null;
}

/* ── 공고 알림 — 제품별 담당 작업자 ──────────────────────────
 * 운영자가 작업비·마감일을 넣어 공고를 올릴 때 나가는 "새 공고" 메일의 받는 사람.
 * 여기 적힌 제품이면 담당 작업자에게만, 아니면 작업자 전원에게 보낸다(2026-12-07 운영자 결정:
 * 팝업북 → 박형미에게만). 포털 노출·가져가기는 제품과 상관없이 모든 작업자에게 그대로 열려 있다.
 * 키는 quotes.product 값(src/app/api/quote/route.ts 의 product enum). */

export const POSTING_ALERT_ROUTES: Readonly<Record<string, readonly string[]>> = {
  popup: ["artist-03"], // 박형미
};

/** 이 제품 공고를 따로 알릴 담당 작업자. 비었으면 전원에게 알린다 */
export function postingAlertArtistIds(product: string | null | undefined): readonly string[] {
  return POSTING_ALERT_ROUTES[product ?? ""] ?? [];
}

/** 담당 작업자 이름 — 명단 이름이 우선, 없으면 artists 표 이름, 그것도 없으면 id */
export function postingAlertNames(product: string | null | undefined, names?: ReadonlyMap<string, string>): string[] {
  return postingAlertArtistIds(product).map((id) => workerName(id, names));
}

/**
 * 새 공고 메일 받는 사람. 담당이 있는 제품이면 그 사람(들)만, 아니면 명단 + 승인된 포털 계정 전원.
 * accounts 는 승인된 포털 계정의 artistId → 이메일. missing 은 담당인데 메일 주소가 없는 작업자.
 */
export function postingRecipients(
  product: string | null | undefined,
  accounts: ReadonlyMap<string, string>,
): { to: string[]; missing: string[] } {
  const to = new Set<string>();
  const missing: string[] = [];
  const owners = postingAlertArtistIds(product);
  if (owners.length > 0) {
    for (const id of owners) {
      const e = workerEmail(id, accounts.get(id));
      if (e) to.add(e.toLowerCase());
      else missing.push(id);
    }
  } else {
    for (const w of WORKER_ROSTER) to.add(w.email.toLowerCase());
    for (const [id, email] of accounts) {
      const e = workerEmail(id, email);
      if (e) to.add(e.toLowerCase());
    }
  }
  return { to: [...to], missing };
}

/* ── 공고 입력 검증 ─────────────────────────────────────────── */

export const MAX_AMOUNT = 10_000_000_000; // 100억 — 오타(0 하나 더) 방지용 상한
export const MAX_MEMO = 2000;

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

export function isIsoDate(v: unknown): v is string {
  if (typeof v !== "string" || !DATE_ONLY.test(v)) return false;
  const [y, m, d] = v.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/** "1,200,000" / "120만" 같은 입력 → 정수 원. 비었으면 null, 못 읽으면 NaN */
export function parseWon(raw: unknown): number | null {
  if (raw == null) return null;
  if (typeof raw === "number") return Number.isFinite(raw) ? Math.round(raw) : NaN;
  const s = String(raw).replace(/[\s,원₩]/g, "");
  if (!s) return null;
  const man = /^(\d+(?:\.\d+)?)만$/.exec(s);
  if (man) return Math.round(Number(man[1]) * 10_000);
  if (!/^\d+$/.test(s)) return NaN;
  return Number(s);
}

export interface PostingDraft {
  clientAmount: number | null;
  artistFee: number | null;
  dueDate: string | null;
  memo: string;
}

/**
 * 공고 입력 검증. open=true 면 공고로 올릴 수 있는지까지 본다(작업비·마감일 필수, 마감일은 오늘 이후).
 * todayKst 는 한국 달력의 오늘(YYYY-MM-DD) — 서버가 UTC 라 호출부가 넘긴다.
 */
export function validatePosting(
  input: { clientAmount: unknown; artistFee: unknown; dueDate: unknown; memo: unknown },
  opts: { open: boolean; todayKst: string },
): { ok: true; value: PostingDraft } | { ok: false; error: string } {
  const clientAmount = parseWon(input.clientAmount);
  const artistFee = parseWon(input.artistFee);
  if (Number.isNaN(clientAmount)) return { ok: false, error: "견적가는 숫자로 적어 주세요." };
  if (Number.isNaN(artistFee)) return { ok: false, error: "작업비는 숫자로 적어 주세요." };
  for (const [name, v] of [["견적가", clientAmount], ["작업비", artistFee]] as const) {
    if (v != null && (v < 0 || v > MAX_AMOUNT)) return { ok: false, error: `${name}가 범위를 벗어났습니다.` };
  }

  const dueRaw = typeof input.dueDate === "string" ? input.dueDate.trim() : "";
  const dueDate = dueRaw || null;
  if (dueDate && !isIsoDate(dueDate)) return { ok: false, error: "마감일 형식이 올바르지 않습니다." };

  const memo = (typeof input.memo === "string" ? input.memo : "").trim();
  if (memo.length > MAX_MEMO) return { ok: false, error: `전달 메모는 ${MAX_MEMO}자까지입니다.` };

  if (opts.open) {
    if (artistFee == null || artistFee <= 0) return { ok: false, error: "작업비를 적어야 공고를 올릴 수 있습니다." };
    if (!dueDate) return { ok: false, error: "마감일을 정해야 공고를 올릴 수 있습니다." };
    if (dueDate < opts.todayKst) return { ok: false, error: "마감일이 이미 지났습니다." };
  }

  return { ok: true, value: { clientAmount, artistFee, dueDate, memo } };
}

/* ── 마감 시각과 알림 단계 ───────────────────────────────────
 * 마감 시각 = 마감일 23:59:59 KST. 가져간 시각부터 마감까지를 100% 로 보고
 * 50%·25%·10% 가 남은 시점에 한 번씩 메일을 보낸다. */

export const ALERT_STAGES = [50, 25, 10] as const;
export type AlertStage = (typeof ALERT_STAGES)[number];

/** 마감일(YYYY-MM-DD) → 그날 23:59:59 KST 의 epoch ms */
export function deadlineMs(dueDate: string): number {
  return Date.parse(`${dueDate}T23:59:59+09:00`);
}

type AlertState = Pick<JobPosting, "alert50At" | "alert25At" | "alert10At">;

export function alertSentAt(p: AlertState, stage: AlertStage): string | null {
  return stage === 50 ? p.alert50At : stage === 25 ? p.alert25At : p.alert10At;
}

export const ALERT_COLUMN: Record<AlertStage, "alert_50_at" | "alert_25_at" | "alert_10_at"> = {
  50: "alert_50_at",
  25: "alert_25_at",
  10: "alert_10_at",
};

/** at 시점에 남은 기간의 비율(%). 기간을 계산할 수 없으면 null */
function remainingPct(p: { claimedAt: string | null; dueDate: string | null }, at: number): number | null {
  if (!p.claimedAt || !p.dueDate) return null;
  const start = Date.parse(p.claimedAt);
  const end = deadlineMs(p.dueDate);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
  return ((end - at) / (end - start)) * 100;
}

/**
 * 지금 보낼 알림 단계. 없으면 null.
 *
 * 점검이 한동안 멈췄다가 돌아와 여러 단계를 한꺼번에 지났으면 **가장 급한 단계 하나만** 보낸다 —
 * 같은 시각에 "50% 남음", "25% 남음" 메일이 연달아 가면 잡음이다. 건너뛴 단계는 skip 으로 돌려주고,
 * 호출부가 보낸 것으로 기록한다. 마감이 지났거나 기간이 0 이하이면 아무것도 보내지 않는다.
 */
export function dueAlertStage(
  p: AlertState & { claimedAt: string | null; dueDate: string | null },
  now: number,
): { send: AlertStage; skip: AlertStage[] } | null {
  const remaining = remainingPct(p, now);
  if (remaining == null || remaining <= 0) return null;
  const crossed = ALERT_STAGES.filter((s) => remaining <= s && !alertSentAt(p, s));
  if (crossed.length === 0) return null;
  const send = crossed[crossed.length - 1]; // 가장 급한(작은) 단계
  return { send, skip: crossed.filter((s) => s !== send) };
}

/** 남은 시간 → "2일 5시간" / "3시간" / "40분" */
export function formatRemaining(ms: number): string {
  if (ms <= 0) return "마감 지남";
  const mins = Math.floor(ms / 60_000);
  const days = Math.floor(mins / 1440);
  const hours = Math.floor((mins % 1440) / 60);
  if (days > 0) return hours > 0 ? `${days}일 ${hours}시간` : `${days}일`;
  if (hours > 0) return `${hours}시간`;
  return `${Math.max(1, mins)}분`;
}

/* ── 작업자 화면 가드 ───────────────────────────────────────── */

/**
 * 작업자 목록·상세에 보여도 되는 공고인가 — 공고 중이고, 문의가 아직 살아 있고, 마감일이 지나지 않았을 때만.
 * 마감이 지난 공고를 가져가면 알림도 안 가고 캘린더도 과거에 찍힌다. todayKst 는 한국 달력의 오늘.
 */
export function isVisibleToWorkers(
  p: Pick<JobPosting, "status" | "artistFee" | "dueDate">,
  quote: { active: boolean; dropped: boolean } | null,
  todayKst: string,
): boolean {
  if (p.status !== "open" || p.artistFee == null || !p.dueDate) return false;
  if (p.dueDate < todayKst) return false;
  if (!quote) return false;
  return quote.active && !quote.dropped;
}

/* ── 작업비 세금 ─────────────────────────────────────────────
 * 작업자는 세금계산서를 발행하고 작업비 + 부가세 10% 를 받는다(2026-11-13 운영자 결정).
 * 저장·입력은 시스템 원칙대로 공급가액(세전)이고, 화면과 메일은 **부가세 포함가를 앞에** 보여 준다. */

/** 공고로 가져간 배정의 작업비 세금 처리 */
export const JOB_FEE_TAX_MODE: FeeTaxMode = "vat";

export interface FeeBreakdown {
  supply: number;
  vat: number;
  /** 부가세 포함 — 작업자가 실제로 받는 금액 */
  total: number;
}

export function feeBreakdown(supply: number): FeeBreakdown {
  const vat = vatOf(supply) ?? 0;
  return { supply, vat, total: supply + vat };
}

/** "1,650,000원 (부가세 포함 · 공급가 1,500,000원 + 부가세 150,000원)" */
export function feeVatText(supply: number | null | undefined): string {
  if (supply == null) return "—";
  const b = feeBreakdown(supply);
  return `${wonText(b.total)} (부가세 포함 · 공급가 ${wonText(b.supply)} + 부가세 ${wonText(b.vat)})`;
}

/** 원 단위 금액 — 1234567 → "1,234,567원" (메일 본문용, ₩ 기호는 쓰지 않는다) */
export function wonText(n: number | null | undefined): string {
  if (n == null) return "—";
  return `${n.toLocaleString("ko-KR")}원`;
}

/* ── 이메일 로그인 링크 ─────────────────────────────────────── */

export const LOGIN_LINK_TTL_MIN = 15;
/** 같은 이메일로 TTL 안에 보낼 수 있는 링크 수 */
export const LOGIN_LINK_MAX_PER_WINDOW = 5;
/** 같은 계정으로 24시간 안에 보낼 수 있는 링크 수 — 주소를 아는 누군가가 메일 폭탄을 만들지 못하게 */
export const LOGIN_LINK_MAX_PER_DAY = 20;

/**
 * 로그인 뒤 돌아갈 포털 경로. 메일의 "공고 보기"를 눌러 로그인하면 그 공고로 돌아가게 한다.
 * 포털 안의 단순 경로만 허용한다 — 바깥 주소·쿼리·로그인 화면 자체는 /artist 로 바꾼다(열린 리디렉트 방지).
 */
export function safeArtistNext(raw: unknown): string {
  if (typeof raw !== "string") return "/artist";
  if (!/^\/artist(\/[A-Za-z0-9_-]+)*$/.test(raw)) return "/artist";
  if (raw === "/artist/login" || raw.startsWith("/artist/login/")) return "/artist";
  return raw;
}

/** 메일 문구는 계정 유무와 상관없이 같다 — 가입 여부를 떠보지 못하게 */
export const LOGIN_LINK_SENT_MESSAGE =
  "등록된 이메일이면 로그인 링크를 보냈습니다. 메일함(스팸함 포함)을 확인해 주세요. 링크는 15분 동안 쓸 수 있습니다.";

/* ── 캘린더 일정 참조 ───────────────────────────────────────────
 * 일정은 "그때 연결된 구글 계정"의 기본 캘린더에 들어간다. 나중에 연결 계정이 바뀌면 지울 때
 * 엉뚱한 캘린더를 찾다 404(=이미 없음)로 성공 처리되고 원래 일정이 남는다. 그래서 calendar_event_id 에
 * "계정#일정id" 로 계정을 함께 적어 두고, 지울 때 지금 연결과 비교한다. 구글 일정 id 에는 # 가 없다. */

export function packCalendarRef(account: string | null | undefined, eventId: string): string {
  const a = (account ?? "").trim().toLowerCase();
  return a ? `${a}#${eventId}` : eventId;
}

export function unpackCalendarRef(ref: string): { account: string | null; eventId: string } {
  const i = ref.lastIndexOf("#");
  if (i <= 0) return { account: null, eventId: ref }; // 예전 기록(계정 없이 id 만)
  return { account: ref.slice(0, i), eventId: ref.slice(i + 1) };
}

/* ── 슬랙 중계 피드 ─────────────────────────────────────────────
 * 맥의 job_slack_relay.py 가 15분마다 GET /api/jobs/feed 로 읽어, 지난 모습과 달라진 것을
 * 슬랙에 올린다(docs/job-board-plan.md §7). 고객 이름·연락처와 견적가(client_amount)는 넣지 않는다.
 *
 * JobFeedItem 은 옛 중계(공고별 스레드)가 읽는 모습이다 — 맥이 WorkerEvent 를 읽는 새 중계로 바뀌면 지운다. */

export interface JobFeedItem {
  id: string;
  status: JobStatus;
  product: string;
  quantity: string;
  /** 작업비 부가세 포함가 */
  feeTotal: number | null;
  dueDate: string | null;
  /** 공고 올린 시각 · 가져간 시각 — 중계가 "새로 올림 / 새로 가져감"을 상태가 아니라 이 시각으로 판단한다 */
  openedAt: string | null;
  claimedByName: string | null;
  claimedAt: string | null;
  /** 배정 상태 표시 이름(ASSIGNMENT_STATUS_LABELS) */
  assignmentStatus: string | null;
  progress: number | null;
  alert50At: string | null;
  alert25At: string | null;
  alert10At: string | null;
  calendarError: string | null;
  /** 새 공고 메일을 담당자에게만 보내는 제품이면 그 이름(예: "박형미"), 아니면 null(전원) */
  notifyOnly: string | null;
}

export function toFeedItem(
  p: JobPosting,
  quote: { product?: string | null; quantity?: string | null; productLabel: string } | null,
  assignment: { status: string; progress: number } | null,
  names: ReadonlyMap<string, string>,
): JobFeedItem {
  const status = assignment?.status;
  return {
    id: p.id,
    status: p.status,
    product: quote?.productLabel || "제작 의뢰",
    quantity: quote?.quantity ?? "",
    feeTotal: p.artistFee == null ? null : feeBreakdown(p.artistFee).total,
    dueDate: p.dueDate,
    openedAt: p.openedAt,
    claimedByName: p.claimedBy ? workerName(p.claimedBy, names) : null,
    claimedAt: p.claimedAt,
    assignmentStatus: status ? (isAssignmentStatus(status) ? ASSIGNMENT_STATUS_LABELS[status] : status) : null,
    progress: assignment?.progress ?? null,
    alert50At: p.alert50At,
    alert25At: p.alert25At,
    alert10At: p.alert10At,
    calendarError: p.calendarError,
    notifyOnly: postingAlertNames(quote?.product, names).join(", ") || null,
  };
}

/* ── 작업자 알림 사건 (슬랙 #pc-작업자알림) ─────────────────────
 * 대표님이 볼 다섯 가지 일. 중계는 아직 안 보낸 key 만 올리므로 **같은 일의 key 는 늘 같아야 하고,
 * 다른 일의 key 는 달라야 한다**. 파일 이름·메모·캘린더 오류처럼 사람이 적은 글은 고객 이름이
 * 섞일 수 있어 싣지 않는다. */

interface WorkerEventBase {
  key: string;
  /** 일어난 시각 — 보내는 순서 */
  at: string;
  product: string;
  quantity: string;
}

export type WorkerEvent = WorkerEventBase &
  (
    | { kind: "opened"; feeTotal: number | null; dueDate: string | null; notifyOnly: string | null }
    | { kind: "claimed"; worker: string; dueDate: string | null }
    | { kind: "due"; worker: string; dueDate: string | null; stage: AlertStage }
    | { kind: "upload"; worker: string; assignmentId: string }
    | { kind: "payout"; worker: string; part: "deposit" | "balance" }
  );

type EventAssignment = Pick<
  Assignment,
  "id" | "quoteId" | "artistId" | "artistFee" | "depositAmount" | "depositPaidAt" | "balancePaidAt" | "deliverables"
>;

/** 수량 칸은 문의자가 자유롭게 적는다 — "300", "1,000부" 꼴의 여섯 자리까지만 통과시킨다(이름·전화번호 차단) */
function plainQuantity(raw: string | null | undefined): string {
  const q = (raw ?? "").trim();
  return /^(약\s*)?(\d{1,6}|\d{1,3},\d{3})\s*(개|부|세트|장|매|권|종|식)?$/.test(q) ? q : "";
}

/**
 * 그 시각에 실제로 알린 단계인가. 여러 단계를 한꺼번에 지나면 건너뛴 단계에도 시각이 찍히므로(dueAlertStage),
 * 찍힌 시각에 이미 더 급한 단계까지 지났으면 건너뛴 것이다.
 */
function wasAlertStageSent(p: JobPosting, stage: AlertStage): boolean {
  const at = alertSentAt(p, stage);
  const remaining = at && remainingPct(p, Date.parse(at));
  return typeof remaining === "number" && !ALERT_STAGES.some((s) => s < stage && remaining <= s);
}

export function workerEvents(
  postings: readonly JobPosting[],
  assignments: readonly EventAssignment[],
  quotes: ReadonlyMap<string, { product?: string | null; quantity?: string | null }>,
  names: ReadonlyMap<string, string>,
  todayKst: string,
): WorkerEvent[] {
  const events: WorkerEvent[] = [];
  const work = (quoteId: string) => {
    const q = quotes.get(quoteId);
    return { product: PRODUCT_LABELS[q?.product ?? ""] ?? "제작 의뢰", quantity: plainQuantity(q?.quantity) };
  };

  for (const p of postings) {
    const base = work(p.quoteId);
    const { dueDate } = p;
    if (p.openedAt) {
      events.push({
        ...base, kind: "opened", key: `opened:${p.id}:${p.openedAt}`, at: p.openedAt, dueDate,
        feeTotal: p.artistFee == null ? null : feeBreakdown(p.artistFee).total,
        notifyOnly: postingAlertNames(quotes.get(p.quoteId)?.product, names).join(", ") || null,
      });
    }
    // 배정이 연결되기 전에는 가져가기가 되돌려질 수 있다(claimPosting)
    if (!p.claimedBy || !p.claimedAt || !p.assignmentId) continue;
    const worker = workerName(p.claimedBy, names, "작업자");
    events.push({ ...base, kind: "claimed", key: `claimed:${p.id}:${p.claimedAt}`, at: p.claimedAt, worker, dueDate });
    for (const stage of ALERT_STAGES) {
      if (!wasAlertStageSent(p, stage)) continue;
      // key 에 보낸 시각을 넣지 않는다 — 메일이 실패해 다시 나가면 시각만 바뀐다
      events.push({ ...base, kind: "due", key: `due:${p.id}:${p.claimedAt}:${stage}`, at: alertSentAt(p, stage)!, worker, dueDate, stage });
    }
  }

  // 공고 없이 작업 관리에서 바로 맡긴 배정도 결과물과 지급은 똑같이 생긴다
  for (const a of assignments) {
    const base = { ...work(a.quoteId), worker: workerName(a.artistId, names, "작업자") };
    for (const { uploadedAt } of a.deliverables) {
      if (uploadedAt) events.push({ ...base, kind: "upload", key: `upload:${a.id}:${uploadedAt}`, at: uploadedAt, assignmentId: a.id });
    }
    const paid = [
      { part: "deposit", amount: a.artistFee == null ? 0 : a.depositAmount ?? 0, at: a.depositPaidAt },
      { part: "balance", amount: balanceOf(a) ?? 0, at: a.balancePaidAt },
    ] as const;
    for (const { part, amount, at } of paid) {
      // key 에 지급일을 넣지 않는다 — 날짜를 고쳐도 같은 지급이다. 수락 시각도 넣지 않는다 — 수락 전에 준 선금이 두 번 알려진다
      // 앞날로 적어 둔 지급일은 그날이 되면 알린다
      if (amount > 0 && at && at <= todayKst) events.push({ ...base, kind: "payout", key: `payout:${a.id}:${part}`, at, part });
    }
  }
  return events.sort((x, y) => Date.parse(x.at) - Date.parse(y.at));
}
