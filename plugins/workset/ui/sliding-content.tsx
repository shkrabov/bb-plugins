import { useLayoutEffect, useRef, useState, type ReactElement, type ReactNode } from "react";

export const SLIDE_DURATION = 200;
const SLIDE_EASING = "ease-in-out";

interface SlidingContentProps {
  collapsed: boolean;
  contentId: string;
  children: ReactNode;
  fade?: boolean;
  instant?: boolean;
  /** Compact drag contents animate in an overlay without expanding the original layout. */
  peek?: { height: number; offset: number; animateOffset?: boolean };
  workspaceDragBody?: "section" | "project";
  unmountOnCollapse?: boolean;
}

/** Animate content height while allowing menus to overflow after expansion. */
export function SlidingContent({ collapsed, contentId, children, fade = false, instant = false, peek, workspaceDragBody, unmountOnCollapse = false }: SlidingContentProps): ReactElement {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const peekHeight = collapsed ? peek?.height : undefined;
  const previous = useRef({ collapsed, peekHeight });
  const [retainChildren, setRetainChildren] = useState(!collapsed);

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) throw new Error("SlidingContent requires a mounted content container.");
    if (!collapsed && unmountOnCollapse) setRetainChildren(true);
    const endOpacity = collapsed && !peekHeight ? "0" : "1";
    const finish = () => {
      container.style.height = collapsed ? `${peekHeight ?? 0}px` : "auto";
      container.style.overflow = collapsed ? "hidden" : "visible";
      container.style.opacity = fade ? endOpacity : "";
      if (collapsed && !peekHeight && unmountOnCollapse) setRetainChildren(false);
    };
    const changed = previous.current.collapsed !== collapsed || (previous.current.peekHeight ?? 0) !== (peekHeight ?? 0);
    previous.current = { collapsed, peekHeight };
    const view = container.ownerDocument.defaultView;
    if (!changed || instant || view?.matchMedia("(prefers-reduced-motion: reduce)").matches || typeof container.animate !== "function") {
      finish();
      return;
    }
    const startHeight = container.getBoundingClientRect().height;
    const endHeight = collapsed ? peekHeight ?? 0 : container.scrollHeight;
    const start: Keyframe = { height: `${startHeight}px` };
    const end: Keyframe = { height: `${endHeight}px` };
    if (fade) {
      start.opacity = view?.getComputedStyle(container).opacity ?? endOpacity;
      end.opacity = endOpacity;
    }
    container.style.height = `${startHeight}px`;
    container.style.overflow = "hidden";
    const animation = container.animate([start, end], { duration: SLIDE_DURATION, easing: SLIDE_EASING, fill: "forwards" });
    animation.onfinish = () => { finish(); animation.cancel(); };
    return () => {
      container.style.height = `${container.getBoundingClientRect().height}px`;
      if (fade && view) container.style.opacity = view.getComputedStyle(container).opacity;
      animation.cancel();
    };
  }, [collapsed, fade, instant, peekHeight, unmountOnCollapse]);

  return <div ref={containerRef} id={contentId} data-workspace-drag-body={workspaceDragBody} aria-hidden={collapsed} inert={collapsed}
    className={peek?.animateOffset ? "transition-[translate] duration-200 ease-in-out motion-reduce:transition-none" : undefined}
    style={collapsed && peek ? { position: "absolute", insetInline: 0, translate: peek.offset ? `0 ${peek.offset}px` : undefined } : undefined}>
    {!unmountOnCollapse || !collapsed || retainChildren || peek ? children : null}
  </div>;
}
