import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { createHash } from "node:crypto";
import catalog from "../src/lib/patterns.json" with { type: "json" };
import { patternFiles } from "../src/lib/patterns.ts";
import { openPack, seal } from "../src/lib/pattern-pack.ts";

const root = process.argv[2];
if (!root)
  throw new Error("Expected a local directory produced by export_library.py");
for (const item of catalog) {
  const key = Buffer.from(
    (item.face
      ? process.env.PATTERN_CHARACTER_KEY
      : process.env.PATTERN_CORE_KEY) ?? "",
    "hex",
  );
  if (key.length !== 32) throw new Error("Missing publishing key");
  const hash = createHash("sha256");
  const files = patternFiles(item);
  for (const file of files) {
    const path = [item.id, item.revision, file].join("/");
    const raw = await readFile(join(root, path));
    hash.update(file).update(createHash("sha256").update(raw).digest());
    const dir = join("content-private", "patterns", item.id, item.revision);
    await mkdir(dir, { recursive: true });
    const dest = join(dir, file + ".bin");
    try {
      await writeFile(dest, seal(raw, path, key), { flag: "wx" });
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
    }
    if (!openPack(await readFile(dest), path, key).equals(raw))
      throw new Error(path);
  }
  if (hash.digest("hex").slice(0, 16) !== item.revision)
    throw new Error("Revision mismatch: " + item.id);
}
