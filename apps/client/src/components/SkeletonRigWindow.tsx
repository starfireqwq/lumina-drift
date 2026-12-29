import React, { useMemo, useRef, useState } from 'react';
import {
  type KeyframeEasing,
  type LayerModel,
  type RigBone,
  type RigBoneConstraint,
  type RigConstraintKind,
  rebuildRigSkinGrid,
  rigMeshGridSteps,
  type RigPoseBoneDelta,
  type RigPosePreset,
  type SkeletonRigMeta,
  applyPosePresetToRig,
  capturePosePreset,
  createHumanoidRigTemplate,
  createQuadrupedRigTemplate,
  evaluateRigPoseAt,
  mirrorPosePreset,
  removeRigKeyframe,
  upsertRigKeyframe,
} from '@atelier/shared';
import {
  Bone,
  ChevronLeft,
  ChevronRight,
  Diamond,
  Download,
  Eye,
  EyeOff,
  Film,
  FlipHorizontal2,
  Link2,
  Paintbrush,
  Pin,
  Plus,
  RefreshCw,
  Trash2,
  Unlink2,
  Upload,
} from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import {
  BUILTIN_POSE_PRESETS,
  addPosePreset,
  deletePosePreset,
  importPosePresetsJson,
  loadUserPosePresets,
} from '../services/poseLibraryStore';
import { KeyframeCurveEditor } from './KeyframeCurveEditor';
import { ToolWindow } from './workspace/ToolWindow';
import { loadRigSkin, storeRigSkin } from '../engine/rigSkinAttachments';

export type RigToolMode = 'build' | 'pose' | 'weight';
export type WeightBrushMode = 'add' | 'sub' | 'smooth';

export interface RigWeightBrushState {
  mode: WeightBrushMode;
  radius: number;
  strength: number;
  targetLayerId: string | null;
}

export interface SkeletonRigWindowProps {
  open: boolean;
  onClose: () => void;
  rigGroupLayer: LayerModel | null;
  childLayers: LayerModel[];
  canEdit: boolean;
  currentFrame: number;
  timelineEndFrame: number;
  canvasWidth: number;
  canvasHeight: number;
  mode: RigToolMode;
  onModeChange: (mode: RigToolMode) => void;
  selectedBoneId: string | null;
  onSelectBone: (boneId: string | null) => void;
  weightBrush: RigWeightBrushState;
  onWeightBrushChange: (next: RigWeightBrushState) => void;
  onGoToFrame: (frame: number) => void;
  onCreateRigGroup: (template: 'humanoid' | 'quadruped' | 'empty') => void;
  onUpdateRigMeta: (next: SkeletonRigMeta) => void;
  onBindLayerRigid: (layerId: string, boneId: string) => void;
  onBindLayerSkinned: (layerId: string) => Promise<void>;
  onUnbindLayer: (layerId: string) => void;
  onRecomputeWeights: (layerId: string) => Promise<void>;
  onBakeToCels: (startFrame: number, endFrame: number) => Promise<void>;
  bakeProgress?: { current: number; total: number } | null;
}

const radToDeg = (r: number) => Math.round((r * 180) / Math.PI);
const degToRad = (d: number) => (d * Math.PI) / 180;

