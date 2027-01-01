// Any file on this computer in the Code tile: ⌘/Ctrl+click on a path a terminal prints, inside the
// project or not, Open file, or its path typed in Go to file. It is a tab like any other: edited,
// saved, followed on disk. What cannot be shown says so, and never takes another tab's text.
import { test, expect, _electron as electron, type ElectronApplication, type Page } from "@playwright/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

let app: ElectronApplication;
let page: Page;
let root = "";
let repo = "";
let other = "";
const NOTES = "my notes (1).md";

test.beforeAll(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "hm-here-")));
  repo = path.join(root, "shop");
  other = path.join(root, "o");
  for (const d of [repo, other, path.join(root, "home")]) fs.mkdirSync(d);
  fs.writeFileSync(path.join(repo, "README.md"), Array.from({ length: 90 }, (_, i) => `line ${i + 1}`).join("\n"));
  fs.writeFileSync(path.join(repo, "a.ts"), "export const inside = 1;\n");
  fs.writeFileSync(path.join(other, NOTES), "outside text\n");
  fs.writeFileSync(path.join(other, "blob.bin"), Buffer.from([0, 1, 2, 255, 0]));
  fs.writeFileSync(path.join(other, "locked.txt"), "locked text\n");
  fs.chmodSync(path.join(other, "locked.txt"), 0o444);
  fs.writeFileSync(path.join(other, "dot.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
  git("init", "-q");
  git("add", "-A");
  git("-c", "user.name=Ada", "-c", "user.email=ada@example.com", "commit", "-qm", "shop");
  const env = { ...process.env, HOME: path.join(root, "home"), XDG_CONFIG_HOME: path.join(root, "config"), SHELL: "/bin/sh", PS1: "$ ", HIVEMIND_SHELL_ENV: "0" } as Record<string, string>;
  delete env.ELECTRON_RUN_AS_NODE;
  app = await electron.launch({ args: [path.join(process.cwd(), "out/main/index.js"), "--no-sandbox", `--user-data-dir=${path.join(root, "ud")}`], cwd: repo, env });
  page = await app.firstWindow();
  // On a person's own desktop, their mouse over the window is no part of the test.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setIgnoreMouseEvents(true));
  await page.setViewportSize({ width: 1500, height: 950 });
  await page.waitForSelector(".react-flow", { timeout: 30_000 });
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("hivemind:canvas-toggle", { detail: "tree" })));
  await expect(code()).toBeVisible({ timeout: 15_000 });
  const frame = await page.locator(".react-flow__node-frame").first().getAttribute("data-id");
  await page.evaluate((id) => window.dispatchEvent(new CustomEvent("hivemind:frame-open", { detail: { frameId: id, kind: "shell" } })), frame);
  await expect(page.locator(".react-flow__node-terminal .xterm-screen")).toBeVisible({ timeout: 15_000 });
});
test.afterAll(async () => {
  try { await Promise.race([app?.close(), new Promise((r) => setTimeout(r, 8_000))]); } catch { /* gone */ }
  if (root) fs.rmSync(root, { recursive: true, force: true });
});

test.describe.configure({ mode: "serial" });

const code = () => page.locator(".react-flow__node-workbench");
const text = () => code().locator(".cm-content");
const tab = (title: string) => code().locator(`[role="tab"][title="${title}"]`);
/** The camera on `tile`, at rest: a file just opened may still be moving it to the editor. */
const show = async (tile: ReturnType<typeof code>) => {
  const id = await tile.getAttribute("data-id");
  const place = async () => JSON.stringify(await tile.boundingBox());
  await expect.poll(async () => {
    await page.evaluate((d) => window.dispatchEvent(new CustomEvent("hivemind:focus-tile", { detail: d })), id);
    await page.waitForTimeout(500);
    const was = await place();
    await page.waitForTimeout(150);
    const b = (await tile.boundingBox())!;
    const [x, y] = [b.x + b.width / 2, b.y + b.height / 2];
    return was === await place() && x > 350 && x < 1500 && y > 0 && y < 950;
  }, { timeout: 15_000 }).toBe(true);
};

