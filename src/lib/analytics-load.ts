/**
 * 유입·클릭 기록 읽기 — 서버 전용. 분석 화면과 다른 집계가 같은 줄을 보도록 여기서만 읽는다.
 */
import { summarize } from "./analytics.ts";
import type { AnalyticsRow, AnalyticsSummary, TrendWindow } from "./analytics.ts";
import { readAll } from "./read-all.ts";
import { supabaseAdmin } from "./supabase-admin.ts";

/** 기간(양 끝 포함)의 기록 전부, 최신부터. 집계에 쓰는 칸만 읽는다 */
export async function loadAnalyticsRows(fromISO: string, toISO: string): Promise<AnalyticsRow[]> {
  // DB 시각은 마이크로초까지 있다 — 23:59:59.999 로 끝나는 날의 마지막 1ms 도 들어가게 다음 ms 직전까지 읽는다
  const before = new Date(Date.parse(toISO) + 1).toISOString();
  // 오래된 것부터 읽는다 — 읽는 사이 저장된 기록이 끝에 붙어, 이미 읽은 쪽의 경계가 밀리지 않는다
  const rows = await readAll<AnalyticsRow>((from, to, count) =>
    supabaseAdmin
      .from("analytics_events")
      .select("type,path,source,medium,utm_campaign,keyword,label,href,duration_ms,session_id,device,created_at", { count })
      .gte("created_at", fromISO)
      .lt("created_at", before)
      .order("created_at")
      .order("id")
      .range(from, to)
  );
  return rows.reverse();
}

export async function loadAnalyticsSummary(
  fromISO: string,
  toISO: string,
  unit: TrendWindow["unit"]
): Promise<{ summary: AnalyticsSummary; rowCount: number }> {
  const rows = await loadAnalyticsRows(fromISO, toISO);
  return {
    summary: summarize(rows, { from: Date.parse(fromISO), to: Date.parse(toISO), unit }),
    rowCount: rows.length,
  };
}
