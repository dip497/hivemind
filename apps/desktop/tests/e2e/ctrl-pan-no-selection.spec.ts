// A ⌘/Ctrl+drag on empty canvas pans and nothing else: once it ends, moving the mouse draws no
// selection box, whichever of the key and the button is let go first.
import { test, expect, _electron as electron, type ElectronApplication, type Page } from "@playwright/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const PAN_KEY = process.platform === "darwin" ? "Meta" : "Control";
let app: ElectronApplication;
let page: Page;
let ud: string;

test.beforeAll(async () => {
  ud = fs.mkdtempSync(path.join(os.tmpdir(), "hm-ctrl-pan-"));
  const env = { ...process.env } as Record<string, string>;
  delete env.ELECTRON_RUN_AS_NODE;
  app = await electron.launch({ args: [path.resolve("out/main/index.js"), "--no-sandbox", `--user-data-dir=${ud}`], cwd: path.resolve("."), env });
  page = await app.firstWindow();
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.waitForSelector(".react-flow", { timeout: 15_000 });
});
test.afterAll(async () => {
  await app?.close();
  fs.rmSync(ud, { recursive: true, force: true });
});

const camera = () => page.evaluate(() => getComputedStyle(document.querySelector(".react-flow__viewport")!).transform);

for (const first of ["button", "key"] as const) {
  test(`after a ${PAN_KEY}+drag pan, letting go of the ${first} first, moving the mouse selects nothing`, async () => {
    const before = await camera();
    await page.mouse.move(700, 300);
    await page.keyboard.down(PAN_KEY);
    await page.mouse.down();
    await page.mouse.move(600, 380, { steps: 8 });
    if (first === "button") { await page.mouse.up(); await page.keyboard.up(PAN_KEY); }
    else { await page.keyboard.up(PAN_KEY); await page.mouse.move(560, 400, { steps: 3 }); await page.mouse.up(); }
    await expect.poll(camera).not.toBe(before);
    await page.mouse.move(300, 600, { steps: 6 });
    await expect(page.locator(".react-flow__selection")).toHaveCount(0);
  });
}
