import { query } from '@anthropic-ai/claude-agent-sdk';
import { addAbortListener } from 'node:events';
import { join } from 'node:path';
import { CODING_EFFORT_LEVELS, MODEL_ID } from './operator-config.mjs';
import { temporaryWorkspace } from './operator-workspace.mjs';
import { runTextTurn } from './text-turn.mjs';

const MAX_MODELS = 100;
const MODEL_TIMEOUT_MS = 8000;

export function modelEnvironment({ apiKey, authToken, consoleProfile, baseUrl }) {
  return {
    PATH: process.env.PATH,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    ...(apiKey && { ANTHROPIC_API_KEY: apiKey }),
    ...(authToken && { ANTHROPIC_AUTH_TOKEN: authToken }),
    ...(consoleProfile && { ANTHROPIC_CONFIG_DIR: consoleProfile }),
    ...(baseUrl && { ANTHROPIC_BASE_URL: baseUrl })
  };
}

function isolatedHome(env, home) {
  return { ...env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: join(home, '.claude') };
}

class CatalogHttpError extends Error {
  constructor(status) {
    super('Model catalog unavailable');
    this.status = status;
  }
}

function availableEfforts(capability, allowed) {
  if (!capability) return allowed;
  if (capability.supported === false) return [];
  return allowed.filter(level => capability[level]?.supported === true);
}

/** Console 档案只交给 SDK。保持空输入直到初始化完成，不发起模型推理、不落会话。 */
async function consoleCatalog(env, efforts, allowed, signal, claudePath) {
  // 尚未选择项目时没有工作区；目录查询也不能继承操作者的主目录。
  await using temporary = env.HOME ? null : await temporaryWorkspace();
  const home = temporary?.directory ?? env.HOME;
  const input = new TransformStream();
  const session = query({
    prompt: input.readable,
    options: {
      pathToClaudeCodeExecutable: claudePath,
      env: temporary ? isolatedHome(env, home) : env,
      cwd: home,
      tools: [],
      settingSources: [],
      strictMcpConfig: true,
      persistSession: false
    }
  });
  const abort = addAbortListener(signal, () => session.close());
  try {
    const models = new Map();
    for (const { resolvedModel: id, supportsEffort, supportedEffortLevels } of await session.supportedModels()) {
      if (typeof id !== 'string' || !MODEL_ID.test(id) || models.has(id) || (allowed && !allowed.has(id))) continue;
      const levels = supportsEffort === false ? [] : (supportedEffortLevels ?? efforts);
      models.set(
        id,
        efforts.filter(level => levels.includes(level))
      );
      if (models.size === MAX_MODELS) break;
    }
    return models;
  } finally {
    abort[Symbol.dispose]();
    await input.writable.close();
    session.close();
  }
}

async function readCatalog(env, efforts, allowed, lifetime, claudePath) {
  const signal = AbortSignal.any([lifetime, AbortSignal.timeout(MODEL_TIMEOUT_MS)]);
  if (env?.ANTHROPIC_CONFIG_DIR) return consoleCatalog(env, efforts, allowed, signal, claudePath);
  if (!env?.ANTHROPIC_API_KEY && !env?.ANTHROPIC_AUTH_TOKEN) throw new Error('Model credentials unavailable');
  const base = env.ANTHROPIC_BASE_URL ?? 'https://api.anthropic.com';
  const url = new URL(`${base.replace(/\/+$/u, '')}/v1/models`);
  url.searchParams.set('limit', String(MAX_MODELS));
  const headers = {
    'anthropic-version': '2023-06-01',
    ...(env.ANTHROPIC_API_KEY ?
      { 'x-api-key': env.ANTHROPIC_API_KEY }
    : { Authorization: `Bearer ${env.ANTHROPIC_AUTH_TOKEN}` })
  };
  const models = new Map();
  const cursors = new Set();
  let hasMore = true;
  while (hasMore) {
    const response = await fetch(url, { headers, signal, redirect: 'error' });
    if (!response.ok) {
      await response.body?.cancel();
      throw new CatalogHttpError(response.status);
    }
    const { data, has_more: more, last_id: cursor } = await response.json();
    if (!Array.isArray(data)) throw new Error('Invalid model catalog');
    for (const row of data) {
      if (typeof row?.id !== 'string' || !MODEL_ID.test(row.id) || models.has(row.id)) continue;
      if (row.id === env.ANTHROPIC_API_KEY || row.id === env.ANTHROPIC_AUTH_TOKEN) continue;
      if (allowed && !allowed.has(row.id)) continue;
      models.set(row.id, availableEfforts(row.capabilities?.effort, efforts));
      if (models.size === MAX_MODELS) return models;
    }
    hasMore = more === true;
    if (!hasMore) break;
    if (typeof cursor !== 'string' || !MODEL_ID.test(cursor) || cursors.has(cursor))
      throw new Error('Invalid model cursor');
    cursors.add(cursor);
    url.searchParams.set('after_id', cursor);
  }
  return models;
}

