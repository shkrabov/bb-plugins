import { Icon } from "./icon";

export function BulkFoldIcon({ collapse }: { collapse: boolean }) {
  return (
    <span className="relative size-4" aria-hidden="true">
      <Icon name={collapse ? "ChevronDown" : "ChevronUp"} className="absolute inset-x-0 top-0 size-4 -translate-y-[3px]" />
      <Icon name={collapse ? "ChevronUp" : "ChevronDown"} className="absolute inset-x-0 top-0 size-4 translate-y-[3px]" />
    </span>
  );
}
