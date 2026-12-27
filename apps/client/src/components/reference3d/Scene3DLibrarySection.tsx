/**
 * M3 3D Assets & Dual-Track CC0 Scene Library UI inside Reference3DEditor:
 *  - 10 Anime & Stylized Body Archetypes + 7-Axis Parametric Body Shape Sliders
 *  - Anatomical Heads (Asaro / Anime), 15-Joint Articulated Hand (+6 gestures), Posable Cat (+5 poses), Manga Props
 *  - Track A: 6 Built-in Lightweight CC0 Scenes (1m = 1 unit, decomposable furniture, auto wall-cull & hide walls)
 *  - Track B: Online Free CC0 Scene Catalog (static JSON index + SHA-256 verification + IndexedDB cache)
 */
import React, { useEffect, useState } from 'react';
import {
  BrickWall,
  Building2,
  CheckCircle2,
  CloudDownload,
  EyeOff,
  Hand,
  Layers,
  PersonStanding,
  RefreshCw,
  Sliders,
  Trash2,
} from 'lucide-react';
import {
  catPoses,
  getVehicleSteerDeg, getVehicleWheelSpinDeg,
  isBikeVehicleProp, isCarVehicleProp, isVehicleProp,
  resetVehicleSubPose, setVehicleSteerDeg, setVehicleWheelSpinDeg,
  DEFAULT_BODY_SHAPE,
  HAND_POSES,
  MANNEQUIN_PRESETS,
  createMannequin,
  createProp,
  getPropParam,
  getPropParamDefs,
  hasPropParams,
  randomizeBookshelfSeed,
  resetPropParams,
  setPropParam,
  newObjectId,
  type MannequinBodyShape,
  type MannequinPresetId,
  type Obj3D,
  type PropKind,
  type Scene3D,
  type Vec3,
} from '../../engine/reference3d/scene3d';
import { scene3dStore, hasModel } from '../../engine/reference3d/scene3dStore';
import { BODY_ARCHETYPES, resolveBodyShape } from '../../engine/reference3d/animeBodies';
import { FIGURES, thumbnailOf } from '../../engine/reference3d/figures';
import { BUILTIN_SCENES, BUILTIN_SCENE_IDS, buildBuiltinSceneObjects, type BuiltinSceneId } from '../../engine/reference3d/sceneLibrary';
import {
  DEFAULT_CC0_CATALOG,
  downloadAndVerifyCC0Asset,
  fetchCC0Catalog,
  loadCustomCC0IndexUrl,
  saveCustomCC0IndexUrl,
  type CC0CatalogItem,
} from '../../engine/reference3d/cc0Catalog';
import { useI18n } from '../../context/I18nContext';

interface Props {
  scene: Scene3D;
  selected: Obj3D | null;
  inFront: (dist: number, offsetX?: number) => Vec3;
  onAddObject: (obj: Obj3D) => void;
  onUpdateSelected: (fn: (o: Obj3D) => void, checkpoint?: boolean) => void;
  onNotice: (msg: string) => void;
}

const ANATOMY_AND_MANGA_PROPS: ReadonlyArray<{ kind: PropKind; group: 'study' | 'manga' }> = [
  { kind: 'asaro_head', group: 'study' },
  { kind: 'anime_head', group: 'study' },
  { kind: 'hand_15joint', group: 'study' },
  { kind: 'posable_cat', group: 'study' },
  { kind: 'marble_bust', group: 'study' },
  { kind: 'lion_head', group: 'study' },
  { kind: 'cat_statue', group: 'study' },
  { kind: 'horse_statue', group: 'study' },
  { kind: 'car', group: 'manga' },
  { kind: 'van', group: 'manga' },
  { kind: 'sports_car', group: 'manga' },
  { kind: 'scooter', group: 'manga' },
  { kind: 'sportbike', group: 'manga' },
  { kind: 'katana', group: 'manga' },
  { kind: 'camera_prop', group: 'manga' },
  { kind: 'coffee_cup', group: 'manga' },
  { kind: 'school_bag', group: 'manga' },
  { kind: 'laptop', group: 'manga' },
  { kind: 'smartphone', group: 'manga' },
  { kind: 'umbrella', group: 'manga' },
  { kind: 'guitar', group: 'manga' },
  { kind: 'bench', group: 'manga' },
  { kind: 'street_lamp', group: 'manga' },
  { kind: 'school_desk', group: 'manga' },
  { kind: 'book_hardcover', group: 'manga' },
  { kind: 'book_paperback', group: 'manga' },
  { kind: 'book_open', group: 'manga' },
  { kind: 'desk_lamp', group: 'manga' },
  { kind: 'drawer_cabinet', group: 'manga' },
];

