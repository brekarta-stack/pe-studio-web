import { ensureBucket, getJson, ipHash, putJson } from "@/lib/studio-work";

// 유료 자산(PDF 원본) 대량 수집 방지 — 넉넉한 상한이라 정상 사용(개별 몇 건)에는 무영향.
export const PDF_RATE_LIMIT_PER_DAY = 60;

/** 최선노력 rate-limit(fail-open) — index.json 이 전 skey 를 공개하므로 순차 스크래핑 억제용. */
export async function pdfRateLimited(request: Request): Promise<boolean> {
  try {
    await ensureBucket();
    const ip = ipHash(request);
    const day = new Date().toISOString().slice(0, 10).replaceAll("-", "");
    const ratePath = `ratelimit/pdf/${day}/${ip}.json`;
    const rate = (await getJson<{ n: number }>(ratePath)) ?? { n: 0 };
    if (rate.n >= PDF_RATE_LIMIT_PER_DAY) return true;
    await putJson(ratePath, { n: rate.n + 1 });
    return false;
  } catch {
    return false;
  }
}
