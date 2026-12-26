import { NextResponse } from "next/server";
import { cronEnabled } from "@/lib/cron-switch";
import { loadFunnelReport } from "@/lib/weekly-funnel-load";
import { vercelCronMatches, workerTokenMatches } from "@/lib/worker-auth";

/**
 * 주간 퍼널을 cc(업무 관제)로 보내기 (docs/weekly-funnel.md, 2026-12-26 대표님 요청).
 *
 * 매주 월요일 08:00(한국 시간) Vercel 크론이 GET 으로 부르면 보낸다. cc 「자동화」에서 꺼 두었으면 건너뛴다.
 * 맥 작업자 토큰(OUTREACH_INTAKE_TOKEN)으로는 GET = 보낼 내용을 보기만, POST = 손으로 한 번 보내기(스위치와 상관없이).
 * 끝난 주 8개를 매번 다시 보내고 cc 가 주마다 덮어쓴다 — 몇 번을 불러도 겹쳐 쌓이지 않고, 한 주를 놓쳐도 다음 주에 채워진다.
 * 보내지 못하면 500 · 502 · 503 과 오류 로그를 남긴다(cc-metrics 와 같다).
 * 월 매출을 보내는 /api/cron/cc-metrics 와 따로 돈다.
 */

function failed(e: unknown) {
  const msg = e instanceof Error ? e.message : String(e);
  console.error("[cron/cc-funnel] failed:", msg);
  return NextResponse.json({ ok: false, error: msg }, { status: 500 });
}

const unauthorized = () => NextResponse.json({ error: "Unauthorized" }, { status: 401 });

export async function GET(req: Request) {
  if (vercelCronMatches(req)) {
    if (!(await cronEnabled("cc-funnel"))) return NextResponse.json({ ok: true, skipped: "off" });
    return send();
  }
  if (!workerTokenMatches(req)) return unauthorized();
  try {
    return NextResponse.json(await loadFunnelReport(new Date()));
  } catch (e) {
    return failed(e);
  }
}

export async function POST(req: Request) {
  if (!workerTokenMatches(req)) return unauthorized();
  return send();
}

async function send() {
  const url = process.env.CC_FUNNEL_URL?.trim();
  const key = process.env.CC_METRICS_KEY?.trim();
  if (!url || !key) {
    const error = "CC_FUNNEL_URL 또는 CC_METRICS_KEY 가 없다";
    console.error("[cron/cc-funnel]", error);
    return NextResponse.json({ ok: false, error }, { status: 503 });
  }
  try {
    const body = await loadFunnelReport(new Date());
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
