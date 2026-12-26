/**
 * 유입·클릭 분석 — 공용 타입 / 유입출처 파싱 / 집계 헬퍼
 *
 * 이 파일은 서버에서만 의미가 있다 (브라우저 번들에는 포함 X):
 *   · parseAcquisition  → POST /api/track 에서 referrer/utm 을 source/medium 으로 변환
 *   · summarize…        → /admin/analytics 페이지에서 행 배열을 집계
 *
 * 외부 분석 도구(GA 등) 없이 자체 수집한다. 개인정보(IP·UA)는 저장하지 않는다.
 */

/* ───────────────────────── 타입 ───────────────────────── */

export type AnalyticsEventType = "pageview" | "click" | "dwell";

/** 브라우저가 /api/track 으로 보내는 페이로드 */
export interface TrackPayload {
  type: AnalyticsEventType;
  path: string;
  referrer?: string;
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  /** 광고 검색 키워드 (utm_term) */
  utmTerm?: string;
  /** Google Ads 클릭 ID (자동 태깅) */
  gclid?: string;
  /** UTM 미설정 광고 클릭 힌트 ('google' | 'naver') */
  adHint?: string;
  label?: string;
  href?: string;
  /** 'dwell' 이벤트의 페이지 체류 시간(ms) */
  durationMs?: number;
  sessionId?: string;
  device?: "mobile" | "desktop";
}

/** analytics_events 한 행에서 집계에 쓰는 칸 (snake_case, Supabase 반환 형태) */
export interface AnalyticsRow {
  type: string;
  path: string;
  source: string | null;
  medium: string | null;
  utm_campaign: string | null;
  /** 방문 검색어 (광고 utm_term 또는 referrer 검색 쿼리) */
  keyword: string | null;
  label: string | null;
  href: string | null;
  duration_ms: number | null;
  session_id: string | null;
  device: string | null;
  created_at: string;
}

export interface Acquisition {
  source: string;
  medium: string;
}

/* ─────────────────── 유입출처 파싱 ─────────────────── */

/** 검색엔진 — 호스트 라벨에 이 토큰이 있으면 organic 으로 분류 */
const SEARCH_TOKENS: Record<string, string> = {
  google: "google",
  naver: "naver",
  daum: "daum",
  bing: "bing",
  yahoo: "yahoo",
  duckduckgo: "duckduckgo",
  baidu: "baidu",
  yandex: "yandex",
  zum: "zum",
  ecosia: "ecosia",
};

/** 소셜/메신저 — 호스트 라벨에 이 토큰이 있으면 social 로 분류 */
const SOCIAL_TOKENS: Record<string, string> = {
  instagram: "instagram",
  facebook: "facebook",
  youtube: "youtube",
  twitter: "twitter",
  threads: "threads",
  linkedin: "linkedin",
  tiktok: "tiktok",
  pinterest: "pinterest",
  kakaostory: "kakaostory",
  band: "band",
};

/** 짧아서 라벨 매칭이 위험한 호스트는 정확히 일치로 처리 */
function matchSpecialHost(bare: string): Acquisition | null {
  if (bare === "x.com" || bare.endsWith(".x.com") || bare === "t.co")
    return { source: "twitter", medium: "social" };
  if (bare === "youtu.be") return { source: "youtube", medium: "social" };
  if (bare === "fb.com" || bare === "fb.me") return { source: "facebook", medium: "social" };
  return null;
}

/** utm_medium 정규화 — 유료광고 계열(cpc/ppc/paid…)은 'cpc'(=광고)로 통일 */
function normalizeMedium(m?: string | null): string {
  const v = (m ?? "").trim().toLowerCase();
  if (!v) return "";
  if (/^(cpc|ppc|paid|paidsearch|paid-search|paid_search|sa|cpm|display|banner|ad|ads)$/.test(v))
    return "cpc";
  return v.slice(0, 60);
}

