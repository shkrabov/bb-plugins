import { Component, createRef, type ReactNode } from "react";

interface Props {
  children: ReactNode;
  // Projects change from packed to expanded. Focus changes the ordered list of IDs.
  layout: string;
  lead?: string;
  kind: "focus" | "projects";
}

type Positions = { rows: Map<string, number>; bodies: Map<HTMLElement, string> };

// Snapshot the painted preview before React moves/remounts rows, not their layout
// at pointer-down. This also captures an interrupted transition mid-flight.
export class DropSettle extends Component<Props, {}, Positions | null> {
  private root = createRef<HTMLDivElement>();
  private running = new Map<HTMLElement, Animation>();

  private measure(previous: Props) {
    const root = this.root.current!;
    const attribute = previous.kind === "focus" ? "data-focus-motion"
      : previous.layout === "section" ? "data-section-drop-motion" : "data-project-drop-motion";
    const rows = new Map<string, { node: HTMLElement; top: number }>();
    const viewport = root.closest('[data-sidebar="content"]')?.getBoundingClientRect();
    for (const node of Array.from(root.querySelectorAll<HTMLElement>(`[${attribute}]`))) {
      if (node.closest("[inert]")) continue;
      const rect = node.getBoundingClientRect();
      if (!rect.height || (viewport && (rect.bottom < viewport.top || rect.top > viewport.bottom))) continue;
      rows.set(node.getAttribute(attribute)!, { node, top: rect.top });
    }
    return rows;
  }

  getSnapshotBeforeUpdate(previous: Props): Positions | null {
    if (previous.layout === this.props.layout || !this.root.current ||
        this.root.current.ownerDocument.defaultView?.matchMedia("(prefers-reduced-motion: reduce)").matches) return null;
    if (this.props.kind === "projects" && this.props.layout !== "expanded") return null;
    const bodies = new Map<HTMLElement, string>();
    if (previous.kind === "projects") {
      const selector = `[data-workspace-drag-body="${previous.layout}"]`;
      for (const body of Array.from(this.root.current.querySelectorAll<HTMLElement>(selector))) {
        if (body.closest("[inert]") || !body.offsetHeight) continue;
        const opacity = body.ownerDocument.defaultView!.getComputedStyle(body).opacity;
        if (opacity !== "1") bodies.set(body, opacity);
      }
    }
    return { rows: new Map(Array.from(this.measure(previous), ([key, row]) => [key, row.top])), bodies };
  }

  componentDidUpdate(previous: Props, _state: {}, before?: Positions | null) {
    if (!before) return;
    this.stop();
    // Read every destination before writing any transforms. Never animate height.
    const after = this.measure(previous);
    for (const [body, opacity] of before.bodies) {
      if (!body.isConnected || body.closest("[inert]")) continue;
      const fade = body.animate([{ opacity }, { opacity: 1 }],
        { duration: 100, easing: "cubic-bezier(0.23, 1, 0.32, 1)" });
      this.running.set(body, fade);
      fade.onfinish = () => { if (this.running.get(body) === fade) this.running.delete(body); };
    }
    for (const [key, { node, top }] of after) {
      const offset = (before.rows.get(key) ?? top) - top;
      if (Math.abs(offset) < 0.5 || !node.animate) continue;
      // Keep the carried row above the neighbors it crosses, even after the RPC resolves.
      const layer = this.props.lead === key ? { zIndex: "20", backgroundColor: "var(--sidebar)" } : {};
      const animation = node.animate([{ ...layer, transform: `translateY(${offset}px)` }, { ...layer, transform: "none" }],
        { duration: 150, easing: "cubic-bezier(0.23, 1, 0.32, 1)" });
      this.running.set(node, animation);
      animation.onfinish = () => { if (this.running.get(node) === animation) this.running.delete(node); };
    }
  }

  private stop() {
    for (const animation of this.running.values()) animation.cancel();
    this.running.clear();
  }

  componentWillUnmount() { this.stop(); }

  render() { return <div ref={this.root} className="contents">{this.props.children}</div>; }
}
