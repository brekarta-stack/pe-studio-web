import Link from "next/link";
import Image from "next/image";
import { redirect } from "next/navigation";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { signInErrorMessage } from "@/lib/artist-account-types";
import { safeArtistNext } from "@/lib/job-board-types";
import GoogleSignInButton from "@/components/artist/GoogleSignInButton";
import EmailLinkForm from "@/components/artist/EmailLinkForm";

export const dynamic = "force-dynamic";

/**
 * 아티스트 포털 로그인.
 *
 * 로그인 자체는 승인된 계정만 통과한다(src/lib/auth.ts). 막힌 이유는
 * ?error= 로 전달돼 여기서 안내 문구가 된다 — 아무 설명 없이 튕기면
 * 아티스트는 무엇을 해야 할지 알 수 없다.
 */
export default async function ArtistLoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; next?: string }>;
}) {
  const { error, next: rawNext } = await searchParams;
  // 메일의 "공고 보기" 등으로 들어왔다가 로그인 화면으로 왔으면, 로그인 뒤 그 화면으로 돌려보낸다
  const next = safeArtistNext(rawNext);

  const session = await getServerSession(authOptions);
  if (session?.user?.role === "artist") redirect(next);
  if (session?.user?.role === "admin") redirect("/admin");

  const message = signInErrorMessage(error);

  return (
    <div className="mx-auto flex min-h-[70vh] max-w-md items-center px-4 py-12">
      <div className="w-full rounded-2xl border border-slate-200 bg-white p-8 shadow-sm">
        <div className="mb-6 text-center">
          <Image
            src="/brand/pe-studio-mark.png"
            alt=""
            width={44}
            height={56}
            className="mx-auto mb-4 h-14 w-auto"
            aria-hidden
          />
          <h1 className="text-xl font-bold text-slate-900">아티스트 포털</h1>
          <p className="mt-1 text-sm text-slate-500">
            배정된 업무와 정산 내역을 확인하세요.
          </p>
        </div>

        {message && (
          <div className="mb-5 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
            {message}
          </div>
        )}

        <GoogleSignInButton callbackUrl={next} />

        <div className="my-5 flex items-center gap-3 text-xs text-slate-400">
          <span className="h-px flex-1 bg-slate-100" />
          또는
          <span className="h-px flex-1 bg-slate-100" />
        </div>

        <EmailLinkForm next={next} />

        <div className="mt-6 border-t border-slate-100 pt-5 text-center text-sm text-slate-500">
          아직 계정이 없나요?{" "}
          <Link href="/artist/apply" className="font-semibold text-[#1E22B2] underline">
            가입 신청하기
          </Link>
          <p className="mt-2 text-xs text-slate-400">
            초대 링크를 받으셨다면 그 링크로 먼저 등록해 주세요.
          </p>
        </div>
      </div>
    </div>
  );
}
