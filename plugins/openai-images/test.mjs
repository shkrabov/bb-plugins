import test from 'node:test';
import assert from 'node:assert/strict';
import activate from './server.ts';
import {registerProgress} from './progress.ts';

const local = 'local';
async function fixture(hostId = local,storage = {kv:new Map(),experimental_directory:()=>join(tmpdir(),'images-missing-'+process.pid)}, values={}, answer) {
  let tool,select,changed;
  const routes = new Map(), requests = [];
  const host = {id:hostId,machineProviderId:hostId===local ? null : 'manual'};
  const root = storage.experimental_directory();
  const bb = {
    rpc:{register(contract,handlers){routes.set('progress',handlers.progress)},experimental_invalidate(){}},
    storage, log:{info(){},warn(){}}, http:{route(method,path,fn){routes.set(method+path,fn)}},
    settings:{define(descriptors) {
      for (const [k,v] of Object.entries(descriptors)) values[k] ??= v.default;
      return {
        get:async()=>({...values}),
        experimental_set:async patch=>{
          const prev={...values};
          Object.assign(values,patch);
          changed?.({...values},prev);
          return {...values};
        },
        onChange(fn){changed=fn},
      };
    }},
    ui:{async requestInput(request,options) {
      requests.push(request);
      return answer ? answer(request, options) : {outcome:'cancelled',reason:'user'};
    }},
    agents:{registerTool(t){tool=t},configure(f){select=f}},
    sdk:{
      hosts:{list:async()=>[{id:local,machineProviderId:null}],get:async()=>host},
      threads:{get:async()=>({environmentId:'test'}),storageLocation:async({threadId})=>({hostId,storageRootPath:join(root,threadId)})},
      environments:{get:async()=>({hostId,path:root})},
    },
  };
  await activate(bb);
  return {tool,bb,routes,requests,values,change(patch){const prev={...values}; Object.assign(values,patch);changed({...values},prev)},
    list:id=>select({provider:{id},host:{id:hostId},environment:{path:root}}).tools};
}
const ctx = {threadId:'test',signal:new AbortController().signal};
test('validate before reading credentials',async()=>{
  const {tool}=await fixture();
  for(const args of [{action:'generate',prompt:'hi',other:1},{action:'generate',prompt:'hi',n:0},{action:'generate',prompt:'hi',quality:'bad'}]) {
    const r=await tool.execute({requests:[args]},ctx);
    assert.match(r.content[0].text,/request/);
  }
});
test('all local providers including Pi', async () => {
  for(const id of ['antigravity-cli','codex','claude-code']) assert.deepEqual((await fixture()).list(id),['openai_images']);
  assert.deepEqual((await fixture()).list('pi'),['openai_images']);
  assert.deepEqual((await fixture('remote')).list('codex'),[]);
});
test('recheck machine on invocation',async()=>{
  const r=await (await fixture('remote')).tool.execute({requests:[{action:'generate',prompt:'test'}]},ctx);
  assert.match(r.content[0].text,/Local workspace/);
});
test('plugin rejects missing inputs before network',async()=>{
  const r=await (await fixture()).tool.execute({requests:[{action:'edit',prompt:'test'}]},ctx);
  assert.equal(r.isError,true);
  assert.match(r.content[0].text,/edit requires images/);
});
test('no maintenance requests or cancelled calls',async()=>{
  const {tool}=await fixture();
  assert.equal((await tool.execute({requests:[{action:'audit_upstream_changes'}]},ctx)).isError,true);
  assert.match((await tool.execute({requests:[{action:'edit'}]},{...ctx,signal:AbortSignal.abort()})).content[0].text,/abort/i);
});

