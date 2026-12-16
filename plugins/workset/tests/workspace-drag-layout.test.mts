import assert from "node:assert/strict";
import test from "node:test";
import { compactDragSlots, compactSectionDestination, hitDragBox, hitHiddenBucket, hitProjectBand, hitProjectTail, hitRestoreGap, insertCompactRows, removeCompactRows, workspaceGapShifts } from "../ui/workspace-drag-layout.ts";

const box = (top: number, height: number) => ({ top, height, left: 8, right: 248 });

const items = new Map([
  ["project:a", box(30, 100)], ["project:b", box(130, 40)],
  ["divider:work", box(178, 1)], ["header:work", box(187, 26)], ["project:c", box(213, 70)],
  ["hidden", box(300, 120)],
]);

test("moving a project into another section transfers the slot through intervening rows and headers", () => {
  assert.deepEqual(workspaceGapShifts(items, "project:a", 213), new Map([
    ["project:a", 83], ["project:b", -100], ["divider:work", -100], ["header:work", -100],
  ]));
  assert.deepEqual(workspaceGapShifts(items, "project:c", 130), new Map([
    ["project:b", 70], ["divider:work", 70], ["header:work", 70], ["project:c", -83],
  ]));
});

test("section reordering carries the wrapper and accounts for the inter-section gap", () => {
  const sections = new Map([["section:a", box(10, 90)], ["section:b", box(108, 40)], ["section:c", box(156, 50)]]);
  assert.deepEqual(workspaceGapShifts(sections, "section:a", 214, 8), new Map([
    ["section:a", 106], ["section:b", -98], ["section:c", -98],
  ]));
  assert.deepEqual(workspaceGapShifts(sections, "section:c", 10, 8), new Map([
    ["section:a", 58], ["section:b", 58], ["section:c", -146],
  ]));
});

test("a collapsed bucket is hit only on its header, not the gap before Hidden", () => {
  const header = box(187, 26);
  assert.equal(hitDragBox(header, 24, 212), true);
  assert.equal(hitDragBox(header, 24, 213), false);
  assert.equal(hitDragBox(header, 7, 200), false);
});

test("every ordinary section owns its complete end gap up to the next divider", () => {
  const groups = [
    { header: box(10, 26) }, { divider: box(158, 1), header: box(167, 26) },
    { divider: box(290, 1), header: box(299, 26) },
  ];
  for (const y of [130, 149, 151, 157, 158]) assert.equal(hitProjectBand(groups, 380, 24, y), 0);
  for (const y of [159, 167, 260, 287, 290]) assert.equal(hitProjectBand(groups, 380, 24, y), 1);
  for (const y of [291, 299, 344, 370, 379]) assert.equal(hitProjectBand(groups, 380, 24, y), 2);
  assert.equal(hitProjectBand(groups, 380, 24, 380), undefined);
  assert.equal(hitProjectBand(groups, 380, 7, 158), undefined);
});

test("the append target extends below the compact list without an invisible Hidden cutoff", () => {
  const last = box(160, 28);
  assert.equal(hitProjectTail(last, 100, 187), false);
  assert.equal(hitProjectTail(last, 100, 188), true);
  assert.equal(hitProjectTail(last, 100, 600), true);
  assert.equal(hitProjectTail(last, 300, 599), false);
});

test("moving out of Hidden leaves the last section's insertion gap active until the visible Hidden header", () => {
  const items = new Map(([
    ["project:last", box(76, 28)], ["divider:hidden", box(112, 1)], ["header:hidden", box(121, 26)],
    ["project:moving", box(151, 28)], ["project:older", box(179, 28)],
  ] as const).map(([key, slot]) => [key, { ...slot, originalTop: slot.top }] as const));
  const hiddenIds = ["moving", "older"];
  const last = items.get("project:last")!;
  assert.equal(hitHiddenBucket(items, hiddenIds, "moving", 30, 130), true);
  assert.equal(hitHiddenBucket(items, hiddenIds, "moving", 30, 160), true);
  const shifts = workspaceGapShifts(items, "project:moving", last.top + last.height);
  assert.equal(hitHiddenBucket(items, hiddenIds, "moving", 30, 130, shifts), false);
  assert.equal(hitProjectTail(last, 30, 130), true);
  const divider = items.get("divider:hidden")!;
  assert.equal(hitRestoreGap(last, divider, 30, 110), true);
  assert.equal(hitRestoreGap(last, divider, 30, 130), false);
  assert.equal(hitRestoreGap(last, divider, 30, 130, shifts.get("divider:hidden")), true);
  assert.equal(hitRestoreGap(last, divider, 30, 160, shifts.get("divider:hidden")), false);
  assert.equal(hitHiddenBucket(items, hiddenIds, "moving", 30, 160, shifts), true);
});

