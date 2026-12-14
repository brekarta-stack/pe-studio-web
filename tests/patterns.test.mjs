import test from "node:test";
import assert from "node:assert/strict";
import items from "../src/lib/patterns.json" with { type: "json" };
import { patternFiles, filterRelease } from "../src/lib/patterns.ts";
const revisions = Object.fromEntries(
  items.map((row) => [row.id, row.revision]),
);
test("64가지 모형과 별도 기본형 티라노", () => {
  assert.equal(new Set(items.map((x) => x.id)).size, 65);
  assert.equal(new Set(items.map((x) => x.name)).size, 64);
  assert.equal(items.filter((x) => x.face).length, 27);
  for (const row of items) {
    assert.match(row.id, /^[a-z]+$/);
    assert.match(row.revision, /^[0-9a-f]{16}$/);
    assert.ok(row.pages > 0 && row.pieces > 0 && row.size.every((n) => n > 0));
    assert.equal(patternFiles(row).includes("face.pdf"), row.face);
    assert.equal(
      patternFiles(row).includes("duplex.pdf"),
      row.id === "classic",
    );
    assert.ok(!patternFiles(row).includes("../guide.pdf"));
  }
});
test("승인한 파일 버전만 제공하고 반려·미승인·고립된 기본형을 숨김", () => {
  assert.deepEqual(filterRelease(items, {}, {}, false), []);
  assert.equal(filterRelease(items, revisions, {}, false).length, 65);
  assert.equal(filterRelease(items, revisions, {}, true).length, 0);
  assert.deepEqual(
    filterRelease(
      items,
      revisions,
      { paper_car: { status: "approved" } },
      true,
    ).map((x) => x.id),
    ["car"],
  );
  assert.equal(
    filterRelease(
      items,
      { ...revisions, car: "old" },
      { paper_trex: { status: "rejected" } },
      false,
    ).length,
    62,
  );
});
import { randomBytes } from "node:crypto";
import { openPack, seal } from "../src/lib/pattern-pack.ts";
test("도면 데이터와 모델 및 파일 이름을 함께 검증한다", () => {
  const key = randomBytes(32),
    src = Buffer.from("print sheet");
  const pack = seal(src, "rabbit/print.pdf", key);
  assert.deepEqual(openPack(pack, "rabbit/print.pdf", key), src);
  assert.throws(() => openPack(pack, "rabbit/guide.pdf", key));
  assert.throws(() => openPack(pack, "rabbit/print.pdf", randomBytes(32)));
  pack[29] ^= 1;
  assert.throws(() => openPack(pack, "rabbit/print.pdf", key));
});
test("일반 모형만 승인한 경우 캐릭터 27종은 열리지 않는다", () => {
  const core = Object.fromEntries(
    items.filter((x) => !x.face).map((x) => [x.id, x.revision]),
  );
  const list = filterRelease(items, core, {}, false);
  assert.equal(new Set(list.map((x) => x.name)).size, 37);
  assert.ok(list.every((x) => !x.face));
});
