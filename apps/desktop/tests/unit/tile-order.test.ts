// Dragging a Layers row next to another moves that tile in the workspace's own order, which Layers,
// Ctrl/⌘+1…9 and the phone list follow (workspace/tile-order.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { moveNextTo } from "../../src/renderer/src/workspace/tile-order.ts";

const list = ["a", "b", "c", "d"].map((id) => ({ id }));
const ids = (l: { id: string }[]) => l.map((t) => t.id).join("");

test("a tile moves before or after the row it is dropped on, up the list and down", () => {
  assert.equal(ids(moveNextTo(list, "d", "b", "before")), "adbc");
  assert.equal(ids(moveNextTo(list, "d", "a", "before")), "dabc");
  assert.equal(ids(moveNextTo(list, "a", "c", "after")), "bcad");
  assert.equal(ids(moveNextTo(list, "a", "d", "after")), "bcda");
  assert.equal(ids(moveNextTo(list, "b", "c", "before")), "abcd");
});

test("a drop where the tile already is, on itself, or on a tile that is gone gives the same list back", () => {
  for (const [id, target, edge] of [["b", "c", "before"], ["c", "b", "after"], ["b", "b", "after"], ["b", "x", "before"], ["x", "b", "before"]] as const) {
    assert.equal(moveNextTo(list, id, target, edge), list, `${id} ${edge} ${target}`);
  }
});
