import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { requireAdminApi } from "@/lib/session";
import { workerTokenMatches } from "@/lib/worker-auth";
import { addActivity } from "@/lib/lead-activities";
import {
  validateLead,
  planIntake,
  applyBatchDedupe,
  activityBodyForCreate,
  activityBodyForDraft,
  batchTag,
  type ExistingLead,
  type IntakeAction,
  type IntakeLead,
} from "@/lib/outreach-intake";
import { isMissingColumnError, isDbUnavailableError } from "@/lib/outreach";
import { sheetToLeads, BATCH_PATTERN, type SheetConversion } from "@/lib/papertoy-leads";

/**
 * 발굴 리드 인테이크 API — POST /api/admin/outreach/intake
 *
 * 왜 이 라우트가 있는가:
 *  1) 로컬 맥에는 Supabase 자격증명이 없다(Vercel 환경변수가 Sensitive 라 내려받을 수 없음).
 *     그래서 옛 발굴 에이전트(~/agents-bd) 초안 이관은 배포된 앱을 거쳐야 한다
 *     → scripts/import-outreach.mjs 가 이 엔드포인트를 청크로 두드린다.
 *  2) 발굴 에이전트를 다시 돌리면 매일 여기로 리드를 넣는다. 중복 판정은 캠페인 slug 가 아니라
 *     기관(normalizeOrgKey) 단위 — 옛 slug 원장(proposed-ledger.json)을 대체한다.
 *     (계획서는 "중복이면 409" 였지만, 이관 요구에 맞춰 중복은 기존 행에 활동으로 합친다)
 *
 * 인증: `x-intake-token` 또는 `Authorization: Bearer <token>` 이 OUTREACH_INTAKE_TOKEN 과 같거나,
 *       관리자 세션. 프록시 matcher 는 /api/** 를 안 보므로 여기서 직접 막는다.
 *
 * 주간 발굴(클라우드 루틴)은 `leads` 대신 `sheet`(엑셀 Leads 시트 행을 머리글 그대로)로 보낸다 —
 * 그 주 행 고르기·칸 매핑은 src/lib/papertoy-leads.ts. 같은 주를 다시 보내면 already 로 건너뛴다.
 * GET ?batch=papertoy-weekly:YYYY-MM-DD 는 그 주에 보드로 들어간 기관 수를 돌려준다(엑셀과 건수 대조).
 *
 * 판정 규칙·요청/응답 모양: docs/outreach-intake.md
 */

export const dynamic = "force-dynamic";

const MAX_LEADS = 200;
const ACTOR = "intake";

function errMessage(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (e && typeof e === "object" && "message" in e) return String((e as { message: unknown }).message);
  return String(e);
}

/**
 * 발굴 에이전트 산출물 원문 — 보드에서 본문·이미지 프롬프트를 다시 볼 수 있게 통째로 둔다.
 * 키는 snake_case — 계획서 §3.1 과 발굴 에이전트 JSON 이 쓰는 이름 그대로라 보드가 한 모양만 읽으면 된다.
 */
function outreachJson(lead: IntakeLead) {
  return {
    slug: lead.slug ?? null,
    subject: lead.subject ?? null,
    matched_cases: lead.matchedCases ?? [],
    body_text: lead.bodyText ?? null,
    image_prompt: lead.imagePrompt ?? null,
    contact_form_url: lead.contactFormUrl ?? null,
    source_file: lead.sourceFile ?? null,
    signal: lead.signal ?? null,
    source_url: lead.sourceUrl ?? null,
    next_action: lead.nextAction ?? null,
    batch: lead.batch ?? null,
  };
}

interface ResultRow {
  org: string;
  orgKey: string;
  action: "create" | "merge" | "already" | "skip" | "error";
  id?: string;
  existingId?: string;
  reason?: string;
}

