import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type ReactElement } from "react";
import type {
  PluginProvidersState,
  PluginSidebarProject,
  PluginSidebarThread,
  PluginThreadListProps,
} from "@get-bb/plugin-sdk/app";
import {
  ThreadTitle,
  definePluginApp,
  experimental_ProviderIcon as ProviderIcon,
  experimental_ThreadActionsContextMenu as ThreadActionsContextMenu,
  experimental_useProviders,
  experimental_useSidebarThreadActions,
  experimental_useSidebarThreads,
  experimental_useSidebarThreadSplit,
  useSdk,
  useSidebarThreadDraft,
} from "@get-bb/plugin-sdk/app";
import { HiddenProjectRow, ProjectControls } from "./project-controls";
import { useProjectVisibility } from "./use-project-visibility";
import { SectionChevron, sectionIconColor } from "./sidebar-header";
import { ProjectSections } from "./project-sections";
import { FocusOrder, FocusRowPresence, type ProjectDragHandleProps } from "./project-order";
import { DropSettle } from "./ui/drop-settle";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./ui/tabs";
import { experimental_ThreadRowMetadata as ThreadRowMetadata } from "@get-bb/plugin-sdk/app";
import { BulkFoldIcon } from "./ui/bulk-fold-icon";
import { Icon } from "./ui/icon";
import { SidebarErrorNotice } from "./ui/sidebar-error-notice";
import { HistoryFeed } from "./history-feed";
import { FocusProjectPicker } from "./focus-project-picker";
import { FocusSettings } from "./focus-settings";
import { SlidingContent } from "./ui/sliding-content";
import { ThreadTitleTooltip } from "./ui/thread-title-tooltip";
import { SidebarTooltip, TooltipProvider } from "./ui/tooltip";
import { ThreadStatusIcons, statusMarkerMotionCss, type StatusMarker } from "./ui/thread-status-icons";
import { FocusThreadHover } from "./ui/focus-thread-hover";
import { buildThreadForest, containsThread, countThreadNodes, toggleFocusBranch, type ThreadNode } from "./thread-tree";
import { applyFocusOrder, focusAge, inFocusQueue, moveFocus, pinBringsIntoFocus, sortFocus, type FocusSort } from "./focus-order";
import { FocusSortMenu } from "./focus-sort-menu";
import { ThreadIndicatorSettings } from "./thread-indicator-settings";
import { ProjectThreadSettings } from "./project-thread-settings";
import { defaultProjectThreadLimit, personalProjectName } from "./sidebar-preferences";
import { ProjectHistory, projectHistoryLinkClass, projectThreadTreeClass, useArchivedThreadPresence } from "./project-history";

type SidebarThreadNode = ThreadNode<PluginSidebarThread>;
type FocusMembership = (thread: PluginSidebarThread) => { included: boolean; pending: boolean; set: (included: boolean) => Promise<void> };
type FocusExpansion = { expandedIds: ReadonlySet<string>; removedIds: ReadonlySet<string>; reveal: (id: string) => void; toggle: (node: SidebarThreadNode) => void };

const ACTIVE_RUNTIME_STATUSES: Record<PluginSidebarThread["runtimeStatus"], boolean> = {
  active: true,
  provisioning: true,
  starting: true,
  stopping: true,
  error: false,
  idle: false,
  pending: false,
  "waiting-for-host": false,
};

const WORKING_INDICATOR_KINDS: Record<PluginSidebarThread["indicator"], boolean> = {
  "unread-error": false,
  "waiting-for-input": false,
  "working-draft": true,
  workflow: true,
  "background-agent": true,
  "background-command": true,
  "plan-mode": true,
  runtime: true,
  "queued-failed": false,
  draft: false,
  "unread-success": false,
  "queued-waiting": false,
  none: false,
};

const ATTENTION_INDICATOR_CLASS_NAMES: Record<PluginSidebarThread["indicator"], string> = {
  "unread-error": "bg-destructive",
  "waiting-for-input": "bg-warning",
  "working-draft": "bg-sidebar-ring",
  workflow: "bg-sidebar-ring",
  "background-agent": "bg-sidebar-ring",
  "background-command": "bg-sidebar-ring",
  "plan-mode": "bg-sidebar-ring",
  runtime: "bg-sidebar-ring",
  "queued-failed": "bg-destructive",
  draft: "bg-sidebar-ring",
  "unread-success": "bg-success",
  "queued-waiting": "bg-sidebar-ring",
  none: "bg-transparent",
};


function compareThreadsByAttentionDescending(
  left: PluginSidebarThread,
  right: PluginSidebarThread,
): number {
  if (left.latestAttentionAt !== right.latestAttentionAt) {
    return right.latestAttentionAt - left.latestAttentionAt;
  }
  return left.id.localeCompare(right.id);
}

function isWorkingThread(thread: PluginSidebarThread): boolean {
  return (
    (ACTIVE_RUNTIME_STATUSES[thread.runtimeStatus] ?? false) ||
    thread.activity.workflows > 0 ||
    thread.activity.backgroundAgents > 0 ||
    thread.activity.backgroundCommands > 0 ||
    thread.activity.planMode > 0
  );
}

function hasWorkingDescendant(node: SidebarThreadNode, removedIds: ReadonlySet<string>): boolean {
  return node.children.some(child => !removedIds.has(child.thread.id) &&
    (hasWorkingIndicator(child.thread) || hasWorkingDescendant(child, removedIds)));
}

function hasWorkingIndicator(thread: PluginSidebarThread): boolean {
  return isWorkingThread(thread) || (WORKING_INDICATOR_KINDS[thread.indicator] ?? false);
}

function hasAttentionIndicator(thread: PluginSidebarThread): boolean {
  return (
    thread.indicator !== "none" &&
    (WORKING_INDICATOR_KINDS[thread.indicator] ?? false) === false
  );
}

const UseStatusIcons = createContext(false);
const STATUS_MARKERS: Partial<Record<PluginSidebarThread["indicator"], StatusMarker>> = {
  draft: "draft",
  "waiting-for-input": "waiting",
  "unread-error": "error",
  "queued-failed": "error",
  "queued-waiting": "queue",
  "unread-success": "success",
};
function getStatusAccessibilityLabel(thread: PluginSidebarThread, showDraft: boolean): string | null {
  const spinnerVisible = hasWorkingIndicator(thread);
  const attentionVisible = showDraft || hasAttentionIndicator(thread);
  const indicatorLabel = showDraft ? "Thread has unsubmitted draft" : thread.indicatorLabel;

  if (spinnerVisible && attentionVisible && indicatorLabel !== null) {
    return `Thread working. ${indicatorLabel}`;
  }
  if (spinnerVisible) {
    return indicatorLabel ?? "Thread working";
  }
  if (attentionVisible) {
    return indicatorLabel;
  }
  return null;
}

