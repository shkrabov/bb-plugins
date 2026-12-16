import { useEffect, useId, useLayoutEffect, useRef, useState, type ComponentPropsWithoutRef, type PointerEvent, type ReactElement, type ReactNode } from "react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import * as AlertDialog from "@radix-ui/react-alert-dialog";
import { usePortalScopeProps } from "./lib/portal-scope";
import { useSdk, useRpc, type PluginSidebarProject } from "@get-bb/plugin-sdk/app";
import type { ProjectDragHandleProps } from "./project-order";
import type { ProjectVisibilityController } from "./use-project-visibility";
import { SectionCount, SectionChevron, sectionHitAbove, sectionHitBelow, sectionIconColor, sectionHoverVisibility } from "./sidebar-header";
import { BulkFoldIcon } from "./ui/bulk-fold-icon";
import { SectionSortMenu } from "./focus-sort-menu";
import { Icon } from "./ui/icon";
import { SidebarTooltip } from "./ui/tooltip";
import { SLIDE_DURATION, SlidingContent } from "./ui/sliding-content";
import { DropSettle } from "./ui/drop-settle";
import { isAtDropPosition, isWithinDropList } from "./ui/sidebar-drop-motion";
import { compactDragSlots, compactSectionDestination, dragBox, hitDragBox, hitHiddenBucket, hitProjectBand, hitProjectTail, hitRestoreGap, insertCompactRows, removeCompactRows, workspaceGapShifts, type CompactSlot, type DragBox } from "./ui/workspace-drag-layout";
import { findLocalPickerHost } from "./local-project-picker";
import { sidebarRpcContract } from "./sidebar-rpc";

const action = `flex size-6 shrink-0 cursor-pointer items-center justify-center rounded disabled:cursor-default ${sectionIconColor} focus-visible:ring-2 focus-visible:ring-sidebar-ring`;

type BucketGeometry = { sectionId: string | null; header: DragBox | undefined; ids: string[]; rows: DragBox[]; peeked?: boolean };
type DragGeometry = { items: Map<string, CompactSlot>; buckets: BucketGeometry[]; gap: number; sourceBuckets: ProjectBucket[]; sourceHidden: PluginSidebarProject[] };
type ProjectBucket = { id: string | null; name: string; projectIds: string[] };
type ClosingPeeks = { keep?: string; ids: ReadonlySet<string>; rows: ReadonlySet<string>; items: Map<string, CompactSlot>; before: DragGeometry; buckets: ProjectBucket[] };
type SectionGesture = { id: string; kind: "project" | "section"; handle: HTMLElement; pointerId: number; startY: number; lastX: number; lastY: number; targetReadyY?: number; targetArmed?: boolean; geometry?: DragGeometry; preview?: Preview | null };
type SidebarDrop = { id: string; beforeId: string | null } & ({ kind: "section" } | { kind: "hide" } | { kind: "project"; sectionId: string | null });
type Preview = { target: SidebarDrop; boundary: number; geometry: DragGeometry };