export function Slider({ testId, roomy, label, value, min, max, step, format, onChange }: {
  testId?: string; roomy?: boolean; label: string; value: number; min: number; max: number; step: number; format: (v: number) => string; onChange: (v: number) => void;
}) {
  return (
    <label className="block">
      <span className="flex items-center justify-between opacity-80">
        <span>{label}</span><span className="font-mono opacity-75">{format(value)}</span>
      </span>
      <input type="range" data-testid={testId} className={roomy ? "h-4 w-full cursor-pointer [@media(pointer:coarse)]:h-8" : "h-1.5 w-full cursor-pointer"} min={min} max={max} step={step} value={value} aria-label={label}
        onPointerDown={() => scene3dStore.checkpoint()}
        onChange={(e) => onChange(parseFloat(e.target.value))} />
    </label>
  );
}

const degrees = (value: number) => `${Math.round(value)}°`;

export function PropParamControls({ selected, onUpdateSelected, testPrefix = 'r3d-prop' }: {
  selected: Props['selected'];
  onUpdateSelected: Props['onUpdateSelected'];
  testPrefix?: string;
}) {
  const labels = useI18n().t.reference3d.propParams;
  if (!selected || !hasPropParams(selected)) return null;
  const button = 'min-h-6 rounded bg-black/20 px-2 hover:bg-indigo-500/30 [@media(pointer:coarse)]:h-8 aria-pressed:bg-indigo-600 aria-pressed:text-white';
  return (
    <div className="space-y-1.5 border-t border-neutral-800 pt-1.5 text-[11px]" data-testid={`${testPrefix}-controls`}>
      <div className="font-medium opacity-80">{labels.title}</div>
      {getPropParamDefs(selected.prop).map(({ key, min, max, step, discrete, options, unit }) => {
        const label = labels.params[key as keyof typeof labels.params];
        const value = getPropParam(selected, key);
        const id = `${testPrefix}-${key}`;
        if (key === 'bookSeed') return (
          <button key={key} type="button" className={`${button} w-full`} data-testid={id}
            onClick={() => onUpdateSelected(randomizeBookshelfSeed, true)}>
            {labels.shuffleLayout} <span className="font-mono" title={label}>#{value}</span>
          </button>
        );
        const toggle = discrete && min === 0 && max === 1 && step === 1 && !options;
        if (options || toggle) {
          const choices = options?.map((option) => labels.options[option as keyof typeof labels.options])
            ?? [labels.off, labels.on];
          return (
            <div key={key} role="group" aria-label={label} className="space-y-1">
              <div className="opacity-80">{label}</div>
              <div className="flex flex-wrap gap-1">
                {choices.map((choice, i) => (
                  <button key={i} type="button" data-testid={`${id}-${i}`} className={`${button} flex-1 whitespace-nowrap`}
                    aria-pressed={value === min + i * step}
                    onClick={() => onUpdateSelected((o) => setPropParam(o, key, min + i * step), true)}>
                    {choice}
                  </button>
                ))}
              </div>
            </div>
          );
        }
        return (
          <Slider key={key} roomy testId={id} label={label} min={min} max={max} step={step} value={value}
            format={(v) => unit === '%' ? `${Math.round(v * 100)}%` : unit === 'deg' ? degrees(v)
              : unit === 'm' ? `${Math.round(v * 100)} cm` : String(Math.round(v))}
            onChange={(v) => onUpdateSelected((o) => setPropParam(o, key, v), false)} />
        );
      })}
      <button type="button" className={`${button} w-full`} data-testid={`${testPrefix}-reset`}
        onClick={() => onUpdateSelected(resetPropParams, true)}>
        {labels.reset}
      </button>
    </div>
  );
}

