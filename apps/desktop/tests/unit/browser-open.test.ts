import { test } from "node:test";
import assert from "node:assert/strict";
import {
  htmlFileUrl,
  isHtmlPath,
  opensIn,
  webUrlForInternalBrowser,
} from "../../src/renderer/src/browser-open";

test("isHtmlPath recognizes html files only", () => {
  assert.equal(isHtmlPath("index.html"), true);
  assert.equal(isHtmlPath("docs/page.htm"), true);
  assert.equal(isHtmlPath("src/index.HTML"), true);
  assert.equal(isHtmlPath("src/index.ts"), false);
  assert.equal(isHtmlPath("README.md"), false);
});

test("htmlFileUrl builds an encoded file URL for local repo-relative html", () => {
  assert.equal(
    htmlFileUrl("/home/me/site", "pages/hello world.html"),
    "file:///home/me/site/pages/hello%20world.html",
  );
});

test("htmlFileUrl refuses remote workspaces and traversal", () => {
  assert.equal(htmlFileUrl("ssh://me@host/repo", "index.html"), null);
  assert.equal(htmlFileUrl("/home/me/site", "../secret.html"), null);
  assert.equal(htmlFileUrl("/home/me/site", "/tmp/other.html"), null);
});

test("webUrlForInternalBrowser keeps http urls for the internal browser", () => {
  assert.equal(webUrlForInternalBrowser("https://example.com/a?q=1"), "https://example.com/a?q=1");
  assert.equal(webUrlForInternalBrowser("http://localhost:5173"), "http://localhost:5173");
  assert.equal(webUrlForInternalBrowser("ftp://example.com/file"), null);
});

test("a project's page opens in its Browser tile, a document in its own app, the rest in the Code tile, outside the project too", () => {
  for (const [tab, where] of [
    ["docs/index.html", "browser"], ["spec.pdf", "app"], ["src/main.ts", "editor"], ["Makefile", "editor"], ["logo.png", "editor"],
    ["/other/index.html", "editor"], ["/other/spec.pdf", "app"], ["/other/QA-scope-8.7.9.xlsx", "app"], ["Plan.DOCX", "app"], ["demo.mov", "app"],
    ["app.zip", "app"], ["data.csv", "editor"], ["server.key", "editor"], [".numbers", "editor"],
  ] as const) assert.equal(opensIn(tab, "hivemind"), where, tab);
});

test("with files set to the default app, all an app may open goes there; a script or an unknown type stays in the Code tile", () => {
  for (const [tab, where] of [
    ["docs/index.html", "app"], ["src/main.ts", "app"], ["logo.png", "app"], ["/other/data.csv", "app"], ["spec.pdf", "app"],
    ["run.command", "editor"], ["deploy.sh", "editor"], ["tool.py", "editor"], ["a.js", "editor"], ["Makefile", "editor"],
  ] as const) assert.equal(opensIn(tab, "default-app"), where, tab);
});
