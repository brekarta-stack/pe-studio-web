import { NextResponse } from "next/server";
import { FUNNEL_STEPS, lastFullWeeks, weeklyFunnel } from "@/lib/weekly-funnel";
import { loadFunnelInput } from "@/lib/weekly-funnel-load";
import { workerTokenMatches } from "@/lib/worker-auth";

/**
 * 주간 퍼널을 cc(업무 관제)로 보내기 (docs/weekly-funnel.md, 2026-12-26 대표님 요청).
 *
 * GET  = 보낼 내용을 보기만 한다. POST = cc 로 보낸다. 둘 다 맥 작업자 토큰(OUTREACH_INTAKE_TOKEN)으로만 열린다.
 * 끝난 주 8개를 매번 다시 보내고 cc 가 주마다 덮어쓴다 — 몇 번을 불러도 겹쳐 쌓이지 않고, 늦게 고친 기록도 따라간다.
 * 받을 주소 CC_FUNNEL_URL 이 없으면 아무것도 보내지 않는다. 아직 주기도 없다(vercel.json 에 올리지 않았다).
 * 월 매출을 보내는 /api/cron/cc-metrics 와 따로 돈다.
 */
const WEEKS = 8;

async function report() {
  const weeks = lastFullWeeks(new Date(), WEEKS);
  return { steps: FUNNEL_STEPS, weeks: weeklyFunnel(await loadFunnelInput(weeks), weeks) };
}

function failed(e: unknown) {
  const msg = e instanceof Error ? e.message : String(e);
  console.error("[cron/cc-funnel] failed:", msg);
  return NextResponse.json({ ok: false, error: msg }, { status: 500 });
}

const unauthorized = () => NextResponse.json({ error: "Unauthorized" }, { status: 401 });

export async function GET(req: Request) {
  if (!workerTokenMatches(req)) return unauthorized();
  try {
    return NextResponse.json(await report());
  } catch (e) {
    return failed(e);
  }
}

export async function POST(req: Request) {
  if (!workerTokenMatches(req)) return unauthorized();
  const url = process.env.CC_FUNNEL_URL?.trim();
  const key = process.env.CC_METRICS_KEY?.trim();
  if (!url || !key) return NextResponse.json({ ok: false, error: "CC_FUNNEL_URL 또는 CC_METRICS_KEY 가 없다" }, { status: 503 });
  try {
    const body = await report();
    const res = await fetch(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
      redirect: "manual", // 따라가면 POST 가 GET 으로 바뀌어 본문이 사라진다
    });
    const saved = await res.clone().json().catch(() => null);
    if (res.status !== 200 || saved?.ok !== true) {
      const detail = (await res.text()).slice(0, 300);
      console.error("[cron/cc-funnel] cc 가 받지 않았다:", res.status, detail);
      return NextResponse.json({ ok: false, status: res.status, error: detail }, { status: 502 });
    }
    return NextResponse.json({ ok: true, sent: body.weeks.map((w) => w.week) });
  } catch (e) {
    return failed(e);
  }
}

export const dynamic = "force-dynamic";
