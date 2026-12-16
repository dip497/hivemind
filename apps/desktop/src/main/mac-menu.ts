import { app, BrowserWindow, Menu } from "electron";

/** Undo and Redo are asked of the page, which knows whether a field, the canvas or a terminal has
 *  the keys (mac-edit.ts). */
const askPage = (action: string) => (_item: unknown, win: unknown) => {
  const wc = (win as BrowserWindow | undefined)?.webContents;
  if (wc && !wc.isDestroyed()) wc.send("menu:shortcut", action);
};

/** A Mac app's menu bar, which is where ⌘C, ⌘V, ⌘X and ⌘A reach a page: without its Edit items they
 *  do nothing in any field or terminal. Quit asks first,
 *  as ⌘Q does; Close Window is left out, so ⌘W stays the tile's. */
export function macMenu(askToQuit: (win: BrowserWindow | null) => void): Menu {
  return Menu.buildFromTemplate([
    {
      label: app.name,
      submenu: [
        { role: "about" },
        { type: "separator" },
        { role: "hide" },
        { role: "hideOthers" },
        { role: "unhide" },
        { type: "separator" },
        { label: `Quit ${app.name}`, accelerator: "Cmd+Q", click: () => askToQuit(BrowserWindow.getFocusedWindow()) },
      ],
    },
    {
      label: "Edit",
      submenu: [
        { label: "Undo", accelerator: "Cmd+Z", click: askPage("edit-undo") },
        { label: "Redo", accelerator: "Shift+Cmd+Z", click: askPage("edit-redo") },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "pasteAndMatchStyle" },
        { role: "selectAll" },
      ],
    },
    { label: "Window", submenu: [{ role: "minimize" }, { role: "zoom" }, { type: "separator" }, { role: "front" }] },
  ]);
}
