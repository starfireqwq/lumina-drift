import { simplifySketchJunctions } from './sketchCrossings';
import { restorePairedRims } from './sketchRims';
import { deduplicateSlivers, alignSketchJunctions } from './sketchJunctions';

import { pruneFaintBranches, collapseInkKnots, landTapers, trimInkTriangles, trimOverruns, healShortSeams } from './sketchSeams';
import { takeSketchDetails, sketchCrowding, faintInkDensity, filterSketchDetails } from './sketchDetails';
import { continueSketch } from './sketchContinuity';
import { sketchInkScale, closeSketchRibbons, mergeSketchPaths } from './sketchBundles';
import { changeLineWidth, type VectorStroke } from '@atelier/shared';
import { auxiliaryChannel, cleanScannedLineArt } from './scanCleaner';
import { closeDirectionalGaps, detectCornersMultiScale, extractPreservedCenterlines, fitCornerPreservingStrokes,
  rasterizeCleanStrokes, rebuildJunctions, rgbOf, smoothPreservingCorners, withLineWidth,
  type Centerline, type GapMarker } from './cleanLineCore';
import { inkOf, isPage } from './regionColor';
import { detectConstrainedDevice, queryMaxTextureSize } from './gpuProfile';
import { brushMask, consolidateSketchStrokes, excludeLines, protectedLine, scaleMarks,
  temporalStabilize, type CleanupMark } from './sketchCleanupGuides';

export interface SketchCleanupParams {
  scope: 'layer' | 'selection';
  mode: 'preserve' | 'retrace';
  outputFormat: 'vector' | 'raster';
  lineWidth: number;
  followOriginalWidth: boolean;
  widthDelta: number;
  edgeMode: 'smooth' | 'crisp' | 'hard';
  smoothStrength: number;
  cornerSensitivity: number;
  denoiseLevel: number;
  gapCloseRadius: number;
  colorMode: 'black' | 'foreground' | 'custom' | 'preserve';
  customColor: string;
  auxColorMode: 'keep' | 'remove' | 'separate';
  removeWhiteBg: boolean;
  faintLineBoost: number;
  threshold: number;
  multiStrokeCleanup: 'off' | 'conservative' | 'smart';
  mergeRadius: number;
  temporalStabilize: boolean;
  marks: CleanupMark[];
}

export const defaultCleanupParams: SketchCleanupParams = {
  scope: 'layer', mode: 'retrace', outputFormat: 'vector', lineWidth: 2, followOriginalWidth: true,
  widthDelta: 0, edgeMode: 'smooth', smoothStrength: 55, cornerSensitivity: 65, denoiseLevel: 25,
  gapCloseRadius: 12, colorMode: 'black', customColor: '#000000', auxColorMode: 'keep',
  removeWhiteBg: true, faintLineBoost: 20, threshold: 64,
  multiStrokeCleanup: 'smart', mergeRadius: 2, temporalStabilize: true, marks: [],
};

export type CleanStroke = ReturnType<typeof fitCornerPreservingStrokes>[number];
/** Immutable snapshot. RGBA buffers use the layer engine's premultiplied convention. */
export interface CleanupSource {
  width: number; height: number; sourceFingerprint: string;
  rgba?: Uint8Array; strokes?: readonly VectorStroke[]; mask?: Uint8Array | null;
  scale?: number;
}
export interface CleanupResult {
  rgba: Uint8Array; strokes: CleanStroke[]; markers: GapMarker[];
  auxiliary?: Uint8Array;
  outputFormat: SketchCleanupParams['outputFormat'];
}

export function computeCleanupPreviewScale(w: number, h: number, constrained = detectConstrainedDevice().isConstrained,
  maxTextureSize = queryMaxTextureSize()) {
  // Reserve 160 bytes per sample for simultaneous RGBA planes, tracing and display buffers.
  const budget = (constrained ? 96 : 640) * 1024 ** 2;
  return Math.min(1, Math.min(maxTextureSize || 2048, constrained ? 768 : 3072) / Math.max(1, w, h),
    Math.sqrt(budget / (160 * Math.max(1, w * h))));
}