export const SkeletonRigWindow: React.FC<SkeletonRigWindowProps> = ({
  open,
  onClose,
  rigGroupLayer,
  childLayers,
  canEdit,
  currentFrame,
  timelineEndFrame,
  canvasWidth,
  canvasHeight,
  mode,
  onModeChange,
  selectedBoneId,
  onSelectBone,
  weightBrush,
  onWeightBrushChange,
  onGoToFrame,
  onCreateRigGroup,
  onUpdateRigMeta,
  onBindLayerRigid,
  onBindLayerSkinned,
  onUnbindLayer,
  onRecomputeWeights,
  onBakeToCels,
  bakeProgress = null,
}) => {
  const { t } = useI18n();
  const ts = t.skeletonRig;
  const [kind, setKind] = useState<RigConstraintKind>('aim');
  const [targetId, setTargetId] = useState('');
  const [skinError, setSkinError] = useState(false);
  const [tab, setTab] = useState<'bones' | 'bindings' | 'poses'>('bones');
  const [poseName, setPoseName] = useState('');
  const [userPoses, setUserPoses] = useState<RigPosePreset[]>(() => loadUserPosePresets());
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const rig = rigGroupLayer?.meta?.rig ?? null;
  const latestRig = useRef(rig);
  latestRig.current = rig;
  const evaluated = useMemo(
    () => (rig ? evaluateRigPoseAt(rig, currentFrame) : null),
    [rig, currentFrame]
  );

  if (!open) return null;

  const selectedBone: RigBone | null =
    rig && selectedBoneId ? rig.bones.find((b) => b.id === selectedBoneId) ?? null : null;
  const keyframes = rig?.keyframes ?? [];
  const activeKf = keyframes.find((k) => k.frame === currentFrame) ?? null;
  const targets = rig?.bones.filter(b => b.id !== selectedBone?.id) ?? [];
  const target = targets.find(b => b.id === targetId) ?? targets[0];
  const changeConstraint = (id: string, patch?: Partial<RigBoneConstraint>) => {
    if (!rig || !canEdit) return;
    const rules = rig.constraints ?? [];
    onUpdateRigMeta({ ...rig, constraints: patch
      ? rules.map(c => c.id === id ? { ...c, ...patch } : c)
      : rules.filter(c => c.id !== id) });
  };
  const changeOrder = (id: string, step: number) => {
    if (!rig || !canEdit || !evaluated) return;
    const zOrder = { ...evaluated.zOrder };
    if (step) zOrder[id] = (zOrder[id] ?? 0) + step;
    else delete zOrder[id];
    onUpdateRigMeta({ ...rig, keyframes: upsertRigKeyframe(keyframes, {
      frame: currentFrame, easing: 'easeInOut', bones: evaluated.poseDeltas,
      footPins: evaluated.footPins, ...activeKf, zOrder,
    }) });
  };
  const prevKf = [...keyframes].reverse().find((k) => k.frame < currentFrame) ?? null;
  const nextKf = keyframes.find((k) => k.frame > currentFrame) ?? null;
  const activeFootPin = selectedBone
    ? activeKf?.footPins?.find((p) => p.boneId === selectedBone.id)
    : undefined;
  const activeIk = selectedBone && rig
    ? rig.ikChains.find((c) => c.effectorBoneId === selectedBone.id)
    : undefined;

  const applyTemplate = (kind: 'humanoid' | 'quadruped' | 'empty') => {
    if (!canEdit) return;
    if (!rigGroupLayer) {
      onCreateRigGroup(kind);
      return;
    }
    const bounds = {
      minX: canvasWidth * 0.25,
      minY: canvasHeight * 0.1,
      width: canvasWidth * 0.5,
      height: canvasHeight * 0.8,
    };
    const tpl =
      kind === 'humanoid'
        ? createHumanoidRigTemplate(bounds)
        : kind === 'quadruped'
          ? createQuadrupedRigTemplate(bounds)
          : { bones: [], ikChains: [] };
    onUpdateRigMeta({
      enabled: true,
      template: kind === 'empty' ? 'custom' : kind,
      bones: tpl.bones,
      ikChains: tpl.ikChains,
      bindings: rig?.bindings ?? [],
      keyframes: [],
      showBones: true,
    });
    if (tpl.bones.length) onSelectBone(tpl.bones[0].id);
  };

  const commitPoseDeltas = (bones: Record<string, RigPoseBoneDelta>, nextFootPins = activeKf?.footPins) => {
    if (!rig || !canEdit) return;
    onUpdateRigMeta({
      ...rig,
      keyframes: upsertRigKeyframe(rig.keyframes, {
        frame: currentFrame,
        easing: activeKf?.easing ?? 'easeInOut',
        ...(activeKf?.bezier ? { bezier: activeKf.bezier } : {}),
        bones,
        ...(nextFootPins?.length ? { footPins: nextFootPins } : {}),
      }),
    });
  };

  const handleToggleFootPin = () => {
    if (!rig || !selectedBone || !evaluated || !canEdit) return;
    const poseBone = evaluated.pose.get(selectedBone.id);
    if (!poseBone) return;
    const curPins = (activeKf?.footPins ?? []).filter((p) => p.boneId !== selectedBone.id);
    const nextPins = activeFootPin?.locked
      ? curPins
      : [...curPins, { boneId: selectedBone.id, worldX: poseBone.tailX, worldY: poseBone.tailY, locked: true }];
    commitPoseDeltas(evaluated.poseDeltas, nextPins);
  };

  const handleToggleIk = () => {
    if (!rig || !selectedBone || !canEdit) return;
    if (activeIk) {
      onUpdateRigMeta({
        ...rig,
        ikChains: rig.ikChains.map((c) => (c.id === activeIk.id ? { ...c, enabled: !c.enabled } : c)),
      });
    } else {
      onUpdateRigMeta({
        ...rig,
        ikChains: [
          ...rig.ikChains,
          {
            id: `ik-${selectedBone.id}`,
            name: `${selectedBone.name} IK`,
            effectorBoneId: selectedBone.id,
            chainLength: 2,
            poleSign: 1,
            enabled: true,
          },
        ],
      });
    }
  };

  const handleFlipPole = () => {
    if (!rig || !activeIk || !canEdit) return;
    onUpdateRigMeta({
      ...rig,
      ikChains: rig.ikChains.map((c) =>
        c.id === activeIk.id ? { ...c, poleSign: c.poleSign === 1 ? -1 : 1 } : c
      ),
    });
  };

  const handleDeleteBone = () => {
    if (!rig || !selectedBone || !canEdit) return;
    const removed = new Set<string>([selectedBone.id]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const b of rig.bones) {
        if (b.parentId && removed.has(b.parentId) && !removed.has(b.id)) {
          removed.add(b.id);
          grew = true;
        }
      }
    }
    onUpdateRigMeta({
      ...rig,
      bones: rig.bones.filter((b) => !removed.has(b.id)),
      constraints: rig.constraints?.filter(c => !removed.has(c.boneId) && !removed.has(c.targetBoneId)),
      ikChains: rig.ikChains.filter((c) => !removed.has(c.effectorBoneId)),
      bindings: rig.bindings.filter((bd) => !bd.boneId || !removed.has(bd.boneId)),
    });
    onSelectBone(null);
  };

  const handleUpdateBoneLimit = (field: 'minAngle' | 'maxAngle', degStr: string) => {
    if (!rig || !selectedBone || !canEdit) return;
    const val = degStr.trim() === '' ? undefined : degToRad(Number(degStr));
    onUpdateRigMeta({
      ...rig,
      bones: rig.bones.map((b) => (b.id === selectedBone.id ? { ...b, [field]: val } : b)),
    });
  };

  const handleSavePose = () => {
    if (!rig || !evaluated) return;
    const preset = capturePosePreset(rig, evaluated.poseDeltas, poseName || `Pose ${userPoses.length + 1}`);
    setUserPoses(addPosePreset(preset));
    setPoseName('');
  };

  const handleApplyPose = (preset: RigPosePreset, mirrored: boolean) => {
    if (!rig || !canEdit) return;
    const used = mirrored ? mirrorPosePreset(preset) : preset;
    const mapped = applyPosePresetToRig(rig, used);
    commitPoseDeltas({ ...(evaluated?.poseDeltas ?? {}), ...mapped });
  };

  const handleExportPoses = () => {
    const blob = new Blob([JSON.stringify(userPoses, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'lumina-poses.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleImportPoses = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      setUserPoses(importPosePresetsJson(text));
    } catch {
      // ignore invalid file
    }
  };

  const handleBake = async () => {
    if (!rig || !canEdit || busy) return;
    const start = keyframes.length ? keyframes[0].frame : 0;
    const end = keyframes.length ? Math.max(keyframes[keyframes.length - 1].frame, timelineEndFrame) : timelineEndFrame;
    setBusy(true);
    try {
      await onBakeToCels(start, Math.max(start, end));
    } finally {
      setBusy(false);
    }
  };

  const allPoses = [...BUILTIN_POSE_PRESETS, ...userPoses];
  const skinnedBindings = rig?.bindings.filter((b) => b.mode === 'skinned') ?? [];

  return (
    <ToolWindow
      id="skeleton-rig-window"
      title={ts.title}
      onClose={onClose}
      initial={{ x: -24, y: 80, w: 316, h: 0 }}
      dataAttributes={{ 'data-testid': 'skeleton-rig-window' }}
    >
      <div className="flex max-h-[70vh] flex-col gap-2.5 overflow-y-auto p-2.5 text-xs text-neutral-200">
        {!rig || !rig.enabled ? (
          <div className="flex flex-col gap-2">
            <p className="text-[11px] leading-relaxed text-neutral-400">{ts.selectGroupHint}</p>
            <button
              type="button"
              data-testid="rig-template-humanoid"
              disabled={!canEdit}
              onClick={() => applyTemplate('humanoid')}
              className="flex items-center justify-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
            >
              <Bone className="h-3.5 w-3.5" />
              {ts.templateHumanoid}
            </button>
            <button
              type="button"
              data-testid="rig-template-quadruped"
              disabled={!canEdit}
              onClick={() => applyTemplate('quadruped')}
              className="flex items-center justify-center gap-1.5 rounded-lg border border-neutral-700 bg-neutral-800 px-3 py-1.5 text-xs hover:bg-neutral-700 disabled:opacity-50"
            >
              <Bone className="h-3.5 w-3.5" />
              {ts.templateQuadruped}
            </button>
            <button
              type="button"
              data-testid="rig-template-empty"
              disabled={!canEdit}
              onClick={() => applyTemplate('empty')}
              className="flex items-center justify-center gap-1.5 rounded-lg border border-neutral-700 bg-neutral-900 px-3 py-1.5 text-xs hover:bg-neutral-800 disabled:opacity-50"
            >
              <Plus className="h-3.5 w-3.5" />
              {ts.templateEmpty}
            </button>
          </div>
        ) : (
          <>
            {/* Mode bar */}
            <div className="flex items-center gap-1 rounded-lg bg-neutral-900 p-1">
              {(['build', 'pose', 'weight'] as RigToolMode[]).map((m) => (
                <button
                  key={m}
                  type="button"
                  data-testid={`rig-mode-${m}`}
                  onClick={() => onModeChange(m)}
                  className={`flex-1 rounded px-2 py-1 text-[11px] font-medium transition ${
                    mode === m ? 'bg-indigo-600 text-white' : 'text-neutral-300 hover:bg-neutral-800'
                  }`}
                >
                  {m === 'build' ? ts.modeBuild : m === 'pose' ? ts.modePose : ts.modeWeight}
                </button>
              ))}
              <button
                type="button"
                data-testid="rig-toggle-visible"
                onClick={() => onUpdateRigMeta({ ...rig, showBones: rig.showBones === false })}
                className="rounded p-1 text-neutral-300 hover:bg-neutral-800"
                title={ts.showBones}
              >
                {rig.showBones === false ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              </button>
            </div>

            {/* Sub-tabs */}
            <div className="flex border-b border-neutral-800 text-[11px]">
              {(['bones', 'bindings', 'poses'] as const).map((tb) => (
                <button
                  key={tb}
                  type="button"
                  data-testid={`rig-tab-${tb}`}
                  onClick={() => setTab(tb)}
                  className={`flex-1 border-b-2 px-2 py-1.5 font-medium transition ${
                    tab === tb
                      ? 'border-indigo-500 text-indigo-300'
                      : 'border-transparent text-neutral-400 hover:text-neutral-200'
                  }`}
                >
                  {tb === 'bones' ? ts.bonesTab : tb === 'bindings' ? ts.bindingsTab : ts.posesTab}
                </button>
              ))}
            </div>

            {tab === 'bones' && (
              <div className="flex flex-col gap-2">
                <fieldset disabled={!canEdit} className="space-y-1 rounded border border-neutral-700 p-2 text-[11px]">
                  <legend>{ts.constraints}</legend>
                  <div className="flex items-center gap-1">
                    <select aria-label={ts.sourceBone} className="min-w-0 flex-1 bg-neutral-800"
                      value={selectedBone?.id ?? ''} onChange={e => onSelectBone(e.target.value)}>
                      <option value="" disabled>{ts.sourceBone}</option>
                      {rig.bones.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
                    </select>
                    <span>→</span>
                    <select aria-label={ts.targetBone} className="min-w-0 flex-1 bg-neutral-800"
                      value={target?.id ?? ''} onChange={e => setTargetId(e.target.value)}>
                      {targets.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
                    </select>
                  </div>
                  <div className="flex gap-2">
                    <select className="flex-1 bg-neutral-800" value={kind}
                      onChange={e => setKind(e.target.value as RigConstraintKind)}>
                      <option value="aim">{ts.aim}</option>
                      <option value="scale">{ts.scale}</option>
                    </select>
                    <button type="button" data-testid="rig-add-constraint" disabled={!selectedBone || !target}
                      className="rounded bg-indigo-600 px-2 py-1 disabled:opacity-40" onClick={() => {
                        if (!selectedBone || !target) return;
                        onUpdateRigMeta({ ...rig, constraints: [...(rig.constraints ?? []), {
                          id: globalThis.crypto?.randomUUID?.() ?? `constraint-${Date.now()}`, kind, boneId: selectedBone.id,
                          targetBoneId: target.id, enabled: true, influence: 1,
                        }] });
                      }}>{ts.addConstraint}</button>
                  </div>
                  {rig.constraints?.map(rule => (
                    <div key={rule.id} className="border-t border-neutral-700 pt-1">
                      <label className="flex items-center gap-1">
                        <input type="checkbox" checked={rule.enabled}
                          onChange={e => changeConstraint(rule.id, { enabled: e.target.checked })} />
                        {rule.kind === 'aim' ? ts.aim : ts.scale}
                        <span className="truncate">{rig.bones.find(b => b.id === rule.boneId)?.name}
                          {' → '}{rig.bones.find(b => b.id === rule.targetBoneId)?.name}</span>
                      </label>
                      <div className="flex items-center gap-2">
                        <input type="range" min={0} max={100} className="min-w-0 flex-1"
                          aria-label={ts.influence} value={Math.round(rule.influence * 100)}
                          onChange={e => changeConstraint(rule.id, { influence: Number(e.target.value) / 100 })} />
                        {Math.round(rule.influence * 100)}%
                        <button type="button" title={ts.removeConstraint}
                          onClick={() => changeConstraint(rule.id)}><Trash2 className="h-3 w-3" /></button>
                      </div>
                    </div>
                  ))}
                </fieldset>
                {mode === 'weight' ? (
                  <div className="flex flex-col gap-2 rounded-lg border border-neutral-800 bg-neutral-900/70 p-2">
                    <div className="flex items-center gap-1">
                      {(['add', 'sub', 'smooth'] as WeightBrushMode[]).map((bm) => (
                        <button
                          key={bm}
                          type="button"
                          onClick={() => onWeightBrushChange({ ...weightBrush, mode: bm })}
                          className={`flex-1 rounded px-1.5 py-1 text-[11px] ${
                            weightBrush.mode === bm ? 'bg-amber-600 text-white' : 'bg-neutral-800 text-neutral-300'
                          }`}
                        >
                          <Paintbrush className="mr-0.5 inline h-3 w-3" />
                          {bm === 'add' ? ts.weightAdd : bm === 'sub' ? ts.weightSub : ts.weightSmooth}
                        </button>
                      ))}
                    </div>
                    <select
                      value={weightBrush.targetLayerId ?? skinnedBindings[0]?.layerId ?? ''}
                      onChange={(e) => onWeightBrushChange({ ...weightBrush, targetLayerId: e.target.value || null })}
                      className="rounded border border-neutral-700 bg-neutral-950 px-2 py-1 text-[11px] text-white"
                    >
                      {skinnedBindings.map((bd) => {
                        const l = childLayers.find((c) => c.id === bd.layerId);
                        return (
                          <option key={bd.layerId} value={bd.layerId}>
                            {l?.name ?? bd.layerId}
                          </option>
                        );
                      })}
                    </select>
                    <label className="flex items-center justify-between gap-2 text-[11px]">
                      <span>{ts.brushRadius}: {weightBrush.radius}px</span>
                      <input
                        type="range"
                        min={12}
                        max={200}
                        value={weightBrush.radius}
                        onChange={(e) => onWeightBrushChange({ ...weightBrush, radius: Number(e.target.value) })}
                        className="w-28 accent-indigo-500"
                      />
                    </label>
                    <label className="flex items-center justify-between gap-2 text-[11px]">
                      <span>{ts.brushStrength}: {Math.round(weightBrush.strength * 100)}%</span>
                      <input
                        type="range"
                        min={10}
                        max={100}
                        value={Math.round(weightBrush.strength * 100)}
                        onChange={(e) => onWeightBrushChange({ ...weightBrush, strength: Number(e.target.value) / 100 })}
                        className="w-28 accent-indigo-500"
                      />
                    </label>
                    <p className="text-[10px] text-neutral-400">{ts.weightHint}</p>
                  </div>
                ) : selectedBone ? (
                  <div className="flex flex-col gap-2 rounded-lg border border-neutral-800 bg-neutral-900/70 p-2">
                    <div className="flex items-center justify-between">
                      <span className="font-medium text-white">{selectedBone.name}</span>
                      <button
                        type="button"
                        disabled={!canEdit}
                        onClick={handleDeleteBone}
                        className="rounded p-1 text-rose-400 hover:bg-rose-500/20 disabled:opacity-40"
                        title={ts.deleteBone}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <div className="grid grid-cols-2 gap-1.5 text-[10px]">
                      <label className="flex flex-col gap-0.5 text-neutral-400">
                        {ts.angleMin}
                        <input
                          type="number"
                          className="rounded border border-neutral-700 bg-neutral-950 px-1.5 py-0.5 text-[11px] text-white"
                          value={selectedBone.minAngle !== undefined ? radToDeg(selectedBone.minAngle) : ''}
                          onChange={(e) => handleUpdateBoneLimit('minAngle', e.target.value)}
                          disabled={!canEdit}
                        />
                      </label>
                      <label className="flex flex-col gap-0.5 text-neutral-400">
                        {ts.angleMax}
                        <input
                          type="number"
                          className="rounded border border-neutral-700 bg-neutral-950 px-1.5 py-0.5 text-[11px] text-white"
                          value={selectedBone.maxAngle !== undefined ? radToDeg(selectedBone.maxAngle) : ''}
                          onChange={(e) => handleUpdateBoneLimit('maxAngle', e.target.value)}
                          disabled={!canEdit}
                        />
                      </label>
                    </div>
                    <div className="flex flex-wrap gap-1">
                      <button
                        type="button"
                        data-testid="rig-toggle-ik"
                        disabled={!canEdit}
                        onClick={handleToggleIk}
                        className={`rounded px-2 py-1 text-[10px] font-medium ${
                          activeIk?.enabled ? 'bg-amber-500 text-neutral-950' : 'border border-neutral-700 bg-neutral-800 text-neutral-200'
                        }`}
                      >
                        {ts.ikChain}
                      </button>
                      {activeIk?.enabled && (
                        <button
                          type="button"
                          disabled={!canEdit}
                          onClick={handleFlipPole}
                          className="rounded border border-neutral-700 bg-neutral-800 px-2 py-1 text-[10px] text-neutral-200 hover:bg-neutral-700"
                        >
                          {ts.flipBend}
                        </button>
                      )}
                      <button
                        type="button"
                        data-testid="rig-toggle-foot-pin"
                        disabled={!canEdit}
                        onClick={handleToggleFootPin}
                        className={`inline-flex items-center gap-1 rounded px-2 py-1 text-[10px] font-medium ${
                          activeFootPin?.locked ? 'bg-emerald-500 text-neutral-950' : 'border border-neutral-700 bg-neutral-800 text-neutral-200'
                        }`}
                      >
                        <Pin className="h-3 w-3" />
                        {ts.footPin}
                      </button>
                    </div>
                  </div>
                ) : (
                  <p className="text-[11px] text-neutral-400">{ts.noBoneSelected}</p>
                )}

                <p className="text-[10px] leading-relaxed text-neutral-400">
                  {mode === 'build' ? ts.buildHint : mode === 'pose' ? ts.poseHint : ts.weightHint}
                </p>
              </div>
            )}

            {tab === 'bindings' && (
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center gap-1 text-[11px]">
                  {ts.density}
                  {(['low', 'medium', 'high'] as const).map((density) => (
                    <button key={density} type="button" data-testid={`rig-mesh-density-${density}`}
                      disabled={!canEdit || busy} aria-pressed={(rig.meshDensity ?? 'medium') === density}
                      className="flex-1 rounded bg-neutral-800 py-1 aria-pressed:bg-indigo-600"
                      onClick={() => onUpdateRigMeta({ ...rig, meshDensity: density })}>
                      {ts[density]} {rigMeshGridSteps(density)}
                    </button>
                  ))}
                </div>
                <p className="text-[10px] text-neutral-400">
                  {ts.densityHint}
                </p>
                {skinError && <p role="alert">{ts.skinError}</p>}
                <p className="rounded bg-indigo-500/10 p-1.5 text-[10px] leading-relaxed text-indigo-200">
                  {ts.switchablePartHint}
                </p>
                {childLayers.map((child) => {
                  const bd = rig.bindings.find((b) => b.layerId === child.id);
                  const isFolder = child.layerType === 'group';
                  return (
                    <div
                      key={child.id}
                      className="flex flex-col gap-1 rounded-lg border border-neutral-800 bg-neutral-900/70 p-1.5"
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="truncate font-medium text-neutral-100">{child.name}</span>
                        {bd && (
                          <button
                            type="button"
                            disabled={!canEdit}
                            onClick={() => onUnbindLayer(child.id)}
                            className="rounded p-0.5 text-neutral-400 hover:text-rose-300"
                            title={ts.unbind}
                          >
                            <Unlink2 className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                      {bd && mode === 'pose' && (
                        <fieldset disabled={!canEdit} className="flex flex-wrap items-center gap-2 text-[10px]">
                          <span>{ts.zOrderTitle} {evaluated?.zOrder[child.id] ?? 0}</span>
                          <button type="button" data-testid={`rig-zorder-up-${child.id}`}
                            onClick={() => changeOrder(child.id, 1)}>{ts.moveForward}</button>
                          <button type="button" data-testid={`rig-zorder-down-${child.id}`}
                            onClick={() => changeOrder(child.id, -1)}>{ts.moveBackward}</button>
                          <button type="button" data-testid={`rig-zorder-reset-${child.id}`}
                            onClick={() => changeOrder(child.id, 0)}>{ts.resetOrder}</button>
                        </fieldset>
                      )}
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          disabled={!canEdit || !selectedBoneId}
                          onClick={() => selectedBoneId && onBindLayerRigid(child.id, selectedBoneId)}
                          className={`inline-flex flex-1 items-center justify-center gap-1 rounded px-1.5 py-0.5 text-[10px] ${
                            bd?.mode === 'rigid' ? 'bg-indigo-600 text-white' : 'border border-neutral-700 bg-neutral-800 text-neutral-200'
                          }`}
                        >
                          <Link2 className="h-2.5 w-2.5" />
                          {ts.bindRigid}
                        </button>
                        {!isFolder && (
                          <button
                            type="button"
                            disabled={!canEdit || busy || rig.bones.length === 0}
                            onClick={async () => {
                              setBusy(true);
                              try {
                                await onBindLayerSkinned(child.id);
                              } finally {
                                setBusy(false);
                              }
                            }}
                            className={`inline-flex flex-1 items-center justify-center gap-1 rounded px-1.5 py-0.5 text-[10px] ${
                              bd?.mode === 'skinned' ? 'bg-amber-600 text-white' : 'border border-neutral-700 bg-neutral-800 text-neutral-200'
                            }`}
                          >
                            {ts.bindSkinned}
                          </button>
                        )}
                        {bd?.mode === 'skinned' && (
                          <button
                            type="button"
                            disabled={!canEdit || busy}
                            onClick={async () => {
                              setBusy(true);
                              try {
                                setSkinError(false);
                                if (!rig.meshDensity || !bd.skinHash) {
                                  await onRecomputeWeights(child.id);
                                } else {
                                  const skin = await loadRigSkin(bd.skinHash);
                                  if (!skin) { setSkinError(true); return; }
                                  const skinHash = await storeRigSkin(rebuildRigSkinGrid(skin, rig, canvasWidth, canvasHeight));
                                  if (latestRig.current !== rig) return;
                                  onUpdateRigMeta({ ...rig, bindings: rig.bindings.map(binding =>
                                    binding === bd ? { ...binding, skinHash } : binding) });
                                }
                              } catch {
                                setSkinError(true);
                              } finally {
                                setBusy(false);
                              }
                            }}
                            className="rounded border border-neutral-700 bg-neutral-800 p-0.5 text-neutral-200 hover:bg-neutral-700"
                            title={ts.recomputeWeights}
                          >
                            <RefreshCw className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {tab === 'poses' && (
              <div className="flex flex-col gap-2">
                <div className="flex gap-1">
                  <input
                    type="text"
                    value={poseName}
                    onChange={(e) => setPoseName(e.target.value)}
                    placeholder={ts.poseNamePlaceholder}
                    className="min-w-0 flex-1 rounded border border-neutral-700 bg-neutral-950 px-2 py-1 text-[11px] text-white"
                  />
                  <button
                    type="button"
                    data-testid="rig-save-pose-btn"
                    onClick={handleSavePose}
                    className="rounded bg-indigo-600 px-2 py-1 text-[11px] font-medium text-white hover:bg-indigo-500"
                  >
                    {ts.savePose}
                  </button>
                </div>
                <div className="flex max-h-40 flex-col gap-1 overflow-y-auto">
                  {allPoses.map((p) => {
                    const isBuiltin = p.id.startsWith('builtin-');
                    const displayName =
                      p.id === 'builtin-stand' ? ts.defaultPoseStand
                        : p.id === 'builtin-wave' ? ts.defaultPoseWave
                        : p.id === 'builtin-step' ? ts.defaultPoseStep
                        : p.name;
                    return (
                      <div
                        key={p.id}
                        className="flex items-center gap-1 rounded border border-neutral-800 bg-neutral-900/70 px-2 py-1"
                      >
                        <span className="min-w-0 flex-1 truncate text-[11px]">{displayName}</span>
                        <button
                          type="button"
                          disabled={!canEdit}
                          onClick={() => handleApplyPose(p, false)}
                          className="rounded bg-neutral-800 px-1.5 py-0.5 text-[10px] hover:bg-indigo-600 hover:text-white"
                        >
                          {ts.applyPose}
                        </button>
                        <button
                          type="button"
                          disabled={!canEdit}
                          onClick={() => handleApplyPose(p, true)}
                          className="rounded bg-neutral-800 p-0.5 hover:bg-indigo-600 hover:text-white"
                          title={ts.mirrorPose}
                        >
                          <FlipHorizontal2 className="h-3 w-3" />
                        </button>
                        {!isBuiltin && (
                          <button
                            type="button"
                            onClick={() => setUserPoses(deletePosePreset(p.id))}
                            className="rounded p-0.5 text-rose-400 hover:bg-rose-500/20"
                            title={ts.deletePose}
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
                <div className="flex gap-1">
                  <button
                    type="button"
                    onClick={handleExportPoses}
                    className="inline-flex flex-1 items-center justify-center gap-1 rounded border border-neutral-700 bg-neutral-800 px-2 py-1 text-[10px] hover:bg-neutral-700"
                  >
                    <Download className="h-3 w-3" />
                    {ts.exportPoses}
                  </button>
                  <button
                    type="button"
                    onClick={() => fileRef.current?.click()}
                    className="inline-flex flex-1 items-center justify-center gap-1 rounded border border-neutral-700 bg-neutral-800 px-2 py-1 text-[10px] hover:bg-neutral-700"
                  >
                    <Upload className="h-3 w-3" />
                    {ts.importPoses}
                  </button>
                  <input ref={fileRef} type="file" accept=".json" className="hidden" onChange={handleImportPoses} />
                </div>
              </div>
            )}

            {/* Keyframe strip */}
            <div className="rounded-lg border border-neutral-800 bg-neutral-900/70 p-2">
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={!prevKf}
                  onClick={() => prevKf && onGoToFrame(prevKf.frame)}
                  className="rounded border border-neutral-700 bg-neutral-800 p-1 hover:bg-neutral-700 disabled:opacity-40"
                  title={ts.prevKeyframe}
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  data-testid="rig-add-key-btn"
                  disabled={!canEdit}
                  onClick={() => commitPoseDeltas(evaluated?.poseDeltas ?? {})}
                  className="inline-flex flex-1 items-center justify-center gap-1 rounded bg-indigo-600/90 px-2 py-1 text-[11px] font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
                >
                  <Diamond className="h-3 w-3" />
                  {activeKf ? ts.updateKeyframe : ts.addKeyframe}
                </button>
                <button
                  type="button"
                  data-testid="rig-del-key-btn"
                  disabled={!canEdit || !activeKf}
                  onClick={() =>
                    onUpdateRigMeta({ ...rig, keyframes: removeRigKeyframe(rig.keyframes, currentFrame) })
                  }
                  className="rounded border border-neutral-700 bg-neutral-800 p-1 text-rose-300 hover:bg-neutral-700 disabled:opacity-40"
                  title={ts.deleteKeyframe}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  disabled={!nextKf}
                  onClick={() => nextKf && onGoToFrame(nextKf.frame)}
                  className="rounded border border-neutral-700 bg-neutral-800 p-1 hover:bg-neutral-700 disabled:opacity-40"
                  title={ts.nextKeyframe}
                >
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
              {activeKf && (
                <div className="mt-2 border-t border-neutral-800 pt-2">
                  <KeyframeCurveEditor
                    mode="compact"
                    narrow
                    testIdPrefix="rig-kf"
                    easing={activeKf.easing}
                    bezier={activeKf.bezier}
                    disabled={!canEdit}
                    onChange={({ easing, bezier }) => {
                      onUpdateRigMeta({
                        ...rig,
                        keyframes: rig.keyframes.map((k) =>
                          k.frame === currentFrame
                            ? { ...k, easing, ...(easing === 'cubicBezier' && bezier ? { bezier } : { bezier: undefined }) }
                            : k
                        ),
                      });
                    }}
                  />
                </div>
              )}
            </div>

            <button
              type="button"
              data-testid="rig-bake-btn"
              disabled={!canEdit || busy || keyframes.length === 0}
              onClick={() => void handleBake()}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-600/20 px-3 py-1.5 text-[11px] font-medium text-emerald-200 hover:bg-emerald-600/30 disabled:opacity-50"
            >
              <Film className="h-3.5 w-3.5" />
              {bakeProgress ? `${ts.baking} (${bakeProgress.current}/${bakeProgress.total})` : ts.bakeToCels}
            </button>
          </>
        )}
      </div>
    </ToolWindow>
  );
};
