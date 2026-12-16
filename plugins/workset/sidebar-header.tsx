import type { ReactElement } from "react";
import { Icon } from "./ui/icon";

export const sectionHoverVisibility = "[@media(hover:hover)]:opacity-0 group-hover/section-header:opacity-100 group-has-[:focus-visible]/section-header:opacity-100";
export const sectionIconColor = "text-muted-foreground/70 hover:text-foreground";
// Extend the toggle into the adjacent gap without changing header layout.
export const sectionHitAbove = "before:absolute before:inset-x-0 before:bottom-full before:h-2 before:content-['']";
export const sectionHitBelow = "after:absolute after:inset-x-0 after:top-full after:h-2 after:content-['']";
const sectionMotion = "duration-150 ease-out motion-reduce:transition-none";
export const sectionActionOnHover = `transition-opacity ${sectionMotion} ${sectionHoverVisibility}`;

export function SectionChevron({ collapsed }: { collapsed: boolean }): ReactElement {
  return <Icon name="ChevronRight" aria-hidden="true" className={`size-4 shrink-0 ${sectionIconColor} transition-[opacity,rotate] ${sectionMotion} ${sectionHoverVisibility}${collapsed ? "" : " rotate-90"}`} />;
}

export function SectionCount({ count, visible }: { count: number; visible: boolean }): ReactElement | null {
  if (count === 0) return null;
  return (
    <span aria-hidden={!visible} className={`shrink-0 overflow-hidden whitespace-nowrap font-normal tabular-nums text-muted-foreground/70 [interpolate-size:allow-keywords] transition-[width,opacity] ${sectionMotion} ${visible ? "w-max opacity-100" : "w-0 opacity-0"}`}>
      <span className="ps-1">· {count}</span>
    </span>
  );
}
