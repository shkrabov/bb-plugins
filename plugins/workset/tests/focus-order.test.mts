import assert from "node:assert/strict";
import { test } from "node:test";
import { applyFocusOrder, focusAge, inFocusQueue, moveFocus, pinBringsIntoFocus, sortFocus } from "../focus-order.ts";

test("A native pin admits a thread and a fresh re-pin overrides a previous dismissal", () => {
  const preferences = { focusRemoved: ["old"], focusRemovedAt: { old: 20 } };
  assert.equal(pinBringsIntoFocus({ id: "outside", isPinned: true, pinnedAt: 10 }, preferences), true);
  assert.equal(pinBringsIntoFocus({ id: "old", isPinned: true, pinnedAt: 10 }, preferences), false);
  assert.equal(pinBringsIntoFocus({ id: "old", isPinned: true, pinnedAt: 30 }, preferences), true);
  assert.equal(pinBringsIntoFocus({ id: "old", isPinned: false, pinnedAt: null }, preferences), false);
});

const alpha = { id: "a", projectId: "one", createdAt: 1, updatedAt: 2, isPinned: false };
const bravo = { id: "b", projectId: "two", createdAt: 2, updatedAt: 4, isPinned: false };
const charlie = { id: "c", projectId: "one", createdAt: 3, updatedAt: 5, isPinned: false };
const ids = (items: readonly { id: string }[]) => items.map(({ id }) => id);

test("Focus admits new threads, keeps legacy pins and honors explicit removal", () => {
  const prefs = { focusSince: 2, focusAdded: [], focusRemoved: ["c"] };
  assert.equal(inFocusQueue(alpha, prefs, false), false);
  assert.equal(inFocusQueue({ ...alpha, isPinned: true }, prefs, false), true);
  assert.equal(inFocusQueue(alpha, prefs, true), true);
  assert.equal(inFocusQueue(bravo, prefs, false), true);
  assert.equal(inFocusQueue(charlie, prefs, true), false);
  assert.equal(inFocusQueue(alpha, { ...prefs, focusAdded: ["a"] }, false), true);
});

test("Auto-add pauses affect only arrivals during the pause, not explicit additions", () => {
  const prefs = { focusSince: 1, focusAdded: [], focusRemoved: [], focusPinsMigrated: true,
    autoAddPauses: [{ start: 2, end: 3 }, { start: 4, end: null }] };
  assert.equal(inFocusQueue(alpha, prefs, false), true);
  assert.equal(inFocusQueue(bravo, prefs, false), false);
  assert.equal(inFocusQueue(charlie, prefs, false), true);
  assert.equal(inFocusQueue({ ...charlie, createdAt: 4 }, prefs, false), false);
  assert.equal(inFocusQueue(bravo, { ...prefs, focusAdded: ["b"] }, false), true);
});

test("project groups follow the saved project order, then conversation activity", () => {
  const pinned = { ...alpha, updatedAt: 999, latestAttentionAt: 1 };
  const threads = [pinned, bravo, charlie];
  assert.deepEqual(ids(sortFocus(threads, "project", ["two", "one"])), ["b", "c", "a"]);
  assert.deepEqual(ids(sortFocus(threads, "project", ["one", "two"])), ["c", "a", "b"]);
  assert.deepEqual(ids(sortFocus(threads, "activity")), ["c", "b", "a"]);
  assert.deepEqual(ids(sortFocus(threads, "custom")), ["a", "b", "c"]);
});

test("Manual preserves drag order", () => {
  const grouped = [alpha, charlie, bravo];
  assert.deepEqual(ids(moveFocus(grouped, "b", "c")), ["a", "b", "c"]);
  assert.deepEqual(ids(moveFocus(grouped, "a", null)), ["c", "b", "a"]);
  assert.deepEqual(ids(moveFocus(grouped, "a", "missing")), ids(grouped));
});

test("activity re-sorts on updates while Custom retains saved rows and prepends new arrivals", () => {
  const saved = ids(sortFocus([alpha, bravo], "activity"));
  assert.deepEqual(saved, ["b", "a"]);
  const base = applyFocusOrder([{ ...alpha, updatedAt: 8 }, bravo, charlie], saved);
  assert.deepEqual(ids(sortFocus(base, "custom")), ["c", "b", "a"]);
  assert.deepEqual(ids(sortFocus(base, "activity")), ["a", "c", "b"]);
  assert.equal(focusAge(1000, 61_000), "1m");
});
