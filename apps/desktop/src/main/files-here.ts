/**
 * Any file on this computer, for the Code tile of a window on it: found from a path a terminal
 * printed, read, saved, followed and picked. The workspace API's `file.*` stays inside its repo, for
 * everyone it answers; these channels are `local`, so no browser tab, peer or view reaches them.
 */
import { dialog, shell, type WebContents } from "electron";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { FileContents, FoundFile } from "../shared/ipc.js";
import { imageType, isOpenedByApps, onAnotherComputer } from "../shared/file-path.js";
import { handle, handleEffect, on } from "./app-ipc.js";
import { dialogStart, rememberPick } from "./dialog-start.js";
import { appWindowOf } from "./windows.js";

const MAX_BYTES = 30 * 1024 * 1024;
const LOOK_EVERY_MS = 1000;

function absolute(file: unknown): string {
  if (typeof file !== "string" || !path.isAbsolute(file)) throw new Error("not a full path");
  return path.normalize(file);
}

async function find(folder: string, asked: string): Promise<FoundFile | null> {
  const at = path.resolve(folder, asked === "~" || asked.startsWith("~/") ? path.join(os.homedir(), asked.slice(1)) : asked);
  // A path is looked for as soon as the pointer is over it, and any program can print one.
  if (onAnotherComputer(folder, at)) return null;
  const st = await fsp.stat(at).catch(() => null);
  return st?.isFile() ? { path: at, kind: "file" } : st?.isDirectory() ? { path: at, kind: "folder" } : null;
}

async function read(file: string): Promise<FileContents> {
  const st = await fsp.stat(file);
  // A device or a pipe would never finish.
  if (!st.isFile()) throw new Error("This is not a file.");
  if (st.size > MAX_BYTES) throw new Error("This file is over 30 MB, too large to open here.");
  const bytes = await fsp.readFile(file);
  const type = imageType(file);
  if (type) return { image: `data:${type};base64,${bytes.toString("base64")}` };
  try {
    // `ignoreBOM` keeps the mark, so saving does not drop it.
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    if (!text.includes("\0")) return { text };
  } catch { /* not UTF-8 */ }
  throw new Error("This is not a text file, so it cannot be shown here.");
}

async function openInApp(asked: string): Promise<"opened" | "shown"> {
  // By what a link leads to: one named `notes.pdf` may point at a program.
  const at = await fsp.realpath(asked);
  const st = await fsp.stat(at);
  // A Mac's programs, and some documents (Pages, Keynote), are folders with an extension.
  const plainFolder = st.isDirectory() && !path.extname(at);
  if (!plainFolder && !isOpenedByApps(at)) { shell.showItemInFolder(at); return "shown"; }
  const failed = await shell.openPath(at);
  if (failed) throw new Error(failed);
  return "opened";
}

/** What each window follows: the files, and how to stop each. */
const followed = new Map<WebContents, Map<string, () => void>>();

function follow(window: WebContents, file: string): void {
  let mine = followed.get(window);
  if (!mine) {
    followed.set(window, mine = new Map());
    const stopAll = () => { for (const stop of mine!.values()) stop(); mine!.clear(); };
    // A reloaded page follows again what it shows.
    window.on("did-start-navigation", (e) => { if (e.isMainFrame && !e.isSameDocument) stopAll(); });
    window.once("destroyed", () => { stopAll(); followed.delete(window); });
  }
  if (mine.has(file)) return;
  // By name, so a file replaced by a rename (how many editors save) is still followed.
  const changed = (now: fs.Stats, was: fs.Stats) => {
    if (now.mtimeMs !== was.mtimeMs || now.size !== was.size) window.send("files-here:changed", file);
  };
  fs.watchFile(file, { interval: LOOK_EVERY_MS, persistent: false }, changed);
  mine.set(file, () => fs.unwatchFile(file, changed));
}

export function installFilesHere(): void {
  handle("files-here:find", async (_e, folder: unknown, asked: unknown) => {
    const from = absolute(folder);
    if (!Array.isArray(asked)) throw new Error("no paths to find");
    return Promise.all(asked.slice(0, 200).map((a) => (typeof a === "string" && a && !a.includes("\0") ? find(from, a) : null)));
  }, { local: true });
  handle("files-here:read", (_e, file: unknown) => read(absolute(file)), { local: true });
  const onFile = (file: unknown) => ({ target: typeof file === "string" ? file : undefined });
  handleEffect("files-here:write", onFile, async (_e, file: unknown, text: unknown) => {
    if (typeof text !== "string") throw new Error("no text to save");
    await fsp.writeFile(absolute(file), text, "utf8");
  }, { local: true });
  on("files-here:follow", (e, file: unknown) => follow(e.sender, absolute(file)), { local: true });
  on("files-here:unfollow", (e, file: unknown) => {
    const mine = followed.get(e.sender);
    const at = absolute(file);
    mine?.get(at)?.();
    mine?.delete(at);
  }, { local: true });
  handleEffect("files-here:open-in-app", onFile, (_e, file: unknown) => openInApp(absolute(file)), { local: true });
  handleEffect("files-here:show-in-folder", onFile, (_e, file: unknown) => shell.showItemInFolder(absolute(file)), { local: true });
  handle("files-here:pick", async (e, folder: unknown) => {
    const win = appWindowOf(e.sender);
    if (!win) return null;
    const picked = await dialog.showOpenDialog(win, {
      title: "Open file",
      defaultPath: dialogStart("file", typeof folder === "string" && path.isAbsolute(folder) ? folder : os.homedir()),
      properties: ["openFile", "showHiddenFiles"],
    });
    const file = picked.canceled ? undefined : picked.filePaths[0];
    if (!file) return null;
    rememberPick("file", file);
    return file;
  }, { local: true });
}
