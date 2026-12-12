/**
 * 작업자 포털 이메일 로그인 링크 (server-only) — docs/job-board-plan.md §5.
 *
 * 구글 계정이 없는 작업자(네이버 메일)를 위한 1회용 링크. 토큰 원문은 메일에만 있고
 * 표(artist_login_tokens)에는 SHA-256 해시만 둔다 — DB 가 새도 링크를 만들 수 없다.
 * 소진은 조건부 UPDATE 한 번(아직 안 썼고 만료 전일 때만)이라 같은 링크로 두 번 들어올 수 없다.
 */

import { createHash, randomBytes } from "node:crypto";
import { supabaseAdmin } from "./supabase-admin";
import { getAccountByEmail } from "./artist-accounts";
import { canSignIn, isValidEmail, normalizeEmail, type ArtistAccount } from "./artist-account-types";
import {
  LOGIN_LINK_MAX_PER_DAY,
  LOGIN_LINK_MAX_PER_WINDOW,
  LOGIN_LINK_TTL_MIN,
  rosterWorkerByEmail,
  safeArtistNext,
} from "./job-board-types";
import { loginLinkMail } from "./job-mail-content";
import { sendJobMail } from "./job-mail";
import { siteBase } from "./google-drive";

const TABLE = "artist_login_tokens";

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/**
 * 이 주소로 로그인할 계정. 계정 이메일이 곧 이 주소면 그 계정, 아니고 이 주소가 작업자 명단의
 * 알림 주소면 그 작업자의 승인된 계정(예: 김철호 — 알림 finalpaper@naver.com, 계정 gmail).
 * 이 주소로 된 계정을 운영자가 거절·정지했으면 명단으로 돌아가지 않는다. 대기(pending)·초대(invited) 행은
 * 누구나 가입 신청으로 만들 수 있어서 명단 로그인을 막는 데 쓰이지 않게 명단 쪽으로 넘긴다.
 */
async function resolveLoginAccount(email: string): Promise<ArtistAccount | null> {
  const direct = await getAccountByEmail(email);
  if (direct && canSignIn(direct)) return direct;
  if (direct && (direct.status === "disabled" || direct.status === "rejected")) return null;

  const worker = rosterWorkerByEmail(email);
  if (!worker) return null;
  const { data, error } = await supabaseAdmin
    .from("artist_accounts")
    .select("email")
    .eq("artist_id", worker.artistId)
    .eq("status", "approved")
    .not("email", "is", null)
    .order("approved_at", { ascending: false, nullsFirst: false })
    .limit(1);
  if (error || !data?.[0]?.email) return null;
  const account = await getAccountByEmail(data[0].email as string);
  return canSignIn(account) ? account : null;
}

async function countSince(accountEmail: string, minutes: number): Promise<number> {
  const since = new Date(Date.now() - minutes * 60_000).toISOString();
  const { count, error } = await supabaseAdmin
    .from(TABLE)
    .select("token_hash", { count: "exact", head: true })
    .eq("email", accountEmail)
    .gte("created_at", since);
  if (error) throw new Error(`로그인 링크를 만들 수 없습니다: ${error.message}`);
  return count ?? 0;
}

/**
 * 링크 요청. 계정이 없거나 막힌 계정이면 **아무것도 하지 않고** 조용히 끝낸다 —
 * 화면은 어느 경우든 같은 문구를 띄워 가입 여부를 떠볼 수 없게 한다.
 * 링크는 입력한 주소로 보내고, 토큰에는 로그인할 계정의 이메일을 적는다(명단 알림 주소로 들어온 경우 둘이 다르다).
 * next 는 로그인 뒤 돌아갈 포털 경로. 보냈으면 true (테스트·로그용, 화면에는 쓰지 않는다).
 */
export async function requestLoginLink(rawEmail: string, next?: string): Promise<boolean> {
  const email = normalizeEmail(rawEmail);
  if (!isValidEmail(email)) return false;

  const account = await resolveLoginAccount(email);
  const accountEmail = normalizeEmail(account?.email ?? "");
  if (!account || !accountEmail) return false;

  if ((await countSince(accountEmail, LOGIN_LINK_TTL_MIN)) >= LOGIN_LINK_MAX_PER_WINDOW) return false;
  if ((await countSince(accountEmail, 24 * 60)) >= LOGIN_LINK_MAX_PER_DAY) return false;

  const token = randomBytes(32).toString("base64url");
  const { error } = await supabaseAdmin.from(TABLE).insert({
    token_hash: hashToken(token),
    email: accountEmail,
    expires_at: new Date(Date.now() + LOGIN_LINK_TTL_MIN * 60_000).toISOString(),
  });
  if (error) throw new Error(`로그인 링크를 만들 수 없습니다: ${error.message}`);

  const back = safeArtistNext(next);
  const url =
    `${siteBase()}/artist/login/verify?token=${encodeURIComponent(token)}` +
    (back !== "/artist" ? `&next=${encodeURIComponent(back)}` : "");
  await sendJobMail(email, loginLinkMail(url, LOGIN_LINK_TTL_MIN));
  return true;
}

/** 링크 소진 → 이메일. 없거나 만료·사용된 토큰이면 null */
export async function consumeLoginToken(token: string): Promise<string | null> {
  if (!token || token.length < 20 || token.length > 200) return null;
  const { data, error } = await supabaseAdmin
    .from(TABLE)
    .update({ used_at: new Date().toISOString() })
    .eq("token_hash", hashToken(token))
    .is("used_at", null)
    .gt("expires_at", new Date().toISOString())
    .select("email");
  if (error) {
    console.error("[login-links] consume failed:", error.message);
    return null;
  }
  return data?.[0]?.email ?? null;
}
