import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { ProjectVisibilityState } from "../sidebar-preferences";

interface ProjectRecord { id: string; name: string; kind?: "personal"; sources?: { hostId: string; path: string }[] }
interface RpcMethod { input: z.ZodType; output: z.ZodType }
interface FocusThread { id: string; parentThreadId?: string; archivedAt: number | null; visibility: "visible" | "hidden" }
interface FocusRequest {
  type: "client/turn/requested";
  createdAt: number;
  seq: number;
  data: { initiator: "user" | "agent" | "system"; senderThreadId: string | null; source: "tell" | "spawn"; retryOfRequestId?: string };
}
interface PluginModule { default: (bb: BbPluginApi) => Promise<void> }
type RpcHandler = (input: unknown) => Promise<unknown>;

const moduleUrl: string = pathToFileURL(join(process.cwd(), "dist/server.js")).href;
const pluginModule: PluginModule = await import(moduleUrl) as PluginModule;

/** Minimal host adapter runs the built plugin with real SQLite and its own RPC schemas. */
class SidebarHost {
  readonly database: DatabaseSync;
  readonly logs: string[] = [];
  readonly windows: ProjectVisibilityState[][] = [[], []];
  projects: ProjectRecord[] = [{ id: "c", name: "Charlie" }, { id: "a", name: "Alpha" }, { id: "b", name: "Bravo" }];
  nativeHiddenGroups: string[] = [];
  failPublish = false;
  nativeMoves: string[] = [];
  private cliRegistration?: Parameters<BbPluginApi["cli"]["register"]>[0];
  createdProjects = 0;
  readonly createdSources: { hostId: string; path: string }[] = [];
  private methods: Readonly<Record<string, RpcMethod>> = {};
  private handlers: Readonly<Record<string, RpcHandler>> = {};
  private onThreadEvents?: (event: { thread: FocusThread; sequence: number }) => Promise<void> | void;
  readonly requests = new Map<string, FocusRequest[]>();

  async emitThreadEvents(thread: FocusThread): Promise<void> {
    assert.ok(this.onThreadEvents);
    await this.onThreadEvents({ thread, sequence: this.requests.get(thread.id)?.[0]?.seq ?? 1 });
  }

