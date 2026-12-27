// What the site answers for an address, on a small built site: pages, their slash, and downloads.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { answerFor } from "./routes.mjs";
import { DOWNLOADS } from "./downloads.mjs";

const root = `${mkdtempSync(join(tmpdir(), "hivemind-site-"))}/`;
mkdirSync(join(root, "download"));
for (const page of ["index.html", "download/index.html"]) writeFileSync(join(root, page), "<!doctype html>");
after(() => rmSync(root, { recursive: true, force: true }));

test("/download/ is a page of its own, and /download leads to it", () => {
  assert.equal(answerFor("/download/", root).path, "/download/index.html");
  const { status, location } = answerFor("/download?from=readme", root);
  assert.deepEqual([status, location], [301, "/download/?from=readme"]);
});

test("a download link under it still goes to the current release", () => {
  const { status, location } = answerFor("/download/linux", root);
  assert.deepEqual([status, location], [302, DOWNLOADS.linux]);
});

test("an address with nothing there has no answer", () => {
  assert.equal(answerFor("/download/nope", root), null);
  assert.equal(answerFor("/nope/", root), null);
});
