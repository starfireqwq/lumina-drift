import React, { useEffect, useRef, useState } from 'react';
import { useI18n } from '../../context/I18nContext';
import {
  evaluateCameraPanProgress, evaluateFoilTiltProgress, evaluatePerspective3DProgress,
  evaluatePracticeStrokeProgress, evaluateRigPoseProgress, type OnboardingStepDef, type Point,
} from './onboardingEngine';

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

type Context = CanvasRenderingContext2D;
const radians = Math.PI / 180;
const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));
const distance = (a: Point, b: Point) => Math.hypot(a.x-b.x, a.y-b.y);
function line(c: Context, points: Ink, color: string, width = 1) {
  c.strokeStyle = color;
  c.lineWidth = width;
  c.stroke(trace(points));
}
function dot(c: Context, p: Point, radius: number, color: string) {
  c.fillStyle = color;
  c.beginPath();
  c.arc(p.x,p.y,radius,0,2*Math.PI);
  c.fill();
}
function handle(c: Context, p: Point) {
  c.save();
  c.shadowBlur = 22;
  c.shadowColor = '#38bdf8';
  dot(c,p,12,'#38bdf8');
  dot(c,p,8,'white');
  dot(c,p,4,'#0369a1');
  c.restore();
}

const shoulder = { x: 162, y: 108 };
const rest = { x: 280, y: 149 };
function reachable(p: Point) {
  const d = distance(shoulder,p);
  const k = Math.min(1,140/(d || 1));
  return { x: shoulder.x+(p.x-shoulder.x)*k, y: shoulder.y+(p.y-shoulder.y)*k };
}
function drawRig(c: Context, wrist: Point) {
  // Two equal 70-unit bones. The elbow lies on the perpendicular bisector.
  const d = distance(shoulder,wrist);
  const h = Math.sqrt(Math.max(0,70*70-d*d/4));
  const angle = Math.atan2(wrist.y-shoulder.y,wrist.x-shoulder.x);
  const elbow = { x: (shoulder.x+wrist.x)/2-h*Math.sin(angle), y: (shoulder.y+wrist.y)/2+h*Math.cos(angle) };
  c.fillStyle = '#6476cf';
  c.fill(new Path2D('M65 220 L77 129 Q84 87 119 88 Q169 86 174 119 L189 220Z'));
  dot(c,{x:119,y:55},32,'#c7d2fe');
  dot(c,{x:137,y:52},4,'#283554');
  line(c,[{x:92,y:112},{x:69,y:162},{x:82,y:201}],'#94a3ec',23);
  const arm = [shoulder,elbow,wrist];
  line(c,arm,'#a5b4fc',26);
  line(c,arm,'#293764',11);
  line(c,arm,'#67e8f9',4);
  for (const p of arm) {
    dot(c,p,9,'#293764');
    dot(c,p,5,'white');
  }
  handle(c,wrist);
}

function drawCamera(c: Context, center: Point, zoom: number, rotation: number) {
  const sky = c.createLinearGradient(0,0,0,220);
  sky.addColorStop(0,'#41488f');
  sky.addColorStop(0.68,'#ffb599');
  sky.addColorStop(1,'#ce82ac');
  c.fillStyle = sky;
  c.fillRect(0,0,400,220);
  dot(c,{x:146,y:71},25,'#fff6d8');
  c.fillStyle = '#776599';
  c.fill(new Path2D('M0 135 L67 70 L145 144 L219 95 L259 121 L339 50 L400 115 V220 H0Z'));
  c.fillStyle = '#423d74';
  c.fill(new Path2D('M0 98 L113 158 L167 130 L245 169 L400 98 V220 H0Z'));
  c.fillStyle = '#191f40';
  c.fill(new Path2D('M0 181 Q89 208 220 172 Q340 146 400 176 V220 H0Z M248 121 Q261 109 271 124 L282 155 L268 151 L272 170 H264 L258 149 L251 170 H243Z'));
  dot(c,{x:258,y:106},11,'#191f40');
  c.save();
  c.translate(center.x,center.y);
  c.rotate(rotation*radians);
  const w = 13200/zoom, h = w*9/16;
  c.beginPath();
  c.rect(-600,-600,1200,1200);
  c.rect(-w,-h,2*w,2*h);
  c.fillStyle = '#040d29a8';
  c.fill('evenodd');
  c.strokeStyle = '#38bdf8';
  c.lineWidth = 2;
  c.strokeRect(-w,-h,2*w,2*h);
  for (const sign of [-1,1]) {
    const x = sign*w/3, y = sign*h/3;
    line(c,[{x,y:-h},{x,y:h}],'#ffffff70');
    line(c,[{x:-w,y},{x:w,y}],'#ffffff70');
    for (const side of [-1,1]) {
      line(c,[{x:sign*(w-14),y:side*h},{x:sign*w,y:side*h},{x:sign*w,y:side*(h-14)}],'#a5f3fc',4);
    }
  }
  line(c,[{x:-8,y:0},{x:8,y:0}],'white',2);
  line(c,[{x:0,y:-8},{x:0,y:8}],'white',2);
  c.restore();
}