  constructor(path: string) {
    this.database = new DatabaseSync(path);
    this.database.exec("CREATE TABLE IF NOT EXISTS preferences (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  }

  async start(): Promise<void> {
    // Only the surfaces this plugin actually consumes are implemented; no live BB state is touched.
    const api = {
      pluginId: "workset",
      sdk: {
        hosts: { list: async () => [{ id: "host", name: "Local" }, { id: "remote", name: "Remote" }] },
        threads: {
          get: async () => ({ environmentId: "env" }),
          events: { list: async ({ threadId, types, order, beforeSeq, limit }: { threadId: string; types: string[]; order: string; beforeSeq?: string; limit: string }) => {
            assert.deepEqual(types, ["client/turn/requested"]);
            assert.equal(order, "desc");
            return (this.requests.get(threadId) ?? []).filter(({ seq }) => beforeSeq === undefined || seq < Number(beforeSeq)).slice(0, Number(limit));
          } },
        },
        environments: { get: async () => ({ hostId: "host" }) },
        projects: {
          list: async (): Promise<ProjectRecord[]> => [...this.projects],
          create: async ({ name, source }: { name: string; source: { hostId: string; path: string } }) => {
            this.createdSources.push(source);
            const project = { id: `new-${++this.createdProjects}`, name, sources: [source] };
            this.projects.push(project);
            return project;
          },
          reorder: async ({ projectId, previousProjectId, nextProjectId }: { projectId: string; previousProjectId: string | null; nextProjectId: string | null }): Promise<void> => {
            const project = this.projects.find(({ id }) => id === projectId);
            assert.ok(project);
            const peers = this.projects.filter(({ id }) => id !== projectId);
            const index = nextProjectId === null ? peers.length : peers.findIndex(({ id }) => id === nextProjectId);
            assert.ok(index >= 0);
            assert.equal(peers[index - 1]?.id ?? null, previousProjectId);
            peers.splice(index, 0, project);
            this.projects = peers;
            this.nativeMoves.push(projectId);
          },
        },
        plugins: {
          callRpc: async ({ pluginId, method, input, outputSchema }: { pluginId: string; method: string; input: { key: string; value: string[] } | null; outputSchema: z.ZodType }): Promise<unknown> => {
            assert.equal(pluginId, "thread-list");
            if (method === "listPreferences") return outputSchema.parse({ preferences: { hiddenGroups: this.nativeHiddenGroups } });
            assert.equal(method, "setPreference");
            assert.equal(input?.key, "hiddenGroups");
            this.nativeHiddenGroups = [...input.value];
            return outputSchema.parse({ key: "hiddenGroups", value: this.nativeHiddenGroups });
          },
        },
      },
      storage: { kv: {
        get: async (key: string): Promise<unknown> => {
          const row = this.database.prepare("SELECT value FROM preferences WHERE key = ?").get(key);
          return row === undefined ? undefined : JSON.parse(String(row.value)) as unknown;
        },
        set: async (key: string, value: unknown): Promise<void> => {
          this.database.prepare("INSERT INTO preferences VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, JSON.stringify(value));
        },
      } },
      events: { on: (name: string, handler: typeof this.onThreadEvents) => {
        assert.equal(name, "experimental_thread.events");
        this.onThreadEvents = handler;
      } },
      cli: { register: (registration: Parameters<BbPluginApi["cli"]["register"]>[0]) => { this.cliRegistration = registration; } },
      rpc: { register: (methods: Readonly<Record<string, RpcMethod>>, handlers: Readonly<Record<string, RpcHandler>>): void => {
        this.methods = methods;
        this.handlers = handlers;
      } },
      realtime: { publish: (channel: string, payload: { snapshot: ProjectVisibilityState }): void => {
        if (this.failPublish) throw new Error("Realtime unavailable");
        assert.equal(channel, "project-visibility-changed");
        for (const window of this.windows) window.push(structuredClone(payload.snapshot));
      } },
      log: {
        info: (message: string): void => { this.logs.push(message); },
        error: (message: string): void => { this.logs.push(message); },
      },
      onDispose: (_dispose: () => void): void => {},
    };
    await pluginModule.default(api as unknown as BbPluginApi);
  }

  async cli(...args: string[]) {
    return this.cliWithContext({}, ...args);
  }

  async cliWithContext(ctx: { cwd?: string; threadId?: string }, ...args: string[]) {
    assert.ok(this.cliRegistration);
    return this.cliRegistration.run(args, ctx);
  }
  async call(name: string, input: unknown): Promise<ProjectVisibilityState> {
    const method: RpcMethod | undefined = this.methods[name];
    const handler: RpcHandler | undefined = this.handlers[name];
    assert.ok(method, `Missing RPC schema: ${name}`);
    assert.ok(handler, `Missing RPC handler: ${name}`);
    const result: unknown = await handler(method.input.parse(input));
    const validated: unknown = method.output.parse(result);
    return (validated as { snapshot: ProjectVisibilityState }).snapshot;
  }

  seed(value: unknown): void {
    this.database.prepare("INSERT INTO preferences VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run("workset:project-visibility", JSON.stringify(value));
  }
}

async function withHost(run: (host: SidebarHost, path: string) => Promise<void>): Promise<void> {
  const directory: string = await mkdtemp(join(tmpdir(), "workset-integration-"));
  const path: string = join(directory, "preferences.sqlite");
  const host: SidebarHost = new SidebarHost(path);
  try {
    await host.start();
    await run(host, path);
  } finally {
    host.database.close();
    await rm(directory, { recursive: true, force: true });
  }
}

await test("first use and later changes follow the shared native order", async (): Promise<void> => {
  await withHost(async (host): Promise<void> => {
    assert.deepEqual((await host.call("getProjectVisibility", null)).projectOrder, ["c", "a", "b"]);
    await host.call("moveProject", { projectId: "b", beforeProjectId: "c" });
    host.projects.unshift({ id: "d", name: "Aardvark" });
    const state: ProjectVisibilityState = await host.call("syncProjects", null);
    assert.deepEqual(state.projectOrder, ["d", "b", "c", "a"]);
    assert.equal(state.sorting, "manual");
  });
});

await test("name sorting affects ordinary projects only, never pinned order", async (): Promise<void> => {
  await withHost(async (host): Promise<void> => {
    host.projects.push({ id: "d", name: "Delta" });
    await host.call("pinProject", { projectId: "d" });
    await host.call("pinProject", { projectId: "b" });
    await host.call("movePinnedProject", { projectId: "b", beforeProjectId: "d" });
    const state: ProjectVisibilityState = await host.call("sortProjectsByName", null);
    assert.deepEqual(state.pinnedProjectIds, ["b", "d"]);
    assert.deepEqual(state.projectOrder, ["a", "c", "b", "d"]);
    host.projects.unshift({ id: "e", name: "Aardvark" });
    assert.deepEqual((await host.call("syncProjects", null)).projectOrder, ["e", "a", "c", "b", "d"]);
  });
});

await test("hide and show never restore a pin or lose ordinary saved positions", async (): Promise<void> => {
  await withHost(async (host): Promise<void> => {
    await host.call("pinProject", { projectId: "a" });
    const hidden: ProjectVisibilityState = await host.call("hideProject", { projectId: "a" });
    assert.deepEqual(hidden.pinnedProjectIds, []);
    assert.deepEqual(hidden.hiddenProjectIds, ["a"]);
    const shown: ProjectVisibilityState = await host.call("showProject", { projectId: "a" });
    assert.deepEqual(shown.pinnedProjectIds, []);
    assert.deepEqual(shown.hiddenProjectIds, []);
    assert.deepEqual(shown.projectOrder, ["c", "a", "b"]);
  });
});

await test("validated v1 preferences migrate without losing pin and hide membership", async (): Promise<void> => {
  await withHost(async (host): Promise<void> => {
    host.seed({ version: 1, revision: 7, pinnedProjectIds: ["b"], hiddenProjectIds: ["a"] });
    const state: ProjectVisibilityState = await host.call("getProjectVisibility", null);
    assert.equal(state.version, 2);
    assert.ok(state.revision > 7);
    assert.deepEqual(state.pinnedProjectIds, ["b"]);
    assert.deepEqual(state.hiddenProjectIds, ["a"]);
    assert.equal(state.grouping, "project");
    assert.equal(state.showSearch, false);
  });
});

await test("legacy manual order and hidden projects migrate once, preserving native non-project groups", async (): Promise<void> => {
  await withHost(async (host): Promise<void> => {
    host.nativeHiddenGroups = ["threads", "section:later", "project:c"];
    host.seed({ version: 2, revision: 4, pinnedProjectIds: [], hiddenProjectIds: ["a"], projectOrder: ["b", "c", "a"], sorting: "manual", grouping: "project", showSearch: false, collapsedProjectIds: [] });
    const migrated = await host.call("getProjectVisibility", null);
    assert.deepEqual(migrated.projectOrder, ["b", "c", "a"]);
    assert.deepEqual(migrated.hiddenProjectIds, ["c", "a"]);
    assert.deepEqual(host.nativeHiddenGroups, ["threads", "section:later", "project:c", "project:a"]);
    assert.deepEqual(host.nativeMoves, ["b"]);

    host.nativeHiddenGroups = ["threads", "section:later", "project:c", "project:b"];
    host.projects.reverse();
    const refreshed = await host.call("syncProjects", null);
    assert.deepEqual(refreshed.projectOrder, ["a", "c", "b"]);
    assert.deepEqual(refreshed.hiddenProjectIds, ["c", "b"]);
    assert.deepEqual(host.nativeMoves, ["b"]);

    await host.call("showProject", { projectId: "c" });
    await host.call("hideProject", { projectId: "a" });
    assert.deepEqual(host.nativeHiddenGroups, ["threads", "section:later", "project:b", "project:a"]);
  });
});
await test("v2 preferences saved before showPersonalThreads existed still load with the switch on", async (): Promise<void> => {
  await withHost(async (host): Promise<void> => {
    host.seed({ version: 2, revision: 3, pinnedProjectIds: [], hiddenProjectIds: [], projectOrder: [], sorting: "name", grouping: "project", showSearch: true, collapsedProjectIds: [] });
    const state: ProjectVisibilityState = await host.call("getProjectVisibility", null);
    assert.equal(state.showPersonalThreads, true);
    assert.equal(state.focusSortMode, "custom");
    assert.equal(state.autoAddThreads, true);
    assert.equal(state.returnResumedThreads, true);
    assert.equal(state.threadIndicators, "dots");
    assert.equal(state.projectThreadLimit, 5);
    assert.equal((await host.call("setProjectThreadLimit", { projectThreadLimit: 7 })).projectThreadLimit, 7);
    assert.equal((await host.call("setProjectThreadLimit", { projectThreadLimit: "all" })).projectThreadLimit, "all");
    assert.equal((await host.call("getProjectVisibility", null)).lastCustomProjectThreadLimit, 7);
    await assert.rejects(host.call("setProjectThreadLimit", { projectThreadLimit: 1.5 }));
    assert.equal((await host.call("getProjectVisibility", null)).projectThreadLimit, "all");
    await assert.rejects(host.call("setProjectThreadLimit", { projectThreadLimit: 0 }));
    assert.equal((await host.call("setThreadIndicators", { threadIndicators: "icons" })).threadIndicators, "icons");
    assert.equal((await host.call("getProjectVisibility", null)).threadIndicators, "icons");
    await assert.rejects(host.call("setThreadIndicators", { threadIndicators: "other" }));
    assert.equal(state.projectsSectionActions, "hover");
    assert.equal(state.namedSectionActions, "hover");
    assert.equal(state.focusSectionActions, "always");
    const projects = await host.call("setSectionActions", { section: "projects", mode: "always" });
    assert.equal(projects.projectsSectionActions, "always");
    assert.equal(projects.namedSectionActions, "hover");
    await host.call("setSectionActions", { section: "named", mode: "always" });
    await host.call("setSectionActions", { section: "projects", mode: "hover" });
    await host.call("setSectionActions", { section: "focus", mode: "hover" });
    const persisted = await host.call("getProjectVisibility", null);
    assert.equal(persisted.projectsSectionActions, "hover");
    assert.equal(persisted.namedSectionActions, "always");
    assert.equal(persisted.focusSectionActions, "hover");
    assert.equal((await host.call("setShowPersonalThreads", { showPersonalThreads: false })).showPersonalThreads, false);
  });
});

await test("corrupt state and invalid RPC input fail explicitly without resetting preferences", async (): Promise<void> => {
  await withHost(async (host): Promise<void> => {
    host.seed({ version: 1, revision: 0, pinnedProjectIds: ["a"], hiddenProjectIds: ["a"] });
    await assert.rejects(host.call("getProjectVisibility", null), /invalid/);
    await assert.rejects(host.call("pinProject", { projectId: "" }), /small/);
    const row = host.database.prepare("SELECT value FROM preferences").get();
    assert.ok(row);
    assert.deepEqual(JSON.parse(String(row.value)).hiddenProjectIds, ["a"]);
    assert.ok(host.logs.some((line) => JSON.parse(line).event === "sidebar_preferences_invalid"));
  });
});

await test("moves cannot change membership across sections", async (): Promise<void> => {
  await withHost(async (host): Promise<void> => {
    await host.call("pinProject", { projectId: "a" });
    await assert.rejects(host.call("moveProject", { projectId: "a", beforeProjectId: "c" }), /section/);
    await assert.rejects(host.call("movePinnedProject", { projectId: "a", beforeProjectId: "b" }), /section/);
    assert.deepEqual((await host.call("getProjectVisibility", null)).pinnedProjectIds, ["a"]);
  });
});

await test("a fresh backend instance restores preferences from a new SQLite connection", async (): Promise<void> => {
  await withHost(async (host, path): Promise<void> => {
    await host.call("pinProject", { projectId: "b" });
    await host.call("hideProject", { projectId: "c" });
    await host.call("setGrouping", { grouping: "none" });
    await host.call("setShowSearch", { showSearch: true });
    await host.call("collapseProject", { projectId: "a" });
    const saved: ProjectVisibilityState = await host.call("getProjectVisibility", null);
    const restarted: SidebarHost = new SidebarHost(path);
    restarted.nativeHiddenGroups = [...host.nativeHiddenGroups];
    try {
      await restarted.start();
      assert.deepEqual(await restarted.call("getProjectVisibility", null), saved);
    } finally {
      restarted.database.close();
    }
  });
});

await test("concurrent requests retain both changes and broadcast ordered snapshots to two consumers", async (): Promise<void> => {
  await withHost(async (host): Promise<void> => {
    const initial: ProjectVisibilityState = await host.call("getProjectVisibility", null);
    const states: ProjectVisibilityState[] = await Promise.all([
      host.call("pinProject", { projectId: "a" }),
      host.call("hideProject", { projectId: "b" }),
      host.call("setGrouping", { grouping: "none" }),
    ]);
    const final: ProjectVisibilityState = await host.call("getProjectVisibility", null);
    assert.deepEqual(final.pinnedProjectIds, ["a"]);
    assert.deepEqual(final.hiddenProjectIds, ["b"]);
    assert.equal(final.grouping, "none");
    assert.deepEqual(states.map((state) => state.revision), [initial.revision + 1, initial.revision + 2, initial.revision + 3]);
    assert.deepEqual(host.windows[0], host.windows[1]);
    assert.deepEqual(host.windows[0]?.at(-1), final);
  });
});

await test("a real SQLite write rejection is explicit and does not broadcast or poison the queue", async (): Promise<void> => {
  await withHost(async (host): Promise<void> => {
    const initial: ProjectVisibilityState = await host.call("getProjectVisibility", null);
    const broadcasts: number = host.windows[0]?.length ?? 0;
    host.database.exec("PRAGMA query_only = ON");
    await assert.rejects(host.call("pinProject", { projectId: "a" }), /not saved/);
    assert.equal(host.windows[0]?.length, broadcasts);
    assert.deepEqual(await host.call("getProjectVisibility", null), initial);
    assert.ok(host.logs.some((line) => JSON.parse(line).event === "sidebar_preferences_write_failed"));
    host.database.exec("PRAGMA query_only = OFF");
    assert.deepEqual((await host.call("pinProject", { projectId: "b" })).pinnedProjectIds, ["b"]);
  });
});

await test("storage read failure is actionable and never silently initializes preferences", async (): Promise<void> => {
  await withHost(async (host): Promise<void> => {
    host.database.exec("DROP TABLE preferences");
    await assert.rejects(host.call("getProjectVisibility", null), /could not read/);
    assert.equal(host.windows[0]?.length, 0);
    assert.ok(host.logs.some((line) => JSON.parse(line).event === "sidebar_preferences_read_failed"));
  });
});

await test("deleted projects leave no stale pinned, hidden, collapsed, or ordered IDs", async (): Promise<void> => {
  await withHost(async (host): Promise<void> => {
    await host.call("pinProject", { projectId: "a" });
    await host.call("hideProject", { projectId: "b" });
    await host.call("collapseProject", { projectId: "a" });
    host.projects = host.projects.filter((project) => project.id === "c");
    const state: ProjectVisibilityState = await host.call("syncProjects", null);
    assert.deepEqual(state.projectOrder, ["c"]);
    assert.deepEqual(state.pinnedProjectIds, []);
    assert.deepEqual(state.hiddenProjectIds, []);
    assert.deepEqual(state.collapsedProjectIds, []);
    await assert.rejects(host.call("pinProject", { projectId: "a" }), /no longer exists/);
  });
});

await test("Focus preferences persist the rollout boundary, order and membership", async (): Promise<void> => {
  await withHost(async (host, path): Promise<void> => {
    const initial = await host.call("getProjectVisibility", null);
    assert.ok(initial.focusSince !== null);
    await host.call("setFocusOrder", { ids: ["t2", "t1"] });
    const activity = await host.call("setFocusSortMode", { mode: "activity" });
    assert.equal(activity.focusSortMode, "activity");
    assert.deepEqual(activity.focusOrder, ["t2", "t1"]);
    const project = await host.call("setFocusSortMode", { mode: "project" });
    assert.equal(project.focusSortMode, "project");
    assert.equal((await host.call("getProjectVisibility", null)).focusSortMode, "project");
    const removed = await host.call("setFocusMembership", { threadId: "t1", included: false });
    assert.deepEqual(removed.focusOrder, ["t2"]);
    assert.deepEqual(removed.focusRemoved, ["t1"]);
    const reordered = await host.call("setFocusOrder", { ids: ["t1", "t3", "t2"] });
    assert.deepEqual(reordered.focusOrder, ["t3", "t2"]);
    assert.equal(reordered.focusSortMode, "custom");
    await assert.rejects(host.call("setFocusOrder", { ids: ["t2", "t2"] }));
    const restored = await host.call("setFocusMembership", { threadId: "t1", included: true });
    assert.deepEqual(restored.focusRemoved, []);
    assert.deepEqual(restored.focusAdded, ["t1"]);
    const reloaded = new SidebarHost(path);
    try {
      await reloaded.start();
      assert.deepEqual(await reloaded.call("getProjectVisibility", null), restored);
      assert.equal(restored.focusSince, initial.focusSince);
    } finally {
      reloaded.database.close();
    }
  });
});

await test("Focus pins persist and reorder independently of the unpinned sort", async () => {
  await withHost(async (host, path) => {
    await host.call("setFocusOrder", { ids: ["t1", "t2", "t3"] });
    await host.call("setFocusSortMode", { mode: "activity" });
    const reordered = await host.call("setFocusPinnedOrder", { ids: ["t2", "t1", "t3"] });
    assert.deepEqual(reordered.focusPinnedOrder, ["t2", "t1", "t3"]);
    assert.deepEqual(reordered.focusOrder, ["t1", "t2", "t3"]);
    assert.equal(reordered.focusSortMode, "activity");
    const reloaded = new SidebarHost(path);
    try {
      await reloaded.start();
      assert.deepEqual((await reloaded.call("getProjectVisibility", null)).focusPinnedOrder, reordered.focusPinnedOrder);
    } finally { reloaded.database.close(); }
    await host.call("setFocusMembership", { threadId: "t1", included: false });
    const afterRemoval = await host.call("getProjectVisibility", null);
    assert.deepEqual(afterRemoval.focusPinnedOrder, ["t2", "t3"]);
  });
});
await test("Personal starts first in Projects and can be moved and reordered like a project", async () => {
  await withHost(async (host, path) => {
    await host.call("assignProjectSection", { projectId: "b", sectionId: null, beforeProjectId: "c" });
    host.projects.push({ id: "personal", name: "Home", kind: "personal" });
    const initial = await host.call("getProjectVisibility", null);
    assert.deepEqual(initial.unassignedProjectOrder, ["personal", "b", "c", "a"]);
    const work = (await host.call("createProjectSection", { name: "Work" })).projectSections[0]!;
    await host.call("assignProjectSection", { projectId: "c", sectionId: work.id, beforeProjectId: null });
    const moved = await host.call("assignProjectSection", { projectId: "personal", sectionId: work.id, beforeProjectId: "c" });
    assert.deepEqual(moved.projectSections[0]?.projectIds, ["personal", "c"]);
    assert.ok(!moved.unassignedProjectOrder.includes("personal"));
    assert.deepEqual(await host.call("getProjectVisibility", null), moved);
    const hidden = await host.call("hideProject", { projectId: "personal" });
    assert.deepEqual(hidden.hiddenProjectIds, ["personal"]);
    assert.deepEqual(hidden.projectSections, moved.projectSections);
    assert.deepEqual(host.nativeHiddenGroups, ["project:personal"]);
    const shown = await host.call("showProject", { projectId: "personal" });
    assert.deepEqual(shown.hiddenProjectIds, []);
    assert.deepEqual(shown.projectSections, moved.projectSections);
    const reloaded = new SidebarHost(path);
    try {
      reloaded.projects = host.projects;
      await reloaded.start();
      assert.deepEqual(await reloaded.call("getProjectVisibility", null), shown);
      const restored = await reloaded.call("assignProjectSection", { projectId: "personal", sectionId: null, beforeProjectId: "a" });
      assert.deepEqual(restored.unassignedProjectOrder, ["b", "personal", "a"]);
      assert.deepEqual(restored.projectSections[0]?.projectIds, ["c"]);
      assert.deepEqual(await reloaded.call("getProjectVisibility", null), restored);
      assert.deepEqual(reloaded.nativeMoves, []);
    } finally { reloaded.database.close(); }
  });
});

await test("named sections order projects independently and preserve hidden memberships", async () => {
  await withHost(async (host, path) => {
    const work = (await host.call("createProjectSection", { name: "Work" })).projectSections[0]!;
    const personal = (await host.call("createProjectSection", { name: "Personal" })).projectSections[0]!;
    await assert.rejects(host.call("createProjectSection", { name: "work" }));
    const order = await host.call("reorderProjectSection", { id: work.id, beforeId: personal.id });
    assert.deepEqual(order.projectSections.map(section => section.name), ["Work", "Personal"]);
    const last = await host.call("reorderProjectSection", { id: work.id, beforeId: null });
    assert.deepEqual(last.projectSections.map(section => section.name), ["Personal", "Work"]);
    await host.call("reorderProjectSection", { id: work.id, beforeId: personal.id });
    await host.call("assignProjectSection", { projectId: "a", sectionId: work.id, beforeProjectId: null });
    const assigned = await host.call("assignProjectSection", { projectId: "b", sectionId: work.id, beforeProjectId: "a" });
    assert.deepEqual(assigned.projectSections[0]?.projectIds, ["b", "a"]);
    await assert.rejects(host.call("assignProjectSection", { projectId: "b", sectionId: personal.id, beforeProjectId: "a" }));
    await host.call("assignProjectSection", { projectId: "b", sectionId: personal.id, beforeProjectId: null });
    await host.call("hideProject", { projectId: "b" });
    const renamed = await host.call("renameProjectSection", { id: personal.id, name: "Home" });
    assert.deepEqual(renamed.projectSections[1]?.projectIds, ["b"]);
    const reloaded = new SidebarHost(path);
    try {
      await reloaded.start();
      assert.deepEqual((await reloaded.call("getProjectVisibility", null)).projectSections, renamed.projectSections);
    } finally { reloaded.database.close(); }
    const shown = await host.call("showProject", { projectId: "b" });
    assert.deepEqual(shown.projectSections[1]?.projectIds, ["b"]);
    await host.call("hideProject", { projectId: "b" });
    const deleted = await host.call("deleteProjectSection", { id: personal.id });
    assert.deepEqual(deleted.hiddenProjectIds, ["b"]);
    assert.ok(deleted.unassignedProjectOrder.includes("b"));
    assert.deepEqual((await host.call("showProject", { projectId: "b" })).projectSections[0]?.projectIds, ["a"]);
    assert.deepEqual(host.projects.map(project => project.id), ["c", "a", "b"]);
  });
});

await test("dragging out of Hidden shows the project in its chosen slot in one published revision", async () => {
  await withHost(async host => {
    const work = (await host.call("createProjectSection", { name: "Work" })).projectSections[0]!;
    const home = (await host.call("createProjectSection", { name: "Home" })).projectSections[0]!;
    await host.call("assignProjectSection", { projectId: "a", sectionId: work.id, beforeProjectId: null });
    await host.call("assignProjectSection", { projectId: "b", sectionId: home.id, beforeProjectId: null });
    const hidden = await host.call("hideProject", { projectId: "a" });
    assert.deepEqual(hidden.projectSections.find(section => section.id === work.id)?.projectIds, ["a"]);
    await assert.rejects(host.call("assignProjectSection", { projectId: "a", sectionId: home.id, beforeProjectId: "c", restoreHidden: true }));
    assert.ok(host.nativeHiddenGroups.includes("project:a"));
    const published = host.windows[0]?.length ?? 0;
    const restored = await host.call("assignProjectSection", { projectId: "a", sectionId: home.id, beforeProjectId: "b", restoreHidden: true });
    assert.equal(restored.revision, hidden.revision + 1);
    assert.equal(host.windows[0]?.length, published + 1);
    assert.deepEqual(restored.hiddenProjectIds, []);
    assert.deepEqual(restored.projectSections.find(section => section.id === work.id)?.projectIds, []);
    assert.deepEqual(restored.projectSections.find(section => section.id === home.id)?.projectIds, ["a", "b"]);
  });
});

await test("KV failure during a drag from Hidden restores native visibility and leaves the section unchanged", async () => {
  await withHost(async host => {
    const work = (await host.call("createProjectSection", { name: "Work" })).projectSections[0]!;
    const hidden = await host.call("hideProject", { projectId: "a" });
    const published = host.windows[0]?.length;
    host.database.exec("PRAGMA query_only = ON");
    try {
      await assert.rejects(host.call("assignProjectSection", { projectId: "a", sectionId: work.id, beforeProjectId: null, restoreHidden: true }), /could not save/);
      assert.ok(host.nativeHiddenGroups.includes("project:a"));
      assert.equal(host.windows[0]?.length, published);
      assert.ok(host.logs.some(line => JSON.parse(line).event === "sidebar_preferences_write_failed"));
      assert.ok(!host.logs.some(line => JSON.parse(line).event === "sidebar_preferences_publish_failed"));
    } finally {
      host.database.exec("PRAGMA query_only = OFF");
    }
    assert.deepEqual(await host.call("getProjectVisibility", null), hidden);
  });
});

await test("realtime failure after a drag from Hidden keeps the saved section and native visibility", async () => {
  await withHost(async host => {
    const work = (await host.call("createProjectSection", { name: "Work" })).projectSections[0]!;
    const hidden = await host.call("hideProject", { projectId: "a" });
    const published = host.windows[0]?.length;
    host.failPublish = true;
    await assert.rejects(host.call("assignProjectSection", { projectId: "a", sectionId: work.id, beforeProjectId: null, restoreHidden: true }), /Preferences were saved, but could not reach other windows/);
    host.failPublish = false;
    assert.ok(!host.nativeHiddenGroups.includes("project:a"));
    assert.equal(host.windows[0]?.length, published);
    assert.ok(host.logs.some(line => JSON.parse(line).event === "sidebar_preferences_publish_failed"));
    const saved = await host.call("getProjectVisibility", null);
    assert.equal(saved.revision, hidden.revision + 1);
    assert.deepEqual(saved.hiddenProjectIds, []);
    assert.deepEqual(saved.projectSections.find(section => section.id === work.id)?.projectIds, ["a"]);
  });
});
await test("moving a project in activity mode freezes other sections and switches to Custom", async () => {
  await withHost(async host => {
    host.projects.push({ id: "d", name: "Delta" }, { id: "e", name: "Echo" });
    assert.equal((await host.call("getProjectVisibility", null)).projectSortMode, "custom");
    const work = (await host.call("createProjectSection", { name: "Work" })).projectSections[0]!;
    for (const id of ["a", "b"]) await host.call("assignProjectSection", { projectId: id, sectionId: work.id, beforeProjectId: null });
    const active = await host.call("setProjectSortMode", { mode: "activity" });
    assert.equal(active.projectSortMode, "activity");
    assert.deepEqual(active.projectSections[0]?.projectIds, ["a", "b"]);
    const moved = await host.call("assignProjectSection", { projectId: "c", sectionId: work.id, beforeProjectId: "a", displayedOrder: ["e", "d", "c", "b", "a"] });
    assert.equal(moved.projectSortMode, "custom");
    assert.deepEqual(moved.projectSections[0]?.projectIds, ["b", "c", "a"]);
    assert.deepEqual(moved.unassignedProjectOrder, ["e", "d"]);
  });
});
await test("Personal migration preserves dismissals and commits once across windows", async () => {
  await withHost(async host => {
    host.seed({ version: 1, revision: 1, pinnedProjectIds: [], hiddenProjectIds: [] });
    const old = await host.call("setFocusMembership", { threadId: "removed", included: false });
    assert.equal(old.showPersonalThreads, true);
    assert.equal(old.focusSortMode, "custom");
    const [first, second] = await Promise.all([
      host.call("migratePersonalFocus", { ids: ["legacy", "removed"] }),
      host.call("migratePersonalFocus", { ids: ["other"] }),
    ]);
    assert.deepEqual(first.focusAdded, ["legacy"]);
    assert.equal(first.showPersonalThreads, false);
    assert.equal(first.revision, old.revision + 1);
    assert.deepEqual(second, first);
  });
});

await test("remembering pins only overrides a dismissal with a demonstrably later pin", async () => {
  await withHost(async host => {
    const dismissed = await host.call("setFocusMembership", { threadId: "old", included: false });
    const at = dismissed.focusRemovedAt.old!;
    const remember = (pinnedAt: number | null) => host.call("rememberFocusPins", {
      pins: [{ id: "new", pinnedAt: null }, { id: "old", pinnedAt }],
    });
    const saved = await remember(null);
    assert.deepEqual(saved.focusAdded, ["new"]);
    assert.deepEqual(await remember(at), saved);
    assert.deepEqual(await remember(at - 1), saved);
    const repinned = await remember(at + 1);
    assert.deepEqual(repinned.focusAdded, ["new", "old"]);
    assert.deepEqual(repinned.focusRemoved, []);
    assert.deepEqual(repinned.focusRemovedAt, {});
    assert.deepEqual(await remember(at + 1), repinned);
  });
});

await test("Focus pauses retain the rollout boundary and resume ignores disabled-period requests", async t => {
  let now = 1000;
  t.mock.method(Date, "now", () => now);
  await withHost(async host => {
    const initial = await host.call("getProjectVisibility", null);
    assert.equal(initial.focusSortMode, "activity");
    assert.equal(initial.showPersonalThreads, false);
    assert.equal(initial.autoAddThreads, true);
    assert.equal(initial.returnResumedThreads, true);
    const auto = (enabled: boolean) => host.call("setFocusPreference", { key: "autoAddThreads", enabled });
    const resume = (enabled: boolean) => host.call("setFocusPreference", { key: "returnResumedThreads", enabled });
    const thread: FocusThread = { id: "root", archivedAt: null, visibility: "visible" };
    await host.call("setFocusMembership", { threadId: thread.id, included: false });
    now = 2000;
    const paused = await auto(false);
    assert.equal(paused.returnResumedThreads, true);
    assert.deepEqual(paused.autoAddPauses, [{ start: 2000, end: null }]);
    assert.deepEqual(await auto(false), paused);
    const off = await resume(false);
    assert.equal(off.autoAddThreads, false);
    const request: FocusRequest = { type: "client/turn/requested", seq: 1, createdAt: 2500,
      data: { initiator: "user", senderThreadId: null, source: "tell" } };
    now = 3000;
    host.requests.set(thread.id, [request]);
    await host.emitThreadEvents(thread);
    assert.deepEqual(await host.call("getProjectVisibility", null), off);
    const enabled = await resume(true);
    await host.emitThreadEvents(thread);
    assert.deepEqual(await host.call("getProjectVisibility", null), enabled);
    now = 4000;
    host.requests.set(thread.id, [{ ...request, seq: 2, createdAt: now }]);
    await host.emitThreadEvents(thread);
    const closed = await auto(true);
    assert.deepEqual(closed.focusAdded, [thread.id]);
    assert.equal(closed.focusSince, initial.focusSince);
    assert.deepEqual(closed.autoAddPauses, [{ start: 2000, end: 4000 }]);
    now = 5000;
    assert.deepEqual((await auto(false)).autoAddPauses, [...closed.autoAddPauses, { start: 5000, end: null }]);
    await assert.rejects(host.call("setFocusPreference", { key: "showPersonalThreads", enabled: true }));
  });
});
await test("legacy Focus pins transfer once without restoring explicitly removed threads", async () => {
  await withHost(async host => {
    await host.call("setFocusMembership", { threadId: "already-added", included: true });
    await host.call("setFocusMembership", { threadId: "removed", included: false });
    const migrated = await host.call("migrateFocusPins", { ids: ["already-added", "legacy", "removed"] });
    assert.equal(migrated.focusPinsMigrated, true);
    assert.deepEqual(migrated.focusAdded, ["already-added", "legacy"]);
    assert.deepEqual(migrated.focusRemoved, ["removed"]);
    assert.deepEqual(await host.call("migrateFocusPins", { ids: ["new-pin"] }), migrated);
  });
});

await test("Focus resumes only from fresh direct messages, preserving the child branch", async () => {
  await withHost(async host => {
    const root: FocusThread = { id: "root", archivedAt: null, visibility: "visible" };
    const child: FocusThread = { ...root, id: "child", parentThreadId: root.id };
    await host.call("setFocusMembership", { threadId: root.id, included: false });
    const dismissed = await host.call("setFocusMembership", { threadId: child.id, included: false });
    const request = (seq: number, createdAt: number, data: Partial<FocusRequest["data"]> = {}): FocusRequest => ({
      type: "client/turn/requested", seq, createdAt, data: { initiator: "user", senderThreadId: null, source: "tell", ...data },
    });
    const rootDismissedAt = dismissed.focusRemovedAt[root.id]!;
    const childDismissedAt = dismissed.focusRemovedAt[child.id]!;
    host.requests.set(root.id, [request(2, rootDismissedAt + 1, { retryOfRequestId: "previous" }), request(1, rootDismissedAt - 1)]);
    host.requests.set(child.id, [
      request(3, childDismissedAt + 3, { initiator: "agent", senderThreadId: "unrelated" }),
      request(2, childDismissedAt + 2, { initiator: "system", senderThreadId: root.id }),
      request(1, childDismissedAt + 1, { source: "spawn" }),
    ]);
    await host.emitThreadEvents(root);
    await host.emitThreadEvents(child);
    assert.deepEqual(await host.call("getProjectVisibility", null), dismissed);

    host.requests.get(root.id)!.unshift(request(3, rootDismissedAt + 2));
    await host.emitThreadEvents({ ...root, archivedAt: rootDismissedAt });
    assert.deepEqual(await host.call("getProjectVisibility", null), dismissed);
    await host.emitThreadEvents(root);
    const resumedRoot = host.windows[0].at(-1)!;
    assert.deepEqual(resumedRoot.focusAdded, [root.id]);
    assert.deepEqual(resumedRoot.focusRemoved, [child.id]);

    host.requests.get(child.id)!.unshift(request(4, childDismissedAt + 4, { initiator: "agent", senderThreadId: root.id }));
    await host.emitThreadEvents(child);
    const resumedChild = host.windows[1].at(-1)!;
    assert.deepEqual(resumedChild.focusAdded, [root.id]);
    assert.deepEqual(resumedChild.focusRemoved, []);
    assert.deepEqual(resumedChild.focusRemovedAt, {});
    await host.emitThreadEvents(child);
    assert.deepEqual(await host.call("getProjectVisibility", null), resumedChild);
  });
});

await test("adds picked folders to the requested section without moving duplicates", async () => {
  await withHost(async host => {
    const work = (await host.call("createProjectSection", { name: "Work" })).projectSections[0]!;
    const local = { hostId: "host", path: "/home/user/My repo/", sectionId: work.id };
    const added = await host.call("addProjectFolder", local);
    assert.equal(host.projects.at(-1)?.name, "My repo");
    assert.deepEqual(added.projectSections[0]?.projectIds, ["new-1"]);
    await assert.rejects(host.call("addProjectFolder", { ...local, path: "/home/user/My repo", sectionId: null }), /already a bb project/);
    await assert.rejects(host.call("addProjectFolder", { ...local, path: "/home/user/other", sectionId: "missing" }));
    const general = await host.call("addProjectFolder", { ...local, path: "/home/user/other", sectionId: null });
    assert.equal(host.createdProjects, 2);
    assert.deepEqual(general.projectSections[0]?.projectIds, ["new-1"]);
    assert.ok(general.projectOrder.includes("new-2"));
  });
});

await test("bulk project folding leaves projects outside the selection unchanged", async () => {
  await withHost(async host => {
    await host.call("collapseProject", { projectId: "c" });
    const folded = await host.call("setProjectsCollapsed", { projectIds: ["a", "b"], collapsed: true });
    assert.deepEqual(folded.collapsedProjectIds, ["c", "a", "b"]);
    await assert.rejects(host.call("setProjectsCollapsed", { projectIds: ["a", "missing"], collapsed: false }));
    assert.deepEqual((await host.call("getProjectVisibility", null)).collapsedProjectIds, ["c", "a", "b"]);
    assert.deepEqual((await host.call("setProjectsCollapsed", { projectIds: ["a", "b"], collapsed: false })).collapsedProjectIds, ["c"]);
  });
});

await test("CLI creates sections, validates whole moves, and hides and restores in place", async () => {
  await withHost(async host => {
    const json = async (...args: string[]) => {
      const result = await host.cli(...args, "--json");
      return { exitCode: result.exitCode, data: JSON.parse(result.stdout ?? "") };
    };
    const work = (await json("section", "create", "Work")).data;
    assert.equal(work.name, "Work");
    assert.equal((await json("section", "create", "work")).data.error.code, "section_already_exists");
    host.projects.push({ id: "a2", name: "Alpha" });
    assert.equal((await json("move-project", "Bravo", "Alpha", "--section", "Work")).data.error.code, "project_ambiguous");
    assert.equal((await json("move-project", "Bravo", "missing", "--section", "Work")).data.error.code, "project_not_found");
    assert.deepEqual((await json("section", "list")).data.sections, [{ ...work, projectIds: [] }]);
    assert.deepEqual((await json("move-project", "Bravo", "a", "Bravo", "--section", "Work")).data, { projectIds: ["b", "a"], sectionId: work.id });
    const before = await host.call("getProjectVisibility", null);
    assert.deepEqual((await json("move-project", "a", "--section", "Work")).data, { projectId: "a", sectionId: work.id });
    assert.equal((await host.call("getProjectVisibility", null)).revision, before.revision);
    host.nativeHiddenGroups = ["threads", "machine:host"];
    assert.deepEqual((await json("hide-project", "Bravo")).data, { projectId: "b", sectionId: work.id, hidden: true });
    const hideRevision = (await host.call("getProjectVisibility", null)).revision;
    await json("hide-project", "b");
    assert.equal((await host.call("getProjectVisibility", null)).revision, hideRevision);
    assert.match((await host.cli("section", "list")).stdout ?? "", /Work .*\n  Bravo \(hidden\)\n  Alpha/);
    assert.deepEqual((await json("section", "list")).data.projects, [
      { id: "c", name: "Charlie", sectionId: null, hidden: false },
      { id: "a", name: "Alpha", sectionId: work.id, hidden: false },
      { id: "b", name: "Bravo", sectionId: work.id, hidden: true },
      { id: "a2", name: "Alpha", sectionId: null, hidden: false },
    ]);
    assert.deepEqual((await json("unhide-project", "b")).data, { projectId: "b", sectionId: work.id, hidden: false });
    assert.deepEqual(host.nativeHiddenGroups, ["threads", "machine:host"]);
    await json("hide-project", "b");
    const unconfirmed = await json("section", "delete", "Work");
    assert.equal(unconfirmed.data.error.code, "confirmation_required");
    assert.match(unconfirmed.data.error.hint, new RegExp(work.id));
    assert.deepEqual((await json("section", "list")).data.sections, [{ ...work, projectIds: ["b", "a"] }]);
    assert.deepEqual((await json("section", "delete", work.id, "--yes")).data, { ...work, projectIds: ["b", "a"] });
    const deleted = await host.call("getProjectVisibility", null);
    assert.deepEqual(deleted.projectSections, []);
    assert.deepEqual(deleted.hiddenProjectIds, ["b"]);
    assert.ok(deleted.unassignedProjectOrder.includes("a"));
    assert.equal(host.projects.length, 4);
    assert.deepEqual((await json("unhide-project", "b")).data, { projectId: "b", sectionId: null, hidden: false });
  });
});

await test("CLI creates a project directly in the requested section", async () => {
  await withHost(async host => {
    const create = (section: string) => host.cli("create-project", "--name", "New", "--root", "/example", "--machine", "host", "--section", section, "--json");
    const missing = await create("missing");
    assert.equal(JSON.parse(missing.stdout ?? "").error.code, "section_not_found");
    assert.equal(host.createdProjects, 0);
    const { id } = JSON.parse((await host.cli("section", "create", "Work", "--json")).stdout ?? "");
    assert.deepEqual(JSON.parse((await create("Work")).stdout ?? ""), { projectId: "new-1", sectionId: id });
    assert.equal(host.createdProjects, 1);
    assert.deepEqual((await host.call("getProjectVisibility", null)).projectSections[0]?.projectIds, ["new-1"]);
    const run = async (ctx: { cwd?: string; threadId?: string }, root: string, ...flags: string[]) =>
      JSON.parse((await host.cliWithContext(ctx, "create-project", "--name", "Another", "--root", root, "--section", id, "--json", ...flags)).stdout ?? "");
    const ctx = { cwd: "/repo/worktree", threadId: "thr_test" };
    assert.equal((await run({}, "/absolute")).error.code, "machine_required");
    assert.equal((await run({}, ".", "--machine", "Local")).error.code, "invalid_root");
    assert.equal((await run(ctx, ".", "--machine", "Remote")).error.code, "invalid_root");
    assert.equal((await run(ctx, "/absolute", "--machine", "Unknown")).error.code, "machine_not_found");
    assert.equal(host.createdProjects, 1);
    assert.equal((await run(ctx, ".")).projectId, "new-2");
    assert.equal((await run(ctx, "../another", "--machine", "Local")).projectId, "new-3");
    assert.equal((await run({}, "/remote/repo", "--machine", "Remote")).projectId, "new-4");
    assert.deepEqual(host.createdSources.map(({ hostId, path }) => [hostId, path]), [
      ["host", "/example"], ["host", "/repo/worktree"], ["host", "/repo/another"], ["remote", "/remote/repo"],
    ]);
  });
});
