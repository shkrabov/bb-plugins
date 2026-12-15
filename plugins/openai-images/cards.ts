import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { BbPluginApi } from '@get-bb/plugin-sdk';

const mime = { png:'image/png', jpeg:'image/jpeg', webp:'image/webp', gif:'image/gif', svg:'image/svg+xml' };
type ImageFile = { format: keyof typeof mime; width?: number; height?: number; bytes: number };
export type Group = {reason?:string; prompt:string; offset:number; count:number; elapsedMs:number};
export type Card = {groups?:Group[]; prompt: string; elapsedMs: number; files: ImageFile[]};
type Stored = Card & { originals: {path:string; digest:string}[] };
const digest = (data: Buffer) => createHash('sha256').update(data).digest('hex');

// Never persist provider response bodies, local paths or exception text as a UI label.
function failureReason(message:string):string {
  const status=message.match(/^imagegen: OpenAI Images API returned HTTP (\d{3})\b/)?.[1];
  if (status==='429') return 'Rate limit or quota reached';
  if (status==='401') return 'Authentication failed';
  if (status==='403') return 'Access denied';
  if (status==='400') return 'Invalid request';
  if (status?.startsWith('5')) return 'OpenAI service error';
  if (status) return 'HTTP '+status;
  if (message.startsWith('imagegen: request timed out')) return 'Request timed out';
  if (message.startsWith('Settings changed.')) return 'Settings changed';
  if (message.startsWith('Workspace changed.')) return 'Workspace changed';
  return 'No image available';
}

// A message is untrusted. Only serve the exact bytes recorded after a successful tool call.
export async function publish(bb: BbPluginApi, threadId: string, prompt: string, elapsedMs: number, output: string, prompts?:string[]) {
  const result = JSON.parse(output);
  try {
    const id = randomUUID();
    const card: Stored = {prompt, elapsedMs, files:[], originals:[]};
    const files = prompts?.length === 1 ? result.results[0].files : prompts ? [] : result.files;
    if (prompts && prompts.length > 1) {
      card.groups=prompts.map((text,index)=>{
        const job=result.results[index];
        const offset=files.length;
        if (job.files?.length) files.push(...job.files);
        return {prompt:text,offset,count:files.length-offset,elapsedMs:job.elapsedMs ?? 0,
          ...(!job.ok ? {reason:failureReason(job.error)} : {})};
      });
    }
    for (const {path,format,width,height,bytes} of files) {
      if (!Object.hasOwn(mime, format)) throw new Error('Unsupported image');
      const data = await readFile(path);
      if (data.length !== bytes) throw new Error('File changed');
      card.files.push({format,width,height,bytes});
      card.originals.push({path,digest:digest(data)});
    }
    await bb.storage.kv.set(`card:${threadId}:${id}`,card);
    result.directive = `::openai-image{id="${id}"}`;
    result.directive_note = 'To render the gallery card, output the exact directive on its own line without code fences.';
  } catch {
    // Never turn a paid success into an error that could trigger a retry.
    result.warnings = [...(result.warnings ?? []), 'Card unavailable. Saved files are listed in the result.'];
  }
  return JSON.stringify(result);
}

export function registerCards(bb: BbPluginApi) {
  bb.http.route('GET','/card',async c => {
    const q = new URL(c.req.url).searchParams;
    const thread = q.get('thread') ?? '', id = q.get('id') ?? '';
    if (!/^thr_[\w-]+$/.test(thread) || !/^[a-f0-9-]{36}$/.test(id)) return c.notFound();
    const card = await bb.storage.kv.get<Stored>(`card:${thread}:${id}`);
    if (!card) return c.notFound();
    const {originals,...meta} = card;
    c.header('Cache-Control','private, no-store');
    if (!q.has('file')) return c.json(meta);
    const index = Number(q.get('file'));
    if (!Number.isInteger(index) || !originals[index]) return c.notFound();
    const original = originals[index];
    try {
      const data = await readFile(original.path);
      if (digest(data) !== original.digest) return c.text('Changed',409);
      c.header('Content-Type',mime[meta.files[index].format]);
      c.header('X-Content-Type-Options','nosniff');
      c.header('Content-Security-Policy',"sandbox; default-src 'none'; style-src 'unsafe-inline'");
      return c.body(new Uint8Array(data));
    } catch (e) {
      return (e as NodeJS.ErrnoException).code === 'ENOENT' ? c.notFound() : c.text('Unreadable',500);
    }
  });
}
