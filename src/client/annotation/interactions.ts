export interface AnnotationInteractionDeps {
  handleSelectionForAnnotation: (filePath: string | null) => void;
}

export function setupAnnotationInteractions(deps: AnnotationInteractionDeps): void {
  // 添加批注文本选中监听
  document.addEventListener('mouseup', () => {
    setTimeout(() => {
      const filePath = document.getElementById('content')?.getAttribute('data-current-file') || null;
      deps.handleSelectionForAnnotation(filePath);
    }, 0);
  });
}
