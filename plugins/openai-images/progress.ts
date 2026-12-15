import type {BbPluginApi} from '@get-bb/plugin-sdk';
import * as z from 'zod/mini';

const snapshot = z.object({
  startedAt:z.number(), images:z.number(), completed:z.number(), failed:z.number(),
});
export type Progress = z.infer<typeof snapshot>;
export const progressContract = {
  progress: {
    input:z.object({threadId:z.string()}),
    output:z.nullable(snapshot),
    tags:({threadId}:{threadId:string})=>['images:'+threadId],
  },
};

// A session spans overlapping calls, not the lifetime of a thread.
export function registerProgress(bb:BbPluginApi) {
  type Session = {active:number; progress:Progress};
  const sessions=new Map<string,Session>();
  bb.rpc.register(progressContract,{
    progress:({threadId})=>{
      const session=sessions.get(threadId);
      return session ? {...session.progress} : null;
    },
  },{experimental_discoverable:false});

  return (threadId:string,counts:number[])=>{
    let session:Session | undefined;
    let closed=false;
    const pending=new Set(counts.keys());
    const notify=()=>{
      try { bb.rpc.experimental_invalidate(['images:'+threadId]); }
      catch { /* UI failures must never affect paid operations. */ }
    };
    return {
      start(){
        if (closed || session) return;
        session=sessions.get(threadId) ?? {
          active:0,progress:{startedAt:Date.now(),images:0,completed:0,failed:0},
        };
        session.active++;
        session.progress.images+=counts.reduce((sum,n)=>sum+n,0);
        sessions.set(threadId,session);
        notify();
      },
      settle(index:number,saved:number){
        if (!session || closed || !pending.delete(index)) return;
        session.progress.completed+=saved;
        session.progress.failed+=Math.max(0,counts[index]-saved);
        notify();
      },
      close(){
        if (closed || !session) return;
        closed=true;
        for (const index of pending) session.progress.failed+=counts[index];
        if (--session.active===0) sessions.delete(threadId);
        notify();
      },
    };
  };
}