function getVisibleThreadsByProjectId(
  threads: readonly PluginSidebarThread[],
): ReadonlyMap<string, readonly PluginSidebarThread[]> {
  const visibleThreads = threads.filter((thread) => !thread.isHidden && !thread.isArchived);
  const groupedThreads = new Map<string, PluginSidebarThread[]>();

  for (const thread of visibleThreads) {
    const projectThreads = groupedThreads.get(thread.projectId);
    if (projectThreads === undefined) {
      groupedThreads.set(thread.projectId, [thread]);
      continue;
    }
    projectThreads.push(thread);
  }

  for (const projectThreads of groupedThreads.values()) {
    projectThreads.sort(compareThreadsByAttentionDescending);
  }

  return groupedThreads;
}

function StatusIndicator({ thread, statusLabel, hideTooltip, showDraft }: { thread: PluginSidebarThread; statusLabel: string; hideTooltip: boolean; showDraft: boolean }): ReactElement {
  const spinnerVisible = hasWorkingIndicator(thread);
  const attentionVisible = showDraft || hasAttentionIndicator(thread);
  const indicatorSize = spinnerVisible && attentionVisible ? "size-1.5" : "size-2";
  return (
    <SidebarTooltip label={statusLabel} disabled={hideTooltip}>
      <span
        aria-label={statusLabel}
        className="flex min-h-3 min-w-3 shrink-0 items-center justify-center gap-0.5"
        role="img"
      >
        {attentionVisible ? (
          <span
            aria-hidden="true"
            className={[
              `block ${indicatorSize} rounded-full`,
              ATTENTION_INDICATOR_CLASS_NAMES[showDraft ? "draft" : thread.indicator] ?? "bg-sidebar-ring",
            ].join(" ")}
          />
        ) : null}
        {spinnerVisible ? (
          <span
            aria-hidden="true"
            className={`block ${attentionVisible ? "size-2" : "size-2.5"} rounded-full border border-sidebar-ring border-t-transparent animate-spin motion-reduce:animate-none motion-reduce:border-t-sidebar-ring`}
          />
        ) : null}
      </span>
    </SidebarTooltip>
  );
}

/**
 * SDK 0.6.15 exposes agent identity, not the company of the last executed model.
 * Keep company metadata absent rather than infer it from providerId or model IDs.
 * https://github.com/get-bb/bb/tree/main/packages/plugin-sdk
 */
