import { withoutTrailingSlashes } from "@hivemind/core/remote-uri";
import { isOutside } from "../../shared/file-path";

/** What neither the Code tile nor a Browser tile shows. */
const BINARY_EXTS = new Set([
  "pdf",
  "mp4","mp3","wav","ogg","webm","avi","mkv",
  "zip","tar","gz","bz2","xz","rar","7z",
  "exe","dmg","app","so","dylib","dll","wasm",
  "bin","o","a","lib","pyc","class","jar",
]);

export function isHtmlPath(path: string): boolean {
  return /\.(html|htm)$/i.test(stripLineSuffix(path));
}

export function webUrlForInternalBrowser(raw: string): string | null {
  const s = raw.trim();
  return /^https?:\/\//i.test(s) ? s : null;
}

export function htmlFileUrl(repoPath: string, relPath: string): string | null {
  if (!repoPath || /^[a-z][a-z0-9+.-]*:\/\//i.test(repoPath)) return null;
  const rel = stripLineSuffix(relPath).replace(/^file:\/\//i, "");
  if (!isHtmlPath(rel)) return null;
  if (rel.startsWith("/") || rel.split(/[\\/]+/).includes("..")) return null;
  const root = withoutTrailingSlashes(repoPath);
  return localPathToFileUrl(`${root}/${rel.replace(/^\.\/+/, "")}`);
}

/** Where a file opens: a page of the project in its Browser tile, one only another app shows in that
 *  app, anything else, and every file outside the project (`tab` is its full path), in the Code tile. */
export function opensIn(tab: string): "browser" | "editor" | "app" {
  if (isOutside(tab)) return "editor";
  if (isHtmlPath(tab)) return "browser";
  return BINARY_EXTS.has(tab.split(".").pop()?.toLowerCase() ?? "") ? "app" : "editor";
}

function stripLineSuffix(path: string): string {
  return path.replace(/:\d+(?::\d+)?$/, "").replace(/[)\].,;:'"]+$/, "");
}

function localPathToFileUrl(absPath: string): string | null {
  if (!absPath.startsWith("/")) return null;
  const normalized = absPath.replace(/\/+/g, "/");
  const encoded = normalized
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  return `file://${encoded}`;
}
