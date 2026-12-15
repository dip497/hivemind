// A program that reads the wheel itself (Claude Code fullscreen) scrolls as far per wheel turn as
// the scrollback does. xterm sent it one step per wheel event, however far the wheel turned.
import { test, expect, _electron as electron, type ElectronApplication, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { seedAgents } from "./helpers/agents";
import { stopDaemons } from "./helpers/daemons";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "hm-program-wheel-"));
const repo = path.join(root, "repo");
const bin = path.join(root, "bin");
const xdg = path.join(root, "config");

let app: ElectronApplication;
let page: Page;

test.beforeAll(async () => {
  test.setTimeout(120_000);
  seedAgents(xdg, ["claude"]);
  fs.mkdirSync(repo);
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
  fs.mkdirSync(bin);
  // A Claude on the alternate screen that asks for the wheel (SGR mouse) and shows how many wheel
  // steps up and down it has been sent.
  fs.writeFileSync(path.join(bin, "claude"), `#!/usr/bin/env node
if (process.argv[2] === "--version") { console.log("2.0.0 (Claude Code)"); process.exit(0); }
let up = 0, down = 0;
const show = () => process.stdout.write("\\x1b[H\\x1b[2Jwheel up " + up + " down " + down + "\\r\\n");
process.stdin.setRawMode(true);
process.stdout.write("\\x1b[?1049h\\x1b[?1000h\\x1b[?1006h");
show();
process.stdin.on("data", (d) => {
  for (const m of d.toString("latin1").matchAll(/\\x1b\\[<(\\d+);\\d+;\\d+M/g)) {
    if (m[1] === "64") up++;
    if (m[1] === "65") down++;
  }
  show();
});
`, { mode: 0o755 });
  const env = { ...process.env, XDG_CONFIG_HOME: xdg, HOME: root, HIVEMIND_SHELL_ENV: "0", PATH: `${bin}${path.delimiter}${process.env.PATH}` } as Record<string, string>;
  delete env.ELECTRON_RUN_AS_NODE;
  app = await electron.launch({ args: [path.join(process.cwd(), "out/main/index.js"), "--no-sandbox"], cwd: repo, env });
  page = await app.firstWindow();
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.waitForSelector(".react-flow", { timeout: 30_000 });
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("hivemind:set-view-mode", { detail: { mode: "windows" } })));
  await page.waitForSelector('[data-community-view="windows"][data-community-ready="1"]');
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("hivemind:spawn-agent")));
  await page.locator('aside[aria-label="Layers"] [data-layer-tile^="tile-claude"]').first().click();
  await expect(page.locator("[data-community-slot] .xterm")).toHaveCount(1, { timeout: 15_000 });
  await expect.poll(() => screen(), { timeout: 20_000 }).toContain("wheel up 0 down 0");
});
test.afterAll(async () => {
  await app?.close();
  stopDaemons(xdg);
  fs.rmSync(root, { recursive: true, force: true });
});

const screen = () => page.evaluate(() => [...document.querySelectorAll(".xterm")]
  .map((x) => (x.parentElement as (HTMLElement & { __hmScreen?: () => string }) | null)?.__hmScreen?.() ?? "").join("\n"));

test("one wheel turn sends the program as many steps as it would scroll the scrollback", async () => {
  const term = page.locator("[data-community-slot] .xterm-screen");
  const box = (await term.boundingBox())!;
  const cell = await term.evaluate((el) => {
    const host = el.closest(".xterm")!.parentElement as HTMLElement & { __hmScreen: () => string };
    return el.clientHeight / host.__hmScreen().split("\n").length;
  });
  const lines = Math.trunc(120 / cell);
  expect(lines).toBeGreaterThan(1);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, 120);
  await expect.poll(screen).toContain(`wheel up 0 down ${lines}`);
  await page.mouse.wheel(0, -120);
  await expect.poll(screen).toContain(`wheel up ${lines} down ${lines}`);
});
