import { scheduleWorkspacePolling } from './workspace-polling';
import type { FileData } from './types';
import { state, saveState, addOrUpdateFile } from './state';
import { renderSidebar, requestSidebarRender } from './ui/sidebar';
import { diffBannerStore } from './diff-banner/store';
import { renderContent, flashContentUpdated, isHtmlPath } from './content-renderer';
import { updateToc } from './toc-manager';
import { updateZoomDisplay } from './zoom-controller';
import { loadFile } from './api/files';
import { revealFileInWorkspace } from './workspace';
import { scanWorkspace } from './workspace';
import { showSuccess } from './ui/toast';
import {
  setAnnotations,
  getAnnotationCurrentFilePath,
  applyAnnotations,
  renderAnnotationList,
} from './annotation';
import { getDiffViewActive, rebindDiffViewToCurrentFile, setDiffViewActive } from './diff-view';
import { restoreFileContents } from './diff-baseline';
import { deleteSnapshot } from './api/snapshots';
import { clearDiffMarkers } from './ui/doc-scrollbar';
import { toolbarStore } from './toolbar/store';

// ── Annotation sync ─────────────────────────────────────────────────────────
export function syncAnnotationsForCurrentFile(force = false): void {
  // HTML 文件现在走 Shadow DOM 挂载，同样支持批注，不再排除
  // （历史上 HTML 只能进 iframe、批注系统够不到，这里曾经硬排除过）。
  const nextPath = state.currentFile ?? null;
  const currentAnnotationFilePath = getAnnotationCurrentFilePath();
  if (force || nextPath !== currentAnnotationFilePath) {
    setAnnotations(nextPath);
  }
  applyAnnotations();
  renderAnnotationList(nextPath);
}

// ── File loaded ─────────────────────────────────────────────────────────────
export async function onFileLoaded(data: FileData, focus = false): Promise<void> {
  const previousFile = state.currentFile;
  const preserveDiff = getDiffViewActive() && previousFile !== data.path;
  addOrUpdateFile(data, focus);

  const file = state.sessionFiles.get(data.path);
  if (file && !isHtmlPath(data.path)) {
    await restoreFileContents(file, data, true);
    saveState();
  }

  if (focus && (state.config.sidebarTab === 'focus' || state.config.sidebarTab === 'full')) {
    await revealFileInWorkspace(data.path);
  }
  renderContent();
  syncAnnotationsForCurrentFile(focus && previousFile !== data.path);
  if (preserveDiff && !isHtmlPath(data.path) && !/\.json$/i.test(data.path)) {
    await rebindDiffViewToCurrentFile();
  }
  if (focus) {
    updateToc(data.path);
    updateZoomDisplay(true);
  }
}

// ── Scroll ──────────────────────────────────────────────────────────────────
export function scrollContentToTop(): void {
  const container = document.getElementById('content');
  if (!container) return;
  container.scrollTo({ top: 0, behavior: 'auto' });
}

// ── Render all ──────────────────────────────────────────────────────────────
export function renderAll(): void {
  requestSidebarRender();
  renderContent();
  syncAnnotationsForCurrentFile(false);
}

// ── Toolbar buttons ─────────────────────────────────────────────────────────
export async function updateToolbarButtons(): Promise<void> {
  if (!state.currentFile) {
    toolbarStore.setDiff({ visible: false });
    toolbarStore.setRefreshVisible(false);
    return;
  }

  const file = state.sessionFiles.get(state.currentFile);
  if (!file) return;

  if (file.isMissing) {
    toolbarStore.setDiff({ visible: false });
    toolbarStore.setRefreshVisible(false);
    return;
  }

  const isDirty = file.pendingContent !== undefined || file.lastModified > file.displayedModified;
  toolbarStore.setDiff({ visible: isDirty && !file.isRemote });
  toolbarStore.setRefreshVisible(isDirty);
}

// ── File refresh ─────────────────────────────────────────────────────────────
const fileRefreshSeq = new Map<string, number>();

async function syncFileFromDisk(path: string, options: { silent?: boolean; highlight?: boolean } = {}): Promise<boolean> {
  const file = state.sessionFiles.get(path);
  if (!file || file.isMissing) return false;

  const nextSeq = (fileRefreshSeq.get(path) || 0) + 1;
  fileRefreshSeq.set(path, nextSeq);

  const data = await loadFile(path, options.silent !== false);
  if (!data) return false;
  if (fileRefreshSeq.get(path) !== nextSeq) return false;

  const targetFile = state.sessionFiles.get(path) || state.sessionFiles.get(data.path);
  if (!targetFile) return false;

  targetFile.content = data.content;
  targetFile.pendingContent = undefined;
  if (data.lastModified >= (targetFile.lastModified || 0)) {
    targetFile.lastModified = data.lastModified;
  }
  targetFile.displayedModified = data.lastModified;
  targetFile.isMissing = false;
  saveState();
  if (!targetFile.isRemote) void deleteSnapshot(targetFile.path).catch(() => {});

  if (state.currentFile === path || state.currentFile === data.path) {
    if (getDiffViewActive()) {
      setDiffViewActive(false);
      toolbarStore.setDiff({ active: false });
      diffBannerStore.hide();
      document.getElementById('content')?.classList.remove('diff-active');
      clearDiffMarkers();
    }
    renderContent();
    if (state.currentFile) updateToc(state.currentFile);
    requestAnimationFrame(() => {
      syncAnnotationsForCurrentFile(false);
      if (options.highlight) flashContentUpdated();
    });
  }

  await updateToolbarButtons();
  return true;
}

export async function refreshFile(path: string): Promise<void> {
  const updated = await syncFileFromDisk(path, { silent: false, highlight: true });
  if (updated && state.currentFile === path) {
    showSuccess('文件已刷新');
  }
}

export async function handleRefreshButtonClick(): Promise<void> {
  if (!state.currentFile) return;
  await refreshFile(state.currentFile);
}

// ── Workspace polling ────────────────────────────────────────────────────────
let workspacePollingStarted = false;

export function startWorkspacePolling(): void {
  if (workspacePollingStarted) return;
  workspacePollingStarted = true;

  scheduleWorkspacePolling(async () => {
    if (state.config.sidebarTab === 'list') return;
    const toScan = state.config.sidebarTab === 'focus'
      ? state.config.workspaces
      : state.config.workspaces.filter((ws) => ws.isExpanded);

    // 并发读取工作区树，由 daemon 优先提供缓存。
    await Promise.allSettled(toScan.map((workspace) => scanWorkspace(workspace.id)));
  });
}