/**
 * referrer + UTM(+광고 클릭 식별자) → { source, medium }.
 * 우선순위: UTM > 광고클릭(gclid/adHint) > 직접유입 > 내부이동 > 소셜 > 검색엔진 > referral.
 */
export function parseAcquisition(opts: {
  referrer?: string | null;
  utmSource?: string | null;
  utmMedium?: string | null;
  /** Google Ads 자동 태깅 클릭 ID */
  gclid?: string | null;
  /** UTM 미설정 광고 클릭 힌트 ('google' | 'naver') */
  adHint?: string | null;
  siteHost?: string | null;
}): Acquisition {
  const { referrer, utmSource, utmMedium, gclid, adHint, siteHost } = opts;

  // 1) UTM 태그가 있으면 최우선 (유료광고 medium 은 'cpc'(광고)로 통일)
  if (utmSource && utmSource.trim()) {
    return {
      source: utmSource.trim().toLowerCase().slice(0, 60),
      medium: normalizeMedium(utmMedium) || "campaign",
    };
  }

  // 2) UTM 없이도 광고 클릭 식별 (구글애즈 gclid / 네이버·구글 광고 파라미터)
  if (gclid && gclid.trim()) return { source: "google", medium: "cpc" };
  if (adHint === "google") return { source: "google", medium: "cpc" };
  if (adHint === "naver") return { source: "naver", medium: "cpc" };

  // 2) referrer 가 없으면 직접 유입 (북마크/주소 직접입력/앱 등)
  if (!referrer || !referrer.trim()) return { source: "direct", medium: "direct" };

  let host = "";
  try {
    host = new URL(referrer).hostname.toLowerCase();
  } catch {
    return { source: "direct", medium: "direct" };
  }
  if (!host) return { source: "direct", medium: "direct" };

  const bare = host.replace(/^www\./, "");

  // 3) 같은 사이트에서 온 이동 → 내부 이동
  if (siteHost) {
    const sh = siteHost.replace(/^www\./, "");
    if (bare === sh || bare.endsWith("." + sh)) {
      return { source: "direct", medium: "internal" };
    }
  }

  // 4) 짧은 특수 호스트 (x.com 등)
  const special = matchSpecialHost(bare);
  if (special) return special;

  const labels = bare.split(".");

  // 5) 소셜 (검색보다 먼저 — blog.naver 같은 케이스 회피)
  for (const token in SOCIAL_TOKENS) {
    if (labels.includes(token)) return { source: SOCIAL_TOKENS[token], medium: "social" };
  }

  // 6) 검색엔진
  for (const token in SEARCH_TOKENS) {
    if (labels.includes(token)) return { source: SEARCH_TOKENS[token], medium: "organic" };
  }

  // 7) 그 외 외부 사이트 → referral (호스트명 그대로)
  return { source: bare.slice(0, 60), medium: "referral" };
}

/**
 * referrer URL 에서 검색어 추출 시도.
 * 주의: 구글·네이버 등 대부분의 검색엔진은 개인정보 보호로 검색어를 referrer 에
 * 더 이상 싣지 않는다 → 대개 빈 문자열. 검색어가 남아 있는 일부 경로만 잡힌다.
 * (광고 키워드는 utm_term 으로 별도 수집한다.)
 */
const SEARCH_QUERY_KEYS = ["q", "query", "keyword", "wd", "text", "kw", "search"];
export function parseSearchKeyword(referrer?: string | null): string {
  if (!referrer || !referrer.trim()) return "";
  try {
    const sp = new URL(referrer).searchParams;
    for (const k of SEARCH_QUERY_KEYS) {
      const v = sp.get(k);
      if (v && v.trim()) return v.trim().slice(0, 120);
    }
  } catch {
    /* noop */
  }
  return "";
}

/* ─────────────────── 집계 헬퍼 (admin) ─────────────────── */

export interface Counted {
  key: string;
  count: number;
}

export interface SourceStat {
  source: string;
  medium: string;
  sessions: number;
}