export function denoiseSpecks(px: Uint8Array, w: number, h: number, level: number, areas?:Uint8Array) {
  if (!level) return;
  const limit = Math.ceil(level / 12.5);
  const seen = new Uint8Array(w*h), queue = new Int32Array(w*h);
  for (let p = 0; p < seen.length; p++) {
    if (seen[p] || !px[p*4+3]) continue;
    seen[p] = 1;
    queue[0] = p;
    let size = 1, minX = w, maxX = 0, minY = h, maxY = 0;
    for (let i = 0; i < size; i++) {
      const x = queue[i] % w, y = Math.floor(queue[i] / w);
      minX = Math.min(x,minX); maxX = Math.max(x,maxX);
      minY = Math.min(y,minY); maxY = Math.max(y,maxY);
      for (let v = Math.max(0,y-1); v <= Math.min(h-1,y+1); v++)
        for (let u = Math.max(0,x-1); u <= Math.min(w-1,x+1); u++) {
          const q = v*w+u;
          if (!seen[q] && px[q*4+3]) { seen[q] = 1; queue[size++] = q; }
        }
    }
    // Even at maximum strength spare elongated marks such as short lashes.
    if (size <= limit && Math.max(maxX-minX,maxY-minY) <= 2 && !queue.subarray(0,size).some(i=>areas?.[i]===3))
      for (let i = 0; i < size; i++) px.fill(0,queue[i]*4,queue[i]*4+4);
  }
}

function prepare(src: CleanupSource, p: SketchCleanupParams) {
  const { width: w, height: h } = src;
  if (src.strokes && p.mode === 'retrace') {
    const marks=scaleMarks(p.marks,src.scale ?? 1);
    const strokes = p.auxColorMode === 'keep' ? src.strokes : src.strokes.filter(s => {
      const c = rgbOf(s.color);
      return !auxiliaryChannel(c >> 16, c >> 8 & 255, c & 255) ||
        (marks.length>0 && extractPreservedCenterlines([s]).some(l=>protectedLine(l,marks)));
    });
    return { strokes, pixels: undefined, auxiliary: undefined };
  }
  const input = src.rgba ?? rasterizeCleanStrokes(src.strokes ?? [],w,h);
  const straight = input.slice();
  for (let i = 0; i < straight.length; i += 4) {
    const a = input[i+3];
    if (a && a < 255) for (let k = i; k < i+3; k++) straight[k] = Math.min(255, Math.round(input[k]*255/a));
  }
  const paper = isPage(straight,w*h);
  const { mainLines: pixels, redLines, greenLines, blueLines } = cleanScannedLineArt(straight,w,h,
    { separateColorLines: true, thinLineBoost: p.faintLineBoost/25 });
  const auxiliary = p.auxColorMode === 'separate' ? new Uint8Array(input.length) : undefined;
  const areas=brushMask(scaleMarks(p.marks.filter(m=>m.kind!=='guide'),src.scale ?? 1),w,h);
  for (let i = 0; i < input.length; i += 4) {
    const aux = redLines[i+3] ? redLines : greenLines[i+3] ? greenLines : blueLines[i+3] ? blueLines : null;
    if (aux && p.auxColorMode !== 'keep' && areas?.[i/4]!==3) {
      if (auxiliary) auxiliary.set(aux.subarray(i,i+4),i);
      continue;
    }
    const opacity = input[i+3]/255;
    const a = paper ? (aux ?? pixels)[i+3] : areas?.[i/4]===3 ? input[i+3] :
      Math.round(255 * Math.min(1,opacity + p.faintLineBoost/100*opacity*(1-opacity)));
    pixels[i+3] = a;
    for (let k = i; k < i+3; k++) pixels[k] = paper && aux ? aux[k] : Math.round(straight[k]*a/255);
  }
  denoiseSpecks(pixels,w,h,p.denoiseLevel,areas);
  return { pixels, auxiliary, strokes: undefined, keepPaper: paper && !p.removeWhiteBg, areas };
}

export function buildGapLeakMarkers(lines: readonly Centerline[], gaps: readonly GapMarker[]) {
  const counts = new Map<string,number>(), open = new Map<string,GapMarker>();
  const key = (p: GapMarker) => Math.round(p.x*1000) + ',' + Math.round(p.y*1000);
  for (const line of lines) {
    if (line.closed || line.points.length < 2) continue;
    for (const p of [line.points[0],line.points[line.points.length-1]]) open.set(key(p),{x:p.x,y:p.y});
  }
  for (const p of gaps) open.set(key(p),p);
  // A T landing also occurs inside the receiving curve. It is no longer an open end.
  for (const line of lines) for (const p of line.points) {
    const id = key(p);
    if (open.has(id)) counts.set(id,(counts.get(id) ?? 0)+1);
  }
  return [...open.values()].filter(p => (counts.get(key(p)) ?? 1) === 1);
}

