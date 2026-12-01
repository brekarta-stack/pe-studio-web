import { NextResponse } from "next/server";
import { workerTokenMatches } from "@/lib/worker-auth";
import { listCronSwitches, setCronEnabled } from "@/lib/cron-switch";
import { parseSwitch } from "@/lib/cron-switch-shared.mjs";

/**
 * 서버 크론 켜기·끄기 (2026-12-01) — 맥 cc 실행기(agents-bd desk_switch.py · agent-config ops-board.py)만 부른다.
 *   GET  → { items: [{ id, enabled }] }
 *   POST { id, enabled } → { id, enabled }(다시 읽은 값)
 * 인증: 맥 작업자 토큰(OUTREACH_INTAKE_TOKEN). Vercel 크론 비밀값으로는 열지 않는다.
 */
export async function GET(req: Request) {
  if (!workerTokenMatches(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    return NextResponse.json({ items: await listCronSwitches() });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 503 });
  }
}

export async function POST(req: Request) {
  if (!workerTokenMatches(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const parsed = parseSwitch(await req.json().catch(() => null));
  if (!parsed) return NextResponse.json({ error: "bad request" }, { status: 400 });
  try {
    const enabled = await setCronEnabled(parsed.id, parsed.enabled);
    return NextResponse.json({ id: parsed.id, enabled });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 503 });
  }
}

export const dynamic = "force-dynamic";
