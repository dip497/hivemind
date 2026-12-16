/**
 * On Windows a hook is a `.cmd` launcher written into the agent's folder, and the hooks document
 * names only its path: no PowerShell starts, which endpoint security blocks when it is launched
 * with an encoded script. Rendered from any host through the real launch plan.
 */
import { expect, test } from "bun:test";
import YAML from "yaml";
import { hookPathsFor } from "../src/node.js";
import { defFromManifest } from "../src/manifest.js";
import { manifestRuntime } from "../src/runtime-manifest.js";
import { validatePlan, type LaunchRequest } from "../src/runtime.js";
import { AUTHORED, authoredYaml } from "./authored.js";

const claude = defFromManifest(YAML.parse(authoredYaml(AUTHORED.find((a) => a.id === "claude")!)));
const ctx = {
  tileSessionsDir: "C:\\Users\\ana\\AppData\\Roaming\\hivemind\\tile-sessions", trackerPath: "C:\\app\\resources\\t.cjs",
  planBridgeSock: "\\\\.\\pipe\\plan", hcpSock: "\\\\.\\pipe\\hcp", execPath: "C:\\app\\hivemind.exe",
  eventHookPath: "C:\\app\\resources\\e.cjs", sdkPath: "C:\\app\\resources\\hive-sdk.cjs",
} as Parameters<typeof hookPathsFor>[1];

function launch(over: { private?: string; execPath?: string; env?: Record<string, string> } = {}) {
  const req: LaunchRequest = {
    tileId: "hm:0123456789abcdef", cwd: "C:\\repo", args: [], phase: "spawn", platform: "win32",
    env: over.env ?? { LOCALAPPDATA: "C:\\Users\\ana\\AppData\\Local", APPDATA: "C:\\Users\\ana\\AppData\\Roaming", USERPROFILE: "C:\\Users\\ana" },
    paths: {
      private: over.private ?? "C:\\Users\\ana\\AppData\\Roaming\\hivemind\\agents\\claude",
      execPath: over.execPath ?? "C:\\Users\\ana\\AppData\\Local\\hivemind\\app-2026.12.0\\hivemind.exe",
      tileSessionsDir: ctx.tileSessionsDir, home: "C:\\Users\\ana", hooks: hookPathsFor(claude, ctx),
    },
  };
  const plan = validatePlan(manifestRuntime(claude, () => undefined)!.launch!(req));
  const settings = JSON.parse(plan.argsBefore![plan.argsBefore!.indexOf("--settings") + 1]!);
  const commands: string[] = Object.values(settings.hooks as Record<string, Array<{ hooks: Array<{ command: string }> }>>)
    .flatMap((groups) => groups.flatMap((g) => g.hooks.map((h) => h.command)));
  return { plan, commands };
}

test("every claude hook is a launcher path, and each launcher is written into the agent's folder", () => {
  const { plan, commands } = launch();
  expect(commands.length).toBeGreaterThan(3);
  for (const c of commands) {
    expect(c).toMatch(/^C:\/Users\/ana\/AppData\/Roaming\/hivemind\/agents\/claude\/hook-[0-9a-f]{16}\.cmd$/);
    expect(c.toLowerCase()).not.toContain("powershell");
    expect(plan.files?.[c.slice(c.lastIndexOf("/") + 1)]).toBeDefined();
  }
});

test("a launcher sets the hook's variables and runs it as node, without spelling the user's folder", () => {
  const { plan, commands } = launch();
  const body = plan.files![commands[0]!.slice(commands[0]!.lastIndexOf("/") + 1)]!;
  const lines = body.split("\r\n");
  expect(lines.slice(0, 2)).toEqual(["@echo off", "setlocal DisableDelayedExpansion"]);
  expect(lines).toContain('set "HIVEMIND_TILE=hm:0123456789abcdef"');
  expect(lines).toContain('set "ELECTRON_RUN_AS_NODE=1"');
  expect(lines.find((l) => l.startsWith('"'))).toMatch(/^"%LOCALAPPDATA%\\hivemind\\app-2026\.12\.0\\hivemind\.exe" "C:\\app\\resources\\/);
  expect(lines.at(-2)).toBe("exit /b %ERRORLEVEL%");
});

test("a user folder outside ASCII is named by its variable, so cmd never reads it in the wrong code page", () => {
  const env = { LOCALAPPDATA: "C:\\Users\\José\\AppData\\Local" };
  const { plan, commands } = launch({ private: "C:\\ud\\claude", execPath: "C:\\Users\\José\\AppData\\Local\\hivemind\\hivemind.exe", env });
  const body = plan.files![commands[0]!.slice(commands[0]!.lastIndexOf("/") + 1)]!;
  expect(body).toContain('"%LOCALAPPDATA%\\hivemind\\hivemind.exe"');
  expect(/[^\x00-\x7e]/.test(body)).toBe(false);
});

test("a percent sign is doubled, so cmd does not expand it", () => {
  const { plan, commands } = launch({ private: "C:\\ud\\claude", execPath: "C:\\100%\\hivemind.exe", env: {} });
  expect(plan.files![commands[0]!.slice(commands[0]!.lastIndexOf("/") + 1)]).toContain('"C:\\100%%\\hivemind.exe"');
});

test("where a launcher cannot be written safely, the hook keeps the PowerShell form", () => {
  // A space in the agent's folder: the bare path would split in a shell.
  expect(launch({ private: "C:\\Users\\Ana Maria\\hivemind\\claude" }).commands[0]).toContain("-EncodedCommand");
  // A name outside ASCII that no profile variable covers.
  expect(launch({ private: "C:\\ud\\claude", execPath: "D:\\Programme\\Größe\\hivemind.exe", env: {} }).commands[0]).toContain("-EncodedCommand");
});

test("other platforms are untouched: no launcher files", () => {
  const req: LaunchRequest = {
    tileId: "hm:1", cwd: "/r", args: [], env: {}, phase: "spawn", platform: "linux",
    paths: { private: "/ud/agents/claude", execPath: "/opt/hivemind", tileSessionsDir: "/ud/ts", home: "/home/u", hooks: hookPathsFor(claude, { ...ctx, execPath: "/opt/hivemind" }) },
  };
  const plan = manifestRuntime(claude, () => undefined)!.launch!(req);
  expect(Object.keys(plan.files ?? {}).filter((f) => f.endsWith(".cmd"))).toEqual([]);
});