function ThreadRow({
  activeThreadId,
  onNavigate,
  node,
  projectName: listedProjectName,
  focusProjectNames,
  inFocus = false,
  focusDragHandle,
  focusMembership,
  focusNow,
  focusExpansion,
  focusSortMode = "custom",
  focusParentProjectId,
  inHistory = false,
  focusShelved = false,
  inProjectGroup = false,
}: {
  activeThreadId: string | null;
  onNavigate: () => void;
  node: SidebarThreadNode;
  projectName?: string;
  focusProjectNames?: ReadonlyMap<string, string>;
  inFocus?: boolean;
  focusDragHandle?: ProjectDragHandleProps;
  focusMembership?: FocusMembership;
  focusNow?: number;
  focusExpansion?: FocusExpansion;
  focusSortMode?: FocusSort;
  focusParentProjectId?: string;
  inHistory?: boolean;
  focusShelved?: boolean;
  inProjectGroup?: boolean;
}) {
  const { thread } = node;
  const projectName = inFocus ? focusProjectNames?.get(thread.projectId) ?? "Project" : listedProjectName;
  const Row = focusDragHandle ? "div" : "li";
  const membership = focusMembership?.(thread);
  const canRemoveFromFocus = inFocus && membership !== undefined && (focusDragHandle ? membership.included : !focusShelved);
  const rowTimestamp = inHistory || focusSortMode !== "custom" ? thread.latestAttentionAt : thread.updatedAt;
  const focusTime = inFocus && focusNow !== undefined
    ? <time dateTime={new Date(rowTimestamp).toISOString()}>{focusAge(rowTimestamp, focusNow)}</time> : null;
  const environment = thread.environment;
  const branchName = environment?.branchName;
  const worktreeName = environment?.isWorktree
    ? environment.name?.trim() || environment.path?.split(/[\\/]/).filter(Boolean).at(-1)
    : undefined;
  const gitLabel = !inFocus && (projectName || (inProjectGroup && environment?.isWorktree))
    ? [worktreeName, branchName].filter(Boolean).join(" · ")
    : "";
  const groupedRoot = focusSortMode === "project" && focusParentProjectId === undefined;
  const focusProjectLabel = !groupedRoot && focusParentProjectId !== thread.projectId ? projectName : undefined;
  const focusBranchLabel = groupedRoot || focusParentProjectId !== undefined ? branchName : undefined;
  const compactFocus = focusSortMode === "project" && !focusProjectLabel && !focusBranchLabel && !node.children.length;
  const metaAboveTitle = inFocus && !compactFocus;
  const hasSubtitle = inFocus ? metaAboveTitle : Boolean(projectName || gitLabel);
  const actions = experimental_useSidebarThreadActions();
  const split = experimental_useSidebarThreadSplit(thread.id);
  const { providers } = experimental_useProviders();
  const provider: PluginProvidersState["providers"][number] | undefined = providers.find((entry) => entry.id === thread.providerId);
  const isActive = activeThreadId === thread.id;
  const { hasUnsubmittedDraft } = useSidebarThreadDraft(thread.id);
  const showDraft = hasUnsubmittedDraft && !hasAttentionIndicator(thread);
  const statusLabel = getStatusAccessibilityLabel(thread, showDraft);
  const useStatusIcons = useContext(UseStatusIcons);
  const providerIcon = provider === undefined ? null : <ProviderIcon providerKind="agent" provider={provider} aria-label={provider.displayName} className="size-4 shrink-0" />;
  const hasChildren = node.children.length > 0;
  const removedIds = focusExpansion?.removedIds;
  const childrenWorking = removedIds !== undefined && hasWorkingDescendant(node, removedIds);
  const children = inFocus && focusSortMode !== "custom" && node.children.length > 1
    ? sortFocus(node.children.map(child => ({ ...child.thread, node: child })), "activity").map(item => item.node)
    : node.children;
  const activeChildren = removedIds ? children.filter(child => !removedIds.has(child.thread.id)) : children;
  const shelvedChildren = removedIds ? children.filter(child => removedIds.has(child.thread.id)) : [];
  const actionPadding = hasChildren ? "pr-6" : "";
  const threadActionBase = "absolute flex w-6 cursor-pointer items-center justify-center rounded-md outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sidebar-ring";
  const threadActionClass = `${threadActionBase} ${hasSubtitle ? "top-0 h-6" : "inset-y-0 my-auto h-[var(--bb-sidebar-row-height)] max-md:pointer-coarse:h-[var(--bb-sidebar-row-height-coarse)]"}`;
  const childrenId = useId();
  const activeDescendant = activeThreadId !== null && containsThread(node.children, activeThreadId);
  const [projectChildrenExpanded, setProjectChildrenExpanded] = useState(!inFocus && activeDescendant);
  const shelvedChildrenId = useId();
  const [shelvedChildrenExpanded, setShelvedChildrenExpanded] = useState(false);
  function renderChild(child: SidebarThreadNode, shelved: boolean) {
    return <ThreadRow key={child.thread.id} node={child} inFocus={inFocus} focusProjectNames={focusProjectNames}
      inHistory={inHistory}
      focusNow={focusNow} focusExpansion={focusExpansion} focusSortMode={focusSortMode}
      focusParentProjectId={thread.projectId} focusShelved={focusShelved || shelved} focusMembership={focusMembership}
      inProjectGroup={inProjectGroup} activeThreadId={activeThreadId} onNavigate={onNavigate} />;
  }
  const childrenExpanded = inFocus ? focusExpansion?.expandedIds.has(thread.id) === true : projectChildrenExpanded;
  const revealFocusBranch = focusExpansion?.reveal;
  useEffect(() => {
    // Follow navigation, not expansion changes: the active branch can still be collapsed manually.
    if (!activeDescendant) return;
    if (inFocus) revealFocusBranch?.(thread.id);
    else setProjectChildrenExpanded(true);
  }, [activeThreadId, activeDescendant, inFocus, revealFocusBranch, thread.id]);

  return (
    <Row>
      <ThreadActionsContextMenu
        thread={{ id: thread.id }}
      >
        <div data-focus-drag-header={focusDragHandle ? "" : undefined} className="group/thread-row relative">
          <FocusThreadHover enabled={inFocus} thread={thread} projectName={projectName} provider={provider}>
            <a
              {...(focusDragHandle ?? split.splitProps)}
              draggable={focusDragHandle ? false : undefined}
              aria-current={isActive ? "page" : undefined}
              className={[
                "grid items-center gap-x-2 rounded-md px-2 outline-none ring-sidebar-ring transition-colors focus-visible:ring-2 focus-visible:ring-inset",
                focusDragHandle?.className ?? "",
                inFocus ? "grid-cols-[minmax(0,1fr)_auto]" : "grid-cols-[1rem_minmax(0,1fr)]",
                metaAboveTitle ? "grid-rows-[1fr_1.25rem]" : "",
                hasSubtitle
                  ? "min-h-[var(--bb-sidebar-row-height)] py-1 max-md:pointer-coarse:min-h-[var(--bb-sidebar-row-height-coarse)]"
                  : "h-[var(--bb-sidebar-row-height)] max-md:pointer-coarse:h-[var(--bb-sidebar-row-height-coarse)]",
                "focus-visible:bg-sidebar-accent focus-visible:text-sidebar-accent-foreground",
                !hasSubtitle && (hasChildren ? "pr-8" : ""),
                isActive
                  ? "bg-sidebar-accent text-foreground"
                  : "text-sidebar-foreground group-hover/thread-row:bg-sidebar-accent group-hover/thread-row:text-sidebar-accent-foreground",
              ].join(" ")}
              data-sidebar-thread-id={thread.id}
              data-sidebar-thread-shortcut-target=""
              href={thread.href}
              onClick={(event) => {
                if (
                  event.defaultPrevented ||
                  event.button !== 0 ||
                  event.metaKey ||
                  event.ctrlKey ||
                  event.shiftKey ||
                  event.altKey
                ) {
                  return;
                }
                event.preventDefault();
                actions.open(thread.id);
                window.setTimeout(() => {
                  onNavigate();
                }, 0);
              }}
            >
              <span className={`${metaAboveTitle ? "row-start-2" : "row-start-1"} flex min-w-0 items-center gap-2 ${inFocus ? "col-start-1" : "col-start-2"} ${!metaAboveTitle && hasSubtitle ? actionPadding : ""}`}>
                <ThreadTitleTooltip
                  disabled={inFocus}
                  title={thread.displayTitle}
                  className="min-w-0 flex-1 truncate text-sm font-normal"
                  style={isActive ? undefined : { color: "color-mix(in oklch, var(--sidebar-foreground) 85%, var(--sidebar))" }}
                >
                  <ThreadTitle threadId={thread.id} />
                </ThreadTitleTooltip>
                <ThreadRowMetadata thread={thread} />
                {compactFocus && <span className="shrink-0 text-[0.6875rem] tabular-nums text-muted-foreground/70">{focusTime}</span>}
              </span>
              {metaAboveTitle ? (
                <span aria-hidden="true" className="col-span-2 col-start-1 row-start-1 min-h-4" />
              ) : hasSubtitle ? (
                <SidebarTooltip label={[projectName, gitLabel].filter(Boolean).join(" · ")} side="right">
                  <span className={`row-start-2 flex min-w-0 items-center gap-2.5 text-xs leading-4 text-muted-foreground/70 ${inProjectGroup ? "col-start-2" : "col-span-2 col-start-1"}`}>
                    {projectName ? (
                      <span className="flex min-w-0 items-center gap-1">
                        <Icon name="Folder" aria-hidden="true" className="size-3 shrink-0" />
                        <span className="truncate">{projectName}</span>
                      </span>
                    ) : null}
                    {gitLabel ? (
                      <span className="flex min-w-0 items-center gap-1">
                        <Icon name="GitBranch" aria-hidden="true" className="size-3 shrink-0" />
                        <span className="truncate">{gitLabel}</span>
                      </span>
                    ) : null}
                  </span>
                </SidebarTooltip>
              ) : null}
              <span className={`flex w-4 shrink-0 items-center justify-center ${inFocus ? "col-start-2 origin-right scale-[0.875]" : "col-start-1"} ${metaAboveTitle ? "row-start-2" : "row-start-1"}${canRemoveFromFocus ? " transition-opacity duration-150 motion-reduce:transition-none group-hover/thread-row:opacity-0 group-has-[:focus-visible]/thread-row:opacity-0" : ""}`}>
                {useStatusIcons ? <ThreadStatusIcons
                  marker={statusLabel === null ? null : STATUS_MARKERS[showDraft ? "draft" : thread.indicator] ?? null}
                  spinner={hasWorkingIndicator(thread)} label={statusLabel} hideTooltip={inFocus} fallback={providerIcon}
                /> : statusLabel !== null ? <StatusIndicator thread={thread} statusLabel={statusLabel} hideTooltip={inFocus} showDraft={showDraft} /> : providerIcon}
              </span>
            </a>
          </FocusThreadHover>

          {metaAboveTitle ? (
            <div className="pointer-events-none absolute inset-x-2 top-1 bottom-6 flex min-w-0 items-center gap-2.5 pr-10 text-xs leading-4 text-muted-foreground/70">
              {focusProjectLabel ? (
                <span className="flex min-w-0 items-center gap-1">
                  <Icon name="Folder" aria-hidden="true" className="size-3 shrink-0" />
                  <span className="truncate">{focusProjectLabel}</span>
                </span>
              ) : null}
              {inHistory && thread.isArchived ? <span className="shrink-0">Archived</span> : null}
              {focusBranchLabel ? (
                <span className="flex min-w-0 items-center gap-1">
                  <Icon name="GitBranch" aria-hidden="true" className="size-3 shrink-0" />
                  <span className="truncate">{focusBranchLabel}</span>
                </span>
              ) : null}
              {focusExpansion && hasChildren ? (
                <button
                  {...focusDragHandle}
                  type="button"
                  aria-label={`${childrenExpanded ? "Collapse" : "Expand"} ${node.children.length} child threads for ${thread.displayTitle}${childrenWorking ? ". Subthreads working" : ""}`}
                  aria-expanded={childrenExpanded}
                  aria-controls={childrenId}
                  className="pointer-events-auto flex shrink-0 cursor-pointer items-center gap-1 rounded tabular-nums outline-none ring-sidebar-ring transition-colors duration-150 motion-reduce:transition-none hover:text-sidebar-foreground focus-visible:text-sidebar-foreground focus-visible:ring-2"
                  onClick={() => focusExpansion.toggle(node)}
                >
                  <svg className="size-3" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <rect x="3" y="5" width="10" height="8" rx="2" />
                    <path d="M8 5V2H6m-3 7H1.5M13 9h1.5M6 8.5v1m4-1v1" />
                  </svg>
                  {node.children.length}
                  {childrenWorking ? <span aria-hidden="true" title="Subthreads working" className="size-2 shrink-0 animate-spin rounded-full border border-sidebar-ring border-t-transparent motion-reduce:animate-none motion-reduce:border-t-sidebar-ring" /> : null}
                </button>
              ) : null}
            </div>
          ) : null}
          {canRemoveFromFocus && membership ? (
            <SidebarTooltip label="Remove from Focus">
              <button
                type="button"
                aria-label="Remove from Focus"
                disabled={membership.pending}
                className={`${threadActionBase} ${compactFocus ? "top-1/2 -translate-y-1/2" : "bottom-1"} right-1 h-5 pointer-events-none opacity-0 transition-opacity duration-150 motion-reduce:transition-none text-subtle-foreground group-hover/thread-row:pointer-events-auto group-hover/thread-row:opacity-100 group-has-[:focus-visible]/thread-row:pointer-events-auto group-has-[:focus-visible]/thread-row:opacity-100 disabled:cursor-default disabled:text-muted-foreground/50`}
                onClick={() => { void membership.set(false); }}
              >
                <Icon name="Check" aria-hidden="true" className="size-4" />
              </button>
            </SidebarTooltip>
          ) : null}
          {!compactFocus && focusTime !== null && (
            <span className="pointer-events-none absolute right-2 top-0 flex h-6 items-center text-[0.6875rem] tabular-nums text-muted-foreground/70">
              {focusTime}
            </span>
          )}
          {!inFocus && hasChildren ? (
            <button
              aria-label={childrenExpanded ? "Collapse child threads" : "Expand child threads"}
              aria-expanded={childrenExpanded}
              aria-controls={childrenId}
              className={`${threadActionClass} right-1 text-subtle-foreground`}
              type="button"
              onClick={() => setProjectChildrenExpanded((expanded) => !expanded)}
            >
              <Icon name="ChevronRight" aria-hidden="true" className={`size-4 transition-transform duration-150 ease-out motion-reduce:transition-none ${childrenExpanded ? "rotate-90" : ""}`} />
            </button>
          ) : null}
        </div>
      </ThreadActionsContextMenu>
      {hasChildren ? (
        <SlidingContent collapsed={!childrenExpanded} contentId={childrenId} fade unmountOnCollapse>
          <ul className="relative space-y-0.5 pt-0.5 pl-6 before:pointer-events-none before:absolute before:inset-y-0 before:left-4 before:border-l before:border-border-seam">
            {activeChildren.map(child => renderChild(child, false))}
            {shelvedChildren.length > 0 ? (
              <li>
                <button type="button" aria-expanded={shelvedChildrenExpanded} aria-controls={shelvedChildrenId}
                  className="w-full cursor-pointer rounded px-2 py-1 text-left text-xs font-normal text-muted-foreground/70 outline-none hover:bg-sidebar-accent hover:text-muted-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring"
                  onClick={() => setShelvedChildrenExpanded(expanded => !expanded)}>
                  Out of Focus · {shelvedChildren.length}
                </button>
                <SlidingContent collapsed={!shelvedChildrenExpanded} contentId={shelvedChildrenId} fade unmountOnCollapse>
                  <ul className="space-y-0.5 pt-0.5">{shelvedChildren.map(child => renderChild(child, true))}</ul>
                </SlidingContent>
              </li>
            ) : null}
          </ul>
        </SlidingContent>
      ) : null}
    </Row>
  );
}

