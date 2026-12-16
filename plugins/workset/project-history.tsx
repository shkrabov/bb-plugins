import { useEffect, useRef, useState, type ReactNode } from "react";
import { experimental_ProviderIcon as ProviderIcon, experimental_useProviders, useBbNavigate, useSdk, type PluginBrowserBbSdk } from "@get-bb/plugin-sdk/app";
import { Icon } from "./ui/icon";
import { SidebarTooltip } from "./ui/tooltip";
import { ThreadTitleTooltip } from "./ui/thread-title-tooltip";

type ArchivedThread = Awaited<ReturnType<PluginBrowserBbSdk["threads"]["list"]>>[number];
const PAGE_SIZE = 40;
export const projectThreadTreeClass = "relative space-y-0.5 pl-6 before:pointer-events-none before:absolute before:inset-y-0 before:left-4 before:border-l before:border-border-seam";
export const historyLinkButtonClass = "block cursor-pointer rounded-md px-2 py-1 text-xs text-subtle-foreground outline-none transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:bg-sidebar-accent focus-visible:text-sidebar-accent-foreground";
export const projectHistoryLinkClass = `ml-6 text-left ${historyLinkButtonClass}`;

export function useArchivedThreadPresence(projectId: string, enabled: boolean, activeCount: number) {
  const sdk = useSdk();
  const [present, setPresent] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    void sdk.threads.list({ projectId, archived: true, includeHidden: false, limit: 1, signal: controller.signal }).then(threads => {
      if (!controller.signal.aborted) setPresent(threads.length > 0);
    }, () => {
      // Let users open the history and retry rather than hiding access on error.
      if (!controller.signal.aborted) setPresent(true);
    });
    return () => controller.abort();
  }, [sdk, projectId, enabled, activeCount]);
  return enabled && present;
}

