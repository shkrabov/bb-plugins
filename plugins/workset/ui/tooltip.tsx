import { forwardRef, type ComponentPropsWithoutRef, type ComponentRef, type ReactElement, type ReactNode } from "react";
import * as TooltipPrimitive from "@radix-ui/react-tooltip";
import { usePortalScopeProps } from "../lib/portal-scope";

const overlayMotionCss = `
@keyframes workset-overlay-enter {
  from { opacity: 0; transform: scale(0.97); }
  to { opacity: 1; transform: scale(1); }
}
@keyframes workset-overlay-fade-in {
  from { opacity: 0; }
  to { opacity: 1; }
}
@keyframes workset-overlay-fade-out {
  from { opacity: 1; }
  to { opacity: 0; }
}
[data-workset-tooltip] {
  transform-origin: var(--radix-tooltip-content-transform-origin);
}
[data-workset-tooltip][data-state="delayed-open"] {
  animation: workset-overlay-enter 125ms cubic-bezier(0.23, 1, 0.32, 1);
}
[data-workset-focus-card] {
  transform-origin: var(--radix-hover-card-content-transform-origin);
}
[data-workset-focus-card][data-state="open"] {
  animation: workset-overlay-enter 150ms cubic-bezier(0.23, 1, 0.32, 1);
}
[data-workset-focus-card][data-state="closed"] {
  animation: workset-overlay-fade-out 150ms cubic-bezier(0.23, 1, 0.32, 1);
}
@media (prefers-reduced-motion: reduce) {
  [data-workset-tooltip][data-state="delayed-open"],
  [data-workset-focus-card][data-state="open"] {
    animation-name: workset-overlay-fade-in;
  }
}
`;

// bb's shared Tooltip recipe (registry: desktop-v0.50.1), using its Radix runtime.
export function TooltipProvider({ children, ...props }: ComponentPropsWithoutRef<typeof TooltipPrimitive.Provider>): ReactElement {
  return <TooltipPrimitive.Provider {...props}><style>{overlayMotionCss}</style>{children}</TooltipPrimitive.Provider>;
}
export const Tooltip = TooltipPrimitive.Root;

export const TooltipTrigger = forwardRef<ComponentRef<typeof TooltipPrimitive.Trigger>, ComponentPropsWithoutRef<typeof TooltipPrimitive.Trigger>>(
  function TooltipTrigger({ onFocus, ...props }, ref) {
    return <TooltipPrimitive.Trigger {...props} ref={ref} onFocus={(event) => {
      onFocus?.(event);
      if (!event.defaultPrevented && !event.currentTarget.matches(":focus-visible")) event.preventDefault();
    }} />;
  },
);

export const TooltipContent = forwardRef<ComponentRef<typeof TooltipPrimitive.Content>, ComponentPropsWithoutRef<typeof TooltipPrimitive.Content>>(
  function TooltipContent({ avoidCollisions = true, className, collisionPadding = 8, sideOffset = 4, ...props }, ref) {
    const scope = usePortalScopeProps();
    return <TooltipPrimitive.Portal>
      <TooltipPrimitive.Content
        ref={ref}
        data-workset-tooltip=""
        {...scope}
        avoidCollisions={avoidCollisions}
        collisionPadding={collisionPadding}
        sideOffset={sideOffset}
        className={`z-50 max-w-[min(20rem,var(--radix-tooltip-content-available-width))] overflow-hidden rounded-md bg-primary px-3 py-1.5 text-xs text-primary-foreground break-words${className ? ` ${className}` : ""}`}
        {...props}
      />
    </TooltipPrimitive.Portal>;
  },
);

export function SidebarTooltip({ label, children, side = "bottom", disabled = false }: {
  label: ReactNode;
  children: ReactElement;
  side?: ComponentPropsWithoutRef<typeof TooltipContent>["side"];
  disabled?: boolean;
}): ReactElement {
  if (disabled) return children;
  return <Tooltip delayDuration={350} disableHoverableContent>
    <TooltipTrigger asChild>{children}</TooltipTrigger>
    <TooltipContent side={side}>{label}</TooltipContent>
  </Tooltip>;
}
