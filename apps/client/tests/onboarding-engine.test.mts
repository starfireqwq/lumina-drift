import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  closeOnboarding, completeCurrentStep, dismissOnboardingInvite, evaluateFoilTiltProgress,
  evaluatePracticeStrokeProgress, getOnboardingState, getOnboardingSteps, isOnboardingStepUnlocked,
  moduleIds, nextOnboardingStep, prevOnboardingStep, resetOnboardingProgress,
  shouldShowFirstRunOnboardingInvite, skipOnboardingStep, snoozeOnboardingInvite, startOnboarding,
} from '../src/components/onboarding/onboardingEngine.ts';
import { createSettingsSearchIndex, searchSettingsSections } from '../src/components/workspace/settingsSections.ts';
import { enUS } from '../src/locales/en-US.ts';
import { zhTW } from '../src/locales/zh-TW.ts';
import { zhCN } from '../src/locales/zh-CN.ts';
import { jaJP } from '../src/locales/ja-JP.ts';

const locales = [zhTW,zhCN,enUS,jaJP];
const solo = { isOfflineCanvas: true, hasInviteLink: false, isModalOpen: false };

test('only fresh solo canvases invite, respecting snooze, dismissal and completion', () => {
  resetOnboardingProgress();
  const state = getOnboardingState();
  assert(shouldShowFirstRunOnboardingInvite(state,solo));
  for (const patch of [{ hasInviteLink: true }, { isOfflineCanvas: false }, { isModalOpen: true }]) {
    assert(!shouldShowFirstRunOnboardingInvite(state,{ ...solo,...patch }));
  }
  snoozeOnboardingInvite();
  assert(!shouldShowFirstRunOnboardingInvite(getOnboardingState(),solo));
  assert(shouldShowFirstRunOnboardingInvite(getOnboardingState(),solo,getOnboardingState().inviteSnoozedUntil));
  dismissOnboardingInvite();
  assert(!shouldShowFirstRunOnboardingInvite(getOnboardingState(),solo,Infinity));
  assert(!shouldShowFirstRunOnboardingInvite({ ...state,completedModules: ['quickStart'] },solo));
});

test('six modules have unique localized steps and five quick highlights', () => {
  assert.deepEqual(moduleIds,['quickStart','canvasBasics','layersEffects','foil2d','animationFlow','uniqueFeatures']);
  assert.equal(getOnboardingSteps('quickStart').length,5);
  const ids = new Set<string>();
  for (const id of moduleIds) {
    const steps = getOnboardingSteps(id);
    assert(steps.length > 0);
    for (const step of steps) {
      assert.equal(step.moduleId,id);
      assert(step.id && !ids.has(step.id));
      ids.add(step.id);
      for (const { onboarding } of locales) {
        assert(onboarding.modules[id].name.trim() && onboarding.modules[id].description.trim());
        for (const text of Object.values(onboarding.lessons[step.practiceScene])) assert(text.trim());
      }
    }
  }
});

test('only information unlocks by default, strokes use arc length and tilt uses normalized distance', () => {
  const points = [{x:0,y:0},{x:9,y:0},{x:0,y:0}];
  assert(!evaluatePracticeStrokeProgress([]));
  assert(!evaluatePracticeStrokeProgress(points,19));
  assert(evaluatePracticeStrokeProgress(points));
  assert(!evaluateFoilTiltProgress(0.1,0.1));
  assert(evaluateFoilTiltProgress(0,-0.22));
  for (const step of moduleIds.flatMap(getOnboardingSteps)) {
    assert.equal(isOnboardingStepUnlocked(step,false),step.interaction === 'info');
    assert(isOnboardingStepUnlocked(step,step.interaction === 'foil-tilt'
      ? evaluateFoilTiltProgress(0.22,0) : evaluatePracticeStrokeProgress(points)));
  }
});

test('skips never give credit, back and replay require fresh actions, progress accumulates and resets', () => {
  resetOnboardingProgress();
  startOnboarding('quickStart');
  nextOnboardingStep();
  nextOnboardingStep();
  assert.equal(getOnboardingState().index,1);
  skipOnboardingStep();
  assert.equal(getOnboardingState().index,2);
  prevOnboardingStep();
  assert.equal(getOnboardingState().index,1);
  assert.equal(getOnboardingState().completedSteps.length,1);
  for (let i=0;i<4;i++) skipOnboardingStep();
  assert.equal(getOnboardingState().activeModule,null);
  assert.deepEqual(getOnboardingState().completedModules,[]);
  for (const id of moduleIds) {
    startOnboarding(id);
    for (const step of getOnboardingSteps(id)) {
      if (step.interaction !== 'info') completeCurrentStep();
      nextOnboardingStep();
      assert(getOnboardingState().completedSteps.includes(step.id));
    }
    assert.equal(getOnboardingState().activeModule,null);
  }
  assert.deepEqual(getOnboardingState().completedModules,moduleIds);
  assert.equal(getOnboardingState().completedSteps.length,moduleIds.flatMap(getOnboardingSteps).length);
  startOnboarding('quickStart');
  nextOnboardingStep();
  assert(!getOnboardingState().stepCompleted);
  closeOnboarding();
  assert.equal(getOnboardingState().lastModuleId,'quickStart');
  resetOnboardingProgress();
  assert.deepEqual(getOnboardingState().completedSteps,[]);
  assert.deepEqual(getOnboardingState().completedModules,[]);
  assert.equal(getOnboardingState().lastModuleId,null);
  assert(shouldShowFirstRunOnboardingInvite(getOnboardingState(),solo));
});

test('progress persists without practice content and a reload does not reopen the tour', async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  const values = new Map<string,string>();
  Object.defineProperty(globalThis,'localStorage',{ configurable: true, value: {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key,value),
  } });
  try {
    resetOnboardingProgress();
    startOnboarding('layersEffects');
    nextOnboardingStep();
    nextOnboardingStep();
    completeCurrentStep();
    assert.deepEqual([...values.keys()],['atelier_onboarding_state_v1']);
    const saved = JSON.parse(values.get('atelier_onboarding_state_v1')!);
    assert.deepEqual(Object.keys(saved).sort(),['completedModules','completedSteps','inviteDismissed','inviteSnoozedUntil','lastModuleId']);
    const url = new URL('../src/components/onboarding/onboardingEngine.ts?restore',import.meta.url);
    const restored = (await import(url.href)).getOnboardingState();
    assert.equal(restored.activeModule,null);
    assert.deepEqual(restored.completedModules,['layersEffects']);
    assert.deepEqual(restored.completedSteps,getOnboardingSteps('layersEffects').map(s => s.id));
    resetOnboardingProgress();
    assert.deepEqual(JSON.parse(values.get('atelier_onboarding_state_v1')!).completedModules,[]);
  } finally {
    if (original) Object.defineProperty(globalThis,'localStorage',original);
    else Reflect.deleteProperty(globalThis,'localStorage');
  }
});

test('search finds tutorials across all languages', () => {
  for (const locale of locales) {
    const index = createSettingsSearchIndex(locale);
    for (const query of ['新手教學','onboarding','自動中割','燙金']) {
      assert.equal(searchSettingsSections(index,query)[0]?.tab,'onboarding',query);
    }
  }
});
