import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useI18n } from '../../context/I18nContext';
import { getOnboardingSteps, isOnboardingStepUnlocked, onboardingEvents,
  shouldShowFirstRunOnboardingInvite, useOnboardingStore } from './onboardingEngine';
import { OnboardingPracticePad } from './OnboardingPracticePad';

const glass = 'border border-indigo-300/25 bg-slate-950/95 text-sm leading-relaxed text-slate-100 shadow-2xl backdrop-blur-xl [overflow-wrap:anywhere]';
const primary = 'rounded-xl bg-indigo-600 px-4 py-2 font-semibold text-white hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-40';
const secondary = 'rounded-lg px-2 py-2 text-xs text-slate-200 hover:bg-white/10 disabled:opacity-40';

function Spotlight({ selector }: { selector: string }) {
  const highlight = useRef<HTMLDivElement>(null);
  const [rect,setRect] = useState<DOMRect | null>(null);
  useEffect(() => {
    const refresh = () => {
      const box = document.querySelector(selector)?.getBoundingClientRect();
      setRect(box && box.width && box.height && box.bottom > 0 && box.right > 0 &&
        box.left < innerWidth && box.top < innerHeight ? box : null);
    };
    refresh();
    const onCanvasAction = () => {
      refresh();
      highlight.current?.animate?.([{ opacity: 0.35 }, { opacity: 1 }], { duration: 350 });
    };
    onboardingEvents.addEventListener('canvas-pointer-up',onCanvasAction);
    window.addEventListener('resize',refresh);
    window.addEventListener('scroll',refresh,true);
    return () => {
      onboardingEvents.removeEventListener('canvas-pointer-up',onCanvasAction);
      window.removeEventListener('resize',refresh);
      window.removeEventListener('scroll',refresh,true);
    };
  },[selector]);
  return rect && <div ref={highlight} aria-hidden className="pointer-events-none fixed z-[84] rounded-lg ring-2 ring-cyan-300 shadow-[0_0_22px_#67e8f9]"
    style={{ left: rect.left, top: rect.top, width: rect.width, height: rect.height }} />;
}

export function OnboardingTourOverlay() {
  const store = useOnboardingStore();
  const { activeModule, index, stepCompleted, closeOnboarding } = store;
  const l = useI18n().t.onboarding;
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!activeModule) return;
    const close = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        closeOnboarding();
      }
    };
    window.addEventListener('keydown',close,true);
    return () => window.removeEventListener('keydown',close,true);
  },[activeModule,closeOnboarding]);
  useEffect(() => {
    if (!panel.current) return;
    panel.current.scrollTop = 0;
    panel.current.focus({ preventScroll: true });
  },[activeModule,index]);
  if (!activeModule) return null;
  const steps = getOnboardingSteps(activeModule);
  const step = steps[index];
  const unlocked = isOnboardingStepUnlocked(step,stepCompleted);
  const interactive = step.interaction !== 'info';
  return createPortal(<>
    {step.targetSelector && <Spotlight selector={step.targetSelector} />}
    <div className="pointer-events-none fixed inset-0 z-[85] flex items-center justify-center p-3">
      <div ref={panel} role="dialog" aria-label={l.modules[activeModule].name} tabIndex={-1}
        onPointerDown={e => e.stopPropagation()} onPointerMove={e => e.stopPropagation()}
        onPointerUp={e => e.stopPropagation()} onKeyDown={e => e.stopPropagation()}
        onWheel={e => e.stopPropagation()}
        className={glass + ' pointer-events-auto max-h-[calc(100dvh-24px)] w-full max-w-md space-y-3 overflow-y-auto overscroll-contain rounded-3xl p-4 outline-none sm:p-5'}>
        <div className="flex items-center justify-between gap-2">
          <strong className="text-indigo-200">{l.modules[activeModule].name}</strong>
          <span className="shrink-0 text-xs">{index+1} / {steps.length}</span>
          <button className={secondary + ' shrink-0'} onClick={closeOnboarding}>{l.exit}</button>
        </div>
        <progress className="block h-1.5 w-full accent-indigo-400" value={index+1} max={steps.length} />
        <h2 className="text-lg font-bold">{l.lessons[step.titleKey].title}</h2>
        <p>{l.lessons[step.bodyKey].body}</p>
        {interactive && <div role="status" className={stepCompleted
          ? 'rounded-xl bg-emerald-400/15 p-2 text-emerald-300' : 'rounded-xl bg-indigo-400/15 p-2 text-indigo-100'}>
          {stepCompleted ? '✓ ' + l.done : l.lessons[step.taskPromptKey].task}
        </div>}
        {(interactive || step.practiceScene === 'overview') &&
          <OnboardingPracticePad key={step.id} step={step} onStepComplete={store.completeCurrentStep} />}
        <p className="text-xs leading-relaxed text-slate-300">{l.lessons[step.tipKey].tip}</p>
        <div className="flex flex-wrap items-center justify-between gap-1">
          <button className={secondary} disabled={!index} onClick={store.prevOnboardingStep}>{l.prev}</button>
          <button className={secondary} onClick={store.skipOnboardingStep}>{l.skip}</button>
          <button className={primary} disabled={!unlocked} onClick={store.nextOnboardingStep}>
            {index+1 === steps.length ? l.finish : l.next}
          </button>
        </div>
      </div>
    </div>
  </>,document.body);
}

export function OnboardingInviteBanner(props: {
  isOfflineCanvas: boolean; hasInviteLink: boolean; isModalOpen: boolean; onTopics: () => void;
}) {
  const store = useOnboardingStore();
  const l = useI18n().t.onboarding;
  const eligible = !store.activeModule && shouldShowFirstRunOnboardingInvite(store,props);
  const [obscured,setObscured] = useState(false);
  useEffect(() => {
    if (!eligible) return;
    const refresh = () => setObscured(Boolean(document.querySelector('[aria-modal="true"]')));
    refresh();
    const observer = new MutationObserver(refresh);
    observer.observe(document.body,{ childList: true, subtree: true, attributes: true, attributeFilter: ['aria-modal'] });
    return () => observer.disconnect();
  },[eligible]);
  if (!eligible || obscured) return null;
  return createPortal(<aside data-testid="onboarding-first-run-invite"
    className={glass + ' fixed bottom-[max(12px,env(safe-area-inset-bottom))] right-3 z-[60] max-h-[calc(100dvh-24px)] w-[min(19rem,calc(100vw-24px))] overflow-y-auto rounded-2xl p-3'}
    onPointerDown={e => e.stopPropagation()}>
    <strong>{l.modules.quickStart.name}</strong>
    <p className="my-1 text-xs text-slate-300">{l.safe}</p>
    <button className={primary + ' mt-1 w-full'} onClick={() => store.startOnboarding('quickStart')}>{l.begin}</button>
    <div className="mt-1 flex flex-wrap justify-between">
      <button className={secondary} onClick={props.onTopics}>{l.topics}</button>
      <button className={secondary} onClick={store.snoozeOnboardingInvite}>{l.later}</button>
      <button className={secondary} onClick={store.dismissOnboardingInvite}>{l.dismiss}</button>
    </div>
  </aside>,document.body);
}
