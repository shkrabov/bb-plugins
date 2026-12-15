import { constants, lstat, open } from 'node:fs/promises';
import { join } from 'node:path';

export class MissingConfig extends Error {}

export function loadConfig(agentDir: string) {
  return loadConfigFile(join(agentDir, 'openai-images.json'));
}

export async function loadConfigFile(path: string) {
  let info;
  try { info = await lstat(path); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      throw new MissingConfig('Create private config only for legacy installations.');
    throw new Error('Cannot inspect legacy OpenAI Images config.');
  }
  if (!info.isFile()) throw new Error('Legacy config must be a regular file.');
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  let value: any;
  try {
    const current = await file.stat();
    if (!current.isFile() || current.dev !== info.dev || current.ino !== info.ino ||
        (current.mode & 0o077) || (process.getuid && current.uid !== process.getuid()))
      throw new Error('OpenAI Images config must be a regular file with permissions 0600.');
    try { value = JSON.parse(await file.readFile('utf8')); }
    catch { throw new Error('Invalid OpenAI Images config JSON.'); }
  } finally { await file.close(); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid OpenAI Images config.');
  for (const key of Object.keys(value)) if (!['apiKey','model','outputDir','timeoutMs'].includes(key)) throw new Error(`Unknown OpenAI Images config field: ${key}`);
  if (typeof value.apiKey !== 'string' || !value.apiKey.trim() || /[\r\n]/.test(value.apiKey)) throw new Error('OpenAI Images apiKey is missing or invalid.');
  for (const k of ['model','outputDir']) if (value[k] !== undefined && (typeof value[k] !== 'string' || !value[k].trim())) throw new Error(`Invalid config ${k}.`);
  if (value.timeoutMs !== undefined && (!Number.isInteger(value.timeoutMs) || value.timeoutMs < 1000 || value.timeoutMs > 900000)) throw new Error('timeoutMs must be 1000..900000.');
  return value as {apiKey:string;model?:string;outputDir?:string;timeoutMs?:number};
}