function tint(pixels: Uint8Array, color: number | null, edge: SketchCleanupParams['edgeMode']) {
  for (let i = 0; i < pixels.length; i += 4) {
    const a = pixels[i+3];
    if (!a) continue;
    const value = edge === 'hard' ? (a >= 128 ? 255 : 0) : edge === 'crisp' ? Math.min(255,Math.max(0,3*a-255)) : a;
    for (let k = 0; k < 3; k++) pixels[i+k] = Math.round(value * (color === null ? pixels[i+k]/a : (color >> (16-8*k) & 255)/255));
    pixels[i+3] = value;
  }
}

function maskPixels(pixels: Uint8Array, mask: Uint8Array) {
  for (let i = 0; i < pixels.length; i++) pixels[i] = Math.round(pixels[i]*mask[i >> 2]/255);
}

export class SketchCleanupPipeline {
  readonly stats = { runs: [0,0,0,0], hits: [0,0,0,0], ms: [0,0,0,0], rasterTraces: 0 };
  private keys: string[] = [];
  private prepared!: ReturnType<typeof prepare>;
  private traced: Centerline[] = [];
  private inkScale = 1;
  private density?:ReturnType<typeof faintInkDensity>;
  private details: Centerline[] = [];
  private lines: Centerline[] = [];
  private markers: GapMarker[] = [];
  private output!: CleanupResult;

  constructor(private previous:Centerline[] = []) {}
  get contours() { return this.lines; }

