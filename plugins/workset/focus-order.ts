export interface FocusEntry {
  id: string;
  projectId: string;
  createdAt: number;
  updatedAt: number;
  latestAttentionAt?: number;
  isPinned: boolean;
}

export type FocusSort = "project" | "activity" | "custom";

export function inFocusQueue(thread: FocusEntry, preferences: {
  focusSince: number | null;
  focusAdded: readonly string[];
  focusRemoved: readonly string[];
  focusPinsMigrated?: boolean;
  autoAddPauses?: readonly { start: number; end: number | null }[];
}, personal: boolean): boolean {
  if (preferences.focusRemoved.includes(thread.id)) return false;
  return preferences.focusAdded.includes(thread.id) ||
    (preferences.focusSince !== null && thread.createdAt >= preferences.focusSince &&
      !preferences.autoAddPauses?.some(({ start, end }) =>
        thread.createdAt >= start && (end === null || thread.createdAt < end))) ||
    (!preferences.focusPinsMigrated && thread.isPinned && (preferences.focusSince === null || thread.createdAt < preferences.focusSince)) || personal;
}

export function pinBringsIntoFocus(thread: Pick<FocusEntry, "id" | "isPinned"> & { pinnedAt: number | null }, preferences: {
  focusRemoved: readonly string[];
  focusRemovedAt: Readonly<Record<string, number>>;
}): boolean {
  if (!thread.isPinned) return false;
  if (!preferences.focusRemoved.includes(thread.id)) return true;
  return thread.pinnedAt !== null && thread.pinnedAt > (preferences.focusRemovedAt[thread.id] ?? Infinity);
}

/** New arrivals are prepended without reshuffling the saved list on activity. */
export function applyFocusOrder<T extends FocusEntry>(entries: readonly T[], order: readonly string[]): T[] {
  const rank = new Map(order.map((id, index) => [id, index]));
  return [...entries].sort((a, b) => (rank.get(a.id) ?? -1) - (rank.get(b.id) ?? -1) ||
    b.createdAt - a.createdAt || a.id.localeCompare(b.id));
}

export function sortFocus<T extends FocusEntry>(entries: readonly T[], by: FocusSort, projectOrder: readonly string[] = []): T[] {
  if (by === "custom") return [...entries];
  const rank = new Map(projectOrder.map((id, index) => [id, index]));
  return [...entries].sort((a, b) => {
    if (by === "project" && a.projectId !== b.projectId) {
      return (rank.get(a.projectId) ?? Infinity) - (rank.get(b.projectId) ?? Infinity)
        || a.projectId.localeCompare(b.projectId);
    }
    // Pin/unpin changes updatedAt but is not conversation activity.
    return (b.latestAttentionAt ?? b.updatedAt) - (a.latestAttentionAt ?? a.updatedAt)
      || b.createdAt - a.createdAt || a.id.localeCompare(b.id);
  });
}

export function moveFocus<T extends FocusEntry>(entries: readonly T[], id: string, before: string | null): T[] {
  if (id === before) return [...entries];
  const entry = entries.find((item) => item.id === id);
  if (!entry) return [...entries];
  const remaining = entries.filter((item) => item.id !== id);
  const index = before === null ? remaining.length : remaining.findIndex((item) => item.id === before);
  if (index < 0) return [...entries];
  remaining.splice(index, 0, entry);
  return remaining;
}

export function focusAge(timestamp: number, now: number): string {
  const seconds = Math.max(0, Math.floor((now - timestamp) / 1000));
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h`;
  return `${Math.floor(seconds / 86400)}d`;
}
