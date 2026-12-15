import type { BbPluginApi } from '@get-bb/plugin-sdk';
import { randomUUID } from 'node:crypto';
import type { Preferences } from './settings.ts';

export type Decision = 'allow-once' | 'allow-thread' | 'allow-all';
function approved(value:unknown): value is Decision | 'approve' {
  return value === 'approve' || value === 'allow-once' || value === 'allow-thread' || value === 'allow-all';
}
type Context = {threadId:string; signal:AbortSignal};
export type Preview = {action:string; prompt:string; model:string; n:number; quality:string;
  size:string; format:string; details:string[]; files:string[]; directory:string; directoryLabel?:string; modelLabel?:string; once:boolean};

export function preview(action:string, fields:Record<string,unknown>, files:string[], directory:string, once:boolean): Preview {
  const {prompt,model,n,quality='auto',size='auto',output_format='png',safety_identifier,...other} = fields;
  const details = Object.entries(other).map(([k,v]) => k + ': ' + (typeof v === 'string' ? v : JSON.stringify(v)));
  return {action, prompt:String(prompt), model:String(model), n:Number(n), quality:String(quality),
    size:String(size), format:String(output_format), details, files, directory, once};
}

export async function approvals(bb:BbPluginApi) {
  const kv = bb.storage.kv;
  const key = 'approval-epoch';
  let epoch = await kv.get<string>(key);
  if (!epoch) {
    epoch = randomUUID();
    await kv.set(key, epoch);
  }
  let pending = Promise.resolve();
  function invalidate() {
    const next = epoch = randomUUID();
    pending = pending.then(() => kv.set(key, next));
    void pending.catch(() => bb.log.warn('Could not reset image approvals. Reload before sending more requests.'));
  }

  async function check({threadId,signal}:Context, policy:Preferences['confirm'], data:Preview, jobs?:Preview[]) {
    if (policy === 'never') return;
    if (policy !== 'always' && policy !== 'thread') throw new Error('Invalid confirmation policy.');
    const token = epoch;
    const grant = 'approved:' + threadId;
    await pending;
    if (await kv.get(grant) === token) return;
    signal.throwIfAborted();
    const total = jobs?.reduce((sum,item)=>sum+item.n,0) ?? data.n;
    const title = 'Generate ' + total + (total === 1 ? ' image?' : ' images?');
    const result = await bb.ui.requestInput({
      threadId, rendererId:'paid-image', title, payload:jobs ? {jobs,once:data.once} : data,
      presentation: {icon:{glyph:'Palette'}},
      describeSubmission: value => ({title: approved(value)
        ? 'OpenAI API · Image generation'
        : 'Image request not approved'}),
    }, {signal});
    signal.throwIfAborted();
    if (result.outcome !== 'submitted' || !approved(result.value))
      throw new Error('Image request cancelled. Nothing sent to OpenAI. Do not retry.');
    if (epoch !== token) throw new Error('Settings changed. Nothing sent to OpenAI.');
    if (result.value === 'allow-all') return 'allow-all' as const;
    // Older clients submit "approve" for the configured default.
    if (result.value === 'allow-thread' || (result.value === 'approve' && policy === 'thread'))
      await kv.set(grant, token);
  }
  return {check,invalidate};
}
