import { useCallback, useEffect, useRef, useState } from "react";
import { useRealtime, useRealtimeConnectionState, useRpc, useSdk } from "@get-bb/plugin-sdk/app";
import {
  PROJECT_VISIBILITY_CHANNEL,
  projectVisibilityResultSchema,
  projectVisibilityStateSchema,
  type ProjectVisibilityResult,
  type ProjectVisibilityState,
} from "./sidebar-preferences";
import { sidebarRpcContract } from "./sidebar-rpc";

export interface ProjectVisibilityController {
  error: string | null;
  loading: boolean;
  pending: boolean;
  state: ProjectVisibilityState | null;
  createSection(name: string): Promise<boolean>;
  renameSection(id: string, name: string): Promise<boolean>;
  deleteSection(id: string): Promise<boolean>;
  reorderSection(id: string, beforeId: string | null): Promise<boolean>;
  assignSection(projectId: string, sectionId: string | null, beforeProjectId: string | null, displayedOrder?: string[], restoreHidden?: true): Promise<boolean>;
  setProjectSortMode(mode: ProjectVisibilityState["projectSortMode"]): Promise<void>;
  addProjectFolder(hostId: string, path: string, sectionId: string | null): Promise<boolean>;
  setFocusPreference(key: "autoAddThreads" | "returnResumedThreads", enabled: boolean): Promise<void>;
  migratePersonalFocus(ids: string[]): Promise<boolean>;
  rememberFocusPins(pins: { id: string; pinnedAt: number | null }[]): Promise<boolean>;
  setFocusOrder(ids: string[]): Promise<boolean>;
  setFocusPinnedOrder(ids: string[]): Promise<boolean>;
  pinFocusThread(threadId: string, ids: string[]): Promise<boolean>;
  unpinFocusThread(threadId: string, ids?: string[]): Promise<boolean>;
  setFocusSortMode(mode: ProjectVisibilityState["focusSortMode"]): Promise<void>;
  setFocusMembership(threadId: string, included: boolean, unpin?: boolean): Promise<void>;
  migrateFocusPins(ids: string[]): Promise<boolean>;
  hideProject(projectId: string): Promise<boolean>;
  pinProject(projectId: string): Promise<void>;
  showProject(projectId: string): Promise<void>;
  unpinProject(projectId: string): Promise<void>;
  moveProject(projectId: string, beforeProjectId: string | null): Promise<void>;
  movePinnedProject(projectId: string, beforeProjectId: string | null): Promise<void>;
  sortProjectsByName(): Promise<void>;
  selectManualOrder(): Promise<void>;
  setGrouping(grouping: ProjectVisibilityState["grouping"]): Promise<void>;
  setShowSearch(showSearch: boolean): Promise<void>;
  setShowPersonalThreads(showPersonalThreads: boolean): Promise<void>;
  setThreadIndicators(threadIndicators: ProjectVisibilityState["threadIndicators"]): Promise<void>;
  setProjectThreadLimit(projectThreadLimit: ProjectVisibilityState["projectThreadLimit"]): Promise<void>;
  setSectionActions(section: "projects" | "named" | "focus", mode: ProjectVisibilityState["projectsSectionActions"]): Promise<void>;
  collapseProject(projectId: string): Promise<void>;
  expandProject(projectId: string): Promise<void>;
  setProjectsCollapsed(projectIds: string[], collapsed: boolean): Promise<boolean>;
  syncProjects(): Promise<void>;
}

