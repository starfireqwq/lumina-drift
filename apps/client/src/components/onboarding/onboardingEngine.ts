import { useSyncExternalStore } from 'react';
import type { Translations } from '../../locales/types';

export const moduleIds = ['quickStart', 'canvasBasics', 'layersEffects', 'foil2d', 'animationFlow', 'perspective3d', 'uniqueFeatures'] as const;
export type OnboardingModuleId = typeof moduleIds[number];
type Lesson = keyof Translations['onboarding']['lessons'];
type Interaction = 'info' | 'draw' | 'foil-tilt' | 'mask-paint' | 'quickshape' | 'anim-draw' | 'action'
  | 'rig-pose' | 'camera-pan' | 'perspective-draw' | 'perspective-3d';
export interface OnboardingStepDef {
  id: string;
  moduleId: OnboardingModuleId;
  interaction: Interaction;
  practiceScene: Lesson;
  minStrokeDistancePx?: number;
  targetSelector?: string;
  titleKey: Lesson;
  bodyKey: Lesson;
  taskPromptKey: Lesson;
  tipKey: Lesson;
}
const outlines: Record<OnboardingModuleId, Lesson[]> = {
  quickStart: ['setup', 'stroke', 'mask', 'tilt', 'overview'],
  canvasBasics: ['setup', 'bars', 'stroke', 'fill'],
  layersEffects: ['layers', 'styles', 'mask'],
  foil2d: ['foil', 'tilt', 'export'],
  animationFlow: ['keys', 'between', 'paint', 'play', 'skeletonRig', 'camera2d'],
  perspective3d: ['perspectiveRuler', 'perspective3d', 'space'],
  uniqueFeatures: ['shape', 'reference', 'room'],
};
const interactions: Partial<Record<Lesson, Interaction>> = {
  stroke: 'draw', fill: 'action', mask: 'mask-paint', foil: 'draw', tilt: 'foil-tilt',
  skeletonRig: 'rig-pose', camera2d: 'camera-pan', perspectiveRuler: 'perspective-draw', perspective3d: 'perspective-3d',
  keys: 'anim-draw', between: 'action', paint: 'action', play: 'action', shape: 'quickshape',
};
const targets: Partial<Record<Lesson, string>> = {
  skeletonRig: 'layer-add-group', camera2d: 'timeline-xsheet-btn', perspective3d: 'layer-add-3d',
  setup: 'touch-mode-top-bar', bars: 'brush-sliders-grip', stroke: 'brush-side-sliders',
  layers: 'layer-add-raster', styles: 'layer-open-properties', mask: 'layer-add-adjustment',
  tilt: 'foil-motion', export: 'foil-motion-preset', keys: 'timeline-xsheet-btn',
  between: 'timeline-xsheet-btn', play: 'timeline-playback-speed', space: 'layer-add-3d',
};
export function getOnboardingSteps(moduleId: OnboardingModuleId): OnboardingStepDef[] {
  return outlines[moduleId].map(key => ({
    moduleId, id: moduleId + '.' + key, interaction: interactions[key] ?? 'info',
    practiceScene: key, titleKey: key, bodyKey: key, taskPromptKey: key, tipKey: key,
    minStrokeDistancePx: 18,
    targetSelector: targets[key] ? '[data-testid="' + targets[key] + '"]' : undefined,
  }));
}
export interface OnboardingState {
  completedModules: OnboardingModuleId[];
  completedSteps: string[];
  inviteDismissed: boolean;
  inviteSnoozedUntil: number;
  lastModuleId: OnboardingModuleId | null;
}
const storageKey = 'atelier_onboarding_state_v1';
const empty = (): OnboardingState => ({
  completedModules: [], completedSteps: [], inviteDismissed: false, inviteSnoozedUntil: 0, lastModuleId: null,
});
function readProgress(): OnboardingState {
  try {
    const data = JSON.parse(localStorage.getItem(storageKey) || 'null');
    if (!data) return empty();
    // The space lesson moved in v1. Keep earned module badges and transfer its step credit.
    const completed = new Set<string>(Array.isArray(data.completedSteps) ? data.completedSteps : []);
    if (completed.has('uniqueFeatures.space')) completed.add('perspective3d.space');
    return {
      completedModules: moduleIds.filter(id => data.completedModules?.includes(id)),
      completedSteps: moduleIds.flatMap(getOnboardingSteps).map(s => s.id).filter(id => completed.has(id)),
      inviteDismissed: data.inviteDismissed === true,
      inviteSnoozedUntil: Number(data.inviteSnoozedUntil) || 0,
      lastModuleId: moduleIds.includes(data.lastModuleId) ? data.lastModuleId : null,
    };
  } catch { return empty(); }
}
export function shouldShowFirstRunOnboardingInvite(state: OnboardingState,
  ctx: { isOfflineCanvas: boolean; hasInviteLink: boolean; isModalOpen: boolean }, now = Date.now()) {
  return ctx.isOfflineCanvas && !ctx.hasInviteLink && !ctx.isModalOpen && !state.inviteDismissed &&
    state.inviteSnoozedUntil <= now && !state.completedModules.includes('quickStart');
}
export function isOnboardingStepUnlocked(step: OnboardingStepDef, stepCompleted: boolean) {
  return step.interaction === 'info' || stepCompleted === true;
}
export type Point = { x: number; y: number };
export function evaluatePracticeStrokeProgress(points: readonly Point[], minDistancePx = 18) {
  let distance = 0;
  for (let i = 1; i < points.length; i++) {
    distance += Math.hypot(points[i].x - points[i-1].x, points[i].y - points[i-1].y);
    if (distance >= minDistancePx) return true;
  }
  return false;
}
export function evaluateRigPoseProgress(dx: number, dy: number, minPx = 22): boolean {
  return Math.hypot(dx, dy) >= minPx;
}
export function evaluateCameraPanProgress(dx: number, dy: number, scaleDelta: number, rotDeltaDeg: number): boolean {
  return Math.hypot(dx, dy) >= 18 || Math.abs(scaleDelta) >= 0.12 || Math.abs(rotDeltaDeg) >= 8;
}
export function evaluatePerspective3DProgress(yawDeltaDeg: number, pitchDeltaDeg: number, fovDeltaMm: number): boolean {
  return Math.hypot(yawDeltaDeg, pitchDeltaDeg) >= 10 || Math.abs(fovDeltaMm) >= 6;
}
export function evaluateFoilTiltProgress(dx: number, dy: number, threshold = 0.22) {
  return Math.hypot(dx, dy) >= threshold;
}

