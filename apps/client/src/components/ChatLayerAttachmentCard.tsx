import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import { Download, ImagePlus, Layers } from 'lucide-react';
import { dataUrlByteLength, type ChatLayerAttachment } from '@atelier/shared';
import { useI18n } from '../context/I18nContext';
import { AtelierModal, modalButton } from './AtelierModal';

const CHECKER: React.CSSProperties = {
  backgroundColor: '#f4f4f5',
  backgroundImage:
    'linear-gradient(45deg,#d4d4d8 25%,transparent 25%),linear-gradient(-45deg,#d4d4d8 25%,transparent 25%),linear-gradient(45deg,transparent 75%,#d4d4d8 75%),linear-gradient(-45deg,transparent 75%,#d4d4d8 75%)',
  backgroundSize: '12px 12px',
  backgroundPosition: '0 0,0 6px,6px -6px,-6px 0',
};

export function formatAttachmentBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 102.4) / 10} KB`;
  return `${Math.round(bytes / (1024 * 102.4)) / 10} MB`;
}

/** A file name without characters Windows / macOS refuse */
export function attachmentFileName(name: string): string {
  const base = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim().slice(0, 60) || 'layer';
  return `${base}.png`;
}

/** Re-encodes the shared picture (WebP or PNG) as a PNG file */
export async function attachmentToPngFile(attachment: ChatLayerAttachment): Promise<File> {
  const img = new Image();
  img.decoding = 'async';
  img.src = attachment.imageDataUrl;
  await img.decode();
  const canvas = document.createElement('canvas');
  canvas.width = img.naturalWidth || attachment.width;
  canvas.height = img.naturalHeight || attachment.height;
  canvas.getContext('2d')!.drawImage(img, 0, 0);
  const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('png encode failed'))), 'image/png'));
  return new File([blob], attachmentFileName(attachment.layerName), { type: 'image/png' });
}

interface Props {
  attachment: ChatLayerAttachment;
  /** Shown when the viewer may add layers to this canvas */
  onImportAsLayer?: (file: File) => void;
}

export const ChatLayerAttachmentCard: React.FC<Props> = ({ attachment, onImportAsLayer }) => {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const size = formatAttachmentBytes(dataUrlByteLength(attachment.imageDataUrl));
  const dims = t.roomPlus.sizeLabel.replace('{w}', String(attachment.width)).replace('{h}', String(attachment.height));
  const alt = t.roomPlus.attachmentAlt.replace('{name}', attachment.layerName);

  const download = async () => {
    setBusy(true);
    try {
      const file = await attachmentToPngFile(attachment);
      const url = URL.createObjectURL(file);
      const a = document.createElement('a');
      a.href = url;
      a.download = file.name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } finally {
      setBusy(false);
    }
  };

  const importLayer = async () => {
    if (!onImportAsLayer) return;
    setBusy(true);
    try {
      onImportAsLayer(await attachmentToPngFile(attachment));
      setOpen(false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <button
        type="button"
        data-testid="chat-attachment-card"
        onClick={() => setOpen(true)}
        title={t.roomPlus.viewFull}
        className="group mt-1 flex w-[200px] max-w-full flex-col overflow-hidden rounded-xl border border-neutral-700/80 bg-neutral-900 text-left shadow-md transition hover:border-indigo-400/70 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400"
      >
        <span className="flex h-[132px] w-full items-center justify-center" style={CHECKER}>
          <img
            data-testid="chat-attachment-thumb"
            src={attachment.imageDataUrl}
            alt={alt}
            className="max-h-full max-w-full object-contain transition group-hover:scale-[1.02]"
            draggable={false}
          />
        </span>
        <span className="flex min-w-0 items-center gap-1.5 px-2.5 py-1.5">
          <Layers className="h-3 w-3 shrink-0 text-indigo-300" />
          <span className="min-w-0 flex-1 truncate text-[11px] font-semibold text-neutral-100">{attachment.layerName}</span>
        </span>
        <span className="px-2.5 pb-1.5 font-mono text-[9px] text-neutral-400">{dims} · {size}</span>
      </button>
      {open && createPortal(
        <AtelierModal
          title={attachment.layerName}
          icon={<Layers className="h-4 w-4 text-indigo-300" />}
          subtitle={`${dims} · ${size}`}
          onClose={() => setOpen(false)}
          width="xl"
          footer={(
            <>
              <button type="button" className={modalButton.secondary} onClick={() => setOpen(false)}>{t.roomPlus.closeViewer}</button>
              <button type="button" data-testid="chat-attachment-download" className={modalButton.secondary} disabled={busy} onClick={() => void download()}>
                <span className="inline-flex items-center gap-1.5"><Download className="h-3.5 w-3.5" />{t.roomPlus.download}</span>
              </button>
              {onImportAsLayer && (
                <button type="button" data-testid="chat-attachment-import" className={modalButton.primary} disabled={busy} onClick={() => void importLayer()}>
                  <ImagePlus className="h-3.5 w-3.5" />{t.roomPlus.importAsLayer}
                </button>
              )}
            </>
          )}
        >
          <div data-testid="chat-attachment-viewer" className="flex max-h-[65vh] items-center justify-center overflow-auto rounded-lg" style={CHECKER}>
            <img src={attachment.imageDataUrl} alt={alt} className="max-h-[65vh] max-w-full object-contain" draggable={false} />
          </div>
        </AtelierModal>,
        document.body,
      )}
    </>
  );
};
