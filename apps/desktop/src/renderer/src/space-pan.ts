/**
 * Space held pans the canvas, Figma's way, whatever has the keyboard: Space+scroll and Space+drag
 * move the camera over the selected tile too, and from inside a terminal or an editor.
 *
 * A tile that types takes Space as a character, so Space pressed in one is held back until it is
 * known which it was: scrolled or dragged while held, it was a pan and types nothing; let go
 * without one, it is typed then, as a real key press (main's `keys:replay`). Another key pressed
 * while Space is still down (fast typing rolls keys over) types the Space first, then that key, in
 * the order they were pressed. Held back, Space does not repeat.
 *
 * Space pressed outside a tile that types keeps working as it did: the canvas sees it as it goes.
 */

import { inEditable } from "./dom-focus";

/** A key for main to press in this window, as page-keys.ts's `PageKey` says it. */
export interface ReplayKey { type: "keyDown" | "keyUp"; key: string; text?: string; modifiers?: number }

type Key = Pick<KeyboardEvent, "code" | "key" | "repeat" | "isComposing" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey" | "target"> & {
  preventDefault(): void;
  stopImmediatePropagation(): void;
};

export interface SpaceGateIo {
  /** Whether a key pressed at `target` goes to a tile that types it (a terminal, an editor). */
  typesIn(target: EventTarget | null): boolean;
  /** Whether `target` is a field of any kind: one outside a tile (a search box, a rename) keeps its Space. */
  editable(target: EventTarget | null): boolean;
  /** Press `keys` in this window, in order, as real input; false when it cannot. */
  replay(keys: ReplayKey[]): boolean;
}

const MODIFIER_BITS = (e: Pick<KeyboardEvent, "altKey" | "ctrlKey" | "metaKey" | "shiftKey">) =>
  (e.altKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.metaKey ? 4 : 0) | (e.shiftKey ? 8 : 0);

const MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "Meta", "CapsLock", "Fn"]);

const plainSpace = (e: Key) => e.code === "Space" && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && !e.isComposing;

/** The Space key's state machine, given the window's keys, wheels and presses. Pure for tests:
 *  the module wires one to the window. */
export function createSpaceGate(io: SpaceGateIo) {
  let held = false;
  /** Space was held back from a tile that types it, and has not been typed yet. */
  let heldBack = false;
  let panned = false;
  /** The coming Space key-up is one already typed: the page does not see it twice. */
  let swallowUp = false;
  /** Key-downs of ours on their way back from main: they go to the page as they are. */
  let replaying = 0;

  return {
    get held() { return held; },
    keydown(e: Key): void {
      if (replaying > 0) { replaying--; return; }
      if (heldBack && !plainSpace(e)) {
        // A modifier is half of Space+Ctrl+wheel; any key once the pan has begun is the tile's.
        if (panned || MODIFIER_KEYS.has(e.key)) return;
        // A key rolled over the held Space: it was typing. Space goes first, then this key.
        e.preventDefault();
        e.stopImmediatePropagation();
        heldBack = false;
        swallowUp = true;
        held = false;
        replayKeys([{ type: "keyDown", key: " ", text: " " }, { type: "keyUp", key: " " }, down(e)]);
        return;
      }
      if (!plainSpace(e)) return;
      if (heldBack) {
        // Held back, Space does not repeat: one press is one space, or one pan.
        e.preventDefault();
        e.stopImmediatePropagation();
        return;
      }
      if (!io.typesIn(e.target)) {
        if (!e.repeat && !io.editable(e.target)) held = true;
        return;
      }
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.repeat) return;
      heldBack = true;
      panned = false;
      held = true;
    },
    keyup(e: Key): void {
      if (e.code !== "Space") return;
      if (swallowUp) {
        swallowUp = false;
        e.preventDefault();
        e.stopImmediatePropagation();
        return;
      }
      if (heldBack) {
        e.preventDefault();
        e.stopImmediatePropagation();
        heldBack = false;
        if (!panned) replayKeys([{ type: "keyDown", key: " ", text: " " }, { type: "keyUp", key: " " }]);
      }
      held = false;
    },
    /** A wheel or a press while Space is down: the Space was a pan. */
    moved(): void {
      if (held) panned = true;
    },
    blur(): void {
      heldBack = false;
      swallowUp = false;
      held = false;
    },
  };

  function down(e: Key): ReplayKey {
    const text = e.key.length === 1 ? e.key : e.key === "Enter" ? "\r" : undefined;
    return { type: "keyDown", key: e.key, text, modifiers: MODIFIER_BITS(e) };
  }
  function replayKeys(keys: ReplayKey[]): void {
    if (io.replay(keys)) replaying += keys.filter((k) => k.type === "keyDown").length;
  }
}

let gate: ReturnType<typeof createSpaceGate> | null = null;

/** Whether Space is held for a pan right now. */
export function spaceHeld(): boolean {
  return gate?.held ?? false;
}

/** A tile that types the keys pressed in it: a field or terminal inside a canvas node. */
function typesInTile(t: EventTarget | null): boolean {
  return inEditable(t) && !!(t as HTMLElement).closest?.(".react-flow__node");
}

if (typeof window !== "undefined") {
  const g = createSpaceGate({
    typesIn: typesInTile,
    editable: inEditable,
    replay: (keys) => {
      const replay = window.hive?.replayKeys;
      if (!replay) return false;
      replay(keys);
      return true;
    },
  });
  gate = g;
  window.addEventListener("keydown", (e) => g.keydown(e), { capture: true });
  window.addEventListener("keyup", (e) => g.keyup(e), { capture: true });
  window.addEventListener("wheel", () => g.moved(), { capture: true, passive: true });
  window.addEventListener("pointerdown", () => g.moved(), { capture: true });
  window.addEventListener("blur", () => g.blur());
}