test("compact packing keeps ordinary projects above the Hidden divider even when measured boxes cross", () => {
  const measured = new Map([
    ["header:first", box(20, 26)], ["project:a", box(48, 120)], ["header:last", box(176, 26)],
    ["project:last", box(300, 28)], ["divider:hidden", box(220, 1)], ["header:hidden", box(229, 26)], ["project:moving", box(259, 28)],
  ]);
  const slots = compactDragSlots(measured, new Map([["project:a", 28]]), "project:moving");
  assert.deepEqual([...slots.keys()], [...measured.keys()]);
  const last = slots.get("project:last")!;
  const divider = slots.get("divider:hidden")!;
  assert.ok(divider.top >= last.top + last.height);
  assert.equal(hitRestoreGap(last, divider, 30, divider.top), true);
  assert.equal(hitHiddenBucket(slots, ["moving"], "moving", 30, last.top + 14), false);
});


test("compact drag swaps neighbors a header away regardless of expanded section height", () => {
  const expanded = new Map([["section:a", box(80, 800)], ["section:b", box(888, 448)], ["section:c", box(1344, 35)]]);
  const heights = new Map([["section:a", 35], ["section:b", 35], ["section:c", 35]]);
  const compact = compactDragSlots(expanded, heights, "section:a", 8);
  assert.equal(compact.get("section:a")?.top, 80);
  assert.equal(compact.get("section:b")?.top, 123);
  assert.equal(compact.get("section:c")?.top, 166);
  assert.deepEqual(workspaceGapShifts(compact, "section:a", 166, 8), new Map([["section:a", 43], ["section:b", -43]]));
  assert.equal(expanded.get("section:a")?.height, 800);
});

test("grabbing a later section keeps the list attached to its original start", () => {
  const expanded = new Map([["a", box(80, 800)], ["b", box(888, 448)], ["c", box(1344, 35)]]);
  const compact = compactDragSlots(expanded, new Map([["a", 35], ["b", 35], ["c", 35]]), "b", 8);
  assert.deepEqual(Array.from(compact.values(), slot => [slot.top, slot.originalTop]), [[80, 80], [123, 888], [166, 1344]]);
  assert.deepEqual(compactSectionDestination(compact, "b", 90, 8), { beforeKey: "a", boundary: 80 });
  assert.deepEqual(compactSectionDestination(compact, "b", 190, 8), { beforeKey: null, boundary: 209 });
  assert.equal(compactSectionDestination(compact, "b", 900, 8), undefined);
});

test("project packing preserves bucket headers and their gaps while clipping expanded rows", () => {
  const expanded = new Map([
    ["header:unassigned", box(0, 28)], ["project:a", box(28, 300)], ["project:b", box(328, 120)],
    ["divider:work", box(456, 1)], ["header:work", box(465, 26)], ["project:c", box(491, 80)],
  ]);
  const compact = compactDragSlots(expanded, new Map([["project:a", 28], ["project:b", 28], ["project:c", 28]]), "project:a");
  assert.deepEqual(Array.from(compact.values(), ({ top, height }) => [top, height]), [[0, 28], [28, 28], [56, 28], [92, 1], [101, 26], [127, 28]]);
  assert.deepEqual(compactDragSlots(expanded, new Map([["project:a", 28], ["project:b", 28], ["project:c", 28]]), "project:b"), compact);
  assert.equal(hitDragBox(compact.get("header:work")!, 30, 110), true);
  assert.deepEqual(workspaceGapShifts(compact, "project:a", 127), new Map([
    ["project:a", 71], ["project:b", -28], ["divider:work", -28], ["header:work", -28],
  ]));
});

test("revealing a collapsed bucket inserts only compact project headers and preserves original positions", () => {
  const baseline = compactDragSlots(new Map([
    ["project:source", box(30, 90)], ["header:closed", box(137, 26)], ["divider:next", box(171, 1)], ["header:next", box(180, 26)],
  ]), new Map([["project:source", 28]]), "project:source");
  const revealed = insertCompactRows(baseline, "header:closed", new Map([
    ["project:a", box(163, 28)], ["project:b", box(263, 28)],
  ]));
  assert.deepEqual(Array.from(revealed, ([key, row]) => [key, row.top, row.originalTop]), [
    ["project:source", 30, 30], ["header:closed", 75, 137], ["project:a", 101, 163],
    ["project:b", 129, 263], ["divider:next", 165, 171], ["header:next", 174, 180],
  ]);
  const beforeB = revealed.get("project:b")!;
  assert.equal(hitDragBox(beforeB, 100, 141), true);
  assert.equal(workspaceGapShifts(revealed, "project:source", beforeB.top).get("project:source"), 71);
  assert.equal(baseline.has("project:a"), false);
  assert.deepEqual(removeCompactRows(revealed, new Set(["project:a", "project:b"])), baseline);
});