export async function POST(req: Request) {
  if (!workerTokenMatches(req)) {
    const guard = await requireAdminApi();
    if (guard) return guard;
  }

  let body: { leads?: unknown; sheet?: unknown; dryRun?: unknown };
  try {
    body = (await req.json()) as { leads?: unknown; sheet?: unknown; dryRun?: unknown };
  } catch {
    return NextResponse.json({ error: "요청 형식이 올바르지 않습니다." }, { status: 400 });
  }
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "leads 배열이 필요합니다." }, { status: 400 });
  }

  /* 주간 발굴 엑셀 행 → 리드. 그 주가 아닌 행은 조용히 빼고(ignoredRows), 기관명 없는 행은 skip 으로 보고한다 */
  let sheet: SheetConversion | null = null;
  if (body.sheet !== undefined) {
    if (body.leads !== undefined) {
      return NextResponse.json({ error: "leads 와 sheet 중 하나만 보내 주세요." }, { status: 400 });
    }
    const conv = sheetToLeads(body.sheet);
    if (!conv.ok) return NextResponse.json({ error: conv.error }, { status: 400 });
    sheet = conv.value;
    body.leads = sheet.leads;
  }

  if (!Array.isArray(body.leads)) {
    return NextResponse.json({ error: "leads 배열이 필요합니다." }, { status: 400 });
  }
  if (body.leads.length > MAX_LEADS) {
    return NextResponse.json(
      { error: `한 번에 ${MAX_LEADS}건까지 받습니다. 나눠서 보내 주세요.` },
      { status: 413 }
    );
  }
  const dryRun = body.dryRun === true;

  /* 검증 실패는 배치를 멈추지 않고 skip 으로 보고한다 — 110건 중 1건 때문에 전부 다시 보내지 않게 */
  const valid: IntakeLead[] = [];
  const invalid: ResultRow[] = (sheet?.errors ?? []).map((e) => ({
    org: "",
    orgKey: "",
    action: "skip" as const,
    reason: `엑셀 ${e}`,
  }));
  body.leads.forEach((raw, i) => {
    const r = validateLead(raw);
    if (r.ok) valid.push(r.lead);
    else {
      const org =
        raw && typeof raw === "object" && typeof (raw as { org?: unknown }).org === "string"
          ? (raw as { org: string }).org
          : "";
      invalid.push({ org, orgKey: "", action: "skip", reason: `#${i}: ${r.error}` });
    }
  });

  // PostgREST 기본 상한(1000행)을 넘기면 중복 판정이 새는데, 아웃바운드 규모상 당분간 여유가 크다
  const { data: rows, error } = await supabaseAdmin
    .from("quotes")
    .select("id, org_key, created_at, proposal_url, stage, dropped_at")
    .not("org_key", "is", null)
    // 인바운드 문의에도 고객 키가 붙는다 — 인바운드 건에 제안서가 병합되지 않게 아웃바운드만 대조한다
    .eq("source", "outbound");
  if (error) {
    // 원인을 응답에 싣는다 — 로컬에는 DB 자격증명이 없어 이 응답이 유일한 진단 창구다
    const detail = {
      code: (error as { code?: unknown }).code ?? null,
      message: errMessage(error).slice(0, 300),
    };
    if (isDbUnavailableError(error)) {
      return NextResponse.json(
        { error: "Supabase 에 연결하지 못했습니다. 프로젝트 상태(중지·사용량 초과)를 확인하세요.", detail },
        { status: 503 }
      );
    }
    if (isMissingColumnError(error)) {
      return NextResponse.json(
        { error: "영업 파이프라인 마이그레이션이 아직 적용되지 않았습니다.", detail },
        { status: 503 }
      );
    }
    return NextResponse.json({ error: errMessage(error), detail }, { status: 500 });
  }

  const existing: ExistingLead[] = (rows ?? []).map((r) => ({
    id: r.id,
    orgKey: r.org_key ?? "",
    createdAt: r.created_at ?? "",
    proposalUrl: r.proposal_url ?? "",
    stage: r.stage ?? "",
    droppedAt: r.dropped_at ?? null,
  }));

  /* 같은 묶음을 다시 보냈는지 — 그 묶음 꼬리표가 붙은 활동 기록이 있는 리드는 건너뛴다(append-only 라 지울 수 없다) */
  const batches = [...new Set(valid.map((l) => l.batch).filter((b): b is string => !!b))];
  let done: Map<string, Set<string>>;
  try {
    done = await loadBatchDone(batches);
  } catch (e) {
    // 중복 여부를 모르면 넣지 않는다 — 활동 기록이 두 번 쌓이면 되돌릴 수 없다
    return NextResponse.json(
      { error: "묶음 중복 확인에 실패했습니다. 잠시 뒤 다시 보내 주세요.", detail: errMessage(e).slice(0, 300) },
      { status: 503 }
    );
  }
  const actions = applyBatchDedupe(planIntake(valid, existing), done);
  const sheetInfo = sheet
    ? {
        runDate: sheet.runDate,
        batch: sheet.batch,
        newRows: sheet.newRows,
        updatedRows: sheet.updatedRows,
        ignoredRows: sheet.ignoredRows,
      }
    : undefined;

  if (dryRun) {
    const results: ResultRow[] = [
      ...actions.map((a) => toPlannedRow(a)),
      ...invalid,
    ];
    return NextResponse.json({
      ok: true,
      dryRun: true,
      summary: summarize(results),
      ...(sheetInfo ? { sheet: sheetInfo } : {}),
      results,
    });
  }

  /* 순서대로 하나씩 — 같은 배치에서 방금 만든 행에 다음 초안이 붙어야 하므로 병렬로 돌리지 않는다 */
  const idByKey = new Map<string, string>();
  const results: ResultRow[] = [];
  for (const a of actions) {
    try {
      results.push(await execute(a, idByKey));
    } catch (e) {
      results.push({ org: a.lead.org, orgKey: a.orgKey, action: "error", reason: errMessage(e) });
    }
  }
  results.push(...invalid);

  const summary = summarize(results);
  const clean = results.every((r) => r.action === "create" || r.action === "merge" || r.action === "already");
  return NextResponse.json(
    { ok: clean, summary, ...(sheetInfo ? { sheet: sheetInfo } : {}), results },
    { status: clean ? 200 : 207 }
  );
}