/** Has the terminal print `line` alone on its first row, and ⌘/Ctrl+clicks the third character of `at` in it. */
async function printAndOpen(line: string, at = line) {
  const term = page.locator(".react-flow__node-terminal");
  await show(term);
  await term.locator(".xterm-screen").click();
  const marker = `done-${Date.now()}`;
  fs.writeFileSync(path.join(root, "line.txt"), `${line}\n`);
  await page.keyboard.type(`clear; cat ${path.join(root, "line.txt")}; stty size; echo ${marker.slice(0, 5)}""${marker.slice(5)}`);
  await page.keyboard.press("Enter");
  const screen = () => term.evaluate((el) => [...el.querySelectorAll("*")].map((e) => (e as HTMLElement & { __hmScreen?: () => string }).__hmScreen?.()).find((s) => s !== undefined) ?? "");
  await expect.poll(screen, { timeout: 10_000 }).toContain(marker);
  const rows = (await screen()).split("\n");
  const [height, width] = rows.map((r) => /^(\d+) (\d+)\s*$/.exec(r)).find(Boolean)!.slice(1).map(Number) as [number, number];
  const row = rows.findIndex((r) => r.includes(at));
  const box = (await term.locator(".xterm-screen").boundingBox())!;
  const x = box.x + ((rows[row]!.indexOf(at) + 2.5) * box.width) / width;
  const y = box.y + ((row + 0.5) * box.height) / height;
  // A hand keeps moving: the pointer shows a link once the disk has said the file is there.
  await expect.poll(async () => {
    await page.mouse.move(x + 20, y);
    await page.mouse.move(x, y);
    await page.waitForTimeout(50);
    return term.locator(".xterm-cursor-pointer").count();
  }, { timeout: 5_000 }).toBe(1);
  await page.keyboard.down("ControlOrMeta");
  await page.mouse.click(x, y);
  await page.keyboard.up("ControlOrMeta");
}

test("a file outside the project opens in the Code tile, by its full path, spaces and brackets and all", async () => {
  const file = path.join(other, NOTES);
  await printAndOpen(`Read(${file})`, file);
  await expect(tab(file)).toHaveAttribute("aria-selected", "true", { timeout: 10_000 });
  await expect(text()).toContainText("outside text");
  // Git knows nothing of it.
  await expect(tab(file).getByRole("button", { name: "toggle blame" })).toHaveCount(0);
});

test("it is saved where it is, and a change made elsewhere shows", async () => {
  const file = path.join(other, NOTES);
  await show(code());
  await text().click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("mine");
  await page.keyboard.press("ControlOrMeta+s");
  await expect.poll(() => fs.readFileSync(file, "utf8")).toBe("mine");
  // Replaced by a rename, as many editors save.
  fs.writeFileSync(`${file}.new`, "theirs, longer");
  fs.renameSync(`${file}.new`, file);
  await expect(text()).toContainText("theirs, longer", { timeout: 8_000 });
});

test("a bare name opens at its line, as the project's own tab", async () => {
  await printAndOpen("README.md:80");
  await expect(tab("README.md")).toHaveAttribute("aria-selected", "true", { timeout: 10_000 });
  await expect(code().locator(".cm-activeLine")).toHaveText("line 80");
});

test("a file that is a tab already comes forward, by its full path or as a program's file:// link", async () => {
  await printAndOpen(path.join(repo, "a.ts"));
  await expect(text()).toContainText("inside = 1", { timeout: 10_000 });
  await printAndOpen(`\x1b]8;;file://${path.join(repo, "README.md")}\x07the readme\x1b]8;;\x07`, "the readme");
  await expect(tab("README.md")).toHaveAttribute("aria-selected", "true", { timeout: 10_000 });
  await printAndOpen(path.join(repo, "a.ts"));
  await expect(tab("a.ts")).toHaveAttribute("aria-selected", "true", { timeout: 10_000 });
  await expect(tab(path.join(repo, "a.ts"))).toHaveCount(0);
});