export function ProjectSections({ projects, hiddenProjects, activity, visibility, render, renderHidden }: {
  projects: PluginSidebarProject[];
  hiddenProjects: PluginSidebarProject[];
  activity: ReadonlyMap<string, number>;
  visibility: ProjectVisibilityController;
  render: (project: PluginSidebarProject, handle: ProjectDragHandleProps, collapsed: boolean) => ReactNode;
  renderHidden: (project: PluginSidebarProject, handle: ProjectDragHandleProps, rowProps: ComponentPropsWithoutRef<"li">) => ReactNode;
}): ReactElement {
  const state = visibility.state!;
  const rpc = useRpc<typeof sidebarRpcContract>();
  const sdk = useSdk();
  const [localHostId, setLocalHostId] = useState<Awaited<ReturnType<typeof findLocalPickerHost>>>(null);
  const picking = useRef(false);
  const [pickerPending, setPickerPending] = useState(false);
  const [pickerError, setPickerError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void findLocalPickerHost(sdk, controller.signal).then(hostId => {
      if (!controller.signal.aborted) setLocalHostId(hostId);
    }, () => { if (!controller.signal.aborted) setLocalHostId(null); });
    return () => controller.abort();
  }, [sdk]);

  async function addLocalProject(sectionId: string | null) {
    if (picking.current || visibility.pending || localHostId === null) return;
    picking.current = true;
    setPickerPending(true);
    setPickerError(null);
    try {
      const { path } = localHostId.picker === "bb"
        ? await sdk.hosts.pickFolder({ hostId: localHostId.id, clientHostId: localHostId.id })
        : await rpc.call("pickLocalFolder", { hostId: localHostId.id });
      if (path && await visibility.addProjectFolder(localHostId.id, path, sectionId)) {
        setCollapsed(values => values.filter(id => id !== "unassigned" && id !== sectionId));
      }
    } catch {
      setPickerError("Could not open the local folder picker. Try Add project in bb’s main navigation.");
    } finally {
      picking.current = false;
      setPickerPending(false);
    }
  }
  const id = useId();
  const portalScopeProps = usePortalScopeProps();
  const [collapsed, setCollapsed] = useState<string[]>([]);
  const [hiddenCollapsed, setHiddenCollapsed] = useState(true);
  const [showEmptyHidden, setShowEmptyHidden] = useState(false);
  const [edit, setEdit] = useState<{ id: string | null; name: string } | null>(null);
  const root = useRef<HTMLElement>(null);
  const gesture = useRef<SectionGesture | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [compactDrag, setCompactDrag] = useState<DragGeometry["items"]>();
  const [paintedCompact, setPaintedCompact] = useState<DragGeometry["items"]>();
  const [landing, setLanding] = useState<(Preview & { settled: boolean }) | null>(null);
  const [peeked, setPeeked] = useState<string[]>([]);
  const peekIntent = useRef<{ sectionId: string; timer: ReturnType<typeof setTimeout> } | null>(null);
  const [closing, setClosing] = useState<ClosingPeeks | null>(null);
  const seenProjects = useRef(new Set<string>());
  const namedSections = useRef<HTMLDivElement>(null);
  const suppressToggle = useRef(false);
  const [removed, setRemoved] = useState<{ id: string; name: string } | null>(null);
  const assigned = new Set(state.projectSections.flatMap(section => section.projectIds));
  const byId = new Map(projects.map(project => [project.id, project]));
  const customBuckets = [{ id: null, name: "Projects", projectIds: [...new Set([...state.unassignedProjectOrder, ...projects.map(project => project.id)])].filter(id => !assigned.has(id)) }, ...state.projectSections];
  const buckets = state.projectSortMode === "activity"
    ? customBuckets.map(bucket => ({ ...bucket, projectIds: [...bucket.projectIds].sort((a, b) =>
      (activity.get(b) ?? -Infinity) - (activity.get(a) ?? -Infinity) || 0) }))
    : customBuckets;
  const displayedOrder = state.projectSortMode === "activity"
    ? buckets.flatMap(bucket => bucket.projectIds.filter(id => byId.has(id)))
    : undefined;
  const sectionIds = state.projectSections.map(section => section.id);
  function isAt(target: SidebarDrop) {
    if (target.kind === "section") return isAtDropPosition(sectionIds, target);
    if (target.kind === "hide") return state.hiddenProjectIds.includes(target.id);
    const bucket = buckets.find(bucket => bucket.id === target.sectionId);
    return !!bucket && isAtDropPosition(bucket.projectIds.filter(id => byId.has(id)), target);
  }

  const landed = landing && isAt(landing.target) ? landing.target : undefined;
  const opening = !closing && landed?.kind === "project" ? (landed.sectionId ?? "unassigned") : undefined;
  const shown = closing ? null : preview ?? (!landed ? landing : null);
  const compact = closing?.items ?? compactDrag ?? (landed ? undefined : landing?.geometry.items);
  const visibleCompact = closing?.items ?? (paintedCompact === compact ? compact : undefined);
  const compactVisible = visibleCompact !== undefined;
  const drawnBuckets = closing?.buckets ?? buckets;
  const drawnHidden = closing?.before.sourceHidden ?? hiddenProjects;
  const showHidden = drawnHidden.length > 0 || showEmptyHidden || landing?.target.kind === "hide" || !!closing?.before.items.has("header:hidden");
  const sectionDrag = compact?.keys().next().value?.startsWith("section:") ?? false;
  const renderProjectsById = closing ? new Map([...projects, ...hiddenProjects].map(project => [project.id, project])) : byId;
  const lastCompactSlot = peeked.length && visibleCompact ? Array.from((closing?.before.items ?? visibleCompact).values()).at(-1) : undefined;
  const sourceKey = shown ? `${shown.target.kind === "hide" ? "project" : shown.target.kind}:${shown.target.id}` : undefined;
  const shifts = shown && sourceKey ? workspaceGapShifts(shown.geometry.items, sourceKey, shown.boundary, shown.geometry.gap) : undefined;

  useLayoutEffect(() => {
    seenProjects.current = new Set(projects.map(project => project.id));
    if (opening !== undefined) setCollapsed(values => values.includes(opening) ? values.filter(key => key !== opening) : values);
    if (!closing && (landed || landing?.settled)) {
      setLanding(null);
      setPeeked([]);
    }
  }, [projects, opening, landed, landing, closing]);

  useLayoutEffect(() => {
    if (!closing) return;
    const timer = setTimeout(() => {
      setClosing(null);
      setPeeked(values => values.filter(key => key === closing.keep));
    }, SLIDE_DURATION);
    return () => clearTimeout(timer);
  }, [closing]);

  useLayoutEffect(() => {
    if (!compact || visibleCompact) return;
    const container = root.current;
    const view = container?.ownerDocument.defaultView;
    const fades: Animation[] = [];
    const row = compact.keys().next().value;
    const kind = row?.startsWith("section:") ? "section" : "project";
    if (container && view && !view.matchMedia("(prefers-reduced-motion: reduce)").matches && typeof container.animate === "function") {
      for (const body of Array.from(container.querySelectorAll<HTMLElement>(`[data-workspace-drag-body="${kind}"]`))) {
        if (body.closest("[inert]") || !body.offsetHeight) continue;
        fades.push(body.animate([
          { opacity: view.getComputedStyle(body).opacity },
          { opacity: 0 },
        ], { duration: 100, easing: "cubic-bezier(0.23, 1, 0.32, 1)", fill: "forwards" }));
      }
    }
    if (!fades.length) {
      setPaintedCompact(compact);
      return;
    }
    let current = true;
    void Promise.allSettled(fades.map(fade => fade.finished)).then(() => { if (current) setPaintedCompact(compact); });
    return () => { current = false; for (const fade of fades) fade.cancel(); };
  }, [compact, visibleCompact]);

  useLayoutEffect(() => {
    const active = gesture.current;
    const container = root.current;
    const scroller = container?.closest<HTMLElement>('[data-sidebar="content"]');
    if (!visibleCompact || !active || !container) return;
    active.targetReadyY = active.lastY;
    if (!scroller) return;
    const source = visibleCompact.get(`${active.kind}:${active.id}`);
    if (!source || container.getBoundingClientRect().top + source.top >= scroller.getBoundingClientRect().top) return;
    // Only compensate when packing would otherwise send the grabbed row above the viewport.
    const before = scroller.scrollTop;
    scroller.scrollTop += source.top - source.originalTop;
    const applied = scroller.scrollTop - before;
    return () => { if (container.isConnected && applied) scroller.scrollTop -= applied; };
  }, [compactVisible]);

  useLayoutEffect(() => {
    const active = gesture.current;
    const container = root.current;
    if (active?.kind !== "project" || !active.geometry || !container || !peeked.length) return;
    const previous = active.geometry;
    const newlyPeeked = previous.buckets.filter(bucket => bucket.sectionId !== null && peeked.includes(bucket.sectionId) && !bucket.peeked);
    if (!newlyPeeked.length) return;
    const projectElements = new Map(Array.from(container.querySelectorAll<HTMLElement>('[data-project-drop-motion^="project:"]'))
      .map(element => [element.dataset.projectDropMotion!, element] as const));
    let items = previous.items;
    const revealed = new Map<string, string[]>();
    for (const bucket of newlyPeeked) {
      const sectionId = bucket.sectionId!;
      const rows = new Map<string, DragBox>();
      const ids = previous.sourceBuckets.find(value => value.id === sectionId)?.projectIds ?? [];
      for (const id of ids) {
        const element = projectElements.get(`project:${id}`);
        const header = element?.querySelector<HTMLElement>("[data-project-drag-header]");
        if (!element || !header) continue;
        const box = dragBox(container, element);
        const headerBox = dragBox(container, header);
        rows.set(`project:${id}`, { ...box, height: headerBox.top + headerBox.height - box.top });
      }
      revealed.set(sectionId, ids.filter(id => rows.has(`project:${id}`)));
      items = insertCompactRows(items, `header:${sectionId}`, rows);
    }
    active.geometry = { ...previous, items, buckets: previous.buckets.map(bucket => {
      const ids = (bucket.sectionId !== null ? revealed.get(bucket.sectionId) : undefined) ?? bucket.ids;
      return { ...bucket, ids, peeked: bucket.sectionId !== null && peeked.includes(bucket.sectionId),
        header: items.get(`header:${bucket.sectionId ?? "unassigned"}`), rows: ids.map(id => items.get(`project:${id}`)!) };
    }) };
    setCompactDrag(items);
    setPaintedCompact(items);
    active.preview = destinationAt({ clientX: active.lastX, clientY: active.lastY }, active);
    setPreview(active.preview);
  }, [peeked]);
  function dragClass(key: string, entering = false) {
    const packed = compact?.has(key) || closing?.rows.has(key);
    const transition = packed
      ? "transition-[translate] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none"
      : !compact && !landed && entering ? "transition-opacity duration-200 starting:opacity-0 motion-reduce:transition-none" : "";
    return `${transition}${packed || key === sourceKey ? " pointer-events-none [&_*]:pointer-events-none" : ""}${key === sourceKey ? " relative z-20 opacity-55" : ""}`;
  }

  function compactOffset(key: string) {
    const slot = visibleCompact?.get(key);
    return (slot ? slot.top - slot.originalTop : 0) + (shifts?.get(key) ?? 0);
  }

  function dragStyle(key: string, peekHeader?: string) {
    const retiring = closing?.rows.has(key) ? closing.before.items : undefined;
    const slot = visibleCompact?.get(key) ?? retiring?.get(key);
    const oldHeader = peekHeader ? retiring?.get(peekHeader) : undefined;
    // The preview pane follows its section heading; child coordinates are local to that pane.
    const shift = retiring && slot && oldHeader
      ? slot.top - slot.originalTop - (oldHeader.top - oldHeader.originalTop)
      : compactOffset(key) - (slot && peekHeader ? compactOffset(peekHeader) : 0);
    return {
      translate: shift ? `0 ${shift}px` : undefined,
      clipPath: slot ? `inset(0 0 max(0px, calc(100% - ${slot.height}px)) 0)` : undefined,
    };
  }

  function save() {
    if (!edit?.name.trim() || visibility.pending) return;
    const value = edit;
    void (value.id === null ? visibility.createSection(value.name.trim()) : visibility.renameSection(value.id, value.name.trim())).then(ok => { if (ok) setEdit(current => current === value ? null : current); });
  }

  function measureGesture(current: SectionGesture): DragGeometry | undefined {
    const container = root.current;
    if (!container) return undefined;
    const attribute = `data-${current.kind}-drop-motion`;
    const elements = new Map(Array.from(container.querySelectorAll<HTMLElement>(`[${attribute}]`))
      .filter(element => !element.closest("[inert]"))
      .map(element => [element.getAttribute(attribute)!, element] as const));
    const sourceKey = `${current.kind}:${current.id}`;
    if (!elements.has(sourceKey)) return undefined;
    const items = new Map<string, DragBox>();
    const heights = new Map<string, number>();
    // Hidden projects retain their stored section membership, but their slots belong only to Hidden.
    const sourceBuckets = buckets.map(bucket => ({ ...bucket, projectIds: bucket.projectIds.filter(id => byId.has(id)) }));
    const keys = current.kind === "section" ? sectionIds.map(id => `section:${id}`) : [
      ...sourceBuckets.flatMap(({ id, projectIds }) => {
        const key = id ?? "unassigned";
        return [...(id === null ? [] : [`divider:${key}`]), `header:${key}`, ...projectIds.map(id => `project:${id}`)];
      }),
      "divider:hidden", "header:hidden", ...hiddenProjects.map(project => `project:${project.id}`),
    ];
    for (const key of keys) {
      const element = elements.get(key);
      if (!element) continue;
      const box = dragBox(container, element);
      items.set(key, box);
      const header = current.kind === "section"
        ? element.querySelector<HTMLElement>('[data-project-drop-motion^="header:"]')
        : key.startsWith("project:") ? element.querySelector<HTMLElement>("[data-project-drag-header]") : null;
      if (header) {
        const headerBox = dragBox(container, header);
        heights.set(key, headerBox.top + headerBox.height - box.top);
      }
    }
    const gap = current.kind === "section" && namedSections.current
      ? Number.parseFloat(getComputedStyle(namedSections.current).rowGap) || 0 : 0;
    const compact = compactDragSlots(items, heights, sourceKey, current.kind === "section" ? gap : undefined);
    return {
      items: compact, gap, sourceHidden: hiddenProjects,
      sourceBuckets,
      buckets: current.kind === "section" ? [] : sourceBuckets.map(bucket => {
        const ids = bucket.projectIds.filter(id => compact.has(`project:${id}`));
        return { sectionId: bucket.id, header: compact.get(`header:${bucket.id ?? "unassigned"}`), ids,
          rows: ids.map(id => compact.get(`project:${id}`)!) };
      }),
    };
  }

  useLayoutEffect(() => {
    const active = gesture.current;
    if (!showEmptyHidden || active?.kind !== "project" || active.geometry) return;
    active.geometry = measureGesture(active);
    if (active.geometry) setCompactDrag(active.geometry.items);
  }, [showEmptyHidden]);

  function destinationAt(event: Pick<PointerEvent<HTMLElement>, "clientX" | "clientY">, current: SectionGesture): Preview | null {
    const container = root.current;
    const geometry = current.geometry;
    if (!container || !geometry || !current.targetArmed) return null;
    const scroller = container.closest<HTMLElement>('[data-sidebar="content"]');
    if (scroller && !isWithinDropList(scroller, event)) return null;
    const y = event.clientY - container.getBoundingClientRect().top;
    if (current.kind === "section") {
      if (!namedSections.current || !isWithinDropList(namedSections.current, event)) return null;
      const destination = compactSectionDestination(geometry.items, `section:${current.id}`, y, geometry.gap);
      if (!destination) return null;
      const target: SidebarDrop = { kind: "section", id: current.id, beforeId: destination.beforeKey?.slice("section:".length) ?? null };
      return isAt(target) ? null : { target, geometry, boundary: destination.boundary };
    }
    const hit = (box: DragBox) => hitDragBox(box, event.clientX, y);
    function targetForBucket(bucket: BucketGeometry, edge?: "start" | "end"): Preview | null {
      if (!geometry) return null;
      const rows = bucket.rows.flatMap((box, index) => bucket.ids[index] === current.id ? [] : [{ id: bucket.ids[index]!, box }]);
      const before = edge === "start" ? rows[0] : edge === "end" ? undefined : rows.find(({ box }) => y < box.top + box.height / 2);
      // A collapsed bucket's first project is not measured until the preview opens.
      const firstId = edge === "start" && !before
        ? buckets.find(value => value.id === bucket.sectionId)?.projectIds.find(id => id !== current.id && byId.has(id))
        : undefined;
      const last = rows.at(-1)?.box ?? bucket.header;
      if (!last) return null;
      const target: SidebarDrop = { kind: "project", id: current.id, sectionId: bucket.sectionId, beforeId: before?.id ?? firstId ?? null };
      return isAt(target) ? null : { target, geometry, boundary: before?.box.top ?? last.top + last.height };
    }

    const lastBucket = geometry.buckets.at(-1);
    const lastRow = lastBucket?.rows.at(-1) ?? lastBucket?.header;
    const hiddenHeader = geometry.items.get("header:hidden");
    const hiddenIds = geometry.sourceHidden.map(project => project.id);
    const fromHidden = hiddenIds.includes(current.id);
    const previewShifts = current.preview?.geometry === geometry
      ? workspaceGapShifts(geometry.items, `project:${current.id}`, current.preview.boundary) : undefined;
    const hiddenDivider = geometry.items.get("divider:hidden");
    const previous = current.preview?.target;
    if (previous?.kind === "project" && previous.beforeId === null && previewShifts) {
      const index = geometry.buckets.findIndex(bucket => bucket.sectionId === previous.sectionId);
      const selected = geometry.buckets[index];
      const next = geometry.buckets[index + 1];
      const dividerKey = next ? `divider:${next.sectionId}` : "divider:hidden";
      const divider = geometry.items.get(dividerKey);
      const bottom = selected?.rows.at(-1) ?? selected?.header;
      const shift = previewShifts.get(dividerKey) ?? 0;
      if (selected && divider && bottom && shift > 0 && hitRestoreGap(bottom, divider, event.clientX, y, shift)) {
        return targetForBucket(selected, "end");
      }
    }
    if (fromHidden && lastBucket && lastRow && hiddenDivider
      && hitRestoreGap(lastRow, hiddenDivider, event.clientX, y, previewShifts?.get("divider:hidden"))) {
      return targetForBucket(lastBucket, "end");
    }
    if (hiddenHeader && hitHiddenBucket(geometry.items, hiddenIds, current.id, event.clientX, y, fromHidden ? previewShifts : undefined)) {
      if (fromHidden) return null;
      const first = hiddenIds.flatMap(id => geometry.items.get(`project:${id}`) ?? [])[0];
      return { target: { kind: "hide", id: current.id, beforeId: null }, geometry,
        boundary: first?.top ?? hiddenHeader.top + hiddenHeader.height };
    }
    const tailEnd = hiddenHeader?.top ?? (lastRow ? lastRow.top + lastRow.height : 0);
    const index = hitProjectBand(geometry.buckets.map(bucket => ({ header: bucket.header, divider: geometry.items.get(`divider:${bucket.sectionId}`) })), tailEnd, event.clientX, y);
    const bucket = index === undefined ? undefined : geometry.buckets[index];
    if (bucket) return targetForBucket(bucket, bucket.header && y < bucket.header.top + bucket.header.height ? "start" : undefined);
    if (lastBucket && lastRow && (!fromHidden || previous?.kind === "project") && hitProjectTail(lastRow, event.clientX, y)) {
      return targetForBucket(lastBucket, "end");
    }
    return null;
  }

  function clearPeekIntent() {
    if (peekIntent.current) clearTimeout(peekIntent.current.timer);
    peekIntent.current = null;
  }

  function closePeeks(geometry: DragGeometry | undefined, keep?: string) {
    const retired = geometry?.buckets.filter(bucket => bucket.peeked && bucket.sectionId !== null && bucket.sectionId !== keep) ?? [];
    const rows = new Set(retired.flatMap(bucket => bucket.ids.map(id => `project:${id}`)));
    const reduced = root.current?.ownerDocument.defaultView?.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!geometry || !rows.size || reduced) {
      setPeeked(values => values.every(key => key === keep) ? values : values.filter(key => key === keep));
      return;
    }
    setClosing(current => current && (current.keep === undefined || keep !== undefined) ? current : { keep, rows, ids: new Set(retired.map(bucket => bucket.sectionId!)),
      items: removeCompactRows(geometry.items, rows), before: geometry, buckets: geometry.sourceBuckets });
  }

  function schedulePeek(active: SectionGesture, destination: Preview | null) {
    function eligibleSection(preview: Preview | null) {
      const target = preview?.target;
      if (target?.kind !== "project" || target.sectionId === null || !collapsed.includes(target.sectionId)) return undefined;
      const sectionId = target.sectionId;
      if (active.geometry?.buckets.some(bucket => bucket.sectionId === sectionId && bucket.peeked)) return undefined;
      return buckets.some(bucket => bucket.id === sectionId && bucket.projectIds.some(id => byId.has(id))) ? sectionId : undefined;
    }
    const sectionId = eligibleSection(destination);
    if (sectionId === peekIntent.current?.sectionId) return;
    clearPeekIntent();
    if (sectionId === undefined) return;
    peekIntent.current = { sectionId, timer: setTimeout(() => {
      peekIntent.current = null;
      if (gesture.current === active && eligibleSection(destinationAt({ clientX: active.lastX, clientY: active.lastY }, active)) === sectionId) {
        setPeeked(current => current.includes(sectionId) ? current : [...current, sectionId]);
      }
    }, 450) };
  }
  function startSection(event: PointerEvent<HTMLElement>, movingId: string | null, kind: SectionGesture["kind"] = "section") {
    if (gesture.current || event.pointerType !== "mouse" || event.button !== 0) return;
    suppressToggle.current = false;
    if (!movingId || (kind === "section" && sectionIds.length < 2) || visibility.pending || landing) return;
    if (closing) { setClosing(null); setPeeked([]); }
    const target = event.target;
    if (!(target instanceof Element) || !event.currentTarget.contains(target) || target.closest("[data-section-action]")) return;
    const handle = target.closest("button") ?? event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    gesture.current = { id: movingId, kind, handle, pointerId: event.pointerId, startY: event.clientY, lastX: event.clientX, lastY: event.clientY };
  }

  function moveSection(event: PointerEvent<HTMLElement>) {
    const current = gesture.current;
    if (!current || current.pointerId !== event.pointerId) return;
    current.lastX = event.clientX;
    current.lastY = event.clientY;
    if (current.targetReadyY !== undefined && event.clientY !== current.targetReadyY) {
      current.targetArmed = true;
    }
    if (!current.geometry) {
      if (Math.abs(event.clientY - current.startY) < 5) return;
      suppressToggle.current = true;
      if (current.kind === "project" && !showHidden) {
        // Mount the empty destination before measuring the compact list.
        setShowEmptyHidden(true);
        return;
      }
      current.geometry = measureGesture(current);
      if (current.geometry) setCompactDrag(current.geometry.items);
    }
    const scroller = root.current?.closest<HTMLElement>('[data-sidebar="content"]');
    if (scroller && current.geometry && current.targetArmed && isWithinDropList(scroller, event)) {
      const { top, bottom } = scroller.getBoundingClientRect();
      const slots = Array.from(current.geometry.items.values());
      const first = slots?.[0];
      const last = slots?.at(-1);
      const origin = root.current?.getBoundingClientRect().top ?? 0;
      if (event.clientY < top + 32 && (!first || origin + first.top < top)) scroller.scrollBy({ top: -20 });
      else if (event.clientY > bottom - 32 && (!last || origin + last.top + last.height > bottom)) scroller.scrollBy({ top: 20 });
    }
    const next = destinationAt(event, current);
    current.preview = next;
    if (current.kind === "project") schedulePeek(current, next);
    setPreview(previous => previous?.geometry === next?.geometry && previous?.boundary === next?.boundary && previous?.target.kind === next?.target.kind && previous?.target.beforeId === next?.target.beforeId
      ? previous : next);
  }

  function cancelGesture(keepSection?: string) {
    const current = gesture.current;
    gesture.current = null;
    if (current?.handle.hasPointerCapture(current.pointerId)) current.handle.releasePointerCapture(current.pointerId);
    setPreview(null);
    setCompactDrag(undefined);
    setShowEmptyHidden(false);
    clearPeekIntent();
    closePeeks(current?.geometry, keepSection);
  }

  useEffect(() => {
    const document = root.current?.ownerDocument;
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape" || !gesture.current?.geometry) return;
      event.preventDefault();
      cancelGesture();
    }
    document?.addEventListener("keydown", escape);
    return () => { document?.removeEventListener("keydown", escape); clearPeekIntent(); };
  }, []);

  function endSection(event: PointerEvent<HTMLElement>, commit: boolean) {
    const current = gesture.current;
    if (!current || current.pointerId !== event.pointerId) return;
    const destination = commit && !visibility.pending ? destinationAt(event, current) : null;
    if (destination) {
      const next = { ...destination, settled: false };
      const { target } = next;
      setLanding(next);
      const request = target.kind === "project"
        ? visibility.assignSection(target.id, target.sectionId, target.beforeId, displayedOrder,
          destination.geometry.sourceHidden.some(project => project.id === target.id) ? true : undefined)
        : target.kind === "hide" ? visibility.hideProject(target.id) : visibility.reorderSection(target.id, target.beforeId);
      void request.then(saved => {
        if (!saved) closePeeks(next.geometry);
        setLanding(pending => pending === next ? { ...next, settled: true } : pending);
      });
    }
    cancelGesture(destination?.target.kind === "project" ? destination.target.sectionId ?? undefined : undefined);
  }
  function editor() {
    return <header className="relative flex items-center px-2 py-1 pr-14 text-xs">
      <input autoFocus aria-label="Section name" placeholder="New section…" className="min-w-0 flex-1 bg-transparent outline-none" value={edit?.name} maxLength={80} readOnly={visibility.pending} onChange={event => setEdit(current => current && { ...current, name: event.target.value })} onKeyDown={event => { if (event.nativeEvent.isComposing) return; if (event.key === "Enter") save(); if (event.key === "Escape") setEdit(null); }} />
      <div className="absolute right-1 top-1/2 flex -translate-y-1/2 gap-1">
        <SidebarTooltip label="Cancel"><button aria-label="Cancel" className={action} onClick={() => setEdit(null)}><Icon name="X" className="size-4" /></button></SidebarTooltip>
        <SidebarTooltip label="Save section" disabled={!edit?.name.trim() || visibility.pending}><button aria-label="Save section" disabled={!edit?.name.trim() || visibility.pending} className={`${action} disabled:opacity-40`} onClick={save}><Icon name="Check" className="size-4" /></button></SidebarTooltip>
      </div>
    </header>;
  }


  function projectHandle(projectId: string, onKeyDown: ProjectDragHandleProps["onKeyDown"] = () => {}): ProjectDragHandleProps {
    return {
      className: `select-none ${sourceKey === `project:${projectId}` ? "cursor-grabbing" : "cursor-pointer"}`,
      onPointerDown: event => startSection(event, projectId, "project"),
      onPointerMove: moveSection,
      onPointerUp: event => endSection(event, true),
      onPointerCancel: event => endSection(event, false),
      onClickCapture: event => {
        if (!suppressToggle.current || event.detail === 0) return;
        suppressToggle.current = false;
        event.preventDefault();
        event.stopPropagation();
      },
      onKeyDown,
    };
  }

  function renderHiddenBucket(): ReactElement {
    const contentId = `${id}-hidden`;
    return <>
      <div role="separator" data-project-drop-motion="divider:hidden" style={dragStyle("divider:hidden")}
        className={`border-t border-sidebar-border/25 ${dragClass("divider:hidden")}${sectionDrag ? " invisible" : ""}`} />
      <section aria-label="Hidden" inert={sectionDrag} className={sectionDrag ? "invisible" : undefined}>
        <h2 data-project-drop-motion="header:hidden" style={dragStyle("header:hidden")}
          className={`group/section-header relative px-2 py-1 text-xs font-normal text-muted-foreground/70 ${dragClass("header:hidden")}`}>
          <button aria-expanded={!hiddenCollapsed} aria-controls={contentId} disabled={!drawnHidden.length}
            className={`flex w-full cursor-pointer items-center gap-2 text-left ${sectionHitAbove}`}
            onClick={() => setHiddenCollapsed(current => !current)} type="button">
            <span aria-hidden="true" className="absolute inset-0" />
            <span className="flex min-w-0 items-center gap-1">
              <span className="flex min-w-0 items-center">Hidden<SectionCount count={drawnHidden.length} visible={hiddenCollapsed && drawnHidden.length > 0} /></span>
              <SectionChevron collapsed={hiddenCollapsed} />
            </span>
          </button>
        </h2>
        <SlidingContent collapsed={hiddenCollapsed} contentId={contentId} fade>
          <ul className="pt-1">{drawnHidden.map(project => {
            const key = `project:${project.id}`;
            return renderHidden(project, projectHandle(project.id), { className: `relative ${dragClass(key)}`, style: dragStyle(key),
              onLostPointerCapture: event => endSection(event, false) });
          })}</ul>
        </SlidingContent>
      </section>
    </>;
  }
  function renderBucket(section: (typeof buckets)[number], index: number): ReactElement {
      const key = section.id ?? "unassigned";
      const contentId = `${id}-${key}`;
      const openOnDrop = section.id !== null && opening === key && collapsed.includes(key);
      const closed = section.id !== null && !openOnDrop && collapsed.includes(key);
      const peeking = closed && peeked.includes(key);
      const entries = section.projectIds.flatMap(id => renderProjectsById.get(id) ?? []);
      const sectionLabel = <span className="flex min-w-0 items-center gap-2">
        <span className="flex min-w-0 items-center">
          <span className="truncate">{section.name}</span>
          <SectionCount count={entries.length} visible={closed} />
        </span>
      </span>;
      const global = section.id === null;
      const bulkProjects = global ? projects : entries;
      const collapseAll = bulkProjects.some(project => !state.collapsedProjectIds.includes(project.id));
      const bulkLabel = `${collapseAll ? "Collapse" : "Expand"} ${global ? "all projects" : `projects in ${section.name}`}`;
      const actionsAlwaysVisible = section.id === null || state.namedSectionActions === "always";
      const actionCount = Number(localHostId !== null) + Number(bulkProjects.length > 0) + 1;
      const titlePadding = actionCount === 4 ? "pr-28" : actionCount === 3 ? "pr-20" : "pr-14";
      const sectionKey = `section:${key}`;
      const headerKey = `header:${key}`;
      const peekHeader = peeking ? visibleCompact?.get(headerKey) : undefined;
      const peekOffset = peeking ? compactOffset(headerKey) : 0;
      const peekHeight = peekHeader && !closing?.ids.has(key) ? Math.max(0, ...entries.map(project => {
        const projectKey = `project:${project.id}`;
        const row = visibleCompact?.get(projectKey);
        return row ? row.originalTop + compactOffset(projectKey) + row.height - (peekHeader.originalTop + peekOffset + peekHeader.height) : 0;
      })) : 0;
      const dividerKey = `divider:${key}`;
      const previousSection = sectionIds[index - 2];
      const hasNextSection = index < sectionIds.length;
      const moveItem = "cursor-pointer rounded-sm px-2 py-1.5 text-xs outline-none focus:bg-state-hover data-[disabled]:cursor-default data-[disabled]:opacity-40";
      return <div key={key} data-section-drop-motion={index ? sectionKey : undefined}
        className={index ? `relative flex flex-col gap-2 ${dragClass(sectionKey)}` : "contents"}
        style={index ? dragStyle(sectionKey) : undefined}>
        {index ? <div role="separator" data-project-drop-motion={dividerKey} style={dragStyle(dividerKey)} className={`border-t border-sidebar-border/25 ${dragClass(dividerKey)}`} /> : null}
        <section aria-label={section.name} ref={index ? undefined : root} style={!index && lastCompactSlot ? { minHeight: lastCompactSlot.top + lastCompactSlot.height } : undefined} className={index ? "relative" : "relative [overflow-anchor:none]"}>
          {edit !== null && edit.id === section.id && section.id !== null ? <div data-project-drop-motion={headerKey} style={dragStyle(headerKey)} className={dragClass(headerKey)}>{editor()}</div> : <header
            data-workspace-toolbar={index === 0 ? "" : undefined}
            data-toolbar-bottom-gap={index === 0 && !entries.length && (drawnBuckets.length > 1 || showHidden || edit?.id === null) ? "" : undefined}
            data-project-drop-motion={headerKey}
            style={dragStyle(headerKey)}
            className={`group/section-header relative flex select-none items-center gap-1 px-2 min-h-[26px] text-xs leading-[18px] text-muted-foreground/70 ${dragClass(headerKey)} ${sourceKey === sectionKey ? "cursor-grabbing [&_button:not([data-section-action]_button)]:cursor-grabbing" : ""}`}
            onPointerDown={event => startSection(event, section.id)}
            onPointerMove={moveSection}
            onPointerUp={event => endSection(event, true)}
            onPointerCancel={event => endSection(event, false)}
            onLostPointerCapture={event => endSection(event, false)}
            onClickCapture={event => { if (suppressToggle.current && event.detail > 0) { suppressToggle.current = false; event.preventDefault(); event.stopPropagation(); } }}
          >
            {section.id === null ? <div data-section-action className={`min-w-0 flex-1 ${titlePadding}`}>
              <SectionSortMenu label="Sort projects" pending={visibility.pending} mode={state.projectSortMode}
                modes={[["custom", "Custom"], ["activity", "By last activity"]]} onSort={mode => { void visibility.setProjectSortMode(mode); }} />
            </div> : <h2 className={`min-w-0 flex-1 ${titlePadding}`}>
              {entries.length > 0 ? (
                <button type="button" className={`flex w-full cursor-pointer items-center gap-1 text-left ${sectionHitAbove} ${closed && (index < drawnBuckets.length - 1 || showHidden) ? sectionHitBelow : ""}`} aria-expanded={!closed} aria-controls={contentId} onClick={() => setCollapsed(current => closed ? current.filter(id => id !== key) : [...current, key])}><span aria-hidden="true" className="absolute inset-0" />{sectionLabel}<SectionChevron collapsed={closed} /></button>
              ) : sectionLabel}
            </h2>}
            <div data-section-action className={`pointer-events-none absolute inset-y-0 right-1 z-10 flex items-stretch gap-1 [&_button]:h-full [&_button]:pointer-events-auto ${actionsAlwaysVisible ? "" : `${sectionHoverVisibility} [@media(hover:hover)]:has-[[aria-expanded=true]]:opacity-100`}`}>
              {bulkProjects.length > 0 ? (
                <SidebarTooltip label={bulkLabel} disabled={visibility.pending}>
                  <button type="button" className={action} aria-label={bulkLabel} disabled={visibility.pending} onClick={async () => {
                    const saved = await visibility.setProjectsCollapsed(bulkProjects.map(project => project.id), collapseAll);
                    if (saved && !collapseAll) setCollapsed(current => global ? [] : current.filter(id => id !== key));
                  }}>
                    <BulkFoldIcon collapse={collapseAll} />
                  </button>
                </SidebarTooltip>
              ) : null}
              {localHostId !== null ? <SidebarTooltip label="Add project">
                <button type="button" aria-label="Add project" className={action} disabled={pickerPending || visibility.pending} onClick={() => { void addLocalProject(section.id); }}>
                  <Icon name="FolderPlus" className="size-4" aria-hidden="true" />
                </button>
              </SidebarTooltip> : null}
              {section.id === null ? (
                <SidebarTooltip label="New section"><button className={action} aria-label="New section" onClick={() => { setCollapsed(current => current.filter(id => id !== key)); setEdit(current => current ?? { id: null, name: "" }); }}><Icon name="SectionAdd" className="size-3.5" /></button></SidebarTooltip>
              ) : (
                <DropdownMenu.Root>
                  <SidebarTooltip label="Section actions"><DropdownMenu.Trigger asChild><button className={`${action} aria-expanded:text-foreground`} aria-label="Section actions"><Icon name="MoreHorizontal" className="size-4" /></button></DropdownMenu.Trigger></SidebarTooltip>
                  <DropdownMenu.Portal>
                    <DropdownMenu.Content {...portalScopeProps} align="end" sideOffset={4} collisionPadding={8} className="z-50 min-w-28 overflow-hidden rounded-md border border-border bg-popover p-1 text-popover-foreground shadow-md data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=open]:fade-in-0 data-[state=closed]:fade-out-0 data-[state=open]:zoom-in-95 data-[state=closed]:zoom-out-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 motion-reduce:animate-none">
                      <DropdownMenu.Item className={moveItem} disabled={visibility.pending || previousSection === undefined}
                        onSelect={() => { if (previousSection !== undefined) void visibility.reorderSection(key, previousSection); }}>Move up</DropdownMenu.Item>
                      <DropdownMenu.Item className={moveItem} disabled={visibility.pending || !hasNextSection}
                        onSelect={() => { if (hasNextSection) void visibility.reorderSection(key, sectionIds[index + 1] ?? null); }}>Move down</DropdownMenu.Item>
                      <DropdownMenu.Separator className="my-1 border-t border-border" />
                      <DropdownMenu.Item className="cursor-pointer rounded-sm px-2 py-1.5 text-xs outline-none focus:bg-state-hover" onSelect={() => { if (!edit) setEdit({ id: key, name: section.name }); }}>Rename section…</DropdownMenu.Item>
                      <DropdownMenu.Item className="cursor-pointer rounded-sm px-2 py-1.5 text-xs text-destructive outline-none focus:bg-destructive/15" onSelect={() => setRemoved({ id: key, name: section.name })}>Delete section…</DropdownMenu.Item>
                    </DropdownMenu.Content>
                  </DropdownMenu.Portal>
                </DropdownMenu.Root>
              )}
            </div>
          </header>}
          {index === 0 && entries.length > 0 ? <div role="separator" className="my-2 border-t border-sidebar-border/25" /> : null}
          <SlidingContent collapsed={closed} contentId={contentId} fade instant={openOnDrop} peek={peeking ? { height: peekHeight, offset: peekOffset, animateOffset: peekHeight > 0 || closing?.ids.has(key) } : undefined} workspaceDragBody={index ? "section" : undefined}>
            {entries.map((project, projectIndex) => <div key={project.id} data-project-drop-motion={`project:${project.id}`}
              className={`relative ${dragClass(`project:${project.id}`, !seenProjects.current.has(project.id))}`}
              style={dragStyle(`project:${project.id}`, peeking ? headerKey : undefined)}
              onLostPointerCapture={event => endSection(event, false)}>
              {render(project, projectHandle(project.id, event => {
                  if (visibility.pending || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
                  event.preventDefault();
                  const before = event.key === "ArrowUp" ? entries[projectIndex - 1]?.id : projectIndex + 1 < entries.length ? entries[projectIndex + 2]?.id ?? null : undefined;
                  if (before !== undefined) void visibility.assignSection(project.id, section.id, before, displayedOrder);
              }), closed)}
            </div>)}
            {index === 0 && (drawnBuckets.length > 1 || showHidden || edit?.id === null) ? <div className="flex flex-col gap-2 pt-2">
              {edit?.id === null ? <>
                <div role="separator" className="border-t border-sidebar-border/25" />
                <section className="transition-opacity duration-200 motion-reduce:transition-none starting:opacity-0">{editor()}</section>
              </> : null}
              {drawnBuckets.length > 1 ? <div ref={namedSections} className="flex flex-col gap-2">
                {drawnBuckets.slice(1).map((bucket, i) => renderBucket(bucket, i + 1))}
              </div> : null}
              {showHidden ? renderHiddenBucket() : null}
            </div> : null}
          </SlidingContent>
        </section>
      </div>;
  }

  return <>
    <DropSettle kind="projects" layout={compact ? (sectionDrag ? "section" : "project") : "expanded"}
      lead={landed && landed.kind !== "section" ? `project:${landed.id}` : undefined}>
      {renderBucket(drawnBuckets[0]!, 0)}
    </DropSettle>
    {pickerError ? <p role="alert" className="px-2 py-1 text-xs text-destructive">{pickerError}</p> : null}
    <AlertDialog.Root open={removed !== null} onOpenChange={open => { if (!open) setRemoved(null); }}>
      <AlertDialog.Portal>
        <AlertDialog.Overlay {...portalScopeProps} className="fixed inset-0 z-50 bg-black/50 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=open]:fade-in-0 data-[state=closed]:fade-out-0 motion-reduce:animate-none" />
        <AlertDialog.Content {...portalScopeProps} className="fixed left-1/2 top-1/2 z-50 grid w-[calc(100%-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 gap-4 rounded-lg border border-border bg-background p-6 text-foreground shadow-lg duration-200 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=open]:fade-in-0 data-[state=closed]:fade-out-0 data-[state=open]:zoom-in-95 data-[state=closed]:zoom-out-95 data-[state=open]:slide-in-from-left-1/2 data-[state=open]:slide-in-from-top-[48%] data-[state=closed]:slide-out-to-left-1/2 data-[state=closed]:slide-out-to-top-[48%] motion-reduce:animate-none">
          <AlertDialog.Title className="text-lg font-semibold">Delete {removed?.name}?</AlertDialog.Title>
          <AlertDialog.Description className="text-sm text-muted-foreground">Projects move to Projects. Hidden projects stay hidden.</AlertDialog.Description>
          <div className="flex justify-end gap-2">
            <AlertDialog.Cancel className="cursor-pointer rounded-md border border-border px-3 py-2 text-sm hover:bg-state-hover">Cancel</AlertDialog.Cancel>
            <AlertDialog.Action className="cursor-pointer rounded-md bg-destructive px-3 py-2 text-sm text-destructive-foreground" onClick={() => { if (removed) void visibility.deleteSection(removed.id); }}>Delete section</AlertDialog.Action>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  </>;
}
