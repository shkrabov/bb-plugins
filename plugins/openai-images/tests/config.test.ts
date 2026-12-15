import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,chmod,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {loadConfig} from '../src/config.ts';
test('private config is explicit, permission checked and sanitized',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'images-config-'));
 try {
  await assert.rejects(loadConfig(dir),/Create private config/);
  const p=join(dir,'openai-images.json');
  await writeFile(p,JSON.stringify({apiKey:'TEST-SECRET'}),{mode:0o644});
  await assert.rejects(loadConfig(dir),/0600/);
  await chmod(p,0o600);
  assert.equal((await loadConfig(dir)).apiKey,'TEST-SECRET');
  await writeFile(p,'{"apiKey":"TEST-SECRET","baseUrl":"https://evil.invalid"}');
  await assert.rejects(loadConfig(dir),/Unknown.*baseUrl/);
  await writeFile(p,'TEST-SECRET');
  await assert.rejects(loadConfig(dir),e=>!String(e).includes('TEST-SECRET'));
 }finally{await rm(dir,{recursive:true,force:true})}
});