export function useProjectVisibility(): ProjectVisibilityController {
  const rpc = useRpc<typeof sidebarRpcContract>();
  const sdk = useSdk();
  const connectionState = useRealtimeConnectionState();
  const [state, setState] = useState<ProjectVisibilityState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [pendingCount, setPendingCount] = useState<number>(0);
  const requestSequence = useRef<number>(0);

  const acceptSnapshot = useCallback((snapshot: ProjectVisibilityState): void => {
    setState((current) => current === null || snapshot.revision > current.revision ? snapshot : current);
  }, []);

  /** RPC rejections become visible UI errors before the event promise resolves. */
  const submit = useCallback(async (request: () => Promise<ProjectVisibilityResult>): Promise<boolean> => {
    const sequence: number = ++requestSequence.current;
    setPendingCount((count) => count + 1);
    try {
      const result: ProjectVisibilityResult = await request();
      acceptSnapshot(projectVisibilityStateSchema.parse(result.snapshot));
      if (sequence === requestSequence.current) setError(null);
      return true;
    } catch (cause: unknown) {
      if (sequence === requestSequence.current) {
        const message: string = cause instanceof Error ? cause.message : "The preference request failed.";
        setError(`Workset could not confirm this action. ${message}`);
      }
      return false;
    } finally {
      setPendingCount((count) => count - 1);
    }
  }, [acceptSnapshot]);

  useEffect(() => {
    let mounted: boolean = true;
    setLoading(true);
    async function loadState(): Promise<void> {
      const sequence = requestSequence.current;
      try {
        const result: ProjectVisibilityResult = await rpc.call("getProjectVisibility", null);
        if (mounted) {
          acceptSnapshot(projectVisibilityStateSchema.parse(result.snapshot));
          if (sequence === requestSequence.current) setError(null);
        }
      } catch (cause: unknown) {
        if (mounted && sequence === requestSequence.current) setError(cause instanceof Error ? cause.message : "Could not load Workset preferences.");
      } finally {
        if (mounted) setLoading(false);
      }
    }
    void loadState();
    const refreshOnFocus = () => { void loadState(); };
    window.addEventListener("focus", refreshOnFocus);
    return () => {
      mounted = false;
      window.removeEventListener("focus", refreshOnFocus);
    };
  }, [connectionState, rpc, acceptSnapshot]);

  useRealtime(PROJECT_VISIBILITY_CHANNEL, (payload: unknown): void => {
    const signal = projectVisibilityResultSchema.safeParse(payload);
    if (!signal.success) {
      setError("Received an invalid Workset update. Reconnect or contact the maintainer.");
      return;
    }
    acceptSnapshot(signal.data.snapshot);
  });

  const submitVoid = async (request: () => Promise<ProjectVisibilityResult>): Promise<void> => { await submit(request); };
  return {
    error,
    loading,
    pending: pendingCount > 0,
    state,
    createSection: name => submit(() => rpc.call("createProjectSection", { name })),
    renameSection: (id, name) => submit(() => rpc.call("renameProjectSection", { id, name })),
    deleteSection: id => submit(() => rpc.call("deleteProjectSection", { id })),
    reorderSection: (id, beforeId) => submit(() => rpc.call("reorderProjectSection", { id, beforeId })),
    assignSection: (projectId, sectionId, beforeProjectId, displayedOrder, restoreHidden) => submit(() => rpc.call("assignProjectSection", {
      projectId,
      sectionId,
      beforeProjectId,
      ...(displayedOrder === undefined ? {} : { displayedOrder }),
      ...(restoreHidden ? { restoreHidden } : {}),
    })),
    setProjectSortMode: (mode) => submitVoid(() => rpc.call("setProjectSortMode", { mode })),
    addProjectFolder: (hostId, path, sectionId) => submit(() => rpc.call("addProjectFolder", { hostId, path, sectionId })),
    setFocusPreference: (key, enabled) => submitVoid(() => rpc.call("setFocusPreference", { key, enabled })),
    migratePersonalFocus: ids => submit(() => rpc.call("migratePersonalFocus", { ids })),
    rememberFocusPins: pins => submit(() => rpc.call("rememberFocusPins", { pins })),
    setFocusOrder: (ids) => submit(() => rpc.call("setFocusOrder", { ids })),
    setFocusPinnedOrder: (ids) => submit(() => rpc.call("setFocusPinnedOrder", { ids })),
    unpinFocusThread: (threadId, ids) => submit(async () => {
      await sdk.threads.unpin({ threadId });
      if (!ids) return rpc.call("getProjectVisibility", null);
      try {
        return await rpc.call("setFocusOrder", { ids });
      } catch {
        throw new Error("Thread unpinned, but its position could not be confirmed. Drag it within Focus to retry.");
      }
    }),
    pinFocusThread: (threadId, ids) => submit(async () => {
      await sdk.threads.pin({ threadId });
      try {
        return await rpc.call("setFocusPinnedOrder", { ids });
      } catch {
        throw new Error("Thread pinned, but its position could not be confirmed. Drag it within Pinned to retry.");
      }
    }),
    setFocusSortMode: (mode) => submitVoid(() => rpc.call("setFocusSortMode", { mode })),
    setFocusMembership: (threadId, included, unpin = false) => submitVoid(async () => {
      const result = await rpc.call("setFocusMembership", { threadId, included });
      acceptSnapshot(projectVisibilityStateSchema.parse(result.snapshot));
      if (!included && unpin) await sdk.threads.unpin({ threadId });
      return result;
    }),
    migrateFocusPins: ids => submit(() => rpc.call("migrateFocusPins", { ids })),
    hideProject: (projectId) => submit(() => rpc.call("hideProject", { projectId })),
    pinProject: (projectId) => submitVoid(() => rpc.call("pinProject", { projectId })),
    showProject: (projectId) => submitVoid(() => rpc.call("showProject", { projectId })),
    unpinProject: (projectId) => submitVoid(() => rpc.call("unpinProject", { projectId })),
    moveProject: (projectId, beforeProjectId) => submitVoid(() => rpc.call("moveProject", { projectId, beforeProjectId })),
    movePinnedProject: (projectId, beforeProjectId) => submitVoid(() => rpc.call("movePinnedProject", { projectId, beforeProjectId })),
    sortProjectsByName: () => submitVoid(() => rpc.call("sortProjectsByName", null)),
    selectManualOrder: () => submitVoid(() => rpc.call("selectManualOrder", null)),
    setGrouping: (grouping) => submitVoid(() => rpc.call("setGrouping", { grouping })),
    setShowSearch: (showSearch) => submitVoid(() => rpc.call("setShowSearch", { showSearch })),
    setShowPersonalThreads: (showPersonalThreads) => submitVoid(() => rpc.call("setShowPersonalThreads", { showPersonalThreads })),
    setThreadIndicators: (threadIndicators) => submitVoid(() => rpc.call("setThreadIndicators", { threadIndicators })),
    setProjectThreadLimit: (projectThreadLimit) => submitVoid(() => rpc.call("setProjectThreadLimit", { projectThreadLimit })),
    setSectionActions: (section, mode) => submitVoid(() => rpc.call("setSectionActions", { section, mode })),
    collapseProject: (projectId) => submitVoid(() => rpc.call("collapseProject", { projectId })),
    expandProject: (projectId) => submitVoid(() => rpc.call("expandProject", { projectId })),
    setProjectsCollapsed: (projectIds, collapsed) => submit(() => rpc.call("setProjectsCollapsed", { projectIds, collapsed })),
    syncProjects: () => submitVoid(() => rpc.call("syncProjects", null)),
  };
}
