import { buildThreadForest, type ThreadTreeEntry } from "./thread-tree.ts";

// Native Pin and Unpin both write updatedAt; attention time is independent of pin state.
type HistoryThread = ThreadTreeEntry & { latestAttentionAt: number; isHidden: boolean; isArchived: boolean };

export const historyQueries = {
  all: { experimental_lifecycles: ["active", "archived"] },
  active: { experimental_lifecycles: ["active"] },
  archived: { experimental_lifecycles: ["archived"] },
} as const;
export type HistoryFilter = keyof typeof historyQueries;

export function historyRoots<T extends HistoryThread>(threads: readonly T[], hiddenProjects: ReadonlySet<string>, filter: HistoryFilter = "all") {
  // Filter before building the forest so a missing parent promotes its visible children.
  const visible = threads.filter(thread => !thread.isHidden && !hiddenProjects.has(thread.projectId)
    && (filter === "all" || thread.isArchived === (filter === "archived")));
  visible.sort((a, b) => b.latestAttentionAt - a.latestAttentionAt || a.id.localeCompare(b.id));
  return buildThreadForest(visible, { separate: () => false, crossProject: true });
}

export function historyDay(timestamp: number) {
  return new Date(timestamp).toDateString();
}

const dateLabel = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

export function historyDayLabel(timestamp: number, now: number) {
  if (historyDay(timestamp) === historyDay(now)) return "Today";
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  if (historyDay(timestamp) === historyDay(yesterday.getTime())) return "Yesterday";
  return dateLabel.format(timestamp);
}
