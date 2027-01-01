// Tiles reorder in the Layers panel as layers do in a design tool: a row dragged between two rows
// lands there, a line showing where while it is dragged; between rows of another frame it moves into
// that frame at that spot. Alt+↑/↓ and the row's menu move it one place without a drag. The order
// is the workspace's own, so it is still there after a reload.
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
  dir = fs.mkdtempSync("/tmp/hm-layers-reorder-");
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
  for (let i = 0; i < 3; i++) await shellIn(frameA);
  await shellIn(frameB);
  await expect(group(frameA).locator("[data-layer-tile]")).toHaveCount(3);
});
test.afterAll(async () => {
  try { await Promise.race([app?.close(), new Promise((r) => setTimeout(r, 8_000))]); } catch { /* gone */ }
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
});

const row = (id: string) => panel().locator(`[data-layer-tile="${id}"]`);
const TOP = { x: 40, y: 4 };
const BOTTOM = { x: 40, y: 28 };

test.describe.configure({ mode: "serial" });

/** One step of a drag between rows, as the browser fires it: picked up, over a row at `y` px down it, let go. */
const fire = (type: "dragstart" | "dragover" | "drop" | "dragend", id: string, y = 0) => page.evaluate(([type, id, y]) => {
  const w = window as unknown as { dt?: DataTransfer };
  if (type === "dragstart") w.dt = new DataTransfer();
  const el = document.querySelector(`[data-layer-tile="${id}"]`)!;
  const r = el.getBoundingClientRect();
  el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: w.dt!, clientX: r.left + 40, clientY: r.top + Number(y) }));
}, [type, id, y] as const);

test("while a row is dragged over another, a line shows the side it lands on; let go, it lands there", async () => {
  const [a, b, c] = await order(frameA);
  await fire("dragstart", c!);
  await fire("dragover", a!, BOTTOM.y);
  await expect(row(a!).locator("[data-layers-drop-line]")).toHaveAttribute("data-layers-drop-line", "after");
  await fire("dragover", a!, TOP.y);
  await expect(panel().locator("[data-layers-drop-line]")).toHaveCount(1);
  await expect(row(a!).locator("[data-layers-drop-line]")).toHaveAttribute("data-layers-drop-line", "before");
  // Over a row's own frame, the frame does not also light up to take it in.
  await expect(panel().locator("[data-layers-drop]")).toHaveCount(0);
  // Just above or below itself it is already there: no line.
  await fire("dragover", b!, BOTTOM.y);
  await expect(panel().locator("[data-layers-drop-line]")).toHaveCount(0);
  await fire("dragover", a!, TOP.y);
  await fire("drop", a!, TOP.y);
  await fire("dragend", c!);
  await expect.poll(() => order(frameA)).toEqual([c, a, b]);
  await expect(panel().locator("[data-layers-drop-line]")).toHaveCount(0);
  await expect(panel().locator("[data-layers-moved]")).toHaveText(/moved above/);
});

test("no line where the row already is, and a drop there changes nothing", async () => {
  const [c, a, b] = await order(frameA);
  await row(c!).dragTo(row(a!), { targetPosition: TOP });
  expect(await order(frameA)).toEqual([c, a, b]);
  await row(a!).dragTo(row(b!), { targetPosition: BOTTOM });
  await expect.poll(() => order(frameA)).toEqual([c, b, a]);
});

test("dropped between two rows of another frame, a tile moves into that frame at that spot", async () => {
  const [d] = await order(frameB);
  const [c, b, a] = await order(frameA);
  await row(d!).dragTo(row(b!), { targetPosition: BOTTOM });
  await expect.poll(() => order(frameA)).toEqual([c, b, d, a]);
  await expect(group(frameB).locator("[data-layer-tile]")).toHaveCount(0);
  await expect.poll(() => inside(d!, frameA)).toBe(true);
});

test("dragged past another frame's heading and dropped on a row there, no mark is left behind", async () => {
  const [moving] = await order(frameA);
  await shellIn(frameB);
  const [there] = await order(frameB);
  // Twice: a browser says a drag is over what it reached at the move after.
  const to = async (l: ReturnType<typeof row>, y = 16) => {
    const b = (await l.boundingBox())!;
    await page.mouse.move(b.x + 40, b.y + y, { steps: 4 });
    await page.mouse.move(b.x + 42, b.y + y);
  };
  await to(row(moving!));
  await page.mouse.down();
  await to(panel().locator(`[data-layers-frame="${frameB}"]`));
  await expect(panel().locator("[data-layers-drop]")).toHaveCount(1);
  // On a row it goes beside that row: the line says so, and the frame's outline goes.
  await to(row(there!), TOP.y);
  await expect(panel().locator("[data-layers-drop-line]")).toHaveCount(1);
  await expect(panel().locator("[data-layers-drop]")).toHaveCount(0);
  await page.mouse.up();
  await expect.poll(() => order(frameB)).toEqual([moving, there]);
  await expect(panel().locator("[data-layers-drop], [data-layers-drop-line]")).toHaveCount(0);
  await row(moving!).dragTo(row((await order(frameA))[0]!), { targetPosition: TOP });
  await expect.poll(async () => (await order(frameA))[0]).toBe(moving);
});

test("Alt+↑/↓ moves the focused row one place and keeps it focused; the row's menu does the same", async () => {
  const [c, b, d, a] = await order(frameA);
  await row(b!).focus();
  await page.keyboard.press("Alt+ArrowDown");
  await expect.poll(() => order(frameA)).toEqual([c, d, b, a]);
  await expect(row(b!)).toBeFocused();
  await page.keyboard.press("Alt+ArrowUp");
  await page.keyboard.press("Alt+ArrowUp");
  await expect.poll(() => order(frameA)).toEqual([b, c, d, a]);
  // The first row can go no higher.
  await row(b!).click({ button: "right" });
  await expect(page.locator("[data-layers-move-up]")).toHaveCount(0);
  await page.locator("[data-layers-move-down]").click();
  await expect.poll(() => order(frameA)).toEqual([c, b, d, a]);
});

test("the order is the workspace's own: a reload keeps it", async () => {
  const before = await order(frameA);
  await page.waitForTimeout(600);
  await page.reload();
  await page.waitForSelector(".react-flow", { timeout: 15_000 });
  await expect.poll(() => order(frameA), { timeout: 15_000 }).toEqual(before);
});
