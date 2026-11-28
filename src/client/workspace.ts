import type { Workspace, FileTreeNode } from './types';
import { state } from './state';
import { updateWorkspaceListDiff, removeWorkspaceTracking } from './workspace-state';
import { saveConfig } from './config';
import { storageGet, storageSet } from './utils/storage';
import { mergeDirectoryExpandedState, applyDirectoryExpandedState } from './workspace-tree-expansion';
import {
  collectExpandedStateFromTree,
  getWorkspaceExpandedState,
  removeWorkspaceExpandedState,
  setWorkspaceExpandedState,
} from './workspace-tree-expansion-persistence';
import { showWarning } from './ui/toast';
import { fileTreeEquals } from './utils/file-tree-equal';

const FILE_TREE_CACHE_KEY = 'md-viewer:fileTreeCache:v2';

// 熔断告警只在每个路径第一次出现时提示一次，避免轮询扫描反复弹同一个提示
const warnedExplodedPaths = new Set<string>();
function warnAboutExplodedDirs(tree: FileTreeNode): void {
  for (const w of tree.scanWarnings ?? []) {
    if (warnedExplodedPaths.has(w.path)) continue;
    warnedExplodedPaths.add(w.path);
    showWarning(
      `目录 ${w.path} 下有 ${w.entryCount} 个条目，超出扫描上限，已跳过（不会显示在文件树里）。` +
      `如果确认不需要浏览，可以加进 .mdvignore 里彻底忽略。`,
      8000,
    );
  }
}

