import {useEffect, useId, useRef, useState} from 'react';
import {experimental_Icon as Icon, useSdk} from '@get-bb/plugin-sdk/app';
import {Button} from './components/ui/button.tsx';
import {Input} from './components/ui/input.tsx';

const pluginId = 'openai-images';
const fields = ['model','saveTo','confirm'] as const;
type View = Awaited<ReturnType<ReturnType<typeof useSdk>['plugins']['getSettings']>>;

// Keep bb's native preference controls. Hide only the API key row when our
// replacement is mounted and the first native row is still a password field.
const hostSelector = '[data-testid="plugin-detail-openai-images"]';
const nativeCard = hostSelector + ' > div:first-child.rounded-lg.border.bg-card';
const ready = hostSelector + ':has([data-openai-image-settings]):has(> div:first-child > .space-y-4 > :first-child input[type="password"])';
const scopedStyle = `
  ${ready} { display:flex; flex-direction:column; gap:16px; reading-flow:flex-visual; }
  ${ready} > div { margin-block:0; }
  ${ready} > div:first-child { order:1; }
  ${ready} > div:first-child > .space-y-4 > :first-child { display:none; }
`;

function isSaved(view:View) {
  const marker = view.values.apiKey;
  return !!marker && typeof marker === 'object' && 'set' in marker && marker.set === true;
}

function compatible(view:View) {
  const key = view.schema.apiKey;
  return key?.type === 'string' && key.secret && fields.every(field => view.schema[field]?.type === 'select');
}


export function ImageSettings() {
  const sdk = useSdk();
  const id = useId();
  const anchor = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [view,setView] = useState<View>();
  const [editing,setEditing] = useState(false);
  const [removing,setRemoving] = useState(false);
  const [pending,setPending] = useState('');
  const [notice,setNotice] = useState('');
  const [error,setError] = useState('');
  const [fallback,setFallback] = useState(false);
  const verifyController = useRef<AbortController | null>(null);

  useEffect(() => {
    const host = anchor.current?.closest('[data-testid="plugin-detail-openai-images"]');
    if (!host?.querySelector(nativeCard) || !CSS.supports('selector(:has(*))')) {
      setFallback(true);
      return;
    }
    const controller = new AbortController();
    sdk.plugins.getSettings({pluginId,signal:controller.signal}).then(result => {
      if (controller.signal.aborted) return;
      if (compatible(result)) setView(result);
      else setFallback(true);
    }).catch(() => { if (!controller.signal.aborted) setFallback(true); });
    return () => { controller.abort(); verifyController.current?.abort(); };
  },[sdk]);

  function reset() {
    if (input.current) input.current.value = '';
    setEditing(false);
    setRemoving(false);
    setNotice('');
    setError('');
  }

  async function save(field:'apiKey',value:string | null) {
    if (pending) return;
    setError('');
    setNotice('');
    setPending(field);
    try {
      // The secret travels only as a native settings update body, never in the
      // verify request, query parameters, plugin storage or an agent message.
      const next = await sdk.plugins.updateSettings({pluginId,values:{[field]:value}});
      if (!compatible(next)) { setFallback(true); return; }
      setView(next);
      if (field === 'apiKey') reset();
    } catch {
      setError('Could not save this change. Check the settings and try again.');
    } finally { setPending(''); }
  }

  async function check() {
    if (pending) return;
    const controller = new AbortController();
    verifyController.current = controller;
    setPending('verify');
    setError('');
    setNotice('');
    try {
      const res = await fetch('/api/v1/plugins/openai-images/http/verify',{
        method:'POST',headers:{'content-type':'application/json'},body:'{}',signal:controller.signal,
      });
      if (!res.ok) throw new Error();
      const result = await res.json();
      setNotice(result.message + ' Image generation not tested.');
    } catch {
      if (!controller.signal.aborted) setError('Could not verify the saved key. Try again.');
    } finally { setPending(''); }
  }

  const saved = view && isSaved(view);
  const busy = !!pending;
  const commit = () => {
    const value = input.current?.value.trim();
    if (value) void save('apiKey',value);
  };
  if (fallback) return <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
    <span role="status">{notice || error || 'Check the saved key without generating an image.'}</span>
    <Button size="sm" variant="outline" disabled={busy} onClick={check}>Verify</Button>
  </div>;
  if (!view) return <div ref={anchor}/>;

  return <div ref={anchor} data-openai-image-settings="">
    <style>{scopedStyle}</style>
      <div className="relative rounded-lg border border-border bg-card px-4 py-3.5 text-card-foreground">
        {removing ? <>
          <p className="text-sm font-medium">Remove the saved key from bb?</p>
          <p className="mt-1 text-xs text-muted-foreground">This won’t revoke the key at OpenAI or delete copies in legacy configuration files.</p>
          <div className="mt-3 flex justify-end gap-2">
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={reset}>Cancel</Button>
            <Button type="button" size="sm" variant="destructive" disabled={busy} onClick={()=>save('apiKey',null)}>Remove</Button>
          </div>
        </> : <>
          <div className="pr-8">
            <label htmlFor={id} className="text-sm font-normal">OpenAI API key</label>
            <p className="mt-0.5 text-xs leading-snug text-subtle-foreground/75">Image requests are billed separately from ChatGPT.</p>
          </div>
          {saved && !editing && <Button type="button" size="icon" variant="ghost"
            className="absolute right-2 top-2 size-8 text-muted-foreground hover:text-destructive-text"
            aria-label="Remove saved key" disabled={busy} onClick={()=>{reset();setRemoving(true);}}>
            <Icon name="Trash2" className="size-4"/>
          </Button>}
          <div className="mt-3 flex items-center gap-2">
            <div className="relative min-w-0 flex-1">
              <Input ref={input} id={id} type="password" autoComplete="new-password" spellCheck={false}
                className={'h-8 text-sm ' + (saved && !editing ? 'pr-9' : '')}
                placeholder={saved ? '••••••••••••••••••••' : 'sk-…'} disabled={busy}
                onChange={event=>{setEditing(event.target.value.length>0);setError('');setNotice('');}}
                onKeyDown={event=>{
                  if (event.key === 'Escape' && editing) {event.stopPropagation();reset();}
                  if (event.key === 'Enter' && editing) {event.preventDefault();commit();}
                }}/>
              {saved && !editing && <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-success">
                <Icon name="Check" className="size-3.5"/><span className="sr-only">Key saved</span>
              </span>}
            </div>
            {editing && <Button type="button" size="sm" variant="outline" disabled={busy} onClick={reset}>Cancel</Button>}
            {saved && !editing ? <>
              <Button type="button" size="sm" variant="outline" disabled={busy} onClick={check}>{pending==='verify'?'Checking…':'Verify'}</Button>
            </> : <Button type="button" size="sm" disabled={busy || !editing} onClick={commit}>Save</Button>}
          </div>
        </>}
        {notice && <p className="mt-2 text-xs text-muted-foreground" role="status">{notice}</p>}
      </div>
    {error && <p className="text-xs text-destructive-text" role="alert">{error}</p>}
  </div>;
}