function ProjectSection({
  activeThreadId,
  onNavigate,
  project,
  sectionCollapsed,
  threads,
  visibility,
  dragHandleProps,
  focusMembership,
  onViewHistory,
}: {
  activeThreadId: string | null;
  onNavigate: () => void;
  project: PluginSidebarProject;
  /** Whether the enclosing Pinned projects or All Projects section is collapsed. */
  sectionCollapsed: boolean;
  threads: readonly SidebarThreadNode[];
  visibility: ReturnType<typeof useProjectVisibility>;
  dragHandleProps: ProjectDragHandleProps;
  focusMembership: FocusMembership;
  onViewHistory: (trigger: HTMLButtonElement) => void;
}): ReactElement {
  const collapsed: boolean = visibility.state?.collapsedProjectIds.includes(project.id) === true;
  const contentId: string = useId();
  const limit = visibility.state?.projectThreadLimit ?? defaultProjectThreadLimit;
  const shownThreads = limit === "all" ? threads : threads.slice(0, limit);
  const hasMoreActive = threads.length > shownThreads.length;
  const hasArchive = useArchivedThreadPresence(project.id, !collapsed && !sectionCollapsed && !hasMoreActive, countThreadNodes(threads));
  return (
    <section className="rounded-lg bg-sidebar/40">
      <header data-project-drag-header className="group/project group/section-header relative flex items-center gap-1 rounded-md px-2 text-sidebar-foreground h-[var(--bb-sidebar-row-height)] max-md:pointer-coarse:h-[var(--bb-sidebar-row-height-coarse)] transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground">
        <ProjectControls project={project} visibility={visibility} onNavigate={onNavigate}>
          <button
            {...dragHandleProps}
            aria-expanded={!collapsed}
            aria-controls={contentId}
            aria-label={`${collapsed ? "Expand" : "Collapse"} ${project.name}`}
            className={`${dragHandleProps.className} flex min-w-0 flex-1 items-center gap-2 text-left text-sm font-normal`}
            onClick={() => { void (collapsed ? visibility.expandProject(project.id) : visibility.collapseProject(project.id)); }}
            type="button"
          >
            <Icon name={collapsed ? "Folder" : "FolderOpen"} aria-hidden="true" className="size-4 shrink-0" />
            <span className="flex min-w-0 items-center gap-1">
              <span className="min-w-0 truncate">{project.name}</span>
              <SectionChevron collapsed={collapsed} />
            </span>
          </button>
        </ProjectControls>
      </header>
      <SlidingContent collapsed={collapsed} contentId={contentId} fade workspaceDragBody="project">
        <div className={shownThreads.length ? "pt-1 pb-2" : "pb-2"}>
          {shownThreads.length ? <ul className={projectThreadTreeClass}>
            {shownThreads.map(node => <ThreadRow key={node.thread.id} activeThreadId={activeThreadId} onNavigate={onNavigate} node={node} inProjectGroup focusMembership={focusMembership} />)}
          </ul> : null}
          {hasMoreActive || hasArchive || (project.isPersonal && shownThreads.length > 0) ? (
            <button type="button" className={shownThreads.length ? `${projectHistoryLinkClass} mt-1` : projectHistoryLinkClass} onClick={event => onViewHistory(event.currentTarget)}>
              {shownThreads.length ? "View all threads" : "View archived"}
            </button>
          ) : shownThreads.length === 0 ? <p className="pl-8 pr-2 py-1 text-xs text-subtle-foreground">No visible threads</p> : null}
        </div>
      </SlidingContent>
    </section>
  );
}

