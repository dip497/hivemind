// The phone apps against a real computer (docs/design/phone-app-2026-10-02.md §7): the Android app
// on an emulator, or the iOS app on a simulator, connects with the desktop app by the link its Settings
// → Connect shows, the person there saying it is theirs, and drives an agent there. This is the computer's side, once for
// both platforms: the desktop with the workspace `api` and a stand-in agent asked something at the
// computer; the link; the platform's own UI test, run with the link and told what to find there
// (apps/android/maestro/computer, or HivePhoneUITests/ComputerUITests); and what the computer shows
// once the phone is done: the phone among the person's devices, and its message heard by the agent,
// once. And a community view the computer offers the phone (P8): installed there before the phone
// pairs, its page shown in the app's web view, served from the computer and joined to its host there:
// the phone's UI test finds it under Views, sees it is told it is on a phone and what the board holds,
// selects the agent there (the host's answer shown), and asks it to start an agent, which the app
// holds back for the phone's lock (the emulator and the simulator have none); the computer shows
// afterwards that nothing was started and nothing renamed (a phone may not edit the board).
// The phone workflows run it once an emulator or a simulator is up: phone-android.yml with
// PHONE_APP=android (the app installed, Maestro on the PATH), phone-ios.yml with PHONE_APP=ios,
// PHONE_SIMULATOR and PHONE_DERIVED_DATA (where the app and its UI tests were built for testing).
// Skipped without PHONE_APP.
import { test, expect, type ElectronApplication, type TestInfo } from "@playwright/test";
import { execSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { hiveNetBuilt, person } from "./helpers/multiplayer";
import { itsMe, offerToConnect, talkerAgent } from "./helpers/phone";
import { stopDaemons } from "./helpers/daemons";

const platform = process.env.PHONE_APP === "android" || process.env.PHONE_APP === "ios" ? process.env.PHONE_APP : null;

/** What the phone's UI test is told: the link, and what it should find and say there. The same
 *  names on both platforms: Maestro takes each as `-e NAME=…`, the XCUITest as xcodebuild hands its
 *  runner each `TEST_RUNNER_NAME` it is given. */
type Told = Record<
  | "PAIR_LINK" | "PAIR_PERSON" | "PAIR_COMPUTER" | "PAIR_AGENT" | "PAIR_LINE" | "PAIR_SAID" | "PAIR_MESSAGE" | "PAIR_ANSWER" | "PAIR_HEARD"
  | "PAIR_FILE" | "PAIR_GROUND" | "PAIR_VIEW" | "PAIR_VIEW_AGENT" | "PAIR_VIEW_SELECTED",
  string
>;

const CLI = path.resolve("../cli/src/index.ts");
/** The community view the phone shows: `phone`, with a script for its entry, asking to start agents
 *  and to rename tiles (fixtures/views/phone-probe/main.js says what its page does). */
const VIEW = path.resolve("tests/e2e/fixtures/views/phone-probe");

let root: string | undefined;
const apps: ElectronApplication[] = [];
/** The phone's UI test while it runs: stopped with the test. */
let phone: ChildProcess | undefined;
test.afterEach(async ({}, testInfo) => {
  phone?.kill("SIGKILL");
  phone = undefined;
  const failed = testInfo.status !== testInfo.expectedStatus;
  for (const a of apps.splice(0)) {
    if (failed) {
      await a.context().tracing.stop({ path: testInfo.outputPath("trace.zip") }).catch(() => undefined);
      await (await a.firstWindow()).screenshot({ path: testInfo.outputPath("desktop.png") }).catch(() => undefined);
    }
    await a.close();
  }
  if (!root) return;
  stopDaemons(root);
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  root = undefined;
});

/** Who said what in the conversations the talker kept under `home`, in the order it wrote them. */
function said(home: string): Array<[string, string]> {
  const dir = path.join(home, "talk");
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).flatMap((f) => fs.readFileSync(path.join(dir, f), "utf8").split("\n")).flatMap((line): Array<[string, string]> => {
    try {
      const r = JSON.parse(line) as { type: string; message: { content: string | Array<{ text: string }> } };
      return [r.type === "user" ? ["person", r.message.content as string] : ["agent", (r.message.content as Array<{ text: string }>)[0]!.text]];
    } catch {
      return []; // a line not written whole yet
    }
  });
}

/** The phone's own UI test, told `told`: the Maestro flow on the emulator, or the XCUITest on the
 *  simulator, with a phone paired with nothing. What it printed goes to `phone.log` beside its
 *  report under the test's output; how it ended, and the last of what it printed. */
