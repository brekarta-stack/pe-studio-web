import "server-only";
import { loadAnalyticsRows } from "./analytics-load";
import { isAssignmentStatus } from "./assignment-types";
import { addDaysKey } from "./kst";
import { isQuoteSource } from "./quote-types";
import { readAll } from "./read-all";
import { supabaseAdmin } from "./supabase-admin";
import type { FunnelInput } from "./weekly-funnel";

/** 주간 퍼널에 쓸 줄을 읽기만 한다. 이름·연락처 칸은 읽지 않는다. weeks 는 오래된 주부터 */
export async function loadFunnelInput(weeks: string[]): Promise<FunnelInput> {
  const from = `${weeks[0]}T00:00:00+09:00`;
  const until = `${addDaysKey(weeks[weeks.length - 1], 6)}T23:59:59.999+09:00`;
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
      supabaseAdmin.from("estimates").select("id, quote_id, sent_at", { count }).not("sent_at", "is", null).order("created_at").order("id").range(a, b)
    ),
    readAll((a, b, count) =>
      supabaseAdmin
        .from("assignments")
        .select("quote_id, status, client_amount, client_paid_at", { count })
        .not("client_paid_at", "is", null)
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
    estimates: estimates.map((e) => ({ id: e.id, quoteId: e.quote_id, sentAt: e.sent_at })),
    assignments: assignments.map((a) => ({
      quoteId: a.quote_id,
      status: isAssignmentStatus(a.status) ? a.status : "assigned",
      clientAmount: a.client_amount == null ? null : Number(a.client_amount),
      clientPaidAt: a.client_paid_at,
    })),
  };
}
