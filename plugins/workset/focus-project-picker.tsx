import { useRef, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { Command } from "cmdk";
import { useRpc, useSdk, type PluginSidebarProject } from "@get-bb/plugin-sdk/app";
import { usePortalScopeProps } from "./lib/portal-scope";
import { findLocalPickerHost } from "./local-project-picker";
import { sidebarRpcContract } from "./sidebar-rpc";
import { sectionIconColor } from "./sidebar-header";
import { Icon } from "./ui/icon";

export type ProjectPickerGroup = { key: string; label: string; projects: readonly PluginSidebarProject[] };
// Desktop Command/Popover recipes from the bb UI registry, sized for the project picker.
const itemClass = "relative flex cursor-default select-none items-center gap-2 rounded-sm px-2 py-1.5 text-sm outline-none data-[selected=true]:bg-accent data-[selected=true]:text-accent-foreground data-[disabled=true]:pointer-events-none data-[disabled=true]:opacity-50";
const groupClass = "p-1 text-foreground [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-muted-foreground";

export function FocusProjectPicker({ labeled, active, groups, personalProjectId, onPick }: {
  labeled?: boolean;
  active: boolean;
  groups: readonly ProjectPickerGroup[];
  personalProjectId?: string;
  onPick(projectId?: string): void;
}) {
  const scope = usePortalScopeProps();
  const sdk = useSdk();
  const rpc = useRpc<typeof sidebarRpcContract>();
  const trigger = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const picking = useRef(false);
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const matches = groups.map(group => ({ ...group, projects: group.projects.filter(project =>
    project.name.toLocaleLowerCase().includes(normalizedQuery) || group.label.toLocaleLowerCase().includes(normalizedQuery)) }));

  function select(projectId?: string) {
    setOpen(false);
    onPick(projectId);
  }

  async function createProject() {
    if (picking.current) return;
    picking.current = true;
    setPending(true);
    setError(null);
    try {
      const host = await findLocalPickerHost(sdk, new AbortController().signal);
      if (!host) throw new Error("Open bb Desktop on a connected machine to pick a project folder.");
      const { path } = host.picker === "bb"
        ? await sdk.hosts.pickFolder({ hostId: host.id, clientHostId: host.id })
        : await rpc.call("pickLocalFolder", { hostId: host.id });
      if (!path) return;
      const { createdProjectId } = await rpc.call("addProjectFolder", { hostId: host.id, path, sectionId: null });
      select(createdProjectId);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not create project.");
    } finally {
      picking.current = false;
      setPending(false);
    }
  }

  return <Popover.Root open={active && open} onOpenChange={next => {
    if (next) { setQuery(""); setError(null); }
    setOpen(next);
  }}>
    <Popover.Trigger asChild>
      <button ref={trigger} data-focus-new-thread="" type="button" aria-label="New thread" title="New thread" className={`flex shrink-0 cursor-pointer items-center rounded p-1 ${sectionIconColor} outline-none ring-sidebar-ring focus-visible:ring-2`}>
        <Icon name="MessageSquarePlus" aria-hidden="true" className="size-4" />
        {labeled ? <span className="ms-2 text-sm text-foreground">New thread</span> : null}
      </button>
    </Popover.Trigger>
    <Popover.Portal>
      <Popover.Content {...scope} aria-label="Choose a project for the new thread" align="end" sideOffset={4} collisionPadding={8}
        onCloseAutoFocus={event => {
          event.preventDefault();
          trigger.current?.blur();
        }}
        onOpenAutoFocus={event => {
          event.preventDefault();
          if (!window.matchMedia("(pointer: coarse)").matches) input.current?.focus();
        }}
        className="z-50 w-52 max-w-[var(--radix-popover-content-available-width)] overflow-hidden rounded-md border border-border bg-popover text-popover-foreground shadow-md data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 motion-reduce:animate-none">
        <Command label="Projects" shouldFilter={false} className="flex w-full flex-col overflow-hidden rounded-md bg-popover text-popover-foreground">
          <div className="flex items-center border-b border-border px-3">
            <Icon name="Search" aria-hidden="true" className="me-2 size-4 shrink-0 opacity-50" />
            <Command.Input ref={input} value={query} onValueChange={setQuery} placeholder="Search projects" aria-label="Search projects"
              className="h-8 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground" />
          </div>
          <Command.List className="max-h-[min(252px,max(80px,calc(var(--radix-popover-content-available-height)_-_120px)))] overflow-y-auto overflow-x-hidden overscroll-contain">
            {matches.some(group => group.projects.length) ? matches.map(group => group.projects.length > 0 && (
              <Command.Group key={group.key} heading={group.label} className={groupClass}>
                {group.projects.map(project => <Command.Item key={project.id} value={project.id} onSelect={() => select(project.id)} className={itemClass}>
                  <Icon name="Folder" aria-hidden="true" className="size-4 shrink-0" /><span className="truncate">{project.name}</span>
                </Command.Item>)}
              </Command.Group>
            )) : <p className="px-2 py-3 text-center text-xs text-muted-foreground">No projects found.</p>}
          </Command.List>
        </Command>
        <div className="flex flex-col border-t border-border p-1">
          <button type="button" disabled={pending} onClick={() => { void createProject(); }} className={`${itemClass} w-full text-left hover:bg-accent hover:text-accent-foreground focus-visible:bg-accent focus-visible:text-accent-foreground disabled:opacity-50`}>
            <Icon name="FolderPlus" aria-hidden="true" className="size-4 shrink-0" />{pending ? "Opening folder picker…" : "New project"}
          </button>
          <button type="button" disabled={pending} onClick={() => select(personalProjectId)} className={`${itemClass} w-full text-left hover:bg-accent hover:text-accent-foreground focus-visible:bg-accent focus-visible:text-accent-foreground disabled:opacity-50`}>
            <Icon name="FolderX" aria-hidden="true" className="size-4 shrink-0" /><span>Don’t work in a project</span>
          </button>
          {error ? <p role="alert" className="px-2 py-1 text-xs text-destructive">{error}</p> : null}
        </div>
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>;
}
