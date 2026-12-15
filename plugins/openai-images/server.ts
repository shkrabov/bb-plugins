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
    description:'Generate or edit images using the paid OpenAI Images API only when requested. Use local files. Edit requires images. Use requests for distinct prompts or settings in one approval and gallery; n for variations. Returns saved paths and usage. Never automatically retry.',
    instructions:'For requested image generation or editing, prefer openai_images. If approval is pending, wait for the result; do not make a second call. Never automatically retry. When the result includes directive, print its exact value alone on a line. No code fences or duplicate Markdown image.',
    parameters,
    async execute(input, ctx) {
      const {threadId,signal} = ctx;
      let sent = false;
      let progress:ReturnType<typeof track> | undefined;
      try {
        signal.throwIfAborted();
        validate(input,parameters,'request');
        const {requests,...defaults} = input as Record<string,unknown> & {requests?:Record<string,unknown>[]};
        const jobs = (requests ?? [{}]).map((overrides,i)=>{
          const args = {...defaults,...overrides} as Record<string,unknown> & {action:string;prompt:string};
          if (overrides.output_dir !== undefined && !overrides.save_to) delete args.save_to;
          if (overrides.save_to && overrides.output_dir === undefined) delete args.output_dir;
          validate(args,single,requests ? 'requests['+i+']' : 'request');
          if (args.action === 'generate' && (args.images || args.mask || args.markup))
            throw new Error('Use edit for image inputs.');
          if (!args.prompt.trim()) throw new Error('prompt is required');
          if (args.action === 'edit' && !args.images) throw new Error('edit requires images');
          if (args.save_to && args.output_dir !== undefined) throw new Error('Specify save_to or output_dir, not both.');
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
        for (const args of jobs) {
          const destination = args.save_to ?? current.saveTo;
          delete args.save_to;
          let outputDir:string;
          let root:string | undefined;
          if (typeof args.output_dir === 'string') outputDir = localPath(args.output_dir);
          else if (destination === 'thread') {
            const location = await bb.sdk.threads.storageLocation({threadId,signal});
            if (location.hostId !== env.hostId || !isAbsolute(location.storageRootPath))
              throw new Error('Local thread storage unavailable.');
            root = localPath(location.storageRootPath);
            outputDir = join(root,'images');
          } else if (destination === 'project') {
            root = env.cwd;
            outputDir = DEFAULT_OUTPUT_DIR;
          } else if (destination === 'legacy' && legacyDir) outputDir = localPath(legacyDir);
          else throw new Error('Choose a valid preferred save location.');
          delete args.output_dir;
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
          });
          sends.push(send);
        }
        if (version !== revision) throw new Error('Settings changed. Nothing sent to OpenAI.');
        const decision = await approval.check(ctx,current.confirm,previews[0],requests ? previews : undefined);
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
        if (!requests) {
          activity.start();
          sent=true;
          const result=await sends[0]();
          activity.settle(0,result.files.length);
          const output=JSON.stringify({ok:!result.errors,...result});
          if (!result.files.length) return {isError:true,content:[{type:'text',text:output}]};
          return await publish(bb,threadId,jobs[0].prompt,Math.round(performance.now()-start),output);
        }
        const results:({index:number;ok:boolean;elapsedMs?:number} & Partial<ImagesResult>)[]=[];
        await Promise.all(sends.map(async (send,index)=>{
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
            results[index]={index,ok:!result.errors,elapsedMs:Math.round(performance.now()-began),...result};
          } catch (error) {
            const reason=error instanceof Error ? error.message : 'Image operation failed.';
            results[index]={index,ok:false,error:reason+(started?' Request may have been billed.':' Request not sent.')+' Do not retry automatically.'};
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
        return {isError:true,content:[{type:'text',text:message + (sent ? ' Request may have been billed. Do not retry automatically.' : '')}]};
      } finally {
        progress?.close();
      }
    },
  });
  bb.agents.configure(({host,environment}) => {
    if (!host || !environment?.path || (localId && host.id !== localId)) return {tools:[],skills:[]};
    const location = preferences.saveTo === 'legacy' ? 'previous custom folder' : preferences.saveTo;
    return {tools:['openai_images'],skills:[],
      instructions:'OpenAI Images preferences (override when needed): model ' + JSON.stringify(preferences.model) +
        ', save location ' + location + '. Omit model and save_to/output_dir to use these defaults.'};
  });
}
