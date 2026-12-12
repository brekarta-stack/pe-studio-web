/**
 * 고객(기관) 키 — 같은 고객의 재문의·재구매를 한데 모으는 키. 클라이언트/서버 공용 순수 함수.
 *
 * quotes.org_key 는 원래 아웃바운드 중복 제안 판정용(normalizeOrgKey)이었다.
 * 인바운드 웹 폼에는 기관명 칸이 없어서, 인바운드에는 아래 순서로 키를 만든다.
 *
 *   1) 기관명(org)이 있으면  → normalizeOrgKey(org)          예: "국립생태원"
 *   2) 기관 메일 도메인이면 → "@" + 도메인                  예: "@nie.re.kr"
 *   3) 개인 메일이면        → "mail:" + 메일 주소(소문자)   예: "mail:kim@naver.com"
 *
 * normalizeOrgKey 는 기호를 전부 지우므로 "@"·":" 가 든 키와 절대 겹치지 않는다 —
 * 그래서 같은 org_key 컬럼에 넣어도 아웃바운드 중복 판정이 오염되지 않는다.
 * (그래도 중복 판정 쿼리는 source='outbound' 로 좁혀 두었다 — 운영자가 인바운드에 기관명을
 *  적으면 이름 키가 생기고, 기존 고객에게 하는 재주문 제안까지 막으면 안 되기 때문이다.)
 *
 * 2)와 3)이 갈리는 이유: 개인 메일 도메인(naver.com 등)으로 묶으면 서로 다른 고객이 한 덩어리가 된다.
 */

import { normalizeOrgKey } from "./lead-activity-types.ts";
import { isDoneStage, isOutreachStage } from "./assignment-types.ts";

/** 여러 사람·여러 기관이 함께 쓰는 메일 도메인 — 도메인만으로는 같은 고객이라고 볼 수 없다 */
export const SHARED_MAIL_DOMAINS: ReadonlySet<string> = new Set([
  // 국내 포털
  "naver.com", "hanmail.net", "daum.net", "kakao.com", "nate.com", "empas.com",
  "paran.com", "hanmir.com", "korea.com", "chol.com", "dreamwiz.com", "lycos.co.kr",
  "freechal.com", "hitel.net", "netian.com", "hotmail.co.kr", "yahoo.co.kr",
  // 해외
  "gmail.com", "googlemail.com", "hotmail.com", "outlook.com", "live.com", "msn.com",
  "yahoo.com", "icloud.com", "me.com", "mac.com", "aol.com", "proton.me", "protonmail.com",
  // 공무원 통합 메일 — 서로 다른 기관이 같은 도메인을 쓴다
  "korea.kr",
]);

/** 메일 주소의 도메인(소문자). 형식이 아니면 "" */
export function emailDomain(email: string): string {
  const e = (email ?? "").trim().toLowerCase();
  const at = e.lastIndexOf("@");
  if (at <= 0 || at === e.length - 1) return "";
  const domain = e.slice(at + 1);
  // 점 없는 도메인(localhost 등)·공백 섞인 값은 기관 도메인으로 보지 않는다
  if (!domain.includes(".") || /\s/.test(domain)) return "";
  return domain;
}

/** 기관 하나를 가리킨다고 볼 수 있는 도메인인가 */
export function isOrgDomain(domain: string): boolean {
  return !!domain && !SHARED_MAIL_DOMAINS.has(domain);
}

/** 같은 고객 판정용 메일 토큰. 메일이 없으면 "" */
function mailToken(email: string): string {
  const e = (email ?? "").trim().toLowerCase();
  return emailDomain(e) ? `mail:${e}` : "";
}

/** 고객 키 — 위 1)~3) 순서. 아무 단서도 없으면 "" */
export function customerKeyOf(q: { org?: string | null; email?: string | null }): string {
  const org = (q.org ?? "").trim();
  if (org) {
    const k = normalizeOrgKey(org);
    if (k) return k;
  }
  const domain = emailDomain(q.email ?? "");
  if (isOrgDomain(domain)) return `@${domain}`;
  return mailToken(q.email ?? "");
}

/** 저장된 키가 있으면 그것을, 없으면(채우기 전 옛 문의) 그 자리에서 계산한 키 */
export function effectiveCustomerKey(q: { orgKey?: string | null; org?: string | null; email?: string | null }): string {
  return (q.orgKey ?? "").trim() || customerKeyOf(q);
}

export interface RelatableQuote {
  id: string;
  orgKey?: string | null;
  org?: string | null;
  email?: string | null;
}

