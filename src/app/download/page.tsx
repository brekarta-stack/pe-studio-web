import type { Metadata } from "next";
import Link from "next/link";
import { PAGE_META, DOWNLOAD, SITE_URL, OG_IMAGE } from "@/lib/site";
import { publishedPatterns } from "@/lib/pattern-server";
import Library from "./Library";
import "./library.css";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  ...PAGE_META.download,
  alternates: { canonical: "/download" },
  openGraph: {
    ...PAGE_META.download,
    images: [OG_IMAGE],
    url: "/download",
    type: "website",
  },
  twitter: {
    ...PAGE_META.download,
    images: [OG_IMAGE],
    card: "summary_large_image",
  },
};

export default async function Download() {
  const items = await publishedPatterns();
  const software = {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    name: DOWNLOAD.appNameEn,
    applicationCategory: "DesignApplication",
    operatingSystem: "Windows 10, Windows 11",
    softwareVersion: DOWNLOAD.version,
    downloadUrl: `${SITE_URL}${DOWNLOAD.href}`,
    offers: { "@type": "Offer", price: "0", priceCurrency: "KRW" },
  };
  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(software) }}
      />
      {items.length ? (
        <Library items={items} />
      ) : (
        <section className="mx-auto max-w-5xl px-6 py-16">
          <h1 className="mb-4 text-3xl font-bold">종이모형 도안실</h1>
          <p>
            도안을 불러오지 못했습니다. 잠시 후 다시 시도하거나{" "}
            <Link href="/studio" className="underline">
              종이모형 스튜디오
            </Link>
            를 이용해 주세요.
          </p>
        </section>
      )}
      <div className="library-end">
        <span>
          다른 도안도 찾으시나요? <Link href="/studio">종이모형 스튜디오</Link>
        </span>
        <a href={DOWNLOAD.href} rel="nofollow">
          기존 Windows 프로그램 받기 · {DOWNLOAD.fileSize}
        </a>
        <Link href="/quote">맞춤 제작 문의</Link>
      </div>
    </>
  );
}
