"use client";

/**
 * 제작 문의 상세의 「같은 고객」 칸 — 기관명 지정 + 같은 고객(기관)의 다른 건 목록.
 *
 * 다른 건은 진행·완료·Drop·제안 영업까지 전부 보인다(재문의·재구매 확인용).
 * 진행 중인 건은 같은 시트에서 펼치고, 나머지는 그 건이 있는 화면으로 간다.
 * 묶는 규칙은 src/lib/customer-key.ts 에 있다.
 */

import Link from "next/link";
import { useState, useTransition } from "react";
import { STAGE_LABELS, STAGE_COLORS, isQuoteStage } from "@/lib/assignment-types";
import { relatedPlaceOf, type RelatedPlace } from "@/lib/customer-key";
import { PRODUCT_LABELS, label } from "@/lib/quote-labels";
import { SOURCE_LABELS, type QuoteSource } from "@/lib/quote-types";
import { setQuoteOrg } from "@/app/admin/quotes/actions";

/** 같은 고객의 다른 건 — 서버에서 필요한 필드만 추려 넘긴다 */
export interface RelatedQuote {
  id: string;
  createdAt: string;
  name: string;
  org: string;
  product: string;
  quantity: string;
  stage: string;
  droppedAt: string | null;
  source: QuoteSource;
}

const PLACE_LABEL: Record<RelatedPlace, string> = {
  active: "진행 중",
  done: "완료",
  dropped: "Drop",
  outreach: "제안 영업",
};

function fmtDay(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("ko-KR", { year: "2-digit", month: "2-digit", day: "2-digit" });
}

export default function CustomerHistory({
  quoteId,
  org,
  related,
  onOpen,
}: {
  quoteId: string;
  org: string;
  related: RelatedQuote[];
  /** 진행 중인 다른 건을 같은 시트에서 펼친다 */
  onOpen: (id: string) => void;
}) {
  const [value, setValue] = useState(org);
  const [saved, setSaved] = useState(org);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const dirty = value.trim() !== saved.trim();
  const save = () => {
    setError(null);
    startTransition(async () => {
      const res = await setQuoteOrg(quoteId, value);
      if (res.ok) setSaved(value.trim());
      else setError(res.error);
    });
  };

  const sorted = [...related].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const doneCount = sorted.filter((r) => relatedPlaceOf(r).place === "done").length;

  return (
    <div>
      <div className="flex flex-wrap items-end gap-2">
        <label className="min-w-0 flex-1">
          <span className="mb-1 block text-xs font-bold text-slate-400">기관·회사명</span>
          <input
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && dirty && !isPending) save();
            }}
            placeholder="적으면 같은 기관의 다른 문의·제안과 묶입니다"
            className="h-9 w-full max-w-sm rounded-lg border border-slate-200 bg-white px-3 text-sm outline-none focus:border-slate-400"
          />
        </label>
        <button
          onClick={save}
          disabled={!dirty || isPending}
          className="h-9 rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-600 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
        >
          {isPending ? "저장 중…" : "저장"}
        </button>
      </div>
      {error && <p className="mt-1 text-xs text-red-600">저장하지 못했습니다: {error}</p>}

      <p className="mt-4 mb-2 text-xs font-bold text-slate-400">
        같은 고객의 다른 건 {sorted.length}건
        {doneCount > 0 && <span className="ml-1 font-semibold text-emerald-700">· 완료 {doneCount}건</span>}
      </p>
      {sorted.length === 0 ? (
        <p className="text-sm text-slate-400">
          없습니다. 메일 주소·기관 메일 도메인·기관명이 같은 건을 찾습니다.
        </p>
      ) : (
        <ul className="divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white">
          {sorted.map((r) => {
            const { place, href } = relatedPlaceOf(r);
            const stage = isQuoteStage(r.stage) ? r.stage : null;
            const summary = [
              label(PRODUCT_LABELS, r.product) || r.product,
              r.quantity && `${r.quantity}`,
              r.source === "outbound" ? SOURCE_LABELS.outbound : "",
            ]
              .filter(Boolean)
              .join(" · ");
            const body = (
              <>
                <span className="w-16 shrink-0 tabular-nums text-slate-500">{fmtDay(r.createdAt)}</span>
                <span className="min-w-0 flex-1 truncate">
                  <span className="font-semibold text-slate-800">{r.org || r.name || "—"}</span>
                  {summary && <span className="ml-2 text-slate-500">{summary}</span>}
                </span>
                {stage && (
                  <span className={`shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-semibold ${STAGE_COLORS[stage]}`}>
                    {STAGE_LABELS[stage]}
                  </span>
                )}
                <span className={`w-16 shrink-0 text-right text-xs ${place === "dropped" ? "text-red-600" : "text-slate-400"}`}>
                  {PLACE_LABEL[place]} →
                </span>
              </>
            );
            const row = "flex w-full items-center gap-3 px-3 py-2 text-left text-sm hover:bg-slate-50";
            return (
              <li key={r.id}>
                {href ? (
                  <Link href={href} className={row}>{body}</Link>
                ) : (
                  <button type="button" onClick={() => onOpen(r.id)} className={row}>{body}</button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