function snapToRuler(a: Point, b: Point, points: Ink) {
  const dx = b.x-a.x, dy = b.y-a.y;
  let end = { x:a.x, y:b.y };
  for (const p of points) {
    const x = p.x-a.x, y = p.y-a.y;
    const t = (dx*x+dy*y)/(x*x+y*y || 1);
    const candidate = { x:a.x+t*x, y:a.y+t*y };
    if (distance(candidate,b) < distance(end,b)) end = candidate;
  }
  return end;
}
function drawRuler(c: Context, points: Ink, strokes: Ink[]) {
  const [a,b] = points;
  const slope = b ? (b.y-a.y)/(b.x-a.x) : 0;
  line(c,[{x:0,y:a.y-a.x*slope},{x:400,y:a.y+(400-a.x)*slope}],'#7dd3fc',1.5);
  for (const p of points) {
    for (let i=0;i<18;i++) {
      const angle = Math.atan(slope)+i*Math.PI/18;
      const x = 500*Math.cos(angle), y = 500*Math.sin(angle);
      line(c,[{x:p.x-x,y:p.y-y},{x:p.x+x,y:p.y+y}],'#7dd3fc40');
    }
  }
  for (const stroke of strokes) line(c,stroke,'#fef3c7',3);
  c.font = 'bold 12px sans-serif';
  c.textAlign = 'center';
  points.forEach((p,i) => {
    handle(c,p);
    c.fillStyle = 'white';
    c.fillText('VP'+(i+1),p.x,p.y<34?p.y+27:p.y-17);
  });
}

function drawSpace(c: Context, yaw: number, pitch: number, mm: number, sync: boolean) {
  const sin = Math.sin(yaw*radians), cos = Math.cos(yaw*radians);
  const up = Math.sin(pitch*radians), forward = Math.cos(pitch*radians);
  const f = mm*6, radius = f/68;
  const horizon = 110-f*up/forward;
  // Orbit the cube center. Dolly with the lens to compare perspective at similar framing.
  function project(x: number, y: number, z: number) {
    const depth = z*cos+x*sin;
    const scale = f/(radius+depth*forward-y*up);
    return { x:200+(x*cos-z*sin)*scale, y:110-(y*forward+depth*up)*scale };
  }
  c.fillStyle = '#223755';
  c.fillRect(0,horizon,400,220-horizon);
  // Clip each meter line against the camera near plane before projecting.
  for (let i=-32;i<=32;i++) {
    for (const alongX of [true,false]) {
      const at = (t: number) => alongX ? project(t,-0.7,i) : project(i,-0.7,t);
      const slope = (alongX ? sin : cos)*forward;
      const base = radius+0.7*up+i*(alongX ? cos : sin)*forward;
      let start = -160, end = 160;
      if (Math.abs(slope)<1e-6) {
        if (base<0.1) continue;
      } else if (slope>0) start = Math.max(start,(0.1-base)/slope);
      else end = Math.min(end,(0.1-base)/slope);
      if (start<end) line(c,[at(start),at(end)],'#93c5fd44');
    }
  }
  const corners = (y: number) => [[-0.7,-0.7],[0.7,-0.7],[0.7,0.7],[-0.7,0.7]].map(([x,z])=>project(x,y,z));
  const bottom = corners(-0.7), top = corners(0.7);
  if (sync) {
    line(c,[{x:0,y:horizon},{x:400,y:horizon}],'#67e8f9',2);
    c.setLineDash([5,4]);
    for (const [dx,dz] of [[cos,sin],[-sin,cos]]) {
      // At an axis-aligned view the vanishing point is at infinity.
      const parallel = Math.abs(dz)<1e-6;
      const x = parallel ? 0 : 200+f*dx/(forward*dz);
      for (const p of [top[0],top[2],bottom[0],bottom[2]]) {
        const segment = parallel ? [{x:0,y:p.y},{x:400,y:p.y}] : [p,{x,y:horizon}];
        line(c,segment,'#fde68aab');
      }
      if (!parallel && x>=0 && x<=400) dot(c,{x,y:horizon},5,'#fde68a');
    }
    c.setLineDash([]);
  }
  function face(points: Ink, color: string) {
    const path = trace(points);
    path.closePath();
    c.fillStyle = color;
    c.fill(path);
    c.strokeStyle = '#e0f2fe';
    c.lineWidth = 1.6;
    c.stroke(path);
  }
  const view = radius*forward;
  [cos,-sin,-cos,sin].forEach((normal,i) => {
    if (normal*view <= 0.7) return;
    const j = (i+1)%4;
    face([top[i],top[j],bottom[j],bottom[i]],i%2 ? '#4961bd' : '#569bf0');
  });
  if (radius*up>0.7) face(top,'#a5e8ff');
}

