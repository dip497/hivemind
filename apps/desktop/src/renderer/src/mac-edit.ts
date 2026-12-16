import { inEditable } from "./dom-focus";
import { onShortcut, runShortcut } from "./shortcut";

/** The Mac menu's Undo and Redo: a text field's own, the canvas's anywhere else, none in a terminal.
 *  A ⌘Z the page already acted on is not acted on again, whichever of the page and the menu hears
 *  it first. */
export function installMacEdit(): () => void {
  // The last ⌘Z, read when the menu asks: by then every handler of it has run.
  let last: { e: KeyboardEvent; at: number } | null = null;
  const heard = (e: KeyboardEvent) => {
    if (e.metaKey && e.key.toLowerCase() === "z") last = { e, at: performance.now() };
  };
  const edit = (kind: "undo" | "redo") => () => {
    if (last && last.e.defaultPrevented && performance.now() - last.at < 500) return;
    const el = document.activeElement as HTMLElement | null;
    if (el?.classList.contains("xterm-helper-textarea")) return;
    if (inEditable(el)) { document.execCommand(kind); return; }
    runShortcut(kind);
  };
  window.addEventListener("keydown", heard);
  const offUndo = onShortcut("edit-undo", edit("undo"));
  const offRedo = onShortcut("edit-redo", edit("redo"));
  return () => { window.removeEventListener("keydown", heard); offUndo(); offRedo(); };
}
