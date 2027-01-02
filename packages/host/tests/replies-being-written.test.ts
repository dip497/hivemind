// What an agent is writing, as a phone following its conversation is told it: each piece as its hook
// says it, alone; gone once the session file has the message whole, told with that same news.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ConversationEntry, ReplyBeingWritten, ReplyPiece } from "@hivemind/workspace-api/agents";
import { AuditLog } from "@hivemind/workspace-host/audit-log";
import { Intents } from "@hivemind/workspace-host/intents";
import { WorkspaceServer, type Connection } from "@hivemind/workspace-api/server";
import type { EventMessage } from "@hivemind/workspace-api/protocol";
import { conversations } from "../src/conversations.js";
import { FILE_WAIT_MS, RepliesBeingWritten } from "../src/replies-being-written.js";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "writing-"));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

const FORMAT = {
  id: "uuid", at: "timestamp",
  said: [{ require: { type: "assistant" }, who: "agent" as const, text: "text" }],
};
let n = 0;
const line = (text: string, at = Date.now()): string => `${JSON.stringify({ type: "assistant", uuid: `a${n++}`, timestamp: new Date(at).toISOString(), text })}\n`;

/** The screen of a phone following the agent of `t1`, as what it is sent makes it. */
function setup(file: string) {
  const writing = new RepliesBeingWritten();
  const server = new WorkspaceServer([conversations({ transcriptOf: () => ({ session: "s1", file, format: FORMAT }), runsHere: () => true, writing })], new Intents(new AuditLog({ file: path.join(tmp, "audit.jsonl") })));
  const phone = () => {
    const closing = new AbortController();
    const got: EventMessage[] = [];
    const c: Connection = { actor: { kind: "person" }, send: (m) => { got.push(m as EventMessage); }, closed: closing.signal };
    server.connect(c);
    const open = async () => (((await server.answer("agent.conversation", ["t1"], c)) as unknown as { result: { entries: ConversationEntry[]; writing?: ReplyBeingWritten[] } }).result);
    const pieces = () => got.filter((e) => e.event === "agent.writing").map((e) => (e.params as [string, ReplyPiece | null])[1]);
    const said = () => got.filter((e) => e.event === "agent.said").map((e) => { const p = e.params as unknown[]; return { texts: (p[1] as Array<{ text: string }>).map((x) => x.text), writing: p[4] }; });
    return { open, pieces, said, go: () => closing.abort() };
  };
  return { writing, phone };
}
const until = async (ok: () => boolean) => { for (let t = 0; t < 3000 && !ok(); t += 20) await wait(20); };

test("a phone that follows an agent is told each piece in order, one that opens part way gets what came so far, and nobody else anything", async () => {
  const file = path.join(tmp, "order.jsonl");
  fs.writeFileSync(file, line("Before.", Date.now() - 60_000));
  const { writing, phone } = setup(file);
  const [a, b, idle] = [phone(), phone(), phone()];
  assert.equal((await a.open()).writing, undefined, "nothing is being written yet");
  writing.wrote("t1", { message: "m1", part: 0, text: "One\n" });
  // Each hook is a connection of its own: the third may be heard before the second.
  writing.wrote("t1", { message: "m1", part: 2, text: "Three\n" });
  assert.deepEqual(a.pieces(), [{ message: "m1", part: 0, text: "One\n" }]);
  writing.wrote("t1", { message: "m1", part: 1, text: "Two\n" });
  writing.wrote("t1", { message: "m1", part: 1, text: "Two\n" });
  writing.wrote("other", { message: "m9", part: 0, text: "another agent's" });
  assert.deepEqual(a.pieces().map((p) => p!.text), ["One\n", "Two\n", "Three\n"]);
  assert.deepEqual((await b.open()).writing, [{ message: "m1", parts: 3, text: "One\nTwo\nThree\n" }]);
  assert.deepEqual(idle.pieces(), []);
  a.go();
  writing.wrote("t1", { message: "m1", part: 3, text: "Four" });
  assert.equal(a.pieces().length, 3, "nothing once it goes");
  assert.deepEqual(b.pieces().map((p) => p!.text), ["Four"]);
  b.go();
});

test("the finished message and the end of its preview come as one piece of news, whether finished, stopped part way, or in the file before its last piece", async () => {
  const file = path.join(tmp, "finished.jsonl");
  fs.writeFileSync(file, "");
  const { writing, phone } = setup(file);
  const [a, b] = [phone(), phone()];
  await a.open();
  await b.open();
  writing.wrote("t1", { message: "m1", part: 0, text: "\n\nFirst line\n" });
  writing.wrote("t1", { message: "m2", part: 0, text: "Next" });
  // Esc: the file has more of it than the last piece did.
  fs.appendFileSync(file, line("First line\nand half of ano"));
  await until(() => a.said().length > 0 && b.said().length > 0);
  for (const p of [a, b]) assert.deepEqual(p.said(), [{ texts: ["First line\nand half of ano"], writing: ["m2"] }]);
  const told = a.pieces().length;
  writing.wrote("t1", { message: "m1", part: 1, text: "late" });
  assert.equal(a.pieces().length, told, "a finished message is not begun again");
  // A short message: its file is read before its only piece is heard.
  fs.appendFileSync(file, line("Next one.") + line("Done."));
  await until(() => a.said().length > 1);
  writing.wrote("t1", { message: "m3", part: 0, text: "Done." });
  assert.equal(a.pieces().length, told);
  assert.deepEqual(writing.now("t1"), []);
  a.go();
  b.go();
});

test("words said long ago do not end a message that begins the same way", async () => {
  const file = path.join(tmp, "same.jsonl");
  fs.writeFileSync(file, line("Done. All tests pass.", Date.now() - 60_000));
  const { writing, phone } = setup(file);
  writing.wrote("t1", { message: "m1", part: 0, text: "Done." });
  const a = phone();
  assert.deepEqual((await a.open()).writing, [{ message: "m1", parts: 1, text: "Done." }]);
  a.go();
});

test("a message its file never says goes at the next turn, or soon after its own turn ends", async () => {
  const file = path.join(tmp, "never.jsonl");
  fs.writeFileSync(file, "");
  const { writing, phone } = setup(file);
  const a = phone();
  await a.open();
  writing.wrote("t1", { message: "m1", part: 0, text: "An answer that failed" });
  writing.began("t1");
  assert.deepEqual(a.pieces().at(-1), null);
  writing.wrote("t1", { message: "m2", part: 0, text: "Another" });
  writing.ended("t1");
  assert.equal(writing.now("t1").length, 1, "its file may still say it");
  await wait(FILE_WAIT_MS + 200);
  assert.deepEqual([writing.now("t1"), a.pieces().at(-1)], [[], null]);
  a.go();
});
