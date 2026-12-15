import {useEffect,useState} from 'react';
import {experimental_Icon as Icon, experimental_useRpcQuery as useRpcQuery, useComposer} from '@get-bb/plugin-sdk/app';
import {progressContract, type Progress} from './progress.ts';

function useProgress(threadId:string) {
  const query=useRpcQuery({contract:progressContract,method:'progress',input:{threadId}});
  return query.error ? null : query.data;
}

export function GenerationBanner() {
  const {scope}=useComposer();
  return scope.kind==='thread' ? <GenerationStatus key={scope.threadId} threadId={scope.threadId}/> : null;
}

function Timer({startedAt}:{startedAt:number}) {
  const [now,setNow]=useState(Date.now);
  useEffect(()=>{
    const timer=setInterval(()=>setNow(Date.now()),1000);
    return ()=>clearInterval(timer);
  },[]);
  const seconds=Math.max(0,Math.floor((now-startedAt)/1000));
  return <span className="tabular-nums text-muted-foreground">{Math.floor(seconds/60)}:{String(seconds%60).padStart(2,'0')}</span>;
}

export function GenerationStatus({threadId}:{threadId:string}) {
  const data=useProgress(threadId);
  return data ? <ProgressSummary data={data}/> : null;
}

export function ProgressSummary({data}:{data:Progress}) {
  const {startedAt,images,completed,failed}=data;
  return <span className="flex min-h-8 w-full min-w-0 items-center gap-1.5 px-3 py-1.5 text-xs text-muted-foreground">
    <Icon name="Spinner" className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none"/>
    <span className="min-w-0 truncate">Generating {images} {images===1?'image':'images'}: <Timer startedAt={startedAt}/></span>
    {(completed>0 || failed>0) && <span className="ml-auto mr-px flex shrink-0 items-center justify-center" role="status">
      <span className="inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-surface-recessed px-1 text-2xs leading-none tabular-nums text-subtle-foreground"
        title="Images in this session">
        <span className="relative top-px whitespace-nowrap">{[completed && completed+' done',failed && failed+' failed'].filter(Boolean).join(' · ')}</span>
      </span>
    </span>}
  </span>;
}
