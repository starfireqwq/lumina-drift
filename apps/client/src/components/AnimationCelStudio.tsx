import React, { useEffect, useState } from 'react';
import type { LayerModel } from '@atelier/shared';
import { useI18n } from '../context/I18nContext';
import { adjacentDrawingFrame, celLayerOf, entryIndexAt, folderCelsOf, MAX_HOLD, type AnimationEngine, type AnimationTrack } from '../engine/AnimationEngine';
import { ToolWindow } from './workspace/ToolWindow';
import type { useTimelineClipOps } from './workspace/useTimelineClipOps';
import { BatchSpecifyCelsModal, CelLabel } from './timeline/CelWorkflowModals';

type Props = {
  layers: LayerModel[]; tracks: AnimationTrack[]; activeFolderId: string | null;
  engine: AnimationEngine; frame: number; length: number; playing: boolean; embedded: boolean;
  workflow: ReturnType<typeof useTimelineClipOps>['celWorkflow'];
  pictures: React.ComponentProps<typeof CelLabel>['pictures'];
  ripple: boolean; autoBreak: boolean; solo: boolean;
  onRipple(): void; onAutoBreak(): void; onSolo(): void;
  onClose(): void; onTrack(id: string): void; onConvert(id: string): void;
  onNew(plain: boolean): void; onRename(): void; onImport(): void;
  onHold(n: number): void; exposure: number; setExposure(n: number): void;
};

