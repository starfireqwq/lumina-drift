import React, { useRef, useState } from 'react';
import {
  DEFAULT_SUBTITLE_STYLE,
  LayerModel,
  MAX_SUBTITLE_FRAME,
  type StoryboardDocument,
  type SubtitleCue,
  type SubtitleTrackMeta,
  applySubtitlesToStoryboard,
  buildSubtitlesFromStoryboard,
  formatSrt,
  formatVtt,
  normalizeSubtitleMeta,
  parseSubtitleContent,
  shiftSubtitleCues,
} from '@atelier/shared';
import {
  Clapperboard,
  Download,
  Plus,
  Subtitles,
  Trash2,
  Upload,
} from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { ToolWindow } from './workspace/ToolWindow';

export interface SubtitleTrackWindowProps {
  open: boolean;
  onClose: () => void;
  subtitleLayers: LayerModel[];
  fps: number;
  currentFrame: number;
  canCreate: boolean;
  canEditLayer: (layer: LayerModel) => boolean;
  storyboardDoc?: StoryboardDocument | null;
  onUpdateStoryboard?: (next: StoryboardDocument) => void;
  onCreateSubtitleTrack: (name: string, meta: SubtitleTrackMeta) => void;
  onUpdateSubtitleTrack: (layerId: string, patch: { name?: string; meta: SubtitleTrackMeta }) => void;
  onDeleteSubtitleTrack: (layerId: string) => void;
  onGoToFrame?: (frame: number) => void;
}