type PadProps = { step: OnboardingStepDef; onStepComplete: () => void };
type PadEvent = React.PointerEvent<HTMLCanvasElement>;
function localPoint(e: PadEvent) {
  const r = e.currentTarget.getBoundingClientRect();
  return { x:clamp((e.clientX-r.left)*400/r.width,0,400), y:clamp((e.clientY-r.top)*220/r.height,0,220) };
}
const initialView = { yaw:32, pitch:12, mm:50 };
const initialCamera = { x:200, y:110, zoom:100, rotation:0 };
function SpatialPractice({ step, onStepComplete }: PadProps) {
  const { onboarding: l } = useI18n().t;
  const scene = step.practiceScene;
  const canvas = useRef<HTMLCanvasElement>(null);
  const request = useRef(0);
  const [wrist,setWrist] = useState(rest);
  const [camera,setCamera] = useState(initialCamera);
  const [view,setView] = useState(initialView);
  const [sync,setSync] = useState(true);
  const [points,setPoints] = useState<Ink>([{x:42,y:84},{x:358,y:84}]);
  const [lines,setLines] = useState<Ink[]>([]);
  const [draft,setDraft] = useState<Ink>([]);
  const drag = useRef<{
    id: number; start: Point; vp: number; anchor: Point; view: typeof initialView;
  } | null>(null);
  useEffect(() => () => cancelAnimationFrame(request.current), []);
  useEffect(() => {
    const c = canvas.current?.getContext('2d');
    if (!c) return;
    c.setTransform(2,0,0,2,0,0);
    c.lineJoin = c.lineCap = 'round';
    c.fillStyle = '#101c34';
    c.fillRect(0,0,400,220);
    if (scene === 'skeletonRig') drawRig(c,wrist);
    if (scene === 'camera2d') drawCamera(c,camera,camera.zoom,camera.rotation);
    if (scene === 'perspectiveRuler') drawRuler(c,points,draft.length ? [...lines,draft] : lines);
    if (scene === 'perspective3d') drawSpace(c,view.yaw,view.pitch,view.mm,sync);
  },[scene,wrist,camera,view,sync,points,lines,draft]);

  function stop() {
    cancelAnimationFrame(request.current);
    drag.current = null;
    setDraft([]);
  }
  function preview() {
    stop();
    onStepComplete();
    const start = performance.now();
    function tick(now: number) {
      const pose = scene === 'skeletonRig';
      const t = clamp((now-start)/(pose ? 1450 : 1900),0,1);
      const u = pose ? Math.min(1,t*2) : t;
      const k = u*u*(3-2*u);
      if (scene === 'skeletonRig') {
        const wave = Math.sin(Math.max(0,t-0.5)*4*Math.PI);
        setWrist({ x:wrist.x+(248-wrist.x)*k+18*wave, y:wrist.y+(36-wrist.y)*k });
      } else {
        setCamera({ ...initialCamera, x:152+106*k, zoom:Math.round(100+65*k) });
      }
      if (t<1) request.current = requestAnimationFrame(tick);
    }
    request.current = requestAnimationFrame(tick);
  }
  function changeCamera(next: typeof camera) {
    setCamera(next);
    if (evaluateCameraPanProgress(next.x-200,next.y-110,(next.zoom-100)/100,next.rotation)) onStepComplete();
  }
  function changeView(next: typeof view) {
    setView(next);
    if (evaluatePerspective3DProgress(next.yaw-initialView.yaw,next.pitch-initialView.pitch,next.mm-50)) onStepComplete();
  }
  function begin(e: PadEvent) {
    if (drag.current || e.button !== 0) return;
    const start = localPoint(e);
    if (scene === 'skeletonRig' && distance(start,wrist)>30) return;
    stop();
    e.currentTarget.setPointerCapture(e.pointerId);
    const vp = scene === 'perspectiveRuler' ? points.findIndex(p=>distance(p,start)<=26) : -1;
    const anchor = vp>=0 ? points[vp] : scene === 'skeletonRig' ? wrist : camera;
    drag.current = { id:e.pointerId, start, anchor, vp, view };
  }
  function move(e: PadEvent, finish = false) {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const p = localPoint(e);
    const dx = p.x-d.start.x, dy = p.y-d.start.y;
    const x = d.anchor.x+dx, y = d.anchor.y+dy;
    if (scene === 'skeletonRig') {
      const next = reachable({x:clamp(x,14,386),y:clamp(y,14,206)});
      setWrist(next);
      if (evaluateRigPoseProgress(next.x-d.anchor.x,next.y-d.anchor.y)) onStepComplete();
    } else if (scene === 'camera2d') {
      changeCamera({ ...camera, x:clamp(x,40,360), y:clamp(y,30,190) });
    } else if (scene === 'perspective3d') {
      changeView({ ...view, yaw:d.view.yaw+dx*0.55, pitch:clamp(d.view.pitch-dy*0.32,1,65) });
    } else if (d.vp>=0) {
      const maxX = points.length===2 && d.vp===0 ? 188 : 380;
      const next = { x:clamp(x,d.vp===1 ? 212 : 20,maxX), y:clamp(y,18,202) };
      setPoints(points.map((point,i)=>i===d.vp ? next : point));
      if (distance(next,d.anchor)>=18) onStepComplete();
    } else {
      const end = snapToRuler(d.start,p,points);
      const stroke = [d.start,end];
      if (finish && distance(d.start,end)>1) setLines(old=>[...old,stroke]);
      else setDraft(stroke);
      if (evaluatePracticeStrokeProgress(stroke)) onStepComplete();
    }
    if (finish) stop();
  }
  function cancel(e: PadEvent) {
    if (drag.current?.id === e.pointerId) stop();
  }
  const button = 'min-h-10 rounded-lg bg-white/10 px-3 py-2 text-xs hover:bg-white/20 aria-pressed:bg-indigo-600';
  function slider(label: string, value: number, min: number, max: number, unit: string, update: (v: number)=>void) {
    return <label className="min-w-0 flex-1 text-xs">{label} <strong>{value}{unit}</strong>
      <input className="block h-8 w-full touch-pan-y" type="range" min={min} max={max} value={value}
        onChange={e=>{ stop(); update(e.currentTarget.valueAsNumber); }} />
    </label>;
  }
  return <div className="space-y-2">
    <canvas ref={canvas} width={800} height={440} aria-label={l.lessons[scene].task}
      className="block h-auto w-full select-none rounded-xl" style={{touchAction:'none'}}
      onPointerDown={begin} onPointerMove={e=>move(e)} onPointerUp={e=>move(e,true)}
      onPointerCancel={cancel} onLostPointerCapture={cancel} />
    <div className="flex flex-wrap items-center gap-2">
      {scene === 'skeletonRig' && <>
        <button className={button} onClick={preview}>{l.wavePose}</button>
        <button className={button} onClick={()=>{ stop(); setWrist(rest); }}>{l.resetPose}</button>
      </>}
      {scene === 'camera2d' && <>
        <div className="flex w-full gap-3">
          {slider(l.cameraZoom,camera.zoom,80,200,'%',zoom=>changeCamera({...camera,zoom}))}
          {slider(l.cameraRotate,camera.rotation,-45,45,'°',rotation=>changeCamera({...camera,rotation}))}
        </div>
        <button className={button} onClick={preview}>{l.cameraPreview}</button>
      </>}
      {scene === 'perspectiveRuler' && <>
        <button className={button} onClick={()=>{
          stop();
          const y = points[0].y;
          setPoints(points.length===1 ? [{x:42,y},{x:358,y}] : [{x:200,y}]);
        }}>{points.length===1 ? l.persp2pt : l.persp1pt}</button>
        <button className={button} onClick={()=>{ stop(); setLines([]); }}>{l.clear}</button>
      </>}
      {scene === 'perspective3d' && <>
        <div className="flex w-full">{slider(l.focalLength,view.mm,24,85,' mm',mm=>changeView({...view,mm}))}</div>
        <button className={button} aria-pressed={sync} onClick={()=>setSync(!sync)}>{l.syncRuler}</button>
      </>}
    </div>
  </div>;
}

export function OnboardingPracticePad(props: PadProps) {
  return ['skeletonRig','camera2d','perspectiveRuler','perspective3d'].includes(props.step.practiceScene)
    ? <SpatialPractice {...props} /> : <BasicPractice {...props} />;
}

function BasicPractice({ step, onStepComplete }: PadProps) {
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
