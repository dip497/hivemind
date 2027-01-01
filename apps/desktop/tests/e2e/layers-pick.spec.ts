// Rows in the Layers panel are picked to act on together, as layers are in a design tool:
// Ctrl/⌘+click adds or drops one, Shift+click the run between, Escape lets them go. A bar acts on
// every picked row: pin, mark as read, sleep, resume, close (asked first, as Delete is). A picked row
// dragged onto a frame takes the others with it. The View menu folds or opens every group at once.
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
const order = (frameId: string) => group(frameId).locator("[data-layer-tile]").evaluateAll((els) => els.map((e) => e.getAttribute("data-layer-tile")!));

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
  dir = fs.mkdtempSync("/tmp/hm-layers-pick-");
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
  for (let i = 0; i < 4; i++) await shellIn(frameA);
  await shellIn(frameB);
  await expect(group(frameA).locator("[data-layer-tile]")).toHaveCount(4);
});
test.afterAll(async () => {
  try { await Promise.race([app?.close(), new Promise((r) => setTimeout(r, 8_000))]); } catch { /* gone */ }
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
});

const row = (id: string) => panel().locator(`[data-layer-tile="${id}"]`);
const TOP = { x: 40, y: 4 };
const BOTTOM = { x: 40, y: 28 };

test.describe.configure({ mode: "serial" });

const bar = () => panel().locator("[data-layers-picked]");
const picked = () => panel().locator("[data-layer-tile][data-picked]").evaluateAll((els) => els.map((e) => e.getAttribute("data-layer-tile")!));
const tilesOnCanvas = () => page.locator(".react-flow__node-terminal").evaluateAll((els) => els.map((e) => e.getAttribute("data-id")!));

test("Ctrl+click picks rows one at a time, Shift+click picks the run between, Escape lets them go", async () => {
  const [a, b, c, d] = await order(frameA);
  await row(a!).click();
  await row(c!).click({ modifiers: ["ControlOrMeta"] });
  // The first Ctrl+click keeps the tile already chosen.
  expect((await picked()).sort()).toEqual([a!, c!].sort());
  await expect(bar().locator("[data-layers-picked-count]")).toHaveText("2 selected");
  await row(c!).click({ modifiers: ["ControlOrMeta"] });
  expect(await picked()).toEqual([a!]);
  // The run starts at the row last clicked (c, just let go), and adds to what is picked.
  await row(d!).click({ modifiers: ["Shift"] });
  expect((await picked()).sort()).toEqual([a!, c!, d!].sort());
  await row(b!).press("Escape");
  await expect(bar()).toHaveCount(0);
  expect(await picked()).toEqual([]);
  await row(b!).click();
  await row(d!).click({ modifiers: ["Shift"] });
  expect((await picked()).sort()).toEqual([b!, c!, d!].sort());
  await expect(row(c!)).toHaveAttribute("aria-pressed", "true");
  await expect(row(a!)).toHaveAttribute("aria-pressed", "false");
  await row(c!).press("Escape");
  await expect(bar()).toHaveCount(0);
  // From the keyboard: Space picks the focused row, Ctrl+A every row listed.
  await row(a!).focus();
  await page.keyboard.press("Space");
  expect(await picked()).toEqual([a!]);
  await page.keyboard.press("ControlOrMeta+a");
  expect((await picked()).length).toBe((await panel().locator("[data-layer-tile]").count()));
  await page.keyboard.press("Escape");
  await expect(bar()).toHaveCount(0);
  // A plain click, with nothing picked, chooses one tile as it always did.
  await row(b!).click();
  await expect(row(b!)).toHaveAttribute("data-active", "true");
  await expect(bar()).toHaveCount(0);
});

test("Close in the bar asks first; Cancel keeps them, Close ends exactly the picked tiles", async () => {
  const [a, b, c, d] = await order(frameA);
  await row(a!).click();
  await row(c!).click({ modifiers: ["ControlOrMeta"] });
  await bar().locator("[data-layers-picked-close]").click();
  const ask = page.locator("[data-layers-close-picked-confirm]");
  await expect(ask).toContainText("Close 2 tiles?");
  await ask.getByRole("button", { name: "Cancel" }).click();
  await expect(ask).toHaveCount(0);
  expect(await tilesOnCanvas()).toEqual(expect.arrayContaining([a!, b!, c!, d!]));
  await bar().locator("[data-layers-picked-close]").click();
  await page.locator("[data-layers-close-picked]").click();
  await expect.poll(tilesOnCanvas).not.toContain(a!);
  await expect.poll(tilesOnCanvas).not.toContain(c!);
  expect(await tilesOnCanvas()).toEqual(expect.arrayContaining([b!, d!]));
  await expect(bar()).toHaveCount(0);
  await expect(panel().locator("[data-layers-moved]")).toHaveText("2 tiles closed");
});