  run(src: CleanupSource, params: Partial<SketchCleanupParams> = {}, foreground = '#000000', signal?: AbortSignal) {
    const p = { ...defaultCleanupParams, scope: src.mask ? 'selection' as const : 'layer' as const, ...params };
    const { width: w, height: h, scale = 1 } = src;
    const mask = p.scope === 'selection' ? src.mask : null;
    if (p.scope === 'selection' && mask?.length !== w*h) throw new Error('Missing selection');
    const stage = (i: number, dependencies: unknown[], work: () => void) => {
      signal?.throwIfAborted();
      const key = JSON.stringify(dependencies);
      if (this.keys[i] === key) { this.stats.hits[i]++; return; }
      const start = performance.now();
      this.keys.length = i;
      work();
      signal?.throwIfAborted();
      this.keys[i] = key;
      this.stats.runs[i]++;
      this.stats.ms[i] += performance.now()-start;
    };
    // Keep the entire surrounding drawing until the final composite. Changing width never changes the trace ROI.
    const marks=scaleMarks(p.marks,scale);
    stage(0,[src.sourceFingerprint,w,h,scale,p.scope,!!src.strokes && p.mode,p.removeWhiteBg,p.faintLineBoost,p.denoiseLevel,p.auxColorMode,marks.filter(m=>m.kind!=='guide')],() => {
      this.prepared = prepare(src,p);
    });
    stage(1,[p.mode,p.cornerSensitivity,p.threshold,p.multiStrokeCleanup,p.mergeRadius,!!marks.length,marks.some(m=>m.kind==='protect')],() => {
      const { strokes, pixels } = this.prepared;
      this.details=[];
      this.density=undefined;
      this.inkScale=pixels && p.mode==='retrace' && p.multiStrokeCleanup==='smart' && !marks.some(m=>m.kind==='protect')
        ? sketchInkScale(pixels,p.faintLineBoost) : 1;
      const options = { cornerSensitivity: p.cornerSensitivity/100, smoothStrength: 0, threshold: Math.max(1,p.threshold*scale*this.inkScale),
        step: 3, minComponentArea: 1, maxPoints: null };
      if (p.mode === 'preserve') this.traced = [];
      else if (strokes) {
        const raw = extractPreservedCenterlines(strokes,options);
        this.traced = rebuildJunctions(raw).map(line => detectCornersMultiScale(line,options));
      } else {
        // Raster extraction already rebuilds junctions and locks multi-scale corners before resampling.
        this.stats.rasterTraces++;
        const bundle=p.multiStrokeCleanup!=='off' && p.mergeRadius>0 && !marks.some(m=>m.kind==='protect');
        const parts=p.multiStrokeCleanup==='smart' && !marks.length
          ? takeSketchDetails(pixels!,w,h,options.threshold,scale) : {body:pixels!,details:[]};
        this.details=parts.details;
        if(this.inkScale<.55 && !marks.length && p.denoiseLevel && p.multiStrokeCleanup==='smart'){
          const density=this.density=faintInkDensity(pixels!,w,h,scale);
          for(let i=0;i<w*h;i++){
            const a=parts.body[i*4+3];
            if(a && a<options.threshold*(1+2*density(i%w,Math.floor(i/w))))parts.body.fill(0,i*4,i*4+4);
          }
        }
        const ink=bundle?closeSketchRibbons(parts.body,w,h,p.mergeRadius*scale):parts.body;
        this.traced = extractPreservedCenterlines(ink,w,h,options);
        if(bundle && p.denoiseLevel>0) for(let pass=0;pass<2;pass++){
          const degree=new Map<number,number>();
          for(const l of this.traced)for(const p of [l.points[0],l.points[l.points.length-1]])if(p.joint)degree.set(p.joint,(degree.get(p.joint)??0)+1);
          this.traced=this.traced.filter(l=>{
            const a=l.points[0],b=l.points[l.points.length-1];
            return l.closed||!!a.joint===!!b.joint||(degree.get(a.joint||b.joint!)??0)<3||
              l.points.some((q,k)=>(k>0 && k<l.points.length-1 && q.corner)||Math.hypot(q.x-a.x,q.y-a.y)>p.mergeRadius*scale*(3+pass));
          });
        }
      }
    });
    stage(2,[p.gapCloseRadius,p.smoothStrength,p.multiStrokeCleanup,p.mergeRadius,marks,p.temporalStabilize],() => {
      const keep = new Set(this.traced.filter(l=>protectedLine(l,marks)));
      const free=this.traced.filter(l=>!keep.has(l));
      const smartRaster=p.mode==='retrace' && !src.strokes && !marks.length && p.multiStrokeCleanup==='smart';
      const detail=Math.sqrt(this.inkScale);
      const gap=p.gapCloseRadius*scale*detail;
      const radius=p.mergeRadius*scale*detail;
      const cleaned=smartRaster && p.denoiseLevel ? deduplicateSlivers(free,radius,this.prepared.pixels!,w) : free;
      const crowded=smartRaster?sketchCrowding(cleaned,scale):undefined;
      const retained=this.details.slice();
      const paths=smartRaster?continueSketch(cleaned,this.prepared.pixels!,w,gap,
        p.threshold*scale*this.inkScale,p.denoiseLevel*detail,scale,crowded):free;
      const trimmed=smartRaster && p.denoiseLevel
        ? trimInkTriangles(collapseInkKnots(paths,this.prepared.pixels!,w,radius,gap),radius)
        : paths;
      const healed=smartRaster && p.denoiseLevel ? healShortSeams(trimOverruns(trimmed,scale),scale) : trimmed;
      const stitched=smartRaster && gap>0 ? continueSketch(healed,this.prepared.pixels!,w,gap,
        p.threshold*scale*this.inkScale,0,scale,sketchCrowding(healed,scale),retained) : healed;
      const landed=smartRaster?landTapers(stitched,gap,scale):stitched;
      const closed = closeDirectionalGaps(landed,{gapCloseRadius:gap,limitAt:crowded?p=>crowded(p)?3*scale:gap:undefined});
      const smooth = closed.lines.map(line => smoothPreservingCorners(line,p.smoothStrength/100,
        !smartRaster || line.points.length>18 || this.inkScale>.8));
      const smart=p.multiStrokeCleanup==='smart';
      const bundled=smart && !marks.length?mergeSketchPaths(smooth,p.mergeRadius*scale*detail):smooth;
      const grouped = consolidateSketchStrokes(bundled,p.multiStrokeCleanup==='smart'?'off':p.multiStrokeCleanup,p.mergeRadius*scale,marks,scale);
      const aligned = p.temporalStabilize ? temporalStabilize(this.previous,grouped,marks) : grouped;
      const finalPaths=smartRaster && this.inkScale<.55 && p.denoiseLevel
        ? pruneFaintBranches(aligned,Math.min(12,p.denoiseLevel*.5)*scale)
        : aligned;
      const details=smartRaster && p.denoiseLevel && retained.length
        ? filterSketchDetails(retained,finalPaths,p.threshold*scale*this.inkScale,scale,p.mergeRadius*scale)
        : retained;
      const outlined=smartRaster && p.mergeRadius>0
        ? restorePairedRims(finalPaths,this.prepared.pixels!,w,scale) : finalPaths;
      this.lines = excludeLines([...outlined,...keep,...details],marks);
      // A deleted spur must not leave an orphan warning in empty space.
      let open=closed.openGapMarkers;
      if(finalPaths.length!==aligned.length || outlined!==finalPaths){
        const tips=new Set<string>();
        for(const l of outlined)for(const p of [l.points[0],l.points[l.points.length-1]])tips.add(p.x+','+p.y);
        open=open.filter(g=>tips.has(g.x+','+g.y));
      }
      this.markers = buildGapLeakMarkers(this.lines,open)
        .filter(({x,y}) => !mask || mask[Math.round(y)*w+Math.round(x)]);
    });
    const color = p.colorMode === 'preserve' ? null : rgbOf(p.colorMode === 'foreground' ? foreground : p.colorMode === 'custom' ? p.customColor : '#000000');
    stage(3,[p.lineWidth,p.widthDelta,p.followOriginalWidth,p.edgeMode,p.colorMode,color,p.outputFormat],() => {
      let rgba: Uint8Array, strokes: CleanStroke[] = [];
      if (p.mode === 'preserve') {
        rgba = changeLineWidth(this.prepared.pixels!,w,h,p.widthDelta*scale/2,true);
        tint(rgba,color,p.edgeMode);
      } else {
        const lines = withLineWidth(this.lines,Math.min(12,Math.max(0.5,p.lineWidth))*scale,p.followOriginalWidth);
        if(!src.strokes && p.followOriginalWidth && p.multiStrokeCleanup==='smart') {
          // A thick intersection should not turn the whole adjoining contour into a hairline.
          for(const line of lines)for(const q of line.points){
            const pressure=Math.min(1,(q.a??1)*1.65);
            const floor=p.lineWidth*scale*(.30+.15*pressure);
            const density=this.density?.(q.x,q.y)??0;
            q.halfWidth=Math.max(floor,q.halfWidth*(.62+.38*pressure))*(1-.28*density);
          }
        }
        strokes = fitCornerPreservingStrokes(lines,p.smoothStrength/100);
        for(let i=0;i<strokes.length;i++) {
          if(protectedLine(this.lines[i],marks)) strokes[i]=fitCornerPreservingStrokes([this.lines[i]])[0];
          else if(color!==null) {
            strokes[i].color='#'+color.toString(16).padStart(6,'0');
            if(!src.strokes && p.multiStrokeCleanup==='smart') strokes[i].opacity=1;
          }
        }
        if(!src.strokes && !marks.length && p.multiStrokeCleanup==='smart' && p.smoothStrength>0) {
          alignSketchJunctions(strokes,p.smoothStrength/100);
          if(p.mergeRadius>0) strokes=simplifySketchJunctions(strokes,this.prepared.pixels!,w,scale);
        }
        rgba = rasterizeCleanStrokes(strokes,w,h,p.edgeMode);
      }
      const { areas, pixels }=this.prepared;
      if (areas && pixels) for(let k=0;k<areas.length;k++) {
        const i=4*k;
        if(areas[k]===2) rgba.fill(0,i,i+4);
        if(areas[k]===3 && (p.mode==='preserve' || p.outputFormat==='raster')) rgba.set(pixels.subarray(i,i+4),i);
      }
      const auxiliary = this.prepared.auxiliary?.slice();
      const outputFormat = p.mode === 'preserve' ? 'raster' : p.outputFormat;
      if (this.prepared.keepPaper && outputFormat === 'raster') {
        for (let i = 0; i < rgba.length; i += 4) {
          const white = 255-rgba[i+3];
          for (let k = i; k < i+4; k++) rgba[k] += white;
        }
      }
      if (mask) {
        maskPixels(rgba,mask);
        if (auxiliary) maskPixels(auxiliary,mask);
      }
      this.output = { rgba, strokes: outputFormat === 'vector' ? strokes : [], markers: this.markers, auxiliary, outputFormat };
    });
    return this.output;
  }
}

