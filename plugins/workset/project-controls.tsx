import { useRef, useState, type ComponentPropsWithoutRef, type ReactElement, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Drawer } from "vaul";
import type { PluginSidebarProject } from "@get-bb/plugin-sdk/app";
import { experimental_useSidebarThreadActions, useSdk } from "@get-bb/plugin-sdk/app";
import type { ProjectVisibilityController } from "./use-project-visibility";
import type { ProjectDragHandleProps } from "./project-order";
import { useProjectContextMenu } from "./hooks/useProjectContextMenu";
import { useProjectLongPress } from "./hooks/useProjectLongPress";
import { usePortalScopeProps } from "./lib/portal-scope";
import { Icon } from "./ui/icon";
import { SidebarTooltip } from "./ui/tooltip";

// Mirrors the host dropdown menu item styling so plugin menus match native BB menus.
const menuItemBaseClass = "flex w-full cursor-pointer items-center gap-2 rounded-sm px-2 py-[0.3125rem] text-left hover:bg-state-hover hover:text-foreground disabled:pointer-events-none disabled:opacity-50";
const visibilityButtonClass = "flex size-6 shrink-0 cursor-pointer items-center justify-center rounded transition-opacity duration-150 ease-out motion-reduce:transition-none text-subtle-foreground outline-none ring-sidebar-ring hover:text-foreground focus-visible:ring-2 disabled:cursor-default";

interface HostHistoryState {
  idx?: number;
}

// shortcut: the plugin SDK has no route to a project's settings page (`toProject` opens the
// new-thread composer), so this drives the host's React Router browser history directly.
// Replace with an SDK navigation call once bb exposes one.
function openProjectSettings(projectId: string): void {
  const current: HostHistoryState | null = window.history.state as HostHistoryState | null;
  const state = { usr: null, key: Math.random().toString(36).slice(2, 10), idx: (current?.idx ?? 0) + 1 };
  window.history.pushState(state, "", `/settings/projects/${encodeURIComponent(projectId)}`);
  window.dispatchEvent(new PopStateEvent("popstate", { state }));
}

interface ProjectControlsProps {
  children: ReactElement;
  project: PluginSidebarProject;
  hidden?: boolean;
  onNewThreadInFocus?: (project: PluginSidebarProject) => void;
  visibility: ProjectVisibilityController;
  onNavigate: () => void;
}

