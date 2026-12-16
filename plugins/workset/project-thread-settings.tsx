import { useId, useState } from "react";
import { SectionActionSettings } from "./section-action-settings";
import { defaultProjectThreadLimit } from "./sidebar-preferences";
import { useProjectVisibility } from "./use-project-visibility";

export function ProjectThreadSettings() {
  const visibility = useProjectVisibility();
  const { state, pending, error, setProjectThreadLimit } = visibility;
  const titleId = useId();
  const [invalid, setInvalid] = useState(false);
  const selected = state?.projectThreadLimit ?? defaultProjectThreadLimit;
  return (
    <div className="space-y-3 rounded-lg border border-border bg-card px-4 py-3.5">
      <h3 className="text-sm font-medium text-foreground">Projects</h3>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1">
          <h4 id={titleId} className="text-sm text-foreground">Recent threads</h4>
          <p className="text-xs text-muted-foreground">Number of top-level threads shown per project. Archived threads stay in project history.</p>
        </div>
        <fieldset aria-labelledby={titleId} disabled={!state || pending} className="m-0 min-w-0 shrink-0 border-0 p-0">
          <div className="inline-grid grid-cols-2 gap-0.5 rounded-md border border-border bg-muted p-0.5 text-sm">
            {(["Custom", "All"] as const).map((option) => (
              <label key={option} className="relative cursor-pointer has-[:disabled]:cursor-default">
                <input type="radio" name={titleId} checked={option === (selected === "all" ? "All" : "Custom")} className="peer sr-only"
                  onChange={() => {
                    setInvalid(false);
                    void setProjectThreadLimit(option === "All" ? "all" : state?.lastCustomProjectThreadLimit ?? defaultProjectThreadLimit);
                  }} />
                <span className="block rounded px-3 py-1 text-center text-muted-foreground peer-checked:bg-background peer-checked:text-foreground peer-checked:shadow-xs peer-focus-visible:ring-2 peer-focus-visible:ring-ring">{option}</span>
              </label>
            ))}
          </div>
        </fieldset>
      </div>
      {selected !== "all" ? (
        <input key={selected} type="number" min={1} step={1} defaultValue={selected} aria-label="Threads per project"
          aria-invalid={invalid} aria-describedby={invalid ? `${titleId}-error` : undefined} disabled={!state || pending}
          className="h-8 w-20 rounded-md border border-border bg-background px-2 text-sm tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onChange={() => { if (invalid) setInvalid(false); }}
          onBlur={(event) => {
            const value = event.currentTarget.valueAsNumber;
            if (!Number.isSafeInteger(value) || value < 1) { setInvalid(true); return; }
            if (value !== selected) void setProjectThreadLimit(value);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") { event.preventDefault(); event.currentTarget.blur(); }
            if (event.key === "Escape") { event.currentTarget.value = String(selected); setInvalid(false); event.currentTarget.blur(); }
          }} />
      ) : null}
      {invalid ? <p id={`${titleId}-error`} role="alert" className="text-xs text-destructive">Enter a positive whole number.</p> : null}
      <SectionActionSettings visibility={visibility} />
      {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
    </div>
  );
}
