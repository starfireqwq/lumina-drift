/**
 * Independent Color Channel Split & Merge Modal (M6.3)
 *
 * - Split Tab: extracts RGB / RGBA / CMYK / Luminance+Alpha of the active layer into grayscale layers.
 * - Merge Tab: combines 3-4 selected raster layers back into a new color RGBA layer.
 */

import React, { useState } from 'react';
import { Layers } from 'lucide-react';
import type { ChannelSplitMode, LayerModel } from '@atelier/shared';
import { AtelierModal, modalButton } from './AtelierModal';
import { useI18n } from '../context/I18nContext';
import type { PixelTaskOptions } from '../engine/pixelJobs';
import { usePixelTask } from '../hooks/usePixelTask';
import { PixelTaskNote, pixelTaskLabel } from './PixelTaskNote';

interface ChannelSplitMergeModalProps {
  activeLayerName: string;
  rasterLayers: readonly LayerModel[];
  onSplit: (mode: ChannelSplitMode, options: PixelTaskOptions) => Promise<void>;
  onMerge: (
    mode: 'rgba' | 'cmyk',
    sources: {
      r?: string;
      g?: string;
      b?: string;
      a?: string;
      c?: string;
      m?: string;
      y?: string;
      k?: string;
    },
    options: PixelTaskOptions,
  ) => Promise<void>;
  onClose: () => void;
}