export function VehicleControls({ selected, onUpdateSelected, testPrefix = 'r3d-vehicle' }: {
  selected: Obj3D;
  onUpdateSelected: Props['onUpdateSelected'];
  testPrefix?: string;
}) {
  const labels = useI18n().t.reference3d.vehicleControls;
  const limit = isCarVehicleProp(selected.prop) ? 38 : 42;
  return (
    <div className="space-y-1.5 border-t border-neutral-800 pt-1.5 text-[11px]" data-testid={`${testPrefix}-controls`}>
      <div className="font-medium opacity-80">{labels.title}</div>
      <Slider roomy testId={`${testPrefix}-steer`} label={isBikeVehicleProp(selected.prop) ? labels.handlebarSteer : labels.frontSteer}
        min={-limit} max={limit} step={1} format={degrees} value={getVehicleSteerDeg(selected)}
        onChange={(v) => onUpdateSelected((o) => setVehicleSteerDeg(o, v), false)} />
      <Slider roomy testId={`${testPrefix}-wheel-spin`} label={labels.wheelSpin}
        min={-360} max={360} step={1} format={degrees} value={getVehicleWheelSpinDeg(selected)}
        onChange={(v) => onUpdateSelected((o) => setVehicleWheelSpinDeg(o, v), false)} />
      <button type="button" data-testid={`${testPrefix}-reset`}
        className="h-6 w-full rounded bg-black/20 px-2 hover:bg-indigo-500/30 [@media(pointer:coarse)]:h-8"
        onClick={() => onUpdateSelected((o) => resetVehicleSubPose(o), true)}>
        {labels.reset}
      </button>
    </div>
  );
}