function downloadTextFile(content: string, fileName: string, mime: string) {
  const blob = new Blob(['\uFEFF' + content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const SubtitleTrackWindow: React.FC<SubtitleTrackWindowProps> = ({
  open,
  onClose,
  subtitleLayers,
  fps,
  currentFrame,
  canCreate,
  canEditLayer,
  storyboardDoc = null,
  onUpdateStoryboard,
  onCreateSubtitleTrack,
  onUpdateSubtitleTrack,
  onDeleteSubtitleTrack,
  onGoToFrame,
}) => {
  const { t } = useI18n();
  const [selectedLayerId, setSelectedLayerId] = useState<string | null>(null);
  const [shiftAmount, setShiftAmount] = useState<number>(0);
  const [notice, setNotice] = useState<string | null>(null);
  const [styleOpen, setStyleOpen] = useState(false);
  const importInputRef = useRef<HTMLInputElement>(null);

  if (!open) return null;

  const activeLayer =
    subtitleLayers.find((l) => l.id === selectedLayerId) ?? subtitleLayers[0] ?? null;
  const activeMeta = activeLayer ? normalizeSubtitleMeta(activeLayer.meta?.subtitle) : null;
  const editable = activeLayer ? canEditLayer(activeLayer) : false;

  const updateMeta = (patch: Partial<SubtitleTrackMeta>) => {
    if (!activeLayer || !activeMeta || !editable) return;
    onUpdateSubtitleTrack(activeLayer.id, {
      meta: normalizeSubtitleMeta({ ...activeMeta, ...patch }),
    });
  };

  const handleImportFile = async (file: File | undefined) => {
    if (!file) return;
    setNotice(null);
    const text = await file.text();
    const cues = parseSubtitleContent(text, fps, file.name);
    if (cues.length === 0) {
      setNotice(t.animation.subtitleEmptyImport);
      return;
    }
    if (activeLayer && activeMeta && editable) {
      updateMeta({ cues, sourceFileName: file.name });
    } else if (canCreate) {
      const stem = file.name.replace(/\.[^.]+$/, '').slice(0, 40) || t.animation.subtitleTrack;
      onCreateSubtitleTrack(
        stem,
        normalizeSubtitleMeta({ cues, style: DEFAULT_SUBTITLE_STYLE, sourceFileName: file.name })
      );
    }
  };

  const handleExport = (format: 'srt' | 'vtt') => {
    if (!activeMeta || activeMeta.cues.length === 0) return;
    const stem = (activeLayer?.name || 'subtitles').replace(/[\\/:*?"<>|\s]+/g, '_');
    if (format === 'srt') {
      downloadTextFile(formatSrt(activeMeta.cues, fps), `${stem}.srt`, 'application/x-subrip;charset=utf-8');
    } else {
      downloadTextFile(formatVtt(activeMeta.cues, fps), `${stem}.vtt`, 'text/vtt;charset=utf-8');
    }
  };

  const handleImportFromStoryboard = () => {
    if (!storyboardDoc) return;
    const cues = buildSubtitlesFromStoryboard(storyboardDoc);
    if (cues.length === 0) {
      setNotice(t.animation.subtitleNoStoryboardDialogue);
      return;
    }
    if (activeLayer && activeMeta && editable) {
      updateMeta({ cues });
    } else if (canCreate) {
      onCreateSubtitleTrack(
        t.animation.subtitleTrack,
        normalizeSubtitleMeta({ cues, style: DEFAULT_SUBTITLE_STYLE })
      );
    }
  };

  const handleSyncToStoryboard = () => {
    if (!storyboardDoc || !onUpdateStoryboard || !activeMeta) return;
    onUpdateStoryboard(applySubtitlesToStoryboard(storyboardDoc, activeMeta.cues));
    setNotice(t.animation.subtitleSyncedStoryboard);
  };

  const handleAddCueAtCurrent = () => {
    if (!activeMeta || !editable) return;
    const startFrame = Math.max(0, Math.round(currentFrame));
    const endFrame = Math.min(MAX_SUBTITLE_FRAME, startFrame + Math.max(12, Math.round(fps * 2)));
    const nextCue: SubtitleCue = {
      id: `sub_${Date.now().toString(36)}`,
      startFrame,
      endFrame,
      text: t.animation.subtitleNewCueText,
    };
    updateMeta({ cues: [...activeMeta.cues, nextCue] });
  };

  const updateCue = (cueId: string, patch: Partial<SubtitleCue>) => {
    if (!activeMeta || !editable) return;
    updateMeta({
      cues: activeMeta.cues.map((c) => (c.id === cueId ? { ...c, ...patch } : c)),
    });
  };

  const removeCue = (cueId: string) => {
    if (!activeMeta || !editable) return;
    updateMeta({
      cues: activeMeta.cues.filter((c) => c.id !== cueId),
    });
  };

  const numCls =
    'w-12 rounded border border-neutral-700 bg-neutral-950 px-1 py-0.5 text-right font-mono text-[10px] text-neutral-100 outline-none focus:border-sky-400 disabled:opacity-45';
  const chipCls = (active: boolean) =>
    `inline-flex items-center justify-center gap-1 rounded-lg border px-2 py-1 text-[10px] font-medium transition disabled:opacity-40 ${
      active
        ? 'border-sky-400/70 bg-sky-500/20 text-sky-100'
        : 'border-neutral-700/80 bg-neutral-900/70 text-neutral-300 hover:bg-neutral-800 hover:text-white'
    }`;

  return (
    <ToolWindow
      id="anim_subtitle"
      title={t.animation.subtitleTrack}
      icon={<Subtitles className="h-3.5 w-3.5 text-sky-400" />}
      onClose={onClose}
      initial={{ x: -20, y: 150, w: 344, h: 0 }}
      minW={284}
      minH={220}
      bodyClassName="p-3 space-y-2.5 max-h-[78vh] overflow-y-auto"
    >
      <div className="space-y-2 text-xs" data-testid="subtitle-track-window">
        <input
          ref={importInputRef}
          type="file"
          accept=".srt,.vtt,text/plain,text/vtt"
          className="hidden"
          onChange={(e) => {
            void handleImportFile(e.target.files?.[0]);
            e.target.value = '';
          }}
        />

        {/* Top actions */}
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={!canCreate}
            data-testid="subtitle-create-btn"
            onClick={() =>
              onCreateSubtitleTrack(
                `${t.animation.subtitleTrack} ${subtitleLayers.length + 1}`,
                normalizeSubtitleMeta({ cues: [], style: DEFAULT_SUBTITLE_STYLE })
              )
            }
            className={chipCls(false)}
          >
            <Plus className="h-3 w-3" />
            <span>{t.animation.subtitleAddTrack}</span>
          </button>
          <button
            type="button"
            disabled={!canCreate && !editable}
            data-testid="subtitle-import-btn"
            onClick={() => importInputRef.current?.click()}
            className={chipCls(false)}
          >
            <Upload className="h-3 w-3" />
            <span>{t.animation.subtitleImport}</span>
          </button>
          {storyboardDoc && (
            <button
              type="button"
              disabled={!canCreate && !editable}
              data-testid="subtitle-from-sb-btn"
              onClick={handleImportFromStoryboard}
              className={chipCls(false)}
            >
              <Clapperboard className="h-3 w-3" />
              <span>{t.animation.subtitleFromStoryboard}</span>
            </button>
          )}
        </div>

        {notice && (
          <div className="rounded-lg border border-sky-500/35 bg-sky-500/10 px-2 py-1 text-[10px] text-sky-100">
            {notice}
          </div>
        )}

        {/* Track selector */}
        {subtitleLayers.length > 0 && (
          <div className="flex items-center gap-1.5">
            <select
              value={activeLayer?.id ?? ''}
              onChange={(e) => setSelectedLayerId(e.target.value)}
              className="min-w-0 flex-1 rounded-md border border-neutral-700 bg-neutral-900 px-2 py-1 text-[11px] text-neutral-100"
            >
              {subtitleLayers.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name} ({l.meta?.subtitle?.cues.length ?? 0})
                </option>
              ))}
            </select>
            {activeLayer && (
              <button
                type="button"
                disabled={!editable}
                onClick={() => onDeleteSubtitleTrack(activeLayer.id)}
                title={t.common.delete}
                className="rounded-md border border-red-500/40 bg-red-500/10 p-1 text-red-300 hover:bg-red-500/20 disabled:opacity-40"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        )}

        {!activeLayer || !activeMeta ? (
          <div className="rounded-lg border border-neutral-800 bg-neutral-950/60 px-3 py-4 text-center text-[11px] text-neutral-400">
            {t.animation.subtitleNoTracks}
          </div>
        ) : (
          <>
            {/* Export / sync / style toolbar */}
            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                disabled={activeMeta.cues.length === 0}
                data-testid="subtitle-export-srt-btn"
                onClick={() => handleExport('srt')}
                className={chipCls(false)}
              >
                <Download className="h-3 w-3" />
                <span>SRT</span>
              </button>
              <button
                type="button"
                disabled={activeMeta.cues.length === 0}
                data-testid="subtitle-export-vtt-btn"
                onClick={() => handleExport('vtt')}
                className={chipCls(false)}
              >
                <Download className="h-3 w-3" />
                <span>VTT</span>
              </button>
              {storyboardDoc && onUpdateStoryboard && (
                <button
                  type="button"
                  disabled={!editable || activeMeta.cues.length === 0}
                  data-testid="subtitle-to-sb-btn"
                  onClick={handleSyncToStoryboard}
                  className={chipCls(false)}
                >
                  <Clapperboard className="h-3 w-3" />
                  <span>{t.animation.subtitleToStoryboard}</span>
                </button>
              )}
              <button
                type="button"
                data-testid="subtitle-style-toggle"
                onClick={() => setStyleOpen((v) => !v)}
                className={chipCls(styleOpen)}
              >
                <span>{t.animation.subtitleStyle}</span>
              </button>
            </div>

            {/* Style editor */}
            {styleOpen && (
              <div className="space-y-1.5 rounded-lg border border-neutral-800 bg-neutral-950/70 p-2 text-[10px]">
                <div className="grid grid-cols-2 gap-1.5">
                  <label className="flex items-center justify-between gap-1 text-neutral-400">
                    <span>{t.animation.subtitleFontSize}</span>
                    <input
                      type="number"
                      min={12}
                      max={160}
                      disabled={!editable}
                      value={activeMeta.style.fontSize}
                      onChange={(e) => updateMeta({ style: { ...activeMeta.style, fontSize: Number(e.target.value) || 42 } })}
                      className={numCls}
                    />
                  </label>
                  <label className="flex items-center justify-between gap-1 text-neutral-400">
                    <span>{t.animation.subtitleOutlineWidth}</span>
                    <input
                      type="number"
                      min={0}
                      max={16}
                      step={0.5}
                      disabled={!editable}
                      value={activeMeta.style.outlineWidth}
                      onChange={(e) => updateMeta({ style: { ...activeMeta.style, outlineWidth: Number(e.target.value) || 0 } })}
                      className={numCls}
                    />
                  </label>
                  <label className="flex items-center justify-between gap-1 text-neutral-400">
                    <span>{t.animation.subtitleTextColor}</span>
                    <input
                      type="color"
                      disabled={!editable}
                      value={activeMeta.style.color}
                      onChange={(e) => updateMeta({ style: { ...activeMeta.style, color: e.target.value } })}
                      className="h-5 w-8 rounded border border-neutral-700 bg-transparent"
                    />
                  </label>
                  <label className="flex items-center justify-between gap-1 text-neutral-400">
                    <span>{t.animation.subtitleOutlineColor}</span>
                    <input
                      type="color"
                      disabled={!editable}
                      value={activeMeta.style.outlineColor}
                      onChange={(e) => updateMeta({ style: { ...activeMeta.style, outlineColor: e.target.value } })}
                      className="h-5 w-8 rounded border border-neutral-700 bg-transparent"
                    />
                  </label>
                  <label className="flex items-center justify-between gap-1 text-neutral-400">
                    <span>{t.animation.subtitleBgColor}</span>
                    <input
                      type="color"
                      disabled={!editable}
                      value={activeMeta.style.backgroundColor}
                      onChange={(e) => updateMeta({ style: { ...activeMeta.style, backgroundColor: e.target.value } })}
                      className="h-5 w-8 rounded border border-neutral-700 bg-transparent"
                    />
                  </label>
                  <label className="flex items-center justify-between gap-1 text-neutral-400">
                    <span>{t.animation.subtitleBgOpacity}</span>
                    <input
                      type="number"
                      min={0}
                      max={100}
                      step={5}
                      disabled={!editable}
                      value={Math.round(activeMeta.style.backgroundOpacity * 100)}
                      onChange={(e) => updateMeta({ style: { ...activeMeta.style, backgroundOpacity: Math.max(0, Math.min(1, (Number(e.target.value) || 0) / 100)) } })}
                      className={numCls}
                    />
                  </label>
                </div>
                <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                  <select
                    disabled={!editable}
                    value={activeMeta.style.position}
                    onChange={(e) => updateMeta({ style: { ...activeMeta.style, position: e.target.value as SubtitleTrackMeta['style']['position'] } })}
                    className="rounded border border-neutral-700 bg-neutral-900 px-1.5 py-0.5 text-neutral-200"
                  >
                    <option value="bottom">{t.animation.subtitlePosBottom}</option>
                    <option value="middle">{t.animation.subtitlePosMiddle}</option>
                    <option value="top">{t.animation.subtitlePosTop}</option>
                  </select>
                  <select
                    disabled={!editable}
                    value={activeMeta.style.align}
                    onChange={(e) => updateMeta({ style: { ...activeMeta.style, align: e.target.value as SubtitleTrackMeta['style']['align'] } })}
                    className="rounded border border-neutral-700 bg-neutral-900 px-1.5 py-0.5 text-neutral-200"
                  >
                    <option value="left">{t.animation.subtitleAlignLeft}</option>
                    <option value="center">{t.animation.subtitleAlignCenter}</option>
                    <option value="right">{t.animation.subtitleAlignRight}</option>
                  </select>
                  <label className="flex items-center gap-1 text-neutral-300 cursor-pointer">
                    <input
                      type="checkbox"
                      disabled={!editable}
                      checked={activeMeta.style.bold}
                      onChange={(e) => updateMeta({ style: { ...activeMeta.style, bold: e.target.checked } })}
                      className="accent-sky-400"
                    />
                    <span>B</span>
                  </label>
                  <label className="flex items-center gap-1 text-neutral-300 cursor-pointer">
                    <input
                      type="checkbox"
                      disabled={!editable}
                      checked={activeMeta.style.showSafeBox !== false}
                      onChange={(e) => updateMeta({ style: { ...activeMeta.style, showSafeBox: e.target.checked } })}
                      className="accent-sky-400"
                    />
                    <span>{t.animation.subtitleSafeBox}</span>
                  </label>
                </div>
              </div>
            )}

            {/* Add cue & shift toolbar */}
            <div className="flex items-center gap-1.5 text-[10px]">
              <button
                type="button"
                disabled={!editable}
                data-testid="subtitle-add-cue-btn"
                onClick={handleAddCueAtCurrent}
                className={chipCls(false)}
              >
                <Plus className="h-3 w-3" />
                <span>F{Math.round(currentFrame) + 1}</span>
              </button>
              <div className="flex flex-1 items-center justify-end gap-1">
                <input
                  type="number"
                  value={shiftAmount}
                  disabled={!editable}
                  onChange={(e) => setShiftAmount(Number(e.target.value) || 0)}
                  className={numCls}
                />
                <button
                  type="button"
                  disabled={!editable || shiftAmount === 0}
                  onClick={() => {
                    updateMeta({ cues: shiftSubtitleCues(activeMeta.cues, shiftAmount) });
                    setShiftAmount(0);
                  }}
                  className={chipCls(false)}
                >
                  <span>{t.animation.subtitleShift}</span>
                </button>
              </div>
            </div>

            {/* Cues list */}
            <div className="max-h-56 space-y-1.5 overflow-y-auto pr-0.5">
              {activeMeta.cues.map((cue) => {
                const isActive = Math.round(currentFrame) >= cue.startFrame && Math.round(currentFrame) <= cue.endFrame;
                return (
                  <div
                    key={cue.id}
                    data-testid={`subtitle-cue-${cue.id}`}
                    className={`space-y-1 rounded-lg border p-1.5 ${
                      isActive
                        ? 'border-sky-400/70 bg-sky-950/35'
                        : 'border-neutral-800 bg-neutral-900/60'
                    }`}
                  >
                    <div className="flex items-center gap-1 text-[10px]">
                      <button
                        type="button"
                        onClick={() => onGoToFrame?.(cue.startFrame)}
                        className="rounded border border-neutral-700 bg-neutral-950 px-1 py-0.5 font-mono text-[9px] text-sky-300 hover:bg-neutral-800"
                      >
                        F{cue.startFrame + 1}
                      </button>
                      <input
                        type="number"
                        min={1}
                        max={MAX_SUBTITLE_FRAME + 1}
                        disabled={!editable}
                        value={cue.startFrame + 1}
                        onChange={(e) => {
                          const s = Math.max(0, Math.min(MAX_SUBTITLE_FRAME, Math.round(Number(e.target.value) || 1) - 1));
                          updateCue(cue.id, { startFrame: s, endFrame: Math.max(s, cue.endFrame) });
                        }}
                        className={numCls}
                      />
                      <span className="text-neutral-500">–</span>
                      <input
                        type="number"
                        min={cue.startFrame + 1}
                        max={MAX_SUBTITLE_FRAME + 1}
                        disabled={!editable}
                        value={cue.endFrame + 1}
                        onChange={(e) => {
                          const ef = Math.max(cue.startFrame, Math.min(MAX_SUBTITLE_FRAME, Math.round(Number(e.target.value) || 1) - 1));
                          updateCue(cue.id, { endFrame: ef });
                        }}
                        className={numCls}
                      />
                      <input
                        type="text"
                        disabled={!editable}
                        value={cue.speaker ?? ''}
                        placeholder={t.animation.subtitleSpeaker}
                        onChange={(e) => updateCue(cue.id, { speaker: e.target.value || undefined })}
                        className="min-w-0 flex-1 rounded border border-neutral-700 bg-neutral-950 px-1 py-0.5 text-[10px] text-neutral-100 placeholder:text-neutral-500"
                      />
                      <button
                        type="button"
                        disabled={!editable}
                        onClick={() => removeCue(cue.id)}
                        className="p-0.5 text-neutral-500 hover:text-rose-400 disabled:opacity-40"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                    <textarea
                      rows={2}
                      disabled={!editable}
                      value={cue.text}
                      onChange={(e) => updateCue(cue.id, { text: e.target.value })}
                      className="w-full resize-y rounded border border-neutral-700/80 bg-neutral-950 px-1.5 py-1 text-[11px] leading-snug text-neutral-100 focus:border-sky-400 focus:outline-none disabled:opacity-45"
                    />
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>
    </ToolWindow>
  );
};
