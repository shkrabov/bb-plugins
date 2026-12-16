import { useLayoutEffect, useRef, useState, type ReactElement } from "react";
import { createPortal } from "react-dom";
import { usePortalScopeProps } from "../lib/portal-scope";

export function SidebarErrorNotice({ message }: { message: string }): ReactElement {
  const scope = usePortalScopeProps();
  const anchor = useRef<HTMLSpanElement>(null);
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    const content = anchor.current?.closest('[data-sidebar="content"]');
    const footer = content?.parentElement?.querySelector(':scope > [data-sidebar="footer"]');
    if (!footer) return;

    // Use the footer of this sidebar, not another copy mounted for a different viewport.
    const target = footer.ownerDocument.createElement("div");
    target.style.flexShrink = "0";
    footer.before(target);
    setSlot(target);
    return () => target.remove();
  }, []);

  const notice = (
    <p
      {...scope}
      role="alert"
      className="mx-2 mb-1.5 rounded-md bg-surface-destructive px-2.5 py-2 text-pretty text-xs leading-relaxed text-destructive-text [overflow-wrap:anywhere]"
    >
      {message}
    </p>
  );
  return <><span ref={anchor} hidden />{slot ? createPortal(notice, slot) : notice}</>;
}
