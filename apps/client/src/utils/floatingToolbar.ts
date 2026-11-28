export type FloatingToolbarPosition = { x: number; y: number };

function clampToolbarAxis(position: number, toolbarSize: number, containerSize: number, margin: number): number {
  const freeSpace = Math.max(0, containerSize - toolbarSize);
  const inset = Math.min(margin, freeSpace / 2);
  return Math.min(freeSpace - inset, Math.max(inset, position));
}

export function clampFloatingToolbarPosition(
  x: number,
  y: number,
  toolbarW: number,
  toolbarH: number,
  containerW: number,
  containerH: number,
  margin = 8,
): FloatingToolbarPosition {
  return {
    x: clampToolbarAxis(x, toolbarW, containerW, margin),
    y: clampToolbarAxis(y, toolbarH, containerH, margin),
  };
}
