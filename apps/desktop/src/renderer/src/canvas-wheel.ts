/** The canvas's wheel: how far a scroll pans and how much a pinch or Ctrl/⌘+wheel zooms. The pane
 *  (react-flow, given `WHEEL_PAN_SPEED`) and every tile use these, so the canvas moves the same
 *  wherever the pointer is. */

import { IS_MAC } from "./shortcut";

export const WHEEL_PAN_SPEED = 1;
/** Held with a left drag, these pan the canvas: Space, or Ctrl (⌘ on a Mac, where Ctrl+click is a right click). */
export const PAN_KEYS = ["Space", IS_MAC ? "Meta" : "Control"];
export const panKeyHeld = (e: Pick<MouseEvent, "ctrlKey" | "metaKey">) => (IS_MAC ? e.metaKey : e.ctrlKey);
export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 2.5;

type Wheel = Pick<WheelEvent, "deltaX" | "deltaY" | "deltaMode" | "shiftKey" | "ctrlKey">;

/** Screen pixels the canvas moves for one wheel event. Shift+wheel pans sideways off a Mac (a Mac's
 *  mouse already sends Shift+wheel as deltaX). */
export function wheelPan(e: Wheel, mac: boolean): { dx: number; dy: number } {
  const lines = e.deltaMode === 1 ? 20 : 1;
  if (!mac && e.shiftKey) return { dx: e.deltaY * lines * WHEEL_PAN_SPEED, dy: 0 };
  return { dx: e.deltaX * lines * WHEEL_PAN_SPEED, dy: e.deltaY * lines * WHEEL_PAN_SPEED };
}

/** The zoom after one wheel event: in proportion to how far it scrolled, so a trackpad pinch's many
 *  small events add up to a smooth zoom. */
export function wheelZoom(zoom: number, e: Wheel, mac: boolean): number {
  const factor = e.ctrlKey && mac ? 10 : 1;
  const delta = -e.deltaY * (e.deltaMode === 1 ? 0.05 : e.deltaMode ? 1 : 0.002) * factor;
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom * 2 ** delta));
}
