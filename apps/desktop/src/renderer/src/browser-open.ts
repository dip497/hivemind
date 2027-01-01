import { withoutTrailingSlashes } from "@hivemind/core/remote-uri";
import type { OpenChoice } from "@hivemind/core/settings-schema";
import { isForAnotherApp, isOpenedByApps, isOutside } from "../../shared/file-path";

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

/** Where a file opens, `tab` being its full path when it is outside the project: a page of the project
 *  in its Browser tile, what only another app shows in that app, anything else in the Code tile.
 *  With `files` at the default app, all an app may open goes there; a script stays in the Code tile. */
export function opensIn(tab: string, files: OpenChoice): "browser" | "editor" | "app" {
  if (isForAnotherApp(tab) || (files === "default-app" && isOpenedByApps(tab))) return "app";
  return isHtmlPath(tab) && !isOutside(tab) ? "browser" : "editor";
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
