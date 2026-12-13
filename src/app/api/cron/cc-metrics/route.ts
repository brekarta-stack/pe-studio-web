import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { listAssignmentViews } from "@/lib/assignments";
import { ccPointsForYears, sendYears } from "@/lib/cc-metrics";
import { cronEnabled } from "@/lib/cron-switch";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { workerTokenMatches } from "@/lib/worker-auth";

/**
 * cc(업무 관제)로 매출·진행 수 보내기 (docs/cc-metrics.md, 2026-12-02 대표님 요청).
 *
 * 하루 한 번 지난해 1월부터 이번 달까지의 달마다 매출과 지금 진행 중인 문의 수를 cc 의 지표 연결로 보낸다.
 * cc 는 같은 달을 덮어쓰므로 몇 번을 불러도 결과가 같다. 계산은 src/lib/cc-metrics.ts (관리자 화면과 같은 숫자).
 * `?year=2024` 로 부르면 그해 열두 달의 매출만 보낸다(더 옛 해 채우기 — 손으로 한 번).
 *
 * 인증: Vercel 크론의 `Authorization: Bearer CRON_SECRET`, 또는 맥 작업자 토큰(OUTREACH_INTAKE_TOKEN).
 * cc 의 연결 열쇠는 환경변수 CC_METRICS_KEY 에만 둔다 — 응답·로그에 싣지 않는다. 고객 이름 같은 낱건 자료는 보내지 않는다(합계만).
 */
const CC_METRICS_URL = "https://cc-opal-seven.vercel.app/api/v1/metrics";

/** Vercel 크론 비밀값으로 불렸나(맥 작업자 토큰이 아니라). */
function byVercelCron(req: Request): boolean {
  const cronSecret = process.env.CRON_SECRET?.trim();
  const given = Buffer.from(req.headers.get("authorization") ?? "");
  const expected = Buffer.from(`Bearer ${cronSecret ?? ""}`);
  return !!cronSecret && given.length === expected.length && timingSafeEqual(given, expected);
}

async function run(req: Request) {
  if (!byVercelCron(req) && !workerTokenMatches(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  // cc 「자동화」에서 꺼 두었으면 Vercel 크론 호출만 건너뛴다(손으로 부르는 것은 된다).
  if (byVercelCron(req) && !(await cronEnabled("cc-metrics"))) return NextResponse.json({ ok: true, skipped: "off" });
  const key = process.env.CC_METRICS_KEY?.trim();
  if (!key) return NextResponse.json({ ok: false, error: "CC_METRICS_KEY 가 없다" }, { status: 503 });
  const now = new Date();
  const years = sendYears(new URL(req.url).searchParams.get("year"), now);
  if (years === null) return NextResponse.json({ ok: false, error: "year 는 2013~올해" }, { status: 400 });
  try {
    const [assignments, quotes] = await Promise.all([
      listAssignmentViews(),
      supabaseAdmin.from("quotes").select("stage, dropped_at"),
    ]);
    if (quotes.error) throw new Error(quotes.error.message);
    const points = ccPointsForYears(assignments, quotes.data ?? [], now, years);
    const res = await fetch(process.env.CC_METRICS_URL?.trim() || CC_METRICS_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ points }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      const detail = (await res.text()).slice(0, 300);
      console.error("[cron/cc-metrics] cc 가 받지 않았다:", res.status, detail);
      return NextResponse.json({ ok: false, status: res.status, error: detail }, { status: 502 });
    }
    return NextResponse.json({ ok: true, years, sent: points.length });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error("[cron/cc-metrics] failed:", msg);
    return NextResponse.json({ ok: false, error: msg }, { status: 500 });
  }
}

// Vercel 크론은 GET, 맥 작업자는 POST
export const GET = run;
export const POST = run;
export const dynamic = "force-dynamic";
