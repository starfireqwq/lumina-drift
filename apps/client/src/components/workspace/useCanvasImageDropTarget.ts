import { useEffect, useState } from 'react';

interface CanvasImageDropTargetDeps {
  eventTarget: Window;
}

export function useCanvasImageDropTarget({ eventTarget }: CanvasImageDropTargetDeps) {

  // Canvas drop target; a file dropped anywhere else must not make the browser open it (and leave the canvas)
  const [imageDragOver, setImageDragOver] = useState(false);
  useEffect(() => {
    const guard = (e: DragEvent) => {
      if (e.defaultPrevented || !Array.from(e.dataTransfer?.types ?? []).includes('Files')) return;
      if ((e.target as Element | null)?.closest?.('input[type="file"]')) return;
      e.preventDefault();
    };
    const hide = () => setImageDragOver(false);
    eventTarget.addEventListener('dragover', guard);
    eventTarget.addEventListener('drop', guard);
    eventTarget.addEventListener('drop', hide, true);
    eventTarget.addEventListener('dragend', hide);
    return () => {
      eventTarget.removeEventListener('dragover', guard);
      eventTarget.removeEventListener('drop', guard);
      eventTarget.removeEventListener('drop', hide, true);
      eventTarget.removeEventListener('dragend', hide);
    };
  }, [eventTarget]);

  return { imageDragOver, setImageDragOver };
}
