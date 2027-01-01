import { Mesh, MeshGeometry, Shader, type Renderer, type RenderTexture, type Texture } from 'pixi.js';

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

// Multiply and overlay modify straight colour only. A source-over tiling sprite
// would deposit paper even where there was no ink, including transparent holes.
const fragment = `
  in vec2 vUV;
  uniform sampler2D uInk;
  uniform sampler2D uPaper;
  uniform vec4 uTile;
  uniform vec2 uMix;
  out vec4 finalColor;
  void main(){
    vec4 ink = texture(uInk, vUV);
    vec4 paper = texture(uPaper, fract(vUV*uTile.xy+uTile.zw));
    vec3 grain = paper.rgb / max(paper.a,0.000001);
    vec3 scaled = ink.rgb * grain;
    vec3 overlay = mix(2.*scaled, ink.a-2.*(ink.a-ink.rgb)*(1.-grain),step(vec3(.5*ink.a),ink.rgb));
    finalColor = vec4(mix(ink.rgb, mix(scaled, overlay, uMix.y), paper.a*uMix.x), ink.a);
  }`;

export class PaperGrain {
  private readonly geometry = new MeshGeometry({});
  private readonly tile = new Float32Array(4);
  private readonly mix = new Float32Array(2);
  private readonly shader: Shader;
  private readonly mesh: Mesh<MeshGeometry, Shader>;

  constructor(readonly ink: RenderTexture, readonly paper: Texture) {
    this.shader = Shader.from({gl:{vertex, fragment}, resources:{
      uInk: ink.source, uPaper: paper.source,
      settings: {uTile: {value:this.tile,type:'vec4<f32>'}, uMix: {value:this.mix,type:'vec2<f32>'}},
    }});
    this.mesh = new Mesh({geometry:this.geometry,shader:this.shader});
    this.mesh.blendMode = 'none';
  }

  render(renderer: Renderer, output: RenderTexture, x: number, y: number, w: number, h: number,
    scale: number, density: number, overlay: boolean) {
    const tw = this.paper.width * scale, th = this.paper.height * scale;
    this.tile.set([this.ink.width/tw, this.ink.height/th, (x%tw)/tw, (y%th)/th]);
    this.mix.set([Math.min(1,density), Number(overlay)]);
    const u=w/this.ink.width, v=h/this.ink.height;
    this.geometry.positions = new Float32Array([0,0,w,0,w,h,0,h]);
    this.geometry.uvs = new Float32Array([0,0,u,0,u,v,0,v]);
    renderer.render({container:this.mesh,target:output,clear:true,clearColor:[0,0,0,0]});
  }

  destroy() {
    this.mesh.destroy();
    this.shader.destroy();
    this.geometry.destroy();
  }
}
