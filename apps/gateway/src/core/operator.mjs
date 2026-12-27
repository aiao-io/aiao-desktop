import { realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { modelEnvironment } from './coding-models.mjs';
import { codingWorktree } from './coding-worktree.mjs';
import { connectDockerShell } from './docker-shell-runtime.mjs';
import { filesIndex, filesRoots as resolveFilesRoots } from './files-index.mjs';
import { startGateway } from './loopback.mjs';
import { operatorWorkspace } from './operator-workspace.mjs';
import { overlayCapture } from './overlay-capture.mjs';
import { readOverlayRepository } from './overlay-repository.mjs';
import { projectCatalog } from './projects.mjs';

/** 校验模型基地址：仅接受 HTTPS 或 HTTP 回环地址，且不得携带凭据、查询或片段。 */
export function modelBase(value) {
  if (!value) return undefined;
  const url = URL.parse(value);
  const loopback = url?.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (!url || (url.protocol !== 'https:' && !loopback) || url.username || url.password || /[?#]/u.test(url.href)) {
    throw new Error(
      'Set ANTHROPIC_BASE_URL to an HTTPS base URL or an HTTP loopback base URL without credentials, query or fragment.'
    );
  }
  return url.href.replace(/\/+$/u, '');
}

/** 模型凭据只传给隔离的 SDK 进程。用户主目录和代理配置不随网关启动传入。 */
export async function operatorGateway(
  origin,
  apiKey,
  {
    baseUrl,
    authToken,
    consoleProfile,
    claudePath,
    historyRoot,
    transcriptRoot,
    tls,
    overlayRoot,
    codingRoot,
    projectsRoot,
    pairingCode,
    loopbackPort,
    shell,
    models,
    efforts,
    filesRoots,
    screen
  } = {}
) {
  if (apiKey && authToken) throw new Error('Set only one of ANTHROPIC_API_KEY or ANTHROPIC_AUTH_TOKEN.');
  if (consoleProfile && (apiKey || authToken || baseUrl))
    throw new Error('Console login requires the default endpoint and no other credentials.');
  const coding = Boolean(apiKey || authToken || consoleProfile);
  if (!coding && !shell && !filesRoots?.length && !screen)
    throw new Error('Set ANTHROPIC_API_KEY or ANTHROPIC_AUTH_TOKEN in the operator terminal.');
  if (projectsRoot && (codingRoot || overlayRoot)) throw new Error('Select a projects root or a single worktree.');
  const endpoint = coding ? modelBase(baseUrl) : undefined;
  const worktree = coding && codingRoot ? await codingWorktree(codingRoot) : undefined;
  if (worktree && overlayRoot && (await realpath(codingRoot)) !== (await realpath(overlayRoot)))
    throw new Error('Coding and overlay must use the same worktree');
  const shellRuntime = shell && (await connectDockerShell(shell));
  /* ADESK-US-219（D-35）：远程文件只开放显式授权的目录；未设置时回退编码工作树，再回退回显工作树。 */
  const filesPaths = filesRoots?.length ? filesRoots : [codingRoot ?? overlayRoot].filter(Boolean);
  const files = filesPaths.length ? await filesIndex(await resolveFilesRoots(filesPaths)) : undefined;
  const withFiles = gateway => {
    if (!files) return gateway;
    let closing;
    return { ...gateway, close: () => (closing ??= gateway.close().finally(() => files.close())) };
  };
  const options = {
    shellRuntime,
    pairingCode,
    loopbackPort,
    historyRetained: historyRoot !== undefined,
    files,
    screen
  };
  if (!coding) return withFiles(await startGateway(origin, { ...options, codingDisabled: true }, tls));
  const provider = {
    claudePath,
    models,
    efforts,
    env: modelEnvironment({ apiKey, authToken, consoleProfile, baseUrl: endpoint })
  };
  async function openWorkspace(source, worktree, overlayRoot, projectId) {
    const workspace = await operatorWorkspace(source, historyRoot, worktree?.selected, projectId, transcriptRoot);
    const { directory, projectName, transcriptDirectory } = workspace;
    const env = {
      ...provider.env,
      HOME: directory,
      USERPROFILE: directory,
      CLAUDE_CONFIG_DIR: join(directory, '.claude'),
      ...(projectName && { CLAUDE_CODE_PROJECT_DIR_NAME: projectName }),
      ...(process.platform === 'win32' && { SystemRoot: process.env.SystemRoot, TEMP: directory, TMP: directory })
    };
    const readRepository = overlayRoot ? (worktree?.identity ?? (() => readOverlayRepository(overlayRoot))) : undefined;
    return {
      ...provider,
      cwd: directory,
      transcriptDirectory,
      env,
      worktree,
      ...(worktree && !projectId && { worktreePath: worktree.path }),
      readRepository: projectId ? readRepository : (worktree?.identity ?? readRepository),
      capture: overlayRoot ? overlayCapture(overlayRoot, undefined, projectId ? readRepository : undefined) : undefined,
      close: workspace.close
    };
  }
  const catalog = projectsRoot && (await projectCatalog(projectsRoot));
  async function openScope(source) {
    if (!catalog) return openWorkspace(source, worktree, overlayRoot);
    const workspaces = new Map();
    const projects = {
      list: catalog.list,
      async open(id) {
        const path = await catalog.resolve(id);
        const worktree = await codingWorktree(path, { project: true });
        const { origin: repository, branch } = worktree.selected;
        const key = JSON.stringify([id, repository, branch]);
        let workspace = workspaces.get(key);
        if (!workspace) {
          workspace = openWorkspace(source, worktree, repository ? path : undefined, id);
          workspaces.set(key, workspace);
          void workspace.catch(() => workspaces.delete(key));
        }
        return workspace;
      }
    };
    return {
      ...provider,
      projects,
      close: () =>
        Promise.all([...workspaces.values()].map(async pending => (await pending.catch(() => undefined))?.close()))
    };
  }
  if (origin === null) {
    const scopes = new Map();
    function resolveScope(source) {
      let pending = scopes.get(source);
      if (!pending) {
        pending = openScope(source);
        scopes.set(source, pending);
        void pending.catch(() => scopes.delete(source));
      }
      return pending;
    }
    const gateway = withFiles(await startGateway(origin, { ...options, resolveScope }, tls));
    let closing;
    return {
      ...gateway,
      close: () =>
        (closing ??= gateway
          .close()
          .finally(() =>
            Promise.all([...scopes.values()].map(async pending => (await pending.catch(() => undefined))?.close()))
          ))
    };
  }
  const workspace = await openScope(origin);
  try {
    const { close, ...context } = workspace;
    const gateway = withFiles(await startGateway(origin, { ...options, ...context }, tls));
    let closing;
    return {
      ...gateway,
      directory: workspace.cwd,
      transcriptDirectory: workspace.transcriptDirectory,
      close: () => (closing ??= gateway.close().finally(close))
    };
  } catch (error) {
    await workspace.close();
    throw error;
  }
}
