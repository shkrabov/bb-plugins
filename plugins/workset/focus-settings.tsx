import { useProjectVisibility } from "./use-project-visibility";

export function FocusSettings() {
  const { state, pending, error, setFocusPreference } = useProjectVisibility();
  return (
    <div className="space-y-3 rounded-lg border border-border bg-card px-4 py-3.5">
      <h3 className="text-sm font-medium text-foreground">Focus</h3>
      {([
        ["autoAddThreads", "Automatically add new threads", "Add new top-level threads from visible projects. Existing threads stay where they are."],
        ["returnResumedThreads", "Return dismissed threads when resumed", "Bring a thread back when you send another message or its parent resumes it."],
      ] as const).map(([key, title, description]) => (
        <label key={key} className="flex items-center justify-between gap-4">
          <span>
            <span className="block text-sm text-foreground">{title}</span>
            <span className="block text-xs text-muted-foreground">{description}</span>
          </span>
          <span className="relative inline-flex shrink-0">
            <input type="checkbox" role="switch" className="peer sr-only"
              checked={state?.[key] ?? true} disabled={!state || pending}
              onChange={event => { void setFocusPreference(key, event.currentTarget.checked); }} />
            <span aria-hidden="true" className="h-5 w-9 cursor-pointer rounded-full bg-input transition-colors peer-checked:bg-primary peer-focus-visible:ring-2 peer-focus-visible:ring-ring peer-disabled:cursor-not-allowed peer-disabled:opacity-50" />
            <span aria-hidden="true" className="pointer-events-none absolute start-0.5 top-0.5 size-4 rounded-full bg-background shadow-sm transition-transform peer-checked:translate-x-4 peer-checked:bg-primary-foreground motion-reduce:transition-none" />
          </span>
        </label>
      ))}
      {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
    </div>
  );
}