export function AnimationCelStudio(p: Props) {
  const { t } = useI18n();
  const a = t.animation, s = t.celStudio, c = t.celWorkflow;
  const { engine, layers, activeFolderId, frame, workflow, pictures } = p;
  const [list, setList] = useState(false);
  const [filter, setFilter] = useState('all');
  const [batch, setBatch] = useState<{ id: string; frame: number } | null>(null);
  const [onion, setOnion] = useState(engine.getOnionSkinConfig().enabled);
  useEffect(() => engine.onFrameChange(() => setOnion(engine.getOnionSkinConfig().enabled)), [engine]);
  const entries = p.tracks.find(track => track.folderId === activeFolderId)?.entries ?? [];
  const current = entries[entryIndexAt(entries, frame)];
  const pool = activeFolderId ? folderCelsOf(layers, activeFolderId) : [];
  const shown = pool.filter(cel => filter === 'all' || (filter === 'assigned' && cel.assignedFrames.length > 0)
    || (filter === 'unused' && cel.unassigned && !cel.assignedFrames.length)
    || (filter === 'key' && cel.mark === 'key') || (filter === 'groups' && cel.isGroup));
  const flip = (dir: -1 | 1, keys = false) => {
    const target = adjacentDrawingFrame(entries, frame, dir, keys);
    if (target !== null) engine.goTo(target);
  };
  const btn = 'min-h-8 rounded-md border border-white/10 bg-neutral-800 px-2 hover:bg-neutral-700 aria-pressed:bg-indigo-700 disabled:opacity-40';
  const big = btn + ' min-h-11 flex-1 text-base';
  const hold = (n: number) => {
    const next = Math.max(1, Math.min(MAX_HOLD, n));
    p.setExposure(next);
    if (current) p.onHold(next);
  };
  return <ToolWindow id="cel-studio" dockPanel="celStudio" embedded={p.embedded} onClose={p.onClose}
    title={t.dock.panelNames.celStudio} initial={{ x: 72, y: 76, w: 380, h: 610 }} minW={260} minH={320}
    bodyClassName="space-y-2 p-2 text-neutral-100" fitViewport>
    <div className="flex items-center gap-2">
      <select className={btn + ' min-w-0 flex-1'} aria-label={c.folder} value={activeFolderId ?? ''} onChange={e => p.onTrack(e.target.value)}>
        {p.tracks.map(track => <option key={track.folderId} value={track.folderId}>{track.name}</option>)}
      </select>
      <span className="font-mono">{frame + 1}/{p.length} · {engine.getFps()} FPS</span>
    </div>
    <div className="flex flex-wrap gap-1">
      <button className={btn} aria-pressed={p.ripple} onClick={p.onRipple}>{a.rippleMode}</button>
      <button className={btn} aria-pressed={onion} onClick={() => engine.setOnionSkinConfig({ enabled: !onion })}>{a.onionSkin}</button>
      <button className={btn} aria-pressed={p.autoBreak} onClick={p.onAutoBreak}>{a.autoBreak}</button>
      <button className={btn} aria-pressed={p.solo} onClick={p.onSolo}>{s.solo}</button>
    </div>
    <div className="flex gap-1">
      <select className={btn + ' min-w-0 flex-1'} aria-label={s.all} value={filter} onChange={e => setFilter(e.target.value)}>
        {Object.entries({ all: s.all, assigned: s.assigned, unused: c.unassigned, key: '○', groups: s.groups }).map(([id, label]) =>
          <option key={id} value={id}>{label}</option>)}
      </select>
      <button className={btn} onClick={() => setList(!list)}>{list ? s.grid : s.list}</button>
    </div>
    <div data-testid="cel-pool" className={'grid max-h-64 gap-1 overflow-y-auto overscroll-contain ' + (list ? 'grid-cols-1' : 'grid-cols-[repeat(auto-fit,minmax(126px,1fr))]')}>
      {activeFolderId && shown.map(cel => {
        const selected = celLayerOf(current) === cel.id;
        const entry = selected ? current : entries.find(e => e.id === cel.id) ?? entries.find(e => e.ref === cel.id);
        return <div key={cel.id} className={'rounded-lg border p-1 ' + (selected ? 'border-indigo-400 bg-indigo-950' : 'border-white/10') + (list ? ' flex flex-wrap items-center' : ' [&_img]:h-14 [&_img]:w-14 [&_[data-cel-stack]]:h-14 [&_[data-cel-stack]]:w-14')}>
          <button className="flex min-w-0 flex-1 items-center gap-1 p-1 text-left" onClick={() => {
            if (cel.assignedFrames.length) engine.goTo(cel.assignedFrames[0]);
          }}>{cel.mark === 'key' && '○'}<CelLabel cel={cel} pictures={pictures} /></button>
          <div className="flex flex-wrap gap-1">
            <button className={btn} title={c.specify} aria-label={c.specify} onClick={() => void workflow.specifyCelAtFrame(activeFolderId, cel.id, frame)}>↦</button>
            <button className={btn} title={c.duplicate} aria-label={c.duplicate} onClick={() => void workflow.duplicateSpecificCelToFrame(activeFolderId, cel.id, frame)}>⧉</button>
            <button className={btn} title={c.unassign} aria-label={c.unassign} disabled={!entry} onClick={() => entry && void workflow.unassignCelEntry(activeFolderId, entry.id)}>−</button>
            <button className={btn} title={cel.isGroup ? s.merge : s.promote} aria-label={cel.isGroup ? s.merge : s.promote} onClick={() => p.onConvert(cel.id)}>{cel.isGroup ? '▣' : '⊞'}</button>
          </div>
        </div>;
      })}
    </div>
    <div className="flex flex-wrap gap-1">
      <button className={btn} onClick={() => p.onNew(true)}>+ {s.newCel}</button>
      <button className={btn} onClick={() => p.onNew(false)}>+ {s.like}</button>
      <button className={btn} disabled={!pool.length} onClick={() => activeFolderId && setBatch({ id: activeFolderId, frame })}>{c.batch}…</button>
      <button className={btn} disabled={!pool.length} onClick={p.onRename}>{c.rename}…</button>
      <button className={btn} disabled={!pool.some(v => v.unassigned && !v.assignedFrames.length)} onClick={() => activeFolderId && void workflow.cleanUnassigned(activeFolderId)}>{s.clean}</button>
      <button className={btn} onClick={p.onImport}>{s.sequence} ({p.exposure}s)</button>
    </div>
    <div className="flex gap-1">
      <button className={big} aria-label={a.prevKeyframe} onClick={() => flip(-1, true)}>‹○</button>
      <button className={big} aria-label={a.prevCel} onClick={() => flip(-1)}>◀</button>
      <button className={big} aria-label={p.playing ? a.pause : a.play} onClick={() => engine.togglePlay()}>{p.playing ? 'Ⅱ' : '▷'}</button>
      <button className={big} aria-label={a.nextCel} onClick={() => flip(1)}>▶</button>
      <button className={big} aria-label={a.nextKeyframe} onClick={() => flip(1, true)}>○›</button>
    </div>
    <div className="flex flex-wrap gap-1">{[1,2,3,4].map(n => <button key={n} className={btn + ' flex-1'} aria-pressed={(current?.hold ?? p.exposure) === n} onClick={() => hold(n)}>{n}s</button>)}
      {[-1,1].map(n => <button key={n} className={btn} onClick={() => hold((current?.hold ?? p.exposure) + n)}>{n > 0 ? '+' : ''}{n}f</button>)}
    </div>
    <input type="range" className="h-8 w-full touch-none accent-indigo-400" aria-label={s.flip} min={0} max={Math.max(0, p.length - 1)} value={frame} onChange={e => engine.goTo(Number(e.target.value))} />
    {batch && <BatchSpecifyCelsModal layers={layers} pictures={pictures} folderId={batch.id} startFrame={batch.frame} length={p.length}
      onClose={() => setBatch(null)} onConfirm={(plan, placement) => void workflow.applyBatchSpecifyCels(batch.id, plan, placement, batch.frame)} />}
  </ToolWindow>;
}
