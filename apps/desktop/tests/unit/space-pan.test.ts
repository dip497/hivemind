// Space held pans the canvas from anywhere (space-pan.ts): a Space pressed in a terminal is held
// back, and typed on release only when it was not a pan.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createSpaceGate, type ReplayKey } from "../../src/renderer/src/space-pan.ts";

const TERMINAL = { kind: "terminal" } as unknown as EventTarget;
const SEARCH = { kind: "search" } as unknown as EventTarget;
const CANVAS = { kind: "canvas" } as unknown as EventTarget;

function setup() {
  const replays: ReplayKey[][] = [];
  const gate = createSpaceGate({
    typesIn: (t) => t === TERMINAL,
    editable: (t) => t === TERMINAL || t === SEARCH,
    replay: (keys) => { replays.push(keys); return true; },
  });
  return { gate, replays };
}

function key(code: string, k: string, o: { target?: EventTarget; repeat?: boolean; ctrl?: boolean; shift?: boolean } = {}) {
  const ev = {
    code, key: k, repeat: !!o.repeat, isComposing: false,
    ctrlKey: !!o.ctrl, metaKey: false, altKey: false, shiftKey: !!o.shift,
    target: o.target ?? TERMINAL,
    blocked: false,
    preventDefault() { ev.blocked = true; },
    stopImmediatePropagation() { ev.blocked = true; },
  };
  return ev;
}
const space = (o?: Parameters<typeof key>[2]) => key("Space", " ", o);
const SPACE_TYPED: ReplayKey[] = [{ type: "keyDown", key: " ", text: " " }, { type: "keyUp", key: " " }];

test("Space in a terminal is held back; a scroll while held makes it a pan that types nothing", () => {
  const { gate, replays } = setup();
  const down = space();
  gate.keydown(down);
  assert.equal(down.blocked, true);
  assert.equal(gate.held, true);
  gate.moved();
  const up = space();
  gate.keyup(up);
  assert.equal(up.blocked, true);
  assert.equal(gate.held, false);
  assert.deepEqual(replays, []);
});

test("Space in a terminal let go without a pan is typed then", () => {
  const { gate, replays } = setup();
  gate.keydown(space());
  gate.keyup(space());
  assert.deepEqual(replays, [SPACE_TYPED]);
  // The replayed key-down reaches the terminal untouched.
  const back = space();
  gate.keydown(back);
  assert.equal(back.blocked, false);
  assert.equal(gate.held, false);
});

test("a key rolled over the held Space types the Space first, then that key", () => {
  const { gate, replays } = setup();
  gate.keydown(space());
  const w = key("KeyW", "w");
  gate.keydown(w);
  assert.equal(w.blocked, true);
  assert.equal(gate.held, false);
  assert.deepEqual(replays, [[...SPACE_TYPED, { type: "keyDown", key: "w", text: "w", modifiers: 0 }]]);
  // Both replays pass, and the real Space key-up that follows is not seen twice.
  for (const k of [space(), key("KeyW", "w")]) { gate.keydown(k); assert.equal(k.blocked, false); }
  const up = space();
  gate.keyup(up);
  assert.equal(up.blocked, true);
  assert.equal(replays.length, 1);
});

test("a modifier pressed while Space is held keeps the pan (Space+Ctrl+wheel)", () => {
  const { gate, replays } = setup();
  gate.keydown(space());
  const ctrl = key("ControlLeft", "Control", { ctrl: true });
  gate.keydown(ctrl);
  assert.equal(ctrl.blocked, false);
  assert.equal(gate.held, true);
  gate.moved();
  gate.keyup(space());
  assert.deepEqual(replays, []);
});

test("held back, Space does not repeat", () => {
  const { gate, replays } = setup();
  gate.keydown(space());
  const rep = space({ repeat: true });
  gate.keydown(rep);
  assert.equal(rep.blocked, true);
  gate.keyup(space());
  assert.deepEqual(replays, [SPACE_TYPED]);
});

test("Space on the canvas goes through as before and is held", () => {
  const { gate, replays } = setup();
  const down = space({ target: CANVAS });
  gate.keydown(down);
  assert.equal(down.blocked, false);
  assert.equal(gate.held, true);
  gate.keyup(space({ target: CANVAS }));
  assert.equal(gate.held, false);
  assert.deepEqual(replays, []);
});

test("a field outside a tile keeps its Space and pans nothing", () => {
  const { gate } = setup();
  const down = space({ target: SEARCH });
  gate.keydown(down);
  assert.equal(down.blocked, false);
  assert.equal(gate.held, false);
});

test("Shift+Space is the terminal's", () => {
  const { gate } = setup();
  const down = space({ shift: true });
  gate.keydown(down);
  assert.equal(down.blocked, false);
  assert.equal(gate.held, false);
});

test("the window losing focus drops a held-back Space without typing it", () => {
  const { gate, replays } = setup();
  gate.keydown(space());
  gate.blur();
  assert.equal(gate.held, false);
  gate.keyup(space());
  assert.deepEqual(replays, []);
});
