import { useLayoutEffect, useRef, useState } from "react";

interface MenuPoint { x: number; y: number }

/** A portaled context panel, positioned at the pointer and dismissed like BB's thread menu. */
export function useProjectContextMenu() {
  const [point, setPoint] = useState<MenuPoint | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLElement | null>(null);

  function open(at: MenuPoint, trigger: HTMLElement | null): void {
    triggerRef.current = trigger;
    setPoint(at);
  }

  function close(): void {
    setPoint(null);
  }

  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (point === null || panel === null) return;
    const margin = 8;
    const doc = panel.ownerDocument;
    const win = doc.defaultView;
    if (win === null) return;

    const position = () => {
      const root = doc.documentElement;
      panel.style.left = `${Math.max(margin, Math.min(point.x, root.clientWidth - panel.offsetWidth - margin))}px`;
      panel.style.top = `${Math.max(margin, Math.min(point.y, root.clientHeight - panel.offsetHeight - margin))}px`;
    };
    position();
    panel.querySelector<HTMLElement>("button:not(:disabled)")?.focus({ preventScroll: true });
    const resize = new ResizeObserver(position);
    resize.observe(panel);

    const onOutsidePointer = (event: PointerEvent) => {
      if (event.composedPath().includes(panel)) return;
      // Keep the rename field's commit-on-blur behavior when dismissing the panel.
      panel.querySelector<HTMLInputElement>("input:focus")?.blur();
      setPoint(null);
    };
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      setPoint(null);
      triggerRef.current?.focus({ preventScroll: true });
    };
    doc.addEventListener("pointerdown", onOutsidePointer, true);
    doc.addEventListener("keydown", onEscape);
    win.addEventListener("resize", position);
    return () => {
      resize.disconnect();
      doc.removeEventListener("pointerdown", onOutsidePointer, true);
      doc.removeEventListener("keydown", onEscape);
      win.removeEventListener("resize", position);
    };
  }, [point]);

  return { isOpen: point !== null, panelRef, open, close };
}
