import { useEffect, useId, useState, type ReactNode } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "./tooltip";

export type StatusMarker = "draft" | "waiting" | "error" | "queue" | "success";


const MARKER_TRANSITION_MS = 150;

export const statusMarkerMotionCss = `
[data-workset-marker] {
  opacity: 1;
  transform: scale(1);
  transition: opacity ${MARKER_TRANSITION_MS}ms cubic-bezier(0.23, 1, 0.32, 1), transform ${MARKER_TRANSITION_MS}ms cubic-bezier(0.23, 1, 0.32, 1);
}
[data-workset-marker="exit"] { opacity: 0; transform: scale(0.97); }
@starting-style {
  [data-workset-marker="enter"] { opacity: 0; transform: scale(0.97); }
}
@media (prefers-reduced-motion: reduce) {
  [data-workset-marker],
  [data-workset-marker="exit"] {
    transform: none;
    transition: opacity ${MARKER_TRANSITION_MS}ms cubic-bezier(0.23, 1, 0.32, 1);
  }
  @starting-style {
    [data-workset-marker="enter"] { transform: none; }
  }
}
`;

function Marker({ kind, spinner }: { kind: StatusMarker; spinner: boolean }) {
  const cutout = useId();
  if (kind === "success") return (
    <span className={`flex items-center justify-center rounded-full bg-success text-white ${spinner ? "size-2" : "size-3.5"}`}>
      <svg viewBox="0 0 12 12" fill="none" className={spinner ? "size-2" : "size-3"}>
        <path d="M2.7 6.1 4.9 8.3 9.3 3.7" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </span>
  );
  const color = kind === "waiting" ? "text-warning" : kind === "error" ? "text-destructive" : "text-muted-foreground";
  return (
    <svg viewBox="0 0 16 16" className={`block size-3.5 ${color}`}>
      <mask id={cutout}>
        {kind === "draft"
          ? <path fill="white" d="M4 1h5.4v3.2c0 .8.6 1.4 1.4 1.4H14v7.6c0 1-.8 1.8-1.8 1.8H4c-1 0-1.8-.8-1.8-1.8V2.8C2.2 1.8 3 1 4 1Zm6.6.15 3.25 3.25H11a.4.4 0 0 1-.4-.4V1.15Z" />
          : <circle cx="8" cy="8" r="7" fill="white" />}
        <path fill="none" stroke="black" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" d={
          kind === "draft" ? "M5.2 8.2h5.5m-5.5 2.9h3.7" :
          kind === "waiting" ? "M6.1 6a1.95 1.95 0 1 1 3.1 1.6C8.4 8.2 8 8.4 8 9" :
          kind === "error" ? "M8 4.5v4.2" : "M8 4.1v4.2l2.8 1.6"
        } />
        {kind === "waiting" || kind === "error" ? <circle cx="8" cy="11.35" r=".85" fill="black" /> : null}
      </mask>
      <rect width="16" height="16" fill="currentColor" mask={`url(#${cutout})`} />
    </svg>
  );
}

export function ThreadStatusIcons({ marker, spinner, label, hideTooltip, fallback }: {
  marker: StatusMarker | null;
  spinner: boolean;
  label: string | null;
  hideTooltip: boolean;
  fallback: ReactNode;
}) {
  const [motion, setMotion] = useState({ current: marker, exiting: null as StatusMarker | null, enter: false });
  if (motion.current !== marker) {
    setMotion({ current: marker, exiting: motion.current, enter: true });
  }
  useEffect(() => {
    if (!motion.exiting) return;
    // Also clean up when animations are disabled or a pane is hidden.
    const timer = window.setTimeout(() => setMotion(current => current === motion ? { ...current, exiting: null } : current), MARKER_TRANSITION_MS);
    return () => window.clearTimeout(timer);
  }, [motion]);

  const hasMarker = marker !== null || motion.exiting !== null;
  const showStatus = spinner || hasMarker;
  const successOnly = (marker ?? motion.exiting) === "success" && (motion.exiting === null || motion.exiting === "success");
  const glyph = (
      <span role={label ? "img" : undefined} aria-label={label ?? undefined}
        className={`flex min-h-3 min-w-3 shrink-0 items-center justify-center ${successOnly ? "gap-0" : "gap-0.5"}`}>
        {hasMarker ? <span aria-hidden="true" className="grid shrink-0 place-items-center">
          {motion.exiting ? <span key={motion.exiting} data-workset-marker="exit" className="col-start-1 row-start-1"><Marker kind={motion.exiting} spinner={spinner} /></span> : null}
          {marker ? <span key={marker} data-workset-marker={motion.enter ? "enter" : "steady"} className="col-start-1 row-start-1"><Marker kind={marker} spinner={spinner} /></span> : null}
        </span> : null}
        {spinner ? <span aria-hidden="true" className={`block shrink-0 rounded-full border border-sidebar-ring border-t-transparent animate-spin motion-reduce:animate-none motion-reduce:border-t-sidebar-ring ${hasMarker ? "size-2" : "size-2.5"}`} /> : null}
        {!showStatus ? fallback : null}
      </span>
  );
  if (hideTooltip) return glyph;
  return (
    <Tooltip delayDuration={350} disableHoverableContent>
      <TooltipTrigger asChild>{glyph}</TooltipTrigger>
      {label !== null ? <TooltipContent>{label}</TooltipContent> : null}
    </Tooltip>
  );
}