export interface KeywordStat {
  keyword: string;
  medium: string; // 'cpc'(광고) | 'organic'(검색) 등
  sessions: number;
}

export interface ClickStat {
  label: string;
  href: string | null;
  count: number;
}

export interface DailyStat {
  date: string; // 버킷 키 (YYYY-MM-DD 또는 YYYY-MM)
  label: string; // 차트 X축 표시 라벨 (예: "6/15" 또는 "26.6")
  pageviews: number;
  sessions: number;
}

/** summarize 추이 차트의 구간/단위 */
export interface TrendWindow {
  from: number; // UTC ms (포함)
  to: number; // UTC ms (포함)
  unit: "day" | "month";
}

export interface PageStat {
  key: string; // path
  count: number; // pageviews
  avgDwellMs: number; // 평균 체류 시간 (dwell 이벤트 기반, 없으면 0)
}

/** 한 방문(세션)의 이동 흐름 */
export interface Journey {
  sessionId: string;
  source: string;
  medium: string;
  device: string | null;
  pages: string[]; // 방문 순서대로의 경로
  pageCount: number;
  durationMs: number; // 세션 체류 시간
  startedAt: string;
}

export interface AnalyticsSummary {
  totalPageviews: number;
  totalSessions: number;
  totalClicks: number;
  avgSessionMs: number; // 평균 세션 체류 시간
  avgPageMs: number; // 평균 페이지 체류 시간
  sources: SourceStat[];
  keywords: KeywordStat[]; // 검색 키워드별 세션 수 (광고 utm_term + 자연검색)
  topPages: PageStat[];
  topClicks: ClickStat[];
  daily: DailyStat[];
  journeys: Journey[]; // 최근 방문 흐름
  campaigns: Counted[]; // UTM 캠페인별 세션 수 (광고/캠페인 효과 추적)
}

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

/* ── KST 기준 날짜 헬퍼 ── */
const pad2 = (n: number) => String(n).padStart(2, "0");
function kstParts(ms: number) {
  const k = new Date(ms + KST_OFFSET_MS);
  return { y: k.getUTCFullYear(), m: k.getUTCMonth() + 1, d: k.getUTCDate() };
}
function kstYmd(ms: number): string {
  const { y, m, d } = kstParts(ms);
  return `${y}-${pad2(m)}-${pad2(d)}`;
}
function kstYm(ms: number): string {
  const { y, m } = kstParts(ms);
  return `${y}-${pad2(m)}`;
}
/** KST 기준 그 날의 자정(UTC ms) */
function kstDayStartMs(ms: number): number {
  return Math.floor((ms + KST_OFFSET_MS) / 86400000) * 86400000 - KST_OFFSET_MS;
}

/** [from,to] 구간을 일/월 버킷으로 나눠 pageview·세션 추이 생성 (KST, 빈 버킷 0 포함) */
function buildTrend(pageviews: AnalyticsRow[], w: TrendWindow): DailyStat[] {
  const CAP = 120; // 버킷 과다 방지 (가장 최근 CAP개만)
  const buckets: { key: string; label: string }[] = [];
  if (w.unit === "day") {
    for (let cur = kstDayStartMs(w.from); cur <= w.to; cur += 86400000) {
      const { m, d } = kstParts(cur);
      buckets.push({ key: kstYmd(cur), label: `${m}/${d}` });
    }
  } else {
    let { y, m } = kstParts(w.from);
    const end = kstParts(w.to);
    while (y < end.y || (y === end.y && m <= end.m)) {
      buckets.push({ key: `${y}-${pad2(m)}`, label: `${String(y).slice(2)}.${m}` });
      m++;
      if (m > 12) {
        m = 1;
        y++;
      }
    }
  }
  const recent = buckets.length > CAP ? buckets.slice(buckets.length - CAP) : buckets;

  const pv = new Map<string, number>();
  const sess = new Map<string, Set<string>>();
  for (const r of pageviews) {
    const t = Date.parse(r.created_at);
    if (Number.isNaN(t)) continue;
    const key = w.unit === "day" ? kstYmd(t) : kstYm(t);
    pv.set(key, (pv.get(key) ?? 0) + 1);
    if (r.session_id) {
      if (!sess.has(key)) sess.set(key, new Set());
      sess.get(key)!.add(r.session_id);
    }
  }
  return recent.map((b) => ({
    date: b.key,
    label: b.label,
    pageviews: pv.get(b.key) ?? 0,
    sessions: sess.get(b.key)?.size ?? 0,
  }));
}

