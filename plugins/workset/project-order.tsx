import { Fragment, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent, type PointerEvent, type ReactElement, type ReactNode } from "react";
import type { PluginSidebarProject } from "@get-bb/plugin-sdk/app";
import { useRowPresence, type PresenceRow } from "./ui/row-presence";
import { isAtDropPosition, isWithinDropList } from "./ui/sidebar-drop-motion";
import { focusDragLayout, focusDropBefore, type FocusDragRow } from "./ui/focus-drag-layout";

export interface ProjectDragHandleProps {
  className: string;
  onKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => void;
  onPointerDown: (event: PointerEvent<HTMLElement>) => void;
  onPointerMove: (event: PointerEvent<HTMLElement>) => void;
  onPointerUp: (event: PointerEvent<HTMLElement>) => void;
  onPointerCancel: (event: PointerEvent<HTMLElement>) => void;
  onClickCapture: (event: MouseEvent<HTMLElement>) => void;
}

type Drag = { overOtherList?: boolean; id: string; handle: HTMLElement; pointerId: number; startY: number; rows: FocusDragRow[] | null; headerHeight: number | undefined };
type TransferTarget = { beforeId: string | null; top: number; projectId?: string };
type Preview = { transferTarget?: TransferTarget; id: string; beforeId: string | null | undefined; rows: FocusDragRow[]; headerHeight: number | undefined };
type Landing = Preview & { beforeId: string | null; settled: boolean };


/** Keep the last Focus row mounted while it leaves, so an emptied section can finish its exit. */
export function FocusRowPresence<T extends Pick<PluginSidebarProject, "id" | "name">>({ projects, children }: {
  projects: readonly T[];
  children: (visibleRows: readonly PresenceRow<T>[]) => ReactElement | null;
}): ReactElement | null {
  return children(useRowPresence(projects, true));
}

