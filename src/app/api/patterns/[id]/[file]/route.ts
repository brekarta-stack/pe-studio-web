import { gunzipSync } from "node:zlib";
import { publishedPatterns, readPattern } from "@/lib/pattern-server";
import { typeNames, patternFiles, type DocumentKind } from "@/lib/patterns";
import { paidGateResponse } from "@/lib/studio-server";
import { pdfRateLimited } from "@/lib/studio-pdf-limit";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string; file: string }> },
) {
  const { id, file } = await params;
  const item = (await publishedPatterns()).find((row) => row.id === id);
  if (!item || !patternFiles(item).includes(file))
    return new Response(null, { status: 404 });
  const photo = file.endsWith(".webp");
  if (!photo) {
    const gate = paidGateResponse();
    if (gate) return gate;
    if (await pdfRateLimited(request))
      return new Response(null, { status: 429 });
  }
  try {
    const data = await readPattern(item, file);
    const pdf = file.endsWith(".pdf");
    const headers = new Headers({
      "Content-Type": photo
        ? "image/webp"
        : pdf
          ? "application/pdf"
          : "application/json",
      "X-Robots-Tag": "noindex, nofollow",
      "Cache-Control": photo ? "public, max-age=300" : "private, no-store",
    });
    if (pdf) {
      const label = typeNames[file.split(".")[0] as DocumentKind];
      headers.set(
        "Content-Disposition",
        "attachment; filename*=UTF-8''" +
          encodeURIComponent(item.name + " " + label + ".pdf"),
      );
    }
    return new Response(
      new Uint8Array(file.endsWith(".gz") ? gunzipSync(data) : data),
      { headers },
    );
  } catch {
    return new Response(null, { status: 503 });
  }
}
