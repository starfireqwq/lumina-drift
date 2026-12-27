import React, { useEffect, useRef, useState } from 'react';
import { useI18n } from '../../context/I18nContext';
import { evaluateFoilTiltProgress, evaluatePracticeStrokeProgress, type OnboardingStepDef, type Point } from './onboardingEngine';

type Ink = Point[];

function trace(points: Ink) {
  const path = new Path2D();
  for (const p of points) path.lineTo(p.x, p.y);
  return path;
}

function snap(points: Ink, smooth: number, fullness: number) {
  const xs = points.map(p => p.x), ys = points.map(p => p.y);
  const l = Math.min(...xs), r = Math.max(...xs), t = Math.min(...ys), b = Math.max(...ys);
  const w = r-l, h = b-t, x = (l+r)/2, y = (t+b)/2;
  const a = points[0], z = points[points.length-1];
  const path = new Path2D();
  if (Math.hypot(a.x-z.x, a.y-z.y) > Math.hypot(w,h)*0.45 || Math.min(w,h) < 4) {
    path.moveTo(a.x,a.y);
    const corner = points.reduce((best,p) => {
      const deviation = (q: Point) => Math.abs((z.x-a.x)*(q.y-a.y)-(z.y-a.y)*(q.x-a.x));
      return deviation(p) > deviation(best) ? p : best;
    },a);
    const bend = Math.abs((z.x-a.x)*(corner.y-a.y)-(z.y-a.y)*(corner.x-a.x));
    if (bend > (w*w+h*h)*0.16) {
      path.lineTo(corner.x+(a.x-corner.x)*smooth,corner.y+(a.y-corner.y)*smooth);
      path.quadraticCurveTo(corner.x,corner.y,corner.x+(z.x-corner.x)*smooth,corner.y+(z.y-corner.y)*smooth);
    }
    path.lineTo(z.x,z.y);
  } else if (points.some(p => Math.abs(p.x-x) < w*0.1 && p.y > t+h*0.13 && p.y < y)) {
    const bulge = w*(0.48 + fullness*0.42), round = smooth*w*0.22;
    path.moveTo(x,b);
    path.bezierCurveTo(x-round,b,x-bulge,t,x-w*0.25,t);
    path.quadraticCurveTo(x-w*0.08,t,x,t+h*0.23);
    path.quadraticCurveTo(x+w*0.08,t,x+w*0.25,t);
    path.bezierCurveTo(x+bulge,t,x+round,b,x,b);
  } else {
    path.ellipse(x,y,w/2,h/2,0,0,Math.PI*2);
  }
  return path;
}

function metal(c: CanvasRenderingContext2D, preset: number, tilt: Point) {
  const x = 200 + tilt.x*160 + tilt.y*60;
  const g = c.createLinearGradient(x-180, 0, x+180, 100+tilt.y*160);
  const colors = [
    ['#71451f','#f2b344','#fff8b8','#c48227','#fffde1','#ad6420'],
    ['#41516b','#bacde3','#ffffff','#77859b','#f4faff','#728399'],
    ['#ff87b7','#ffc75a','#a2ffdf','#79baff','#e9baff','#ff99b8'],
  ][preset];
  colors.forEach((color,i) => g.addColorStop(i/(colors.length-1), color));
  return g;
}

function frame(c: CanvasRenderingContext2D, x: number, y: number, color: string, painted: boolean) {
  c.save();
  c.translate(x,y);
  c.strokeStyle = color;
  c.lineWidth = 3;
  c.beginPath();
  c.arc(0,0,38,0,2*Math.PI);
  if (painted) {
    c.fillStyle = '#f9ab59';
    c.fill();
    c.save();
    c.clip();
    c.fillStyle = '#cf5570';
    c.beginPath();
    c.ellipse(19,31,52,18,-0.45,0,Math.PI*2);
    c.fill();
    c.fillStyle = '#fff4d1';
    c.beginPath();
    c.ellipse(-15,-18,11,5,-0.6,0,Math.PI*2);
    c.fill();
    c.restore();
    c.beginPath();
    c.arc(0,0,38,0,2*Math.PI);
  }
  c.stroke();
  c.restore();
}

