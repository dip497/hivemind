/**
 * A path as a terminal or a person writes it, and as an editor's tab names it. The one place either
 * is read.
 */
import { isRemote, remotePath, withoutTrailingSlashes } from "@hivemind/core/remote-uri";

/** A path and the place in it that was named, both counted from 1. */
export interface PathAt { path: string; line?: number; col?: number }

/** `text` as a path: `src/a.ts:12:4`, `a.ts(12,4)`, `file:///a/b.ts#L12`, with the punctuation a
 *  sentence puts after it dropped. */
export function readPath(text: string): PathAt {
  let path = text.trim();
  let at: RegExpExecArray | null = null;
  if (/^file:\/\//i.test(path)) {
    at = /#L(\d+)(?:C(\d+))?$/i.exec(path);
    if (at) path = path.slice(0, at.index);
    try { path = decodeURIComponent(new URL(path).pathname).replace(/^\/(?=[A-Za-z]:)/, ""); } catch { path = path.replace(/^file:\/\/[^/]*/i, ""); }
  }
  path = withoutTail(path);
  if (!at) {
    at = /:(\d+)(?::(\d+))?$/.exec(path) ?? /(?<=\S)\((\d+)(?:,\s?(\d+))?\)$/.exec(path);
    if (at) path = path.slice(0, at.index);
  }
  const line = Number(at?.[1]);
  const col = Number(at?.[2]);
  return { path, ...(line ? { line } : {}), ...(line && col ? { col } : {}) };
}

const OPENS: Record<string, string> = { ")": "(", "]": "[", "}": "{" };

/** `text` without the punctuation after it; a bracket goes only when nothing in `text` opens it. */
export function withoutTail(text: string): string {
  for (let end = text.length; ; end--) {
    const last = text[end - 1];
    if (!last) return "";
    const open = OPENS[last];
    const extra = open ? text.slice(0, end).split(last).length > text.slice(0, end).split(open).length : ".,;:'\"`>".includes(last);
    if (!extra) return text.slice(0, end);
  }
}

/** A file's name in the editor of `repo`: from the repo's folder when it is inside, so that one file
 *  is one tab, else its full path. */
export function tabPath(repo: string, path: string): string {
  const windows = /^[A-Za-z]:[\\/]/.test(repo);
  const slashes = (p: string) => (windows ? p.replace(/\\/g, "/") : p);
  const root = withoutTrailingSlashes(isRemote(repo) ? remotePath(repo) : slashes(repo));
  const clean = slashes(path).replace(/^(?:\.\/+)+/, "");
  return clean.startsWith(`${root}/`) ? clean.slice(root.length + 1) : clean;
}

/** `at`, a full path, is on a Windows share (`\\host\share`) other than the one `folder` is on. Even
 *  looking whether it is there signs this computer in to that host. */
export function onAnotherComputer(folder: string, at: string): boolean {
  const share = (p: string) => /^[\\/]{2}[^\\/]*[\\/]*[^\\/]*/.exec(p)?.[0].toLowerCase();
  return share(at) !== undefined && share(at) !== share(folder);
}

/** A tab's file is outside its repo: named by its full path. */
export const isOutside = (tab: string): boolean => tab.startsWith("/") || /^[A-Za-z]:[\\/]/.test(tab);

const IMAGES: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", bmp: "image/bmp", ico: "image/x-icon", avif: "image/avif",
};
/** The type of an image the Code tile shows as a picture; an SVG is text. */
export const imageType = (path: string): string | undefined => IMAGES[/\.([^./\\]+)$/.exec(path)?.[1]?.toLowerCase() ?? ""];
