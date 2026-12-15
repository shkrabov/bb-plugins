import {useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode} from 'react';
import {experimental_Icon as Icon} from '@get-bb/plugin-sdk/app';

// Keep the full text in the DOM: selection and measuring must work even when collapsed.
export function Prompt({text, children, boxed=false}:{text:string; children?:ReactNode; boxed?:boolean}) {
  const content = useRef<HTMLSpanElement>(null);
  const [height,setHeight] = useState(0);
  const [open,setOpen] = useState(false);
  const [moving,setMoving] = useState(false);
  const long = height > 40;
  useLayoutEffect(()=>{
    const node=content.current!;
    const measure=()=>setHeight(node.scrollHeight);
    measure();
    const observer=new ResizeObserver(measure);
    observer.observe(node);
    return ()=>observer.disconnect();
  },[text]);
  useEffect(()=>{
    if (!moving) return;
    const timer=setTimeout(()=>setMoving(false),210);
    return ()=>clearTimeout(timer);
  },[moving,open]);
  function toggle() {
    setMoving(!window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    setOpen(v=>!v);
  }
  function selectOrToggle(event:MouseEvent) {
    if (!long || event.detail>1 || !window.getSelection()?.isCollapsed) return;
    toggle();
  }
  return <div onClick={boxed?selectOrToggle:undefined}
    className={`min-w-0 text-sm ${boxed?'flex items-start gap-2 rounded-md border border-border bg-card px-3 py-2':''} ${boxed && long?'cursor-pointer':''}`}>
    <div className="min-w-0 flex-1 select-text">
      <div className="relative overflow-hidden transition-[height] duration-[180ms] ease-out motion-reduce:transition-none"
        onTransitionEnd={event=>{if(event.target===event.currentTarget) setMoving(false);}}
        style={{height:open || !long ? height || 'auto' : 40,
          overflowAnchor:'none'}}>
        <span ref={content} className={`whitespace-pre-wrap [overflow-wrap:anywhere] ${long && !open && !moving?'line-clamp-2':'block'}`}
          style={{lineHeight:'20px'}}>{text}</span>
        {long && <span aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-0 h-5 transition-opacity duration-100 motion-reduce:transition-none"
          style={{background:'linear-gradient(transparent,var(--card))',opacity:moving?1:0}}/>}
      </div>
      {children}
    </div>
    {long && <button type="button" aria-label={open?'Collapse prompt':'Show prompt'} aria-expanded={open}
      className={`flex shrink-0 items-center gap-1 rounded text-muted-foreground focus-visible:ring-1 focus-visible:ring-ring ${boxed?'h-5 w-5 justify-center':'mt-1 text-xs hover:text-foreground'}`}
      onClick={event=>{event.stopPropagation();toggle();}}>
      {!boxed && (open?'Collapse':'Show prompt')}
      <Icon name="ChevronDown" className={`${boxed?'size-4':'size-3'} transition-transform duration-[180ms] ease-out motion-reduce:transition-none ${open?'rotate-180':''}`}/>
    </button>}
  </div>;
}
