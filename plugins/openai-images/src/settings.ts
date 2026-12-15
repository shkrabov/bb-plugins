import type { BbPluginApi } from '@get-bb/plugin-sdk';
import { loadConfig, MissingConfig } from './config.ts';
import { DEFAULT_MODEL, DEFAULT_OUTPUT_DIR, OFFICIAL_BASE_URL } from './images.ts';

export const models: Record<string, string> = {
  [DEFAULT_MODEL]: '2.6 Sunburst',
  'gpt-image-2.6-flare': '2.6 Flare',
};

const migrationKey = 'settings-v4';
type Migration = {
  state: 'pending' | 'done';
  model?: string;
  outputDir?: string;
  timeoutMs?: number;
};

export async function initialize(bb: BbPluginApi) {
  // Load before registering the tool. Persist only non-secret compatibility data.
  const kv = bb.storage.kv;
  let migration = await kv.get<Migration>(migrationKey);
  let legacy: Awaited<ReturnType<typeof loadConfig>> | undefined;
  if (migration?.state !== 'done') {
    try { legacy = await loadConfig(bb.storage.experimental_directory()); }
    catch (error) {
      if (!(error instanceof MissingConfig) || migration)
        throw new Error('Cannot migrate openai-images.json. Check ownership, permissions (0600) and contents. Original file retained.');
    }
    if (!migration) {
      migration = legacy ? {
        state:'pending', model:legacy.model?.trim(), outputDir:legacy.outputDir?.trim(), timeoutMs:legacy.timeoutMs,
      } : {state:'done'};
      await kv.set(migrationKey, migration);
    }
  }

  const modelOptions:Record<string,string> = Object.assign(Object.create(null),models);
  if (migration.model && !Object.hasOwn(modelOptions, migration.model))
    modelOptions[migration.model] = migration.model;
  const custom = migration.outputDir && migration.outputDir !== DEFAULT_OUTPUT_DIR;
  const settings = bb.settings.define({
    apiKey: {type:'string', secret:true, label:'OpenAI API key',
      description:'OpenAI bills image requests separately from ChatGPT.'},
    model: {type:'select', label:'Preferred model', default:DEFAULT_MODEL,
      options:Object.keys(modelOptions), experimental_optionLabels:modelOptions,
      description:'Suggested to the agent and used when it doesn’t choose another model.'},
    saveTo: {type:'select', label:'Preferred save location', default:'thread',
      options:custom ? ['thread','project','legacy'] : ['thread','project'],
      experimental_optionLabels:{thread:'Thread storage', project:'Project folder', ...(custom ? {legacy:'Previous custom folder'} : {})},
      description:'Suggested to the agent and used unless it chooses another location. Project files go to output/imagegen.'},
    confirm: {type:'select', label:'Confirm paid requests', default:'always',
      options:['always','thread','never'],
      experimental_optionLabels:{always:'Always', thread:'Once per thread', never:'Never'},
      description:'Generate approves the displayed request or batch. Once per thread adds a shortcut to allow future requests in that thread. Never skips confirmations everywhere.'},
  });

  if (migration.state === 'pending') {
    try {
      const current = await settings.get();
      // A native key wins, including after an interrupted migration. Write preferences
      // before the secret so interruption cannot accidentally skip the preferences.
      if (current.apiKey === undefined && legacy) {
        const prefs = {model:migration.model ?? DEFAULT_MODEL, saveTo:custom ? 'legacy' : 'project'};
        await settings.experimental_set(prefs);
        if ((await settings.get()).apiKey !== undefined) throw new Error();
        const saved = await settings.experimental_set({apiKey:legacy.apiKey});
        if (saved.apiKey !== legacy.apiKey || saved.model !== prefs.model ||
            saved.saveTo !== prefs.saveTo) throw new Error();
      }
      await kv.set(migrationKey, {...migration,state:'done'});
      bb.log.info('OpenAI Images settings migrated. Original openai-images.json retained for rollback; remove it securely after verifying.');
    } catch {
      throw new Error('OpenAI Images migration incomplete. Original file retained. Check plugin storage and retry.');
    }
  }
  return {settings, timeoutMs:migration.timeoutMs, legacyDir:migration.outputDir};
}

export type Preferences = Awaited<ReturnType<Awaited<ReturnType<typeof initialize>>['settings']['get']>>;

export function requireKey(settings: Preferences) {
  const key = settings.apiKey?.trim();
  if (!key || /[\r\n]/.test(key)) throw new Error('Save an OpenAI API key in OpenAI Images settings first.');
  return key;
}

export async function verify(settings: Preferences) {
  const key = requireKey(settings);
  try {
    const res = await fetch(OFFICIAL_BASE_URL + '/models', {
      method:'GET', redirect:'error', signal:AbortSignal.timeout(12000),
      headers:{authorization:'Bearer ' + key},
    });
    if (!res.ok) {
      await res.body?.cancel();
      if (res.status === 401) return 'Authentication rejected. Check your saved API key.';
      if (res.status === 403) return 'Model list access denied. Image permissions may differ.';
      if (res.status === 429) return 'OpenAI rate limit or quota reached. Try later.';
      return 'Could not verify access (HTTP ' + res.status + ').';
    }
    const result = await res.json();
    if (!Array.isArray(result?.data)) return 'Unexpected model list response.';
    const visible = result.data.some((item: unknown) =>
      item && typeof item === 'object' && 'id' in item && item.id === settings.model);
    return visible ? 'Model list accessible. Preferred model listed.' : 'Model list accessible. Preferred model not listed.';
  } catch {
    return 'Could not reach OpenAI or read the model list.';
  }
}
