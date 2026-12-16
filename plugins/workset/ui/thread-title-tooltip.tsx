import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactElement, type ReactNode } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "./tooltip";

export function ThreadTitleTooltip({ title, className, style, children, disabled = false }: {
  title: string;
  className: string;
  style?: CSSProperties;
  children: ReactNode;
  disabled?: boolean;
}): ReactElement {
  const trigger = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  const [sideOffset, setSideOffset] = useState(8);

  function isClipped(): boolean {
    const node = trigger.current;
    return node !== null && node.clientWidth > 0 && node.scrollWidth > node.clientWidth;
  }

  useLayoutEffect(() => {
    const node = trigger.current;
    if (!open || node === null) return;
    const check = () => {
      if (!isClipped()) {
        setOpen(false);
        return;
      }
      const panel = node.closest('[data-sidebar="panel"]') ?? node.closest('[data-sidebar="content"]');
      const titleRight = node.getBoundingClientRect().right;
      const sidebarRight = panel?.getBoundingClientRect().right ?? titleRight;
      // Clear the gutter and the row's trailing controls, not just the title itself.
      setSideOffset(Math.max(8, sidebarRight - titleRight + 8));
    };
    check();
    const observer = new ResizeObserver(check);
    observer.observe(node);
    return () => observer.disconnect();
  }, [open, title]);

  if (disabled) return <span className={className} style={style} data-sidebar-thread-title="">{children}</span>;
  return (
    <Tooltip delayDuration={350} disableHoverableContent open={open} onOpenChange={(next) => setOpen(next && isClipped())}>
      <TooltipTrigger asChild>
        <span ref={trigger} className={className} style={style} data-sidebar-thread-title="">{children}</span>
      </TooltipTrigger>
      <TooltipContent side="right" sideOffset={sideOffset}>{title}</TooltipContent>
    </Tooltip>
  );
}
