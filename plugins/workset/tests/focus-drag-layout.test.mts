import assert from "node:assert/strict";
import test from "node:test";
import { focusDragLayout, focusDropBefore } from "../ui/focus-drag-layout.ts";

const rows = [
  { id: "a", top: 4, height: 40 },
  { id: "b", top: 44, height: 120 },
  { id: "c", top: 164, height: 40 },
  { id: "d", top: 204, height: 60 },
];

test("the drop target uses original row midpoints and ignores the source", () => {
  assert.equal(focusDropBefore(rows, "b", 183), "c");
  assert.equal(focusDropBefore(rows, "b", 184), "d");
  assert.equal(focusDropBefore(rows, "b", 234), null);
});

test("moving an expanded Focus branch transfers its full slot upward or downward", () => {
  assert.deepEqual(focusDragLayout(rows, "b", "a"), { top: 4, height: 120, shifts: new Map([["a", 120]]) });
  assert.deepEqual(focusDragLayout(rows, "b", "d"), { top: 84, height: 120, shifts: new Map([["c", -120]]) });
  assert.deepEqual(focusDragLayout(rows, "b", null), { top: 144, height: 120, shifts: new Map([["c", -120], ["d", -120]]) });
});

test("the current slot does not produce a gap or preview", () => {
  assert.equal(focusDragLayout(rows, "b", "c"), undefined);
  assert.equal(focusDragLayout(rows, "d", null), undefined);
  assert.equal(focusDragLayout(rows, "b", "missing"), undefined);
});
