export type DragBox = { top: number; height: number; left: number; right: number };

/** Measure the layout, not its animated translations. The root is a positioned ancestor. */
export function dragBox(root: HTMLElement, element: HTMLElement): DragBox {
  let top = 0;
  for (let node: HTMLElement | null = element; node && node !== root; node = node.offsetParent as HTMLElement | null) top += node.offsetTop;
  const { left, right } = element.getBoundingClientRect();
  return { top, height: element.offsetHeight, left, right };
}

export function hitDragBox(box: DragBox, x: number, y: number): boolean {
  return x >= box.left && x <= box.right && y >= box.top && y < box.top + box.height;
}


/** The empty space below the last compact row is still the end of its bucket. */
export function hitProjectTail(last: DragBox, x: number, y: number): boolean {
  return x >= last.left && x <= last.right && y >= last.top + last.height;
}

/** During a restore, the space before Hidden's visible divider still belongs to the last regular bucket. */
export function hitRestoreGap(last: DragBox, divider: DragBox, x: number, y: number, dividerShift = 0): boolean {
  return x >= divider.left && x <= divider.right && y >= last.top + last.height
    && y <= divider.top + divider.height + dividerShift;
}

/** A regular bucket owns one continuous band, including the blank space after its rows. */
export function hitProjectBand(groups: readonly { header?: DragBox; divider?: DragBox }[], tailEnd: number, x: number, y: number): number | undefined {
  const visible = groups.flatMap(({ header, divider }, index) => header ? [{ header, divider, index }] : []);
  let start = visible[0]?.header.top;
  if (start === undefined) return undefined;
  for (const [i, { header, index }] of visible.entries()) {
    const next = visible[i + 1];
    const end = next?.divider ? next.divider.top + next.divider.height / 2 : next?.header.top ?? tailEnd;
    if (x >= header.left && x <= header.right && y >= start && y < end) return index;
    start = end;
  }
  return undefined;
}

export type CompactSlot = DragBox & { originalTop: number };

/** When a hidden project previews outside Hidden, use the bucket's projected position, not its old slot. */
export function hitHiddenBucket(items: ReadonlyMap<string, CompactSlot>, projectIds: readonly string[], movingId: string,
  x: number, y: number, shifts?: ReadonlyMap<string, number>): boolean {
  const keys = ["header:hidden", ...projectIds.filter(id => !shifts || id !== movingId).map(id => `project:${id}`)];
  return keys.some(key => {
    const box = items.get(key);
    return box !== undefined && hitDragBox({ ...box, top: box.top + (shifts?.get(key) ?? 0) }, x, y);
  });
}

/** Pack in DOM order. Measured boxes can overlap or cross while a section is expanding. */
export function compactDragSlots(items: ReadonlyMap<string, DragBox>, headerHeights: ReadonlyMap<string, number>, sourceKey: string, gap?: number) {
  const source = items.get(sourceKey);
  const compact = new Map<string, CompactSlot>();
  if (!source) return compact;
  const slots = Array.from(items);
  const heightFor = (key: string, box: DragBox) => headerHeights.get(key) ?? box.height;
  const gapAfter = (box: DragBox, next?: DragBox) => gap ?? (next ? Math.max(0, next.top - box.top - box.height) : 0);
  let top = slots[0]![1].top;
  for (const [index, [key, box]] of slots.entries()) {
    const height = heightFor(key, box);
    compact.set(key, { ...box, top, height, originalTop: box.top });
    top += height + gapAfter(box, slots[index + 1]?.[1]);
  }
  return compact;
}

/** Add preview-only rows below a collapsed header without changing any original layout positions. */
export function insertCompactRows(slots: ReadonlyMap<string, CompactSlot>, afterKey: string, rows: ReadonlyMap<string, DragBox>) {
  const header = slots.get(afterKey);
  if (!header || !rows.size) return new Map(slots);
  const result = new Map<string, CompactSlot>();
  let nextTop = header.top + header.height;
  let shift = 0;
  for (const [key, slot] of slots) {
    result.set(key, shift ? { ...slot, top: slot.top + shift } : slot);
    if (key !== afterKey) continue;
    for (const [rowKey, row] of rows) {
      result.set(rowKey, { ...row, top: nextTop, originalTop: row.top });
      nextTop += row.height;
      shift += row.height;
    }
  }
  return result;
}

export function removeCompactRows(slots: ReadonlyMap<string, CompactSlot>, rows: ReadonlySet<string>) {
  const result = new Map<string, CompactSlot>();
  let shift = 0;
  for (const [key, slot] of slots) {
    if (rows.has(key)) shift += slot.height;
    else result.set(key, shift ? { ...slot, top: slot.top - shift } : slot);
  }
  return result;
}


/** Section reordering uses the pointer's actual Y against the stable compact slots. */
export function compactSectionDestination(slots: ReadonlyMap<string, CompactSlot>, sourceKey: string, y: number, gap: number) {
  const entries = Array.from(slots);
  const first = entries[0]?.[1];
  const last = entries.at(-1)?.[1];
  if (!first || !last || y < first.top - gap || y > last.top + last.height + gap) return undefined;
  const siblings = entries.filter(([key]) => key !== sourceKey);
  const before = siblings.find(([, box]) => y < box.top + box.height / 2);
  const final = siblings.at(-1)?.[1];
  if (!final) return undefined;
  return { beforeKey: before?.[0] ?? null, boundary: before?.[1].top ?? final.top + final.height + gap };
}

/** Transfer the source slot across the insertion boundary without adding any layout height. */
export function workspaceGapShifts(items: ReadonlyMap<string, DragBox>, sourceKey: string, boundary: number, gap = 0) {
  const source = items.get(sourceKey);
  const shifts = new Map<string, number>();
  if (!source) return shifts;
  const size = source.height + gap;
  const down = boundary > source.top;
  for (const [key, { top }] of items) {
    if (key === sourceKey) shifts.set(key, boundary - source.top - (down ? size : 0));
    else if (down && top > source.top && top < boundary) shifts.set(key, -size);
    else if (!down && top >= boundary && top < source.top) shifts.set(key, size);
  }
  return shifts;
}