async function runPhoneTest(on: "android" | "ios", told: Told, testInfo: TestInfo): Promise<{ code: number | null; tail: string }> {
  const out = testInfo.outputPath(on);
  fs.mkdirSync(out, { recursive: true });
  let p: ChildProcess;
  if (on === "android") {
    p = spawn("maestro", [
      "test", ...Object.entries(told).flatMap(([name, value]) => ["-e", `${name}=${value}`]),
      "--format", "junit", "--output", path.join(out, "report.xml"), "--debug-output", path.join(out, "debug"), "--flatten-debug-output",
      path.resolve("../android/maestro/computer/agent.yaml"),
    ], { env: { ...process.env, MAESTRO_CLI_NO_ANALYTICS: "1" } });
  } else {
    const simulator = process.env.PHONE_SIMULATOR!;
    // Booted, and without the app: what an earlier run kept goes with it.
    spawnSync("xcrun", ["simctl", "bootstatus", simulator, "-b"], { stdio: "ignore", timeout: 300_000 });
    spawnSync("xcrun", ["simctl", "uninstall", simulator, "com.hivemind.phone"], { stdio: "ignore" });
    p = spawn("xcodebuild", [
      "test-without-building", "-project", path.resolve("../ios/HivePhone.xcodeproj"), "-scheme", "HivePhone",
      "-destination", `platform=iOS Simulator,id=${simulator}`, "-derivedDataPath", process.env.PHONE_DERIVED_DATA!,
      "-resultBundlePath", path.join(out, "HivePhone.xcresult"), "-only-testing:HivePhoneUITests/ComputerUITests", "CODE_SIGNING_ALLOWED=NO",
    ], { env: { ...process.env, ...Object.fromEntries(Object.entries(told).map(([name, value]) => [`TEST_RUNNER_${name}`, value])) } });
  }
  phone = p;
  const log = fs.createWriteStream(path.join(out, "phone.log"));
  let tail = "";
  const keep = (b: Buffer) => { log.write(b); tail = (tail + b.toString()).slice(-6_000); };
  p.stdout!.on("data", keep);
  p.stderr!.on("data", keep);
  const code = await new Promise<number | null>((resolve) => {
    p.on("error", (e) => { tail += `\n${String(e)}`; resolve(null); });
    p.on("close", resolve);
  });
  log.end();
  phone = undefined;
  return { code, tail };
}

