import React, { useState } from 'react';
import type { LayerModel } from '@atelier/shared';
import { useI18n } from '../../context/I18nContext';
import { folderCelsOf, MAX_HOLD, MAX_TIMELINE_FRAMES, type FolderCelInfo } from '../../engine/AnimationEngine';
import {
  planBatchRenameAndOrder, planBatchSpecifyCels, planConvertLayersToAnimation,
  type BatchRenameOptions, type BatchSpecifyOptions, type ConvertLayersOptions,
} from '../../engine/celBatchOps';
import { AtelierModal, modalButton } from '../AtelierModal';
import { NumericDraftInput } from '../NumericDraftInput';
import { AnimThumbImg, CelStackThumb } from './CelTrackRow';

export type Conversion = ConvertLayersOptions & { copyInsteadOfMove: boolean };
export type Placement = 'replaceTrack' | 'atPlayhead';
export type Assignment = ReturnType<typeof planBatchSpecifyCels>;
type Base = { layers: LayerModel[]; onClose: () => void };
type Pictures = Omit<React.ComponentProps<typeof AnimThumbImg>, 'layerId' | 'className'> & {
  celStack?: (id: string) => React.ComponentProps<typeof CelStackThumb>['stack'] | null;
};
type Label = keyof ReturnType<typeof useI18n>['t']['celWorkflow'];
const field = 'block mt-1 min-w-0 w-full rounded-md border border-neutral-600 bg-neutral-900 p-2 text-neutral-100';
const grid = 'grid grid-cols-2 gap-3 [&>*]:min-w-0';
const list = 'max-h-44 overflow-y-auto overscroll-contain rounded-lg border border-neutral-700 divide-y divide-neutral-800';
const orders = ['bottomToTop', 'topToBottom', 'nameAsc', 'nameDesc'] as const;

function Choice<K extends Label>({ label, options, value, change }: {
  label: Label; options: readonly K[]; value: K; change: (k: K) => void;
}) {
  const { t } = useI18n();
  return <label className="block">{t.celWorkflow[label]}
    <select className={field} value={value} onChange={e => change(e.target.value as K)}>
      {options.map(k => <option key={k} value={k}>{t.celWorkflow[k]}</option>)}
    </select>
  </label>;
}

function NumberField({ label, value, change, min = 1, max = MAX_TIMELINE_FRAMES }: {
  label: Label; value: number; change: (v: number) => void; min?: number; max?: number;
}) {
  const { t } = useI18n();
  return <div>{t.celWorkflow[label]}
    <div className="flex flex-wrap items-center gap-1">
      {label === 'hold' && [1, 2, 3, 4].map(n => <button type="button" key={n} aria-pressed={value === n}
        className="mt-1 rounded-md bg-neutral-700 px-3 py-2 aria-pressed:bg-indigo-600" onClick={() => change(n)}>{n}</button>)}
      <NumericDraftInput integer aria-label={t.celWorkflow[label]} min={min} max={max} step={1}
        className={field + ' flex-1 basis-16'} value={value} onCommit={change} />
    </div>
  </div>;
}

type Numbers = Pick<BatchRenameOptions, 'prefix' | 'suffix' | 'start' | 'step' | 'padDigits'>;
function Numbering({ options, change, suffix }: { options: Numbers; change: (p: Numbers) => void; suffix?: boolean }) {
  const { t } = useI18n();
  return <div className={grid}>
    {(suffix ? ['prefix', 'suffix'] as const : ['prefix'] as const).map(k =>
      <label key={k}>{t.celWorkflow[k]}<input className={field} value={options[k] ?? ''} onChange={e => change({ [k]: e.target.value })} /></label>)}
    <NumberField label="start" min={0} value={options.start ?? 1} change={start => change({ start })} />
    <NumberField label="step" max={100} value={options.step ?? 1} change={step => change({ step })} />
    <NumberField label="padDigits" min={0} max={4} value={options.padDigits ?? 0} change={padDigits => change({ padDigits })} />
  </div>;
}

