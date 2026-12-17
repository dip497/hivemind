// An agent opening pages in a Browser tile while the person works in another app must not bring
// Hivemind's window to the front: each page load must leave the window where the person put it.
import { test, expect, _electron as electron, type ElectronApplication, type Page } from "@playwright/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const PORT = String(9800 + Math.floor(Math.random() * 150));
let app: ElectronApplication;
let page: Page;
let ud: string;

test.beforeAll(async () => {
  ud = fs.mkdtempSync(path.join(os.tmpdir(), "hm-focus-"));
  const env = { ...process.env, HIVEMIND_BROWSER_CDP: "1", HIVEMIND_BROWSER_CDP_PORT: PORT } as Record<string, string>;
  delete env.ELECTRON_RUN_AS_NODE;
  app = await electron.launch({ args: [path.resolve("out/main/index.js"), "--no-sandbox", `--user-data-dir=${ud}`], cwd: path.resolve("."), env });
  page = await app.firstWindow();
  await page.waitForSelector(".react-flow", { timeout: 15_000 });
  await page.evaluate(() => window.hive.settingsSet("plugins.state.tool:@hivemind/web", { enabled: true }));
});
test.afterAll(async () => {
  await app?.close();
  fs.rmSync(ud, { recursive: true, force: true });
});

test("an agent loading pages in a Browser tile never raises the app window", async () => {
  const open = (frame: string, kind: string) => page.evaluate(([f, k]) => window.dispatchEvent(new CustomEvent("hivemind:frame-open", { detail: { frameId: f, kind: k } })), [frame, kind]);
  await page.keyboard.press("6");
  const frame = (await page.locator(".react-flow__node-frame").first().getAttribute("data-id"))!;
  await open(frame, "browser");
  await expect(page.locator(".react-flow__node-browser")).toHaveCount(1);
  await open(frame, "shell");
  const printed = path.join(ud, "cdp.txt");
  let cdp = "";
  await page.locator(".react-flow__node-terminal").last().locator(".xterm-screen").click();
  await expect.poll(async () => {
    await page.keyboard.type(`printenv AGENT_BROWSER_CDP > ${printed}\n`);
    cdp = fs.existsSync(printed) ? fs.readFileSync(printed, "utf8").trim() : "";
    return cdp;
  }, { timeout: 20_000, intervals: [1500] }).toContain("key=");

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
