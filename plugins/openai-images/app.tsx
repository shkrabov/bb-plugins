import {useEffect, useState} from 'react';
import {definePluginApp, experimental_Icon as Icon, experimental_ImageLightbox as Lightbox,
  experimental_copyToClipboard as copy, type PluginMessageDirectiveProps} from '@get-bb/plugin-sdk/app';
import type {Card} from './cards.ts';
import {PaidRequest} from './controls.tsx';
import {ImageSettings} from './settings-view.tsx';

import {GenerationBanner} from './generation-status.tsx';
import {Prompt} from './prompt.tsx';

function Result({data,url}:{data:Card;url:string}) {
  if (!data.groups) return <ResultRow data={data} url={url} all={data} offset={0}/>;
  return <>{data.groups.map((group,i)=>
    <ResultRow key={i} data={{...group,files:data.files.slice(group.offset,group.offset+group.count)}}
      url={url} all={data} offset={group.offset}
      error={group.count ? undefined : group.reason ?? 'No image available'}/>)}</>;
}

function ResultRow({data,url,offset,all,error}:{error?:string;data:Card;url:string;offset:number;all:Card}) {
  const [active,setActive] = useState<number|null>(null);
  const [feedback,setFeedback] = useState<{index:number|'prompt';ok:boolean}|null>(null);
  const [failed,setFailed] = useState<Record<number,string>>({});
  const multi = data.files.length > 1;
  const src = (i:number) => `${url}&file=${offset+i}`;
  useEffect(()=>{
    if (!feedback) return;
    const timer=setTimeout(()=>setFeedback(null),feedback.ok?2000:4500);
    return ()=>clearTimeout(timer);
  },[feedback]);
  async function failure(i:number) {
    const status=await fetch(src(i)).then(r=>r.status,()=>0);
    setFailed(prev=>({...prev,[i]:status===404?'File deleted':status===409?'File changed':'Unable to open image'}));
  }
  const copyButton=(index:number|'prompt')=> {
    const prompt = index === 'prompt';
    const label = prompt ? 'Copy prompt' : 'Copy image';
    const copied = feedback?.index === index && feedback.ok;
    const position = prompt ? '-right-1 -top-1' : 'right-1 top-1 bg-card';
    const visibility = copied ? '' : '[@media(hover:hover)_and_(pointer:fine)]:opacity-0 group-hover/result:opacity-100 group-focus-within/result:opacity-100';
    return <button type="button" title={label} aria-label={prompt ? label : `${label} ${index+1}`}
      className={`absolute ${position} ${visibility} flex size-7 items-center justify-center rounded-md text-muted-foreground transition-opacity hover:bg-accent hover:text-foreground`}
      onClick={async()=>setFeedback({index,ok:await copy(prompt ? {text:data.prompt} : {imageUrl:src(index),text:''})})}>
      <Icon name={copied?'Check':'Copy'} className="size-4"/>
    </button>;
  };
  const file = data.files[0];
  const size = data.files.reduce((sum,f)=>sum+f.bytes,0);
  const meta = !file ? 'Request failed: '+error : [multi?`${data.files.length} images`:'',file.width && file.height?`${file.width} × ${file.height}`:'',
    file.format==='webp'?'WebP':file.format.toUpperCase(),
    size<1048576?`${Math.ceil(size/1024)} KB`:`${(size/1048576).toLocaleString('en-US',{maximumFractionDigits:2})} MB`,
    `${Math.max(1,Math.round(data.elapsedMs/1000))}s`].filter(Boolean).join(' · ');
  return <div className="group/result relative my-2 rounded-lg border border-border bg-card p-4 text-card-foreground" style={{display:'flex',gap:16,flexDirection:multi?'column':'row'}}>
    <div style={{display:'grid',gridTemplateColumns:multi?'repeat(auto-fit,minmax(min(100%,108px),1fr))':'88px',gap:8,flexShrink:0}}>
      {!file && <div className="flex aspect-square items-center justify-center rounded-md bg-destructive/5 text-destructive">
        <Icon name="AlertCircle" className="size-6" aria-hidden="true"/>
      </div>}
      {data.files.map((_,i)=><div key={i} className="relative">
        {failed[i]?<div className="flex aspect-square items-center justify-center rounded-md bg-muted text-center text-xs text-muted-foreground">{failed[i]}</div>:
          <button type="button" className="block w-full cursor-zoom-in" aria-label={`Open image ${i+1}`} onClick={()=>setActive(offset+i)}>
            <img className="aspect-square w-full rounded-md object-cover cursor-zoom-in" loading="lazy" src={src(i)} alt={`Image ${i+1}`} onError={()=>void failure(i)}/>
          </button>}
        {!failed[i] && copyButton(i)}
      </div>)}
    </div>
    <div className="relative min-w-0 flex-1">
      <div className={error?'text-xs font-normal text-destructive/80':'text-xs text-subtle-foreground'} style={{marginBottom:5,paddingRight:28,lineHeight:'18px'}}>{meta}</div>
      {copyButton('prompt')}
      <Prompt text={data.prompt}/>
      <span role="status" className={feedback?.ok?'sr-only':'text-xs text-muted-foreground'}>{feedback?(feedback.ok?'Copied':'Copy failed. Check clipboard permissions.') : null}</span>
    </div>
    {active!==null && <Lightbox isOpen imageSrc={src(active-offset)} imageAlt={all.groups?.find(g=>active>=g.offset && active<g.offset+g.count)?.prompt ?? data.prompt} title="OpenAI Images" onClose={()=>setActive(null)}
      hasMultipleImages={all.files.length>1} navigationStatus={`${active+1} / ${all.files.length}`} previousDisabled={active===0} nextDisabled={active===all.files.length-1}
      onPrevious={()=>setActive(Math.max(0,active-1))} onNext={()=>setActive(Math.min(all.files.length-1,active+1))}/>}
  </div>;
}

function ImageCard({attributes,message}:PluginMessageDirectiveProps) {
  const url=`/api/v1/plugins/openai-images/http/card?${new URLSearchParams({thread:message.threadId,id:attributes.id??''})}`;
  const [state,setState]=useState<{url:string;value:Card|string}>();
  useEffect(()=>{
    const ctrl=new AbortController();
    fetch(url,{signal:ctrl.signal}).then(async r=>{
      if(!r.ok) throw new Error();
      const value=await r.json();
      if(!value?.files?.length) throw new Error();
      setState({url,value});
    }).catch(()=>{if(!ctrl.signal.aborted)setState({url,value:'Image card unavailable'});});
    return ()=>ctrl.abort();
  },[url]);
  if(state?.url!==url) return <div className="my-2 h-28 rounded-lg bg-muted" aria-label="Loading image"/>;
  return typeof state.value==='string'?<span className="text-sm text-muted-foreground">{state.value}</span>:<Result key={url} data={state.value} url={url}/>;
}
export default definePluginApp(app=>{
  app.composer.customize({
    id:'openai-images', scopes:['thread'],
    banners:[{id:'generation',chrome:'card',component:GenerationBanner}],
  });
  app.slots.messageDirective({id:'openai-image',component:ImageCard});
  app.slots.settingsSection({id:'images',component:ImageSettings});
  app.slots.pendingInteraction({id:'paid-image',component:PaidRequest});
});
