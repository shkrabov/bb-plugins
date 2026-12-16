import { randomUUID } from "node:crypto";
import { posix, win32 } from "node:path";
import { cliCommand, defineCli, PluginCliError, type BbPluginApi, type PluginCliContext } from "@get-bb/plugin-sdk";
import {
  PROJECT_VISIBILITY_CHANNEL,
  PROJECT_VISIBILITY_KV_KEY,
  createInitialProjectVisibilityState,
  parseStoredPreferences,
  personalProjectName,
  projectVisibilityStateSchema,
  type ProjectVisibilityResult,
  type ProjectVisibilityState,
} from "./sidebar-preferences";
import { sidebarRpcContract } from "./sidebar-rpc";
import { createNativeSidebar, hiddenProjectIds, withProjectVisibility } from "./native-sidebar";
import { localPickerContract } from "./local-picker-contract";

class SidebarPreferencesError extends Error {
  override name: string = "SidebarPreferencesError";
}

class PreferencesAlreadySavedError extends SidebarPreferencesError {}

type ProjectListResult = Awaited<ReturnType<BbPluginApi["sdk"]["projects"]["list"]>>;

type PreferenceChange = (current: ProjectVisibilityState, projects: ProjectListResult) => ProjectVisibilityState | Promise<ProjectVisibilityState>;

function moveBefore(ids: readonly string[], projectId: string, beforeProjectId: string | null): string[] {
  if (!ids.includes(projectId) || (beforeProjectId !== null && !ids.includes(beforeProjectId))) {
    throw new SidebarPreferencesError("The move target is no longer in this section. Refresh and try again.");
  }
  if (projectId === beforeProjectId) return [...ids];
  const remaining: string[] = ids.filter((id) => id !== projectId);
  remaining.splice(beforeProjectId === null ? remaining.length : remaining.indexOf(beforeProjectId), 0, projectId);
  return remaining;
}