function orderProjects(projects: readonly PluginSidebarProject[], ids: readonly string[]): PluginSidebarProject[] {
  const byId: ReadonlyMap<string, PluginSidebarProject> = new Map(projects.map((project) => [project.id, project]));
  const ordered: PluginSidebarProject[] = [];
  for (const id of ids) {
    const project: PluginSidebarProject | undefined = byId.get(id);
    if (project !== undefined) ordered.push(project);
  }
  const saved: ReadonlySet<string> = new Set(ids);
  ordered.push(...projects.filter((project) => !saved.has(project.id)));
  return ordered;
}

function getFocusRoots(
  liveThreads: readonly PluginSidebarThread[],
  state: NonNullable<ReturnType<typeof useProjectVisibility>["state"]>,
  personalProjectIds: ReadonlySet<string>,
): SidebarThreadNode[] {
  const hiddenIds = new Set(state.hiddenProjectIds);
  const focusAdded = new Set(state.focusAdded);
  const knownIds = new Set(liveThreads.map((thread) => thread.id));
  const pinned = new Set(liveThreads.filter(thread => pinBringsIntoFocus(thread, state)).map(thread => thread.id));
  const focusForest = buildThreadForest(liveThreads.filter(thread =>
    !hiddenIds.has(thread.projectId) || focusAdded.has(thread.id) || pinned.has(thread.id),
  ), { crossProject: true, separate: thread => focusAdded.has(thread.id) || pinned.has(thread.id) });
  return focusForest.filter(({ thread }) => pinned.has(thread.id) || (
    (focusAdded.has(thread.id) || !thread.parentThreadId || !knownIds.has(thread.parentThreadId)) &&
    inFocusQueue(thread, state, state.showPersonalThreads && personalProjectIds.has(thread.projectId))));
}

