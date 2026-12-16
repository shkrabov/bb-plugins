import { useEffect, useLayoutEffect, useRef, useState } from "react";

export const ROW_TRANSITION_MS = 200;

export type PresenceRow<T> = { item: T; entering: boolean; exiting: boolean };

/** Keep removed rows in their previous slot until their exit transition ends. */
export function useRowPresence<T extends { id: string }>(items: readonly T[], enabled: boolean): PresenceRow<T>[] {
  const previous = useRef<readonly PresenceRow<T>[]>([]);
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const [expired, setExpired] = useState<ReadonlySet<string>>(() => new Set());
  // Reordering can reinsert the same DOM node. Do not give it an entrance again.
  const mounted = new Set(previous.current.map(({ item }) => item.id));
  const rows: PresenceRow<T>[] = items.map((item) => ({ item, entering: !mounted.has(item.id), exiting: false }));
  const current = new Set(items.map(({ id }) => id));
  const removed: PresenceRow<T>[] = [];
  if (enabled) {
    // Walk backwards so consecutive exits can anchor to each other.
    let before: string | undefined;
    for (let i = previous.current.length - 1; i >= 0; i--) {
      const { item } = previous.current[i]!;
      if (current.has(item.id)) {
        before = item.id;
      } else if (!expired.has(item.id)) {
        const row = { item, entering: false, exiting: true };
        const index = before === undefined ? rows.length : rows.findIndex((entry) => entry.item.id === before);
        rows.splice(index, 0, row);
        removed.push(row);
        before = item.id;
      }
    }
  }

  useLayoutEffect(() => {
    previous.current = rows;
    for (const id of current) {
      const timer = timers.current.get(id);
      if (timer !== undefined) clearTimeout(timer);
      timers.current.delete(id);
    }
    if (expired.size > 0) setExpired(new Set());
    const delay = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : ROW_TRANSITION_MS;
    for (const { item } of removed) {
      if (timers.current.has(item.id)) continue;
      timers.current.set(item.id, setTimeout(() => {
        timers.current.delete(item.id);
        setExpired((ids) => new Set([...ids, item.id]));
      }, delay));
    }
  });

  useEffect(() => {
    const pending = timers.current;
    return () => { for (const timer of pending.values()) clearTimeout(timer); pending.clear(); };
  }, []);

  return rows;
}
