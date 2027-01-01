import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { isOpenedByApps, onAnotherComputer, readPath, tabPath } from "../../src/shared/file-path";
import { foundPaths, possiblePaths } from "../../src/renderer/src/terminal-file-links";

test("a printed path is read with its place, whatever wrote it", () => {
  for (const [text, read] of [
    ["src/a.ts", { path: "src/a.ts" }],
    ["src/a.ts:12:4", { path: "src/a.ts", line: 12, col: 4 }],
    ["src/a.ts(12,4)", { path: "src/a.ts", line: 12, col: 4 }],
    ["src/a.ts:12.", { path: "src/a.ts", line: 12 }],
    ["file:///w/My%20Docs/a.md#L7", { path: "/w/My Docs/a.md", line: 7 }],
    ["file:///C:/w/a.md", { path: "C:/w/a.md" }],
    ["app/(docs)/layout.tsx),", { path: "app/(docs)/layout.tsx" }],
    ["notes (1)", { path: "notes (1)" }],
  ] as const) assert.deepEqual(readPath(text), read, text);
});

test("one file is one tab: named from the project's folder inside it, in full outside", () => {
  for (const [repo, path, tab] of [
    ["/w", "/w/src/a.ts", "src/a.ts"],
    ["/w/", "./src/a.ts", "src/a.ts"],
    ["/w", "/w2/a.ts", "/w2/a.ts"],
    ["machine://box/home/me/w", "/home/me/w/a.ts", "a.ts"],
    ["C:\\w", "C:\\w\\src\\a.ts", "src/a.ts"],
  ] as const) assert.equal(tabPath(repo, path), tab, path);
});

test("a printed path names another computer only when it leaves the project's own share", () => {
  for (const [folder, asked, other] of [
    ["C:\\w", "\\\\evil\\share\\a.ts", true],
    ["C:\\w", "//evil/share/a.ts", true],
    ["C:\\w", readPath("file:////evil/share/a.ts").path, true],
    ["C:\\w", "\\\\?\\UNC\\evil\\share\\a.ts", true],
    ["\\\\nas\\work\\w", "\\\\evil\\work\\a.ts", true],
    ["\\\\nas\\work\\w", "src/a.ts", false],
    ["\\\\nas\\work\\w", "\\\\NAS\\work\\b.ts", false],
    ["C:\\w", "D:\\a.ts", false],
  ] as const) assert.equal(onAnotherComputer(folder, path.win32.resolve(folder, asked)), other, asked);
});

test("a click hands an app what it shows, never what could run", () => {
  for (const file of ["/w/QA-8.7.9.xlsx", "/w/a.PDF", "/w/a.key", "/w/a.ts", "/w/a.png"]) assert.equal(isOpenedByApps(file), true, file);
  for (const file of ["/w/Evil.app", "/w/a.command", "/w/a.sh", "/w/a.py", "/w/a.js", "/w/a.pdf.exe", "/w/a.xlsm", "/w/a.xlsb", "/w/a.accdb", "/w/a.RData", "/w/a.one", "/w/a.blend", "/w/a.xlt", "/w/a.constructor", "/w/a.__proto__", "/w/a.toString", "/w/a.dmg", "/w/a.desktop", "/w/a.webloc", "/w/a.terminal", "/w/run", "/w/.pdf"])
    assert.equal(isOpenedByApps(file), false, file);
});

/** What a line links to when exactly these exist. */
const linked = (line: string, files: string[], folders: string[] = []) => {
  const asked = possiblePaths(line);
  return foundPaths(asked, asked.map((p) => {
    const { path } = readPath(p.text);
    return files.includes(path) ? { path, kind: "file" as const } : folders.includes(path) ? { path, kind: "folder" as const } : null;
  })).map((p) => { assert.equal(line.slice(p.from, p.from + p.text.length), p.text); return p.text; });
};

test("a line links the files that are there, with spaces and brackets, and nothing else", () => {
  for (const [line, files, links] of [
    ["see CHANGELOG.md.", ["CHANGELOG.md"], ["CHANGELOG.md"]],
    ["⏺ Update(src/a.ts)", ["src/a.ts"], ["src/a.ts"]],
    ["at run (/w/a.ts:12:4)", ["/w/a.ts"], ["/w/a.ts:12:4"]],
    ["Read /w/My Docs/a (1).md now", ["/w/My Docs/a (1).md"], ["/w/My Docs/a (1).md"]],
    ["open '/w/one two three four five six.md'", ["/w/one two three four five six.md"], ["/w/one two three four five six.md"]],
    ["site/app/(docs)/layout.tsx and b.ts", ["site/app/(docs)/layout.tsx", "b.ts"], ["site/app/(docs)/layout.tsx", "b.ts"]],
    ["https://example.com/a.ts", ["a.ts", "/example.com/a.ts"], []],
    ["nothing.here or and/or", [], []],
  ] as const) assert.deepEqual(linked(line, [...files]).sort(), [...links].sort(), line);
  assert.deepEqual(linked("the docs.d folder, or ./docs.d", [], ["docs.d", "./docs.d"]), ["./docs.d"]);
});