// The host may remount the sidebar between Compose and the new thread.
let hiddenComposeIntent: { projectId: string; previousThreadId: string | null; startedAt: number } | null = null;
const workspaceTabs = ["focus", "projects", "history"] as const;
type WorkspaceTab = typeof workspaceTabs[number];
const workspaceTabLabels: Record<WorkspaceTab, string> = { focus: "Focus", projects: "Projects", history: "History" };
function isWorkspaceTab(value: string): value is WorkspaceTab {
  return workspaceTabs.some(tab => tab === value);
}
function WorksetThreadList({ activeThreadId, onNavigate }: PluginThreadListProps): ReactElement {
  const { projects, status, threads } = experimental_useSidebarThreads();
  const actions = experimental_useSidebarThreadActions();
  const visibility = useProjectVisibility();
  const useStatusIcons = visibility.state?.threadIndicators === "icons";
  const sdk = useSdk();
  useEffect(() => {
    const intent = hiddenComposeIntent;
    if (!intent || !activeThreadId || activeThreadId === intent.previousThreadId) return;
    if (Date.now() - intent.startedAt > 30 * 60_000) {
      hiddenComposeIntent = null;
      return;
    }
    // Use the host's selected thread ID, not the URL or the next background arrival.
    const controller = new AbortController();
    void sdk.threads.get({ threadId: activeThreadId, signal: controller.signal }).then(thread => {
      if (controller.signal.aborted || hiddenComposeIntent !== intent) return;
      hiddenComposeIntent = null;
      if (thread.projectId === intent.projectId && thread.createdAt >= intent.startedAt &&
          !thread.parentThreadId && thread.archivedAt === null && thread.visibility === "visible") {
        void visibility.setFocusMembership(thread.id, true);
      }
    }, () => {
      if (!controller.signal.aborted && hiddenComposeIntent === intent) hiddenComposeIntent = null;
    });
    return () => controller.abort();
  }, [activeThreadId, sdk]);
  const [tab, setTab] = useState<WorkspaceTab>("focus");
  const [dropRevision, setDropRevision] = useState(0);
  const [drop, setDrop] = useState<{ id: string; pinned: boolean; order: string[]; saved?: boolean } | null>(null);
  const observedPin = drop && threads.find(thread => thread.id === drop.id)?.isPinned;
  useEffect(() => {
    if (!drop?.saved) return;
    if (observedPin === drop.pinned) { setDrop(null); return; }
    // A native pin notification may arrive after the order RPC completes.
    const timer = setTimeout(() => setDrop(current => current === drop ? null : current), 2000);
    return () => clearTimeout(timer);
  }, [drop, observedPin]);
  const [historyOpened, setHistoryOpened] = useState(false);
  const [historyId, setHistoryId] = useState<string | null>(null);
  const scrollRoot = useRef<HTMLDivElement>(null);
  const tabScroll = useRef<Record<WorkspaceTab, number>>({ focus: 0, projects: 0, history: 0 });
  const projectScroll = useRef<{ top: number; trigger: HTMLButtonElement } | null>(null);
  const historyProject = projects.find(project => project.id === historyId);
  const showingHistory = historyProject !== undefined;
  const scrollHost = () => scrollRoot.current?.closest<HTMLElement>('[data-sidebar="content"]');

  function selectTab(value: string) {
    if (!isWorkspaceTab(value) || value === tab) return;
    tabScroll.current[tab] = scrollHost()?.scrollTop ?? 0;
    if (value === "history") setHistoryOpened(true);
    setTab(value);
  }

  function openHistory(projectId: string, trigger: HTMLButtonElement) {
    projectScroll.current = { top: scrollHost()?.scrollTop ?? 0, trigger };
    tabScroll.current.projects = 0;
    setHistoryId(projectId);
  }

  function closeProjectHistory() {
    tabScroll.current.projects = projectScroll.current?.top ?? 0;
    setHistoryId(null);
  }

  useLayoutEffect(() => {
    const host = scrollRoot.current?.closest<HTMLElement>('[data-sidebar="content"]');
    if (host) host.scrollTop = tabScroll.current[tab];
    if (tab === "projects" && !showingHistory && projectScroll.current) {
      projectScroll.current.trigger.focus({ preventScroll: true });
      projectScroll.current = null;
    }
  }, [tab, showingHistory]);
  const focusToolbar = useRef<HTMLElement>(null);
  const [focusExpandedIds, setFocusExpandedIds] = useState<ReadonlySet<string>>(() => new Set());
  const revealFocusBranch = useCallback((id: string) => {
    setFocusExpandedIds(current => current.has(id) ? current : new Set([...current, id]));
  }, []);
  const focusExpansion: FocusExpansion = {
    expandedIds: focusExpandedIds,
    removedIds: new Set(visibility.state?.focusRemoved),
    reveal: revealFocusBranch,
    toggle: (node) => setFocusExpandedIds((current) => toggleFocusBranch(node, current)),
  };
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = globalThis.setInterval(() => setNow(Date.now()), 5_000);
    return () => globalThis.clearInterval(timer);
  }, []);


  const threadsContentId: string = useId();
  const lastProjects = useRef<string | null>(null);
  // Persist admitted pins before a later native Unpin removes the pin signal.
  // Deduplicate repeated renders (including pending/error updates) per snapshot.
  const lastAdmissions = useRef<string | null>(null);
  useEffect(() => {
    const state = visibility.state;
    if (status !== "ready" || !state) return;
    const live = threads.filter(thread => !thread.isHidden && !thread.isArchived);
    const added = new Set(state.focusAdded);
    const pins = live.filter(thread => !added.has(thread.id) && pinBringsIntoFocus(thread, state))
      .map(({ id, pinnedAt }) => ({ id, pinnedAt }));
    const migrate = state.showPersonalThreads && !state.personalFocusMigrated;
    if (!migrate && !pins.length) {
      lastAdmissions.current = null;
      return;
    }
    const signature = JSON.stringify([state.revision, pins, migrate]);
    if (lastAdmissions.current === signature) return;
    lastAdmissions.current = signature;
    if (migrate) {
      const personal = new Set(projects.filter(project => project.isPersonal).map(project => project.id));
      const ids = getFocusRoots(live, state, personal)
        .filter(({ thread }) => personal.has(thread.projectId) && thread.createdAt < (state.focusSince ?? Infinity))
        .map(({ thread }) => thread.id);
      void visibility.migratePersonalFocus(ids);
    }
    if (pins.length) void visibility.rememberFocusPins(pins);
  }, [status, projects, threads, visibility]);
  const projectKey: string = JSON.stringify(projects.map((project) => project.id));

  useEffect(() => {
    if (status !== "ready" || visibility.state === null || projectKey === lastProjects.current) return;
    lastProjects.current = projectKey;
    void visibility.syncProjects();
  }, [status, projectKey, visibility.state, visibility.syncProjects]);

  if (status === "loading" || (visibility.loading && visibility.state === null)) {
    return <p role="status" className="px-3 py-4 text-sm text-muted-foreground">Loading projects…</p>;
  }
  if (status === "error") {
    return <SidebarErrorNotice message="Workset could not load the sidebar thread data." />;
  }
  if (visibility.state === null) {
    return <SidebarErrorNotice message={visibility.error ?? "Project preferences are unavailable. Reconnect or contact the maintainer."} />;
  }

  const state = visibility.state;
  const sectionNamesByProject = new Map(state.projectSections.flatMap(section => section.projectIds.map(id => [id, section.name] as const)));
  const hiddenIds: ReadonlySet<string> = new Set(state.hiddenProjectIds);
  // Threads started without a project belong to bb’s built-in Personal project.
  const personalProjectIds: ReadonlySet<string> = new Set(projects.filter((project) => project.isPersonal).map((project) => project.id));
  const personalProjectId = personalProjectIds.values().next().value;
  const workspaceProjects = projects.map(project => project.isPersonal ? { ...project, name: personalProjectName } : project);
  const projectNames = new Map(projects.map(({ id, name, isPersonal }) => [id, isPersonal ? personalProjectName : name]));
  const visibleProjects: PluginSidebarProject[] = orderProjects(workspaceProjects.filter((project) => !hiddenIds.has(project.id)), state.projectOrder);
  const hiddenProjects: PluginSidebarProject[] = orderProjects(workspaceProjects.filter((project) => hiddenIds.has(project.id)), [...state.hiddenProjectIds].reverse());
  const visibleProjectIds: ReadonlySet<string> = new Set(visibleProjects.map((project) => project.id));
  const liveThreads = threads.filter((thread) => !thread.isHidden && !thread.isArchived);
  const projectActivity = new Map<string, number>();
  for (const { projectId, latestAttentionAt } of liveThreads) {
    projectActivity.set(projectId, Math.max(projectActivity.get(projectId) ?? -Infinity, latestAttentionAt));
  }
  const pickerProjects = new Map(visibleProjects.filter(project => !project.isPersonal).map(project => [project.id, project]));
  const assignedPickerIds = new Set(state.projectSections.flatMap(section => section.projectIds));
  const pickerGroups = [
    { id: null, name: "Project", projectIds: [...new Set([...state.unassignedProjectOrder, ...pickerProjects.keys()])].filter(id => !assignedPickerIds.has(id)) },
    ...state.projectSections,
  ].map(section => {
    const entries = section.projectIds.flatMap(id => pickerProjects.get(id) ?? []);
    if (state.projectSortMode === "activity") entries.sort((a, b) => (projectActivity.get(b.id) ?? -Infinity) - (projectActivity.get(a.id) ?? -Infinity) || 0);
    return { key: section.id ?? "unassigned", label: section.name, projects: entries };
  });
  pickerGroups.push({ key: "hidden", label: "Hidden", projects: hiddenProjects.filter(project => !project.isPersonal) });
  const forest = buildThreadForest(liveThreads.filter((thread) => visibleProjectIds.has(thread.projectId))
    .sort(compareThreadsByAttentionDescending), { separate: () => false });
  const focusRoots = getFocusRoots(liveThreads, state, personalProjectIds);
  const focusEntries = focusRoots.map(node => ({ ...node.thread, name: node.thread.displayTitle, node }));
  const focusById = new Map(focusEntries.map(entry => [entry.id, entry]));
  const pinnedIds = new Set(focusEntries.filter(entry => drop?.id === entry.id ? drop.pinned : entry.isPinned).map(entry => entry.id));
  const pinRank = new Map((drop?.pinned ? drop.order : state.focusPinnedOrder).map((id, index) => [id, index]));
  const pinnedThreads = focusEntries.filter(entry => pinnedIds.has(entry.id)).sort((a, b) =>
    (pinRank.get(a.id) ?? Infinity) - (pinRank.get(b.id) ?? Infinity) ||
    (b.pinnedAt ?? 0) - (a.pinnedAt ?? 0) || a.id.localeCompare(b.id));
  const manual = state.focusSortMode === "custom";
  const grouped = state.focusSortMode === "project";
  const focusProjects = [
    ...new Set([...state.unassignedProjectOrder, ...state.projectOrder].filter(id => !assignedPickerIds.has(id))),
    ...state.projectSections.flatMap(section => section.projectIds),
  ];
  const queueDrop = manual && drop && !drop.pinned ? drop : null;
  const topThreads = sortFocus(applyFocusOrder(focusEntries.filter(entry => !pinnedIds.has(entry.id)),
    queueDrop?.order ?? state.focusOrder), state.focusSortMode, focusProjects);
  const slotCache = new Map<string, { beforeId: string | null; projectId?: string }>();
  const automaticSlot = manual ? undefined : (id: string) => {
    const cached = slotCache.get(id);
    if (cached) return cached;
    const entry = focusById.get(id);
    if (!entry) return { beforeId: null };
    const queue = sortFocus([...topThreads, entry], state.focusSortMode, focusProjects);
    const slot = { beforeId: queue[queue.indexOf(entry) + 1]?.id ?? null, projectId: grouped ? entry.projectId : undefined };
    slotCache.set(id, slot);
    return slot;
  };
  function dropThread(id: string, before: string | null, pinned: boolean) {
    const entry = focusById.get(id);
    if (!entry) return Promise.resolve(false);
    const list = pinned ? pinnedThreads : topThreads;
    const transfer = pinned !== entry.isPinned;
    if (!pinned && !manual && !transfer) return Promise.resolve(false);
    const order = moveFocus(transfer ? [...list, entry] : list, id, before).map(item => item.id);
    const next = { id, pinned, order };
    setDrop(next);
    setDropRevision(value => value + 1);
    const request = pinned
      ? transfer ? visibility.pinFocusThread(id, order) : visibility.setFocusPinnedOrder(order)
      : transfer ? visibility.unpinFocusThread(id, manual ? order : undefined) : visibility.setFocusOrder(order);
    return request.then(saved => {
      if (!saved) setDropRevision(value => value + 1);
      setDrop(current => current === next ? (saved && transfer ? { ...next, saved } : null) : current);
      return saved;
    });
  }
  const topThreadIds = new Set(topThreads.map(entry => entry.id));
  const focusIds = new Set(focusById.keys());
  const focusMembership: FocusMembership = (thread) => ({
    included: focusIds.has(thread.id),
    pending: visibility.pending,
    set: (included) => visibility.setFocusMembership(thread.id, included, thread.isPinned),
  });
  const hasLiveFocus = focusEntries.length > 0;
  const startFocusThread = (projectId?: string) => {
    if (projectId && hiddenIds.has(projectId)) {
      hiddenComposeIntent = { projectId, startedAt: Date.now(), previousThreadId: activeThreadId };
    }
    actions.openNewThread({ projectId, focusPrompt: true });
    onNavigate();
  };
  const projectRoots = new Map<string, SidebarThreadNode[]>();
  for (const node of forest) {
    const roots = projectRoots.get(node.thread.projectId) ?? [];
    roots.push(node);
    projectRoots.set(node.thread.projectId, roots);
  }

  function renderOrdinary(project: PluginSidebarProject, dragHandleProps: ProjectDragHandleProps, sectionCollapsed: boolean): ReactElement {
    return <ProjectSection project={project} dragHandleProps={dragHandleProps} sectionCollapsed={sectionCollapsed} threads={projectRoots.get(project.id) ?? []} visibility={visibility} focusMembership={focusMembership} activeThreadId={activeThreadId} onNavigate={onNavigate} onViewHistory={trigger => openHistory(project.id, trigger)} />;
  }
  return (
    <UseStatusIcons.Provider value={useStatusIcons}>
    <div ref={scrollRoot} data-project-order-scroll="" data-workspace-tab={tab} className="min-h-full min-w-0 ps-2 pb-3" style={{ paddingInlineEnd: "max(0px, calc(var(--spacing) * 2 - var(--bb-sidebar-scrollbar-lane, 0px)))" }}>
      <style>{`
        [data-sidebar="content"]:has([data-project-order-scroll]) { scrollbar-gutter: auto; }
        [data-sidebar="content"]:has([data-workspace-tab="history"]) { scrollbar-width: none; --bb-sidebar-scrollbar-lane: 0px; }
        [data-sidebar="content"]:has([data-workspace-tab="history"])::-webkit-scrollbar { display: none; }
        /* The native rail already provides New thread in the sidebar header. */
        body:has([data-nav-rail-item]) [data-workspace-toolbar] [data-focus-new-thread] { display: none; }
        [data-workspace-toolbar] button { position: relative; }
        [data-workspace-toolbar] button::before {
          content: "";
          position: absolute;
          inset: calc(var(--spacing) * -2) 0 0;
        }
        [data-toolbar-bottom-gap] button::before { bottom: calc(var(--spacing) * -2); }
        [data-workspace-toolbar="focus"] > button::before { content: none; }
        @media (prefers-reduced-motion: no-preference) {
          [data-focus-root="idle"] > [data-focus-motion] {
            transition: translate 140ms cubic-bezier(0.23, 1, 0.32, 1);
          }
        }
      `}</style>
      {useStatusIcons ? <style key="status-marker-motion">{statusMarkerMotionCss}</style> : null}
      <Tabs value={tab} onValueChange={selectTab} activationMode="manual">
        <div className="sticky top-0 z-30 flex bg-sidebar">
          <TabsList aria-label="Workset" className="w-full">
            {workspaceTabs.map(value => <TabsTrigger key={value} value={value} className="min-w-0 flex-1"
              onClick={event => { if (event.detail > 0) event.currentTarget.blur(); }}>
              {workspaceTabLabels[value]}
            </TabsTrigger>)}
          </TabsList>
        </div>
        <TabsContent value="focus" forceMount hidden={tab !== "focus"}>
          <DropSettle kind="focus" layout={String(dropRevision)} lead={drop ? `thread:${drop.id}` : undefined}>
          <FocusRowPresence projects={topThreads}>
            {visibleRows => <FocusRowPresence projects={pinnedThreads}>
            {pinnedRows => {
              const reducedMotion = typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
              const retainFocus = !reducedMotion && [...visibleRows, ...pinnedRows].some(({ exiting }) => exiting);
              if (!hasLiveFocus && !retainFocus) return (
                <div className="flex flex-col items-center gap-2 px-4 py-8 text-center">
                  <p className="text-sm font-medium text-foreground">No threads in Focus</p>
                  <p className="text-xs text-muted-foreground">
                    {state.autoAddThreads ? "New threads appear here. " : ""}
                    Add existing threads from Projects or History.
                  </p>
                  <FocusProjectPicker key={tab} labeled active={tab === "focus"} groups={pickerGroups}
                    personalProjectId={personalProjectId} onPick={startFocusThread} />
                </div>
              );
              return <>
                <section data-focus-root={drop ? "landing" : "idle"} id={threadsContentId} aria-label="Focus" inert={!hasLiveFocus} className="flex flex-col gap-2">
                  {pinnedRows.some(({ item }) => !topThreadIds.has(item.id)) ? <>
                    <section data-focus-pins="" aria-label="Pinned">
                      <h2 className="flex min-h-[26px] items-center gap-1 px-2 text-xs leading-[18px] text-muted-foreground/70">
                        <Icon name="Pin" aria-hidden="true" className="size-4 shrink-0" />
                        Pinned
                      </h2>
                      <FocusOrder projects={pinnedThreads} visibleRows={pinnedRows.filter(({ item }) => !topThreadIds.has(item.id))} pending={visibility.pending}
                          destination="queue" movingId={drop?.id} automaticSlot={automaticSlot}
                          transfer={(id, before) => dropThread(id, before, false)}
                          move={(id, before) => dropThread(id, before, true)}
                          render={({ node }, focusDragHandle) => <ThreadRow node={node} inFocus focusNow={now}
                            focusDragHandle={focusDragHandle} focusMembership={focusMembership}
                            focusProjectNames={projectNames} focusExpansion={focusExpansion} activeThreadId={activeThreadId} onNavigate={onNavigate} />} />
                    </section>
                    <div data-focus-motion="pins-divider" role="separator" className="border-t border-sidebar-border/25" />
                  </> : null}
                  <header data-focus-motion="sort" ref={focusToolbar} data-workspace-toolbar="focus" data-toolbar-bottom-gap="" className="flex min-h-[26px] items-stretch">
                    <FocusSortMenu pending={visibility.pending} mode={state.focusSortMode}
                      onSort={mode => { void visibility.setFocusSortMode(mode); }} />
                    <div className="flex shrink-0 items-stretch gap-1">
                      {focusRoots.some(node => node.children.length > 0 && focusExpandedIds.has(node.thread.id)) ? (
                        <SidebarTooltip label="Collapse all subthreads">
                          <button
                            type="button"
                            aria-label="Collapse all subthreads"
                            aria-controls={threadsContentId}
                            className={`flex shrink-0 cursor-pointer items-center rounded p-1 ${sectionIconColor} outline-none ring-sidebar-ring focus-visible:ring-2`}
                            onClick={() => {
                              focusToolbar.current?.querySelector("button")?.focus();
                              setFocusExpandedIds(new Set());
                            }}
                          >
                            <BulkFoldIcon collapse />
                          </button>
                        </SidebarTooltip>
                      ) : null}
                      <FocusProjectPicker key={tab} active={tab === "focus"} groups={pickerGroups} personalProjectId={personalProjectId}
                        onPick={startFocusThread} />
                    </div>
                  </header>
                  <div data-focus-motion="queue-divider" role="separator" className="border-t border-sidebar-border/25" />
                  <div data-focus-queue="" className={topThreads.length ? undefined : "min-h-12"}>
                    <FocusOrder projects={topThreads} visibleRows={visibleRows.filter(({ item }) => !pinnedIds.has(item.id))} pending={visibility.pending}
                      destination="pins" movingId={drop?.id} reorder={manual}
                      group={grouped ? item => ({ id: item.projectId, name: projectNames.get(item.projectId) ?? "Project" }) : undefined}
                      transfer={(id, before) => dropThread(id, before, true)}
                      move={(id, before) => dropThread(id, before, false)}
                      render={({ node }, focusDragHandle) => <ThreadRow node={node} inFocus focusNow={now}
                        focusDragHandle={focusDragHandle} focusMembership={focusMembership}
                        focusProjectNames={projectNames} focusExpansion={focusExpansion} focusSortMode={state.focusSortMode} activeThreadId={activeThreadId} onNavigate={onNavigate} />} />
                  </div>
                </section>
              </>;
            }}
          </FocusRowPresence>}
          </FocusRowPresence>
          </DropSettle>
        </TabsContent>
        <TabsContent value="projects" forceMount hidden={tab !== "projects"}>
          <div hidden={showingHistory}>
            <ProjectSections projects={visibleProjects} hiddenProjects={hiddenProjects} activity={projectActivity}
              visibility={visibility} render={renderOrdinary}
              renderHidden={(project, dragHandle, rowProps) => <HiddenProjectRow key={project.id} project={project} dragHandle={dragHandle} rowProps={rowProps}
                visibility={visibility} onNavigate={onNavigate} sectionName={sectionNamesByProject.get(project.id)}
                onNewThreadInFocus={project => { hiddenComposeIntent = { projectId: project.id, startedAt: Date.now(), previousThreadId: activeThreadId }; }} />} />
          </div>
          {historyProject ? (
            <ProjectHistory key={historyProject.id} projectId={historyProject.id} name={historyProject.isPersonal ? personalProjectName : historyProject.name}
              activeThreadId={activeThreadId} onNavigate={onNavigate}
              onBack={closeProjectHistory}
              activeRows={(projectRoots.get(historyProject.id) ?? []).map(node => <ThreadRow key={node.thread.id} activeThreadId={activeThreadId}
                onNavigate={onNavigate} node={node} inProjectGroup focusMembership={focusMembership} />)}
              onRestore={async thread => {
                await sdk.threads.unarchive({ threadId: thread.id });
                if (!thread.parentThreadId && state.focusSince !== null && thread.createdAt >= state.focusSince &&
                    !state.focusAdded.includes(thread.id) && !state.focusOrder.includes(thread.id) && !state.focusRemoved.includes(thread.id)) {
                  await visibility.setFocusMembership(thread.id, false);
                }
              }} />
          ) : null}
        </TabsContent>
        <TabsContent value="history" forceMount hidden={tab !== "history"}>
            {historyOpened ? <HistoryFeed hiddenProjectIds={hiddenIds}
              renderRow={(node, expansion, now) => <ThreadRow key={node.thread.id} node={node} inFocus inHistory
                focusNow={now} focusProjectNames={projectNames} focusExpansion={expansion}
                activeThreadId={activeThreadId} onNavigate={onNavigate} />} /> : null}
        </TabsContent>
      </Tabs>
      {visibility.error !== null ? <SidebarErrorNotice message={visibility.error} /> : null}
    </div>
    </UseStatusIcons.Provider>
  );
}

