import React, { useLayoutEffect, useState, useSyncExternalStore } from 'react';
import { AlertTriangle, HelpCircle, Info } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { AtelierModal, modalButton } from './AtelierModal';
import { atelierAlert, getActiveAtelierDialog, resolveActiveAtelierDialog, subscribeAtelierDialog, type AtelierDialogAnswer } from './atelierDialogStore';
import { OverlayPresence } from './OverlayPresence';
import { PanelWindowPortal } from './workspace/PanelWindowPortal';

export function AtelierDialogHost() {
  const { t } = useI18n();
  const active = useSyncExternalStore(subscribeAtelierDialog, getActiveAtelierDialog, getActiveAtelierDialog);
  const [rendered, setRendered] = useState(active);
  useLayoutEffect(() => {
    const showNativeDownloadError = (event: Event) => {
      const detail = (event as CustomEvent<string | { code?: string; message?: string }>).detail;
      const message = typeof detail === 'string' ? detail : detail?.message;
      const blocked = typeof detail === 'object' && detail?.code === 'LOOPBACK_BLOCKED';
      if (blocked || /Failed to fetch/i.test(message ?? '')) {
        void atelierAlert(t.dialog.androidLocalSaveFailed, { tone: 'danger', targetWindow: null });
      } else if (typeof message === 'string') {
        void atelierAlert(message, { tone: 'danger', targetWindow: null });
      }
    };
    window.addEventListener('lumina-native-download-error', showNativeDownloadError);
    return () => window.removeEventListener('lumina-native-download-error', showNativeDownloadError);
  }, [t.dialog.androidLocalSaveFailed]);
  useLayoutEffect(() => {
    if (!rendered && active) setRendered(active);
  }, [active, rendered]);

  if (!rendered) return null;

  const isOpen = active === rendered;
  const isConfirm = rendered.kind === 'confirm';
  const isDanger = rendered.tone === 'danger';
  const Icon = isDanger ? AlertTriangle : isConfirm ? HelpCircle : Info;
  const title = rendered.title ?? (isDanger ? t.dialog.dangerTitle : isConfirm ? t.dialog.confirmTitle : t.dialog.alertTitle);
  const settle = (accepted: AtelierDialogAnswer) => {
    if (getActiveAtelierDialog() === rendered) resolveActiveAtelierDialog(accepted);
  };

  return (
    <PanelWindowPortal key={rendered.id} win={rendered.targetWindow}>
      <OverlayPresence open={isOpen} kind="dialog" onExitComplete={() => setRendered(null)}>
        <AtelierModal
          width="sm"
          tone={rendered.tone}
          dialogKind={rendered.kind}
          title={title}
          icon={<Icon className="h-4 w-4" />}
          onClose={() => settle(false)}
          onSubmit={(e) => { e.preventDefault(); settle(true); }}
          footer={<>
            {isConfirm && (
              <button type="button" className={modalButton.secondary} data-atelier-dialog-cancel="" onClick={() => settle(false)}>
                {rendered.cancelLabel ?? t.dialog.cancel}
              </button>
            )}
            {rendered.otherLabel && (
              <button type="button" className={modalButton.primary} data-atelier-dialog-other="" onClick={() => settle('other')}>
                {rendered.otherLabel}
              </button>
            )}
            <button type="submit" className={isDanger ? modalButton.danger : modalButton.primary} data-atelier-dialog-confirm="" autoFocus>
              {rendered.confirmLabel ?? (isConfirm ? t.dialog.confirm : t.dialog.ok)}
            </button>
          </>}
        >
          <p className="whitespace-pre-line break-words leading-relaxed text-neutral-200">{rendered.message}</p>
        </AtelierModal>
      </OverlayPresence>
    </PanelWindowPortal>
  );
}