/**
 * 묶음별로 이미 활동 기록이 있는 리드 id. 꼬리표 모양은 BATCH_PATTERN 으로 좁혀져 있어 LIKE 와일드카드가 섞이지 않는다.
 * 테이블이 없으면(마이그레이션 전) 위의 quotes 조회가 먼저 503 을 낸다.
 */
async function loadBatchDone(batches: string[]): Promise<Map<string, Set<string>>> {
  const done = new Map<string, Set<string>>();
  for (const b of batches) {
    const { data, error } = await supabaseAdmin
      .from("lead_activities")
      .select("quote_id")
      .eq("actor", ACTOR)
      .like("body", `%${batchTag(b)}%`);
    if (error) throw error;
    const ids = new Set((data ?? []).map((r) => r.quote_id as string));
    // 행은 만들었는데 활동 기록만 실패한 경우 — 꼬리표 기록이 없어도 그 묶음으로 만든 행이면 이미 들어간 것이다
    const { data: made, error: madeErr } = await supabaseAdmin
      .from("quotes")
      .select("id")
      .eq("outreach->>batch", b);
    if (madeErr) throw madeErr;
    for (const r of made ?? []) ids.add(r.id as string);
    done.set(b, ids);
  }
  return done;
}

/**
 * 건수 대조 — GET /api/admin/outreach/intake?batch=papertoy-weekly:2026-11-30
 * 그 묶음으로 남은 활동 기록 수(records)와 기관 수(total, 새로 만든 것 / 기존 행에 합친 것).
 * 엑셀 한 행 = 활동 기록 한 줄이므로 **records 가 엑셀의 신규+갱신 행 수와 같아야 한다.**
 * total 은 그보다 작을 수 있다 — 「문경시」「문경시청」 두 행이 한 기관으로 합쳐지면 행 2 · 기관 1.
 */
export async function GET(req: Request) {
  if (!workerTokenMatches(req)) {
    const guard = await requireAdminApi();
    if (guard) return guard;
  }
  const batch = new URL(req.url).searchParams.get("batch")?.trim() ?? "";
  if (!BATCH_PATTERN.test(batch)) {
    return NextResponse.json({ error: "batch 가 필요합니다 (예: papertoy-weekly:2026-11-30)." }, { status: 400 });
  }

  const { data, error } = await supabaseAdmin
    .from("lead_activities")
    .select("quote_id, body")
    .eq("actor", ACTOR)
    .like("body", `%${batchTag(batch)}%`);
  if (error) {
    const status = isDbUnavailableError(error) ? 503 : 500;
    return NextResponse.json({ error: errMessage(error).slice(0, 300) }, { status });
  }

  // 리드 하나에 그 묶음 기록은 하나여야 하지만, 혹시 둘이면 기관 수로 센다
  const byQuote = new Map<string, "create" | "merge">();
  for (const r of data ?? []) {
    const kind = String(r.body ?? "").startsWith("발굴 리드 등록") ? "create" : "merge";
    const id = r.quote_id as string;
    if (byQuote.get(id) !== "create") byQuote.set(id, kind);
  }
  const ids = [...byQuote.keys()];
  const orgs: { id: string; org: string; action: "create" | "merge" }[] = [];
  if (ids.length > 0) {
    const { data: qs, error: qErr } = await supabaseAdmin.from("quotes").select("id, org").in("id", ids);
    if (qErr) return NextResponse.json({ error: errMessage(qErr).slice(0, 300) }, { status: 500 });
    const orgById = new Map((qs ?? []).map((q) => [q.id as string, (q.org as string) ?? ""]));
    for (const id of ids) orgs.push({ id, org: orgById.get(id) ?? "", action: byQuote.get(id)! });
  }
  const created = orgs.filter((o) => o.action === "create").length;
  return NextResponse.json({
    ok: true,
    batch,
    records: (data ?? []).length,
    total: orgs.length,
    created,
    merged: orgs.length - created,
    duplicateRecords: (data ?? []).length - orgs.length,
    orgs,
  });
}

