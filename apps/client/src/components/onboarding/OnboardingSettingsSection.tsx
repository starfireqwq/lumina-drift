import React from 'react';
import { useI18n } from '../../context/I18nContext';
import { getOnboardingSteps, moduleIds, useOnboardingStore } from './onboardingEngine';

export function OnboardingSettingsSection({ onClose }: { onClose: () => void }) {
  const l = useI18n().t.onboarding;
  const store = useOnboardingStore();
  return <div className="grid min-w-0 gap-3 md:grid-cols-2">
    <p className="text-sm text-neutral-300 md:col-span-2">{l.safe}</p>
    {moduleIds.map(id => {
      const quick = id === 'quickStart';
      const steps = getOnboardingSteps(id);
      const count = steps.filter(s => store.completedSteps.includes(s.id)).length;
      return <article key={id} className={'flex min-w-0 flex-col gap-2 rounded-2xl border p-4 ' +
        (quick ? 'border-indigo-400/50 bg-indigo-500/15 md:col-span-2' : 'border-neutral-700 bg-neutral-900')}>
        <h3 className="font-semibold text-white">{l.modules[id].name}</h3>
        <p className="flex-1 text-sm text-neutral-300">{l.modules[id].description}</p>
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="text-neutral-300">{count} / {steps.length} {l.steps}
            {store.completedModules.includes(id) && <span className="ml-2 text-emerald-300">✓ {l.done}</span>}
          </span>
          <button type="button" className="rounded-xl bg-indigo-600 px-4 py-2 font-semibold text-white hover:bg-indigo-500"
            onClick={() => { onClose(); store.startOnboarding(id); }}>{quick ? l.begin : l.learn}</button>
        </div>
      </article>;
    })}
    <button type="button" className="justify-self-start rounded-lg p-2 text-xs text-neutral-300 hover:bg-white/10"
      onClick={store.resetOnboardingProgress}>{l.reset}</button>
  </div>;
}
