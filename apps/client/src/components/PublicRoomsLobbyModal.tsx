import { useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { PublicRoomsLobby, type PublicRoomsLobbyProps } from './PublicRoomsLobby';

interface Props extends PublicRoomsLobbyProps {
  isOpen: boolean;
  onClose: () => void;
}

export function PublicRoomsLobbyModal({ isOpen, onClose, ...props }: Props) {
  const { t } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = dialog.current;
    if (!isOpen || !node) return;
    if (typeof node.showModal === 'function') node.showModal();
    else node.setAttribute('open', '');
    return () => {
      if (typeof node.close === 'function') node.close();
      else node.removeAttribute('open');
    };
  }, [isOpen]);

  if (!isOpen) return null;
  return (
    <dialog ref={dialog} role="dialog" aria-modal="true" data-public-lobby-modal=""
      aria-label={t.publicLobby.title}
      className="fixed inset-0 z-[80] m-0 h-dvh max-h-none w-full max-w-none bg-black/70 p-3 text-neutral-100 backdrop:bg-transparent open:flex open:items-center open:justify-center"
      onKeyDown={e => {
        if (e.key !== 'Escape' || e.nativeEvent.isComposing) return;
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }}
      onCancel={e => { e.preventDefault(); onClose(); }}
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="flex max-h-[90dvh] min-w-0 w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-neutral-700 bg-neutral-900 shadow-2xl">
        <header className="flex shrink-0 items-center justify-between gap-2 border-b border-neutral-700 px-4 py-2">
          <h2 className="min-w-0 font-semibold [overflow-wrap:anywhere]">{t.publicLobby.title}</h2>
          <button type="button" aria-label={t.common.close} className="shrink-0 rounded-lg p-2 hover:bg-neutral-700" onClick={onClose}>
            <X size={20} />
          </button>
        </header>
        <div className="min-h-0 overflow-y-auto overscroll-contain">
          <PublicRoomsLobby {...props} compact />
        </div>
      </div>
    </dialog>
  );
}
