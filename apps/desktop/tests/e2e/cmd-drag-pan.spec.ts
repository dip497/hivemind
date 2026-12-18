// ⌘ (Ctrl off a Mac) is the canvas's key from anywhere: ⌘+drag pans, ⌘+scroll zooms, over the
// selected terminal too while it has the keyboard. Space is only ever a typed space.
import { test, expect, _electron as electron, type ElectronApplication, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const MOD = process.platform === "darwin" ? "Meta" : "Control";
let app: ElectronApplication;
let page: Page;
let dir = "";

const camera = () => page.evaluate(() => {
  const m = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)\s*scale\(([-\d.]+)\)/.exec((document.querySelector(".react-flow__viewport") as HTMLElement).style.transform)!;
  return { x: Number(m[1]), y: Number(m[2]), zoom: Number(m[3]) };
});
const screen = () => page.evaluate(() => [...document.querySelectorAll(".react-flow__node-terminal .xterm")]
  .map((x) => (x.parentElement as (HTMLElement & { __hmScreen?: () => string }) | null)?.__hmScreen?.() ?? "").join("\n"));
const termBox = async () => (await page.locator(".react-flow__node-terminal .xterm-screen").boundingBox())!;

test.beforeAll(async () => {
  dir = fs.mkdtempSync("/tmp/hm-cmd-pan-");
  for (const d of ["home", "xdg"]) fs.mkdirSync(path.join(dir, d));
  app = await electron.launch({
    args: [path.join(APP_DIR, "out/main/index.js"), "--no-sandbox", `--user-data-dir=${dir}/ud`],
    cwd: APP_DIR,
    env: { ...process.env, HOME: path.join(dir, "home"), XDG_CONFIG_HOME: path.join(dir, "xdg"), SHELL: "/bin/sh" },
  });
  page = await app.firstWindow();
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.waitForSelector(".react-flow", { timeout: 15_000 });
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("hivemind:add-frame")));
  await page.waitForTimeout(300);
  const id = await page.evaluate(() => document.querySelector(".react-flow__node-frame")!.getAttribute("data-id"));
  await page.evaluate((frameId) => window.dispatchEvent(new CustomEvent("hivemind:frame-open", { detail: { frameId, kind: "shell" } })), id);
  await expect(page.locator(".react-flow__node-terminal .xterm")).toHaveCount(1, { timeout: 15_000 });
  // Select the terminal and give it the keyboard.
  const term = page.locator(".react-flow__node-terminal .xterm-screen");
  await term.click();
  await term.click();
  await expect(page.locator(".react-flow__node-terminal .hm-node-selected")).toHaveCount(1);
  await expect.poll(() => page.evaluate(() => document.activeElement?.classList.contains("xterm-helper-textarea"))).toBe(true);
});
test.afterAll(async () => {
  try { await Promise.race([app?.close(), new Promise((r) => setTimeout(r, 8_000))]); } catch { /* gone */ }
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
});

test("⌘/Ctrl+drag over the selected terminal pans the canvas, both ways", async () => {
  const box = await termBox();
  const x = box.x + box.width / 2, y = box.y + Math.min(box.height / 2, 150);
  const before = await camera();
  await page.mouse.move(x, y);
  await page.keyboard.down(MOD);
  await page.mouse.down();
  await page.mouse.move(x - 60, y - 40, { steps: 6 });
  await page.mouse.move(x - 120, y - 80, { steps: 6 });
  await page.mouse.up();
  await page.keyboard.up(MOD);
  const after = await camera();
  expect(after.x).toBeCloseTo(before.x - 120, 0);
  expect(after.y).toBeCloseTo(before.y - 80, 0);
  expect(after.zoom).toBe(before.zoom);
});

test("⌘/Ctrl+scroll over the selected terminal zooms", async () => {
  const box = await termBox();
  await page.mouse.move(box.x + box.width / 2, box.y + Math.min(box.height / 2, 150));
  const before = await camera();
  await page.keyboard.down(MOD);
  await page.mouse.wheel(0, 200);
  await page.keyboard.up(MOD);
  await expect.poll(async () => (await camera()).zoom).toBeLessThan(before.zoom);
});

test("Space in the terminal types, and Space+drag does not pan", async () => {
  const box = await termBox();
  const x = box.x + box.width / 2, y = box.y + Math.min(box.height / 2, 150);
  await page.keyboard.type("echo a");
  await page.keyboard.press("Space");
  await page.keyboard.type("b");
  const before = await camera();
  await page.keyboard.down("Space");
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - 100, y - 50, { steps: 6 });
  await page.mouse.up();
  await page.keyboard.up("Space");
  expect(await camera()).toEqual(before);
  await page.keyboard.press("Enter");
  await expect.poll(screen, { timeout: 5_000 }).toMatch(/^a b$/m);
});