export function buildCleanupDiffOverlay(source: Uint8Array, cleaned: Uint8Array, w: number, h: number) {
  const out = new Uint8Array(w*h*4), before = inkOf(source,w*h), after = inkOf(cleaned,w*h);
  for (let i = 0; i < out.length; i += 4) {
    const d = after(i)-before(i);
    if (Math.abs(d) > 28) out.set(d > 0 ? [0,230,192,255] : [255,77,32,255],i);
  }
  return out;
}

/** Four-connected paint reaches the outside edge of the drawing. */
export function probeFillLeak(rgba: Uint8Array, w: number, h: number, seedX: number, seedY: number) {
  const ink = inkOf(rgba,w*h), start = Math.floor(seedY)*w+Math.floor(seedX);
  if (!Number.isFinite(start) || seedX < 0 || seedY < 0 || seedX >= w || seedY >= h) return true;
  if (ink(start*4) >= 64) return false;
  const seen = new Uint8Array(w*h), queue = new Int32Array(w*h);
  queue[0] = start; seen[start] = 1;
  let tail = 1;
  for (let i = 0; i < tail; i++) {
    const p = queue[i];
    if (p < w || p >= w*(h-1) || p%w === 0 || p%w === w-1) return true;
    for (const q of [p-1,p+1,p-w,p+w]) if (!seen[q] && ink(q*4) < 64) {
      seen[q] = 1; queue[tail++] = q;
    }
  }
  return false;
}
