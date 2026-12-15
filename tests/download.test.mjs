import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { GET, HEAD } from "../src/app/download/app/route.ts";

test("기존 설치 링크는 도안실로 연결한다", async () => {
  for (const request of [GET, HEAD]) {
    const response = await request();
    assert.equal(response.status, 307);
    assert.equal(response.headers.get("location"), "/download");
  }
});

test("도안실에서 설치 파일을 안내하지 않는다", () => {
  const page = readFileSync(new URL("../src/app/download/page.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(page, /Windows|SoftwareApplication|downloadUrl|DOWNLOAD\.href|download\/app/);
  assert.match(page, /<Library items=/);
});

test("운영 도안실 연결", {skip: process.env.CHECK_DOWNLOAD_LIVE !== "1"}, async () => {
  const url = new URL("https://www.papercraft.kr/download/app");
  const res = await fetch(url, {redirect: "manual"});
  assert.equal(res.status, 307);
  assert.equal(new URL(res.headers.get("location"), url).href, "https://www.papercraft.kr/download");
  const page = await fetch("https://www.papercraft.kr/download");
  assert.equal(page.status, 200);
  assert.match(await page.text(), /티라노사우루스/);
});
