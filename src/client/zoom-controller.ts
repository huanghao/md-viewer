import { storageSet, storageGetNumber } from './utils/storage';
import { toolbarStore } from './toolbar/store';
import { clampZoom, zoomStep, parseZoomInput, MD_ZOOM_MIN, MD_ZOOM_MAX } from './zoom';

let currentFontScale = 1.0;

export function initZoom(): void {
  currentFontScale = storageGetNumber('fontScale', 1);
  applyFontScale();
}

export function applyFontScale(): void {
  document.documentElement.style.setProperty('--font-scale', currentFontScale.toString());
  storageSet('fontScale', currentFontScale);
  updateZoomDisplay();
}

export function zoomIn(): void {
  currentFontScale = clampZoom(zoomStep(currentFontScale, +1), MD_ZOOM_MIN, MD_ZOOM_MAX);
  applyFontScale();
}

export function zoomOut(): void {
  currentFontScale = clampZoom(zoomStep(currentFontScale, -1), MD_ZOOM_MIN, MD_ZOOM_MAX);
  applyFontScale();
}

/** Apply a zoom value typed into the input field. raw is the string from the input. */
export function setZoomFromInput(raw: string): void {
  const scale = parseZoomInput(raw);
  if (scale === null) return;
  currentFontScale = clampZoom(scale, MD_ZOOM_MIN, MD_ZOOM_MAX);
  applyFontScale();
}

export function updateZoomDisplay(force = false): void {
  // 强制刷新时先让正在编辑的缩放输入框失焦（失焦会提交草稿），再显示当前值
  const active = document.activeElement as HTMLElement | null;
  if (force && active?.id === 'fontScaleInput') active.blur();
  toolbarStore.setZoomText(`${Math.round(currentFontScale * 100)}%`);
}
