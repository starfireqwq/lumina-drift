import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { PanelWindowContext } from './panelPopout';

/**
 * v1.6.0 round 4 — shows a dialog in the panel window it was opened from (e.g. the layers panel in its
 * own window), or in the app when `win` is null. If that window is closed or docked back while the
 * dialog is open, the dialog moves to the app instead of disappearing with it.
 */
export const PanelWindowPortal: React.FC<{ win: (Window & typeof globalThis) | null; children: React.ReactNode }> = ({ win, children }) => {
  const [gone, setGone] = useState(false);
  useEffect(() => {
    setGone(false);
    if (!win) return;
    const leave = () => setGone(true);
    win.addEventListener('pagehide', leave);
    const poll = window.setInterval(() => { if (win.closed) leave(); }, 500);
    return () => {
      window.clearInterval(poll);
      try { win.removeEventListener('pagehide', leave); } catch { /* window already gone */ }
    };
  }, [win]);
  if (!win || gone || win.closed) return <>{children}</>;
  return createPortal(
    <PanelWindowContext.Provider value={win}>
      <div data-panel-window-dialog="">{children}</div>
    </PanelWindowContext.Provider>,
    win.document.body,
  );
};
