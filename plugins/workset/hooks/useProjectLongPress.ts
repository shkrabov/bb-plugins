import { useEffect, useRef, type PointerEvent } from "react";

const holdMs = 500;
const moveTolerance = 10;

export function useProjectLongPress(open: (trigger: HTMLElement | null) => void) {
  const press = useRef<{ id: number; x: number; y: number; timer: number } | null>(null);
  const suppressClick = useRef(false);
  const touchContext = useRef(false);

  function cancel(): void {
    if (press.current === null) return;
    window.clearTimeout(press.current.timer);
    press.current = null;
  }
  useEffect(() => cancel, []);

  function start(event: PointerEvent<HTMLDivElement>): void {
    if (!(event.target instanceof Element) || !event.currentTarget.contains(event.target)) return;
    cancel();
    touchContext.current = window.matchMedia("(max-width: 767px)").matches && event.pointerType === "touch";
    if (!event.isPrimary) return;
    suppressClick.current = false;
    if (!touchContext.current || event.button !== 0) return;
    const { pointerId: id, clientX: x, clientY: y } = event;
    const trigger = event.target.closest("button");
    press.current = { id, x, y, timer: window.setTimeout(() => {
      press.current = null;
      suppressClick.current = true;
      open(trigger);
    }, holdMs) };
  }

  function move(event: PointerEvent<HTMLDivElement>): void {
    const active = press.current;
    if (active?.id === event.pointerId && Math.hypot(event.clientX - active.x, event.clientY - active.y) > moveTolerance) cancel();
  }

  function end(event: PointerEvent<HTMLDivElement>): void {
    if (press.current?.id === event.pointerId) cancel();
  }

  return { start, move, end, touchContext, suppressClick };
}
