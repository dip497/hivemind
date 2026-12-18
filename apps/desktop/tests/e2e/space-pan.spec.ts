// Space held pans the canvas whatever has the keyboard, as in Figma: Space+scroll over the selected
// terminal moves the camera instead of the scrollback, while a Space tapped in it still types.
import { test, expect, _electron as electron, type ElectronApplication, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
let app: ElectronApplication;
let page: Page;
let dir = "";

const camera = () => page.evaluate(() => (document.querySelector(".react-flow__viewport") as HTMLElement).style.transform);
const screen = () => page.evaluate(() => [...document.querySelectorAll(".react-flow__node-terminal .xterm")]
  .map((x) => (x.parentElement as (HTMLElement & { __hmScreen?: () => string }) | null)?.__hmScreen?.() ?? "").join("\n"));

test.beforeAll(async () => {
  dir = fs.mkdtempSync("/tmp/hm-space-");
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
  await expect(page.locator(".react-flow__node-terminal.selected, .react-flow__node-terminal .hm-node-selected")).not.toHaveCount(0);
  await expect.poll(() => page.evaluate(() => document.activeElement?.classList.contains("xterm-helper-textarea"))).toBe(true);
});
test.afterAll(async () => {
  try { await Promise.race([app?.close(), new Promise((r) => setTimeout(r, 8_000))]); } catch { /* gone */ }
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
});

test("Space+scroll over the selected terminal pans the canvas and types nothing", async () => {
  const box = (await page.locator(".react-flow__node-terminal .xterm-screen").boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.keyboard.type("echo a");
  const before = await camera();
  await page.keyboard.down("Space");
  await page.mouse.wheel(0, 200);
  await page.keyboard.up("Space");
  await expect.poll(camera).not.toBe(before);
  // The terminal still has the keyboard, and the pan typed no space into it.
  await page.keyboard.type("b");
  await page.keyboard.press("Enter");
  await expect.poll(screen, { timeout: 5_000 }).toMatch(/^ab$/m);
});

test("a Space tapped in the terminal types, before the key that follows it", async () => {
  await page.keyboard.type("echo c");
  await page.keyboard.press("Space");
  await page.keyboard.type("d");
  // Typed fast, the next key goes down before Space comes up.
  await page.keyboard.down("Space");
  await page.keyboard.down("e");
  await page.keyboard.up("Space");
  await page.keyboard.up("e");
  await page.keyboard.press("Enter");
  await expect.poll(screen, { timeout: 5_000 }).toMatch(/^c d e$/m);
});

test("without Space, a scroll over the selected terminal leaves the camera where it is", async () => {
  const box = (await page.locator(".react-flow__node-terminal .xterm-screen").boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + Math.min(box.height / 2, 100));
  const before = await camera();
  await page.mouse.wheel(0, 200);
  await page.waitForTimeout(300);
  expect(await camera()).toBe(before);
});