/** 기간 조회 결과 (Supabase 쿼리 범위 + 추이 단위 + 표시 라벨) */
export interface ResolvedPeriod {
  fromISO: string;
  toISO: string;
  unit: "day" | "month";
  label: string;
  kind: "default" | "month" | "preset" | "custom";
}

/**
 * searchParams → 조회 구간/단위/표시 라벨 (KST 기준).
 * 우선순위: 사용자지정(from+to) > 특정 월(month) > 프리셋(preset) > 기본(이번 달).
 */
export function resolvePeriod(
  p: { month?: string; from?: string; to?: string; preset?: string },
  nowMs: number,
): ResolvedPeriod {
  const DAY = 86400000;
  const iso = (ms: number) => new Date(ms).toISOString();
  const monthStartMs = (y: number, m: number) => Date.UTC(y, m - 1, 1) - KST_OFFSET_MS; // m: 1-12
  const dayStartMs = (ymd: string) => {
    const [y, m, d] = ymd.split("-").map(Number);
    return Date.UTC(y, m - 1, d) - KST_OFFSET_MS;
  };
  const now = kstParts(nowMs);

  // 1) 사용자 지정 기간
  if (
    p.from &&
    p.to &&
    /^\d{4}-\d{2}-\d{2}$/.test(p.from) &&
    /^\d{4}-\d{2}-\d{2}$/.test(p.to)
  ) {
    const [lo, hi] = p.from <= p.to ? [p.from, p.to] : [p.to, p.from]; // YYYY-MM-DD 문자열 비교=시간순
    const fromMs = dayStartMs(lo);
    const toMs = Math.min(dayStartMs(hi) + DAY - 1, nowMs);
    const span = (toMs - fromMs) / DAY;
    return {
      fromISO: iso(fromMs),
      toISO: iso(toMs),
      unit: span > 92 ? "month" : "day",
      label: `${lo} ~ ${hi}`,
      kind: "custom",
    };
  }

  // 2) 특정 월
  if (p.month && /^\d{4}-\d{2}$/.test(p.month)) {
    const [y, m] = p.month.split("-").map(Number);
    const fromMs = monthStartMs(y, m);
    const toMs = Math.min(monthStartMs(y, m + 1) - 1, nowMs);
    return { fromISO: iso(fromMs), toISO: iso(toMs), unit: "day", label: `${y}년 ${m}월`, kind: "month" };
  }

  // 3) 프리셋
  switch (p.preset) {
    case "7d":
      return { fromISO: iso(nowMs - 7 * DAY), toISO: iso(nowMs), unit: "day", label: "최근 7일", kind: "preset" };
    case "30d":
      return { fromISO: iso(nowMs - 30 * DAY), toISO: iso(nowMs), unit: "day", label: "최근 30일", kind: "preset" };
    case "90d":
      return { fromISO: iso(nowMs - 90 * DAY), toISO: iso(nowMs), unit: "day", label: "최근 90일", kind: "preset" };
    case "year":
      return { fromISO: iso(monthStartMs(now.y, 1)), toISO: iso(nowMs), unit: "month", label: `${now.y}년 전체`, kind: "preset" };
    case "all":
      return { fromISO: iso(Date.UTC(2020, 0, 1) - KST_OFFSET_MS), toISO: iso(nowMs), unit: "month", label: "전체 기간", kind: "preset" };
  }

  // 4) 기본 = 이번 달 (월별)
  return { fromISO: iso(monthStartMs(now.y, now.m)), toISO: iso(nowMs), unit: "day", label: `${now.y}년 ${now.m}월`, kind: "default" };
}

