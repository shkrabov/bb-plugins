import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";

const hiddenGroupsSchema = z.array(z.string());
const listResult = z.object({ preferences: z.object({ hiddenGroups: hiddenGroupsSchema }) });
const writeResult = z.object({ key: z.literal("hiddenGroups"), value: hiddenGroupsSchema });
const projectPrefix = "project:";

export interface ProjectMove {
  projectId: string;
  previousProjectId: string | null;
  nextProjectId: string | null;
}

/** Native reorder uses adjacent peers from the complete unfiltered BB list. */
export function planProjectOrder(current: readonly string[], desired: readonly string[]): ProjectMove[] {
  const order = [...current];
  const moves: ProjectMove[] = [];
  for (const [index, id] of desired.entries()) {
    if (order[index] === id) continue;
    const oldIndex = order.indexOf(id);
    if (oldIndex < 0) throw new Error("Project list changed. Refresh before moving projects.");
    order.splice(oldIndex, 1);
    moves.push({ projectId: id, previousProjectId: order[index - 1] ?? null, nextProjectId: order[index] ?? null });
    order.splice(index, 0, id);
  }
  return moves;
}

export function hiddenProjectIds(groups: readonly string[], knownIds: ReadonlySet<string>): string[] {
  return [...new Set(groups.filter((key) => key.startsWith(projectPrefix))
    .map((key) => key.slice(projectPrefix.length)).filter((id) => knownIds.has(id)))];
}

export function withProjectVisibility(groups: readonly string[], projectId: string, hidden: boolean): string[] {
  const key = `${projectPrefix}${projectId}`;
  return hidden ? [...new Set([...groups, key])] : groups.filter((entry) => entry !== key);
}

export function createNativeSidebar(sdk: BbPluginApi["sdk"]) {
  return {
    async readHiddenGroups(): Promise<string[]> {
      const result = await sdk.plugins.callRpc({ pluginId: "thread-list", method: "listPreferences", input: null, outputSchema: listResult });
      return result.preferences.hiddenGroups;
    },
    async writeHiddenGroups(groups: string[]): Promise<string[]> {
      const result = await sdk.plugins.callRpc({ pluginId: "thread-list", method: "setPreference", input: { key: "hiddenGroups", value: groups, origin: "workset" }, outputSchema: writeResult });
      return result.value;
    },
    async applyProjectOrder(current: readonly string[], desired: readonly string[]): Promise<void> {
      for (const move of planProjectOrder(current, desired)) await sdk.projects.reorder(move);
    },
  };
}
