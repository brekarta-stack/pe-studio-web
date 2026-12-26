import "server-only";
import { isAssignmentStatus } from "./assignment-types";
import { addDaysKey } from "./kst";
import { isQuoteSource } from "./quote-types";
import { supabaseAdmin } from "./supabase-admin";
import type { FunnelInput } from "./weekly-funnel";

/** PostgREST 가 한 번에 주는 최대 줄 수 — limit 을 크게 적어도 여기서 잘린다 */
const PAGE = 1000;

type Page<T> = PromiseLike<{ data: T[] | null; error: { message: string } | null }>;

/** 끝까지 나눠 읽는다. 못 읽으면 던진다 — 일부만 읽은 숫자를 내보내지 않는다 */
async function readAll<T>(page: (from: number, to: number) => Page<T>): Promise<T[]> {
  const rows: T[] = [];
  for (;;) {
    const { data, error } = await page(rows.length, rows.length + PAGE - 1);
    if (error) throw new Error(error.message);
    rows.push(...(data ?? []));
    if (!data || data.length < PAGE) return rows;
  }
}

/** 주간 퍼널에 쓸 줄을 읽기만 한다. 이름·연락처 칸은 읽지 않는다. weeks 는 오래된 주부터 */
export async function loadFunnelInput(weeks: string[]): Promise<FunnelInput> {
  const from = `${weeks[0]}T00:00:00+09:00`;
  const until = `${addDaysKey(weeks[weeks.length - 1], 7)}T00:00:00+09:00`;
  const [pageviews, quotes, stageEvents, estimates, assignments] = await Promise.all([
    readAll((a, b) =>
      supabaseAdmin
        .from("analytics_events")
        .select("session_id, source, medium, created_at")
        .eq("type", "pageview")
        .gte("created_at", from)
        .lt("created_at", until)
        // 유입·클릭 분석과 같은 순서(최신부터) — 방문의 대표 유입 출처가 같게
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .range(a, b)
    ),
    readAll((a, b) =>
      supabaseAdmin.from("quotes").select("id, source, created_at, dropped_at, closed_at").order("id").range(a, b)
    ),
    readAll((a, b) =>
      supabaseAdmin
        .from("lead_activities")
        .select("quote_id, body, occurred_at")
        .eq("kind", "stage")
        .order("id")
        .range(a, b)
    ),
    readAll((a, b) =>
      supabaseAdmin.from("estimates").select("id, quote_id, sent_at").not("sent_at", "is", null).order("id").range(a, b)
    ),
    readAll((a, b) =>
      supabaseAdmin
        .from("assignments")
        .select("quote_id, status, client_amount, client_paid_at")
        .not("client_paid_at", "is", null)
        .order("id")
        .range(a, b)
    ),
  ]);
  return {
    pageviews,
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
