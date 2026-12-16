import assert from "node:assert/strict";
import test from "node:test";
import { historyDayLabel, historyQueries, historyRoots } from "../history-order.ts";

function row(id: string, latestAttentionAt: number, overrides = {}) {
  return { id, latestAttentionAt, projectId: "general", parentThreadId: null, isPinned: false, isHidden: false, isArchived: false, ...overrides };
}

test("History sorts visible roots by activity, keeping archived and pinned children nested across projects", () => {
  const threads = [
    row("root", 10, { isPinned: true, updatedAt: 100 }),
    row("archived", 20, { isArchived: true, projectId: "work" }),
    row("child", 30, { parentThreadId: "root", isPinned: true, projectId: "work" }),
    row("hidden-project", 50, { projectId: "hidden" }),
    row("hidden-thread", 60, { isHidden: true }),
  ];
  const roots = historyRoots(threads, new Set(["hidden"]));
  assert.deepEqual(roots.map(node => node.thread.id), ["archived", "root"]);
  assert.deepEqual(roots[1]!.children.map(node => node.thread.id), ["child"]);
  assert.equal(threads[0]!.id, "root");
});

test("History labels local calendar days across a month boundary", () => {
  const now = new Date(2026, 11, 1, 0, 5).getTime();
  assert.equal(historyDayLabel(now, now), "Today");
  assert.equal(historyDayLabel(new Date(2026, 10, 30, 23, 55).getTime(), now), "Yesterday");
});

test("History requests archive pages only for All threads and Archived", () => {
  assert.deepEqual(historyQueries.all.experimental_lifecycles, ["active", "archived"]);
  assert.deepEqual(historyQueries.active.experimental_lifecycles, ["active"]);
  assert.deepEqual(historyQueries.archived.experimental_lifecycles, ["archived"]);
});

test("History promotes matching children and keeps matching branches nested", () => {
  const rows = [
    row("active", 10),
    row("archive", 20, { isArchived: true, parentThreadId: "active" }),
    row("nested", 30, { isArchived: true, parentThreadId: "archive", projectId: "other" }),
    row("live", 40, { parentThreadId: "archive" }),
  ];
  const hidden = new Set<string>();
  const archived = historyRoots(rows, hidden, "archived");
  assert.deepEqual(archived.map(node => node.thread.id), ["archive"]);
  assert.deepEqual(archived[0]!.children.map(node => node.thread.id), ["nested"]);
  const active = historyRoots(rows, hidden, "active");
  assert.deepEqual(active.map(node => node.thread.id), ["live", "active"]);
  assert.equal(active[1]!.children.length, 0);
  assert.deepEqual(historyRoots(rows, hidden, "all"), historyRoots(rows, hidden));
  assert.deepEqual(historyRoots(rows, new Set(["general"]), "active"), []);
  assert.deepEqual(historyRoots([row("active", 1)], hidden, "archived"), []);
});