export function ProjectHistory({ projectId, name, activeThreadId, activeRows, onBack, onNavigate, onRestore }: {
  projectId: string;
  name: string;
  activeThreadId: string | null;
  activeRows: ReactNode[];
  onBack: () => void;
  onNavigate: () => void;
  onRestore: (thread: ArchivedThread) => Promise<void>;
}) {
  const sdk = useSdk();
  const navigate = useBbNavigate();
  const { providers } = experimental_useProviders();
  const back = useRef<HTMLButtonElement>(null);
  const tail = useRef<HTMLDivElement>(null);
  const [threads, setThreads] = useState<ArchivedThread[]>([]);
  const [offset, setOffset] = useState(0);
  const [hasMore, setHasMore] = useState(true);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [pending, setPending] = useState<string | null>(null);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const nextOffset = useRef(0);
  const restored = useRef(new Set<string>());

  useEffect(() => { back.current?.focus({ preventScroll: true }); }, []);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setLoadError(false);
    void sdk.threads.list({ projectId, archived: true, includeHidden: false, limit: PAGE_SIZE, offset, signal: controller.signal }).then(page => {
      if (controller.signal.aborted) return;
      nextOffset.current = offset + page.length;
      setHasMore(page.length === PAGE_SIZE);
      setThreads(current => [...new Map([...current, ...page.filter(thread => !restored.current.has(thread.id))].map(thread => [thread.id, thread])).values()]);
      setLoading(false);
    }, () => {
      if (controller.signal.aborted) return;
      setLoadError(true);
      setLoading(false);
    });
    return () => controller.abort();
  }, [sdk, projectId, offset, attempt]);

  useEffect(() => {
    const target = tail.current;
    if (!target || !hasMore || loading || loadError || pending !== null) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        observer.disconnect();
        setOffset(nextOffset.current);
      }
    }, { root: target.closest('[data-sidebar="content"]'), rootMargin: "0px 0px 160px" });
    observer.observe(target);
    return () => observer.disconnect();
  }, [hasMore, loading, loadError, pending, threads]);

  async function restore(thread: ArchivedThread) {
    setPending(thread.id);
    setRestoreError(null);
    try {
      await onRestore(thread);
      restored.current.add(thread.id);
      // The next server page shifts left after removing a loaded archive row.
      nextOffset.current = Math.max(0, nextOffset.current - 1);
      setThreads(current => current.filter(row => row.id !== thread.id));
    } catch (cause) {
      setRestoreError(cause instanceof Error ? cause.message : "Could not unarchive this thread.");
    } finally { setPending(null); }
  }

  return <>
    <button ref={back} type="button" onClick={onBack} className="flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-left text-xs text-subtle-foreground outline-none min-h-[26px] hover:text-sidebar-accent-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring">
      <Icon name="ChevronLeft" className="size-4" aria-hidden="true" />Back to projects
    </button>
    <div role="separator" className="my-2 border-t border-sidebar-border/25" />
    <section aria-label={name} className="rounded-lg bg-sidebar/40">
      <header className="flex h-[var(--bb-sidebar-row-height)] items-center gap-2 px-2 text-sm text-sidebar-foreground max-md:pointer-coarse:h-[var(--bb-sidebar-row-height-coarse)]">
        <Icon name="FolderOpen" className="size-4 shrink-0" aria-hidden="true" />
        <h2 className="min-w-0 truncate">{name}</h2>
      </header>
      {activeRows.length ? <div className="pt-1 pb-2"><ul className={projectThreadTreeClass}>{activeRows}</ul></div> : null}
      {activeRows.length && (threads.length || loading || loadError) ? <div role="separator" className="my-2 border-t border-sidebar-border/25" /> : null}
      {threads.length > 0 || loading || loadError ? <section aria-label="Archived">
        <h3 className="px-2 py-1 text-xs font-normal text-muted-foreground/70">Archived</h3>
        {threads.length > 0 ? <div className="pt-1 pb-2"><ul className={projectThreadTreeClass}>
          {[...threads].sort((a, b) => b.latestAttentionAt - a.latestAttentionAt || a.id.localeCompare(b.id)).map(thread => {
            const title = thread.title ?? thread.titleFallback ?? "Untitled thread";
            const provider = providers.find(entry => entry.id === thread.providerId);
            return <li key={thread.id} className="group/archived flex h-[var(--bb-sidebar-row-height)] items-center rounded-md pr-1 text-muted-foreground hover:bg-sidebar-accent max-md:pointer-coarse:h-[var(--bb-sidebar-row-height-coarse)]">
              <a href={`/projects/${projectId}/threads/${thread.id}`} aria-current={activeThreadId === thread.id ? "page" : undefined} className="flex h-full min-w-0 flex-1 cursor-pointer items-center rounded-md gap-2 px-2 text-sm outline-none aria-[current=page]:text-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring" onClick={event => {
                if (event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
                event.preventDefault(); navigate.toThread(thread.id); onNavigate();
              }}>
                <span className="flex w-4 shrink-0 items-center justify-center">
                  {provider ? <ProviderIcon providerKind="agent" provider={provider} aria-label={provider.displayName} className="size-4 shrink-0" /> : null}
                </span>
                <ThreadTitleTooltip title={title} className="min-w-0 truncate">{title}</ThreadTitleTooltip></a>
              <SidebarTooltip label="Unarchive">
                <button type="button" aria-label={`Unarchive ${title}`} disabled={pending !== null || loading || loadError} className="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded text-subtle-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring disabled:cursor-default transition-opacity duration-150 ease-out motion-reduce:transition-none [@media(hover:hover)]:opacity-0 group-hover/archived:opacity-100 group-focus-within/archived:opacity-100" onClick={() => { void restore(thread); }}>
                  <Icon name="ArchiveRestore" className="size-4" aria-hidden="true" />
                </button>
              </SidebarTooltip>
            </li>;
          })}
        </ul></div> : null}
        {loading ? <p role="status" className="pl-8 pr-2 text-xs text-subtle-foreground">Loading archived threads…</p> : null}
        {hasMore && !loadError ? <div ref={tail} className="h-px" aria-hidden="true" /> : null}
        {loadError ? <button type="button" className={`${projectHistoryLinkClass} mt-1`} onClick={() => setAttempt(value => value + 1)}>Could not load archive. Retry</button> : null}
      </section> : null}
      {!activeRows.length && !threads.length && !loading && !loadError ? <p className="px-2 py-1 text-xs text-subtle-foreground">No threads</p> : null}
      {restoreError ? <p role="alert" className="px-2 py-1 text-xs text-destructive">{restoreError}</p> : null}
    </section>
  </>;
}
