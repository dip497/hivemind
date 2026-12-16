// A Browser tile's page watched from another screen can close while its screencast still has a
// frame in flight. That frame must not take the app down ("Object has been destroyed").
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { register } from "node:module";
import type { PageViewer } from "../../src/main/page-stream.ts";
import { GONE_EVENT } from "../../src/shared/page-input.ts";

register(`data:text/javascript,${encodeURIComponent(`export async function resolve(s, c, next) {
  if (s === "electron") return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent("export const BrowserWindow = { fromWebContents: () => null };") };
  return next(s, c);
}`)}`);
const { PageStreams } = await import("../../src/main/page-stream.ts");

/** A page as Electron gives it: once closed, everything on it throws. */
function page() {
  const cdp = Object.assign(new EventEmitter(), {
    attached: false,
    isAttached() { return this.attached; },
    attach() { this.attached = true; },
    sendCommand: async () => ({ data: "" }),
  });
  const g = new EventEmitter() as EventEmitter & Record<string, unknown>;
  let closed = false;
  const live = <T>(v: T): T => { if (closed) throw new TypeError("Object has been destroyed"); return v; };
  Object.defineProperties(g, {
    debugger: { get: () => live(cdp) },
    navigationHistory: { get: () => live({ canGoBack: () => false, canGoForward: () => false }) },
    hostWebContents: { get: () => live(null) },
  });
  Object.assign(g, {
    isDestroyed: () => closed,
    getURL: () => live("https://example.com/"),
    getTitle: () => live("Example"),
    close() { closed = true; g.emit("destroyed"); },
  });
  return { guest: g as unknown as Electron.WebContents & { close(): void }, cdp };
}

function viewer() {
  const sent: string[] = [];
  const v: PageViewer = { send: (channel) => { sent.push(channel); }, isDestroyed: () => false, once: () => {} };
  return { v, sent };
}

const frame = { data: "AA==", sessionId: 1, metadata: { deviceWidth: 800, deviceHeight: 600 } };

test("a frame that arrives after the watched page closed is dropped, and its viewers are told the page is gone", async () => {
  const { guest, cdp } = page();
  let open: typeof guest | null = guest;
  const streams = new PageStreams(() => open);
  const { v, sent } = viewer();
  await streams.watch("tile-1", v);
  cdp.emit("message", {}, "Page.screencastFrame", frame);
  open = null;
  guest.close();
  await new Promise((r) => setImmediate(r));
  assert.doesNotThrow(() => cdp.emit("message", {}, "Page.screencastFrame", frame));
  assert.ok(sent.includes(GONE_EVENT));
  assert.deepEqual(streams.watched(), []);
});

test("a closed page the tile still names is not watched on", async () => {
  const { guest, cdp } = page();
  const streams = new PageStreams(() => guest);
  const { v } = viewer();
  await streams.watch("tile-1", v);
  guest.close();
  await new Promise((r) => setImmediate(r));
  assert.doesNotThrow(() => cdp.emit("message", {}, "Page.screencastFrame", frame));
});
