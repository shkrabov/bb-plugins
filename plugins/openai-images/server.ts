import type { BbPluginApi } from '@get-bb/plugin-sdk';
import { access, constants, mkdir, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { homedir } from 'node:os';
import { localPath, prepareImages, type ImagesResult, type InputCache, DEFAULT_OUTPUT_DIR } from './src/images.ts';
import { initialize, models, requireKey, verify } from './src/settings.ts';
import { approvals, preview, type Preview } from './src/approval.ts';
import { validate } from './src/validate.ts';
import parameters, {single} from './parameters.ts';
import {registerProgress} from './progress.ts';
import { publish, registerCards } from './cards.ts';


function failure(reason:string,started:boolean) {
  return started
    ? {billing:'may_be_billed' as const,error:reason+' Request may have been billed. Retrying may incur additional charges.'}
    : {billing:'not_sent' as const,error:reason+' Request not sent. No charge incurred.'};
}

function validateDestination(value:string) {
  if (value === 'project' || value === 'thread') return;
  localPath(value);
  if (!value.includes('/') && !value.includes(sep))
    throw new Error('save_to requires project, thread or an explicit path such as ./images.');
}

async function workspace(bb:BbPluginApi, threadId:string, signal:AbortSignal) {
  const {environmentId} = await bb.sdk.threads.get({threadId, signal});
  if (!environmentId) throw new Error('Local workspace required.');
  const env = await bb.sdk.environments.get({environmentId,signal});
  if (!env.hostId || !env.path || !isAbsolute(env.path)) throw new Error('Local workspace required.');
  const host = await bb.sdk.hosts.get({hostId:env.hostId,signal});
  if (host.id !== env.hostId || host.machineProviderId !== null) throw new Error('Local workspace required.');
  return {id:environmentId, hostId:host.id, cwd:localPath(env.path)};
}

export default async function activate(bb: BbPluginApi) {
  const {settings,timeoutMs,legacyDir} = await initialize(bb);
  const approval = await approvals(bb);
  const suggestions = ({model,saveTo}:Awaited<ReturnType<typeof settings.get>>) => ({model,saveTo});
  let preferences = suggestions(await settings.get());
  let revision = 0;
  settings.onChange((next, prev) => {
    revision++;
    preferences = suggestions(next);
    if (next.apiKey !== prev.apiKey || next.confirm !== prev.confirm) approval.invalidate();
  });

  registerCards(bb);
  const track=registerProgress(bb);
  bb.http.route('POST','/verify',async c => {
    try {
      const current = await settings.get();
      const version = revision;
      const message = await verify(current);
      return c.json({message:version === revision ? message : 'Settings changed. Verify again.'});
    } catch { return c.json({message:'Save a valid OpenAI API key first.'}); }
  },{auth:'local'});

  // configure is synchronous. If bb is not bound yet, execute still enforces locality.
  let localId:string | undefined;
  try { localId = (await bb.sdk.hosts.list()).find(h => h.machineProviderId === null)?.id; }
  catch { /* server startup */ }

  bb.agents.registerTool({
    presentation: {
      icon:{glyph:'Palette'},
      label:{pending:'OpenAI API · Images',completed:'OpenAI API · Images'},
    },
    name:'openai_images',
    description:'Generate or edit images via the paid OpenAI Images API using local files. When approval is required, the call waits for it. Each call is independent. Use requests for distinct jobs and n for variations. The plugin does not retry failed API calls.',
    parameters,
    async execute(input, ctx) {
      const {threadId,signal} = ctx;
      let sent = false;
      let progress:ReturnType<typeof track> | undefined;
      try {
        signal.throwIfAborted();
        validate(input,parameters,'request');
        type Fields = Record<string,unknown>;
        const {requests,defaults} = input as {requests:Fields[];defaults?:Fields};
        if (typeof defaults?.save_to === 'string') validateDestination(defaults.save_to);
        const jobs = requests.map((overrides,i)=>{
          const args = {...defaults,...overrides} as Fields & {action:string;prompt:string};
          const label = 'requests['+i+']';
          validate(args,single,label);
          if (args.action === 'generate' && (args.images || args.mask || args.markup))
            throw new Error(label+': Use edit for image inputs.');
          if (!args.prompt.trim()) throw new Error(label+': prompt is required');
          if (args.action === 'edit' && !args.images) throw new Error(label+': edit requires images');
          if (typeof args.save_to === 'string') validateDestination(args.save_to);
          for (const path of [...(args.images as string[] ?? []),args.mask,args.markup])
            if (typeof path === 'string') localPath(path);
          return args;
        });

        const env = await workspace(bb,threadId,signal);
        localId = env.hostId;
        const version = revision;
        const current = await settings.get();
        const apiKey = requireKey(current);
        const previews:Preview[]=[];
        const destinations:(()=>Promise<void>)[]=[];
        const sends:(()=>Promise<ImagesResult>)[]=[];
        const inputCache:InputCache = new Map();
        for (const [index,args] of jobs.entries()) {
          const custom = args.save_to;
          const destination = custom ?? current.saveTo;
          delete args.save_to;
          let outputDir:string;
          let root:string | undefined;
          if (destination === 'thread') {
            const location = await bb.sdk.threads.storageLocation({threadId,signal});
            if (location.hostId !== env.hostId || !isAbsolute(location.storageRootPath))
              throw new Error('Local thread storage unavailable.');
            root = localPath(location.storageRootPath);
            outputDir = join(root,'images');
          } else if (destination === 'project') {
            root = env.cwd;
            outputDir = DEFAULT_OUTPUT_DIR;
          } else if (typeof custom === 'string') {
            outputDir = custom.startsWith('~/') ? join(homedir(),custom.slice(2)) : custom;
          } else if (destination === 'legacy' && legacyDir) outputDir = localPath(legacyDir);
          else throw new Error('Choose a valid preferred save location.');
          const send = await prepareImages(args,{apiKey,model:current.model,outputDir,timeoutMs},{
            cwd:env.cwd,signal,inputCache,
            async beforeSend(fields,files,directory) {
              const data = preview(args.action,fields,files,directory,current.confirm === 'thread');
              if (Object.hasOwn(models,data.model)) data.modelLabel = `GPT Image ${models[data.model]}`;
              if (root) {
                const base = destination === 'thread' ? 'Thread storage' : 'Project';
                data.directoryLabel = [base,...relative(root,directory).split(sep)].join(' / ');
              } else if (directory.startsWith(homedir()+sep)) {
                data.directoryLabel = '~' + directory.slice(homedir().length);
              }
              previews.push(data);
              destinations.push(async()=>{
                if (root) {
                  await mkdir(root,{recursive:true});
                  const base = await realpath(root);
                  let folder = base;
                  for (const name of destination === 'thread' ? ['images'] : DEFAULT_OUTPUT_DIR.split('/')) {
                    folder = join(folder,name);
                    await mkdir(folder,{recursive:true});
                    if (await realpath(folder) !== folder)
                      throw new Error('Save location redirects outside the selected folder.');
                  }
                } else await mkdir(directory,{recursive:true});
                await access(directory,constants.W_OK);
              });
            },
          }).catch(error=>{
            const reason=error instanceof Error ? error.message : 'Image preparation failed.';
            throw new Error('requests['+index+']: '+reason);
          });
          sends.push(send);
        }
        if (version !== revision) throw new Error('Settings changed. Nothing sent to OpenAI.');
        const decision = await approval.check(ctx,current.confirm,previews[0],previews.length > 1 ? previews : undefined);
        async function verifyWorkspace() {
          signal.throwIfAborted();
          const latest = await workspace(bb,threadId,signal);
          if (latest.id !== env.id || latest.hostId !== env.hostId || latest.cwd !== env.cwd)
            throw new Error('Workspace changed. Nothing sent to OpenAI.');
        }
        await verifyWorkspace();
        for (const check of destinations) await check();
        if (version !== revision) throw new Error('Settings changed. Nothing sent to OpenAI.');
        signal.throwIfAborted();
        if (decision === 'allow-all') {
          const saved = await settings.experimental_set({confirm:'never'});
          signal.throwIfAborted();
          if (saved.confirm !== 'never' || saved.apiKey !== current.apiKey ||
              saved.model !== current.model || saved.saveTo !== current.saveTo || revision > version + 1)
            throw new Error('Settings changed. Nothing sent to OpenAI.');
        }
        const activity=progress=track(threadId,previews.map(job=>job.n));
        const approvedVersion=revision;
        const start=performance.now();
        type JobResult = Partial<ImagesResult> & {
          index:number; ok:boolean; elapsedMs?:number;
          status:'succeeded'|'partial'|'failed'; requested:number; saved:number;
          billing:'not_sent'|'may_be_billed';
        };
        const results:JobResult[]=[];
        await Promise.all(sends.map(async (send,index)=>{
          const requested=previews[index].n;
          let started=false;
          try {
            await verifyWorkspace();
            await destinations[index]();
            signal.throwIfAborted();
            if (revision!==approvedVersion) throw new Error('Settings changed.');
            const began=performance.now();
            activity.start();
            started=sent=true;
            const result=await send();
            const saved=result.files.length;
            const ok=!result.errors && saved===requested;
            results[index]={index,ok,requested,saved,status:ok?'succeeded':saved?'partial':'failed',
              billing:'may_be_billed',elapsedMs:Math.round(performance.now()-began),...result};
          } catch (error) {
            const reason=error instanceof Error ? error.message : 'Image operation failed.';
            results[index]={index,ok:false,status:'failed',requested,saved:0,...failure(reason,started)};
          } finally {
            const job=results[index];
            activity.settle(index,job?.files?.length ?? 0);
          }
        }));
        const output=JSON.stringify({ok:results.every(item=>item.ok),results});
        if (!results.some(item=>item.files?.length)) return {isError:true,content:[{type:'text',text:output}]};
        return await publish(bb,threadId,jobs[0].prompt,Math.round(performance.now()-start),output,
          jobs.map(job=>job.prompt));
      } catch (e) {
        const message = e instanceof Error ? e.message : 'Image operation failed.';
        return {isError:true,content:[{type:'text',text:JSON.stringify({ok:false,status:'failed',...failure(message,sent)})}]};
      } finally {
        progress?.close();
      }
    },
  });
  bb.agents.configure(({host,environment}) => {
    if (!host || !environment?.path || (localId && host.id !== localId)) return {tools:[],skills:[]};
    const location = preferences.saveTo === 'legacy' ? 'previous custom folder (omit save_to)' : 'save_to ' + JSON.stringify(preferences.saveTo);
    return {tools:['openai_images'],skills:[],
      instructions:'OpenAI Images defaults: model ' + JSON.stringify(preferences.model) +
        ', ' + location + '.'};
  });
}