function toPlannedRow(a: IntakeAction): ResultRow {
  if (a.kind === "create") return { org: a.lead.org, orgKey: a.orgKey, action: "create" };
  if (a.kind === "merge") {
    return {
      org: a.lead.org,
      orgKey: a.orgKey,
      action: "merge",
      // 빈 id = 같은 배치에서 새로 만들 행
      ...(a.existingId ? { existingId: a.existingId } : { reason: "같은 배치의 새 리드에 합침" }),
    };
  }
  if (a.kind === "already") {
    return { org: a.lead.org, orgKey: a.orgKey, action: "already", existingId: a.existingId, reason: "이 묶음으로 이미 들어감" };
  }
  return { org: a.lead.org, orgKey: a.orgKey, action: "skip", reason: a.reason };
}

/** 응답 집계 — 실행 오류·검증 실패도 skipped 로 센다 (생성·합침이 아닌 건 전부 사람이 봐야 할 것) */
function summarize(results: ResultRow[]) {
  let created = 0;
  let merged = 0;
  let already = 0;
  let skipped = 0;
  for (const r of results) {
    if (r.action === "create") created++;
    else if (r.action === "merge") merged++;
    else if (r.action === "already") already++;
    else skipped++;
  }
  return { created, merged, already, skipped };
}

async function execute(a: IntakeAction, idByKey: Map<string, string>): Promise<ResultRow> {
  const { lead, orgKey } = a;

  if (a.kind === "skip") return { org: lead.org, orgKey, action: "skip", reason: a.reason };
  if (a.kind === "already") {
    return { org: lead.org, orgKey, action: "already", id: a.existingId, reason: "이 묶음으로 이미 들어감" };
  }

  if (a.kind === "create") {
    const at = lead.createdAt ? new Date(lead.createdAt).toISOString() : new Date().toISOString();
    const { data, error } = await supabaseAdmin
      .from("quotes")
      .insert({
        source: "outbound",
        stage: a.stage,
        org: lead.org,
        org_key: orgKey,
        segment: lead.segment ?? null,
        score: lead.score ?? null,
        name: lead.contactName ?? "",
        email: lead.contactEmail ?? "",
        phone: lead.phone ?? "",
        proposal_url: lead.proposalUrl ?? null,
        notes: lead.subject ?? "",
        created_at: at,
        stage_changed_at: at,
        outreach: outreachJson(lead),
      })
      .select("id")
      .single();
    if (error) throw error;
    const id = data.id as string;
    idByKey.set(orgKey, id);

    // 활동 기록은 부가 정보 — 실패해도 리드 행은 이미 생겼으니 결과를 error 로 바꾸지 않는다
    try {
      await addActivity({
        quoteId: id,
        kind: "system",
        body: activityBodyForCreate(lead),
        actor: ACTOR,
        occurredAt: at,
      });
    } catch (e) {
      return { org: lead.org, orgKey, action: "create", id, reason: `활동 기록 실패: ${errMessage(e)}` };
    }
    return { org: lead.org, orgKey, action: "create", id };
  }

  // merge — 같은 배치에서 만든 행이면 실제 id 로 바꿔 끼운다
  const id = a.existingId || idByKey.get(orgKey) || "";
  if (!id) throw new Error("합칠 리드 행이 없습니다 (같은 배치의 생성이 실패함).");

  await addActivity({
    quoteId: id,
    kind: "system",
    body: activityBodyForDraft(lead),
    actor: ACTOR,
    ...(lead.createdAt ? { occurredAt: new Date(lead.createdAt).toISOString() } : {}),
  });

  if (a.updateProposal) {
    const { data: cur, error: readErr } = await supabaseAdmin
      .from("quotes")
      .select("segment, score")
      .eq("id", id)
      .single();
    if (readErr) throw readErr;

    // 사람이 고쳐 둔 분류·점수를 에이전트 값으로 덮지 않는다 — 비어 있을 때만 채운다
    const patch: Record<string, unknown> = {
      proposal_url: lead.proposalUrl,
      outreach: outreachJson(lead),
    };
    if (cur?.segment == null && lead.segment) patch.segment = lead.segment;
    if (cur?.score == null && lead.score != null) patch.score = lead.score;

    const { error: upErr } = await supabaseAdmin.from("quotes").update(patch).eq("id", id);
    if (upErr) throw upErr;
  }

  return { org: lead.org, orgKey, action: "merge", id };
}
