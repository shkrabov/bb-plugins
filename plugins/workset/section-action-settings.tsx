import { useId } from "react";
import type { ProjectVisibilityController } from "./use-project-visibility";

export function SectionActionSettings({ visibility }: { visibility: ProjectVisibilityController }) {
  const { state, pending, setSectionActions } = visibility;
  const name = useId();
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <div className="min-w-0 flex-1">
        <h4 id={name} className="text-sm text-foreground">Section actions</h4>
        <p className="text-xs text-muted-foreground">When to show action icons in named section headers.</p>
      </div>
      <fieldset aria-labelledby={name} disabled={!state || pending} className="m-0 min-w-0 shrink-0 border-0 p-0">
        <div className="inline-grid grid-cols-2 gap-0.5 rounded-md border border-border bg-muted p-0.5 text-sm">
          {([["always", "Always"], ["hover", "On hover"]] as const).map(([mode, option]) => (
            <label key={mode} className="relative cursor-pointer has-[:disabled]:cursor-default">
              <input type="radio" name={name} value={mode} checked={(state?.namedSectionActions ?? "hover") === mode} className="peer sr-only"
                onChange={() => { void setSectionActions("named", mode); }} />
              <span className="block whitespace-nowrap rounded px-3 py-1 text-center text-muted-foreground peer-checked:bg-background peer-checked:text-foreground peer-checked:shadow-xs peer-focus-visible:ring-2 peer-focus-visible:ring-ring">{option}</span>
            </label>
          ))}
        </div>
      </fieldset>
    </div>
  );
}
