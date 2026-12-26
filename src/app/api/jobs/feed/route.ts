import { NextResponse } from "next/server";
import { workerTokenMatches } from "@/lib/worker-auth";
import { listJobFeed } from "@/lib/job-board";

/**
 * 작업자 알림 피드 — 맥의 슬랙 중계(~/agents-bd/scripts/job_slack_relay.py)가 15분마다 읽어
 * 새 일을 슬랙 #pc-작업자알림 에 한 줄씩 올린다 (docs/job-board-plan.md §7).
 * 읽기 전용. 인증은 맥 작업자 토큰(OUTREACH_INTAKE_TOKEN) — 프록시 matcher 가 /api/** 를 안 보므로 여기서 막는다.
 */
export async function GET(req: Request) {
  if (!workerTokenMatches(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    return NextResponse.json({ ok: true, ...(await listJobFeed()) });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error("[api/jobs/feed] failed:", msg);
    return NextResponse.json({ ok: false, error: msg }, { status: 500 });
  }
}

export const dynamic = "force-dynamic";