function topN(map: Map<string, number>, n: number): Counted[] {
  return [...map.entries()]
    .map(([key, count]) => ({ key, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, n);
}

/**
 * analytics_events 행 배열 → 대시보드 집계.
 * @param rows  조회된 행 (기간 필터는 호출 측에서 적용)
 * @param trend 추이 차트 구간/단위 (일·월 버킷)
 */
export function summarize(rows: AnalyticsRow[], trend: TrendWindow): AnalyticsSummary {
  const pageviews = rows.filter((r) => r.type === "pageview");
  const clicks = rows.filter((r) => r.type === "click");

  const sessionIds = new Set<string>();
  for (const r of pageviews) if (r.session_id) sessionIds.add(r.session_id);

  /* 유입 출처: 세션 단위로 집계 (세션의 대표 source/medium/campaign 1개) */
  const sessionAcq = new Map<
    string,
    { source: string; medium: string; campaign: string; keyword: string }
  >();
  for (const r of pageviews) {
    const sid = r.session_id ?? `anon-${r.created_at}`;
    if (!sessionAcq.has(sid)) {
      sessionAcq.set(sid, {
        source: r.source || "direct",
        medium: r.medium || "direct",
        campaign: (r.utm_campaign || "").trim(),
        keyword: (r.keyword || "").trim(),
      });
    }
  }
  const sourceMap = new Map<string, SourceStat>();
  const campaignMap = new Map<string, number>();
  const keywordMap = new Map<string, KeywordStat>();
  for (const { source, medium, campaign, keyword } of sessionAcq.values()) {
    const key = `${source}|${medium}`;
    const cur = sourceMap.get(key);
    if (cur) cur.sessions += 1;
    else sourceMap.set(key, { source, medium, sessions: 1 });
    if (campaign) campaignMap.set(campaign, (campaignMap.get(campaign) ?? 0) + 1);
    if (keyword) {
      const kc = keywordMap.get(keyword);
      if (kc) kc.sessions += 1;
      else keywordMap.set(keyword, { keyword, medium, sessions: 1 });
    }
  }
  const sources = [...sourceMap.values()].sort((a, b) => b.sessions - a.sessions);
  const campaigns = topN(campaignMap, 12);
  const keywords = [...keywordMap.values()]
    .sort((a, b) => b.sessions - a.sessions)
    .slice(0, 20);

  /* 페이지별 체류 시간 (dwell 이벤트 평균) */
  const dwells = rows.filter((r) => r.type === "dwell" && (r.duration_ms ?? 0) > 0);
  const pageDwell = new Map<string, { total: number; n: number }>();
  for (const r of dwells) {
    const p = r.path || "/";
    const cur = pageDwell.get(p) ?? { total: 0, n: 0 };
    cur.total += r.duration_ms ?? 0;
    cur.n += 1;
    pageDwell.set(p, cur);
  }

  /* 인기 페이지: pageview 경로별 카운트 + 평균 체류 */
  const pageMap = new Map<string, number>();
  for (const r of pageviews) {
    const p = r.path || "/";
    pageMap.set(p, (pageMap.get(p) ?? 0) + 1);
  }
  const topPages: PageStat[] = topN(pageMap, 12).map((c) => {
    const d = pageDwell.get(c.key);
    return { key: c.key, count: c.count, avgDwellMs: d ? Math.round(d.total / d.n) : 0 };
  });

  /* 클릭 순위: label 별 카운트 (+ 대표 href) */
  const clickMap = new Map<string, number>();
  const clickHref = new Map<string, string | null>();
  for (const r of clicks) {
    const label = (r.label || "(라벨 없음)").slice(0, 80);
    clickMap.set(label, (clickMap.get(label) ?? 0) + 1);
    if (!clickHref.has(label)) clickHref.set(label, r.href ?? null);
  }
  const topClicks: ClickStat[] = topN(clickMap, 15).map((c) => ({
    label: c.key,
    href: clickHref.get(c.key) ?? null,
    count: c.count,
  }));

  /* 추이 (선택 구간을 일/월 버킷으로 집계, KST 기준, 빈 버킷 0 포함) */
  const daily = buildTrend(pageviews, trend);

  /* 방문자 여정 (세션별 페이지 이동 흐름) + 평균 체류 시간 */
  const bySession = new Map<string, AnalyticsRow[]>();
  for (const r of rows) {
    if (!r.session_id) continue;
    const arr = bySession.get(r.session_id);
    if (arr) arr.push(r);
    else bySession.set(r.session_id, [r]);
  }
  const allJourneys: Journey[] = [];
  bySession.forEach((evs, sid) => {
    evs.sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime());
    const pvs = evs.filter((e) => e.type === "pageview");
    if (pvs.length === 0) return;
    const times = evs.map((e) => new Date(e.created_at).getTime());
    const spanMs = Math.max(...times) - Math.min(...times);
    const dwellMs = evs
      .filter((e) => e.type === "dwell")
      .reduce((s, e) => s + (e.duration_ms ?? 0), 0);
    const first = pvs[0];
    allJourneys.push({
      sessionId: sid,
      source: first.source || "direct",
      medium: first.medium || "direct",
      device: first.device,
      pages: pvs.map((p) => p.path || "/"),
      pageCount: pvs.length,
      durationMs: Math.max(dwellMs, spanMs),
      startedAt: first.created_at,
    });
  });
  allJourneys.sort(
    (a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime()
  );

  const avgSessionMs = allJourneys.length
    ? Math.round(allJourneys.reduce((s, j) => s + j.durationMs, 0) / allJourneys.length)
    : 0;
  const avgPageMs = dwells.length
    ? Math.round(dwells.reduce((s, r) => s + (r.duration_ms ?? 0), 0) / dwells.length)
    : 0;

  return {
    totalPageviews: pageviews.length,
    totalSessions: sessionIds.size,
    totalClicks: clicks.length,
    avgSessionMs,
    avgPageMs,
    sources,
    keywords,
    topPages,
    topClicks,
    daily,
    journeys: allJourneys.slice(0, 15),
    campaigns,
  };
}

/** 유입 매체(medium) → 한글 라벨 + 색상 (admin 표시용) */
export const MEDIUM_META: Record<string, { label: string; color: string }> = {
  organic: { label: "검색", color: "#1E22B2" },
  social: { label: "소셜", color: "#E91E8C" },
  referral: { label: "추천 링크", color: "#0EA5E9" },
  direct: { label: "직접 유입", color: "#64748B" },
  internal: { label: "내부 이동", color: "#94A3B8" },
  cpc: { label: "광고", color: "#DC2626" },
  campaign: { label: "캠페인", color: "#F59E0B" },
};

/** 유입 출처 코드 → 보기 좋은 이름 */
export function sourceLabel(source: string): string {
  const map: Record<string, string> = {
    direct: "직접 유입",
    google: "Google",
    naver: "네이버",
    daum: "다음",
    bing: "Bing",
    instagram: "인스타그램",
    facebook: "페이스북",
    youtube: "유튜브",
    twitter: "X(트위터)",
    threads: "스레드",
    kakaostory: "카카오스토리",
    band: "밴드",
  };
  return map[source] ?? source;
}

/** ms → "45초" / "1분 23초" / "1시간 5분" 형식 (체류 시간 표시용) */
export function formatDuration(ms: number): string {
  if (!ms || ms < 0) return "0초";
  const totalSec = Math.round(ms / 1000);
  if (totalSec < 60) return `${totalSec}초`;
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  if (min < 60) return sec ? `${min}분 ${sec}초` : `${min}분`;
  const hr = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${hr}시간 ${m}분` : `${hr}시간`;
}
