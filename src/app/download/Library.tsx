"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { type Pattern, type DocumentKind, typeNames } from "../../lib/patterns";

const paths = {
  search: "M21 21l-5-5 M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0",
  print: "M6 8V3h12v5 M6 17H3V8h18v9h-3 M6 14h12v7H6z M17 11h1",
  save: "M12 3v12 M6 9l6 6 6-6 M4 15v5h16v-5",
  book: "M12 6C9 4 5 4 2 5v14q5-2 10 0 5-2 10 0V5q-5-2-10 1v13",
  check: "M4 12l5 5L20 6",
  close: "M5 5l14 14 M19 5L5 19",
  right: "M9 5l7 7-7 7",
  left: "M15 5l-7 7 7 7",
};
function Icon({ name }: { name: keyof typeof paths }) {
  return (
    <svg
      aria-hidden="true"
      width="19"
      height="19"
      viewBox="0 0 24 24"
      stroke="currentColor"
      fill="none"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  );
}

type Assets = (item: Pattern, file: string) => string;
const online: Assets = (item, file) =>
  "/api/patterns/" + item.id + "/" + file + "?v=" + item.revision;
const featured = [
  "trex",
  "fox",
  "rover",
  "butterfly",
  "firetruck",
  "rabbit",
  "jet",
  "eiffel",
  "pikachu",
  "chiikawa",
  "mario",
  "whale",
  "stegosaurus",
  "car",
  "giza",
  "kirby",
];
function priority(id: string) {
  const n = featured.indexOf(id);
  return n < 0 ? 100 : n;
}
const vehicles = new Set(["firetruck", "dumptruck", "tractor", "tram", "ferry", "rover", "ufo"]);
function categories(item: Pattern) {
  if (item.category === "숲과 들" || item.category === "작은 생명") {
    return [item.category, "동물"];
  }
  return vehicles.has(item.id) ? [item.category, "탈것"] : [item.category];
}

