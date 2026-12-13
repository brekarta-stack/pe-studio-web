import "server-only";
import { supabaseAdmin } from "./supabase-admin";
import { CRON_SWITCH_IDS, isEnabled } from "./cron-switch-shared.mjs";

/**
 * 서버 크론 켜기 (2026-12-01, supabase/migrations/20261201_cron_switches.sql).
 * 크론 라우트가 Vercel 크론으로 불렸을 때 부른다. 표가 없거나 3초 안에 답이 없거나 오류면 **켬** — 스위치 고장이 크론을 멈추지 않게.
 */
export async function cronEnabled(id: string): Promise<boolean> {
  try {
    const { data, error } = await supabaseAdmin
      .from("cron_switches")
      .select("enabled")
      .eq("id", id)
      .abortSignal(AbortSignal.timeout(3000))
      .maybeSingle();
    if (error) return true;
    return isEnabled(data);
  } catch {
    return true;
  }
}

export type CronSwitchRow = { id: string; enabled: boolean };

/** 허용된 크론마다 지금 켜기(줄이 없으면 켬). 표를 못 읽으면 던진다 — 맥이 「모름」으로 다룬다. */
export async function listCronSwitches(): Promise<CronSwitchRow[]> {
  const { data, error } = await supabaseAdmin.from("cron_switches").select("id, enabled");
  if (error) throw new Error(error.message);
  const byId = new Map((data ?? []).map((r: { id: string; enabled: boolean }) => [r.id, r]));
  return CRON_SWITCH_IDS.map((id: string) => ({ id, enabled: isEnabled(byId.get(id)) }));
}

/** 켜기를 바꾸고 다시 읽은 값을 돌려준다. */
export async function setCronEnabled(id: string, enabled: boolean): Promise<boolean> {
  const now = new Date().toISOString();
  const { error } = await supabaseAdmin.from("cron_switches").upsert({ id, enabled, enabled_at: now, updated_at: now }, { onConflict: "id" });
  if (error) throw new Error(error.message);
  const { data, error: readError } = await supabaseAdmin.from("cron_switches").select("enabled").eq("id", id).maybeSingle();
  if (readError) throw new Error(readError.message);
  return isEnabled(data);
}
