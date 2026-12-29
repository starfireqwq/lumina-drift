export type ToolDockSyncAction =
  | { kind: 'none' }
  | { kind: 'set-open'; open: boolean }
  | { kind: 'set-dock'; visible: boolean };

/**
 * Resolves bidirectional synchronization between a dock layout visibility flag
 * (controlled by the Window menu, Settings checkboxes, and workspace presets)
 * and a tool window's local open state (controlled by toolbar buttons, shortcuts,
 * and window close buttons).
 */
export function resolveToolDockSync(params: {
  initialized: boolean;
  prevDockVisible: boolean;
  dockVisible: boolean;
  prevOpen: boolean;
  open: boolean;
}): ToolDockSyncAction {
  const { initialized, prevDockVisible, dockVisible, prevOpen, open } = params;
  if (dockVisible === open) return { kind: 'none' };
  if (!initialized) {
    return dockVisible ? { kind: 'set-open', open: true } : { kind: 'set-dock', visible: true };
  }
  if (dockVisible !== prevDockVisible) return { kind: 'set-open', open: dockVisible };
  if (open !== prevOpen) return { kind: 'set-dock', visible: open };
  return { kind: 'none' };
}
