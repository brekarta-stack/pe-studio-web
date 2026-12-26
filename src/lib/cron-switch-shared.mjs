/**
 * 서버 크론 스위치의 순수 규칙 (2026-12-01) — 라우트와 시험이 함께 쓴다.
 * cc 「자동화」 스위치로 켜고 끄는 크론 id. 여기 없는 id 는 받지 않는다.
 */
export const CRON_SWITCH_IDS = Object.freeze(["blog-publish", "job-alerts", "cc-metrics", "cc-funnel"]);

/** 표 한 줄 → 켜져 있나. 줄이 없거나 enabled 가 false 가 아니면 켬(fail-open). */
export function isEnabled(row) {
  return row?.enabled !== false;
}

/** POST 본문 검사 → { id, enabled } 또는 null */
export function parseSwitch(body) {
  if (!body || typeof body !== "object") return null;
  const { id, enabled } = body;
  if (typeof id !== "string" || !CRON_SWITCH_IDS.includes(id) || typeof enabled !== "boolean") return null;
  return { id, enabled };
}