export function OnboardingPracticePad({ step, onStepComplete }: {
  step: OnboardingStepDef; onStepComplete: () => void;
}) {
  const { onboarding: labels } = useI18n().t;
  const scene = step.practiceScene;
  const animation = ['keys','between','paint','play','overview'].includes(scene);
  const canvas = useRef<HTMLCanvasElement>(null);
  const pointer = useRef<number | null>(null);
  const origin = useRef<Point>({ x: 0, y: 0 });
  const ink = useRef<Ink>([]);
  const timer = useRef<number | undefined>(undefined);
  const [paths,setPaths] = useState<Ink[]>([]);
  const [redo,setRedo] = useState<Ink[]>([]);
  const [draft,setDraft] = useState<Ink>([]);
  const [tilt,setTilt] = useState({ x: 0, y: 0 });
  const [preset,setPreset] = useState(0);
  const [emboss,setEmboss] = useState(true);
  const [foil,setFoil] = useState(false);
  const [filled,setFilled] = useState(scene === 'play');
  const [between,setBetween] = useState(scene === 'paint' || scene === 'play');
  const [playing,setPlaying] = useState(false);
  const [smooth,setSmooth] = useState(0.5);
  const [fullness,setFullness] = useState(0.5);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  useEffect(() => {
    const c = canvas.current?.getContext('2d');
    if (!c) return;
    const guide = new Path2D('M85 133 Q47 69 131 68 Q167 0 218 59 Q315 24 316 111 Q366 179 263 181 L134 181 Q62 185 85 133 Z');
    const star = new Path2D('M200 32 Q209 96 284 110 Q209 120 200 188 Q189 120 116 110 Q189 96 200 32Z');
    let request = 0;
    const render = (time: number) => {
      c.save();
      c.scale(2,2);
      c.clearRect(0,0,400,220);
      c.lineJoin = c.lineCap = 'round';
      c.lineWidth = 3;
      const strokes = [...paths,draft];
      if (scene === 'tilt') {
        c.fillStyle = '#171932';
        c.beginPath();
        if (typeof c.roundRect === 'function') c.roundRect(20,12,360,196,18);
        else c.rect(20,12,360,196);
        c.fill();
        c.strokeStyle = c.fillStyle = metal(c,preset,tilt);
        if (emboss) { c.shadowColor = '#07061b'; c.shadowBlur = 7; c.shadowOffsetY = 6; }
        c.strokeRect(32,24,336,172);
        c.fill(star);
        for (const r of [56,68]) {
          c.beginPath();
          c.arc(200,110,r,0,Math.PI*2);
          c.stroke();
        }
        const shine = c.createLinearGradient(80+tilt.x*200,0,275+tilt.x*200,220+tilt.y*160);
        ['#00000000','#80ffff22','#ffffffaa','#ff78fc33','#00000000'].forEach((v,i) => shine.addColorStop(i/4,v));
        c.fillStyle = shine;
        c.fillRect(32,24,336,172);
      } else if (animation) {
        if (playing) {
          const u = (1-Math.cos((time-started)/480))/2;
          frame(c,68+264*u,134-72*Math.sin(Math.PI*u),'#573774',filled);
          request = requestAnimationFrame(render);
        } else if (scene === 'keys' && !between) {
          frame(c,156,110,'#6ebfd3',filled);
          frame(c,244,110,'#de98bc',filled);
          c.fillStyle = '#63599a';
          c.font = '16px sans-serif';
          c.fillText('1            2            3',132,182);
        } else {
          frame(c,68,134,'#49879c',filled);
          frame(c,332,134,'#c15e90',filled);
          if (between) frame(c,200,62,'#574595',filled);
          c.fillStyle = '#63599a';
          c.font = '16px sans-serif';
          [68,200,332].forEach((x,i) => c.fillText(String(i+1),x-5,202));
        }
      } else if (scene === 'mask') {
        c.fillStyle = '#293c73';
        c.fillRect(0,0,400,220);
        c.fillStyle = '#7c79de';
        c.fill(guide);
        c.fillStyle = '#dcdfff';
        c.fill(star);
        const mask = new Path2D();
        for (const stroke of strokes) {
          stroke.forEach((point,i) => {
            const from = stroke[i-1] ?? point;
            const dx = point.x-from.x, dy = point.y-from.y;
            const samples = Math.max(1,Math.ceil(Math.hypot(dx,dy)/8));
            for (let j=1; j<=samples; j++) {
              const x = from.x + dx*j/samples, y = from.y + dy*j/samples;
              mask.moveTo(x+28,y);
              mask.arc(x,y,28,0,Math.PI*2);
            }
          });
        }
        c.clip(mask);
        c.fillStyle = '#ffafcc66';
        c.fillRect(0,0,400,220);
        c.shadowColor = '#fff9ac';
        c.shadowBlur = 38;
        c.fillStyle = '#fff6c9';
        c.fill(star);
        c.fill(star);
      } else if (scene === 'stroke' || scene === 'fill') {
        c.strokeStyle = '#a7b3c8';
        if (filled) { c.fillStyle = '#91dcdf'; c.fill(guide); }
        c.stroke(guide);
      }
      if (!playing && scene !== 'mask' && scene !== 'tilt') {
        c.strokeStyle = foil ? metal(c,preset,tilt) : '#5745bf';
        c.lineWidth = scene === 'foil' ? 15 : 5;
        strokes.forEach(line => {
          if (line.length > 1) c.stroke(scene === 'shape' && line !== draft ? snap(line,smooth,fullness) : trace(line));
        });
      }
      c.restore();
    };
    const started = performance.now();
    render(started);
    return () => cancelAnimationFrame(request);
  },[scene,animation,paths,draft,tilt,preset,emboss,foil,filled,between,playing,smooth,fullness]);

  function finish(cancel = false) {
    window.clearTimeout(timer.current);
    pointer.current = null;
    const line = ink.current;
    ink.current = [];
    setDraft([]);
    if (cancel || scene === 'tilt' || !qualifies(line)) return;
    setPaths(old => [...old,line]);
    setRedo([]);
    if (scene !== 'foil') onStepComplete();
  }
  function qualifies(line: Ink) {
    const width = canvas.current?.getBoundingClientRect().width ?? 0;
    return width > 0 && evaluatePracticeStrokeProgress(line, (step.minStrokeDistancePx ?? 18)*400/width);
  }
  function sample(e: React.PointerEvent<HTMLCanvasElement>) {
    if (pointer.current !== e.pointerId) return;
    // The wrapper stays still while the card rotates beneath the pointer.
    const rect = e.currentTarget.parentElement!.getBoundingClientRect();
    if (scene === 'tilt') {
      const x = Math.max(-1,Math.min(1,(e.clientX-origin.current.x)/rect.width));
      const y = Math.max(-1,Math.min(1,(e.clientY-origin.current.y)/rect.height));
      setTilt({x,y});
      if (evaluateFoilTiltProgress(x,y)) onStepComplete();
      return;
    }
    const x = Math.min(400,Math.max(0,(e.clientX-rect.left)*400/rect.width));
    const y = Math.min(220,Math.max(0,(e.clientY-rect.top)*220/rect.height));
    const last = ink.current[ink.current.length-1];
    if (last && last.x === x && last.y === y) return;
    ink.current.push({ x,y });
    setDraft(ink.current.slice());
    if (scene === 'shape') {
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => { if (qualifies(ink.current)) finish(); },400);
    }
  }
  const button = 'rounded-lg bg-white/10 px-3 py-2 text-xs hover:bg-white/20 disabled:opacity-40 aria-pressed:bg-indigo-600';
  return <div className="space-y-2">
    <div className="overflow-hidden rounded-xl bg-slate-100">
      <canvas ref={canvas} width={800} height={440} aria-label={labels.lessons[scene].task}
        className="block h-auto w-full touch-none select-none"
        style={{ touchAction: 'none', transform: scene === 'tilt'
          ? 'perspective(650px) rotateX(' + (-tilt.y*26) + 'deg) rotateY(' + (tilt.x*26) + 'deg)' : undefined }}
        onPointerDown={e => {
          if (pointer.current !== null || e.button !== 0 || playing || step.interaction === 'action' || step.interaction === 'info') return;
          e.preventDefault();
          e.currentTarget.setPointerCapture(e.pointerId);
          pointer.current = e.pointerId;
          origin.current = { x: e.clientX, y: e.clientY };
          sample(e);
        }}
        onPointerMove={sample}
        onPointerUp={e => { if (e.pointerId === pointer.current) { sample(e); finish(); } }}
        onLostPointerCapture={e => { if (pointer.current === e.pointerId) finish(true); }}
        onPointerCancel={e => { if (pointer.current === e.pointerId) finish(true); }} />
    </div>
    <div className="flex flex-wrap gap-1.5">
      {scene === 'stroke' && <>
        <button className={button} disabled={!paths.length} onClick={() => {
          setRedo([...redo,paths[paths.length-1]]); setPaths(paths.slice(0,-1));
        }}>{labels.undo}</button>
        <button className={button} disabled={!redo.length} onClick={() => {
          setPaths([...paths,redo[redo.length-1]]); setRedo(redo.slice(0,-1));
        }}>{labels.redo}</button>
      </>}
      {(scene === 'stroke' || scene === 'fill') && <button className={button} onClick={() => {
        setFilled(true); if (scene === 'fill') onStepComplete();
      }}>{labels.fill}</button>}
      {scene === 'foil' && <button className={button} disabled={!paths.length} aria-pressed={foil}
        onClick={() => { setFoil(!foil); onStepComplete(); }}>{labels.foil}</button>}
      {scene === 'tilt' && <>
        {[labels.gold,labels.silver,labels.prism].map((name,i) =>
          <button key={name} className={button} aria-pressed={preset === i} onClick={() => setPreset(i)}>{name}</button>)}
        <button className={button} aria-pressed={emboss} onClick={() => setEmboss(!emboss)}>{labels.emboss}</button>
      </>}
      {animation && <>
        <button className={button} aria-pressed={between} onClick={() => {
          setBetween(true); setPlaying(false); if (scene === 'between') onStepComplete();
        }}>{labels.between}</button>
        <button className={button} aria-pressed={filled} onClick={() => {
          setFilled(true); setBetween(true); setPlaying(false); if (scene === 'paint') onStepComplete();
        }}>{labels.paint}</button>
        <button className={button} onClick={() => {
          setPlaying(!playing); if (scene === 'play') onStepComplete();
        }}>{playing ? labels.pause : labels.play}</button>
      </>}
      <button className={button} onClick={() => {
        finish(true); setPaths([]); setRedo([]); setFilled(false); setFoil(false);
        setBetween(false); setPlaying(false); setTilt({x:0,y:0});
      }}>{labels.clear}</button>
    </div>
    {scene === 'shape' && <div className="grid grid-cols-2 gap-3 text-xs">
      <label>{labels.smooth}<input type="range" className="block w-full" value={smooth*100}
        onChange={e => setSmooth(+e.target.value/100)} /></label>
      <label>{labels.fullness}<input type="range" className="block w-full" value={fullness*100}
        onChange={e => setFullness(+e.target.value/100)} /></label>
    </div>}
  </div>;
}
