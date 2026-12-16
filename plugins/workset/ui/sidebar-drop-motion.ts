export function isAtDropPosition(ids: readonly string[], { id, beforeId }: { id: string; beforeId: string | null }): boolean {
  const index = ids.indexOf(id);
  return index !== -1 && (ids[index + 1] ?? null) === beforeId;
}

export function isWithinDropList(root: HTMLElement, { clientX, clientY }: { clientX: number; clientY: number }): boolean {
  const { left, right, top, bottom } = root.getBoundingClientRect();
  return clientX >= left && clientX <= right && clientY >= top && clientY <= bottom;
}
