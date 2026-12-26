/**
 * 주간 퍼널 — 방문 → 문의 → 견적 → 계약 → 납품 → 정산을 주마다 센다. 순수 함수 (DB 접근 없음, 시험 대상).
 * 정의와 cc 로 보내는 모양의 설명: docs/weekly-funnel.md
 *
 * 공통 규칙
 *   · 한 주 = 월요일~일요일, 한국 달력. 끝난 주만 센다.
 *   · 한 건은 단계마다 한 번만 센다. Drop 한 건은 관리자 목록처럼 빼고 「제외」로 따로 적는다.
 *     정산만 예외 — 입금은 이미 일어난 일이라 월 정산처럼 Drop 과 상관없이 센다.
 *   · 기록이 없는 것과 0 을 가른다 — 그 단계의 기록이 그 주까지 한 번도 없었으면 null(「기록 없음」).
 */
import { summarize } from "./analytics.ts";
import type { AnalyticsRow } from "./analytics.ts";
import { QUOTE_STAGES, STAGE_LABELS } from "./assignment-types.ts";
import type { AssignmentView, QuoteStage } from "./assignment-types.ts";
import { addDaysKey, kstDateKey, kstDateOf } from "./kst.ts";
import type { QuoteSubmission } from "./quote-types.ts";
import { isLive } from "./settlement.ts";

export const FUNNEL_STEPS = [
  { key: "visits", label: "방문", about: "사이트 방문 수. 유입·클릭 분석의 「방문 (세션)」과 같은 계산" },
  { key: "inquiries", label: "문의", about: "그 주에 접수된 고객 문의. 직접 등록한 전화·메일 문의 포함, 먼저 보낸 제안은 제외" },
  { key: "quoted", label: "견적", about: "견적을 처음 보낸 건. 견적서 발송과 「견적 발송」 단계 기록 중 이른 날" },
  { key: "contracted", label: "계약", about: "「계약 확정」 단계(건너뛰었으면 「제작중」)로 처음 옮긴 건" },
  { key: "delivered", label: "납품", about: "완료 프로젝트의 완료일이 그 주인 건" },
  { key: "settled", label: "정산", about: "고객 입금일이 그 주인 건과 금액. 월 정산의 「수금」과 같은 계산(공급가액)" },
] as const;

export type FunnelStepKey = (typeof FUNNEL_STEPS)[number]["key"];

/** count 가 null 이면 「기록 없음」. extra 는 숫자 옆에 작게 적을 값 하나 */
export type FunnelValue = { count: number | null; extra?: { label: string; value: number; unit: string } };
/** week = 그 주 월요일(YYYY-MM-DD). 받는 쪽은 이 날짜로 덮어쓴다 */
export type FunnelWeek = { week: string; values: Record<FunnelStepKey, FunnelValue> };

export type PageviewRow = Pick<AnalyticsRow, "session_id" | "source" | "medium" | "created_at">;
export type FunnelQuote = Pick<QuoteSubmission, "id" | "source" | "createdAt" | "droppedAt" | "closedAt">;
/** 단계가 바뀐 활동 기록 — body 는 「신규 접수 → 견적 발송」 */
export type StageEvent = { quoteId: string; body: string; occurredAt: string };
export type FunnelAssignment = Pick<AssignmentView, "quoteId" | "status" | "clientAmount" | "clientPaidAt">;
export type SentEstimate = { id: string; quoteId: string | null; sentAt: string };

export interface FunnelInput {
  pageviews: PageviewRow[];
  quotes: FunnelQuote[];
  stageEvents: StageEvent[];
  estimates: SentEstimate[];
  assignments: FunnelAssignment[];
}

/** 그 날짜가 속한 주의 월요일 */
export function weekStartOf(ymd: string): string {
  const day = new Date(`${ymd}T00:00:00Z`).getUTCDay(); // 0 = 일요일
  return addDaysKey(ymd, -((day + 6) % 7));
}

/** 끝난 주 count 개의 월요일, 오래된 주부터 */
export function lastFullWeeks(now: Date, count: number): string[] {
  const thisWeek = weekStartOf(kstDateKey(now));
  return Array.from({ length: count }, (_, i) => addDaysKey(thisWeek, -7 * (count - i)));
}

const weekOf = (at: string): string | null => {
  const day = kstDateOf(at);
  return day && weekStartOf(day);
};

const stageByLabel = new Map<string, QuoteStage>(QUOTE_STAGES.map((s) => [STAGE_LABELS[s], s]));
/** 단계 이름 → 순서. 모르는 이름이면 -1 */
const rankOf = (stage: QuoteStage | undefined) => (stage ? QUOTE_STAGES.indexOf(stage) : -1);