export const Scene3DLibrarySection: React.FC<Props> = ({
  scene,
  selected,
  inFront,
  onAddObject,
  onUpdateSelected,
  onNotice,
}) => {
  const { t, language } = useI18n();
  const r3 = t.reference3d;
  const [tab, setTab] = useState<'bodies' | 'study' | 'scenes' | 'online'>('bodies');
  const [showShapeSliders, setShowShapeSliders] = useState(false);

  // Online CC0 catalog state (Track B)
  const [catalogItems, setCatalogItems] = useState<CC0CatalogItem[]>(DEFAULT_CC0_CATALOG.items);
  const [customIndexUrl, setCustomIndexUrl] = useState(() => loadCustomCC0IndexUrl());
  const [loadingCatalog, setLoadingCatalog] = useState(false);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [cachedHashes, setCachedHashes] = useState<Record<string, boolean>>({});

  const refreshCatalog = async (urlOverride?: string) => {
    setLoadingCatalog(true);
    try {
      const { catalog } = await fetchCC0Catalog(urlOverride);
      setCatalogItems(catalog.items);
      const map: Record<string, boolean> = {};
      for (const it of catalog.items) {
        if (it.sha256) map[it.sha256] = await hasModel(it.sha256);
      }
      setCachedHashes(map);
    } catch (err) {
      onNotice(err instanceof Error ? err.message : r3.cc0CatalogLoadFailed);
    } finally {
      setLoadingCatalog(false);
    }
  };

  useEffect(() => {
    if (tab === 'online') void refreshCatalog();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  const presetLabel = (id: MannequinPresetId) => (r3.bodyPresets as Record<string, string> | undefined)?.[id] ?? id;
  const sceneLabel = (id: BuiltinSceneId) => (r3.builtinScenes as Record<string, string> | undefined)?.[id] ?? id;
  const propLabel = (k: PropKind) => (r3.props as Record<string, string>)[k] ?? k;

  const spawnOrSwitchArchetype = (presetId: MannequinPresetId) => {
    const label = presetLabel(presetId);
    if (selected?.kind === 'mannequin') {
      onUpdateSelected((o) => {
        o.mannequinPreset = presetId;
        o.name = label;
      });
    } else {
      onAddObject(createMannequin(inFront(3.8), label, presetId));
    }
  };

  const spawnNewArchetype = (presetId: MannequinPresetId) => {
    onAddObject(createMannequin(inFront(3.8, 0.7), presetLabel(presetId), presetId));
  };

  const loadBuiltinScene = (id: BuiltinSceneId, replaceExistingScene: boolean) => {
    const built = buildBuiltinSceneObjects(id);
    scene3dStore.update((d) => {
      const keep = replaceExistingScene
        ? d.objects.filter((o) => !o.sceneGroupId)
        : d.objects;
      d.objects = [...keep, ...built.objects];
      d.autoHideWalls = built.def.autoHideWalls;
      d.wallsHidden = false;
      d.overlay.visible = true;
      // Frame camera comfortably for the loaded scene
      if (typeof built.def.camera.x === 'number') d.camera.x = built.def.camera.x;
      if (typeof built.def.camera.z === 'number') d.camera.z = built.def.camera.z;
      if (typeof built.def.camera.height === 'number') d.camera.height = built.def.camera.height;
      if (typeof built.def.camera.yaw === 'number') d.camera.lens.yaw = built.def.camera.yaw;
      if (typeof built.def.camera.pitch === 'number') d.camera.lens.pitch = built.def.camera.pitch;
      if (typeof built.def.camera.fov === 'number') d.camera.lens.fov = built.def.camera.fov;
      // Place any existing mannequin cleanly on the scene's character mark
      const firstMannequin = d.objects.find((o) => o.kind === 'mannequin');
      if (firstMannequin) {
        firstMannequin.position = [...built.def.characterPos];
      }
    });
    onNotice(`${r3.sceneLoadedNotice}: ${sceneLabel(id)} (${built.objects.length})`);
  };

  const removeActiveSceneGroups = () => {
    scene3dStore.update((d) => {
      d.objects = d.objects.filter((o) => !o.sceneGroupId);
      d.wallsHidden = false;
    });
  };

  const handleDownloadCC0 = async (item: CC0CatalogItem) => {
    if (!item.downloadUrl || !item.sha256) {
      onNotice(r3.cc0IndexOnlyHint);
      return;
    }
    setDownloadingId(item.id);
    try {
      const stored = await downloadAndVerifyCC0Asset(item);
      setCachedHashes((m) => ({ ...m, [stored.hash]: true }));
      const s = item.scaleToMeters ?? 1;
      const obj: Obj3D = {
        id: newObjectId(),
        kind: 'model',
        name: language.startsWith('zh') && item.nameZh ? item.nameZh : language === 'ja-JP' && item.nameJa ? item.nameJa : item.name,
        modelHash: stored.hash,
        modelFormat: item.format,
        position: inFront(4.2),
        rotation: [0, 0, 0],
        scale: [s, s, s],
        color: '#c8ccd4',
        visible: true,
      };
      onAddObject(obj);
      onNotice(r3.cc0DownloadVerified);
    } catch (err) {
      onNotice(err instanceof Error ? err.message : r3.importFailed);
    } finally {
      setDownloadingId(null);
    }
  };

  const shape = resolveBodyShape(selected?.bodyShape);
  const hasSceneNodes = scene.objects.some((o) => Boolean(o.sceneGroupId));
  const hasWalls = scene.objects.some((o) => Boolean(o.wallRole));

  const tabBtn = (active: boolean) =>
    `flex-1 inline-flex h-6 min-w-0 items-center justify-center gap-1 whitespace-nowrap rounded-md px-1 text-[10px] font-medium transition ${
      active ? 'bg-indigo-500 text-white shadow-sm' : 'opacity-75 hover:bg-black/15 hover:opacity-100'
    }`;

  return (
    <div className="space-y-2 rounded-lg border border-neutral-800 bg-black/10 p-2" data-testid="r3d-cc0-library">
      {/* Sub-tabs */}
      <div className="flex gap-1 rounded-lg bg-black/15 p-0.5">
        <button type="button" className={tabBtn(tab === 'bodies')} onClick={() => setTab('bodies')} data-testid="r3d-lib-tab-bodies">
          <PersonStanding className="h-3 w-3" />
          <span>{r3.libTabBodies}</span>
        </button>
        <button type="button" className={tabBtn(tab === 'study')} onClick={() => setTab('study')} data-testid="r3d-lib-tab-study">
          <Hand className="h-3 w-3" />
          <span>{r3.libTabStudyProps}</span>
        </button>
        <button type="button" className={tabBtn(tab === 'scenes')} onClick={() => setTab('scenes')} data-testid="r3d-lib-tab-scenes">
          <Building2 className="h-3 w-3" />
          <span>{r3.libTabScenes}</span>
        </button>
        <button type="button" className={tabBtn(tab === 'online')} onClick={() => setTab('online')} data-testid="r3d-lib-tab-online">
          <CloudDownload className="h-3 w-3" />
          <span>{r3.libTabOnlineCC0}</span>
        </button>
      </div>

      {/* Tab 1: 10 Anime Body Archetypes + 7-axis parametric bodyShape sliders */}
      {tab === 'bodies' && (
        <div className="space-y-2">
          <div className="grid grid-cols-2 gap-1" data-testid="r3d-body-archetype-grid">
            {MANNEQUIN_PRESETS.map((id) => {
              const height = FIGURES[id]?.height ?? BODY_ARCHETYPES[id].targetHeight;
              const isCurrent = selected?.kind === 'mannequin' && (selected.mannequinPreset ?? 'block_figure') === id;
              return (
                <div
                  key={id}
                  className={`flex items-center justify-between gap-1 rounded-md border px-1.5 py-1 text-[10px] transition ${
                    isCurrent
                      ? 'border-indigo-400 bg-indigo-500/20 font-semibold'
                      : 'border-neutral-800 bg-black/10 hover:border-indigo-400/50'
                  }`}
                >
                  <button
                    type="button"
                    data-testid={`r3d-body-preset-${id}`}
                    onClick={() => spawnOrSwitchArchetype(id)}
                    className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                    title={presetLabel(id)}
                  >
                    <img src={thumbnailOf(id)} alt="" loading="lazy" draggable={false} className="h-14 w-9 shrink-0 object-contain" />
                    <span className="min-w-0">
                      <span className="line-clamp-2 leading-tight">{presetLabel(id)}</span>
                      <span className="block text-[9px] opacity-60">{height.toFixed(2)} m</span>
                    </span>
                  </button>
                  <button
                    type="button"
                    data-testid={`r3d-body-add-${id}`}
                    onClick={() => spawnNewArchetype(id)}
                    title={r3.addAsNewMannequin}
                    className="h-5 w-5 shrink-0 rounded bg-black/20 text-[11px] font-bold hover:bg-indigo-500 hover:text-white"
                  >
                    +
                  </button>
                </div>
              );
            })}
          </div>

          {selected?.kind === 'mannequin' && (
            <div className="space-y-1.5 border-t border-neutral-800 pt-1.5">
              <button
                type="button"
                data-testid="r3d-body-shape-toggle"
                onClick={() => setShowShapeSliders((v) => !v)}
                className="flex w-full items-center justify-between rounded px-1 py-0.5 text-[10px] font-medium hover:bg-black/15"
              >
                <span className="inline-flex items-center gap-1">
                  <Sliders className="h-3 w-3 text-indigo-400" />
                  {r3.bodyShapeTitle}
                </span>
                <span className="opacity-65">{showShapeSliders ? '▾' : '▸'}</span>
              </button>
              {showShapeSliders && (
                <div className="space-y-1 rounded-md bg-black/15 p-1.5" data-testid="r3d-body-shape-sliders">
                  {(
                    [
                      ['height', r3.shapeHeight, 0.75, 1.25],
                      ['headScale', r3.shapeHeadScale, 0.7, 1.5],
                      ['shoulderWidth', r3.shapeShoulderWidth, 0.7, 1.4],
                      ['chestDepth', r3.shapeChestDepth, 0.6, 1.5],
                      ['waistWidth', r3.shapeWaistWidth, 0.65, 1.35],
                      ['hipWidth', r3.shapeHipWidth, 0.7, 1.45],
                      ['limbThickness', r3.shapeLimbThickness, 0.7, 1.4],
                    ] as Array<[keyof MannequinBodyShape, string, number, number]>
                  ).map(([key, label, min, max]) => (
                    <label key={key} className="flex items-center gap-1.5 text-[10px]">
                      <span className="w-16 shrink-0 truncate opacity-80">{label}</span>
                      <input
                        type="range"
                        min={min}
                        max={max}
                        step={0.02}
                        value={shape[key]}
                        data-testid={`r3d-shape-${key}`}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          onUpdateSelected((o) => {
                            o.bodyShape = { ...(o.bodyShape ?? {}), [key]: v };
                          }, false);
                        }}
                        className="h-1.5 flex-1 accent-indigo-500"
                      />
                      <span className="w-9 text-right tabular-nums opacity-75">{Math.round(shape[key] * 100)}%</span>
                    </label>
                  ))}
                  <button
                    type="button"
                    onClick={() => onUpdateSelected((o) => { o.bodyShape = { ...DEFAULT_BODY_SHAPE }; })}
                    className="w-full rounded bg-black/20 py-0.5 text-[10px] opacity-80 hover:bg-black/30 hover:opacity-100"
                  >
                    {r3.resetBodyShape}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Tab 2: Heads, 15-joint Hand, Posable Cat & High-Frequency Manga Props */}
      {tab === 'study' && (
        <div className="space-y-2">
          <div className="grid grid-cols-[repeat(auto-fill,minmax(64px,1fr))] gap-1" data-testid="r3d-study-props-grid">
            {ANATOMY_AND_MANGA_PROPS.map(({ kind, group }) => (
              <button
                key={kind}
                type="button"
                data-testid={`r3d-spawn-prop-${kind}`}
                onClick={() => onAddObject(createProp(kind, inFront(kind.includes('head') || kind === 'hand_15joint' ? 2.2 : 3.8), propLabel(kind)))}
                title={propLabel(kind)}
                className={`flex min-w-0 flex-col items-center gap-0.5 rounded-md border p-1 text-[10px] transition ${
                  group === 'study'
                    ? 'border-indigo-400/40 bg-indigo-500/15 hover:bg-indigo-500/30'
                    : 'border-neutral-800 bg-black/15 hover:bg-black/25'
                }`}
              >
                <img src={thumbnailOf(kind)} alt="" loading="lazy" draggable={false} className="h-11 w-11 object-contain" />
                <span className="line-clamp-2 w-full text-center leading-tight">{propLabel(kind)}</span>
              </button>
            ))}
          </div>

          {/* Sub-poses when 15-joint hand or posable cat is selected */}
          {selected?.prop === 'hand_15joint' && (
            <div className="space-y-1 border-t border-neutral-800 pt-1.5" data-testid="r3d-hand-pose-presets">
              <div className="text-[10px] font-medium opacity-80">{r3.handGesturePresets}</div>
              <div className="flex flex-wrap gap-1">
                {Object.keys(HAND_POSES).map((pid) => (
                  <button
                    key={pid}
                    type="button"
                    data-testid={`r3d-hand-pose-${pid}`}
                    onClick={() => onUpdateSelected((o) => { o.subPose = JSON.parse(JSON.stringify(HAND_POSES[pid])); })}
                    className="h-6 rounded bg-black/20 px-2 text-[10px] hover:bg-indigo-500/30"
                  >
                    {(r3.handPoses as Record<string, string> | undefined)?.[pid] ?? pid}
                  </button>
                ))}
              </div>
            </div>
          )}
          {selected?.prop === 'posable_cat' && (
            <div className="space-y-1 border-t border-neutral-800 pt-1.5" data-testid="r3d-cat-pose-presets">
              <div className="text-[10px] font-medium opacity-80">{r3.catPosePresets}</div>
              <div className="flex flex-wrap gap-1">
                {Object.keys(catPoses(selected)).map((pid) => (
                  <button
                    key={pid}
                    type="button"
                    data-testid={`r3d-cat-pose-${pid}`}
                    onClick={() => onUpdateSelected((o) => { o.subPose = JSON.parse(JSON.stringify(catPoses(o)[pid])); })}
                    className="h-6 rounded bg-black/20 px-2 text-[10px] hover:bg-indigo-500/30"
                  >
                    {(r3.catPoses as Record<string, string> | undefined)?.[pid] ?? pid}
                  </button>
                ))}
              </div>
            </div>
          )}
          <PropParamControls selected={selected} onUpdateSelected={onUpdateSelected} />
          {selected?.kind === 'prop' && isVehicleProp(selected.prop) && (
            <VehicleControls selected={selected} onUpdateSelected={onUpdateSelected} />
          )}
        </div>
      )}

      {/* Tab 3: Track A — 6 Built-in Lightweight CC0 Scenes (1m = 1 unit, decomposable + auto hide walls) */}
      {tab === 'scenes' && (
        <div className="space-y-2">
          <div className="grid grid-cols-2 gap-1.5" data-testid="r3d-builtin-scenes-grid">
            {BUILTIN_SCENE_IDS.map((id) => {
              const def = BUILTIN_SCENES[id];
              return (
                <button
                  key={id}
                  type="button"
                  data-testid={`r3d-load-scene-${id}`}
                  onClick={() => loadBuiltinScene(id, true)}
                  className="flex flex-col items-start gap-0.5 rounded-md border border-neutral-800 bg-black/15 p-1.5 text-left transition hover:border-indigo-400 hover:bg-indigo-500/15"
                >
                  <span className="text-[11px] font-medium">{sceneLabel(id)}</span>
                  <span className="text-[9px] opacity-65">CC0 · {def.nodeCount} {r3.decomposableParts}</span>
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-1 border-t border-neutral-800 pt-1.5">
            <button
              type="button"
              data-testid="r3d-panel-auto-hide-walls"
              disabled={!hasWalls}
              onClick={() => scene3dStore.update((d) => { d.autoHideWalls = !d.autoHideWalls; })}
              className={`inline-flex h-6 items-center gap-1 rounded px-2 text-[10px] transition disabled:opacity-40 ${
                scene.autoHideWalls ? 'bg-emerald-500/25 text-emerald-300 ring-1 ring-emerald-400/50' : 'bg-black/20'
              }`}
            >
              <BrickWall className="h-3 w-3" />
              {r3.autoHideWalls}
            </button>
            <button
              type="button"
              data-testid="r3d-panel-hide-walls"
              disabled={!hasWalls}
              onClick={() => scene3dStore.update((d) => { d.wallsHidden = !d.wallsHidden; })}
              className={`inline-flex h-6 items-center gap-1 rounded px-2 text-[10px] transition disabled:opacity-40 ${
                scene.wallsHidden ? 'bg-amber-500/25 text-amber-200 ring-1 ring-amber-400/50' : 'bg-black/20'
              }`}
            >
              <EyeOff className="h-3 w-3" />
              {r3.hideWalls}
            </button>
            {hasSceneNodes && (
              <button
                type="button"
                data-testid="r3d-panel-clear-scene"
                onClick={removeActiveSceneGroups}
                className="ml-auto inline-flex h-6 items-center gap-1 rounded bg-rose-500/20 px-2 text-[10px] text-rose-200 hover:bg-rose-500/35"
              >
                <Trash2 className="h-3 w-3" />
                {r3.clearSceneGroup}
              </button>
            )}
          </div>
          <p className="text-[10px] opacity-65">{r3.sceneDecomposableTip}</p>
        </div>
      )}

      {/* Tab 4: Track B — Online Free CC0 Catalog (Static JSON + SHA-256 + IndexedDB cache) */}
      {tab === 'online' && (
        <div className="space-y-2" data-testid="r3d-online-cc0-panel">
          <div className="flex items-center gap-1">
            <input
              type="url"
              value={customIndexUrl}
              onChange={(e) => setCustomIndexUrl(e.target.value)}
              placeholder={r3.cc0CustomIndexPlaceholder}
              className="h-6 min-w-0 flex-1 rounded border border-current/20 bg-black/20 px-1.5 text-[10px] outline-none"
            />
            <button
              type="button"
              disabled={loadingCatalog}
              onClick={() => {
                saveCustomCC0IndexUrl(customIndexUrl);
                void refreshCatalog(customIndexUrl);
              }}
              className="inline-flex h-6 items-center gap-1 rounded bg-indigo-500/25 px-2 text-[10px] hover:bg-indigo-500/40"
            >
              <RefreshCw className={`h-3 w-3 ${loadingCatalog ? 'animate-spin' : ''}`} />
              {r3.cc0Refresh}
            </button>
          </div>

          <div className="max-h-40 space-y-1 overflow-y-auto">
            {catalogItems.map((it) => {
              const title = language.startsWith('zh') && it.nameZh ? it.nameZh : language === 'ja-JP' && it.nameJa ? it.nameJa : it.name;
              const isCached = Boolean(it.sha256 && cachedHashes[it.sha256]);
              const canDownload = Boolean(it.downloadUrl && it.sha256);
              return (
                <div key={it.id} className="flex items-center justify-between gap-1.5 rounded-md border border-neutral-800 bg-black/15 px-2 py-1 text-[10px]">
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium">{title}</div>
                    <div className="truncate text-[9px] opacity-65">
                      {it.source} · {it.license} · {it.bytes > 0 ? `${(it.bytes / 1024 / 1024).toFixed(1)}MB` : 'GLB'}
                    </div>
                  </div>
                  {canDownload ? (
                    <button
                      type="button"
                      disabled={downloadingId === it.id}
                      onClick={() => void handleDownloadCC0(it)}
                      className="inline-flex h-6 shrink-0 items-center gap-1 rounded bg-indigo-500/25 px-2 text-[10px] hover:bg-indigo-500/40"
                    >
                      {isCached ? <CheckCircle2 className="h-3 w-3 text-emerald-300" /> : <CloudDownload className="h-3 w-3" />}
                      {isCached ? r3.cc0InsertCached : r3.cc0Download}
                    </button>
                  ) : (
                    <span className="inline-flex shrink-0 items-center gap-1 rounded bg-black/20 px-1.5 py-0.5 text-[9px] opacity-75">
                      <Layers className="h-2.5 w-2.5" />
                      CC0
                    </span>
                  )}
                </div>
              );
            })}
          </div>
          <p className="text-[9px] opacity-65">{r3.cc0Sha256Notice}</p>
        </div>
      )}
    </div>
  );
};
