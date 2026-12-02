/**
 * cc(업무 관제) 지표 연결로 보낼 값 — 순수 함수 (DB 접근 없음, 시험 대상).
 *
 * cc 「방향」 화면의 페이퍼크래프트 칸이 이 숫자를 현황으로 보인다. 규격: https://cc-opal-seven.vercel.app/api/v1/metrics/guide
 * 숫자의 뜻은 관리자 화면과 같다 (2026-12-02 대표님 결정):
 *   · 매출(revenue)  = summarizeMonth().revenue — 대시보드 「이번 달 매출」·월 정산과 같은 계산.
 *                      공급가액(부가세 별도), 납기의 달(없으면 배정 생성일의 달), 취소 배정 제외.
 *   · 프로젝트 진행 수(projects) = /admin/quotes 의 「진행 중 N건」 — Drop 이 아닌 활성 단계의 문의.
 * 매번 지난해 1월부터 이번 달까지를 다시 보낸다(cc 가 달마다 덮어쓴다 — 납기·금액을 고치면 따라가고,
 * 12월 마지막 실행 뒤에 고친 지난해 값도 새해 실행이 채운다. 올해만 보내면 그 값이 영영 빠진다).
 * 다음 달부터의 납기 매출은 보내지 않는다(cc 는 다음 달보다 뒤의 달을 받지 않고, 아직 오지 않은 달은 실적이 아니다).
 */
import { isActiveStage } from "./assignment-types.ts";
import type { AssignmentView } from "./assignment-types.ts";
import { kstMonthKey } from "./kst.ts";
import { summarizeMonth } from "./settlement.ts";

export type CcPoint = { metric: "revenue" | "projects"; period: string; value: number };
export type QuoteStageRow = { stage: unknown; dropped_at: unknown };

/** 진행 중인 문의 수 — /admin/quotes 의 활성 큐와 같은 조건 */
export function countActiveQuotes(quotes: QuoteStageRow[]): number {
  return quotes.filter((q) => !q.dropped_at && isActiveStage(q.stage)).length;
}

/** ?year= 값 → 보낼 해. 없으면 올해. 2013(창업)~올해 밖이거나 숫자가 아니면 null */
export function parseYear(raw: string | null, now: Date): number | null {
  const current = Number(kstMonthKey(now).slice(0, 4));
  if (raw === null || raw === "") return current;
  if (!/^\d{4}$/.test(raw)) return null;
  const year = Number(raw);
  return year >= 2013 && year <= current ? year : null;
}

/** ?year= 값 → 보낼 해들. 없으면 지난해와 올해(크론이 하는 일), 있으면 그해 하나(더 옛 해 채우기). 틀린 값이면 null */
export function sendYears(raw: string | null, now: Date): number[] | null {
  const current = Number(kstMonthKey(now).slice(0, 4));
  if (raw === null || raw === "") return [current - 1, current];
  const year = parseYear(raw, now);
  return year === null ? null : [year];
}

/** 여러 해의 값을 한 요청으로. 같은 (지표·달)이 겹치지 않는다 — 진행 수는 올해의 이번 달 칸 하나뿐이다 */
export function ccPointsForYears(assignments: AssignmentView[], quotes: QuoteStageRow[], now: Date, years: number[]): CcPoint[] {
  return years.flatMap((year) => ccMetricPoints(assignments, quotes, now, year));
}

/** 그해에 보낼 값. 올해면 이번 달까지의 매출 + 이번 달 칸의 진행 수, 지난해면 열두 달의 매출만 */
export function ccMetricPoints(assignments: AssignmentView[], quotes: QuoteStageRow[], now: Date, year: number): CcPoint[] {
  const thisMonth = kstMonthKey(now);
  const current = Number(thisMonth.slice(0, 4));
  if (year > current) return [];
  const through = year === current ? Number(thisMonth.slice(5, 7)) : 12;
  const points: CcPoint[] = [];
  for (let month = 1; month <= through; month += 1) {
    const period = `${year}-${String(month).padStart(2, "0")}`;
    points.push({ metric: "revenue", period, value: Math.round(summarizeMonth(assignments, period).revenue) });
  }
  if (year === current) points.push({ metric: "projects", period: thisMonth, value: countActiveQuotes(quotes) });
  return points;
}