test("the phone app pairs with the computer by the link it shows, finds it and its agent, reads the agent's terminal and what it and the person said, and sends it a message from the reply box, which the agent hears once and answers; shows the computer's community view, selects there, and starts nothing without the phone's lock; the computer lists the phone among the person's devices", async ({}, testInfo) => {
  test.skip(!platform, "the phone apps against the desktop: PHONE_APP=android|ios, with an emulator or a simulator up (phone-android.yml, phone-ios.yml)");
  expect(hiveNetBuilt(), "hive-net built: cargo build in crates/hive-net").toBe(true);
  if (platform === "ios") expect([process.env.PHONE_SIMULATOR, process.env.PHONE_DERIVED_DATA], "PHONE_SIMULATOR and PHONE_DERIVED_DATA").not.toContain(undefined);
  test.setTimeout(20 * 60_000);
  root = fs.realpathSync(fs.mkdtempSync("/tmp/hm-phone-app-"));

  // The person's computer, Priya's: the workspace `api`, its terminals in a daemon as outside tests
  // (a phone watches them there), and the talker on its board, its conversation kept under `home`.
  const repo = path.join(root, "api");
  fs.mkdirSync(repo);
  execSync("git init -q", { cwd: repo });
  const home = path.join(root, "home");
  fs.mkdirSync(home);
  const env = talkerAgent(root);
  // Its own data under `root` on every platform (on Linux XDG_CONFIG_HOME puts it there already); on
  // a Mac, Chromium's own keys kept off the runner's keychain, which nothing here should ask about.
  const args = [`--user-data-dir=${path.join(root, "desktop", "hivemind-dev")}`, ...(process.platform === "darwin" ? ["--use-mock-keychain"] : [])];
  const desktop = await person(root, "desktop", repo, apps, { HOME: home, ...env }, args);
  const app = apps[0]!;
  await app.context().tracing.start({ screenshots: true, snapshots: true });
  const log = fs.createWriteStream(testInfo.outputPath("desktop.log"));
  app.process().stdout?.pipe(log, { end: false });
  app.process().stderr?.pipe(log, { end: false });
  await desktop.evaluate(() => window.hive.settingsSet("profile.name", "Priya"));
  await desktop.evaluate(() => window.hive.settingsSet("agents.defaultAgent", "talker"));
  await desktop.evaluate(() => window.dispatchEvent(new CustomEvent("hivemind:shortcut", { detail: "agent" })));
  const terminal = desktop.locator(".react-flow__node-terminal");
  await expect(terminal).toHaveCount(1, { timeout: 20_000 });
  const tile = (await terminal.getAttribute("data-id"))!;

  // Asked something at the computer: typed into its terminal (again while it is not up yet), the
  // talker hears it, says so on its screen and answers in its conversation.
  await expect.poll(async () => {
    if (said(home).length === 0) await desktop.evaluate((t) => window.hive.ptyWrite(t, "fix the nav\r"), `hm:${tile}`);
    return said(home);
  }, { timeout: 30_000, intervals: [2_000] }).toEqual(expect.arrayContaining([["person", "fix the nav"], ["agent", "You said fix the nav"]]));

  // A community view that works on a phone, installed on the computer as `hive plugins install`
  // installs one, before the phone pairs.
  const installed = spawnSync("bun", [CLI, "plugins", "install", VIEW, "--json"], { encoding: "utf8", env: { ...process.env, XDG_CONFIG_HOME: path.join(root, "desktop") } });
  expect(installed.status, installed.stdout + installed.stderr).toBe(0);

  // The colour of its pages, which the phone takes.
  await desktop.evaluate(() => window.hive.settingsSet("appearance.wallpaper.kind", "none"));
  await desktop.evaluate(() => window.hive.settingsSet("appearance.palette.bg", "#123456"));

  // Settings → Connect: the link, and the phone's own UI test with it, told what it should find
  // there; the person here says the phone asking is theirs.
  const told: Told = {
    PAIR_LINK: await offerToConnect(desktop),
    PAIR_PERSON: "Priya",
    PAIR_COMPUTER: os.hostname(),
    PAIR_AGENT: "Talker #1",
    PAIR_LINE: "heard: fix the nav",
    PAIR_SAID: "You said fix the nav",
    PAIR_MESSAGE: "Priya says ship it",
    PAIR_ANSWER: "You said Priya says ship it",
    PAIR_HEARD: "heard: Priya says ship it",
    PAIR_FILE: "notes.txt",
    PAIR_GROUND: "#123456",
    PAIR_VIEW: "Priya's phone board",
    // The agent's tile as the view's page lists it: its name on the board.
    PAIR_VIEW_AGENT: "Talker #1",
    PAIR_VIEW_SELECTED: "Selected: Talker #1",
  };
  // Once the phone is the person's, the agent sends it a file, as `hive ctl` there does.
  fs.writeFileSync(path.join(repo, told.PAIR_FILE), "ship it on Friday\n");
  const answered = itsMe(desktop, 300_000).then(() => expect.poll(() => {
    const sent = spawnSync("bun", [CLI, "ctl", "send-file", path.join(repo, told.PAIR_FILE), "--tile", tile, "--json"], { encoding: "utf8", cwd: repo, env: {
      ...process.env, HOME: home, XDG_CONFIG_HOME: path.join(root!, "desktop"), HIVE_SETTINGS: path.join(root!, "desktop", "settings.json"),
      HIVEMIND_APP_DATA: path.join(root!, "desktop", "hivemind-dev"), HCP_TOKEN: "", HIVEMIND_TILE: "", HIVE_DRIVE_SOCK: "", HIVE_HCP_SOCK: "",
    } });
    return [sent.status, sent.stderr];
  }, { timeout: 60_000, intervals: [2_000] }).toEqual([0, ""]));
  const ran = await runPhoneTest(platform!, told, testInfo);
  await answered;
  expect(ran.code, `the phone's UI test (its output: ${testInfo.outputPath(platform!)}):\n${ran.tail}`).toBe(0);

  // The computer lists the phone among the person's devices, as a phone.
  await desktop.evaluate(() => window.dispatchEvent(new CustomEvent("hivemind:open-settings", { detail: { page: "connect" } })));
  await expect(desktop.locator('[data-devices] [data-device-kind="phone"]')).toHaveCount(1, { timeout: 30_000 });
  // What the phone sent is what the agent heard, as the person's, once; and it answered.
  await expect.poll(() => said(home), { timeout: 30_000 }).toContainEqual(["agent", told.PAIR_ANSWER]);
  expect(said(home).filter(([who, text]) => who === "person" && text === told.PAIR_MESSAGE)).toHaveLength(1);
  // The view's Start an agent never reached the computer without the phone's lock, and the view
  // renamed nothing: still the one agent, as it was called.
  await new Promise((r) => setTimeout(r, 2_000));
  const board = await desktop.evaluate((r) => window.hive.workspaceCoreSync(r), repo);
  expect([board?.tiles.map((t) => t.id), board?.tileNames?.[tile]]).toEqual([[tile], undefined]);
  await expect(terminal).toHaveCount(1);
});