/**
 * 같은 고객으로 묶이는 문의 id 목록 — 자기 자신은 빼고, 입력 순서를 지킨다.
 *
 * 키 하나만 비교하면 놓치는 경우가 있다. 운영자가 한 건에만 기관명을 적으면 그 건의 키는
 * "국립생태원", 같은 사람이 보낸 다른 건은 "@nie.re.kr" 로 갈라진다. 그래서 한 문의에서
 * 고객 키 · 기관 메일 도메인 · 메일 주소를 모두 뽑고, 하나라도 겹치면 같은 고객으로 잇는다
 * (union-find — 겹침이 사슬처럼 이어져도 한 묶음이 된다).
 *
 * 단, 운영자가 서로 다른 기관명을 적은 두 묶음은 메일이 겹쳐도 잇지 않는다 — 행사 대행사처럼
 * 한 연락처가 여러 기관의 일을 맡기는 경우 남의 기관 이력이 섞이지 않게. 묶음마다 기관명 키를
 * 하나만 갖게 하고, 둘 다 기관명이 있는데 다르면 합치지 않는다.
 *
 * 결과에는 묶음이 2건 이상인 문의만 들어 있다.
 */
export function groupRelatedQuotes(quotes: readonly RelatableQuote[]): Map<string, string[]> {
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    let root = x;
    while (parent.get(root) !== root) root = parent.get(root)!;
    // 경로 압축
    let cur = x;
    while (parent.get(cur) !== root) {
      const next = parent.get(cur)!;
      parent.set(cur, root);
      cur = next;
    }
    return root;
  };
  /** 묶음(루트)별 명시 기관명 키 — 없으면 "" */
  const orgOf = new Map<string, string>();
  const union = (a: string, b: string) => {
    const ra = find(a);
    const rb = find(b);
    if (ra === rb) return;
    const oa = orgOf.get(ra) ?? "";
    const ob = orgOf.get(rb) ?? "";
    if (oa && ob && oa !== ob) return; // 서로 다른 기관명 — 잇지 않는다
    parent.set(ra, rb);
    orgOf.set(rb, oa || ob);
  };

  for (const q of quotes) {
    if (!parent.has(q.id)) parent.set(q.id, q.id);
    const explicitOrg = (q.org ?? "").trim() ? normalizeOrgKey(q.org ?? "") : "";
    if (explicitOrg) orgOf.set(find(q.id), explicitOrg);
  }

  const tokenOwners = new Map<string, string[]>();
  const link = (id: string, t: string) => {
    if (!t) return;
    const owners = tokenOwners.get(t);
    if (owners) {
      for (const o of owners) union(id, o);
      owners.push(id);
    } else {
      tokenOwners.set(t, [id]);
    }
  };
  // 메일 주소를 전체에서 먼저 잇는다 — 정확히 같은 주소의 묶음이 먼저 서야, 도메인만 같은 다른 기관
  // (대행사가 여러 기관 일을 맡긴 경우)이 입력 순서에 따라 기관명 없는 건을 먼저 잡아가지 않는다.
  for (const q of quotes) link(q.id, mailToken(q.email ?? ""));
  for (const q of quotes) {
    const domain = emailDomain(q.email ?? "");
    link(q.id, effectiveCustomerKey(q));
    link(q.id, isOrgDomain(domain) ? `@${domain}` : "");
  }

  const members = new Map<string, string[]>();
  for (const q of quotes) {
    const root = find(q.id);
    const list = members.get(root);
    if (list) list.push(q.id);
    else members.set(root, [q.id]);
  }

  const related = new Map<string, string[]>();
  for (const q of quotes) {
    const group = members.get(find(q.id))!;
    if (group.length > 1) related.set(q.id, group.filter((id) => id !== q.id));
  }
  return related;
}

/* ── 같은 고객의 다른 건이 지금 어느 화면에 있는가 ───────────────
 * 제작 문의 시트는 진행 중 건만 보여준다. 묶음의 다른 건은 완료·Drop·제안 영업 화면에 있을 수
 * 있으므로, 상태 이름과 따라갈 주소를 함께 낸다. 진행 중이면 href 가 null — 같은 시트에서 펼친다. */
export type RelatedPlace = "active" | "done" | "dropped" | "outreach";

export function relatedPlaceOf(r: { id: string; stage: string; droppedAt: string | null }): {
  place: RelatedPlace;
  href: string | null;
} {
  if (r.droppedAt) return { place: "dropped", href: "/admin/drops" };
  if (isDoneStage(r.stage)) return { place: "done", href: "/admin/completed" };
  // 제안 영업은 건별 상세 화면이 없다(제안서 화면은 제안서가 있을 때만) — 보드로 보낸다
  if (isOutreachStage(r.stage)) return { place: "outreach", href: "/admin/outreach" };
  return { place: "active", href: null };
}