export default async function plugin(bb: BbPluginApi): Promise<void> {
  let mutationQueue: Promise<void> = Promise.resolve();
  const native = createNativeSidebar(bb.sdk);
  const ordinaryProjectIds = (projects: ProjectListResult): string[] => projects.filter((project) => project.kind !== "personal").map((project) => project.id);

  async function readState(): Promise<ProjectVisibilityState> {
    let stored: unknown;
    try {
      stored = await bb.storage.kv.get<unknown>(PROJECT_VISIBILITY_KV_KEY);
    } catch (cause: unknown) {
      bb.log.error(JSON.stringify({ event: "sidebar_preferences_read_failed", key: PROJECT_VISIBILITY_KV_KEY, cause: String(cause) }));
      throw new SidebarPreferencesError("Workset could not read your preferences. Reconnect and retry; your data has not been reset.");
    }
    if (stored === undefined) return createInitialProjectVisibilityState();
    try {
      return parseStoredPreferences(stored);
    } catch (cause: unknown) {
      bb.log.error(JSON.stringify({ event: "sidebar_preferences_invalid", key: PROJECT_VISIBILITY_KV_KEY, cause: String(cause) }));
      throw new SidebarPreferencesError("Saved Workset preferences are invalid. Ask the maintainer to repair the preference key; your data has not been reset.");
    }
  }

  async function commitState(current: ProjectVisibilityState, changed: ProjectVisibilityState): Promise<ProjectVisibilityState> {
    const snapshot: ProjectVisibilityState = projectVisibilityStateSchema.parse({ ...changed, pinnedProjectIds: changed.projectOrder.filter((id) => changed.pinnedProjectIds.includes(id)), revision: current.revision + 1 });
    try {
      await bb.storage.kv.set(PROJECT_VISIBILITY_KV_KEY, snapshot);
    } catch (cause: unknown) {
      bb.log.error(JSON.stringify({ event: "sidebar_preferences_write_failed", revision: snapshot.revision, cause: String(cause) }));
      throw new SidebarPreferencesError("Workset could not save your preferences. Retry the action; the change was not saved.");
    }
    try {
      bb.realtime.publish(PROJECT_VISIBILITY_CHANNEL, { snapshot });
    } catch (cause: unknown) {
      bb.log.error(JSON.stringify({ event: "sidebar_preferences_publish_failed", revision: snapshot.revision, cause: String(cause) }));
      throw new PreferencesAlreadySavedError("Preferences were saved, but could not reach other windows. Reconnect those windows to refresh them.");
    }
    return snapshot;
  }

  async function listProjects(): Promise<ProjectListResult> {
    try {
      return await bb.sdk.projects.list({ includePersonal: true });
    } catch (cause: unknown) {
      bb.log.error(JSON.stringify({ event: "sidebar_projects_list_failed", params: { includePersonal: true }, cause: String(cause) }));
      throw new SidebarPreferencesError("Workset could not load the current projects. Reconnect and retry the action.");
    }
  }

  async function synchronize(current: ProjectVisibilityState, projects: ProjectListResult): Promise<ProjectVisibilityState> {
    let order = projects.map((project) => project.id);
    const existing = new Set(order);
    let groups = await native.readHiddenGroups();
    if (!current.nativePreferencesMigrated) {
      // Merge visibility once, so an explicit Show in either sidebar is never re-hidden by migration.
      const merged = current.hiddenProjectIds.filter((id) => existing.has(id))
        .reduce((keys, id) => withProjectVisibility(keys, id, true), groups);
      if (merged.length !== groups.length) groups = await native.writeHiddenGroups(merged);
      if (current.sorting === "manual") {
        const nativeIds = ordinaryProjectIds(projects);
        const nativeSet = new Set(nativeIds);
        const desired = current.projectOrder.filter((id) => nativeSet.has(id));
        const seen = new Set(desired);
        desired.push(...nativeIds.filter((id) => !seen.has(id)));
        await native.applyProjectOrder(nativeIds, desired);
        order = (await listProjects()).map((project) => project.id);
      }
    }
    const hidden = hiddenProjectIds(groups, existing);
    const placed = new Set([...current.unassignedProjectOrder, ...current.projectSections.flatMap(section => section.projectIds)]);
    const newPersonalIds = projects.filter(project => project.kind === "personal" && !placed.has(project.id)).map(project => project.id);
    const snapshot: ProjectVisibilityState = {
      ...current,
      nativePreferencesMigrated: true,
      focusSince: current.focusSince ?? Date.now(),
      projectOrder: order,
      pinnedProjectIds: order.filter((id) => current.pinnedProjectIds.includes(id) && !hidden.includes(id)),
      hiddenProjectIds: hidden,
      projectSections: current.projectSections.map(section => ({ ...section, projectIds: section.projectIds.filter(id => existing.has(id)) })),
      unassignedProjectOrder: [...newPersonalIds, ...current.unassignedProjectOrder.filter(id => existing.has(id))],
      collapsedProjectIds: current.collapsedProjectIds.filter((id) => existing.has(id)),
    };
    if (JSON.stringify(snapshot) === JSON.stringify(current)) return current;
    return commitState(current, snapshot);
  }

  function enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = mutationQueue.then(operation);
    // The caller receives the rejection; the queue stays usable after a failed request.
    mutationQueue = result.then(() => undefined, () => undefined);
    return result;
  }

  function update(change: PreferenceChange, rollback?: (current: ProjectVisibilityState) => Promise<unknown>): Promise<ProjectVisibilityResult> {
    return enqueue(async () => {
      const projects = await listProjects();
      const current = await synchronize(await readState(), projects);
      const changed = await change(current, projects);
      try {
        return { snapshot: changed === current ? current : await commitState(current, changed) };
      } catch (error) {
        if (rollback && !(error instanceof PreferencesAlreadySavedError)) {
          try { await rollback(current); }
          catch { bb.log.error("Workset could not restore native visibility after a failed project drop."); }
        }
        throw error;
      }
    });
  }

  function getSynchronizedState(): Promise<ProjectVisibilityResult> {
    return enqueue(async () => ({ snapshot: await synchronize(await readState(), await listProjects()) }));
  }

  const focusObserverStartedAt = Date.now();
  bb.events.on("experimental_thread.events", ({ thread }) => {
    if (thread.archivedAt !== null || thread.visibility !== "visible") return;
    return enqueue(async () => {
      const current = await readState();
      if (!current.returnResumedThreads || !current.focusRemoved.includes(thread.id)) return;
      // Older preferences have no dismissal timestamp. Never replay requests predating this observer.
      const removedAt = Math.max(current.resumeAfter, current.focusRemovedAt[thread.id] ?? focusObserverStartedAt);
      let beforeSeq: string | undefined;
      for (;;) {
        const events = await bb.sdk.threads.events.list({
          threadId: thread.id, types: ["client/turn/requested"], order: "desc", limit: "50", beforeSeq,
        });
        for (const event of events) {
          if (event.createdAt <= removedAt) return;
          if (event.type !== "client/turn/requested" || event.data.source !== "tell") continue;
          const { initiator, senderThreadId, retryOfRequestId } = event.data;
          const userMessage = initiator === "user" && senderThreadId === null;
          const parentMessage = initiator === "agent" && thread.parentThreadId != null && senderThreadId === thread.parentThreadId;
          if (retryOfRequestId || (!userMessage && !parentMessage)) continue;
          const { [thread.id]: _removedAt, ...focusRemovedAt } = current.focusRemovedAt;
          await commitState(current, {
            ...current,
            // A child resumes in its branch, not as a separate Focus root.
            focusAdded: thread.parentThreadId == null ? [...new Set([...current.focusAdded, thread.id])] : current.focusAdded,
            focusRemoved: current.focusRemoved.filter(id => id !== thread.id),
            focusRemovedAt,
          });
          return;
        }
        if (events.length < 50) return;
        beforeSeq = String(events[events.length - 1]!.seq);
      }
    });
  });

  function validateProject(current: ProjectVisibilityState, projectId: string): void {
    if (!current.projectOrder.includes(projectId)) {
      throw new SidebarPreferencesError("This project no longer exists. Refresh the sidebar and try again.");
    }
  }

  async function setNativeVisibility(current: ProjectVisibilityState, projectId: string, hidden: boolean): Promise<ProjectVisibilityState> {
    validateProject(current, projectId);
    // Always re-read before changing one key; keep sections, machines and other projects intact.
    const groups = await native.readHiddenGroups();
    const desired = withProjectVisibility(groups, projectId, hidden);
    const result = JSON.stringify(groups) === JSON.stringify(desired) ? groups : await native.writeHiddenGroups(desired);
    const hiddenIds = hiddenProjectIds(result, new Set(current.projectOrder));
    return { ...current, hiddenProjectIds: hiddenIds, pinnedProjectIds: current.pinnedProjectIds.filter((id) => !hiddenIds.includes(id)) };
  }

  function pinProject(projectId: string): Promise<ProjectVisibilityResult> {
    return update(async (current) => {
      const shown = current.hiddenProjectIds.includes(projectId) ? await setNativeVisibility(current, projectId, false) : current;
      validateProject(shown, projectId);
      return { ...shown, pinnedProjectIds: [...new Set([...shown.pinnedProjectIds, projectId])] };
    });
  }

  function unpinProject(projectId: string): Promise<ProjectVisibilityResult> {
    return update((current) => {
      validateProject(current, projectId);
      return { ...current, pinnedProjectIds: current.pinnedProjectIds.filter((id) => id !== projectId) };
    });
  }

  async function commitNativeOrder(current: ProjectVisibilityState, projects: ProjectListResult, desired: string[], sorting: ProjectVisibilityState["sorting"]): Promise<ProjectVisibilityState> {
    const standard = new Set(ordinaryProjectIds(projects));
    await native.applyProjectOrder(current.projectOrder.filter((id) => standard.has(id)), desired.filter((id) => standard.has(id)));
    return { ...current, sorting, projectOrder: (await listProjects()).map((project) => project.id) };
  }

  function moveProject(projectId: string, beforeProjectId: string | null, pinned: boolean): Promise<ProjectVisibilityResult> {
    return update(async (current, projects) => {
      const standard = new Set(ordinaryProjectIds(projects));
      const tier = new Set(current.projectOrder.filter((id) => standard.has(id) &&
        !current.hiddenProjectIds.includes(id) && current.pinnedProjectIds.includes(id) === pinned));
      const moved = moveBefore(current.projectOrder.filter((id) => tier.has(id)), projectId, beforeProjectId);
      let index = 0;
      const desired = current.projectOrder.map((id) => tier.has(id) ? moved[index++]! : id);
      return commitNativeOrder(current, projects, desired, "manual");
    });
  }

  function sortProjectsByName(): Promise<ProjectVisibilityResult> {
    return update(async (current, projects) => {
      const names = new Map(projects.filter((project) => project.kind !== "personal").map((project) => [project.id, project.name]));
      const tier = new Set(current.projectOrder.filter((id) => names.has(id) && !current.hiddenProjectIds.includes(id) && !current.pinnedProjectIds.includes(id)));
      const sorted = current.projectOrder.filter((id) => tier.has(id));
      sorted.sort((left, right) => names.get(left)!.localeCompare(names.get(right)!, undefined, { sensitivity: "base" }) || left.localeCompare(right));
      let index = 0;
      return commitNativeOrder(current, projects, current.projectOrder.map((id) => tier.has(id) ? sorted[index++]! : id), "name");
    });
  }

  function requireSection(current: ProjectVisibilityState, id: string) {
    const section = current.projectSections.find(section => section.id === id);
    if (!section) throw new SidebarPreferencesError("This section no longer exists.");
    return section;
  }

  function resolveSection(current: ProjectVisibilityState, target: string) {
    const section = current.projectSections.find(section => section.id === target) ??
      current.projectSections.find(section => section.name.toLowerCase() === target.trim().toLowerCase());
    if (!section) throw new PluginCliError("Section not found.", { code: "section_not_found", hint: "Run bb workset section list --json." });
    return section;
  }
  function requireUniqueName(current: ProjectVisibilityState, name: string, id?: string) {
    if (current.projectSections.some(section => section.id !== id && section.name.toLowerCase() === name.toLowerCase())) {
      throw new SidebarPreferencesError("A section with that name already exists.");
    }
  }

  function assignSection(current: ProjectVisibilityState, projectId: string, sectionId: string | null, beforeProjectId: string | null): ProjectVisibilityState {
    if (sectionId !== null) requireSection(current, sectionId);
    if (projectId === beforeProjectId) return current;
    const projectSections = current.projectSections.map(section => ({ ...section, projectIds: section.projectIds.filter(id => id !== projectId) }));
    const assigned = new Set(projectSections.flatMap(section => section.projectIds));
    const unassignedProjectOrder = [...new Set([...current.unassignedProjectOrder, ...current.projectOrder])].filter(id => id !== projectId && !assigned.has(id));
    const target = sectionId === null ? unassignedProjectOrder : projectSections.find(section => section.id === sectionId)!.projectIds;
    if (beforeProjectId !== null && !target.includes(beforeProjectId)) throw new SidebarPreferencesError("The drop target no longer belongs to this section.");
    target.splice(beforeProjectId === null ? target.length : target.indexOf(beforeProjectId), 0, projectId);
    return { ...current, projectSections, unassignedProjectOrder };
  }
  bb.rpc.register(sidebarRpcContract, {
    getProjectVisibility: () => getSynchronizedState(),
    setFocusPreference: ({ key, enabled }) => update(current => {
      if (current[key] === enabled) return current;
      const now = Date.now();
      if (key === "returnResumedThreads") {
        // Events can be delivered again after a restart or on unrelated thread activity.
        return { ...current, returnResumedThreads: enabled, resumeAfter: enabled ? now : current.resumeAfter };
      }
      const autoAddPauses = enabled
        ? current.autoAddPauses.map(pause => pause.end === null ? { ...pause, end: now } : pause)
        : [...current.autoAddPauses, { start: now, end: null }];
      return { ...current, autoAddThreads: enabled, autoAddPauses };
    }),
    migratePersonalFocus: ({ ids }) => update(current => {
      if (!current.showPersonalThreads || current.personalFocusMigrated) return current;
      const removed = new Set(current.focusRemoved);
      return {
        ...current, showPersonalThreads: false, personalFocusMigrated: true,
        focusAdded: [...new Set([...current.focusAdded, ...ids.filter(id => !removed.has(id))])],
      };
    }),
    rememberFocusPins: ({ pins }) => update(current => {
      const added = new Set(current.focusAdded);
      const removed = new Set(current.focusRemoved);
      const focusRemovedAt = { ...current.focusRemovedAt };
      for (const { id, pinnedAt } of pins) {
        if (removed.has(id)) {
          const dismissedAt = focusRemovedAt[id];
          if (pinnedAt === null || typeof dismissedAt !== "number" || pinnedAt <= dismissedAt) continue;
          removed.delete(id);
          delete focusRemovedAt[id];
        }
        added.add(id);
      }
      if (added.size === current.focusAdded.length && removed.size === current.focusRemoved.length) return current;
      return { ...current, focusAdded: [...added], focusRemoved: [...removed], focusRemovedAt };
    }),
    migrateFocusPins: ({ ids }) => update(current => {
      if (current.focusPinsMigrated) return current;
      const removed = new Set(current.focusRemoved);
      return { ...current, focusPinsMigrated: true, focusAdded: [...new Set([...current.focusAdded, ...ids.filter(id => !removed.has(id))])] };
    }),
    setFocusPinnedOrder: ({ ids }) => update(current => ({
      ...current,
      focusPinnedOrder: ids,
    })),
    setFocusOrder: ({ ids }) => update((current) => {
      const moving = new Set(ids);
      const excluded = new Set(current.focusRemoved);
      return { ...current, focusSortMode: "custom", focusOrder: [...ids.filter((id) => !excluded.has(id)), ...current.focusOrder.filter((id) => !moving.has(id))] };
    }),
    setFocusSortMode: ({ mode }) => update((current) => ({ ...current, focusSortMode: mode })),
    setFocusMembership: ({ threadId, included }) => {
      const changedAt = Date.now();
      return update((current) => {
        const { [threadId]: _previous, ...focusRemovedAt } = current.focusRemovedAt;
        return {
          ...current,
          focusAdded: [...current.focusAdded.filter((id) => id !== threadId), ...(included ? [threadId] : [])],
          focusRemoved: [...current.focusRemoved.filter((id) => id !== threadId), ...(included ? [] : [threadId])],
          focusRemovedAt: included ? focusRemovedAt : { ...focusRemovedAt, [threadId]: changedAt },
          focusOrder: current.focusOrder.filter((id) => id !== threadId),
          focusPinnedOrder: included ? current.focusPinnedOrder : current.focusPinnedOrder.filter(id => id !== threadId),
        };
      });
    },
    syncProjects: () => getSynchronizedState(),
    pickLocalFolder: async ({ hostId }) => {
      const host = await bb.sdk.hosts.get({ hostId });
      if (host.status !== "connected") throw new SidebarPreferencesError("The desktop machine is not connected.");
      return bb.hosts.experimental_client({ contract: localPickerContract }).call("pickFolder", null, { hostId, timeoutMs: 120_000 });
    },
    addProjectFolder: ({ hostId, path, sectionId }) => enqueue(async () => {
      const paths = /^[A-Za-z]:[\\/]|^\\\\/.test(path) ? win32 : posix;
      const name = paths.basename(path);
      if (!paths.isAbsolute(path) || !name || name === "." || name === "..") {
        throw new SidebarPreferencesError("Choose a project folder with a name.");
      }
      const projects = await listProjects();
      const current = await synchronize(await readState(), projects);
      if (sectionId !== null) requireSection(current, sectionId);
      const normalize = (value: string) => {
        const normalized = paths.normalize(value).replace(paths === win32 ? /[\\/]+$/ : /\/+$/, "");
        return paths === win32 ? normalized.toLowerCase() : normalized;
      };
      if (projects.some(project => project.sources?.some(source => source.hostId === hostId && normalize(source.path) === normalize(path)))) {
        throw new SidebarPreferencesError("This folder is already a bb project. Move the existing project if you want it in another section.");
      }
      const created = await bb.sdk.projects.create({ name, source: { type: "local_path", hostId, path } });
      if (current.projectOrder.includes(created.id)) {
        throw new SidebarPreferencesError("This folder is already a bb project. Its section was not changed.");
      }
      const next = { ...current, projectOrder: [...current.projectOrder, created.id] };
      try {
        return { createdProjectId: created.id, snapshot: await commitState(current, sectionId === null ? next : assignSection(next, created.id, sectionId, null)) };
      } catch {
        throw new SidebarPreferencesError(`Project ${created.name} was created, but its section could not be confirmed. Check Projects before retrying.`);
      }
    }),
    createProjectSection: ({ name }) => update(current => createSection(current, name)),
    renameProjectSection: ({ id, name }) => update(current => {
      requireSection(current, id);
      requireUniqueName(current, name, id);
      return { ...current, projectSections: current.projectSections.map(section => section.id === id ? { ...section, name } : section) };
    }),
    deleteProjectSection: ({ id }) => update(current => deleteSection(current, id)),
    reorderProjectSection: ({ id, beforeId }) => update(current => {
      const sections = new Map(current.projectSections.map(section => [section.id, section]));
      return { ...current, projectSections: moveBefore([...sections.keys()], id, beforeId).map(id => sections.get(id)!) };
    }),
    assignProjectSection: ({ projectId, sectionId, beforeProjectId, displayedOrder, restoreHidden }) => update((current) => {
      validateProject(current, projectId);
      const assign = (ordered: ProjectVisibilityState) => {
        const assigned = assignSection(ordered, projectId, sectionId, beforeProjectId);
        return restoreHidden && current.hiddenProjectIds.includes(projectId) ? setNativeVisibility(assigned, projectId, false) : assigned;
      };
      if (current.projectSortMode !== "activity" || !displayedOrder) return assign(current);
      // Freeze the visible order without changing section membership or moving hidden projects.
      const rank = new Map(displayedOrder.map((id, index) => [id, index]));
      const freeze = (ids: string[]) => {
        const visible = ids.filter(id => rank.has(id)).sort((a, b) => rank.get(a)! - rank.get(b)!);
        let index = 0;
        return ids.map(id => rank.has(id) ? visible[index++]! : id);
      };
      const assigned = new Set(current.projectSections.flatMap(section => section.projectIds));
      const unassigned = [...new Set([...current.unassignedProjectOrder, ...current.projectOrder])].filter(id => !assigned.has(id));
      return assign({
        ...current,
        projectSortMode: "custom",
        unassignedProjectOrder: freeze(unassigned),
        projectSections: current.projectSections.map(section => ({ ...section, projectIds: freeze(section.projectIds) })),
      });
    }, restoreHidden ? async current => {
      if (current.hiddenProjectIds.includes(projectId)) await setNativeVisibility(current, projectId, true);
    } : undefined),
    setProjectSortMode: ({ mode }) => update((current) => ({ ...current, projectSortMode: mode })),
    pinProject: ({ projectId }) => pinProject(projectId),
    unpinProject: ({ projectId }) => unpinProject(projectId),
    hideProject: ({ projectId }) => update((current) => setNativeVisibility(current, projectId, true)),
    showProject: ({ projectId }) => update((current) => setNativeVisibility(current, projectId, false)),
    moveProject: ({ projectId, beforeProjectId }) => moveProject(projectId, beforeProjectId, false),
    movePinnedProject: ({ projectId, beforeProjectId }) => moveProject(projectId, beforeProjectId, true),
    sortProjectsByName: () => sortProjectsByName(),
    selectManualOrder: () => update((current) => ({ ...current, sorting: "manual" })),
    setGrouping: ({ grouping }) => update((current) => ({ ...current, grouping })),
    setShowSearch: ({ showSearch }) => update((current) => ({ ...current, showSearch })),
    setShowPersonalThreads: ({ showPersonalThreads }) => update((current) => ({ ...current, showPersonalThreads })),
    setThreadIndicators: ({ threadIndicators }) => update((current) => ({ ...current, threadIndicators })),
    setProjectThreadLimit: ({ projectThreadLimit }) => update((current) => ({
      ...current,
      projectThreadLimit,
      lastCustomProjectThreadLimit: typeof projectThreadLimit === "number"
        ? projectThreadLimit
        : typeof current.projectThreadLimit === "number" ? current.projectThreadLimit : current.lastCustomProjectThreadLimit,
    })),
    setSectionActions: ({ section, mode }) => update((current) => ({
      ...current,
      [{ projects: "projectsSectionActions", named: "namedSectionActions", focus: "focusSectionActions" }[section]]: mode,
    })),
    collapseProject: ({ projectId }) => update((current) => {
      validateProject(current, projectId);
      return { ...current, collapsedProjectIds: current.collapsedProjectIds.includes(projectId) ? current.collapsedProjectIds : [...current.collapsedProjectIds, projectId] };
    }),
    expandProject: ({ projectId }) => update((current) => ({ ...current, collapsedProjectIds: current.collapsedProjectIds.filter((id) => id !== projectId) })),
    setProjectsCollapsed: ({ projectIds, collapsed }) => update(current => {
      const ids = new Set(projectIds);
      for (const id of ids) validateProject(current, id);
      const next = new Set(current.collapsedProjectIds);
      for (const id of ids) {
        if (collapsed) next.add(id);
        else next.delete(id);
      }
      if (next.size === current.collapsedProjectIds.length && current.collapsedProjectIds.every(id => next.has(id))) return current;
      return { ...current, collapsedProjectIds: [...next] };
    }),
  });

  function deleteSection(current: ProjectVisibilityState, id: string): ProjectVisibilityState {
    const section = requireSection(current, id);
    return {
      ...current,
      projectSections: current.projectSections.filter(section => section.id !== id),
      unassignedProjectOrder: [...new Set([...current.unassignedProjectOrder, ...section.projectIds])],
    };
  }
  function createSection(current: ProjectVisibilityState, name: string) {
    requireUniqueName(current, name);
    return { ...current, projectSections: [{ id: randomUUID(), name, projectIds: [] }, ...current.projectSections] };
  }

  function resolveProject(projects: ProjectListResult, query: string) {
    const byId = projects.find(project => project.id === query);
    if (byId) return byId;
    const matches = projects.filter(project => (project.kind === "personal" ? personalProjectName : project.name) === query);
    if (matches.length === 1) return matches[0]!;
    if (matches.length > 1) throw new PluginCliError(`Project name ${JSON.stringify(query)} is ambiguous.`, {
      code: "project_ambiguous", hint: `Use a project ID: ${matches.map(project => project.id).join(", ")}.`,
    });
    throw new PluginCliError(`Project ${JSON.stringify(query)} not found.`, {
      code: "project_not_found", hint: "Run bb project list --json.",
    });
  }

  async function resolveProjectSource(root: string, machine: string | undefined, ctx: PluginCliContext) {
    const absoluteWindows = (path: string) => /^(?:[A-Za-z]:[\\/]|\\\\[^\\]+\\[^\\]+)/.test(path);
    const absolute = posix.isAbsolute(root) || absoluteWindows(root);
    let hostId: string | undefined;
    if (machine !== undefined) {
      const hosts = await bb.sdk.hosts.list({ signal: ctx.signal });
      const byId = hosts.find(host => host.id === machine);
      const names = byId ? [byId] : hosts.filter(host => host.name === machine);
      if (names.length !== 1) throw new PluginCliError(names.length ? `Machine name ${JSON.stringify(machine)} is ambiguous.` : `Machine ${JSON.stringify(machine)} not found.`, {
        code: names.length ? "machine_ambiguous" : "machine_not_found", hint: "Use a machine ID from bb machine list.",
      });
      hostId = names[0]!.id;
    }

    let threadHostId: string | null | undefined;
    if ((!hostId || !absolute) && ctx.threadId) {
      const thread = await bb.sdk.threads.get({ threadId: ctx.threadId, signal: ctx.signal });
      if (thread.environmentId) {
        const environment = await bb.sdk.environments.get({ environmentId: thread.environmentId, signal: ctx.signal });
        threadHostId = environment.hostId;
      }
    }
    hostId ??= threadHostId ?? undefined;
    if (!hostId) throw new PluginCliError("Cannot determine the machine from the current thread.", {
      code: "machine_required", hint: "Pass --machine with an ID or exact unique name from bb machine list.",
    });
    if (absolute) return { type: "local_path" as const, hostId, path: root };
    const cwd = ctx.cwd;
    if (!cwd || hostId !== threadHostId || (!posix.isAbsolute(cwd) && !absoluteWindows(cwd)) || /^[A-Za-z]:|^\\/.test(root)) {
      throw new PluginCliError("Relative --root requires a working directory on the selected machine.", {
        code: "invalid_root", hint: "Pass an absolute path on that machine, or use --root . from a thread running there.",
      });
    }
    return { type: "local_path" as const, hostId, path: (absoluteWindows(cwd) ? win32 : posix).resolve(cwd, root) };
  }
  const jsonOption = { type: "boolean", description: "Emit JSON" } as const;
  function visibilityCommand(hidden: boolean) {
    return cliCommand({
      summary: hidden ? "Hide a bb project without changing its sidebar section." : "Restore a hidden bb project to its section, or to Projects if the section is gone.",
      positionals: [{ name: "project", description: "Project ID or exact unique name", required: true }],
      options: { json: jsonOption },
      async run({ options, positionals }) {
        let projectId = "";
        const { snapshot } = await update((current, projects) => {
          projectId = resolveProject(projects, positionals.project).id;
          return current.hiddenProjectIds.includes(projectId) === hidden ? current : setNativeVisibility(current, projectId, hidden);
        });
        const sectionId = snapshot.projectSections.find(section => section.projectIds.includes(projectId))?.id ?? null;
        return { exitCode: 0, stdout: options.json ? JSON.stringify({ projectId, sectionId, hidden }) : `${hidden ? "Hidden" : "Visible"}: ${projectId}.` };
      },
    });
  }
  if (bb.cli) bb.cli.register(defineCli({
    name: "workset",
    summary: "Manage project sections and visibility in Workset. To delete a project and all its threads, use bb project delete <id>; section delete keeps projects and threads.",
    commands: {
      "section list": cliCommand({
        summary: "List named project sections and their members. Hidden projects are marked in text output.",
        options: { json: { ...jsonOption, description: "Emit JSON: sections[].projectIds lists membership (including hidden projects); projects[].hidden gives visibility and sectionId=null means Projects" } },
        async run({ options }) {
          return enqueue(async () => {
            const projects = await listProjects();
            const snapshot = await synchronize(await readState(), projects);
            const names = new Map(projects.map(project => [project.id, project.name]));
            const hidden = new Set(snapshot.hiddenProjectIds);
            const lines = snapshot.projectSections.flatMap(section => [
              `${section.name} (${section.id})`,
              ...section.projectIds.map(id => `  ${names.get(id) ?? id}${hidden.has(id) ? " (hidden)" : ""}`),
            ]);
            if (!options.json) return { exitCode: 0, stdout: lines.join("\n") || "No named sections." };
            const membership = new Map(snapshot.projectSections.flatMap(section => section.projectIds.map(id => [id, section.id] as const)));
            const members = projects.map(({ id, name, kind }) => ({
              id, name: kind === "personal" ? personalProjectName : name, sectionId: membership.get(id) ?? null, hidden: hidden.has(id),
            }));
            return { exitCode: 0, stdout: JSON.stringify({ sections: snapshot.projectSections, projects: members }) };
          });
        },
      }),
      "section create": cliCommand({
        summary: "Create a named sidebar section immediately below Projects.",
        positionals: [{ name: "name", description: "Section name", required: true }],
        options: { json: jsonOption },
        async run({ options, positionals }) {
          const name = positionals.name.trim();
          if (!name || name.length > 80) throw new PluginCliError("Section name must be 1–80 characters.", { code: "invalid_section_name" });
          const { snapshot } = await update(current => {
            const existing = current.projectSections.find(section => section.name.toLowerCase() === name.toLowerCase());
            if (existing) throw new PluginCliError("A section with that name already exists.", { code: "section_already_exists", hint: `Use existing section ${existing.id}.` });
            return createSection(current, name);
          });
          const { id } = snapshot.projectSections[0]!;
          return { exitCode: 0, stdout: options.json ? JSON.stringify({ id, name }) : `Created ${name} (${id}).` };
        },
      }),
      "section delete": cliCommand({
        summary: "Delete only a named sidebar section. Projects and threads are kept; hidden projects stay hidden.",
        positionals: [{ name: "section", description: "Section name or ID", required: true }],
        options: {
          yes: { type: "boolean", description: "Confirm deletion of the section" },
          json: jsonOption,
        },
        async run({ options, positionals }) {
          return enqueue(async () => {
            const current = await synchronize(await readState(), await listProjects());
            const { id, name, projectIds } = resolveSection(current, positionals.section);
            if (!options.yes) throw new PluginCliError(`Deleting ${JSON.stringify(name)} moves its projects to Projects without deleting them or changing visibility.`, {
              code: "confirmation_required",
              hint: `To confirm, run bb workset section delete ${id} --yes.`,
            });
            await commitState(current, deleteSection(current, id));
            return { exitCode: 0, stdout: options.json ? JSON.stringify({ id, name, projectIds }) : `Deleted section ${name}. Projects and threads were kept.` };
          });
        },
      }),
      "hide-project": visibilityCommand(true),
      "unhide-project": visibilityCommand(false),
      "create-project": cliCommand({
        summary: "Create a new bb project directly in a section. From a thread on the target machine, omit --machine. Example: bb workset create-project --name Acme --root . --section Work --json",
        options: {
          name: { type: "string", required: true, description: "New project name" },
          root: { type: "string", required: true, description: "Path on the selected machine; use . or a relative path from a thread on that machine" },
          machine: { type: "string", description: "Override the current thread's machine, or supply one if it cannot be inferred; use an ID or exact unique name from bb machine list --json" },
          section: { type: "string", required: true, description: "Existing section name or ID (see bb workset section list)" },
          json: { type: "boolean", description: "Emit JSON" },
        },
        async run({ options }, ctx) {
          return enqueue(async () => {
            const current = await synchronize(await readState(), await listProjects());
            const section = resolveSection(current, options.section);
            const source = await resolveProjectSource(options.root, options.machine, ctx);
            const created = await bb.sdk.projects.create({ name: options.name, source });
            try {
              const next = { ...current, projectOrder: [...new Set([...current.projectOrder, created.id])] };
              await commitState(current, assignSection(next, created.id, section.id, null));
            } catch {
              throw new PluginCliError(`Project ${created.id} was created, but section assignment could not be confirmed.`, {
                code: "project_created_section_unconfirmed",
                hint: `Do not create it again. Run bb workset move-project ${created.id} --section ${section.id}`,
              });
            }
            return { exitCode: 0, stdout: options.json ? JSON.stringify({ projectId: created.id, sectionId: section.id }) : `Created ${created.id} in ${section.name}.` };
          });
        },
      }),
      "move-project": cliCommand({
        summary: "Move one or more existing bb projects to a sidebar section without changing visibility.",
        positionals: [{ name: "projects", description: "Project IDs or exact unique names", required: true, variadic: true }],
        options: {
          section: { type: "string", required: true, description: "Section name or ID; use unassigned for Projects" },
          json: jsonOption,
        },
        async run({ options, positionals }) {
          let projectIds: string[] = [];
          let sectionId: string | null = null;
          let sectionName = "Projects";
          await update((current, projects) => {
            const section = options.section === "unassigned" ? null : resolveSection(current, options.section);
            sectionId = section?.id ?? null;
            sectionName = section?.name ?? "Projects";
            projectIds = [...new Set(positionals.projects.map(query => resolveProject(projects, query).id))];
            const membership = new Map(current.projectSections.flatMap(group => group.projectIds.map(id => [id, group.id] as const)));
            return projectIds.reduce((next, id) => (membership.get(id) ?? null) === sectionId ? next : assignSection(next, id, sectionId, null), current);
          });
          const result = positionals.projects.length === 1 ? { projectId: projectIds[0], sectionId } : { projectIds, sectionId };
          return { exitCode: 0, stdout: options.json ? JSON.stringify(result) : `Moved ${projectIds.join(", ")} to ${sectionName}.` };
        },
      }),
    },
  }));
  bb.log.info(JSON.stringify({ event: "workset_loaded", pluginId: bb.pluginId }));
  bb.onDispose(() => bb.log.info(JSON.stringify({ event: "workset_disposed", pluginId: bb.pluginId })));
}