export function FocusOrder<T extends Pick<PluginSidebarProject, "id" | "name">>({ projects, visibleRows, group, reorder = true, automaticSlot, movingId, pending, move, destination, transfer, render }: {
  projects: readonly T[];
  visibleRows: readonly PresenceRow<T>[];
  pending: boolean;
  move: (id: string, beforeId: string | null) => Promise<boolean>;
  movingId?: string;
  group?: (item: T) => { id: string; name: string };
  reorder?: boolean;
  automaticSlot?: (id: string) => { beforeId: string | null; projectId?: string };
  destination: "pins" | "queue";
  transfer: (id: string, beforeId: string | null) => Promise<boolean>;
  render: (project: T, dragHandleProps: ProjectDragHandleProps) => ReactNode;
}): ReactElement {
  const list = useRef<HTMLDivElement>(null);
  const rows = useRef(new Map<string, HTMLDivElement>());
  const drag = useRef<Drag | null>(null);
  const suppressClick = useRef<string | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [landing, setLanding] = useState<Landing | null>(null);
  const ids = projects.map(project => project.id);
  const atDestination = !!landing && isAtDropPosition(ids, { id: landing.id, beforeId: landing.beforeId });
  const shown = preview ?? (atDestination ? null : landing);
  const gap = shown && shown.beforeId !== undefined && shown.rows.length === ids.length && shown.rows.every((row, index) => row.id === ids[index])
    ? focusDragLayout(shown.rows, shown.id, shown.beforeId) : undefined;
  const movingName = projects.find(project => project.id === shown?.id)?.name;
  const carried = preview?.transferTarget ? preview.rows.find(row => row.id === preview.id) : undefined;
  const upward = destination === "pins";

  // Carry one real row across both lists. Move the intervening controls and
  // destination rows by one slot without changing the layout used for hit tests.
  useLayoutEffect(() => {
    const target = preview?.transferTarget;
    const root = list.current?.closest<HTMLElement>("[data-focus-root]");
    if (!target || !carried || !root) return;
    const area = root.querySelector(upward ? "[data-focus-pins]" : "[data-focus-queue]");
    const affected = Array.from(root.querySelectorAll<HTMLElement>(
      '[data-focus-motion="sort"], [data-focus-motion="pins-divider"], [data-focus-motion="queue-divider"]'
    ));
    const items = Array.from(area?.querySelectorAll<HTMLElement>("[data-focus-order-id], [data-focus-group]") ?? []);
    const index = target.beforeId === null ? items.length : items.findIndex(row => row.dataset.focusOrderId === target.beforeId);
    const previous = items[index - 1];
    const boundary = previous?.dataset.focusGroup && previous.dataset.focusGroup !== target.projectId ? index - 1 : index;
    if (boundary >= 0) affected.push(...(upward ? items.slice(boundary) : items.slice(0, boundary)));
    if (upward && list.current) {
      // Project headings between the lifted row and the toolbar travel with their rows.
      for (const header of Array.from(list.current.querySelectorAll<HTMLElement>("[data-focus-group]"))) {
        if (header.offsetTop < carried.top) affected.push(header);
      }
    }
    for (const node of affected) node.style.translate = `0 ${upward ? carried.height : -carried.height}px`;
    return () => { for (const node of affected) node.style.removeProperty("translate"); };
  }, [preview, carried, upward]);

  useLayoutEffect(() => {
    if (atDestination || landing?.settled) setLanding(null);
  }, [atDestination, landing]);

  function endDrag() {
    const active = drag.current;
    drag.current = null;
    if (active?.handle.hasPointerCapture(active.pointerId)) active.handle.releasePointerCapture(active.pointerId);
    setPreview(null);
  }

  useEffect(() => {
    const document = list.current?.ownerDocument;
    if (!document) return;
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape" || !drag.current?.rows) return;
      event.preventDefault();
      endDrag();
    }
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, []);

  const transferLabel = destination === "pins" ? "Pin thread" : "Move to Focus queue";

  // Keep the edge slot through the toolbar and dividers. Only crossing into
  // the other list changes lanes; leaving the sidebar still cancels the drop.
  function dropAt(event: PointerEvent<HTMLElement>, active: Drag, geometry: FocusDragRow[]) {
    const listNode = list.current;
    const root = listNode?.closest<HTMLElement>("[data-focus-root]");
    if (!root || !listNode) return {};
    const scroller = root.closest<HTMLElement>('[data-sidebar="content"]');
    if (scroller && !isWithinDropList(scroller, event)) return {};
    const area = root.querySelector<HTMLElement>(destination === "pins" ? "[data-focus-pins]" : "[data-focus-queue]");
    const target = area ?? root.querySelector<HTMLElement>('[data-workspace-toolbar="focus"]');
    const source = listNode.getBoundingClientRect();
    if (event.clientX < source.left || event.clientX > source.right) return {};
    if (event.clientY >= source.top && event.clientY <= source.bottom) active.overOtherList = false;
    else if (target && isWithinDropList(target, event)) active.overOtherList = true;
    if (active.overOtherList && target) {
      // Keep the source neighbors packed while the ghost crosses the toolbar.
      return {
        transferTarget: transferAt(event, target, source.top, active.id),
        beforeId: destination === "pins" ? ids.find(id => id !== active.id) ?? null : null,
      };
    }
    if (geometry.length !== ids.length || geometry.some((row, index) => row.id !== ids[index])) return {};
    if (!reorder) return {};
    const beforeId = focusDropBefore(geometry, active.id, event.clientY - source.top);
    return isAtDropPosition(ids, { id: active.id, beforeId }) ? {} : { beforeId };
  }

  function transferAt(event: PointerEvent<HTMLElement>, target: HTMLElement, origin: number, id: string): TransferTarget {
    const bounds = target.getBoundingClientRect();
    const targets = target.querySelectorAll<HTMLElement>("[data-focus-order-id]");
    if (!targets.length) {
      // The toolbar itself moves when creating the first pin. Use its layout
      // position, not its animated bounding box, to keep the ghost stationary.
      const parent = target.offsetParent;
      const top = parent instanceof HTMLElement
        ? parent.getBoundingClientRect().top + parent.clientTop - parent.scrollTop + target.offsetTop
        : bounds.top;
      return { beforeId: null, top: top - origin };
    }
    const listTop = targets[0]!.parentElement!.getBoundingClientRect().top;
    if (automaticSlot) {
      const slot = automaticSlot(id);
      const row = slot.beforeId === null ? undefined : Array.from(targets).find(item => item.dataset.focusOrderId === slot.beforeId);
      const header = row?.previousElementSibling;
      const anchor = header instanceof HTMLElement && header.dataset.focusGroup && header.dataset.focusGroup !== slot.projectId ? header : row;
      return { ...slot, top: (anchor ? listTop + anchor.offsetTop : bounds.bottom) - origin };
    }
    // Midpoints are sorted; only measure the search path, even on long queues.
    let low = 0, high = targets.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      const item = targets[mid]!;
      if (event.clientY < listTop + item.offsetTop + item.offsetHeight / 2) high = mid;
      else low = mid + 1;
    }
    const row = targets[low];
    if (row) return { beforeId: row.dataset.focusOrderId!, top: listTop + row.offsetTop - origin };
    return { beforeId: null, top: bounds.bottom - origin };
  }


  return (
    <div ref={list} role="list" className="relative flex flex-col pt-1 [overflow-anchor:none]">
      <span className="sr-only" role="status" aria-live="polite">{shown ? `Moving ${movingName}. ${shown.transferTarget ? transferLabel : shown.beforeId === undefined ? "No drop target." : shown.beforeId === null ? "To the end." : `Before ${projects.find(project => project.id === shown.beforeId)?.name}.`}` : ""}</span>
      {visibleRows.map(({ item: project, entering, exiting }, index) => {
        const heading = group?.(project);
        const startsGroup = heading && (!index || group?.(visibleRows[index - 1]!.item).id !== heading.id);
        const handle: ProjectDragHandleProps = {
          className: `select-none rounded focus-visible:ring-1 focus-visible:ring-sidebar-ring ${shown?.id === project.id ? "cursor-grabbing" : "cursor-pointer"}`,
          onKeyDown: () => { if (!drag.current?.rows) suppressClick.current = null; },
          onPointerDown: event => {
            if (event.pointerType !== "mouse" || event.button !== 0) return;
            suppressClick.current = null;
            if (pending || landing || drag.current || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            drag.current = { id: project.id, handle: event.currentTarget, pointerId: event.pointerId, startY: event.clientY, rows: null, headerHeight: undefined };
          },
          onPointerMove: event => {
            const active = drag.current;
            if (!active || active.pointerId !== event.pointerId || active.handle !== event.currentTarget) return;
            if (!active.rows) {
              if (Math.abs(event.clientY - active.startY) < 5) return;
              suppressClick.current = active.id;
              // offsetTop/Height describe the real layout, even if a previous preview is still returning.
              active.rows = ids.flatMap(id => {
                const row = rows.current.get(id);
                return row ? [{ id, top: row.offsetTop, height: row.offsetHeight }] : [];
              });
              active.headerHeight = active.handle.closest<HTMLElement>("[data-focus-drag-header]")?.offsetHeight;
            }
            const { transferTarget, beforeId } = dropAt(event, active, active.rows);
            const geometry = active.rows;
            setPreview(current => current?.rows === geometry && current.beforeId === beforeId &&
              current.transferTarget?.top === transferTarget?.top && current.transferTarget?.beforeId === transferTarget?.beforeId
              ? current : { id: active.id, transferTarget, beforeId, rows: geometry, headerHeight: active.headerHeight });
          },
          onPointerUp: event => {
            const active = drag.current;
            if (!active || active.pointerId !== event.pointerId) return;
            const { beforeId, transferTarget: target } = active.rows && !pending ? dropAt(event, active, active.rows) : {};
            if (target) {
              void transfer(active.id, target.beforeId);
            } else if (active.rows && beforeId !== undefined) {
              const next: Landing = { id: active.id, beforeId, rows: active.rows, headerHeight: active.headerHeight, settled: false };
              setLanding(next);
              void move(active.id, beforeId).then(saved => {
                setLanding(current => current === next ? (saved ? { ...next, settled: true } : null) : current);
              });
            }
            endDrag();
          },
          onPointerCancel: event => { if (drag.current?.pointerId === event.pointerId) endDrag(); },
          onClickCapture: event => {
            if (event.detail === 0 || suppressClick.current !== project.id) return;
            suppressClick.current = null;
            event.preventDefault();
            event.stopPropagation();
          },
        };
        const ghost = shown?.id === project.id && (carried || gap);
        const source = ghost && shown?.rows.find(row => row.id === project.id);
        const ghostTop = carried && preview?.transferTarget
          ? preview.transferTarget.top - (upward ? 0 : carried.height)
          : gap?.top;
        const shift = source && ghostTop !== undefined ? ghostTop - source.top : gap?.shifts.get(project.id);
        return (
          <Fragment key={project.id}>
          {startsGroup && heading ? (
            <h2 data-focus-group={heading.id} data-focus-motion={`group:${heading.id}`}
              className={`flex min-h-[26px] items-center px-2 text-xs leading-[18px] text-muted-foreground/70 ${index ? "mt-2 border-t border-sidebar-border/25 pt-2 pb-1" : ""} ${movingId ? "" : "transition-[translate] duration-150 motion-reduce:transition-none"}`}>
              <span className="truncate">{heading.name}</span>
            </h2>
          ) : null}
          <div role="listitem" data-focus-motion={`thread:${project.id}`} data-focus-order-id={exiting ? undefined : project.id} inert={exiting}
            onLostPointerCapture={event => { if (drag.current?.pointerId === event.pointerId) endDrag(); }}
            className={[
              "relative grid ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none",
              atDestination || movingId ? "transition-[grid-template-rows,opacity] duration-200" : "transition-[grid-template-rows,opacity,translate] duration-[200ms,200ms,140ms]",
              exiting ? "grid-rows-[0fr] opacity-0" : "grid-rows-[1fr] opacity-100",
              entering && movingId !== project.id ? "starting:grid-rows-[0fr] starting:opacity-0" : "",
              ghost ? "z-10 pointer-events-none [&_*]:pointer-events-none" : "",
            ].join(" ")}
            style={{ translate: shift ? `0 ${shift}px` : undefined }}
            ref={element => { if (element === null) rows.current.delete(project.id); else rows.current.set(project.id, element); }}>
            <div className={`min-h-0 overflow-clip${ghost ? " opacity-55" : ""}`}
              style={{ clipPath: ghost && shown?.headerHeight !== undefined ? `inset(0 0 max(0px, calc(100% - ${shown.headerHeight}px)) 0)` : undefined }}>
              <div className="pb-0.5">{render(project, handle)}</div>
            </div>
          </div>
          </Fragment>
        );
      })}
    </div>
  );
}