function Dialog({ title, id, confirmId, children, onClose, confirm: handleConfirm, disabled }: {
  title: string; id: string; confirmId: string; children: React.ReactNode; onClose: () => void; confirm: () => void; disabled: boolean;
}) {
  const { t } = useI18n();
  return <AtelierModal width="lg" title={title} onClose={onClose} footer={<>
    <button type="button" className={modalButton.secondary} onClick={onClose}>{t.common.cancel}</button>
    <button type="button" className={modalButton.primary} disabled={disabled} data-testid={confirmId}
      onClick={() => { handleConfirm(); onClose(); }}>{t.common.confirm}</button>
  </>}>
    <div data-testid={id} className="space-y-3 break-words text-neutral-200">{children}</div>
  </AtelierModal>;
}

function Preview({ rows }: { rows: Array<{ oldName: string; newName: string; isGroup: boolean }> }) {
  const { t } = useI18n();
  return <div>{t.celWorkflow.preview} · {rows.length}
    <ol className={list + ' mt-1'}>{rows.map((r, i) =>
      <li key={i} className="grid grid-cols-[1fr_auto_1fr] gap-2 p-2 [overflow-wrap:anywhere]">
        <span>{r.isGroup && '📁 '}{r.oldName}</span>→<span className="text-indigo-200">{r.newName}</span>
      </li>)}</ol>
  </div>;
}

export function ConvertToAnimModal({ layers, ids, onClose, onConfirm }: Base & { ids: string[]; onConfirm: (o: Conversion) => void }) {
  const a = useI18n().t.celWorkflow;
  const [o, set] = useState<Conversion>({ order: 'bottomToTop', hold: 1, renameMode: 'sequential', copyInsteadOfMove: false });
  const update = (p: Partial<Conversion>) => set(prev => ({ ...prev, ...p }));
  const { items } = planConvertLayersToAnimation(layers, ids, o);
  return <Dialog title={a.convert} id="convert-to-anim-modal" confirmId="convert-to-anim-confirm"
    disabled={!items.length} onClose={onClose} confirm={() => onConfirm(o)}>
    <Choice label="order" options={orders} value={o.order} change={order => update({ order })} />
    <NumberField label="hold" value={o.hold} max={MAX_HOLD} change={hold => update({ hold })} />
    <Choice label="naming" options={['sequential', 'keep']} value={o.renameMode} change={renameMode => update({ renameMode })} />
    {o.renameMode === 'sequential' && <Numbering options={o} change={update} />}
    <Choice label="source" options={['move', 'copy']} value={o.copyInsteadOfMove ? 'copy' : 'move'} change={v => update({ copyInsteadOfMove: v === 'copy' })} />
    <Preview rows={items} />
  </Dialog>;
}

export function BatchRenameOrderModal({ layers, ids, folderId, onClose, onConfirm, canEdit }: Base & {
  ids: string[]; folderId?: string; onConfirm: (o: BatchRenameOptions) => void; canEdit: (id: string) => boolean;
}) {
  const a = useI18n().t.celWorkflow;
  const [o, set] = useState<BatchRenameOptions>({ folderId, orderBasis: folderId ? 'timeline' : 'keep', renameMode: 'sequential', applyOrderToStack: false });
  const update = (p: Partial<BatchRenameOptions>) => set(prev => ({ ...prev, ...p }));
  const plan = planBatchRenameAndOrder(layers, ids, { ...o, canEdit });
  const byId = new Map(layers.map(l => [l.id, l]));
  const names = new Map(plan.renames.map(r => [r.id, r.newName]));
  const choices: BatchRenameOptions['orderBasis'][] = ['keep', ...orders, 'reverse'];
  if (folderId) choices.push('timeline');
  return <Dialog title={a.rename} id="batch-rename-order-modal" confirmId="batch-rename-confirm"
    disabled={!plan.orderedIds.length} onClose={onClose} confirm={() => onConfirm(o)}>
    <Choice label="order" options={choices} value={o.orderBasis} change={orderBasis => update({ orderBasis })} />
    <label className="block"><input type="checkbox" checked={o.applyOrderToStack} onChange={e => update({ applyOrderToStack: e.target.checked })} /> {a.stack}</label>
    <Choice label="naming" options={['sequential', 'findReplace', 'keep']} value={o.renameMode} change={renameMode => update({ renameMode })} />
    {o.renameMode === 'sequential' && <Numbering options={o} change={update} suffix />}
    {o.renameMode === 'findReplace' && <div className={grid}>{(['find', 'replace'] as const).map(k =>
      <label key={k}>{a[k]}<input className={field} value={o[k] ?? ''} onChange={e => update({ [k]: e.target.value })} /></label>)}</div>}
    {!!plan.skippedOthers && <p className="text-amber-300">{a.denied}</p>}
    <Preview rows={plan.orderedIds.map(id => {
      const l = byId.get(id)!;
      return { oldName: l.name, newName: names.get(id) ?? l.name, isGroup: l.layerType === 'group' };
    })} />
  </Dialog>;
}

