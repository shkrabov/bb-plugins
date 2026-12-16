import "@get-bb/plugin-sdk/app";

// The pinned SDK omits this legacy export; the installed bb frontend still
// provides it. Only navigation still relies on the legacy hook.
declare module "@get-bb/plugin-sdk/app" {
  export function experimental_useSidebarThreadActions(): {
    open(threadId: string, options?: { split?: boolean }): void;
    openNewThread(options?: { projectId?: string; focusPrompt?: boolean }): void;
  };
}
