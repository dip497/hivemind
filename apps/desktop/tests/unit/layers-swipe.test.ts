import { test } from "node:test";
import assert from "node:assert/strict";
import { neighbourIndex } from "../../src/renderer/src/layers-swipe";

test("a swipe steps to the neighbouring workspace and stops at either end", () => {
  assert.equal(neighbourIndex(1, 3, 1), 2);
  assert.equal(neighbourIndex(1, 3, -1), 0);
  assert.equal(neighbourIndex(2, 3, 1), null);
  assert.equal(neighbourIndex(0, 3, -1), null);
});

test("with no current workspace, or none at all, a swipe goes nowhere", () => {
  assert.equal(neighbourIndex(-1, 3, 1), null);
  assert.equal(neighbourIndex(-1, 0, -1), null);
});
