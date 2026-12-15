import {useRef, useState} from 'react';
import {experimental_Icon as Icon, type PluginPendingInteractionProps} from '@get-bb/plugin-sdk/app';
import {Button} from './components/ui/button.tsx';
import type {Decision, Preview} from './src/approval.ts';
import * as Menu from '@radix-ui/react-dropdown-menu';

import {Prompt} from './prompt.tsx';

function approvalFields(job:Preview) {
  return [
    job.modelLabel ?? job.model, job.size.replace(/^(\d+)[xX](\d+)$/, '$1 × $2'),
    job.quality.charAt(0).toUpperCase()+job.quality.slice(1),job.format.toUpperCase(),
    job.n>1 ? job.n+' images' : '', job.details.join(' · '),
    job.files.map(file=>'Input: '+file).join(' · '),
    'Save to: '+(job.directoryLabel ?? job.directory),
  ];
}

const menuItem = 'flex cursor-pointer flex-col gap-0.5 rounded px-2 py-1.5 text-sm outline-none data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground';

export function PaidRequest({interaction,submit,cancel}:PluginPendingInteractionProps) {
  const data = interaction.payload as Preview & {jobs?:Preview[]};
  const jobs=data.jobs ?? [data];
  const count=jobs.reduce((sum,item)=>sum+item.n,0);
  const fields=jobs.map(approvalFields);
  const shared=fields[0].map((value,k)=>fields.every(row=>row[k]===value));
  const [busy,setBusy] = useState(false);
  const lock = useRef(false);
  async function respond(decision:Decision | 'cancel') {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    try { if (decision === 'cancel') await cancel(); else await submit(decision); }
    finally { lock.current = false; setBusy(false); }
  }
  return <div className="min-w-0 text-sm">
    <div className="max-h-64 space-y-1.5 overflow-auto">
      {jobs.map((job,i)=>{
        const local=fields[i].filter((value,k)=>value && !shared[k]).join(' · ');
        return <Prompt key={i} text={job.prompt} boxed>
          {local && <div className="mt-1 break-words text-xs text-muted-foreground [overflow-wrap:anywhere]">{local}</div>}
        </Prompt>;
      })}
    </div>
    <div className="mt-2 break-words text-xs leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">
      <div>{fields[0].filter((v,k)=>v && shared[k] && k<6).join(' · ')}</div>
      <div title={shared[7]?jobs[0].directory:undefined}>{fields[0].filter((v,k)=>v && shared[k] && k>=6).join(' · ')}</div>
    </div>
    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
      <span className="text-xs text-muted-foreground">{jobs.length>1 ? jobs.length+' paid OpenAI API requests' : 'Paid OpenAI API request'}</span>
      <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => respond('cancel')}>Cancel</Button>
        {data.once && <Button type="button" variant="outline" size="sm" disabled={busy}
          onClick={() => respond('allow-thread')}>Allow for this thread</Button>}
        <div className="flex">
          <Menu.Root modal={false}>
            <Menu.Trigger asChild>
              <Button type="button" size="sm" className="group/scope rounded-r-none border-r border-primary-foreground/30 px-2"
                aria-label="Paid request approval options" disabled={busy}>
                <Icon name="ChevronDown" className="size-3.5 transition-transform duration-200 group-data-[state=open]/scope:rotate-180 motion-reduce:transition-none"/>
              </Button>
            </Menu.Trigger>
            <Menu.Portal>
              <Menu.Content side="top" align="end" sideOffset={6} collisionPadding={8}
                className="z-[100] w-60 max-w-[calc(100vw-16px)] max-h-[var(--radix-dropdown-menu-content-available-height)] overflow-y-auto rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-md">
                <Menu.Item className={menuItem} onSelect={() => respond('allow-once')}>
                  Generate once
                  <span className="text-xs text-muted-foreground">Ask again next time</span>
                </Menu.Item>
                <Menu.Item className={menuItem} onSelect={() => respond('allow-thread')}>
                  Allow for this thread
                  <span className="text-xs text-muted-foreground">Skip future prompts in this thread</span>
                </Menu.Item>
                <Menu.Separator className="my-1 h-px bg-border"/>
                <Menu.Item className={menuItem} onSelect={() => respond('allow-all')}>
                  Always allow
                  <span className="text-xs text-muted-foreground">Turn off paid request confirmations in all threads</span>
                </Menu.Item>
              </Menu.Content>
            </Menu.Portal>
          </Menu.Root>
          <Button type="button" size="sm" className="rounded-l-none" disabled={busy}
            onClick={() => respond('allow-once')}>Generate{count>1 ? ' ('+count+')' : ''}</Button>
        </div>
      </div>
    </div>
  </div>;
}
