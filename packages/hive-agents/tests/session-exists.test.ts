// A resume the manifest can check before handing it to the agent.
import { expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import YAML from "yaml";
import { sessionExists, sessionFile, sessionFileOf } from "../src/session.js";
import { defFromManifest } from "../src/manifest.js";
import { AUTHORED, authoredYaml } from "./authored.js";

const PATTERN = "{home}/.claude/projects/*/{id}.jsonl";

test("a session is found under any one directory, and only there", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "sx-"));
  fs.mkdirSync(path.join(home, ".claude", "projects", "-repo"), { recursive: true });
  fs.writeFileSync(path.join(home, ".claude", "projects", "-repo", "abc-1.jsonl"), "{}");
  expect(sessionExists(PATTERN, "abc-1", home)).toBe(true);
  expect(sessionExists(PATTERN, "abc-2", home)).toBe(false);
  expect(sessionExists("{home}/.claude/projects/-repo/{id}.jsonl", "abc-1", home)).toBe(true);
  // An id that could leave the store is never looked up.
  expect(sessionExists(PATTERN, "../../etc/passwd", home)).toBe(false);
  // No store at all: nothing to resume.
  expect(sessionExists(PATTERN, "abc-1", path.join(home, "nope"))).toBe(false);
  fs.rmSync(home, { recursive: true, force: true });
});

test("the manifest may only name a store inside home, with {id} and at most one whole-segment *", () => {
  const base = YAML.parse(authoredYaml(AUTHORED.find((a) => a.id === "claude")!));
  const withExists = (exists: string) => ({ ...base, session: { ...base.session, resume: { ...base.session.resume, exists } } });
  expect(defFromManifest(withExists(PATTERN)).session!.resume!.exists).toBe(PATTERN);
  for (const bad of ["/etc/{id}", "{home}/../{id}.jsonl", "{home}/.claude/projects/x.jsonl", "{home}/*/*/{id}", "{home}/p*/{id}"]) {
    expect(() => defFromManifest(withExists(bad)), bad).toThrow(/session.resume.exists/);
  }
});

test("a session's file is found where its store says, under any one directory; none when it is not there, or the id could leave the store", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "sf-"));
  const at = path.join(home, ".claude", "projects", "-repo", "abc-1.jsonl");
  fs.mkdirSync(path.dirname(at), { recursive: true });
  fs.writeFileSync(at, "{}");
  expect(sessionFile(PATTERN, "abc-1", home)).toBe(at);
  expect(sessionFile("{home}/.claude/projects/-repo/{id}.jsonl", "abc-1", home)).toBe(at);
  expect(sessionFile(PATTERN, "abc-2", home)).toBeNull();
  expect(sessionFile(PATTERN, "../../etc/passwd", home)).toBeNull();
  expect(sessionFile(PATTERN, "abc-1", path.join(home, "nope"))).toBeNull();
  // Moved under another directory, it is found there; gone, it is none.
  const moved = path.join(home, ".claude", "projects", "-other", "abc-1.jsonl");
  fs.mkdirSync(path.dirname(moved), { recursive: true });
  fs.renameSync(at, moved);
  expect(sessionFile(PATTERN, "abc-1", home)).toBe(moved);
  fs.rmSync(moved);
  expect(sessionFile(PATTERN, "abc-1", home)).toBeNull();
  fs.rmSync(home, { recursive: true, force: true });
});

test("a conversation is found in a store that names each session in its first line, whatever the file is called", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "sfo-"));
  const dir = path.join(home, ".pi", "agent", "sessions", "--w--");
  fs.mkdirSync(dir, { recursive: true });
  const head = (id: string, type = "session") => `${JSON.stringify({ type, id, cwd: "/w" })}\n`;
  const kept = path.join(dir, "2026-12-09T11-48-02_s-1.jsonl");
  fs.writeFileSync(kept, head("s-1"));
  fs.writeFileSync(path.join(dir, "elsewhere.jsonl"), head("s-2"));
  fs.writeFileSync(path.join(dir, "s-3.jsonl"), head("s-3", "note"));
  const base = YAML.parse(authoredYaml(AUTHORED.find((a) => a.id === "pi")!));
  const def = defFromManifest({ ...base, session: { resume: { args: ["--session", "{id}"], find: { strategy: "jsonl-header", root: "{home}/.pi/agent/sessions", cwdPath: "cwd", idPath: "id", require: { type: "session" } } } } });
  expect(sessionFileOf(def, "s-1", home)).toBe(kept);
  // Its name need not hold the id: the header says which session it is.
  expect(sessionFileOf(def, "s-2", home)).toBe(path.join(dir, "elsewhere.jsonl"));
  // A first line the store does not count as a session header names none.
  expect(sessionFileOf(def, "s-3", home)).toBeNull();
  expect(sessionFileOf(def, "s-9", home)).toBeNull();
  expect(sessionFileOf(def, "../../etc/passwd", home)).toBeNull();
  fs.rmSync(home, { recursive: true, force: true });
});