import {publish, registerCards} from './cards.ts';
import {mkdtemp, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
test('card survives reload, hides paths and refuses missing/replaced files',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'images-test-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const path=join(dir,'private.png');
  await writeFile(path,'test');
  const output=JSON.stringify({ok:true,files:[{path,format:'png',bytes:4}]});
  const storage={kv:new Map()};
  const result=JSON.parse(await publish({storage},'thr_test','fox',2500,output));
  const id=result.directive.match(/^::openai-image\{id="([\w-]+)"\}$/)[1];
  let route;
  registerCards({storage,http:{route:(_m,_p,h)=>{route=h}}});
  const get=(query='',thread='thr_test')=>route({req:{url:'https://test/card?thread='+thread+'&id='+id+query},header(){},json:v=>v,body:v=>Buffer.from(v).toString(),text:(_,status)=>status,notFound:()=>404});
  assert.deepEqual(await get(),{prompt:'fox',elapsedMs:2500,files:[{format:'png',bytes:4,width:undefined,height:undefined}]});
  assert.equal(await get('&file=0'),'test');
  assert.equal(await get('&file=0','thr_other'),404);
  assert.equal(await get('&file=-1'),404);
  await writeFile(path,'oops');
  assert.equal(await get('&file=0'),409);
  await rm(path);
  assert.equal(await get('&file=0'),404);
  assert.equal((await get()).prompt,'fox');
  const fallback=JSON.parse(await publish({storage},'thr_test','fox',2500,output));
  assert.ok(fallback.ok && fallback.warnings.length && !fallback.directive);
});
test('native Pi tool to persisted card with mocked OpenAI, no external process',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'bb-image-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await writeFile(join(dir,'openai-images.json'),JSON.stringify({apiKey:'mock-test',outputDir:dir}),{mode:0o600});
  const storage={kv:new Map(),experimental_directory:()=>dir};
  const {tool}=await fixture(local,storage,{},approved);
  const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
  const fetch=t.mock.method(globalThis,'fetch',async()=>Response.json({data:[{b64_json:png}]}));
  const result=await tool.execute({requests:[{action:'generate',prompt:'fox',output_format:'png'}]},ctx);
  assert.equal(fetch.mock.callCount(),1);
  assert.equal(typeof result,'string',JSON.stringify(result));
  assert.match(JSON.parse(result).directive,/^::openai-image/);
  assert.equal([...storage.kv.keys()].filter(k=>k.startsWith('card:')).length,1);
});
const request={action:'generate',prompt:'fox'};
const approved=()=>({outcome:'submitted',value:'approve'});
async function sandbox(t) {
  const dir=await mkdtemp(join(tmpdir(),'bb-image-test-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const storage={kv:new Map(),experimental_directory:()=>dir};
  const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
  const network=t.mock.method(globalThis,'fetch',async()=>Response.json({data:[{b64_json:png}]}));
  return {dir,storage,network,png};
}

test('invalid raster size in any job blocks the entire batch before approval',async t=>{
  const {storage,network}=await sandbox(t);
  const f=await fixture(local,storage,{apiKey:'mock',model:'gpt-image-2.6-flare'},approved);
  for(const [size,reason] of [['00x1024',/positive/],['1920x1080',/multiples of 16/],
    ['3856x1600',/3840/],['512x1552',/3:1/],['1552x512',/3:1/],['512x512',/area/],['3840x2176',/area/]]) {
    const result=await f.tool.execute({defaults:{size:'auto'},requests:[request,{...request,size}]},ctx);
    assert.equal(result.isError,true);
    assert.match(result.content[0].text,reason);
    assert.match(result.content[0].text,new RegExp(size));
  }
  assert.equal(f.requests.length,0);
  assert.equal(network.mock.callCount(),0);
});

test('edit jobs share immutable uploads only within one approval',async t=>{
  const {storage,dir,png,network}=await sandbox(t);
  const input=join(dir,'shared.png');
  await writeFile(input,Buffer.from(png,'base64'));
  const f=await fixture(local,storage,{apiKey:'mock'},async ()=>{
    await writeFile(input,'changed');
    return approved();
  });
  const edit={action:'edit',prompt:'edit',images:['shared.png']};
  await f.tool.execute({defaults:{images:edit.images,prompt:edit.prompt},requests:[{action:'edit',mask:input},{action:'edit',images:['./shared.png',input],markup:input}]},ctx);
  assert.equal(f.requests.length,1);
  assert.equal(network.mock.callCount(),2);
  const forms=network.mock.calls.map(c=>c.arguments[1].body);
  const a=forms.find(form=>form.has('mask'));
  const b=forms.find(form=>form.has('markup'));
  const file=a.get('image[]');
  assert.equal(Buffer.from(await file.arrayBuffer()).toString('base64'),png);
  assert.equal(b.getAll('image[]').length,2);
  for(const entry of [a.get('mask'),...b.getAll('image[]'),b.get('markup')]) assert.equal(entry,file);
  assert.equal((await f.tool.execute({requests:[edit]},ctx)).isError,true);
  assert.equal(network.mock.callCount(),2);
});

test('cached references still obey mask size and format limits',async t=>{
  const {storage,dir,png,network}=await sandbox(t);
  const f=await fixture(local,storage,{apiKey:'mock'},approved);
  const source=join(dir,'ref');
  for(const [bytes,reason] of [
    [Buffer.concat([Buffer.from(png,'base64'),Buffer.alloc(4*1024*1024)]),/mask exceeds/],
    [Buffer.from('ffd8ffe000040000ffd9','hex'),/mask must be png/],
  ]) {
    await writeFile(source,bytes);
    const result=await f.tool.execute({defaults:{prompt:'edit',images:[source]},requests:[{action:'edit'},{action:'edit',mask:source}]},ctx);
    assert.match(result.content[0].text,reason);
  }
  assert.equal(f.requests.length,0);
  assert.equal(network.mock.callCount(),0);
});
test('GIF dimensions are validated independently of raster limits',async t=>{
  const {storage,network}=await sandbox(t);
  const f=await fixture(local,storage,{apiKey:'mock'});
  for(const size of ['0x16','16x00','17x32','512x513','auto','16x4096']) {
    await f.tool.execute({requests:[{...request,output_format:'gif',size}]},ctx);
  }
  assert.deepEqual(f.requests.map(r=>r.payload.size),['auto','16x4096']);
  assert.equal(network.mock.callCount(),0);
});
test('raster boundaries are inclusive and do not constrain GIF, SVG or other models',async t=>{
  const {storage,network}=await sandbox(t);
  const f=await fixture(local,storage,{apiKey:'mock'});
  for(const fields of [{size:'auto'},{size:'640x1024'},{size:'3840x2160'},
    {size:'2160x3840',model:'gpt-image-2'},{size:'1536x512',model:'gpt-image-2.5-flare'},
    {size:'512x512',model:'other'},{size:'512x512',output_format:'gif',frame_count:3,frame_duration_ms:100},
    {size:'512x512',output_format:'svg'}]) {
    const result=await f.tool.execute({requests:[{...request,...fields}]},ctx);
    assert.match(result.content[0].text,/request cancelled/);
  }
  assert.equal(f.requests.length,8);
  assert.equal(network.mock.callCount(),0);
});

test('batch validates every job before requesting approval or spending',async t=>{
  const {storage,network}=await sandbox(t);
  const f=await fixture(local,storage,{apiKey:'mock'},approved);
  for(const requests of [[],[request, {...request,prompt:' '}],[request, {action:'edit'}],[{...request,requests:[{}]}],[{prompt:'missing action'}]]) {
    assert.equal((await f.tool.execute({defaults:{prompt:'fox'},requests},ctx)).isError,true);
  }
  assert.equal(f.requests.length,0);
  assert.equal(network.mock.callCount(),0);
});

test('a series can exceed ten jobs and ten images while each n stays within API limits',async t=>{
  const {storage,network}=await sandbox(t);
  const f=await fixture(local,storage,{apiKey:'mock'},approved);
  const requests=Array.from({length:11},(_,i)=>({action:'generate',prompt:'design '+i}));
  const result=JSON.parse(await f.tool.execute({requests},ctx));
  assert.equal(f.requests.length,1);
  assert.equal(f.requests[0].title,'Generate 11 images?');
  assert.equal(network.mock.callCount(),11);
  assert.equal(result.results.length,11);
  assert.equal(result.ok,true);
  assert.equal((await f.tool.execute({requests:[{...request,n:11}]},ctx)).isError,true);
  assert.equal(network.mock.callCount(),11);
});

test('one approval covers all distinct jobs, cancellation sends none',async t=>{
  const {storage,network}=await sandbox(t);
  const f=await fixture(local,storage,{apiKey:'mock'});
  const result=await f.tool.execute({defaults:{quality:'low'},requests:[{action:'generate',prompt:'one'},{action:'generate',prompt:'two',n:2,quality:'high'}]},ctx);
  assert.equal(result.isError,true);
  assert.equal(f.requests.length,1);
  assert.equal(JSON.parse(result.content[0].text).billing,'not_sent');
  assert.equal(f.requests[0].title,'Generate 3 images?');
  assert.deepEqual(f.requests[0].payload.jobs.map(j=>[j.prompt,j.quality]),[['one','low'],['two','high']]);
  assert.equal(network.mock.callCount(),0);
});

test('partial variations retain source indices, usage, request IDs and batch gallery order',async t=>{
  const {storage,network,png}=await sandbox(t);
  const f=await fixture(local,storage,{apiKey:'mock'},approved);
  const good={b64_json:png},bad={b64_json:'private@@'};
  network.mock.mockImplementation(async(url,{body})=>{
    const {prompt}=JSON.parse(body);
    const data=prompt==='none'?[bad,bad]:prompt==='first'?[bad,good]:[good,bad];
    return Response.json({data,usage:{total_tokens:5,raw:'private'},svg_usage:{total_tokens:7}},
      {headers:{'x-request-id':'req_test'}});
  });
  const result=JSON.parse(await f.tool.execute({defaults:{n:2,prompt:'fox'},requests:[{action:'generate',prompt:'first'},{action:'generate',prompt:'none'},{action:'generate'}]},ctx));
  assert.equal(result.ok,false);
  assert.deepEqual(result.results.map(r=>[r.status,r.requested,r.saved,r.billing]),[
    ['partial',2,1,'may_be_billed'],['failed',2,0,'may_be_billed'],['partial',2,1,'may_be_billed']
  ]);
  assert.deepEqual(result.results.map(r=>r.files.map(file=>file.index)),[[1],[],[0]]);
  assert.deepEqual(result.results.map(r=>r.errors.map(e=>e.index)),[[0],[0,1],[1]]);
  for(const job of result.results) {
    assert.equal(job.ok,false);
    assert.equal(job.requestId,'req_test');
    assert.equal(job.usage.total_tokens,5);
    assert.equal(job.svg_usage.total_tokens,7);
  }
  assert.ok(!JSON.stringify(result).includes('private'));
  const card=[...storage.kv.entries()].find(([key])=>key.startsWith('card:'))[1];
  assert.deepEqual(card.groups.map(g=>[g.offset,g.count]),[[0,1],[1,0],[1,1]]);
  const empty=await f.tool.execute({requests:[{...request,n:2,prompt:'none'}]},ctx);
  assert.equal(empty.isError,true);
  assert.equal(JSON.parse(empty.content[0].text).directive,undefined);
  assert.equal(network.mock.callCount(),4);
});

test('a write failure does not hide earlier or later saved variations',async t=>{
  const {storage,network,png,dir}=await sandbox(t);
  const f=await fixture(local,storage,{apiKey:'mock'},approved);
  const {open}=await import('node:fs/promises');
  const handle=await open(join(dir,'probe'),'w');
  const proto=Object.getPrototypeOf(handle);
  await handle.close();
  const write=proto.writeFile;
  let count=0;
  t.mock.method(proto,'writeFile',async function(...args){
    if(++count===2) throw new Error('private disk detail');
    return write.apply(this,args);
  });
  network.mock.mockImplementation(async()=>Response.json({data:Array(3).fill({b64_json:png})}));
  const result=JSON.parse(await f.tool.execute({requests:[{...request,n:3}]},ctx));
  assert.equal(result.ok,false);
  assert.deepEqual(result.results[0].files.map(file=>file.index),[0,2]);
  assert.deepEqual(result.results[0].errors,[{index:1,error:'Could not save image'}]);
  assert.ok(result.directive);
  assert.equal(network.mock.callCount(),1);
});
test('batch preserves prompt order, groups and successful files across failures without retry',async t=>{
  const {storage,network,png}=await sandbox(t);
  const f=await fixture(local,storage,{apiKey:'mock'},approved);
  network.mock.mockImplementation(async(url,{body})=>{
    const args=JSON.parse(body);
    if(args.prompt==='bad') return Response.json({error:{message:'private detail'}}, {status:429});
    return Response.json({data:Array.from({length:args.n},()=>({b64_json:png}))});
  });
  const result=JSON.parse(await f.tool.execute({requests:[{...request,n:2},{...request,prompt:'bad'},{...request,quality:'high'}]},ctx));
  assert.equal(f.requests.length,1);
  assert.equal(network.mock.callCount(),3);
  assert.equal(result.ok,false);
  assert.deepEqual(result.results.map(r=>r.ok),[true,false,true]);
  assert.match(result.directive,/^::openai-image/);
  const card=[...storage.kv.entries()].find(([key])=>key.startsWith('card:'))[1];
  assert.deepEqual(card.groups.map(g=>[g.prompt,g.offset,g.count]),[['fox',0,2],['bad',2,0],['fox',2,1]]);
  assert.equal(card.files.length,3);
  assert.equal(card.groups[1].reason,'Rate limit or quota reached');
  assert.ok(!JSON.stringify(card).includes('private detail'));
});

test('migration preserves settings, never reimports a replaced or cleared key, keeps source intact',async t=>{
  const {storage,dir}=await sandbox(t);
  const old={apiKey:'mock-private',model:'custom',outputDir:'art',timeoutMs:10000};
  const path=join(dir,'openai-images.json');
  await writeFile(path,JSON.stringify(old),{mode:0o600});
  const {values,tool,requests}=await fixture(local,storage,{},approved);
  assert.deepEqual(values,{apiKey:old.apiKey,model:'custom',saveTo:'legacy',confirm:'always'});
  const result=JSON.parse(await tool.execute({requests:[request]},ctx));
  assert.equal(requests.length,1);
  assert.ok(result.results[0].files[0].path.startsWith(join(dir,'art')+'/'));
  assert.equal(storage.kv.get('settings-v4').timeoutMs,10000);
  assert.ok(!JSON.stringify([...storage.kv]).includes(old.apiKey));
  const {readFile}=await import('node:fs/promises');
  assert.deepEqual(JSON.parse(await readFile(path,'utf8')),old);
  values.apiKey=undefined;
  values.confirm='always';
  await writeFile(path,'invalid');
  await fixture(local,storage,values);
  assert.equal(values.apiKey,undefined);
  assert.equal(values.confirm,'always');
});

test('legacy import leaves explicit native confirmation policies alone',async t=>{
  for (const confirm of ['thread','never']) {
    const {storage,dir}=await sandbox(t);
    await writeFile(join(dir,'openai-images.json'),JSON.stringify({apiKey:'mock'}),{mode:0o600});
    const values={confirm};
    await fixture(local,storage,values);
    assert.deepEqual([values.apiKey,values.confirm],['mock',confirm]);
    await fixture(local,storage,values);
    assert.equal(values.confirm,confirm);
  }
});
test('default policy rejects missing or forged consent; no fetch on cancel, timeout or Stop',async t=>{
  const {storage,network}=await sandbox(t);
  for (const answer of [undefined,()=>({outcome:'cancelled',reason:'timeout'}),()=>({outcome:'submitted',value:true})]) {
    const f=await fixture(local,storage,{apiKey:'mock'},answer);
    assert.equal(f.values.confirm,'always');
    assert.equal(f.values.saveTo,'thread');
    assert.equal((await f.tool.execute({requests:[{...request,confirm:'never'}]},ctx)).isError,true);
    assert.equal((await f.tool.execute({requests:[request]},ctx)).isError,true);
    assert.equal(f.requests.length,1);
  }
  const ctrl=new AbortController();
  const f=await fixture(local,storage,{apiKey:'mock'},()=>{ctrl.abort();return approved()});
  assert.equal((await f.tool.execute({requests:[request]},{...ctx,signal:ctrl.signal})).isError,true);
  assert.equal(network.mock.callCount(),0);
});

test('approval matches final request, defaults, explicit overrides and retained edit bytes',async t=>{
  const {storage,network,dir,png}=await sandbox(t);
  const input=join(dir,'photo.png');
  await writeFile(input,Buffer.from(png,'base64'));
  const f=await fixture(local,storage,{apiKey:'mock',model:'preferred'},async ()=>{
    await writeFile(input,'different');
    assert.equal(network.mock.callCount(),0);
    return approved();
  });
  const result=JSON.parse(await f.tool.execute({requests:[{action:'edit',images:['photo.png'],prompt:'edit this',n:2,quality:'low',size:'1024x1024'}]},ctx));
  assert.ok(result.results[0].files[0].path.startsWith(join(dir,'test','images')+'/'));
  assert.equal(f.tool.presentation.icon.glyph,'Palette');
  assert.equal(f.requests[0].presentation.icon.glyph,'Palette');
  assert.equal(f.requests[0].describeSubmission('approve').title,'OpenAI API · Image generation');
  assert.equal(f.requests[0].payload.model,'preferred');
  assert.equal(f.requests[0].payload.n,2);
  assert.equal(f.requests[0].payload.quality,'low');
  assert.deepEqual(f.requests[0].payload.files,[input]);
  const form=network.mock.calls[0].arguments[1].body;
  assert.equal(Buffer.from(await form.get('image[]').arrayBuffer()).toString('base64'),png);
  const g=await fixture(local,storage,{apiKey:'mock'},approved);
  const next=JSON.parse(await g.tool.execute({requests:[{...request,model:'chosen',save_to:'project'}]},ctx));
  assert.ok(next.results[0].files[0].path.startsWith(join(dir,'output/imagegen')+'/'));
  assert.equal(g.requests[0].describeSubmission('approve').title,'OpenAI API · Image generation');
  assert.equal(g.requests[0].payload.model,'chosen');
  assert.equal(JSON.parse(network.mock.calls[1].arguments[1].body).model,'chosen');
});

test('explicit once never grants future requests, even in thread mode',async t=>{
  const {storage,network}=await sandbox(t);
  const f=await fixture(local,storage,{apiKey:'mock',confirm:'thread'},()=>({outcome:'submitted',value:'allow-once'}));
  await f.tool.execute({requests:[request]},ctx);
  await f.tool.execute({requests:[request]},ctx);
  assert.equal(f.requests.length,2);
  assert.equal(network.mock.callCount(),2);
  assert.equal(f.values.confirm,'thread');
});

test('thread override is scoped, survives reload and resets with the key',async t=>{
  const {storage,network}=await sandbox(t);
  const values={apiKey:'mock',confirm:'always'};
  const f=await fixture(local,storage,values,()=>({outcome:'submitted',value:'allow-thread'}));
  await f.tool.execute({requests:[request]},ctx);
  const g=await fixture(local,storage,values);
  await g.tool.execute({requests:[request]},ctx);
  await g.tool.execute({requests:[request]},{...ctx,threadId:'other'});
  g.change({apiKey:'changed'});
  await g.tool.execute({requests:[request]},ctx);
  assert.equal(g.requests.length,2);
  assert.equal(network.mock.callCount(),2);
  assert.equal(values.confirm,'always');
});

test('global approval changes only confirmation and sends the current request once',async t=>{
  const {storage,network}=await sandbox(t);
  const f=await fixture(local,storage,{apiKey:'mock'},()=>({outcome:'submitted',value:'allow-all'}));
  const before={...f.values};
  await f.tool.execute({requests:[request]},ctx);
  assert.deepEqual(f.values,{...before,confirm:'never'});
  assert.equal(network.mock.callCount(),1);
  await f.tool.execute({requests:[request]},{...ctx,threadId:'other'});
  assert.equal(network.mock.callCount(),2);
  assert.equal(f.requests.length,1);
});

test('stale or malformed approval cannot disable prompts',async t=>{
  const {storage,network}=await sandbox(t);
  const f=await fixture(local,storage,{apiKey:'mock'},()=>{
    f.change({model:'other'});
    return {outcome:'submitted',value:'allow-all'};
  });
  await f.tool.execute({requests:[request]},ctx);
  const g=await fixture(local,storage,f.values,()=>({outcome:'submitted',value:['allow-all']}));
  await g.tool.execute({requests:[request]},ctx);
  assert.equal(g.values.confirm,'always');
  assert.equal(network.mock.callCount(),0);
});
test('once per thread survives reload, resets on policy/key change, never bypasses Always',async t=>{
  const {storage,network}=await sandbox(t);
  const values={apiKey:'mock',confirm:'thread'};
  const f=await fixture(local,storage,values,approved);
  await f.tool.execute({requests:[request]},ctx);
  await f.tool.execute({requests:[request]},ctx);
  assert.equal(f.requests.length,1);
  const g=await fixture(local,storage,values,approved);
  await g.tool.execute({requests:[request]},ctx);
  assert.equal(g.requests.length,0);
  await g.tool.execute({requests:[request]},{...ctx,threadId:'other'});
  g.change({apiKey:'new'});
  await g.tool.execute({requests:[request]},ctx);
  g.change({confirm:'always'});
  await g.tool.execute({requests:[request]},ctx);
  await g.tool.execute({requests:[request]},ctx);
  assert.equal(g.requests.length,4);
  assert.equal(network.mock.callCount(),7);
});

test('Verify only reads models, handles access denial without exposing key or raw errors',async t=>{
  const {storage,network}=await sandbox(t);
  const f=await fixture(local,storage,{apiKey:'private-test'});
  const check=()=>f.routes.get('POST/verify')({json:x=>x.message});
  network.mock.mockImplementation(async()=>Response.json({data:[{id:f.values.model}]}));
  assert.match(await check(),/Preferred model listed/);
  const [url,options]=network.mock.calls[0].arguments;
  assert.equal(url,'https://api.openai.com/v1/models');
  assert.equal(options.method,'GET');
  assert.equal(options.redirect,'error');
  network.mock.mockImplementation(async()=>new Response('private-test',{status:403}));
  assert.match(await check(),/^Model list access denied/);
  network.mock.mockImplementation(async()=>{throw new Error('private-test')});
  assert.doesNotMatch(await check(),/private-test/);
});

test('reject remote locations, changed settings and conflicting overrides before sending',async t=>{
  const {storage,network}=await sandbox(t);
  const f=await fixture(local,storage,{apiKey:'mock'},()=>{f.change({model:'new'});return approved()});
  for (const args of [{save_to:'https://example.org'},{save_to:'//server/share'},{save_to:'workspace'},{save_to:'project',output_dir:'art'},{}])
    assert.equal((await f.tool.execute({requests:[{...request,...args}]},ctx)).isError,true);
  f.bb.sdk.threads.storageLocation=async()=>({hostId:'remote',storageRootPath:'/remote'});
  assert.equal((await f.tool.execute({requests:[request]},ctx)).isError,true);
  assert.equal(f.requests.length,1);
  assert.equal(network.mock.callCount(),0);
});

test('migration resumes after interrupted completion and preserves a native replacement',async t=>{
  const {storage,dir,network}=await sandbox(t);
  const old=join(dir,'openai-images.json');
  await writeFile(old,JSON.stringify({apiKey:'private-v3'}),{mode:0o600});
  const kv=storage.kv;
  const set=kv.set.bind(kv);
  kv.set=(key,value)=>{
    if (key==='settings-v4' && value.state==='done') throw new Error('injected');
    return set(key,value);
  };
  const values={};
  await assert.rejects(fixture(local,storage,values),/migration incomplete/);
  assert.equal(values.apiKey,'private-v3');
  assert.equal(values.confirm,'always');
  assert.equal(values.saveTo,'project');
  kv.set=set;
  values.apiKey='replacement';
  values.confirm='always';
  await fixture(local,storage,values);
  assert.equal(values.apiKey,'replacement');
  assert.equal(values.confirm,'always');
  assert.equal(kv.get('settings-v4').state,'done');
  assert.equal(network.mock.callCount(),0);
});

test('legacy symlinks are refused; missing credentials never trigger a request',async t=>{
  const {storage,dir,network}=await sandbox(t);
  const {symlink}=await import('node:fs/promises');
  const path=join(dir,'openai-images.json');
  await writeFile(join(dir,'other'),'{}',{mode:0o600});
  await symlink('other',path);
  await assert.rejects(fixture(local,storage),/Cannot migrate/);
  await rm(path);
  const f=await fixture(local,storage);
  assert.match((await f.tool.execute({requests:[request]},ctx)).content[0].text,/API key/);
  assert.equal(f.requests.length,0);
  assert.equal(network.mock.callCount(),0);
});

test('approval wait does not count toward card duration',async t=>{
  const {storage}=await sandbox(t);
  let clock=0;
  t.mock.method(performance,'now',()=>clock);
  const f=await fixture(local,storage,{apiKey:'mock'},()=>{clock+=90000;return approved()});
  await f.tool.execute({requests:[request]},ctx);
  const card=[...storage.kv.entries()].find(([k])=>k.startsWith('card:'))[1];
  assert.equal(card.elapsedMs,0);
});

test('overlapping calls share a clock and retain completed images until the last call closes',()=>{
  let read;
  const tags=[];
  const track=registerProgress({rpc:{
    register(contract,handlers){read=threadId=>handlers.progress({threadId});},
    experimental_invalidate(keys){tags.push(...keys)},
  }});
  const first=track('one',[4]),batch=track('one',[2,1]),other=track('two',[1]);
  assert.equal(read('one'),null);
  first.start();
  const start=read('one').startedAt;
  batch.start();
  batch.start();
  other.start();
  first.settle(0,4);
  first.close();
  first.close();
  assert.deepEqual(read('one'),{images:7,completed:4,failed:0,startedAt:start});
  batch.settle(0,1);
  batch.settle(0,1);
  assert.deepEqual(read('one'),{images:7,completed:5,failed:1,startedAt:start});
  assert.equal(read('two').completed,0);
  batch.close();
  assert.equal(read('one'),null);
  other.close();
  assert.equal(read('two'),null);
  assert.ok(tags.includes('images:two'));
  const next=track('one',[1]);
  next.start();
  assert.equal(read('one').images,1);
  assert.equal(read('one').completed,0);
  next.close();
});

test('timer is absent during approval, visible during fetch and cleared on network failure',async t=>{
  const {storage,network}=await sandbox(t);
  const f=await fixture(local,storage,{apiKey:'mock'},()=>{
    assert.equal(read(ctx),null);
    return approved();
  });
  const read=f.routes.get('progress');
  let sample;
  network.mock.mockImplementation(async()=>{
    sample=read(ctx);
    throw new Error('test failure');
  });
  const result=await f.tool.execute({requests:[{...request,n:4}]},ctx);
  assert.equal(result.isError,true);
  const [job]=JSON.parse(result.content[0].text).results;
  assert.equal(job.billing,'may_be_billed');
  assert.match(job.error,/additional charges/);
  assert.equal(network.mock.callCount(),1);
  assert.equal(sample.images,4);
  assert.equal(sample.completed,0);
  assert.equal(read(ctx),null);
});

test('all jobs start before any response, then abort clears progress',async t=>{
  const {storage,network,png}=await sandbox(t);
  const f=await fixture(local,storage,{apiKey:'mock'},approved);
  const read=f.routes.get('progress');
  const controller=new AbortController();
  const samples=[];
  const gate=Promise.withResolvers();
  const timeout=setTimeout(()=>gate.resolve(),1500);
  t.after(()=>clearTimeout(timeout));
  network.mock.mockImplementation(async()=>{
    samples.push(read(ctx));
    if(samples.length===3) {
      controller.abort();
      gate.resolve();
    }
    await gate.promise;
    return Response.json({data:[{b64_json:png}]});
  });
  await f.tool.execute({requests:[request,request,request]},{...ctx,signal:controller.signal});
  assert.equal(samples[2].images,3);
  assert.deepEqual(samples.map(s=>s.completed),[0,0,0]);
  assert.equal(read(ctx),null);
});

test('published schema and tool contract agree',async()=>{
  const {readFile}=await import('node:fs/promises');
  const {tool}=await fixture();
  assert.equal(tool.instructions,undefined);
  assert.deepEqual(tool.parameters,JSON.parse(await readFile(new URL('./openai_images.schema.json',import.meta.url))));
});

test('reject invalid defaults and incompatible merged jobs before approval',async t=>{
  const {storage,network}=await sandbox(t);
  const {tool,requests}=await fixture(local,storage,{apiKey:'mock'},approved);
  for (const input of [
    request,
    {defaults:{action:'generate'},requests:[request]},
    {defaults:{mask:'mask.png'},requests:[request]},
    {defaults:{images:['ref.png']},requests:[request]},
    {defaults:{n:2},requests:[request,{...request,output_format:'svg'}]},
    {requests:[{...request,safety_identifier:'abc'}]},
    {requests:[{...request,save_to:'workspace'}]},
  ]) {
    const result=await tool.execute(input,ctx);
    assert.equal(result.isError,true);
    assert.equal(JSON.parse(result.content[0].text).billing,'not_sent');
  }
  assert.equal(requests.length,0);
  assert.equal(network.mock.callCount(),0);
});

test('explicit paths override shared destinations; jobs keep their own results',async t=>{
  const {storage,network,dir}=await sandbox(t);
  const {tool}=await fixture(local,storage,{apiKey:'mock'},approved);
  const result=JSON.parse(await tool.execute({
    defaults:{save_to:'./project',prompt:'shared'},
    requests:[{action:'generate'},{...request,save_to:'assets/icons'}]
  },ctx));
  assert.deepEqual(result.results.map(r=>r.status),['succeeded','succeeded']);
  assert.ok(result.results[0].files[0].path.startsWith(join(dir,'project')+'/'));
  assert.ok(result.results[1].files[0].path.startsWith(join(dir,'assets/icons')+'/'));
  assert.match(result.directive_note,/gallery/);
  assert.equal(network.mock.callCount(),2);
});
