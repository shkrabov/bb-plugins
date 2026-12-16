import { useRef } from "react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { usePortalScopeProps } from "./lib/portal-scope";
import type { FocusSort } from "./focus-order";
import { SidebarTooltip } from "./ui/tooltip";
import { Icon } from "./ui/icon";
import { sectionIconColor } from "./sidebar-header";

const focusModes = [["activity", "Recent"], ["project", "Grouped by project"], ["custom", "Manual"]] as const;

interface SortMenuProps<Mode extends string> {
  pending: boolean;
  mode: Mode;
  onSort: (mode: Mode) => void;
}

export function FocusSortMenu(props: SortMenuProps<FocusSort>) {
  return <SectionSortMenu {...props} fullRow label="Focus view" modes={focusModes} />;
}

export function SectionSortMenu<Mode extends string>({ pending, mode, onSort, label, modes, filter, fullRow }: SortMenuProps<Mode> & {
  filter?: boolean;
  fullRow?: boolean;
  label: string;
  modes: readonly (readonly [Mode, string])[];
}) {
  const scope = usePortalScopeProps();
  const pointerSelection = useRef(false);
  const currentLabel = modes.find(([value]) => value === mode)?.[1] ?? mode;
  return (
    <DropdownMenu.Root>
      <SidebarTooltip label={label} disabled={fullRow}>
        <DropdownMenu.Trigger asChild>
          <button type="button" aria-label={`${label}: ${currentLabel}`} className={`flex ${fullRow ? 'flex-1 -my-2 py-2 ps-2 pe-1' : 'min-h-[26px]'} min-w-0 cursor-pointer items-center gap-1 rounded text-xs leading-[18px] ${sectionIconColor} outline-none ring-sidebar-ring focus-visible:ring-2`}>
            {fullRow ? <svg className="size-4 shrink-0" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
              <path d="M3 6h18M6 12h12M9 18h6" />
            </svg>
              : filter ? <svg aria-hidden="true" className="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round">
              <path d="M3 4h18l-7 9v6l-4 2v-8z" />
            </svg> : <svg aria-hidden="true" className="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
              <path d="M8 19V5m-4 4 4-4 4 4m4-4v14m-4-4 4 4 4-4" />
            </svg>}
            <span className="truncate">{currentLabel}</span>
          </button>
        </DropdownMenu.Trigger>
      </SidebarTooltip>
      <DropdownMenu.Portal>
        <DropdownMenu.Content {...scope}
          onPointerDownCapture={() => { pointerSelection.current = true; }}
          onKeyDownCapture={() => { pointerSelection.current = false; }}
          onCloseAutoFocus={event => {
            if (pointerSelection.current) event.preventDefault();
            pointerSelection.current = false;
          }}
          align="start" side="bottom" sideOffset={4} collisionPadding={8} aria-label={label} className="z-50 min-w-36 origin-[var(--radix-dropdown-menu-content-transform-origin)] rounded-md border border-border bg-popover p-1 text-popover-foreground shadow-md data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=open]:fade-in-0 data-[state=closed]:fade-out-0 data-[state=open]:zoom-in-95 data-[state=closed]:zoom-out-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 motion-reduce:animate-none">
          <DropdownMenu.RadioGroup value={mode}>
            {modes.map(([value, label]) => (
              <DropdownMenu.RadioItem key={value} value={value} disabled={pending}
                className="flex cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-xs outline-none focus:bg-state-hover data-[disabled]:opacity-50"
                onSelect={() => { if (value !== mode) onSort(value); }}>
                <span className="flex size-3.5 shrink-0 items-center" aria-hidden="true"><DropdownMenu.ItemIndicator><Icon name="Check" className="size-3.5" /></DropdownMenu.ItemIndicator></span>
                {label}
              </DropdownMenu.RadioItem>
            ))}
          </DropdownMenu.RadioGroup>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