export const ChannelSplitMergeModal: React.FC<ChannelSplitMergeModalProps> = ({
  activeLayerName,
  rasterLayers,
  onSplit,
  onMerge,
  onClose,
}) => {
  const { t } = useI18n();
  const m6 = t.toolsM6;

  const [tab, setTab] = useState<'split' | 'merge'>('split');
  const [splitMode, setSplitMode] = useState<ChannelSplitMode>('rgb');
  const [mergeMode, setMergeMode] = useState<'rgba' | 'cmyk'>('rgba');
  const firstId = rasterLayers[0]?.id ?? '';
  const [chR, setChR] = useState(firstId);
  const [chG, setChG] = useState(rasterLayers[1]?.id ?? firstId);
  const [chB, setChB] = useState(rasterLayers[2]?.id ?? firstId);
  const [chA, setChA] = useState('');
  const [chC, setChC] = useState(firstId);
  const [chM, setChM] = useState(rasterLayers[1]?.id ?? firstId);
  const [chY, setChY] = useState(rasterLayers[2]?.id ?? firstId);
  const [chK, setChK] = useState(rasterLayers[3]?.id ?? '');
  const task = usePixelTask();

  const handleConfirm = async () => {
    const done = await task.run((options) => (tab === 'split'
      ? onSplit(splitMode, options)
      : onMerge(
          mergeMode,
          mergeMode === 'rgba'
            ? { r: chR, g: chG, b: chB, a: chA || undefined }
            : { c: chC, m: chM, y: chY, k: chK || undefined },
          options,
        )));
    if (done) onClose();
  };

  const renderSelect = (label: string, testId: string, value: string, onChange: (v: string) => void, allowEmpty = false) => (
    <label className="flex items-center justify-between gap-2 text-xs text-neutral-200">
      <span className="w-24 shrink-0 font-medium">{label}</span>
      <select
        data-testid={testId}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="flex-1 rounded-md border border-neutral-700 bg-neutral-900 px-2 py-1 text-xs text-neutral-100"
      >
        {allowEmpty && <option value="">{m6.channelNone}</option>}
        {rasterLayers.map((l) => (
          <option key={l.id} value={l.id}>
            {l.name}
          </option>
        ))}
      </select>
    </label>
  );

  return (
    <AtelierModal
      title={`${m6.channelOpsTitle} — ${activeLayerName}`}
      subtitle={m6.channelOpsSubtitle}
      icon={<Layers />}
      width="md"
      onClose={onClose}
      footer={
        <>
          <button type="button" onClick={() => (task.busy ? task.cancel() : onClose())} className={modalButton.secondary}>
            {t.common.cancel}
          </button>
          <button
            type="button"
            data-testid="channel-ops-confirm-btn"
            disabled={task.busy || (tab === 'merge' && rasterLayers.length === 0)}
            onClick={() => void handleConfirm()}
            className={modalButton.primary}
          >
            {pixelTaskLabel(task, m6.processing) ?? (tab === 'split' ? m6.splitNow : m6.mergeNow)}
          </button>
        </>
      }
    >
      <div data-testid="channel-ops-modal" className="space-y-3">
        <PixelTaskNote task={task} />
        <div className="grid grid-cols-2 gap-1 rounded-lg bg-neutral-900 p-1">
          <button
            type="button"
            data-testid="channel-tab-split"
            onClick={() => setTab('split')}
            className={`rounded-md py-1.5 text-xs font-medium transition-colors ${
              tab === 'split' ? 'bg-indigo-600 text-white' : 'text-neutral-400 hover:text-neutral-200'
            }`}
          >
            {m6.splitTab}
          </button>
          <button
            type="button"
            data-testid="channel-tab-merge"
            onClick={() => setTab('merge')}
            className={`rounded-md py-1.5 text-xs font-medium transition-colors ${
              tab === 'merge' ? 'bg-indigo-600 text-white' : 'text-neutral-400 hover:text-neutral-200'
            }`}
          >
            {m6.mergeTab}
          </button>
        </div>

        {tab === 'split' ? (
          <div className="space-y-2">
            <div className="grid grid-cols-2 gap-2">
              {([
                ['rgb', m6.modeRgb],
                ['rgba', m6.modeRgba],
                ['cmyk', m6.modeCmyk],
                ['lumaAlpha', m6.modeLumaAlpha],
              ] as Array<[ChannelSplitMode, string]>).map(([modeId, label]) => (
                <button
                  key={modeId}
                  type="button"
                  data-testid={`channel-split-mode-${modeId}`}
                  onClick={() => setSplitMode(modeId)}
                  className={`rounded-lg border px-3 py-2 text-left text-xs transition-colors ${
                    splitMode === modeId
                      ? 'border-indigo-400 bg-indigo-600/25 text-white'
                      : 'border-neutral-800 bg-neutral-900/60 text-neutral-300 hover:bg-neutral-800'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <p className="text-[11px] text-neutral-400">{m6.splitHint}</p>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                data-testid="channel-merge-mode-rgba"
                onClick={() => setMergeMode('rgba')}
                className={`rounded-md border px-2 py-1 text-xs ${
                  mergeMode === 'rgba' ? 'border-indigo-400 bg-indigo-600/25 text-white' : 'border-neutral-800 bg-neutral-900 text-neutral-300'
                }`}
              >
                RGBA
              </button>
              <button
                type="button"
                data-testid="channel-merge-mode-cmyk"
                onClick={() => setMergeMode('cmyk')}
                className={`rounded-md border px-2 py-1 text-xs ${
                  mergeMode === 'cmyk' ? 'border-indigo-400 bg-indigo-600/25 text-white' : 'border-neutral-800 bg-neutral-900 text-neutral-300'
                }`}
              >
                CMYK
              </button>
            </div>
            <div className="space-y-2 rounded-lg border border-neutral-800 bg-neutral-900/50 p-3">
              {mergeMode === 'rgba' ? (
                <>
                  {renderSelect('R (Red)', 'channel-src-r', chR, setChR)}
                  {renderSelect('G (Green)', 'channel-src-g', chG, setChG)}
                  {renderSelect('B (Blue)', 'channel-src-b', chB, setChB)}
                  {renderSelect('A (Alpha)', 'channel-src-a', chA, setChA, true)}
                </>
              ) : (
                <>
                  {renderSelect('C (Cyan)', 'channel-src-c', chC, setChC)}
                  {renderSelect('M (Magenta)', 'channel-src-m', chM, setChM)}
                  {renderSelect('Y (Yellow)', 'channel-src-y', chY, setChY)}
                  {renderSelect('K (Black)', 'channel-src-k', chK, setChK, true)}
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </AtelierModal>
  );
};