test("Open file picks any file; one that is not text says so, and saving there writes nothing", async () => {
  const pick = async (file: string, ask: () => Promise<void>) => {
    await app.evaluate(({ dialog }, at) => { dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [at] })) as typeof dialog.showOpenDialog; }, file);
    await show(code());
    await ask();
    await expect(tab(file)).toHaveAttribute("aria-selected", "true", { timeout: 10_000 });
  };
  const blob = path.join(other, "blob.bin");
  const was = fs.readFileSync(blob);
  await pick(blob, async () => { await text().click(); await page.keyboard.press("ControlOrMeta+o"); });
  await expect(code()).toContainText("This is not a text file");
  await code().locator(".cm-content").evaluate((el) => (el as HTMLElement).dispatchEvent(new KeyboardEvent("keydown", { key: "s", code: "KeyS", keyCode: 83, ctrlKey: !/Mac/.test(navigator.platform), metaKey: /Mac/.test(navigator.platform), bubbles: true, cancelable: true })));
  await page.waitForTimeout(500);
  expect(fs.readFileSync(blob).equals(was)).toBe(true);
  const picture = path.join(other, "dot.png");
  // The tile's title bar may be above the window's edge at this size.
  await pick(picture, () => code().locator("[data-code-open-file]").dispatchEvent("click"));
  await expect.poll(() => code().getByRole("img", { name: "dot.png" }).evaluate((i) => (i as HTMLImageElement).naturalWidth)).toBe(1);
});

test("a path typed in Go to file opens it; a save that fails keeps what was typed on screen", async () => {
  const file = path.join(other, "locked.txt");
  await show(code());
  await code().locator('[role="tab"]').first().click();
  await text().click();
  await page.keyboard.press("ControlOrMeta+p");
  await page.keyboard.type(file);
  await page.locator(`[data-quick-open-path="${file}"]`).click();
  await expect(text()).toContainText("locked text", { timeout: 10_000 });
  await text().click();
  await page.keyboard.type("typed ");
  await page.keyboard.press("ControlOrMeta+s");
  await expect(page.getByText("Could not save locked.txt")).toBeVisible();
  await expect(text()).toContainText("typed");
  await expect(tab(file).getByRole("img", { name: "unsaved changes" })).toBeVisible();
  expect(fs.readFileSync(file, "utf8")).toBe("locked text\n");
});

test("a path written over the row the pointer is on, as a full-screen program draws, is a link too", async () => {
  const term = page.locator(".react-flow__node-terminal");
  await show(term);
  await term.locator(".xterm-screen").click();
  const go = path.join(root, "go");
  const screen = () => term.evaluate((el) => [...el.querySelectorAll("*")].map((e) => (e as HTMLElement & { __hmScreen?: () => string }).__hmScreen?.()).find((t) => t !== undefined) ?? "");
  await page.keyboard.type(`clear; echo nothing to open; stty size; while [ ! -e ${go} ]; do sleep 0.1; done; printf '\\033[HREADME.md:5      '; sleep 30`);
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await screen()).split("\n")[0]).toMatch(/^nothing to open/);
  await expect.poll(screen).toMatch(/^\d+ \d+\s*$/m);
  const [height, width] = /^(\d+) (\d+)\s*$/m.exec(await screen())!.slice(1).map(Number) as [number, number];
  const box = (await term.locator(".xterm-screen").boundingBox())!;
  const over = (col: number) => page.mouse.move(box.x + ((col + 0.5) * box.width) / width, box.y + (0.5 * box.height) / height);
  for (const col of [2, 5, 3]) { await over(col); await page.waitForTimeout(100); }
  fs.writeFileSync(go, "");
  await expect.poll(screen).toMatch(/^README\.md:5/);
  await expect.poll(async () => { await over(6); await over(3); await page.waitForTimeout(50); return term.locator(".xterm-cursor-pointer").count(); }, { timeout: 5_000 }).toBe(1);
  await page.keyboard.press("Control+c");
});

