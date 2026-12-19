import React, { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, Clapperboard, Film, Pause, Play, Repeat, SkipBack, SkipForward } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { type AnimationEngine, ANIMATION_FPS_CHOICES as PLAYBACK_PANEL_FPS, PLAYBACK_SPEEDS, markPlaybackRange as markRange } from '../engine/AnimationEngine';
import { ToolWindow } from './workspace/ToolWindow';


/**
 * 播放面板: a small floating remote for the animation, so playback can sit beside
 * the canvas or on a second screen while the timeline stays folded
 */
export const PlaybackPanelWindow: React.FC<{
  engine: AnimationEngine;
  canEditFps: boolean;
  onFpsChange: (fps: number) => void;
  onClose: () => void;
  /** 多鏡頭: play every shot in order */
  onPlayFilm?: () => void;
}> = ({ engine, canEditFps, onFpsChange, onClose, onPlayFilm }) => {
  const { t } = useI18n();
  const a = t.animation;
  const [, setTick] = useState(0);

  useEffect(() => {
    const bump = () => setTick((n) => n + 1);
    const offFrame = engine.onFrameChange(bump);
    const offPlay = engine.onPlaybackStateChange(bump);
    return () => { offFrame(); offPlay(); };
  }, [engine]);

  const playing = engine.getIsPlaying();
  const loop = engine.getLoop();
  const time = engine.getTime();
  const fps = engine.getFps();
  const range = engine.getRange();
  const length = engine.getLength();
  const speed = engine.getPlaybackSpeed();

  const btn = 'atelier-icon-btn h-8 w-8 shrink-0';
  const chip = (on: boolean) => `h-6 min-w-[28px] rounded-md border px-1.5 font-mono text-[11px] transition disabled:opacity-40 ${on ? 'border-amber-400/70 bg-amber-500/20 text-amber-100' : 'border-neutral-700/80 bg-neutral-900/70 text-neutral-300 hover:bg-neutral-800'}`;
  const textBtn = 'rounded-lg border border-neutral-700/80 bg-neutral-900/70 px-2 py-1 text-[11px] font-medium text-neutral-300 transition hover:bg-neutral-800 hover:text-white';

  return (
    <ToolWindow id="anim_playback_panel" title={a.playbackWindowTitle} icon={<Clapperboard className="h-3.5 w-3.5" />}
      onClose={onClose} initial={{ x: -300, y: 420, w: 284, h: 0 }} minW={240} minH={150} bodyClassName="p-3 space-y-2.5"
      dataAttributes={{ 'data-testid': 'playback-panel' }}>
      <div className="flex items-center justify-between gap-1">
        <button type="button" className={btn} onClick={() => engine.goToStart()} aria-label={a.firstCel} title={a.firstCel}><SkipBack className="h-4 w-4" /></button>
        <button type="button" className={btn} onClick={() => engine.goToPrevFrame()} aria-label={a.prevCel} title={a.prevCel}><ChevronLeft className="h-4 w-4" /></button>
        <button type="button" data-testid="playback-panel-play" onClick={() => engine.togglePlay()} aria-label={playing ? a.pause : a.play} title={playing ? a.pause : a.play}
          className={`flex h-9 w-12 items-center justify-center rounded-lg ${playing ? 'bg-amber-500 text-neutral-950' : 'bg-neutral-800 text-white hover:bg-neutral-700'}`}>
          {playing ? <Pause className="h-5 w-5" /> : <Play className="h-5 w-5" />}
        </button>
        <button type="button" className={btn} onClick={() => engine.goToNextFrame()} aria-label={a.nextCel} title={a.nextCel}><ChevronRight className="h-4 w-4" /></button>
        <button type="button" className={btn} onClick={() => engine.goToEnd()} aria-label={a.lastCel} title={a.lastCel}><SkipForward className="h-4 w-4" /></button>
        <button type="button" onClick={() => engine.setLoop(!loop)} aria-pressed={loop} aria-label={a.loop} title={a.loop}
          className={`${btn} ${loop ? 'text-amber-300' : ''}`}><Repeat className="h-4 w-4" /></button>
      </div>

      {onPlayFilm && (
        <button type="button" data-testid="playback-panel-film" onClick={onPlayFilm} aria-pressed={engine.isPlayingFilm()}
          className={`flex w-full items-center justify-center gap-1.5 rounded-lg border px-2 py-1 text-[11px] font-medium transition ${engine.isPlayingFilm() ? 'border-amber-400/70 bg-amber-500/20 text-amber-100' : 'border-neutral-700/80 bg-neutral-900/70 text-neutral-300 hover:bg-neutral-800'}`}>
          <Film className="h-3.5 w-3.5" />{engine.isPlayingFilm() ? t.shots.stopFilm : t.shots.playFilm}
        </button>
      )}

      <div className="flex items-center justify-between font-mono text-[11px] text-neutral-400">
        <span data-testid="playback-panel-frame">{a.playbackFrame.replace('{frame}', String(time + 1))}</span>
        <label className="flex items-center gap-1" title={a.playbackSpeedTitle}>
          <span className="font-sans">{a.playbackSpeed}</span>
          <select value={speed} aria-label={a.playbackSpeed} className="atelier-field h-6 px-1 text-[11px]"
            onChange={(e) => engine.setPlaybackOptions({ speed: Number(e.target.value) })}>
            {PLAYBACK_SPEEDS.map((v) => <option key={v} value={v}>×{v}</option>)}
          </select>
        </label>
      </div>

      <div>
        <div className="mb-1 text-[10px] font-bold text-neutral-500">FPS</div>
        <div className="flex flex-wrap gap-1" title={canEditFps ? a.fpsTooltip : a.playbackFpsLocked}>
          {PLAYBACK_PANEL_FPS.map((f) => (
            <button key={f} type="button" disabled={!canEditFps} aria-pressed={fps === f} data-testid={`playback-panel-fps-${f}`}
              onClick={() => onFpsChange(f)} className={chip(fps === f)}>{f}</button>
          ))}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <button type="button" className={textBtn} data-testid="playback-panel-in" onClick={() => engine.setRange(markRange(range, time, 'in', length))}>{a.playbackMarkIn}</button>
        <button type="button" className={textBtn} data-testid="playback-panel-out" onClick={() => engine.setRange(markRange(range, time, 'out', length))}>{a.playbackMarkOut}</button>
        <button type="button" className={textBtn} disabled={!range} onClick={() => engine.setRange(null)}>{a.playbackClearRange}</button>
        <span className="ml-auto font-mono text-[10px] text-neutral-500" data-testid="playback-panel-range">
          {range ? a.rangeFrameText.replace('{start}', String(range.start + 1)).replace('{end}', String(range.end + 1)) : a.rangeNotSet}
        </span>
      </div>
    </ToolWindow>
  );
};