/**
 * 문의마다 그 단계에 처음 들어간 시각. 앞으로 옮긴 기록만 근거로 쓰고, 그 앞 단계로 되돌렸으면(잘못 누름) 지운다.
 * 단계를 건너뛰었으면 그 단계의 날짜는 기록에 없는 것이다 — 지어내지 않는다.
 */
function enteredAt(events: StageEvent[], entry: QuoteStage[]): Map<string, string> {
  const first = rankOf(entry[0]);
  const out = new Map<string, string>();
  for (const e of [...events].sort((a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt))) {
    const [from, to] = e.body.split("→").map((label) => stageByLabel.get(label.trim()));
    if (!to) continue;
    if (rankOf(to) < first) out.delete(e.quoteId);
    else if (entry.includes(to) && rankOf(from) < rankOf(to) && !out.has(e.quoteId)) out.set(e.quoteId, e.occurredAt);
  }
  return out;
}

type Entry = { week: string | null; dropped: boolean };

function countEntries(entries: Entry[], week: string): FunnelValue {
  if (!entries.some((e) => e.week !== null && e.week <= week)) return { count: null };
  const mine = entries.filter((e) => e.week === week);
  const dropped = mine.filter((e) => e.dropped).length;
  return {
    count: mine.length - dropped,
    ...(dropped ? { extra: { label: "제외(Drop)", value: dropped, unit: "건" } } : {}),
  };
}

function visitsOf(pageviews: PageviewRow[]): FunnelValue {
  // 방문 식별자가 없는 줄은 방문 수에 들지 않는다 — 직접 유입도 같은 줄로 센다
  const rows = pageviews.filter((r) => r.session_id).map((r) => ({ ...r, type: "pageview" }) as AnalyticsRow);
  const { totalSessions, sources } = summarize(rows, { from: 0, to: 0, unit: "day" });
  // 한 주 내내 0 이면 방문이 없던 것이 아니라 수집이 멈춘 것이다
  if (totalSessions === 0) return { count: null };
  const direct = sources.find((s) => s.source === "direct" && s.medium === "direct")?.sessions ?? 0;
  return { count: totalSessions, extra: { label: "직접 유입", value: direct, unit: "건" } };
}

function receivedIn(assignments: FunnelAssignment[], week: string): FunnelValue {
  const paid = assignments.flatMap((a) => (isLive(a) && a.clientPaidAt ? [{ a, week: weekOf(a.clientPaidAt) }] : []));
  if (!paid.some((p) => p.week !== null && p.week <= week)) return { count: null };
  const mine = paid.filter((p) => p.week === week).map((p) => p.a);
  return {
    count: new Set(mine.map((a) => a.quoteId)).size,
    extra: { label: "입금", value: mine.reduce((sum, a) => sum + (a.clientAmount ?? 0), 0), unit: "KRW" },
  };
}

export function weeklyFunnel(input: FunnelInput, weeks: string[]): FunnelWeek[] {
  const dropped = new Set(input.quotes.filter((q) => q.droppedAt).map((q) => q.id));
  const entriesOf = (at: Map<string, string>): Entry[] =>
    [...at].map(([id, when]) => ({ week: weekOf(when), dropped: dropped.has(id) }));

  const inquiries = new Map(input.quotes.filter((q) => q.source === "inbound").map((q) => [q.id, q.createdAt]));

  const quoted = enteredAt(input.stageEvents, ["quoted"]);
  for (const e of input.estimates) {
    const id = e.quoteId ?? `estimate:${e.id}`; // 문의에 잇지 않은 견적서는 저마다 한 건
    const known = quoted.get(id);
    if (!known || Date.parse(e.sentAt) < Date.parse(known)) quoted.set(id, e.sentAt);
  }

  // 완료일이 접수 시각과 똑같은 옛 건은 마이그레이션 20261013 이 채운 근사치다 — 납품 기록이 아니다
  const delivered = new Map(
    input.quotes.flatMap((q) =>
      q.closedAt && Date.parse(q.closedAt) !== Date.parse(q.createdAt) ? [[q.id, q.closedAt] as const] : []
    )
  );

  const pageviewsByWeek = Map.groupBy(input.pageviews, (r) => weekOf(r.created_at));
  const steps = {
    inquiries: entriesOf(inquiries),
    quoted: entriesOf(quoted),
    contracted: entriesOf(enteredAt(input.stageEvents, ["contracted", "producing"])),
    delivered: entriesOf(delivered),
  };

  return weeks.map((week) => ({
    week,
    values: {
      visits: visitsOf(pageviewsByWeek.get(week) ?? []),
      inquiries: countEntries(steps.inquiries, week),
      quoted: countEntries(steps.quoted, week),
      contracted: countEntries(steps.contracted, week),
      delivered: countEntries(steps.delivered, week),
      settled: receivedIn(input.assignments, week),
    },
  }));
}
