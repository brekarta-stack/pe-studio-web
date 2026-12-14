export interface Pattern {
  id: string;
  name: string;
  category: string;
  feature: string;
  pieces: number;
  pages: number;
  size: number[];
  face: boolean;
  revision: string;
  duplex?: number;
}

export function patternFiles(item: Pattern) {
  return [
    "guide.pdf",
    "print.pdf",
    "print.json.gz",
    "model.webp",
    ...(item.face ? ["face.pdf", "face.json.gz", "portrait.webp"] : []),
    ...(item.duplex ? ["duplex.pdf", "duplex.json.gz"] : []),
  ];
}

export const typeNames = {
  print: "전개도",
  guide: "조립 설명서",
  face: "표정 도안",
  duplex: "양면 전개도",
};
export type DocumentKind = keyof typeof typeNames;

export function filterRelease(
  items: Pattern[],
  release: Record<string, string>,
  reviews: Record<string, { status: string }>,
  strict: boolean,
) {
  const selected = items.filter((item) => {
    const status = reviews["paper_" + item.id]?.status;
    return (
      release[item.id] === item.revision &&
      (strict ? status === "approved" : status !== "rejected")
    );
  });
  return selected.some((it) => it.id === "trex")
    ? selected
    : selected.filter((it) => it.id !== "classic");
}