/** Mica 主动检查：目录只读；显式测试只向刚确认的模型发送固定文本，不带项目、工具或会话。 */
export async function checkModels(provider, model, signal) {
  const env = modelEnvironment(provider);
  let catalog;
  try {
    catalog = await readCatalog(env, CODING_EFFORT_LEVELS, undefined, signal, provider.claudePath);
  } catch (error) {
    if (error instanceof CatalogHttpError) return { failure: 'catalog', status: error.status };
    return { failure: error?.name === 'TimeoutError' ? 'timeout' : 'catalog' };
  }
  if (model === undefined) return { models: [...catalog.keys()] };
  if (!catalog.has(model)) return { failure: 'missing' };
  await using temporary = await temporaryWorkspace();
  const controller = new AbortController();
  const abort = addAbortListener(signal, () => controller.abort());
  const timeout = setTimeout(() => controller.abort(), 20_000);
  try {
    const turn = runTextTurn({
      cwd: temporary.directory,
      env: { ...isolatedHome(env, temporary.directory), CLAUDE_CODE_MAX_OUTPUT_TOKENS: '64' },
      claudePath: provider.claudePath,
      controller,
      prompt: 'Reply only with OK.',
      model
    });
    for await (const event of turn) {
      if (event.kind === 'complete' && event.text?.trim()) return { tested: true };
    }
    return { failure: controller.signal.aborted ? 'timeout' : 'inference' };
  } finally {
    clearTimeout(timeout);
    abort[Symbol.dispose]();
  }
}

export function codingModelSettings({ env, claudePath, models, efforts = CODING_EFFORT_LEVELS }, signal, send) {
  const allowed = models && new Set(models);
  let catalog = new Map();
  let modelCatalog = 'idle';
  let modelCatalogHttpStatus;
  let chosenModel = null;
  let effort = null;
  let refreshing;
  const model = () => chosenModel ?? catalog.keys().next().value ?? null;
  const levels = () => catalog.get(model()) ?? efforts;

  function settings() {
    return {
      models: [...catalog.keys()],
      efforts: levels(),
      model: model(),
      effort,
      modelCatalog,
      ...(modelCatalogHttpStatus && { modelCatalogHttpStatus })
    };
  }

  function publish() {
    send({ kind: 'settings_changed', ...settings() });
  }

  function refresh() {
    if (signal.aborted) return;
    if (refreshing) return refreshing;
    modelCatalog = 'loading';
    modelCatalogHttpStatus = undefined;
    publish();
    refreshing = readCatalog(env, efforts, allowed, signal, claudePath)
      .then(
        rows => {
          catalog = rows;
          if (!catalog.has(chosenModel)) chosenModel = null;
          if (!levels().includes(effort)) effort = null;
          modelCatalog = 'ready';
        },
        error => {
          modelCatalog = 'unavailable';
          if (error instanceof CatalogHttpError) modelCatalogHttpStatus = error.status;
        }
      )
      .finally(() => {
        refreshing = undefined;
        if (!signal.aborted) publish();
      });
    return refreshing;
  }

  function update(frame) {
    if (frame.refreshModels === true) return refresh();
    if (frame.model === null || catalog.has(frame.model)) chosenModel = frame.model;
    if (!levels().includes(effort)) effort = null;
    if (frame.effort === null || levels().includes(frame.effort)) effort = frame.effort;
    publish();
  }

  function selection() {
    const selected = model();
    if (selected === null && (allowed || modelCatalog !== 'idle')) return null;
    return { model: selected, effort };
  }

  return { settings, update, pending: () => refreshing, selection };
}