export function ProjectControls({ children, project, hidden = false, visibility, onNavigate, onNewThreadInFocus }: ProjectControlsProps): ReactElement {
  const actions = experimental_useSidebarThreadActions();
  const sdk = useSdk();
  const [renaming, setRenaming] = useState<boolean>(false);
  const [name, setName] = useState<string>(project.name);
  const [renamePending, setRenamePending] = useState<boolean>(false);
  const [renameError, setRenameError] = useState<string | null>(null);
  // Escape unmounts the focused input; this keeps a removal-triggered blur from saving.
  const renameCancelled: RefObject<boolean> = useRef<boolean>(false);
  const portalScopeProps = usePortalScopeProps();
  const menu = useProjectContextMenu();
  const [sheetOpen, setSheetOpen] = useState(false);
  const sheetTrigger = useRef<HTMLElement | null>(null);
  const longPress = useProjectLongPress((trigger) => {
    menu.close();
    sheetTrigger.current = trigger;
    setSheetOpen(true);
  });

  function closeMenu(): void {
    menu.close();
    setSheetOpen(false);
    setRenaming(false);
  }

  const menuItemClass = `${menuItemBaseClass} ${sheetOpen ? "min-h-11 text-sm" : "text-xs"}`;
  const menuItems = (
    <>
    <button
      className={menuItemClass}
      onClick={() => {
        closeMenu();
        if (hidden && onNewThreadInFocus) {
          onNewThreadInFocus(project);
        }
        actions.openNewThread({ projectId: project.id, focusPrompt: true });
        onNavigate();
      }}
      type="button"
    >
      <Icon name="MessageSquarePlus" aria-hidden="true" className="size-4 shrink-0" />
      New thread
    </button>
    <button
      className={menuItemClass}
      disabled={visibility.pending}
      onClick={() => { closeMenu(); void (hidden ? visibility.showProject(project.id) : visibility.hideProject(project.id)); }}
      type="button"
    >
      <Icon name={hidden ? "Eye" : "EyeOff"} aria-hidden="true" className="size-4 shrink-0" />
      {hidden ? "Show in list" : "Hide from list"}
    </button>
    {!project.isPersonal ? <>
    <div role="separator" className="my-1 border-t border-border" />
    <button
      className={menuItemClass}
      onClick={() => {
        closeMenu();
        openProjectSettings(project.id);
        onNavigate();
      }}
      type="button"
    >
      <Icon name="Settings" aria-hidden="true" className="size-4 shrink-0" />
      Project settings
    </button>
    {renaming ? (
      <div className="my-1 flex flex-col gap-2 px-2">
        <input
          aria-label="Project name"
          autoFocus
          className="w-full select-text rounded-md border border-input bg-background px-2 py-1 text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
          disabled={renamePending}
          value={name}
          onChange={(event) => setName(event.target.value)}
          onKeyDown={(event) => {
            // Enter commits through blur so saving has a single path.
            if (event.key === "Enter") event.currentTarget.blur();
            if (event.key === "Escape") {
              event.stopPropagation();
              renameCancelled.current = true;
              setRenaming(false);
            }
          }}
          onBlur={() => {
            const nextName: string = name.trim();
            if (renameCancelled.current || nextName.length === 0 || nextName === project.name) {
              setRenaming(false);
              return;
            }
            setRenamePending(true);
            setRenameError(null);
            sdk.projects.update({ projectId: project.id, name: nextName }).then(() => {
              setRenaming(false);
              closeMenu();
            }, (cause: unknown) => {
              setRenameError(cause instanceof Error ? cause.message : "Unknown error.");
            }).finally(() => setRenamePending(false));
          }}
        />
        {renameError === null ? null : <p role="alert" className="text-xs text-destructive">Could not rename this project. {renameError}</p>}
      </div>
    ) : (
      <button className={menuItemClass} type="button" onClick={() => {
        renameCancelled.current = false;
        setName(project.name);
        setRenameError(null);
        setRenaming(true);
      }}>
        <Icon name="Edit" aria-hidden="true" className="size-4 shrink-0" />
        Rename
      </button>
    )}
    <div role="separator" className="my-1 border-t border-border" />
    <button
      className={`${menuItemClass} text-destructive hover:text-destructive`}
      onClick={() => {
        closeMenu();
        // The SDK exposes no host confirmation for project deletion, and it removes every thread.
        if (!window.confirm(`Remove "${project.name}" and all its threads? This cannot be undone.`)) return;
        sdk.projects.delete({ projectId: project.id }).catch((cause: unknown) => {
          const message: string = cause instanceof Error ? cause.message : "Unknown error.";
          window.alert(`Could not remove "${project.name}". ${message}`);
        });
      }}
      type="button"
    >
      <Icon name="Trash2" aria-hidden="true" className="size-4 shrink-0" />
      Remove
    </button>
    </> : null}
    </>
  );
  return (
    <div
      className="flex h-full min-w-0 flex-1 items-center gap-1 max-md:[-webkit-touch-callout:none]"
      onPointerDownCapture={longPress.start}
      onPointerMoveCapture={longPress.move}
      onPointerUpCapture={longPress.end}
      onPointerCancelCapture={longPress.end}
      onClickCapture={(event) => {
        if (!longPress.suppressClick.current || event.detail === 0 || !event.currentTarget.contains(event.target as Node)) return;
        event.preventDefault();
        event.stopPropagation();
      }}
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
        // Mobile browsers can emit their own contextmenu during the same touch hold.
        if (longPress.touchContext.current || sheetOpen) return;
        const rect = event.currentTarget.getBoundingClientRect();
        const trigger = event.target instanceof Element ? event.target.closest("button") : null;
        menu.open(
          event.clientX || event.clientY
            ? { x: event.clientX, y: event.clientY }
            : { x: rect.left + 8, y: rect.bottom },
          trigger ?? event.currentTarget.querySelector("button"),
        );
      }}
      onKeyDown={(event) => {
        if (!(event.key === "ContextMenu" || (event.shiftKey && event.key === "F10"))) return;
        if (!(event.target instanceof HTMLElement) || !event.currentTarget.contains(event.target)) return;
        event.preventDefault();
        const rect = event.target.getBoundingClientRect();
        menu.open({ x: rect.left + 8, y: rect.bottom }, event.target);
      }}
    >
      {children}
      {menu.isOpen ? createPortal(
        <div {...portalScopeProps} ref={menu.panelRef} role="dialog" aria-label={`Actions for ${project.name}`} onContextMenu={(event) => event.stopPropagation()} className="fixed z-50 min-w-32 max-w-[calc(100vw-1rem)] max-h-[calc(100dvh-1rem)] overflow-auto rounded-md border border-border bg-popover p-1 text-popover-foreground shadow-md animate-in fade-in-0 slide-in-from-left-2 motion-reduce:animate-none">
          {menuItems}
        </div>, document.body) : null}
      <Drawer.Root open={sheetOpen} onOpenChange={(open) => { if (!open) closeMenu(); }}>
        <Drawer.Portal>
          <Drawer.Overlay {...portalScopeProps} className="fixed inset-0 z-[80] bg-black/50" />
          <Drawer.Content
            {...portalScopeProps}
            className="fixed inset-x-0 bottom-0 z-[81] flex max-h-[85dvh] flex-col rounded-t-2xl border-t border-border bg-popover text-popover-foreground outline-none"
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              sheetTrigger.current?.focus({ preventScroll: true });
            }}
            onEscapeKeyDown={(event) => { if (renaming) event.preventDefault(); }}
            onContextMenu={(event) => event.stopPropagation()}
          >
            <div aria-hidden="true" className="mx-auto mt-2 h-1 w-9 shrink-0 rounded-full bg-muted-foreground/40" />
            <Drawer.Title className="truncate px-4 py-2 text-sm font-medium">{project.name}</Drawer.Title>
            <Drawer.Description className="sr-only">Project actions</Drawer.Description>
            <div className="min-h-0 overflow-y-auto px-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]">{menuItems}</div>
          </Drawer.Content>
        </Drawer.Portal>
      </Drawer.Root>
      {!hidden ? <>
      <SidebarTooltip label="Hide from list">
        <button
          aria-label={`Hide ${project.name}`}
          className={`${visibilityButtonClass} [@media(hover:hover)]:pointer-events-none [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/project:pointer-events-auto [@media(hover:hover)]:group-hover/project:opacity-100 focus-visible:opacity-100`}
          disabled={visibility.pending}
          onClick={() => { menu.close(); void visibility.hideProject(project.id); }}
          type="button"
        >
          <Icon name="EyeOff" aria-hidden="true" className="size-4" />
        </button>
      </SidebarTooltip>
      <SidebarTooltip label="New thread">
        <button
          aria-label={`New thread in ${project.name}`}
          className={`${visibilityButtonClass} -mr-1 [@media(hover:hover)]:pointer-events-none [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/project:pointer-events-auto [@media(hover:hover)]:group-hover/project:opacity-100 focus-visible:opacity-100`}
          type="button"
          onClick={() => {
            menu.close();
            actions.openNewThread({ projectId: project.id, focusPrompt: true });
            onNavigate();
          }}
        >
          <Icon name="MessageSquarePlus" aria-hidden="true" className="size-4" />
        </button>
      </SidebarTooltip>
      </> : null}
    </div>
  );
}

