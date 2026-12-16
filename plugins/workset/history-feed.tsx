import { useCallback, useId, useMemo, useState, type ReactNode } from "react";
import { experimental_useSidebarThreads, type PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import { historyDay, historyDayLabel, historyQueries, historyRoots, type HistoryFilter } from "./history-order";
import { SectionSortMenu } from "./focus-sort-menu";
import { toggleFocusBranch, type ThreadNode } from "./thread-tree";
import { SectionChevron, sectionHitAbove, sectionHitBelow } from "./sidebar-header";
import { SlidingContent } from "./ui/sliding-content";
import { historyLinkButtonClass } from "./project-history";
import { SidebarErrorNotice } from "./ui/sidebar-error-notice";

const historyModes = [["all", "All threads"], ["active", "Active"], ["archived", "Archived"]] as const;
const emptyMessages = {
  all: "No threads in History.",
  active: "No active threads.",
  archived: "No archived threads.",
};
const initialLimit = 120;
const pageSize = 40;
const noDismissedThreads: ReadonlySet<string> = new Set();
type HistoryNode = ThreadNode<PluginSidebarThread>;
type Expansion = {
  expandedIds: ReadonlySet<string>;
  removedIds: ReadonlySet<string>;
  reveal(id: string): void;
  toggle(node: HistoryNode): void;
};

function HistoryDaySection({ label, count, separated, hasNext, defaultCollapsed, children }: {
  label: string;
  count: number;
  separated: boolean;
  hasNext: boolean;
  defaultCollapsed: boolean;
  children: ReactNode;
}) {
  const [collapsed, setCollapsed] = useState(defaultCollapsed);
  const contentId = useId();
  return <div className={separated ? "relative flex flex-col gap-2" : "contents"}>
    {separated ? <div role="separator" className="border-t border-sidebar-border/25" /> : null}
    <section className="relative">
      <h2 className="group/section-header relative flex min-h-[26px] select-none items-center gap-1 px-2 text-xs leading-[18px] text-muted-foreground/70">
        <button type="button" aria-expanded={!collapsed} aria-controls={contentId}
          className={`flex w-full cursor-pointer items-center gap-1 text-left ${separated ? sectionHitAbove : ""} ${collapsed && hasNext ? sectionHitBelow : ""}`}
          onClick={() => setCollapsed(current => !current)}>
          <span aria-hidden="true" className="absolute inset-0" />
          <span className="min-w-0">{label}</span>
          <SectionChevron collapsed={collapsed} />
          <span aria-hidden={!collapsed} className={`ms-auto shrink-0 tabular-nums text-muted-foreground/70 transition-opacity duration-150 motion-reduce:transition-none ${collapsed ? "opacity-100" : "opacity-0"}`}>{count}</span>
        </button>
      </h2>
      <SlidingContent collapsed={collapsed} contentId={contentId} fade unmountOnCollapse>
        <ul className="space-y-0.5 pt-1">{children}</ul>
      </SlidingContent>
    </section>
  </div>;
}
type HistoryFeedProps = {
  hiddenProjectIds: ReadonlySet<string>;
  renderRow(node: HistoryNode, expansion: Expansion, now: number): ReactNode;
};

export function HistoryFeed(props: HistoryFeedProps) {
  const [filter, setFilter] = useState<HistoryFilter>("all");
  return <div className="flex flex-col gap-2">
    <header data-workspace-toolbar="" data-toolbar-bottom-gap="" className="flex min-h-[26px] items-stretch ps-2 pe-1">
      <SectionSortMenu<HistoryFilter> filter pending={false} mode={filter} label="Filter History" modes={historyModes} onSort={setFilter} />
    </header>
    <div role="separator" className="border-t border-sidebar-border/25" />
    <HistoryList {...props} filter={filter} />
  </div>;
}

function HistoryList({ hiddenProjectIds, renderRow, filter }: HistoryFeedProps & { filter: HistoryFilter }) {
  const { status, threads, experimental_archived: archive } = experimental_useSidebarThreads(historyQueries[filter]);
  const [limit, setLimit] = useState(initialLimit);
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(() => new Set());
  const reveal = useCallback((id: string) => {
    setExpandedIds(ids => ids.has(id) ? ids : new Set([...ids, id]));
  }, []);
  const expansion: Expansion = {
    expandedIds,
    removedIds: noDismissedThreads,
    reveal,
    toggle: node => setExpandedIds(ids => toggleFocusBranch(node, ids)),
  };

  const roots = useMemo(() => historyRoots(threads, hiddenProjectIds, filter), [threads, hiddenProjectIds, filter]);
  const now = Date.now();
  const days = new Map<string, { stamp: number; nodes: HistoryNode[] }>();
  for (const node of roots.slice(0, limit)) {
    const stamp = node.thread.latestAttentionAt;
    const day = historyDay(stamp);
    const group = days.get(day);
    if (group) group.nodes.push(node);
    else days.set(day, { stamp, nodes: [node] });
  }
  const canLoad = limit < roots.length || archive?.hasNextPage || archive?.isFetchNextPageError;
  const archiveLoading = archive?.status === "loading" || archive?.isFetchingNextPage;
  const archiveError = archive?.status === "error" || archive?.isFetchNextPageError;

  function loadMore() {
    if (archive?.hasNextPage || archive?.isFetchNextPageError) void archive.fetchNextPage().catch(() => undefined);
    setLimit(current => current + pageSize);
  }

  if (status === "error") return <SidebarErrorNotice message="Could not load thread history." />;
  return <div className="flex flex-col gap-2">
    {days.size > 0 ? Array.from(days, ([day, { stamp, nodes }], index) => (
      <HistoryDaySection key={day} label={historyDayLabel(stamp, now)} count={nodes.length}
        defaultCollapsed={day !== historyDay(now)} separated={index > 0} hasNext={index < days.size - 1 || Boolean(canLoad)}>
        {nodes.map(node => renderRow(node, expansion, now))}
      </HistoryDaySection>
    )) : !archiveLoading && status !== "loading" && !archiveError ? (
      <p className="px-2 py-4 text-sm text-muted-foreground">{canLoad ? "No visible threads on loaded pages." : emptyMessages[filter]}</p>
    ) : null}
    {canLoad ? <div className="flex flex-col gap-2">
      {days.size > 0 ? <div role="separator" className="border-t border-sidebar-border/25" /> : null}
      <button type="button" className={`${historyLinkButtonClass} w-full text-center disabled:cursor-default disabled:opacity-50`} onClick={loadMore} disabled={archiveLoading}>
        {archive?.isFetchNextPageError ? "Retry loading older threads" : "Load older threads"}
      </button>
    </div> : null}
    {archiveLoading || status === "loading" ? <p role="status" className="px-2 text-xs text-muted-foreground">Loading history…</p> : null}
    {archiveError ? <SidebarErrorNotice message="Could not load archived threads." /> : null}
  </div>;
}
