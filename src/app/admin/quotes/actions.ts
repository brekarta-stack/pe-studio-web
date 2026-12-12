"use server";

/**
 * 제작 문의 시트의 인라인 편집용 서버 액션.
 * 모든 액션은 관리자 권한을 확인한 뒤 실행한다.
 * 서버 액션은 프록시·레이아웃을 거치지 않으므로 여기가 유일한 방어선이다.
 */

import { revalidatePath } from "next/cache";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { setQuoteArtist } from "@/lib/assignments";
import { isQuoteStage, STAGE_LABELS } from "@/lib/assignment-types";
import { getAdminEmail, requireAdmin } from "@/lib/session";
import { isManualChannel, manualAcquisition } from "@/lib/quote-types";
import { addActivity } from "@/lib/lead-activities";
import type { ActivityKind } from "@/lib/lead-activity-types";
import { clip, isMissingColumnError, LIMITS, nextClosedAt, SALES_PATHS } from "@/lib/outreach";
import { customerKeyOf } from "@/lib/customer-key";


/** 편집 결과 — 클라이언트가 실패를 사용자에게 보여줄 수 있게 예외 대신 값으로 돌려준다 */
export type ActionResult = { ok: true; warning?: string } | { ok: false; error: string };

function fail(e: unknown): { ok: false; error: string } {
  // PostgREST 오류는 Error 인스턴스가 아니라 {message, code} 객체로 온다
  const msg =
    e instanceof Error
      ? e.message
      : e && typeof e === "object" && typeof (e as { message?: unknown }).message === "string"
        ? (e as { message: string }).message
        : String(e);
  console.error("[admin/quotes] action error:", msg);
  return { ok: false, error: msg };
}

/** 단계·Drop 이 바뀌면 리드가 화면 사이를 옮겨 다니므로 관련 화면을 전부 다시 그린다 */
function revalidateSales(): void {
  for (const p of SALES_PATHS) revalidatePath(p);
}

/**
 * 활동 기록 한 줄 — best-effort.
 * 기록 실패(마이그레이션 전이라 표가 없는 경우 포함)로 본 조치까지 실패시키지 않는다.
 * 단계 변경 자체는 이미 DB 에 반영됐는데 "실패"라고 보이면 운영자가 같은 조치를 반복한다.
 */
async function logActivity(quoteId: string, kind: ActivityKind, body: string): Promise<void> {
  try {
    await addActivity({ quoteId, kind, body, actor: (await getAdminEmail()) ?? "" });
  } catch (e) {
    console.error("[admin/quotes] activity log failed:", e);
  }
}

/**
 * quotes 업데이트 — 새 컬럼(20261013)이 아직 없으면 옛 컬럼만으로 다시 쓴다.
 * 마이그레이션 전에도 콘솔의 단계 변경·Drop 이 계속 동작해야 하기 때문이다.
 */
async function updateQuoteWithFallback(
  id: string,
  full: Record<string, unknown>,
  legacy: Record<string, unknown>
): Promise<void> {
  const { error } = await supabaseAdmin.from("quotes").update(full).eq("id", id);
  if (!error) return;
  if (!isMissingColumnError(error)) throw error;
  const { error: legacyErr } = await supabaseAdmin.from("quotes").update(legacy).eq("id", id);
  if (legacyErr) throw legacyErr;
}

