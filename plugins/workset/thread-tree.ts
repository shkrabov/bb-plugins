export interface ThreadTreeEntry {
  id: string;
  projectId: string;
  parentThreadId?: string | null;
  isPinned: boolean;
}

export interface ThreadNode<T extends ThreadTreeEntry> {
  thread: T;
  children: ThreadNode<T>[];
}

interface ThreadForestOptions<T> {
  separate?: (thread: T) => boolean;
  crossProject?: boolean;
}
/** Keep input order for roots and siblings. Pinned rows retain their own slot. */
export function buildThreadForest<T extends ThreadTreeEntry>(threads: readonly T[], { separate = (thread) => thread.isPinned, crossProject = false }: ThreadForestOptions<T> = {}): ThreadNode<T>[] {
  const nodes = new Map<string, ThreadNode<T>>(threads.map((thread) => [thread.id, { thread, children: [] }]));
  const parents = new Map<string, string>();
  for (const thread of threads) {
    if (separate(thread) || !thread.parentThreadId) continue;
    const parent = nodes.get(thread.parentThreadId)?.thread;
    if (parent && (crossProject || parent.projectId === thread.projectId)) parents.set(thread.id, parent.id);
  }

  const roots: ThreadNode<T>[] = [];
  for (const node of nodes.values()) {
    const id = node.thread.id;
    const parentId = parents.get(id);
    // Do not lose rows if stale or malformed host data contains a cycle.
    const seen = new Set([id]);
    let ancestor = parentId;
    while (ancestor !== undefined && !seen.has(ancestor)) {
      seen.add(ancestor);
      ancestor = parents.get(ancestor);
    }
    if (parentId === undefined || ancestor !== undefined) roots.push(node);
    else nodes.get(parentId)!.children.push(node);
  }
  return roots;
}

export function containsThread<T extends ThreadTreeEntry>(nodes: readonly ThreadNode<T>[], id: string): boolean {
  return nodes.some((node) => node.thread.id === id || containsThread(node.children, id));
}

export function toggleFocusBranch<T extends ThreadTreeEntry>(node: ThreadNode<T>, expandedIds: ReadonlySet<string>): ReadonlySet<string> {
  if (node.children.length === 0) return expandedIds;
  const next = new Set(expandedIds);
  if (next.delete(node.thread.id)) {
    // Close nested expansions too, without touching siblings or other roots.
    const descendants = [...node.children];
    while (descendants.length > 0) {
      const child = descendants.pop()!;
      next.delete(child.thread.id);
      descendants.push(...child.children);
    }
  } else {
    next.add(node.thread.id);
  }
  return next;
}

export function countThreadNodes<T extends ThreadTreeEntry>(nodes: readonly ThreadNode<T>[]): number {
  return nodes.reduce((count, node) => count + 1 + countThreadNodes(node.children), 0);
}
