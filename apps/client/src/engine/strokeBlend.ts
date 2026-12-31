import { Container, Mesh, MeshGeometry, Rectangle, RenderTexture, Shader, Sprite, Texture, type Renderer } from 'pixi.js';
import type { StrokeBlendMode } from '@atelier/shared';
import type { BrushTarget, Rect } from './LayerManager';

type Mode = Exclude<StrokeBlendMode, 'normal'>;
const SIZE = 256;
const vertex = `
  in vec2 aPosition;
  in vec2 aUV;
  uniform mat3 uProjectionMatrix;
  uniform mat3 uWorldTransformMatrix;
  uniform mat3 uTransformMatrix;
  out vec2 vUV;
  void main(){
    vUV = aUV;
    gl_Position = vec4((uProjectionMatrix * uWorldTransformMatrix * uTransformMatrix * vec3(aPosition,1.)).xy,0.,1.);
  }`;
const blend = {
  multiply: 'b*s', screen: 'b+s-b*s', darken: 'min(b,s)', lighten: 'max(b,s)',
  overlay: 'mix(2.*b*s,1.-2.*(1.-b)*(1.-s),step(vec3(.5),b))',
};

function fragment(mode: Mode, locked: boolean) {
  return `
    in vec2 vUV;
    uniform sampler2D uBase;
    uniform sampler2D uInk;
    out vec4 finalColor;
    void main(){
      vec4 d = texture(uBase, vUV);
      vec4 p = texture(uInk, vUV);
      vec3 b = d.rgb / max(d.a, 0.000001);
      vec3 s = p.rgb / max(p.a, 0.000001);
      vec3 rgb = d.rgb * (1.-p.a) + d.a*p.a*(${blend[mode]});
      finalColor = ${locked ? 'vec4(rgb,d.a)' : 'vec4(rgb + p.rgb*(1.-d.a), d.a+p.a*(1.-d.a))'};
    }`;
}

function copyBase(renderer: Renderer, target: BrushTarget, dest: RenderTexture, x: number, y: number) {
  if (!(target instanceof RenderTexture)) return !!target.copyTo?.(dest,x,y,SIZE,SIZE);
  const w=Math.min(SIZE,target.width-x), h=Math.min(SIZE,target.height-y);
  if (x<0 || y<0 || w<=0 || h<=0) return false;
  const texture=new Texture({source:target.source,frame:new Rectangle(x,y,w,h)});
  const sprite=new Sprite(texture);
  const group=new Container();
  group.addChild(sprite);
  renderer.render({container:group,target:dest,clear:true,clearColor:[0,0,0,0]});
  group.destroy({children:true});
  texture.destroy(false);
  return true;
}

type Tile = { base: RenderTexture; ink: RenderTexture; shader: Shader; geometry: MeshGeometry; mesh: Mesh<MeshGeometry, Shader> };
function release(tile: Tile) {
  tile.mesh.destroy();
  tile.geometry.destroy();
  tile.shader.destroy(false);
  tile.base.destroy(true);
  tile.ink.destroy(true);
}

/** A dab batch adds ink. Only the accumulated ink blends with the untouched layer below it. */
export class StrokeBlend {
  private tiles=new Map<string,Tile>();
  private group=new Container();
  constructor(private renderer:Renderer, private budget:number) {}

  clear() {
    for(const tile of this.tiles.values()) release(tile);
    this.tiles.clear();
  }

  draw(target:BrushTarget, stroke:Sprite, area:Rect, mode:Mode, locked:boolean, canvas: Rect, highPrecision:boolean,
    output:(group:Container,area:Rect)=>void) {
    const {x,y,w,h}=area;
    const batch=new Container();
    batch.addChild(stroke);
    try {
      for(let ty=Math.floor(y/SIZE)*SIZE;ty<y+h;ty+=SIZE) {
        for(let tx=Math.floor(x/SIZE)*SIZE;tx<x+w;tx+=SIZE) {
          const left=Math.max(tx,x,canvas.x), top=Math.max(ty,y,canvas.y);
          const right=Math.min(tx+SIZE,x+w,canvas.x+canvas.w), bottom=Math.min(ty+SIZE,y+h,canvas.y+canvas.h);
          if(right<=left || bottom<=top) continue;
          const key=tx+'_'+ty+'_'+mode+'_'+locked;
          let tile=this.tiles.get(key);
          const fresh=!tile;
          if(tile) this.tiles.delete(key);
          else {
            // Bound transient GPU memory on long strokes. Older tiles have already been written.
            if(this.tiles.size>=this.budget) {
              const oldest=this.tiles.entries().next().value!;
              release(oldest[1]);
              this.tiles.delete(oldest[0]);
            }
            const format=highPrecision?'rgba16float':'rgba8unorm';
            const base=RenderTexture.create({width:SIZE,height:SIZE,resolution:1,format});
            if(!copyBase(this.renderer,target,base,tx,ty)){
              base.destroy(true);
              // The layer may still be fetching a swapped tile. Preserve the dab via the
              // regular deferred draw rather than sampling transparent black or dropping ink.
              const view=new Texture({source:stroke.texture.source,frame:new Rectangle(left-x,top-y,right-left,bottom-top)});
              const dab=new Sprite(view);
              dab.position.set(left,top);
              dab.blendMode=locked ? ('source-atop' as Sprite['blendMode']) : 'normal';
              this.group.addChild(dab);
              try { output(this.group,{x:left,y:top,w:right-left,h:bottom-top}); }
              finally { this.group.removeChildren(); dab.destroy(); view.destroy(false); }
              continue;
            }
            const ink=RenderTexture.create({width:SIZE,height:SIZE,resolution:1,format});
            const shader=Shader.from({gl:{vertex,fragment:fragment(mode,locked)},resources:{uBase:base.source,uInk:ink.source}});
            const geometry=new MeshGeometry({});
            const mesh=new Mesh({geometry,shader});
            mesh.blendMode='none';
            tile={base,ink,geometry,shader,mesh};
          }
          this.tiles.set(key,tile);
          stroke.position.set(x-tx,y-ty);
          stroke.blendMode='normal';
          this.renderer.render({container:batch,target:tile.ink,clear:fresh,clearColor:[0,0,0,0]});
          const u=(left-tx)/SIZE, v=(top-ty)/SIZE, r=(right-tx)/SIZE, b=(bottom-ty)/SIZE;
          tile.geometry.positions=new Float32Array([left,top,right,top,right,bottom,left,bottom]);
          tile.geometry.uvs=new Float32Array([u,v,r,v,r,b,u,b]);
          this.group.addChild(tile.mesh);
          try { output(this.group,{x:left,y:top,w:right-left,h:bottom-top}); }
          finally { this.group.removeChildren(); }
        }
      }
    } finally {
      stroke.position.set(x,y);
      batch.destroy();
    }
  }
}
