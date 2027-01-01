/**
 * A file as the Code tile's tab names it, read and saved: one in the tile's repo through the
 * workspace, wherever that is; any other straight from this computer's disk, when the workspace is
 * on this computer too.
 */
import { isRemote, withoutTrailingSlashes } from "@hivemind/core/remote-uri";
import type { FileContents, FilesHere } from "../../shared/ipc";
import { imageType, isOutside, tabPath } from "../../shared/file-path";
import { joinedId } from "./multiplayer/shown";

/** This computer's files, when the folder `repo` of the workspace `shown` is on this computer. */
export function filesHere(repo: string | null, shown: string | null): FilesHere | null {
  return !repo || isRemote(repo) || joinedId(repo) || joinedId(shown) ? null : window.hive.filesHere ?? null;
}

export const NOT_TEXT = "This is not a text file, so it cannot be shown here.";
const ELSEWHERE = "This file is outside the project's folder. Only the app on the computer that has it can open it.";

/** The tab's file by its full path, when it is to be read straight from the disk here. */
function direct(repo: string, tab: string, here: FilesHere | null): string | null {
  if (isOutside(tab)) {
    if (!here) throw new Error(ELSEWHERE);
    return tab;
  }
  return here && imageType(tab) ? `${withoutTrailingSlashes(repo)}/${tab}` : null;
}

export async function readTab(repo: string, path: string, here: FilesHere | null): Promise<FileContents> {
  const tab = tabPath(repo, path);
  const at = direct(repo, tab, here);
  if (at) return here!.read(at);
  const text = await window.hive.fileRead(repo, tab);
  if (text.includes("\0")) throw new Error(NOT_TEXT);
  return { text };
}

export async function writeTab(repo: string, path: string, text: string, here: FilesHere | null): Promise<void> {
  const tab = tabPath(repo, path);
  const at = direct(repo, tab, here);
  return at ? here!.write(at, text) : window.hive.fileWrite(repo, tab, text);
}
