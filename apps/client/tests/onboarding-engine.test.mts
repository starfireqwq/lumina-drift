import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  evaluateCameraPanProgress, evaluatePerspective3DProgress, evaluateRigPoseProgress,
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

test('seven modules have unique localized steps and five quick highlights', () => {
  assert.deepEqual(moduleIds,['quickStart','canvasBasics','layersEffects','foil2d','animationFlow','perspective3d','uniqueFeatures']);
  assert.equal(getOnboardingSteps('quickStart').length,5);
  assert.equal(moduleIds.length,7);
  assert.deepEqual(getOnboardingSteps('quickStart').map(s=>s.practiceScene),['setup','stroke','mask','tilt','overview']);
  assert.deepEqual(getOnboardingSteps('animationFlow').map(s=>s.practiceScene),['keys','between','paint','play','skeletonRig','camera2d']);
  assert.deepEqual(getOnboardingSteps('perspective3d').map(s=>s.practiceScene),['perspectiveRuler','perspective3d','space']);
  assert.deepEqual(getOnboardingSteps('uniqueFeatures').map(s=>s.practiceScene),['shape','reference','room']);
  assert.equal(locales.length,4);
  for (const { onboarding } of locales) {
    assert.deepEqual(Object.keys(onboarding).sort(),Object.keys(zhTW.onboarding).sort());
    assert.deepEqual(Object.keys(onboarding.modules).sort(),[...moduleIds].sort());
    assert.deepEqual(Object.keys(onboarding.lessons).sort(),Object.keys(zhTW.onboarding.lessons).sort());
    for (const key of ["wavePose","resetPose","cameraZoom","cameraRotate","cameraPreview","persp1pt","persp2pt","focalLength","syncRuler"] as const) {
      assert(onboarding[key].trim(),key);
    }
    for (const value of Object.values(onboarding)) if (typeof value === 'string') assert(value.trim());
  }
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
        assert.deepEqual(Object.keys(onboarding.lessons[step.practiceScene]).sort(),['body','task','tip','title']);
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

test('pose, camera and orbit thresholds include exact boundaries and negative motion', () => {
  assert(!evaluateRigPoseProgress(15,15));
  assert(evaluateRigPoseProgress(-22,0));
  assert(evaluateRigPoseProgress(3,-4,5));
  assert(!evaluateCameraPanProgress(12,13,-0.119,7.99));
  assert(evaluateCameraPanProgress(0,-18,0,0));
  assert(evaluateCameraPanProgress(13,13,0,0));
  assert(evaluateCameraPanProgress(0,0,-0.12,0));
  assert(evaluateCameraPanProgress(0,0,0,-8));
  assert(!evaluatePerspective3DProgress(6,-7.99,5.99));
  assert(evaluatePerspective3DProgress(-6,8,0));
  assert(evaluatePerspective3DProgress(0,0,-6));
});

test('new lessons lock on entry, skip without credit and require fresh practice on replay', () => {
  const actions = {
    'rig-pose': () => evaluateRigPoseProgress(22,0),
    'camera-pan': () => evaluateCameraPanProgress(18,0,0,0),
    'perspective-draw': () => evaluatePracticeStrokeProgress([{x:0,y:0},{x:0,y:18}]),
    'perspective-3d': () => evaluatePerspective3DProgress(10,0,0),
  };
  for (const id of ['animationFlow','perspective3d'] as const) {
    const steps = getOnboardingSteps(id);
    const first = id === 'animationFlow' ? 4 : 0;
    assert.deepEqual(steps.slice(first,first+2).map(s=>s.interaction),
      first ? ['rig-pose','camera-pan'] : ['perspective-draw','perspective-3d']);
    resetOnboardingProgress();
    startOnboarding(id);
    for (const [index,step] of steps.entries()) {
      if (index===first || index===first+1) {
        nextOnboardingStep();
        assert.equal(getOnboardingState().index,index);
        assert.equal(getOnboardingState().activeModule,id);
      }
      skipOnboardingStep();
      assert(!getOnboardingState().completedSteps.includes(step.id));
    }
    assert.equal(getOnboardingState().activeModule,null);
    assert.deepEqual(getOnboardingState().completedModules,[]);
    for (let pass=0;pass<2;pass++) {
      startOnboarding(id);
      for (const [index,step] of steps.entries()) {
        assert.equal(getOnboardingState().index,index);
        assert(!getOnboardingState().stepCompleted);
        if (index===first || index===first+1) {
          nextOnboardingStep();
          assert.equal(getOnboardingState().activeModule,id);
          assert.equal(getOnboardingState().index,index);
          const action = actions[step.interaction as keyof typeof actions];
          assert(isOnboardingStepUnlocked(step,action()));
          completeCurrentStep();
          assert(getOnboardingState().stepCompleted);
        } else if (step.interaction !== 'info') completeCurrentStep();
        nextOnboardingStep();
        assert(getOnboardingState().completedSteps.includes(step.id));
      }
      assert.equal(getOnboardingState().activeModule,null);
      assert.deepEqual(getOnboardingState().completedModules,[id]);
      assert.deepEqual(getOnboardingState().completedSteps,steps.map(s=>s.id));
    }
    resetOnboardingProgress();
    assert.deepEqual(getOnboardingState().completedSteps,[]);
    assert.deepEqual(getOnboardingState().completedModules,[]);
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
    values.set('atelier_onboarding_state_v1',JSON.stringify({
      ...saved, completedModules:['animationFlow','uniqueFeatures'], lastModuleId:'uniqueFeatures',
      completedSteps:['animationFlow.play','uniqueFeatures.space','uniqueFeatures.shape'],
    }));
    const legacy = (await import(new URL('../src/components/onboarding/onboardingEngine.ts?legacy',import.meta.url).href)).getOnboardingState();
    assert.deepEqual(legacy.completedModules,['animationFlow','uniqueFeatures']);
    assert.deepEqual(legacy.completedSteps,['animationFlow.play','perspective3d.space','uniqueFeatures.shape']);
    assert.equal(legacy.lastModuleId,'uniqueFeatures');
    assert.equal(legacy.activeModule,null);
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
