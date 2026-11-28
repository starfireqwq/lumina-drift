import React from 'react';
import { AlertTriangle, Save } from 'lucide-react';
import { AtelierModal, modalButton } from './AtelierModal';
import { useI18n } from '../context/I18nContext';

interface UnsavedCloseModalProps {
  isOpen: boolean;
  canvasTitles: string[];
  saving: boolean;
  onSaveAndClose: () => void;
  onDiscardAndClose: () => void;
  onCancel: () => void;
}

export const UnsavedCloseModal: React.FC<UnsavedCloseModalProps> = ({
  isOpen,
  canvasTitles,
  saving,
  onSaveAndClose,
  onDiscardAndClose,
  onCancel,
}) => {
  const { t } = useI18n();
  if (!isOpen) return null;

  return (
    <AtelierModal
      title={t.settings.unsavedCloseTitle}
      icon={<AlertTriangle className="h-4 w-4 text-amber-400" />}
      width="md"
      onClose={() => {
        if (!saving) onCancel();
      }}
      footer={
        <>
          <button
            type="button"
            data-testid="unsaved-close-cancel"
            disabled={saving}
            onClick={onCancel}
            className={modalButton.secondary}
          >
            {t.settings.unsavedCloseCancel}
          </button>
          <button
            type="button"
            data-testid="unsaved-close-discard"
            disabled={saving}
            onClick={onDiscardAndClose}
            className={modalButton.danger}
          >
            {t.settings.unsavedCloseDiscard}
          </button>
          <button
            type="button"
            data-testid="unsaved-close-save"
            disabled={saving}
            onClick={onSaveAndClose}
            className={modalButton.primary}
          >
            <Save className="h-3.5 w-3.5" />
            {saving ? t.settings.unsavedCloseSaving : t.settings.unsavedCloseSave}
          </button>
        </>
      }
    >
      <div className="space-y-3 text-neutral-200">
        <p className="leading-relaxed text-neutral-300">{t.settings.unsavedCloseDesc}</p>
        {canvasTitles.length > 0 && (
          <ul className="max-h-36 space-y-1 overflow-y-auto rounded-lg border border-neutral-800 bg-neutral-950/60 px-3 py-2 text-[11px] text-amber-200">
            {canvasTitles.map((title, idx) => (
              <li key={`${title}_${idx}`} className="truncate">
                • {title}
              </li>
            ))}
          </ul>
        )}
      </div>
    </AtelierModal>
  );
};
