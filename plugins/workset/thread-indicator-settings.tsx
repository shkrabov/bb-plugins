import { useId } from "react";
import { useProjectVisibility } from "./use-project-visibility";
import { ThreadStatusIcons, type StatusMarker } from "./ui/thread-status-icons";

const examples = [
  { marker: "draft", label: "Draft", dot: "bg-sidebar-ring" },
  { marker: "queue", label: "Queued", dot: "bg-sidebar-ring" },
  { marker: "waiting", label: "Needs input", dot: "bg-warning" },
  { marker: "error", label: "Error", dot: "bg-destructive" },
  { marker: "success", label: "Success", dot: "bg-success" },
] as const satisfies ReadonlyArray<{ marker: StatusMarker; label: string; dot: string }>;

export function ThreadIndicatorSettings() {
  const { state, pending, error, setThreadIndicators } = useProjectVisibility();
  const name = useId();
  const mode = state?.threadIndicators ?? "dots";
  return (
    <div className="space-y-2 rounded-lg border border-border bg-card px-4 py-3.5">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <h3 id={name} className="text-sm font-medium text-foreground">Thread indicators</h3>
          <p className="text-xs text-muted-foreground">Choose status markers in Focus and project thread lists.</p>
        </div>
        <fieldset aria-labelledby={name} disabled={!state || pending} className="m-0 min-w-0 shrink-0 border-0 p-0">
          <div className="inline-grid grid-cols-2 gap-0.5 rounded-md border border-border bg-muted p-0.5 text-sm">
            {([["dots", "Dots"], ["icons", "Icons"]] as const).map(([value, label]) => (
              <label key={value} className="relative cursor-pointer has-[:disabled]:cursor-default">
                <input type="radio" name={name} value={value} checked={mode === value} className="peer sr-only"
                  onChange={() => { void setThreadIndicators(value); }} />
                <span className="block rounded px-3 py-1 text-center text-muted-foreground peer-checked:bg-background peer-checked:text-foreground peer-checked:shadow-xs peer-focus-visible:ring-2 peer-focus-visible:ring-ring">{label}</span>
              </label>
            ))}
          </div>
        </fieldset>
      </div>
      <div role="group" aria-label="Thread indicator preview" className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
        {examples.map(({ marker, label, dot }) => (
          <span key={marker} className="inline-flex items-center gap-1.5">
            <span aria-hidden="true" className="flex size-4 items-center justify-center">
              {mode === "icons" ? <ThreadStatusIcons marker={marker} spinner={false} label={null} hideTooltip fallback={null} />
                : <span className={`size-2 rounded-full ${dot}`} />}
            </span>
            {label}
          </span>
        ))}
      </div>
      {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
    </div>
  );
}