// Workspace events only reposition hints. They never grant practice credit.
export const onboardingEvents = new EventTarget();
const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
type Session = OnboardingState & { activeModule: OnboardingModuleId | null; index: number; stepCompleted: boolean };
const inactive = { activeModule: null, index: 0, stepCompleted: false };
let state: Session = { ...readProgress(), ...inactive };
function update(patch: Partial<Session>) {
  state = { ...state, ...patch };
  const { completedSteps, completedModules, inviteDismissed, inviteSnoozedUntil, lastModuleId } = state;
  try {
    localStorage.setItem(storageKey, JSON.stringify({ completedSteps, completedModules, inviteDismissed, inviteSnoozedUntil, lastModuleId }));
  } catch { /* Memory-only progress when storage is unavailable. */ }
  listeners.forEach(fn => fn());
}
export function startOnboarding(moduleId: OnboardingModuleId) {
  update({ ...inactive, activeModule: moduleId, lastModuleId: moduleId, inviteSnoozedUntil: Date.now() + 86400000 });
}
export function closeOnboarding() { update(inactive); }
export function completeCurrentStep() {
  if (!state.activeModule || state.stepCompleted) return;
  const steps = getOnboardingSteps(state.activeModule);
  const completedSteps = [...new Set([...state.completedSteps, steps[state.index].id])];
  const completedModules = steps.every(step => completedSteps.includes(step.id))
    ? [...new Set([...state.completedModules, state.activeModule])] : state.completedModules;
  update({ completedSteps, completedModules, stepCompleted: true });
}
function advance(skip: boolean) {
  if (!state.activeModule) return;
  const steps = getOnboardingSteps(state.activeModule);
  if (!skip) {
    if (!isOnboardingStepUnlocked(steps[state.index], state.stepCompleted)) return;
    completeCurrentStep();
  }
  update(state.index + 1 === steps.length ? inactive : { index: state.index + 1, stepCompleted: false });
}
export function nextOnboardingStep() { advance(false); }
export function skipOnboardingStep() { advance(true); }
export function prevOnboardingStep() {
  if (state.activeModule && state.index > 0) update({ index: state.index - 1, stepCompleted: false });
}
export function dismissOnboardingInvite() { update({ inviteDismissed: true }); }
export function snoozeOnboardingInvite() { update({ inviteSnoozedUntil: Date.now() + 86400000 }); }
export function resetOnboardingProgress() { update({ ...empty(), ...inactive }); }
export const getOnboardingState = () => state;
export function useOnboardingStore() {
  return { ...useSyncExternalStore(subscribe, getOnboardingState, getOnboardingState),
    startOnboarding, closeOnboarding, completeCurrentStep, nextOnboardingStep, prevOnboardingStep,
    skipOnboardingStep, dismissOnboardingInvite, snoozeOnboardingInvite, resetOnboardingProgress };
}