interface HiddenProjectRowProps {
  onNewThreadInFocus: (project: PluginSidebarProject) => void;
  project: PluginSidebarProject;
  sectionName?: string;
  onNavigate: () => void;
  visibility: ProjectVisibilityController;
  dragHandle: ProjectDragHandleProps;
  rowProps: ComponentPropsWithoutRef<"li">;
}

export function HiddenProjectRow({ project, visibility, sectionName, onNavigate, onNewThreadInFocus, dragHandle, rowProps }: HiddenProjectRowProps): ReactElement {
  return (
    <li {...rowProps} data-project-drop-motion={`project:${project.id}`}>
      <ProjectControls project={project} visibility={visibility} onNavigate={onNavigate} onNewThreadInFocus={onNewThreadInFocus} hidden>
      <button
        {...dragHandle}
        aria-label={`Show ${project.name}`}
        className={`group/project relative flex w-full ${dragHandle.className} items-center gap-2 rounded-md px-2 text-left text-sidebar-foreground h-[var(--bb-sidebar-row-height)] max-md:pointer-coarse:h-[var(--bb-sidebar-row-height-coarse)] outline-none ring-sidebar-ring transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-2 focus-visible:ring-inset disabled:cursor-default disabled:opacity-50`}
        disabled={visibility.pending}
        onClick={() => { void visibility.showProject(project.id); }}
        type="button"
      >
        <Icon name="Folder" aria-hidden="true" className="size-4 shrink-0" />
        <span className="min-w-0 flex-1 truncate text-sm">{project.name}</span>
        {sectionName ? <span className="max-w-[45%] shrink-0 truncate text-xs text-muted-foreground/70 transition-opacity duration-150 ease-out motion-reduce:transition-none [@media(hover:hover)]:-mr-6 group-hover/project:opacity-0 group-focus-visible/project:opacity-0">from {sectionName}</span> : null}
        <SidebarTooltip label="Show in list" disabled={visibility.pending}>
          <span className="flex size-4 shrink-0 items-center text-subtle-foreground hover:text-foreground transition-opacity duration-150 ease-out motion-reduce:transition-none [@media(hover:hover)]:opacity-0 group-hover/project:opacity-100 group-focus-visible/project:opacity-100">
            <Icon name="Eye" aria-hidden="true" className="size-4" />
          </span>
        </SidebarTooltip>
      </button>
      </ProjectControls>
  </li>
);
}
