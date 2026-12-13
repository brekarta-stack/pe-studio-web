/**
 * `/download/app` 이 302 로 보낼 실제 파일 주소를 고른다.
 *
 * 쓸 수 없는 값이면 null — 라우트는 그때 벤더 오류 대신 503 안내를 돌려준다.
 * - 비었거나 플레이스홀더(REPLACE_ME)
 * - https 가 아님
 * - 우리 사이트(또는 고정 경로 자신)를 가리킴 — 환경변수 오입력이 리다이렉트 루프가 된다
 */
export function resolveDownloadTarget(raw: string, siteUrl: string): string | null {
  const value = raw.trim();
  if (!value || value.includes("REPLACE_ME")) return null;
  let target: URL;
  try {
    target = new URL(value);
  } catch {
    return null;
  }
  if (target.protocol !== "https:") return null;
  const siteHost = new URL(siteUrl).hostname.replace(/^www\./, "");
  if (target.hostname.replace(/^www\./, "") === siteHost) return null;
  if (target.pathname.replace(/\/+$/, "") === "/download/app") return null;
  return target.toString();
}