// 生成唯一 ID
function generateId(): string {
  return `ws-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
}

function normalizeWorkspacePath(path: string): string {
  return path.trim().replace(/\/+$/, '');
}

function findBestWorkspaceForFile(filePath: string): Workspace | null {
  const normalizedFilePath = normalizeWorkspacePath(filePath);
  let best: Workspace | null = null;
  for (const ws of state.config.workspaces) {
    const root = normalizeWorkspacePath(ws.path);
    if (!(normalizedFilePath === root || normalizedFilePath.startsWith(`${root}/`))) continue;
    if (!best || root.length > normalizeWorkspacePath(best.path).length) {
      best = ws;
    }
  }
  return best;
}

function expandDirectoryChain(workspaceId: string, workspacePath: string, filePath: string): void {
  const tree = state.fileTree.get(workspaceId);
  if (!tree) return;
  const root = normalizeWorkspacePath(workspacePath);
  const target = normalizeWorkspacePath(filePath);
  if (!(target === root || target.startsWith(`${root}/`))) return;

  const relative = target === root ? '' : target.slice(root.length + 1);
  const parts = relative.split('/').filter(Boolean);
  if (parts.length <= 1) return;

  let changed = false;
  let current = root;
  for (let i = 0; i < parts.length - 1; i += 1) {
    current = `${current}/${parts[i]}`;
    const node = findNodeByPath(tree, current);
    if (node && node.type === 'directory' && node.isExpanded === false) {
      node.isExpanded = true;
      changed = true;
    }
  }

  if (changed) {
    setWorkspaceExpandedState(workspaceId, collectExpandedStateFromTree(tree));
  }
}

function registerWorkspacePath(path: string): void {
  fetch('/api/register-workspace', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path }),
  }).catch(() => {});
}

export function registerConfiguredWorkspaces(): void {
  for (const workspace of state.config.workspaces) {
    const path = normalizeWorkspacePath(workspace.path);
    if (path) registerWorkspacePath(path);
  }
}

// 添加工作区
export function addWorkspace(name: string, path: string): Workspace {
  const normalizedPath = normalizeWorkspacePath(path);
  const existing = state.config.workspaces.find(ws => ws.path === normalizedPath);
  if (existing) {
    state.currentWorkspace = existing.id;
    // 清掉旧缓存，确保重新扫描（避免缓存不完整时无法找到文件）
    state.fileTree.delete(existing.id);
    return existing;
  }

  const workspace: Workspace = {
    id: generateId(),
    name,
    path: normalizedPath,
    isExpanded: false
  };

  state.config.workspaces.push(workspace);
  saveConfig(state.config);

  // 添加后切换到新工作区
  state.currentWorkspace = workspace.id;

  registerWorkspacePath(normalizedPath);

  return workspace;
}

// 移除工作区
export function removeWorkspace(id: string): void {
  const index = state.config.workspaces.findIndex(ws => ws.id === id);
  if (index === -1) return;

  const removedPath = state.config.workspaces[index].path;
  state.config.workspaces.splice(index, 1);
  saveConfig(state.config);

  fetch('/api/unregister-workspace', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: removedPath }),
  }).catch(() => {});

  // 清除文件树缓存
  state.fileTree.delete(id);
  deleteFileTreeCache(id);
  removeWorkspaceTracking(id);
  removeWorkspaceExpandedState(id);

  // 如果删除的是当前工作区，切换到第一个
  if (state.currentWorkspace === id) {
    state.currentWorkspace = state.config.workspaces.length > 0
      ? state.config.workspaces[0].id
      : null;
  }
}

// 切换工作区
export function switchWorkspace(id: string): void {
  const workspace = state.config.workspaces.find(ws => ws.id === id);
  if (!workspace) return;

  state.currentWorkspace = id;
}

// 调整工作区顺序（按钮上移/下移）
export function moveWorkspaceByOffset(workspaceId: string, offset: -1 | 1): void {
  const list = state.config.workspaces;
  const from = list.findIndex((ws) => ws.id === workspaceId);
  if (from === -1) return;

  const to = from + offset;
  if (to < 0 || to >= list.length) return;

  const [moved] = list.splice(from, 1);
  list.splice(to, 0, moved);
  saveConfig(state.config);
}

// 切换工作区展开/折叠状态
export function toggleWorkspaceExpanded(id: string): void {
  const workspace = state.config.workspaces.find(ws => ws.id === id);
  if (!workspace) return;

  workspace.isExpanded = !workspace.isExpanded;
  saveConfig(state.config);
}

export function collapseAllWorkspaces(): void {
  for (const workspace of state.config.workspaces) {
    workspace.isExpanded = false;
  }
  saveConfig(state.config);
}

// 获取当前工作区
export function getCurrentWorkspace(): Workspace | null {
  if (!state.currentWorkspace) return null;
  return state.config.workspaces.find(ws => ws.id === state.currentWorkspace) || null;
}

// 扫描工作区，构建文件树
export async function scanWorkspace(workspaceId: string): Promise<FileTreeNode | null> {
  const workspace = state.config.workspaces.find(ws => ws.id === workspaceId);
  if (!workspace) return null;

  try {
    const controller = new AbortController();
    const timeoutId = globalThis.setTimeout(() => controller.abort(), 15000);

    // 调用后端 API 扫描目录
    const response = await fetch('/api/scan-workspace', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: workspace.path }),
      signal: controller.signal,
    });
    globalThis.clearTimeout(timeoutId);

    if (!response.ok) {
      console.error('扫描工作区失败:', await response.text());
      return null;
    }

    const tree: FileTreeNode = await response.json();
    warnAboutExplodedDirs(tree);

    // Keep user's directory expand/collapse preference across polling rescans.
    const previousTree = state.fileTree.get(workspaceId);
    const persistedExpandedState = getWorkspaceExpandedState(workspaceId);
    const isFirstLoad = !previousTree && (!persistedExpandedState || persistedExpandedState.size === 0);

    if (previousTree) {
      mergeDirectoryExpandedState(previousTree, tree);
    } else if (persistedExpandedState && persistedExpandedState.size > 0) {
      applyDirectoryExpandedState(tree, persistedExpandedState);
    } else {
      // 首次加载：默认全部折叠，只展开最近两个文件所在的目录
      collapseAllDirectories(tree);
      expandRecentFileDirs(tree, 2);
    }

    void isFirstLoad; // suppress unused warning

    // 结构未变（轮询的常见情况）：不替换 state.fileTree、不重写缓存，也不触发侧栏重绘
    if (previousTree && fileTreeEquals(previousTree, tree)) {
      return previousTree;
    }

    // 缓存文件树（内存 + localStorage）
    state.fileTree.set(workspaceId, tree);
    setWorkspaceExpandedState(workspaceId, collectExpandedStateFromTree(tree));
    updateWorkspaceListDiff(workspaceId, collectFilePaths(tree));
    saveFileTreeCache(workspaceId, tree);

    return tree;
  } catch (e) {
    console.error('扫描工作区失败:', e);
    return null;
  }
}

function saveFileTreeCache(workspaceId: string, tree: FileTreeNode): void {
  try {
    const all = storageGet<Record<string, FileTreeNode>>(FILE_TREE_CACHE_KEY, {});
    all[workspaceId] = tree;
    storageSet(FILE_TREE_CACHE_KEY, all);
  } catch { /* 超配额时静默忽略 */ }
}

function deleteFileTreeCache(workspaceId: string): void {
  try {
    const all = storageGet<Record<string, FileTreeNode>>(FILE_TREE_CACHE_KEY, {});
    if (!(workspaceId in all)) return;
    delete all[workspaceId];
    storageSet(FILE_TREE_CACHE_KEY, all);
  } catch { /* 超配额时静默忽略 */ }
}

function loadFileTreeCache(workspaceId: string): FileTreeNode | null {
  try {
    const all = storageGet<Record<string, FileTreeNode>>(FILE_TREE_CACHE_KEY, {});
    return all[workspaceId] ?? null;
  } catch { return null; }
}

function collectFilePaths(node: FileTreeNode | undefined): string[] {
  if (!node) return [];
  if (node.type === 'file') return [node.path];

  const paths: string[] = [];
  for (const child of node.children || []) {
    paths.push(...collectFilePaths(child));
  }
  return paths;
}

// 递归折叠所有目录（根目录除外）
function collapseAllDirectories(node: FileTreeNode): void {
  if (node.type !== 'directory') return;
  for (const child of node.children || []) {
    if (child.type === 'directory') {
      child.isExpanded = false;
      collapseAllDirectories(child);
    }
  }
}

// 收集所有文件节点，按 lastModified 降序
function collectFileNodes(node: FileTreeNode, result: FileTreeNode[] = []): FileTreeNode[] {
  if (node.type === 'file') {
    result.push(node);
  } else {
    for (const child of node.children || []) {
      collectFileNodes(child, result);
    }
  }
  return result;
}

// 展开指定文件路径到根节点的所有祖先目录
function expandAncestors(root: FileTreeNode, filePath: string): void {
  function visit(node: FileTreeNode): boolean {
    if (node.type === 'file') return node.path === filePath;
    for (const child of node.children || []) {
      if (visit(child)) {
        node.isExpanded = true;
        return true;
      }
    }
    return false;
  }
  visit(root);
}

// 首次加载：展开最近 maxCount 个文件所在的目录链
function expandRecentFileDirs(root: FileTreeNode, maxCount: number): void {
  const files = collectFileNodes(root);
  files.sort((a, b) => (b.lastModified || 0) - (a.lastModified || 0));
  const recent = files.slice(0, maxCount);
  // 记录已展开的直接父目录，避免超过 maxCount 个目录被展开
  const expandedDirs = new Set<string>();
  for (const file of recent) {
    const parentPath = file.path.substring(0, file.path.lastIndexOf('/'));
    if (!expandedDirs.has(parentPath)) {
      expandedDirs.add(parentPath);
      expandAncestors(root, file.path);
    }
  }
}

// 刷新后恢复已展开工作区的目录树。
// 先从 localStorage 缓存立即恢复（同步，不阻塞），再后台异步重新扫描刷新。
export async function hydrateExpandedWorkspaces(): Promise<string[]> {
  registerConfiguredWorkspaces();

  const hydrateAllForFocus = state.config.sidebarTab === 'focus';
  const cacheCandidates = hydrateAllForFocus
    ? state.config.workspaces
    : state.config.workspaces.filter((ws) => ws.isExpanded);

  // 从缓存同步恢复，立即可渲染
  for (const ws of cacheCandidates) {
    const cached = loadFileTreeCache(ws.id);
    if (cached) {
      const persistedExpandedState = getWorkspaceExpandedState(ws.id);
      if (persistedExpandedState && persistedExpandedState.size > 0) {
        applyDirectoryExpandedState(cached, persistedExpandedState);
      }
      state.fileTree.set(ws.id, cached);
      updateWorkspaceListDiff(ws.id, collectFilePaths(cached));
    }
  }

  // 默认选中第一个工作区
  if (!state.currentWorkspace && state.config.workspaces.length > 0) {
    state.currentWorkspace = state.config.workspaces[0].id;
  }

  // 后台异步刷新（不 await，不阻塞首屏）
  for (const ws of cacheCandidates) {
    scanWorkspace(ws.id).catch(() => {});
  }

  return []; // 缓存命中时不报失败；首次无缓存时树为空但不阻塞
}

// 定位文件所在的工作区，已展开时定位到文件
export async function revealFileInWorkspace(filePath: string): Promise<void> {
  const workspace = findBestWorkspaceForFile(filePath);
  if (!workspace) return;

  // 切换到对应工作区
  state.currentWorkspace = workspace.id;

  if (!workspace.isExpanded) return;

  // 懒加载树后再展开祖先目录
  if (!state.fileTree.has(workspace.id)) {
    await scanWorkspace(workspace.id);
  }
  expandDirectoryChain(workspace.id, workspace.path, filePath);
}

// 切换目录展开/折叠状态
export function toggleNodeExpanded(workspaceId: string, nodePath: string): void {
  const tree = state.fileTree.get(workspaceId);
  if (!tree) return;

  const node = findNodeByPath(tree, nodePath);
  if (node && node.type === 'directory') {
    const currentlyExpanded = node.isExpanded !== false;
    node.isExpanded = !currentlyExpanded;
    setWorkspaceExpandedState(workspaceId, collectExpandedStateFromTree(tree));
  }
}

// 在文件树中查找节点
function findNodeByPath(node: FileTreeNode, path: string): FileTreeNode | null {
  if (node.path === path) return node;

  if (node.children) {
    for (const child of node.children) {
      const found = findNodeByPath(child, path);
      if (found) return found;
    }
  }

  return null;
}
