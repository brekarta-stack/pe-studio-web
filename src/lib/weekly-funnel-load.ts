import { loadAnalyticsRows } from "./analytics-load.ts";
import { isAssignmentStatus } from "./assignment-types.ts";
import { addDaysKey } from "./kst.ts";
import { isQuoteSource } from "./quote-types.ts";
import { readAll } from "./read-all.ts";
import { supabaseAdmin } from "./supabase-admin.ts";
import { FUNNEL_STEPS, lastFullWeeks, weeklyFunnel } from "./weekly-funnel.ts";
import type { FunnelInput } from "./weekly-funnel.ts";

/** 매번 다시 보내는 끝난 주의 수. cc 는 한 번에 26주까지 받는다 */
const WEEKS = 8;

/** cc 로 보내는 본문. 받는 규칙은 docs/weekly-funnel.md 「받는 조건」 */
export async function loadFunnelReport(now: Date) {
  const weeks = lastFullWeeks(now, WEEKS);
  return { steps: FUNNEL_STEPS, weeks: weeklyFunnel(await loadFunnelInput(weeks), weeks) };
}

/** 주간 퍼널에 쓸 줄을 읽기만 한다. 이름·연락처 칸은 읽지 않는다. weeks 는 오래된 주부터 */
export async function loadFunnelInput(weeks: string[]): Promise<FunnelInput> {
  const from = `${weeks[0]}T00:00:00+09:00`;
  const until = `${addDaysKey(weeks[weeks.length - 1], 6)}T23:59:59.999+09:00`;
  // 발송일·수금일은 나중에 채워지는 칸이다. 조회 조건에 넣으면 읽는 사이 채워진 줄이 끼어들어 경계가 밀린다 — 다 읽고 거른다
  const [events, quotes, stageEvents, estimates, assignments] = await Promise.all([
    loadAnalyticsRows(from, until),
    readAll((a, b, count) =>
      supabaseAdmin.from("quotes").select("id, source, created_at, dropped_at, closed_at", { count }).order("created_at").order("id").range(a, b)
    ),
    readAll((a, b, count) =>
      supabaseAdmin
        .from("lead_activities")
        .select("quote_id, body, occurred_at", { count })
        .eq("kind", "stage")
        .order("created_at").order("id")
        .range(a, b)
    ),
    readAll((a, b, count) =>
      supabaseAdmin.from("estimates").select("id, quote_id, sent_at", { count }).order("created_at").order("id").range(a, b)
    ),
    readAll((a, b, count) =>
      supabaseAdmin
        .from("assignments")
        .select("quote_id, status, client_amount, client_paid_at", { count })
        .order("created_at").order("id")
        .range(a, b)
    ),
  ]);
  return {
    events,
    quotes: quotes.map((q) => ({
      id: q.id,
      source: isQuoteSource(q.source) ? q.source : "inbound",
      createdAt: q.created_at,
      droppedAt: q.dropped_at,
      closedAt: q.closed_at,
    })),
    stageEvents: stageEvents.map((e) => ({ quoteId: e.quote_id, body: e.body, occurredAt: e.occurred_at })),
    estimates: estimates.filter((e) => e.sent_at).map((e) => ({ id: e.id, quoteId: e.quote_id, sentAt: e.sent_at })),
    assignments: assignments.filter((a) => a.client_paid_at).map((a) => ({
      quoteId: a.quote_id,
      status: isAssignmentStatus(a.status) ? a.status : "assigned",
      clientAmount: a.client_amount == null ? null : Number(a.client_amount),
      clientPaidAt: a.client_paid_at,
    })),
  };
}
