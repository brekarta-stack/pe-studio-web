import { readFile } from "node:fs/promises";
import { join } from "node:path";
import items from "./patterns.json";
import { supabaseAdmin } from "./supabase-admin";
import { filterRelease, type Pattern } from "./patterns";
import { openPack } from "./pattern-pack";

function keyFor(item: Pattern) {
  const key = item.face
    ? process.env.PATTERN_CHARACTER_KEY
    : process.env.PATTERN_CORE_KEY;
  return key && /^[0-9a-f]{64}$/i.test(key) ? Buffer.from(key, "hex") : null;
}
let cached: { until: number; items: Promise<Pattern[]> } | undefined;
export function publishedPatterns(): Promise<Pattern[]> {
  if (!cached || cached.until < Date.now()) {
    cached = {
      until: Date.now() + 30000,
      items: loadRelease().catch(() => []),
    };
  }
  return cached.items;
}
async function loadRelease() {
  const approved = process.env.PATTERN_RELEASE;
  if (!approved) return [];
  const localTest =
    !process.env.VERCEL &&
    !process.env.SUPABASE_URL &&
    process.env.PATTERN_PREVIEW === "1";
  const map: Record<string, { status: string }> = {};
  if (!localTest) {
    const { data, error } = await supabaseAdmin
      .from("studio_reviews")
      .select("skey,status")
      .in(
        "skey",
        items.map((item) => "paper_" + item.id),
      );
    if (error || !data) return [];
    for (const row of data) map[row.skey] = row;
  }
  return filterRelease(
    items.filter(keyFor),
    JSON.parse(approved),
    map,
    process.env.STUDIO_CURATION_STRICT === "1",
  );
}
export async function readPattern(item: Pattern, file: string) {
  const key = keyFor(item);
  if (!key) throw new Error("도안 준비 중");
  const path = [item.id, item.revision, file].join("/");
  const bytes = await readFile(
    join(process.cwd(), "content-private", "patterns", path + ".bin"),
  );
  return openPack(bytes, path, key);
}
