import React, { useMemo, useState } from 'react';
import { Copy, Loader2, RotateCcw } from 'lucide-react';
import { AtelierModal, modalButton } from './AtelierModal';
import { useI18n } from '../context/I18nContext';

export interface RecoveredCanvas {
  id: string;
  title: string;
  /** When its last edit was stored */
  updatedAt: number;
  thumbnail?: string;
}

interface Props {
  canvases: RecoveredCanvas[];
  onOpen: (canvasId: string) => void;
  /** Resolves once the copy is stored */
  onDuplicate: (canvas: RecoveredCanvas) => Promise<void>;
  onClose: () => void;
}

/** Shown on the first start after the app went away without closing */
export const CrashRecoveryModal: React.FC<Props> = ({ canvases, onOpen, onDuplicate, onClose }) => {
  const { t, language } = useI18n();
  const tr = t.crashRecovery;
  const [copying, setCopying] = useState<string | null>(null);
  const [copied, setCopied] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState('');
  const fmt = useMemo(() => new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'medium' }), [language]);

  const duplicate = async (canvas: RecoveredCanvas) => {
    setCopying(canvas.id);
    setError('');
    try {
      await onDuplicate(canvas);
      setCopied((prev) => new Set(prev).add(canvas.id));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setCopying(null);
    }
  };

  return (
    <AtelierModal
      title={tr.title}
      subtitle={tr.subtitle}
      icon={<RotateCcw className="h-4 w-4" />}
      onClose={onClose}
      width="md"
      footer={
        <button type="button" data-testid="crash-recovery-close" className={modalButton.secondary} onClick={onClose}>
          {t.common.close}
        </button>
      }
    >
      <div className="space-y-2" data-testid="crash-recovery-modal">
        {error && <p className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-[11px] text-rose-200">{error}</p>}
        <ul className="space-y-2">
          {canvases.map((c) => (
            <li
              key={c.id}
              data-testid="crash-recovery-row"
              className="flex flex-wrap items-center gap-3 rounded-lg border border-neutral-800 bg-neutral-900/60 px-3 py-2"
            >
              {c.thumbnail && (
                <img src={c.thumbnail} alt="" className="h-12 w-12 shrink-0 rounded border border-neutral-800 bg-white object-contain" />
              )}
              <div className="min-w-[9rem] flex-1">
                <div className="truncate text-xs font-semibold text-neutral-100" title={c.title}>{c.title}</div>
                <div className="text-[11px] text-neutral-400" data-testid="crash-recovery-time">
                  {tr.restoredUpTo.replace('{time}', fmt.format(new Date(c.updatedAt)))}
                </div>
              </div>
              <div className="ml-auto flex shrink-0 gap-2">
                <button
                  type="button"
                  data-testid="crash-recovery-copy"
                  disabled={copying !== null || copied.has(c.id)}
                  onClick={() => void duplicate(c)}
                  className={`${modalButton.secondary} inline-flex items-center gap-1.5 whitespace-nowrap`}
                >
                  {copying === c.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Copy className="h-3.5 w-3.5" />}
                  {copied.has(c.id) ? tr.copied : tr.saveCopy}
                </button>
                <button
                  type="button"
                  data-testid="crash-recovery-open"
                  disabled={copying !== null}
                  onClick={() => onOpen(c.id)}
                  className={`${modalButton.primary} whitespace-nowrap`}
                >
                  {tr.open}
                </button>
              </div>
            </li>
          ))}
        </ul>
      </div>
    </AtelierModal>
  );
};