/** 진행 여부 체크박스 토글 */
export async function setQuoteProgress(id: string, value: boolean): Promise<ActionResult> {
  try {
    await requireAdmin();
    const { error } = await supabaseAdmin
      .from("quotes")
      .update({ in_progress: value })
      .eq("id", id);
    if (error) throw error;
    revalidatePath("/admin/quotes");
    revalidatePath("/admin/works");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

/**
 * 진행 단계 변경.
 * stage_changed_at 을 함께 찍고, 완료(delivered·settled)로 들어가면 closed_at 을 남긴다.
 * 완료 단계끼리 옮길 때(납품 → 정산)는 처음 완료된 시각을 유지한다 — 월 집계가 흔들리지 않게.
 * 완료에서 빠져나오면 closed_at 을 비운다(되돌리기).
 */
export async function setQuoteStage(id: string, stage: string): Promise<ActionResult> {
  try {
    await requireAdmin();
    if (!isQuoteStage(stage)) throw new Error(`알 수 없는 단계입니다: ${stage}`);

    // closed_at 이 마이그레이션 전엔 없으므로 * 로 읽는다 (없는 컬럼을 지목하면 읽기부터 실패)
    const { data: current, error: readErr } = await supabaseAdmin
      .from("quotes")
      .select("*")
      .eq("id", id)
      .maybeSingle();
    if (readErr) throw readErr;
    if (!current) throw new Error("문의를 찾을 수 없습니다.");

    const nowDate = new Date();
    await updateQuoteWithFallback(
      id,
      {
        stage,
        stage_changed_at: nowDate.toISOString(),
        closed_at: nextClosedAt(current.closed_at as string | null | undefined, stage, nowDate),
      },
      { stage }
    );

    if (current.stage !== stage) {
      const prevStage: unknown = current.stage;
      const prevLabel = isQuoteStage(prevStage) ? STAGE_LABELS[prevStage] : String(prevStage ?? "—");
      await logActivity(id, "stage", `${prevLabel} → ${STAGE_LABELS[stage]}`);
    }

    revalidateSales();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

/** 담당 아티스트 지정 — artistId 가 빈 문자열이면 배정 해제 */
export async function assignArtist(quoteId: string, artistId: string): Promise<ActionResult> {
  try {
    await requireAdmin();
    await setQuoteArtist(quoteId, artistId || null);
    revalidatePath("/admin/quotes");
    revalidatePath("/admin/works");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

/**
 * Drop(제외) 처리 — 제작 문의 목록에서 빼고 운영 > Drop 으로 보낸다.
 * dropped_at 에 현재 시각을 찍고 사유(lost_reason)를 남긴다.
 * 배정/단계는 건드리지 않아 복구 시 그대로 살아난다.
 */
export async function dropQuote(id: string, reason = ""): Promise<ActionResult> {
  try {
    await requireAdmin();
    const why = clip(reason, LIMITS.reason);
    const droppedAt = new Date().toISOString();
    await updateQuoteWithFallback(
      id,
      { dropped_at: droppedAt, lost_reason: why || null },
      { dropped_at: droppedAt }
    );
    await logActivity(id, "drop", why);
    revalidateSales();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

/** Drop 복구 — dropped_at 을 비워 원래 화면으로 되돌린다 (사유는 이력으로 남겨 둔다) */
export async function restoreQuote(id: string): Promise<ActionResult> {
  try {
    await requireAdmin();
    const { error } = await supabaseAdmin
      .from("quotes")
      .update({ dropped_at: null })
      .eq("id", id);
    if (error) throw error;
    await logActivity(id, "restore", "");
    revalidateSales();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

/**
 * 수동 문의 등록 — 전화·이메일처럼 폼 밖으로 들어온 문의를 관리자가 직접 넣는다.
 *
 * 폼 제출(/api/quote)과 같은 quotes 테이블에 넣으므로 이후 흐름(단계 관리·
 * 아티스트 배정·정산)이 전부 동일하게 굴러간다. 다른 점은 유입정보뿐 —
 * 접수 경로를 acquisition 에 남겨 유입 열에서 "직접 등록 · 전화"로 구분된다.
 *
 * 고객 확인 메일은 보내지 않는다. 이미 통화·메일로 이야기가 오간 건이라
 * 접수 확인 메일이 뜬금없이 가면 곤란하다.
 */
export async function createManualQuote(input: {
  name: string;
  /** 기관·회사명 (선택) — 같은 고객 모아 보기의 키가 된다 */
  org?: string;
  phone: string;
  email: string;
  channel: string;
  product: string;
  quantity: string;
  deliveryDate: string;
  purpose: string;
  notes: string;
}): Promise<ActionResult> {
  try {
    await requireAdmin();

    const name = input.name.trim();
    if (!name) throw new Error("고객 이름을 입력하세요.");

    const phone = input.phone.trim();
    const email = input.email.trim();
    // 둘 다 없으면 나중에 다시 연락할 방법이 없다 — 등록 시점에 막는다
    if (!phone && !email) throw new Error("연락처나 이메일 중 하나는 입력해야 합니다.");

    if (!isManualChannel(input.channel)) throw new Error("접수 경로를 선택하세요.");

    const org = clip(input.org ?? "", LIMITS.org);
    const { data: inserted, error } = await supabaseAdmin.from("quotes").insert({
      name,
      phone,
      email,
      product: input.product.trim(),
      quantity: input.quantity.trim(),
      delivery_date: input.deliveryDate.trim(),
      purpose: input.purpose.trim(),
      notes: input.notes.trim(),
      // 폼 전용 항목들은 비워 둔다 — 상담하며 시트에서 채워 나간다
      custom_design: "",
      color_request: "",
      stage: "new",
      acquisition: manualAcquisition(input.channel),
    }).select("id").single();
    if (error) throw error;

    /* 기관명·고객 키는 별도 update — 컬럼(20261013)이 없어도 등록 자체는 성공하게 */
    const orgKey = customerKeyOf({ org, email });
    if (inserted?.id && (org || orgKey)) {
      const { error: keyErr } = await supabaseAdmin
        .from("quotes")
        .update({ org: org || null, org_key: orgKey || null })
        .eq("id", inserted.id);
      if (keyErr) {
        console.warn("[admin/quotes] 기관명·고객 키 미저장:", keyErr.message);
        revalidatePath("/admin/quotes");
        revalidatePath("/admin");
        // 문의는 등록됐다 — 실패로 돌려주면 같은 문의를 또 넣는다. 기관명만 다시 적게 알린다
        return {
          ok: true,
          warning: `문의는 등록했지만 기관명을 저장하지 못했습니다. 행을 펼쳐 기관명을 다시 적어 주세요. (${keyErr.message})`,
        };
      }
    }

    revalidatePath("/admin/quotes");
    revalidatePath("/admin");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

/**
 * 문의 영구 삭제 — 되돌릴 수 없다.
 *
 * 안전장치 둘:
 *  1) Drop 처리된 건(dropped_at 있음)만 지운다. 진행 중인 리드를 실수로
 *     날리는 경로를 아예 만들지 않는다 — 지우려면 먼저 Drop 해야 한다.
 *  2) 배정이 붙어 있으면 거부한다. assignments 는 quote_id 에 ON DELETE CASCADE 라
 *     그냥 지우면 작업비·지급 기록까지 조용히 함께 사라진다. 정산 이력이
 *     말없이 없어지는 건 막아야 한다.
 *
 * 주 용도는 테스트 제출·스팸 정리다.
 */
export async function deleteQuoteForever(id: string): Promise<ActionResult> {
  try {
    await requireAdmin();

    const { data: row, error: readErr } = await supabaseAdmin
      .from("quotes")
      .select("id, name, dropped_at")
      .eq("id", id)
      .maybeSingle();
    if (readErr) throw readErr;
    if (!row) throw new Error("문의를 찾을 수 없습니다. (이미 삭제되었을 수 있습니다)");
    if (!row.dropped_at) {
      throw new Error("Drop 처리된 문의만 삭제할 수 있습니다. 먼저 Drop 하세요.");
    }

    const { count, error: countErr } = await supabaseAdmin
      .from("assignments")
      .select("id", { count: "exact", head: true })
      .eq("quote_id", id);
    // assignments 테이블이 없는 환경이면 확인을 건너뛴다 (배정 자체가 존재할 수 없다)
    if (!countErr && (count ?? 0) > 0) {
      throw new Error(
        `배정된 작업이 ${count}건 있어 삭제할 수 없습니다. 작업 관리에서 배정을 먼저 삭제하세요.`
      );
    }

    const { error } = await supabaseAdmin.from("quotes").delete().eq("id", id);
    if (error) throw error;

    revalidatePath("/admin/drops");
    revalidatePath("/admin/quotes");
    revalidatePath("/admin");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

/**
 * 기관·회사명 지정 — 인바운드 문의에 운영자가 기관명을 적는다.
 *
 * 폼에는 기관명 칸이 없어 인바운드의 고객 키는 메일에서 나온다(개인 메일이면 주소 단위).
 * 기관명을 적으면 키가 정규화 기관명으로 바뀌어 아웃바운드·다른 문의와 같은 기관으로 묶인다.
 * 비우면 메일에서 다시 만든다.
 */
export async function setQuoteOrg(id: string, orgInput: string): Promise<ActionResult> {
  try {
    await requireAdmin();
    const org = clip(orgInput, LIMITS.org);

    const { data: row, error: readErr } = await supabaseAdmin
      .from("quotes")
      .select("id, org, email, source")
      .eq("id", id)
      .maybeSingle();
    if (readErr) throw readErr;
    if (!row) throw new Error("문의를 찾을 수 없습니다.");
    // 아웃바운드 건의 기관명 키는 중복 제안 판정에 쓰인다 — 비우면 같은 기관에 또 제안하게 된다
    if (!org && row.source === "outbound") {
      throw new Error("제안 영업에서 온 건은 기관명을 비울 수 없습니다.");
    }

    const orgKey = customerKeyOf({ org, email: row.email as string | null });
    const { error } = await supabaseAdmin
      .from("quotes")
      .update({ org: org || null, org_key: orgKey || null })
      .eq("id", id);
    if (error) throw error;

    if (((row.org as string | null) ?? "") !== org) {
      await logActivity(id, "system", org ? `기관명: ${org}` : "기관명을 비움");
    }
    revalidateSales();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

/** 고객 키 채우기 결과 */
export type BackfillResult = { ok: true; updated: number; skipped: number } | { ok: false; error: string };

/**
 * 고객 키가 빈 옛 문의에 키를 채운다 — 이미 키가 있는 건은 건드리지 않는다(아웃바운드 키 보존).
 * 여러 번 눌러도 안전하다(빈 건만 다룬다). 기관명·메일이 모두 없는 건은 건너뛴다.
 */
export async function backfillCustomerKeys(): Promise<BackfillResult> {
  try {
    await requireAdmin();
    // id 순으로 끝까지 훑는다 — 키를 만들 수 없는 행이 앞쪽 한도를 채워도 뒤의 행까지 닿게
    const PAGE = 1000;
    const data: { id: string; org: string | null; email: string | null }[] = [];
    for (let lastId = ""; ; ) {
      let q = supabaseAdmin.from("quotes").select("id, org, email").is("org_key", null).order("id").limit(PAGE);
      if (lastId) q = q.gt("id", lastId);
      const { data: page, error } = await q;
      if (error) throw error;
      data.push(...(page ?? []));
      if (!page || page.length < PAGE) break;
      lastId = page[page.length - 1].id as string;
    }

    // 같은 키끼리 모아 한 번에 쓴다 — 행마다 왕복하면 수백 건에서 액션이 느려진다
    const idsByKey = new Map<string, string[]>();
    let skipped = 0;
    for (const r of data) {
      const key = customerKeyOf({ org: r.org as string | null, email: r.email as string | null });
      if (!key) {
        skipped++;
        continue;
      }
      const ids = idsByKey.get(key);
      if (ids) ids.push(r.id as string);
      else idsByKey.set(key, [r.id as string]);
    }

    let updated = 0;
    // id 목록이 주소(URL)에 실리므로 한 요청에 너무 많이 싣지 않는다
    const CHUNK = 200;
    for (const [key, ids] of idsByKey) {
      for (let i = 0; i < ids.length; i += CHUNK) {
        const chunk = ids.slice(i, i + CHUNK);
        // 사이에 다른 경로가 키를 채웠으면 덮어쓰지 않는다
        const { error: upErr } = await supabaseAdmin
          .from("quotes")
          .update({ org_key: key })
          .in("id", chunk)
          .is("org_key", null);
        if (upErr) throw upErr;
        updated += chunk.length;
      }
    }

    revalidateSales();
    return { ok: true, updated, skipped };
  } catch (e) {
    return fail(e);
  }
}