export function CelLabel({ cel, pictures }: { cel: FolderCelInfo; pictures: Pictures }) {
  const { t } = useI18n();
  const stack = cel.isGroup && pictures.celStack?.(cel.id);
  return <>
    {stack ? <span className="flex h-7 w-7 shrink-0 overflow-hidden rounded bg-white" data-cel-stack>
      <CelStackThumb {...pictures} stack={stack} className="h-full w-full object-contain" />
    </span> : <AnimThumbImg {...pictures} layerId={cel.id} className="h-7 w-7 shrink-0 rounded bg-white object-contain" />}
    <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{cel.isGroup && '📁 '}{cel.label}</span>
    {cel.unassigned && <small className="text-amber-200">{t.celWorkflow.unassigned}</small>}
  </>;
}

export function BatchSpecifyCelsModal({ layers, folderId, startFrame, length, pictures, onClose, onConfirm }: Base & {
  folderId: string; startFrame: number; length: number; pictures: Pictures; onConfirm: (plan: Assignment, placement: Placement) => void;
}) {
  const { t } = useI18n();
  const a = t.celWorkflow;
  const cels = folderCelsOf(layers, folderId);
  const [selected, select] = useState(() => new Set(cels.map(c => c.id)));
  const [placement, place] = useState<Placement>('replaceTrack');
  const [o, set] = useState<BatchSpecifyOptions>({ direction: 'forward', holdMode: 'fixed', hold: 1, totalFrames: length, repeatMode: 'count', repeatCount: 1 });
  const update = (p: Partial<BatchSpecifyOptions>) => set(prev => ({ ...prev, ...p }));
  const plan = planBatchSpecifyCels(cels.filter(c => selected.has(c.id)).map(c => c.id), {
    ...o, targetLength: Math.max(0, length - (placement === 'atPlayhead' ? startFrame : 0)),
  });
  return <Dialog title={a.batch} id="batch-specify-modal" confirmId="batch-specify-confirm"
    disabled={!plan.length} onClose={onClose} confirm={() => onConfirm(plan, placement)}>
    <div className="flex flex-wrap gap-2 text-indigo-200">
      <button type="button" onClick={() => select(new Set(cels.map(c => c.id)))}>{t.layers.selectAll}</button>
      <button type="button" onClick={() => select(new Set(cels.filter(c => c.unassigned).map(c => c.id)))}>{a.only}</button>
      <button type="button" onClick={() => select(new Set())}>{a.clear}</button>
    </div>
    <div className={list}>{cels.map(c => <label key={c.id} className="flex cursor-pointer items-center gap-2 p-2 hover:bg-neutral-800">
      <input type="checkbox" checked={selected.has(c.id)} onChange={e => {
        const next = new Set(selected);
        if (e.target.checked) next.add(c.id); else next.delete(c.id);
        select(next);
      }} /><CelLabel cel={c} pictures={pictures} />
    </label>)}</div>
    <Choice label="placement" options={['replaceTrack', 'atPlayhead']} value={placement} change={place} />
    <Choice label="direction" options={['forward', 'reverse', 'pingpong']} value={o.direction} change={direction => update({ direction })} />
    <Choice label="timing" options={['fixed', 'fitTotal']} value={o.holdMode} change={holdMode => update({ holdMode })} />
    {o.holdMode === 'fixed' ? <NumberField label="hold" max={MAX_HOLD} value={o.hold} change={hold => update({ hold })} />
      : <NumberField label="total" value={o.totalFrames ?? length} change={totalFrames => update({ totalFrames })} />}
    <Choice label="repeat" options={['count', 'fillToLength']} value={o.repeatMode} change={repeatMode => update({ repeatMode })} />
    {o.repeatMode === 'count' && <NumberField label="count" max={2000} value={o.repeatCount ?? 1} change={repeatCount => update({ repeatCount })} />}
    <p aria-live="polite" className="text-indigo-200">{a.summary.replace('{n}', String(plan.length)).replace('{f}', String(plan.reduce((sum, c) => sum + c.hold, 0)))}</p>
  </Dialog>;
}