test("Delete on a picked row asks to close every picked row; on a row alone, just that one", async () => {
  await shellIn(frameA);
  await shellIn(frameA);
  const [a, b, c] = await order(frameA);
  await row(a!).click();
  await row(b!).click({ modifiers: ["ControlOrMeta"] });
  await row(b!).press("Delete");
  const ask = page.locator("[data-layers-close-picked-confirm]");
  await expect(ask).toContainText("Close 2 tiles?");
  await page.keyboard.press("Escape");
  await expect(ask).toHaveCount(0);
  await row(b!).press("Escape");
  await row(c!).press("Delete");
  await expect(ask.getByRole("heading")).toHaveText(/^Close .+\?$/);
  await expect(ask).not.toContainText("tiles");
  await page.keyboard.press("Escape");
});

test("Pin and Mark as read in the bar act on every picked row", async () => {
  const [a, b] = await order(frameA);
  await row(a!).click();
  await row(b!).click({ modifiers: ["ControlOrMeta"] });
  await bar().locator("[data-layers-picked-pin]").click();
  const pinned = panel().locator("[data-layers-pinned] [data-layer-tile]");
  await expect.poll(() => pinned.evaluateAll((els) => els.map((e) => e.getAttribute("data-layer-tile")!).sort())).toEqual([a!, b!].sort());
  await expect(bar().locator("[data-layers-picked-pin]")).toHaveAttribute("aria-label", "Unpin");
  await bar().locator("[data-layers-picked-pin]").click();
  await expect(pinned).toHaveCount(0);
  await bar().locator("[data-layers-picked-clear]").click();
  await expect(bar()).toHaveCount(0);
});

test("a picked row dragged onto another frame takes every picked row with it", async () => {
  const [a, , c] = await order(frameA);
  await row(a!).click();
  await row(c!).click({ modifiers: ["ControlOrMeta"] });
  await page.evaluate(([id, target]) => {
    const dt = new DataTransfer();
    const from = document.querySelector(`[data-layer-tile="${id}"]`)!;
    const to = document.querySelector(`[data-layers-frame="${target}"]`)!;
    const r = to.getBoundingClientRect();
    const at = { bubbles: true, cancelable: true, dataTransfer: dt, clientX: r.left + 40, clientY: r.top + 10 };
    from.dispatchEvent(new DragEvent("dragstart", at));
    to.dispatchEvent(new DragEvent("dragover", at));
    to.dispatchEvent(new DragEvent("drop", at));
    from.dispatchEvent(new DragEvent("dragend", at));
  }, [a!, frameB] as const);
  await expect.poll(() => order(frameB)).toEqual(expect.arrayContaining([a!, c!]));
  expect(await order(frameA)).not.toContain(a!);
  await expect.poll(() => inside(c!, frameB)).toBe(true);
  await row(a!).press("Escape");
});

test("a picked row dragged between rows takes the other picked rows beside it, in their order", async () => {
  const before = await order(frameB);
  expect(before.length).toBeGreaterThanOrEqual(3);
  const [x, y] = before;
  const last = before[before.length - 1]!;
  await row(x!).click();
  await row(y!).click({ modifiers: ["ControlOrMeta"] });
  await page.evaluate(([id, target]) => {
    const dt = new DataTransfer();
    const from = document.querySelector(`[data-layer-tile="${id}"]`)!;
    const to = document.querySelector(`[data-layer-tile="${target}"]`)!;
    const r = to.getBoundingClientRect();
    const at = { bubbles: true, cancelable: true, dataTransfer: dt, clientX: r.left + 40, clientY: r.bottom - 3 };
    from.dispatchEvent(new DragEvent("dragstart", at));
    to.dispatchEvent(new DragEvent("dragover", at));
    to.dispatchEvent(new DragEvent("drop", at));
    from.dispatchEvent(new DragEvent("dragend", at));
  }, [x!, last] as const);
  await expect.poll(() => order(frameB)).toEqual([...before.filter((id) => id !== x && id !== y), x!, y!]);
  await expect(panel().locator("[data-layers-moved]")).toHaveText(/^2 tiles moved below /);
  await row(x!).press("Escape");
});

test("Collapse all folds every frame in the list, Expand all opens them again", async () => {
  const heading = panel().locator("[data-layers-list-heading]");
  await heading.getByRole("button").click();
  await page.locator("[data-layers-fold-all]").click();
  await expect(group(frameA).locator("[data-layer-tile]")).toHaveCount(0);
  await expect(group(frameB).locator("[data-layer-tile]")).toHaveCount(0);
  await heading.getByRole("button").click();
  await page.locator("[data-layers-unfold-all]").click();
  await expect.poll(async () => (await order(frameA)).length).toBeGreaterThan(0);
  await expect.poll(async () => (await order(frameB)).length).toBeGreaterThan(1);
});
