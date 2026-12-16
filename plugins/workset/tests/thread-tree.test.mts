import assert from "node:assert/strict";
import { test } from "node:test";
import { buildThreadForest, containsThread, countThreadNodes, toggleFocusBranch } from "../thread-tree.ts";

function thread(id: string, parentThreadId: string | null = null, projectId = "project", isPinned = false) {
  return { id, parentThreadId, projectId, isPinned };
}

function ids(nodes: ReturnType<typeof buildThreadForest<ReturnType<typeof thread>>>): string[] {
  return nodes.map((node) => node.thread.id);
}

test("recent children do not occupy root slots and branching preserves input order", () => {
  const forest = buildThreadForest([
    thread("grandchild", "first-child"), thread("first-child", "parent"),
    thread("second-child", "parent"), thread("newer-root"), thread("parent"), thread("older-root"),
  ]);
  assert.deepEqual(ids(forest), ["newer-root", "parent", "older-root"]);
  assert.deepEqual(ids(forest[1]!.children), ["first-child", "second-child"]);
  assert(containsThread(forest[1]!.children, "grandchild"));
  assert(!containsThread(forest[1]!.children, "older-root"));
  assert.equal(countThreadNodes(forest), 6);
});

test("pinned nodes retain their own slot, and missing or cross-project parents do not hide rows", () => {
  const forest = buildThreadForest([
    thread("parent"), thread("pinned-child", "parent", "project", true),
    thread("grandchild", "pinned-child"), thread("cross-project", "parent", "other"), thread("orphan", "missing"),
  ]);
  assert.deepEqual(ids(forest), ["parent", "pinned-child", "cross-project", "orphan"]);
  assert.deepEqual(ids(forest[1]!.children), ["grandchild"]);
  assert.deepEqual(ids(forest[0]!.children), []);
});

test("Focus nests cross-project children while Projects keeps them in their own project", () => {
  const threads = [thread("parent"), thread("child", "parent", "other"), thread("grandchild", "child", "other"), thread("promoted", "parent", "other")];
  const focus = buildThreadForest(threads, { crossProject: true, separate: ({ id }) => id === "promoted" });
  assert.deepEqual(ids(focus), ["parent", "promoted"]);
  assert.deepEqual(ids(focus[0]!.children), ["child"]);
  assert.equal(focus[0]!.children[0]!.thread.projectId, "other");
  assert(containsThread(focus[0]!.children, "grandchild"));

  const projects = buildThreadForest(threads);
  assert.deepEqual(ids(projects), ["parent", "child", "promoted"]);
  assert.deepEqual(ids(projects[0]!.children), []);
  assert.deepEqual(ids(projects[1]!.children), ["grandchild"]);
});

test("Focus expands multiple roots and sibling branches independently", () => {
  const [a, b] = buildThreadForest([
    thread("a"), thread("a-child", "a"), thread("a-grandchild", "a-child"),
    thread("a-sibling", "a"), thread("a-nested", "a-sibling"),
    thread("b"), thread("b-child", "b"),
  ]);
  const [child, sibling] = a!.children;
  let expanded: ReadonlySet<string> = new Set();
  for (const node of [a!, child!, sibling!, b!]) expanded = toggleFocusBranch(node, expanded);
  assert.deepEqual(expanded, new Set(["a", "a-child", "a-sibling", "b"]));
  const withoutChild = toggleFocusBranch(child!, expanded);
  assert.deepEqual(withoutChild, new Set(["a", "a-sibling", "b"]));
  assert.deepEqual(toggleFocusBranch(a!, expanded), new Set(["b"]));
  assert.deepEqual(expanded, new Set(["a", "a-child", "a-sibling", "b"]));
  assert.equal(toggleFocusBranch(b!.children[0]!, expanded), expanded);
});

test("cycles cannot drop thread rows or cause recursive rendering", () => {
  const forest = buildThreadForest([thread("a", "b"), thread("b", "a"), thread("child", "a"), thread("self", "self")]);
  assert.deepEqual(ids(forest), ["a", "b", "child", "self"]);
  assert.equal(countThreadNodes(forest), 4);
});