test("a document opens in the system's default app, outside the project too; what could run is only shown in its folder", async () => {
  // The system's own openers, heard instead of run.
  await app.evaluate(({ shell }) => {
    const g = globalThis as unknown as { opened: string[] };
    g.opened = [];
    shell.openPath = async (p) => { g.opened.push(`open ${p}`); return ""; };
    shell.showItemInFolder = (p) => { g.opened.push(`show ${p}`); };
  });
  const opened = () => app.evaluate(() => (globalThis as unknown as { opened: string[] }).opened.splice(0));
  const sheet = path.join(other, "QA child-scope-8.7.9.xlsx");
  fs.writeFileSync(sheet, "PK");
  fs.writeFileSync(path.join(other, "setup.dmg"), "x");
  fs.writeFileSync(path.join(other, "run.command"), "#!/bin/sh\n", { mode: 0o755 });
  fs.symlinkSync(path.join(other, "run.command"), path.join(other, "report.pdf"));
  fs.mkdirSync(path.join(other, "Tool.app"));
  for (const [file, done] of [
    [sheet, `open ${sheet}`],
    [path.join(other, "setup.dmg"), `show ${path.join(other, "setup.dmg")}`],
    [path.join(other, "report.pdf"), `show ${path.join(other, "run.command")}`],
    [path.join(other, "Tool.app"), `show ${path.join(other, "Tool.app")}`],
    [other, `open ${other}`],
  ] as const) {
    await printAndOpen(file);
    await expect.poll(opened, { timeout: 5_000 }).toEqual([done]);
  }
  // A file the Code tile does show is one button from its app.
  await printAndOpen("a.ts");
  await expect(tab("a.ts")).toHaveAttribute("aria-selected", "true", { timeout: 10_000 });
  await show(code());
  await code().getByRole("button", { name: "Open in default app" }).dispatchEvent("click");
  await expect.poll(opened, { timeout: 5_000 }).toEqual([`open ${path.join(repo, "a.ts")}`]);
});

test("with Links and files set to the system's apps, a link goes to the browser and a file to its app; a script stays in the Code tile", async () => {
  await app.evaluate(({ shell }) => {
    const g = globalThis as unknown as { opened: string[] };
    g.opened = [];
    shell.openPath = async (p) => { g.opened.push(`open ${p}`); return ""; };
    shell.openExternal = async (u) => { g.opened.push(`browse ${u}`); };
  });
  const opened = () => app.evaluate(() => (globalThis as unknown as { opened: string[] }).opened.splice(0));
  fs.writeFileSync(path.join(repo, "deploy.sh"), "echo deploy\n");
  const url = "http://127.0.0.1:9/page";
  // With the Browser tool off, a link has no tile to open in and goes to the system's browser anyway.
  await page.evaluate(() => window.hive.settingsSet("plugins.state.tool:@hivemind/web", { enabled: true }));
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("hivemind:open-settings", { detail: { page: "opening" } })));
  for (const [label, choice] of [["Links", "Default browser"], ["Files", "Default app"]] as const) {
    await page.getByLabel(label, { exact: true }).click();
    await page.getByRole("option", { name: choice }).click();
    await expect(page.getByLabel(label, { exact: true })).toHaveText(choice);
  }
  if (process.env.HM_SHOT) await page.screenshot({ path: process.env.HM_SHOT });
  await page.getByRole("dialog").getByRole("button", { name: /close/i }).click();
  await expect(page.getByLabel("Links", { exact: true })).toHaveCount(0);
  await printAndOpen(url);
  await expect.poll(opened, { timeout: 5_000 }).toEqual([`browse ${url}`]);
  await expect(page.locator(".react-flow__node-browser")).toHaveCount(0);
  await printAndOpen("README.md:80");
  await expect.poll(opened, { timeout: 5_000 }).toEqual([`open ${path.join(repo, "README.md")}`]);
  await printAndOpen("deploy.sh");
  await expect(tab("deploy.sh")).toHaveAttribute("aria-selected", "true", { timeout: 10_000 });
  expect(await opened()).toEqual([]);
});
