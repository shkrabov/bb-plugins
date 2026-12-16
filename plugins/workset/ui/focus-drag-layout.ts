export type FocusDragRow = { id: string; top: number; height: number };

export function focusDropBefore(rows: readonly FocusDragRow[], movingId: string, y: number): string | null {
  return rows.find(row => row.id !== movingId && y < row.top + row.height / 2)?.id ?? null;
}

/** Move the gap with translations only; the original rows keep their layout footprint. */
export function focusDragLayout(rows: readonly FocusDragRow[], movingId: string, beforeId: string | null) {
  const source = rows.findIndex(row => row.id === movingId);
  const insertion = beforeId === null ? rows.length : rows.findIndex(row => row.id === beforeId);
  if (source < 0 || insertion < 0 || insertion === source || insertion === source + 1) return undefined;
  const { height } = rows[source]!;
  const shifts = new Map<string, number>();
  const down = insertion > source;
  const affected = down ? rows.slice(source + 1, insertion) : rows.slice(insertion, source);
  for (const row of affected) shifts.set(row.id, down ? -height : height);
  const top = down ? rows[insertion - 1]!.top + rows[insertion - 1]!.height - height : rows[insertion]!.top;
  return { top, height, shifts };
}
