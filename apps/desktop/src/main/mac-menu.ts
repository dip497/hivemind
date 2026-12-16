import { app, BrowserWindow, Menu } from "electron";

/** A Mac app's menu bar, which is where ⌘C, ⌘V, ⌘X and ⌘A reach a page: without its Edit items they
 *  do nothing in any field or terminal. Undo is left out, so ⌘Z stays the canvas's; Quit asks first,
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