const clean = (text: string) => text.toLowerCase().replace(/\s/g, "");
function Modal({
  title,
  children,
  close,
}: {
  title: string;
  children: ReactNode;
  close: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return createPortal(
    <dialog
      className="pl-modal"
      aria-label={title}
      ref={ref}
      onCancel={(e) => {
        e.stopPropagation();
        close();
      }}
      onClick={(e) => {
        if (e.target === ref.current) close();
      }}
    >
      <div>
        <button className="pl-x" aria-label="닫기" onClick={close}>
          <Icon name="close" />
        </button>
        {children}
      </div>
    </dialog>,
    document.body,
  );
}

function Preview({
  pages,
  close,
  title,
  duplex,
}: {
  pages: string[];
  close: () => void;
  title: string;
  duplex: boolean;
}) {
  const [at, setAt] = useState(0);
  const [ready, setReady] = useState(0);
  const [error, setError] = useState(false);

  return (
    <>
      <Modal title="인쇄 미리보기" close={close}>
        <div className="pl-preview">
          <h2>{title}</h2>
          <p>
            A4 · {duplex ? "양면, 긴 쪽 넘김" : "단면"} · 실제 크기 100% · 여백
            없음
          </p>
          <div className="pl-sheet">
            <img src={pages[at]} alt={at + 1 + "쪽 도안"} />
          </div>
          <div className="pl-pages">
            <button
              aria-label="이전 쪽"
              disabled={!at}
              onClick={() => setAt(at - 1)}
            >
              <Icon name="left" />
            </button>
            {at + 1} / {pages.length}
            <button
              aria-label="다음 쪽"
              disabled={at === pages.length - 1}
              onClick={() => setAt(at + 1)}
            >
              <Icon name="right" />
            </button>
          </div>
          {error ? (
            <p role="alert">PDF를 저장해 인쇄해 주세요.</p>
          ) : (
            <button
              className="pl-primary"
              disabled={ready < pages.length}
              onClick={() => window.print()}
            >
              <Icon name="print" />
              전체 {pages.length}쪽 인쇄
            </button>
          )}
        </div>
      </Modal>
      {createPortal(
        <div className="pl-output" aria-hidden="true">
          {pages.map((src) => (
            <img
              key={src}
              src={src}
              alt=""
              onLoad={() => setReady((n) => n + 1)}
              onError={() => setError(true)}
            />
          ))}
        </div>,
        document.body,
      )}
    </>
  );
}

function Details({
  item,
  classic,
  asset,
}: {
  item: Pattern;
  classic?: Pattern;
  asset: Assets;
}) {
  const [version, setVersion] = useState("print");
  const [face, setFace] = useState(item.face);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [pages, setPages] = useState<string[] | null>(null);
  const target = version !== "print" && classic ? classic : item;
  const duplex = version === "duplex";
  const count = duplex ? target.duplex! : target.pages;
  const kind = duplex ? "duplex" : "print";
  useEffect(
    () => () => pages?.forEach((url) => URL.revokeObjectURL(url)),
    [pages],
  );
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  async function act(doc: DocumentKind, print = false) {
    const abort = new AbortController();
    controller.current = abort;
    setPending(true);
    setError("");
    try {
      const result = await fetch(
        asset(target, doc + (print ? ".json.gz" : ".pdf")),
        { signal: abort.signal },
      );
      if (!result.ok)
        throw new Error(
          result.status === 429
            ? "오늘의 다운로드 한도에 도달했습니다."
            : result.status === 402
              ? "현재 이용이 제한된 도안입니다."
              : "도안을 불러오지 못했습니다. 다시 시도해 주세요.",
        );
      if (print) {
        const data: string[] =
          result.headers.get("Content-Type") === "application/gzip" &&
          result.body
            ? await new Response(
                result.body.pipeThrough(new DecompressionStream("gzip")),
              ).json()
            : await result.json();
        if (data.length !== count || !data.every((s) => s.startsWith("<svg")))
          throw new Error(
            "인쇄 파일을 확인할 수 없습니다. PDF를 사용해 주세요.",
          );
        if (!abort.signal.aborted)
          setPages(
            data.map((s) =>
              URL.createObjectURL(new Blob([s], { type: "image/svg+xml" })),
            ),
          );
      } else {
        const blob = await result.blob();
        if (abort.signal.aborted) return;
        if (blob.type !== "application/pdf")
          throw new Error("PDF를 열 수 없습니다.");
        const a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        a.download =
          target.name +
          (version === "classic" ? " 기본형" : "") +
          " " +
          typeNames[doc] +
          ".pdf";
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 60000);
      }
    } catch (e) {
      if (!abort.signal.aborted)
        setError(
          e instanceof Error && !(e instanceof TypeError)
            ? e.message
            : "연결을 확인하고 다시 시도해 주세요.",
        );
    } finally {
      if (!abort.signal.aborted) setPending(false);
    }
  }
  return (
    <div className="pl-detail" data-id={target.id}>
      <img
        className="pl-hero"
        src={asset(target, face ? "portrait.webp" : "model.webp")}
        alt={target.name + " 완성 예시"}
      />
      <div className="pl-info">
        <div className="pl-title">
          <h2>{target.name}</h2>
          <span>{target.category}</span>
        </div>
        <p>{target.feature}</p>
        <dl>
          {[
            ["인쇄 분량", duplex ? "9쪽 · 양면" : "A4 " + count + "장"],
            ["조각 수", target.pieces + "개"],
            ["완성 높이", target.size[2] + " cm"],
          ].map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
        {classic && (
          <select
            aria-label="티라노사우루스 도안 종류"
            disabled={pending}
            value={version}
            onChange={(e) => {
              setVersion(e.target.value);
              setError("");
            }}
          >
            <option value="print">보행형 · 단면</option>
            <option value="classic">기본형 · 단면</option>
            <option value="duplex">기본형 · 양면 (긴 쪽 넘김)</option>
          </select>
        )}
        {item.face && (
          <div className="pl-choice">
            {[true, false].map((v) => (
              <button
                key={String(v)}
                aria-pressed={v === face}
                onClick={() => setFace(v)}
              >
                {v ? "표정 보기" : "무지 보기"}
              </button>
            ))}
          </div>
        )}
        {!item.face && (
          <details className="pl-license">
            <summary>가정·학교 무상 수업용 · 이용 조건 보기</summary>
            <h3>PE Studio 가정·학교 이용허락 1.0</h3>
            <p>
              주식회사 스테이지는 이 도안과 설명서를 가정에서 취미로 만들거나
              학교에서 학생에게 별도 비용을 받지 않는 수업에 쓸 수 있도록
              무료로 허락합니다. 교사는 수업에 필요한 수량만큼 인쇄해 학생에게
              나눠 줄 수 있습니다.
            </p>
            <p>
              직접 색칠하고 꾸민 완성품의 사진은 비영리 목적으로 공유할 수
              있습니다. 도안을 소개할 때는 파일 대신 도안실 링크를 공유해 주세요.
            </p>
            <p>
              원본·수정본의 재배포와 온라인 게시, 유료 수업, 기관 행사,
              기업 홍보, 키트·완성품 판매는 사전에 회사의 서면 허락을 받아 주세요.
              법령에서 허용하는 이용은 이 조건으로 제한하지 않습니다.
            </p>
            <a href="/quote">기관·상업 이용 문의</a>
          </details>
        )}
        <button
          className="pl-primary"
          disabled={pending}
          data-track={`studio_print:paper_${target.id}`}
          onClick={() => act(kind, true)}
        >
          <Icon name="print" />
          {pending ? "도안 준비 중…" : "전개도 인쇄"}
        </button>
        <div className="pl-tools">
          <button
            disabled={pending}
            data-track={`studio_pdf:paper_${target.id}`}
            onClick={() => act(kind)}
          >
            <Icon name="save" />
            전개도 PDF
          </button>
          <button disabled={pending} onClick={() => act("guide")}>
            <Icon name="book" />
            조립 설명서
          </button>
        </div>
        {item.face && (
          <button
            className="pl-extra"
            disabled={pending}
            onClick={() => act("face")}
          >
            <Icon name="save" />
            표정 도안 PDF · 별도 1장
          </button>
        )}
        {error && <p role="alert">{error}</p>}
        <p className="pl-hint">
          {duplex ? "긴 쪽 넘김으로 양면 인쇄하세요." : "단면으로 인쇄하세요."}{" "}
          인쇄 배율은 100%로 맞춰 주세요.
          {item.face && " 표정은 따로 인쇄해 붙입니다."}
        </p>
      </div>
      {pages && (
        <Preview
          pages={pages}
          close={() => setPages(null)}
          title={target.name + " 전개도"}
          duplex={duplex}
        />
      )}
    </div>
  );
}

export default function Library({
  items,
  asset = online,
}: {
  items: Pattern[];
  asset?: Assets;
}) {
  const [category, setCategory] = useState("전체");
  const [query, setQuery] = useState("");
  const [selected, select] = useState("");
  const [mobile, setMobile] = useState(false);
  const all = items
    .filter((x) => x.id !== "classic")
    .sort((a, b) => priority(a.id) - priority(b.id));
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 850px)");
    const reset = () => setMobile(false);
    mq.addEventListener("change", reset);
    return () => mq.removeEventListener("change", reset);
  }, []);
  const groups = ["전체", ...new Set(all.map((x) => x.category))];
  const visible = all.filter(
    (x) =>
      (category === "전체" || categories(x).includes(category)) &&
      clean(x.name + categories(x).join("") + x.id + x.feature).includes(clean(query)),
  );
  const current = visible.find((x) => x.id === selected) ?? visible[0];
  const detail = current && (
    <Details
      key={current.id}
      item={current}
      asset={asset}
      classic={
        current.id === "trex"
          ? items.find((x) => x.id === "classic")
          : undefined
      }
    />
  );
  return (
    <section className="pl">
      <div className="pl-intro">
        <div>
          <h1>종이모형 도안실</h1>
          <p>A4 용지에 인쇄하세요. 작은 조각은 어른과 함께 잘라 주세요.</p>
        </div>
        <label>
          <Icon name="search" />
          <input
            type="search"
            placeholder="모형 이름으로 검색"
            aria-label="모형 검색"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
      </div>
      <div className="pl-tabs" aria-label="도안 분류">
        {groups.map((g) => (
          <button
            key={g}
            aria-pressed={category === g}
            onClick={() => {
              setCategory(g);
              select("");
            }}
          >
            {g}
            <small>
              {g === "전체"
                ? all.length
                : all.filter((x) => categories(x).includes(g)).length}
            </small>
          </button>
        ))}
      </div>
      <div className="pl-main">
        <div>
          <h2 className="pl-result" aria-live="polite">
            {category} 도안 <span>{visible.length}</span>
          </h2>
          <div className="pl-grid">
            {visible.map((item, i) => (
              <button
                key={item.id}
                data-id={item.id}
                aria-pressed={item === current}
                onClick={() => {
                  select(item.id);
                  setMobile(window.matchMedia("(max-width: 850px)").matches);
                }}
              >
                <img
                  loading={i < 6 ? "eager" : "lazy"}
                  src={asset(item, item.face ? "portrait.webp" : "model.webp")}
                  alt=""
                />
                {item === current && (
                  <i>
                    <Icon name="check" />
                  </i>
                )}
                <strong>{item.name}</strong>
                <span>
                  A4 {item.pages}장 <b>·</b> {item.pieces}조각
                </span>
              </button>
            ))}
          </div>
          {!current && (
            <div className="pl-empty">
              조건에 맞는 도안이 없습니다.
              <button
                onClick={() => {
                  setCategory("전체");
                  setQuery("");
                }}
              >
                전체 도안 보기
              </button>
            </div>
          )}
        </div>
        {current &&
          (mobile ? (
            <Modal title={current.name} close={() => setMobile(false)}>
              {detail}
            </Modal>
          ) : (
            <aside aria-label="선택한 도안">{detail}</aside>
          ))}
      </div>
    </section>
  );
}