export default definePluginApp((app) => {
  app.slots.settingsSection({
    id: "focus-behavior",
    component: FocusSettings,
  });
  app.slots.settingsSection({
    id: "thread-indicators",
    component: ThreadIndicatorSettings,
  });
  app.slots.settingsSection({
    id: "project-thread-limit",
    component: ProjectThreadSettings,
  });
  app.slots.experimental_threadAction({
    id: "focus",
    title: "Focus",
    icon: "Zap",
    // The native Pin action is in State at order 20.
    group: "1_state",
    order: 19,
    useData() {
      const visibility = useProjectVisibility();
      const { status, projects, threads } = experimental_useSidebarThreads();
      if (status !== "ready" || visibility.state === null) return null;
      const liveThreads = threads.filter(thread => !thread.isHidden && !thread.isArchived);
      const personalProjectIds = new Set(projects.filter(project => project.isPersonal).map(project => project.id));
      const roots = getFocusRoots(liveThreads, visibility.state, personalProjectIds);
      return {
        liveIds: new Set(liveThreads.map(thread => thread.id)),
        pinnedIds: new Set(liveThreads.filter(thread => thread.isPinned).map(thread => thread.id)),
        focusIds: new Set(roots.map(({ thread }) => thread.id)),
        setMembership: visibility.setFocusMembership,
        pending: visibility.pending,
      };
    },
    item({ thread, data }) {
      if (!data?.liveIds.has(thread.id)) return null;
      const included = data.focusIds.has(thread.id);
      return {
        label: included ? "Remove from Focus" : "Add to Focus",
        icon: "Zap",
        disabled: data.pending,
        run: () => data.setMembership(thread.id, !included, data.pinnedIds.has(thread.id)),
      };
    },
  });
  app.slots.experimental_threadList({
    id: "workset",
    title: "Workset",
    description: "A sidebar with Focus, Projects, and History.",
    component: (props) => (
      <TooltipProvider>
        <WorksetThreadList {...props} />
      </TooltipProvider>
    ),
  });
});
