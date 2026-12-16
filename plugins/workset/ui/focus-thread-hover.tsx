import { useEffect, useRef, useState, type ReactElement, type ReactNode } from "react";
import * as HoverCard from "@radix-ui/react-hover-card";
import {
  experimental_ProviderIcon as ProviderIcon,
  useComposers,
  useSdk,
  type PluginProvidersState,
  type PluginSidebarThread,
} from "@get-bb/plugin-sdk/app";
import { usePortalScopeProps } from "../lib/portal-scope";
import { Icon } from "./icon";

interface FocusThreadDetailsProps {
  thread: PluginSidebarThread;
  projectName: string | undefined;
  provider: PluginProvidersState["providers"][number] | undefined;
}

type ExecutionSelection = { model?: string; reasoningLevel?: string };

function useCurrentExecution(threadId: string): ExecutionSelection | null {
  const sdk = useSdk();
  const composers = useComposers();
  // A mounted composer also sees changes that haven't been sent as a turn yet.
  const live = composers.find(({ scope, selection }) =>
    scope.kind === "thread" && scope.threadId === threadId && selection?.model,
  )?.selection ?? null;
  const [saved, setSaved] = useState<ExecutionSelection | null>(null);
  const hasLiveSelection = live !== null;

  useEffect(() => {
    if (hasLiveSelection) {
      setSaved(null);
      return;
    }
    const controller = new AbortController();
    // Same public API bb's composer uses for the thread's resolved defaults.
    void sdk.threads.defaultExecutionOptions({ threadId, signal: controller.signal }).then(
      (options) => { if (!controller.signal.aborted) setSaved(options); },
      () => { if (!controller.signal.aborted) setSaved(null); },
    );
    return () => controller.abort();
  }, [sdk, threadId, hasLiveSelection]);

  return live ?? saved;
}

function DetailsRow({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return <div className="flex min-w-0 items-start gap-2">
    <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center text-muted-foreground">{icon}</span>
    <span className="min-w-0 break-words">{children}</span>
  </div>;
}

function FocusThreadDetails({ thread, projectName, provider }: FocusThreadDetailsProps) {
  const execution = useCurrentExecution(thread.id);
  const reasoning = execution?.reasoningLevel?.trim().replace(/[-_]/g, " ");
  const providerName = provider?.displayName ?? thread.providerId;
  const branch = thread.environment?.branchName;
  return <div className="space-y-2">
    <div className="break-words text-sm font-medium leading-snug">{thread.displayTitle}</div>
    <div className="space-y-1.5 text-xs leading-4">
      {thread.host?.name ? <DetailsRow icon={<Icon name="Laptop" aria-label="Machine" className="size-3.5" />}>{thread.host.name}</DetailsRow> : null}
      {projectName ? <DetailsRow icon={<Icon name="Folder" aria-label="Project" className="size-3.5" />}>{projectName}</DetailsRow> : null}
      {branch ? <DetailsRow icon={<Icon name="GitBranch" aria-label="Branch" className="size-3.5" />}>{branch}</DetailsRow> : null}
      <DetailsRow icon={<ProviderIcon providerKind="agent" provider={provider ?? { id: thread.providerId }} aria-label={providerName} className="size-3.5" />}>
        <span className="flex flex-wrap items-baseline gap-x-1.5">
          <span className="min-w-0 break-words">{execution?.model ?? providerName}</span>
          {reasoning ? <span className="capitalize text-muted-foreground">{reasoning}</span> : null}
        </span>
      </DetailsRow>
    </div>
  </div>;
}

export function FocusThreadHover({ enabled, children, ...details }: FocusThreadDetailsProps & {
  enabled: boolean;
  children: ReactElement;
}): ReactElement {
  const scope = usePortalScopeProps();
  const [open, setOpen] = useState(false);
  const suppressUntilEntry = useRef(false);
  if (!enabled) return children;

  // bb's HoverCard recipe, from the desktop-v0.50.1 plugin registry.
  return <HoverCard.Root open={open} onOpenChange={(next) => {
    if (!next || !suppressUntilEntry.current) setOpen(next);
  }} openDelay={400} closeDelay={0}>
    <HoverCard.Trigger asChild
      onPointerEnter={() => { suppressUntilEntry.current = false; }}
      onFocus={(event) => { if (event.currentTarget.matches(":focus-visible")) suppressUntilEntry.current = false; }}
      onPointerDown={() => { suppressUntilEntry.current = true; setOpen(false); }}
    >{children}</HoverCard.Trigger>
    <HoverCard.Portal>
      <HoverCard.Content
        {...scope}
        side="right"
        align="start"
        sideOffset={12}
        collisionPadding={8}
        data-workset-focus-card=""
        className="z-50 w-72 max-w-[var(--radix-hover-card-content-available-width)] rounded-md border border-border bg-popover p-4 text-popover-foreground shadow-md outline-none"
      >
        <FocusThreadDetails key={details.thread.id} {...details} />
      </HoverCard.Content>
    </HoverCard.Portal>
  </HoverCard.Root>;
}
