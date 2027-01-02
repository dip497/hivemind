// An agent opening pages in a Browser tile while the person works in another app must not bring
// Hivemind's window to the front: each page load must leave the window where the person put it. Nor
// may it move their canvas: a picture of a tile out of view works, and `hive ctl focus` only offers.
import { test, expect, _electron as electron, type ElectronApplication, type Page } from "@playwright/test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { tileToken } from "@hivemind/agent-host/hooks/token";

const PORT = String(9800 + Math.floor(Math.random() * 150));
let app: ElectronApplication;
let page: Page;
let ud: string;
let cdp = "";

test.beforeAll(async () => {
  ud = fs.mkdtempSync(path.join(os.tmpdir(), "hm-focus-"));
  const env = { ...process.env, HIVEMIND_BROWSER_CDP: "1", HIVEMIND_BROWSER_CDP_PORT: PORT } as Record<string, string>;
  delete env.ELECTRON_RUN_AS_NODE;
  app = await electron.launch({ args: [path.resolve("out/main/index.js"), "--no-sandbox", `--user-data-dir=${ud}`], cwd: path.resolve("."), env });
  page = await app.firstWindow();
  await page.waitForSelector(".react-flow", { timeout: 15_000 });
  await page.evaluate(() => window.hive.settingsSet("plugins.state.tool:@hivemind/web", { enabled: true }));
  const open = (frame: string, kind: string) => page.evaluate(([f, k]) => window.dispatchEvent(new CustomEvent("hivemind:frame-open", { detail: { frameId: f, kind: k } })), [frame, kind]);
  await page.keyboard.press("6");
  const frame = (await page.locator(".react-flow__node-frame").first().getAttribute("data-id"))!;
  await open(frame, "browser");
  await expect(page.locator(".react-flow__node-browser")).toHaveCount(1);
  await open(frame, "shell");
  const printed = path.join(ud, "cdp.txt");
  await page.locator(".react-flow__node-terminal").last().locator(".xterm-screen").click();
  await expect.poll(async () => {
    await page.keyboard.type(`printenv AGENT_BROWSER_CDP > ${printed}\n`);
    cdp = fs.existsSync(printed) ? fs.readFileSync(printed, "utf8").trim() : "";
    return cdp;
  }, { timeout: 20_000, intervals: [1500] }).toContain("key=");
});
test.afterAll(async () => {
  await app?.close();
  fs.rmSync(ud, { recursive: true, force: true });
});

test("an agent loading pages in a Browser tile never raises the app window", async () => {
  // What would bring the window over the person's other apps.
  await app.evaluate(({ BrowserWindow }) => {
    const g = globalThis as { raised?: string[] };
    g.raised = [];
    const proto = BrowserWindow.prototype as unknown as Record<string, (...a: unknown[]) => unknown>;
    for (const k of ["show", "focus", "moveTop"]) {
      const own = proto[k]!;
      proto[k] = function (this: unknown, ...a: unknown[]) { g.raised!.push(k); return own.apply(this, a); };
    }
  });

  const q = new URL(cdp).search;
  const pages = (await (await fetch(`http://127.0.0.1:${PORT}/json/list${q}`)).json()) as { webSocketDebuggerUrl: string }[];
  const ws = new WebSocket(pages[0]!.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  let id = 0;
  const loaded = (url: string) => new Promise<void>((resolve) => {
    const i = ++id;
    ws.send(JSON.stringify({ id: i, method: "Page.navigate", params: { url } }));
    ws.addEventListener("message", function on(e) { if (JSON.parse(String(e.data)).id === i) { ws.removeEventListener("message", on); resolve(); } });
  });
  for (const n of [1, 2, 3]) {
    await loaded(`data:text/html,<title>page ${n}</title><p>page ${n}`);
    await expect.poll(() => page.locator(".react-flow__node-browser").textContent(), { timeout: 10_000 }).toContain(`page ${n}`);
  }
  await page.waitForTimeout(1000);
  ws.close();
  expect(await app.evaluate(() => (globalThis as { raised?: string[] }).raised)).toEqual([]);
});

test("an agent pictures a Browser tile out of view and asks to show it, and the person's canvas stays until they press Show", async () => {
  const camera = () => page.evaluate(() => document.querySelector<HTMLElement>(".react-flow__viewport")!.style.transform);
  const terminal = page.locator(".react-flow__node-terminal").last();
  const browser = page.locator(".react-flow__node-browser").first();
  const browserId = (await browser.getAttribute("data-id"))!;
  const outOfView = () => browser.evaluate((el) => {
    const r = el.getBoundingClientRect(), v = el.closest(".react-flow")!.getBoundingClientRect();
    return r.right <= v.left || r.left >= v.right || r.bottom <= v.top || r.top >= v.bottom;
  });
  await page.evaluate((id) => window.dispatchEvent(new CustomEvent("hivemind:focus-tile", { detail: id })), (await terminal.getAttribute("data-id"))!);
  await page.waitForTimeout(600);
  // On some screens an edge of the Browser tile still shows: on past it, from the gap between the two.
  const gap = (await terminal.boundingBox())!;
  await page.mouse.move(gap.x - 14, gap.y + gap.height / 2);
  await page.mouse.wheel(120, 0);
  await expect.poll(outOfView, { message: "the terminal's place leaves the Browser tile out of view" }).toBe(true);
  await terminal.locator(".xterm-screen").click();
  await page.waitForTimeout(500);
  const before = await camera();

  const pages = (await (await fetch(`http://127.0.0.1:${PORT}/json/list${new URL(cdp).search}`)).json()) as { webSocketDebuggerUrl: string }[];
  const ws = new WebSocket(pages[0]!.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  const picture = new Promise<string>((resolve) => ws.addEventListener("message", (e) => { const m = JSON.parse(String(e.data)); if (m.id === 1) resolve(m.result.data); }));
  ws.send(JSON.stringify({ id: 1, method: "Page.captureScreenshot", params: { format: "png" } }));
  const png = Buffer.from(await Promise.race([picture, page.waitForTimeout(8000).then(() => "")]), "base64");
  expect(png.subarray(1, 4).toString()).toBe("PNG");
  await expect(browser.locator("[data-kept-drawn]")).toHaveCount(0);
  ws.close();
  expect(await camera()).toBe(before);

  const agent = `hm:${await terminal.getAttribute("data-id")}`;
  const token = tileToken(fs.readFileSync(path.join(ud, "hcp.token"), "utf8").trim(), agent);
  const asked = spawnSync("bun", [path.resolve("../cli/src/index.ts"), "ctl", "focus", browserId, "--json"],
    { env: { ...process.env, HIVEMIND_APP_DATA: ud, HIVEMIND_TILE: agent, HCP_TOKEN: token, HIVE_HCP_SOCK: "", HIVE_DRIVE_SOCK: "" }, encoding: "utf8" });
  expect(asked.stdout + asked.stderr).toContain("focused");
  const show = page.getByRole("button", { name: "Show", exact: true });
  await expect(show).toHaveCount(1);
  expect(await camera()).toBe(before);
  expect(await page.evaluate(() => !!document.activeElement?.closest(".react-flow__node-terminal"))).toBe(true);
  await show.click();
  await expect.poll(outOfView).toBe(false);
});
