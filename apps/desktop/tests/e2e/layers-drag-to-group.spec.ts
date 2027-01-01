// A tile moves to another group from the Layers panel: its row dragged onto that frame's group is
// listed there, and on the canvas it is laid out inside that frame.
import { test, expect, _electron as electron, type ElectronApplication, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
let app: ElectronApplication;
let page: Page;
let dir = "";
let frameA = "";
let frameB = "";

const panel = () => page.locator('aside[aria-label="Layers"]');
const group = (id: string) => panel().locator(`[data-layers-frame="${id}"]`).locator("..");

async function addFrame(): Promise<string> {
  const before = await page.locator(".react-flow__node-frame").count();
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("hivemind:add-frame")));
  await expect(page.locator(".react-flow__node-frame")).toHaveCount(before + 1);
  return page.evaluate(() => { const a = [...document.querySelectorAll(".react-flow__node-frame")]; return a[a.length - 1]!.getAttribute("data-id")!; });
}
async function shellIn(frameId: string): Promise<void> {
  const before = await page.locator(".react-flow__node-terminal").count();
  await page.evaluate((id) => window.dispatchEvent(new CustomEvent("hivemind:frame-open", { detail: { frameId: id, kind: "shell" } })), frameId);
  await expect(page.locator(".react-flow__node-terminal")).toHaveCount(before + 1, { timeout: 15_000 });
}
/** Whether the tile's node sits inside the frame's node on the canvas. */
const inside = (tileId: string, frameId: string) => page.evaluate(([t, f]) => {
  const a = document.querySelector(`.react-flow__node[data-id="${t}"]`)!.getBoundingClientRect();
  const b = document.querySelector(`.react-flow__node[data-id="${f}"]`)!.getBoundingClientRect();
  const cx = a.left + a.width / 2, cy = a.top + a.height / 2;
  return cx > b.left && cx < b.right && cy > b.top && cy < b.bottom;
}, [tileId, frameId]);

test.beforeAll(async () => {
  dir = fs.mkdtempSync("/tmp/hm-layers-drag-");
  for (const d of ["home", "xdg"]) fs.mkdirSync(path.join(dir, d));
  app = await electron.launch({
    args: [path.join(APP_DIR, "out/main/index.js"), "--no-sandbox", `--user-data-dir=${dir}/ud`],
    cwd: APP_DIR,
    env: { ...process.env, HOME: path.join(dir, "home"), XDG_CONFIG_HOME: path.join(dir, "xdg"), SHELL: "/bin/sh" },
  });
  page = await app.firstWindow();
  // On a person's own desktop, their mouse over the window is no part of the test.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setIgnoreMouseEvents(true));
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.waitForSelector(".react-flow", { timeout: 15_000 });
  frameA = await addFrame();
  frameB = await addFrame();
  await shellIn(frameA);
  await shellIn(frameA);
  await shellIn(frameB);
  await expect(group(frameA).locator("[data-layer-tile]")).toHaveCount(2);
});
test.afterAll(async () => {
  try { await Promise.race([app?.close(), new Promise((r) => setTimeout(r, 8_000))]); } catch { /* gone */ }
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
});

test("a tile row dropped on another frame's group moves the tile into that frame", async () => {
  const row = group(frameA).locator("[data-layer-tile]").first();
  const tileId = (await row.getAttribute("data-layer-tile"))!;
  expect(await inside(tileId, frameA)).toBe(true);
  await row.dragTo(panel().locator(`[data-layers-frame="${frameB}"]`));
  await expect(group(frameB).locator(`[data-layer-tile="${tileId}"]`)).toHaveCount(1);
  await expect(group(frameA).locator("[data-layer-tile]")).toHaveCount(1);
  await expect.poll(() => inside(tileId, frameB)).toBe(true);
  expect(await inside(tileId, frameA)).toBe(false);
  await expect(panel().locator("[data-layers-drop]")).toHaveCount(0);
});

test("dropped back on its own frame, a tile stays where it is", async () => {
  const row = group(frameB).locator("[data-layer-tile]").first();
  const tileId = (await row.getAttribute("data-layer-tile"))!;
  const at = () => page.evaluate((t) => document.querySelector(`.react-flow__node[data-id="${t}"]`)!.getAttribute("style"), tileId);
  const before = await at();
  await row.dragTo(panel().locator(`[data-layers-frame="${frameB}"]`));
  await page.waitForTimeout(300);
  expect(await at()).toBe(before);
  await expect(group(frameB).locator("[data-layer-tile]")).toHaveCount(2);
});

test("a row that cannot be sorted there, a pinned one, still goes into the frame whose row it is dropped on", async () => {
  const [pinned] = await group(frameB).locator("[data-layer-tile]").evaluateAll((els) => els.map((e) => e.getAttribute("data-layer-tile")!));
  await panel().locator(`[data-layer-tile="${pinned}"]`).click({ button: "right" });
  await page.getByRole("menuitem", { name: /^Pin/ }).click();
  const row = panel().locator(`[data-layers-pinned] [data-layer-tile="${pinned}"]`);
  await expect(row).toHaveCount(1);
  await row.dragTo(group(frameA).locator("[data-layer-tile]").first());
  await expect.poll(() => inside(pinned!, frameA)).toBe(true);
  await expect(panel().locator("[data-layers-drop]")).toHaveCount(0);
  await expect(panel().locator("[data-layers-moved]")).toHaveText(/ moved to /);
});
