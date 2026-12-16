// A program a session runs with no shell in front that stops itself on Ctrl+Z, as Claude Code
// does, comes back on its own: there is no `fg` to type.
import { expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { continueAfterSuspend } from "../src/no-suspend.ts";

const STOPS_ON_CTRL_Z = `process.stdin.on("data", (d) => {
  if (d.includes(0x1a)) { process.kill(process.pid, "SIGSTOP"); process.stdout.write("back\\n"); }
});`;

function agent() {
  const child = spawn(process.execPath, ["-e", STOPS_ON_CTRL_Z], { detached: true, stdio: ["pipe", "pipe", "inherit"] });
  let out = "";
  child.stdout!.on("data", (d) => { out += d; });
  return { child, said: () => out };
}

const settle = (ms: number) => new Promise((r) => setTimeout(r, ms));

test.skipIf(process.platform === "win32")("Ctrl+Z sent to a session: the program it stopped is continued", async () => {
  const { child, said } = agent();
  await settle(300);
  child.stdin!.write("\x1a");
  continueAfterSuspend(child.pid!, "\x1a");
  await settle(2000);
  try { expect(said()).toBe("back\n"); } finally { process.kill(-child.pid!, "SIGKILL"); }
});

test.skipIf(process.platform === "win32")("other keys never signal the program", () => {
  const sent: number[] = [];
  continueAfterSuspend(4242, "hello\r", (pid) => { sent.push(pid); });
  expect(sent).toEqual([]);
});

test.skipIf(process.platform === "win32")("Ctrl+Z as the kitty keyboard protocol sends it counts too", async () => {
  const sent: number[] = [];
  continueAfterSuspend(4242, "\x1b[122;5u", (pid) => { sent.push(pid); });
  await settle(1700);
  expect(sent).toEqual([-4242, -4242, -4242]);
});
