// 3D Cumberland riverwalk. Walkers stay near the origin heading +x; the world scrolls past them.
// River is at z < 0, land at z > 0, and the railroad bridge stands behind them so it shares frame with their faces.
import * as T from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { createWeather } from './weather.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const NEAR = 50, LOOP = 168;             // scenery lives in x = NEAR-LOOP .. NEAR
const LAT = 36.53, LON = -87.36;         // Clarksville, TN
const rnd = (s => () => ((s = Math.imul(s ^ s >>> 15, 2246822519) + 0x6d2b79f5 | 0) >>> 0) / 4294967296)(77);
const lerp = (a, b, t) => a + (b - a) * t, clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const smooth = (a, b, x) => { x = clamp((x - a) / (b - a)); return x * x * (3 - 2 * x); };

/* ---------- sun position ---------- */
export function sunAltAz(date) {
  const r = Math.PI / 180, d = date.getTime() / 864e5 + 2440587.5 - 2451545;
  const g = r * (357.529 + .98560028 * d), q = 280.459 + .98564736 * d;
  const L = r * (q + 1.915 * Math.sin(g) + .02 * Math.sin(2 * g)), e = r * 23.439;
  const dec = Math.asin(Math.sin(e) * Math.sin(L)), ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L));
  const h = r * ((18.697374558 + 24.06570982441908 * d) % 24 * 15 + LON) - ra;
  const alt = Math.asin(Math.sin(LAT * r) * Math.sin(dec) + Math.cos(LAT * r) * Math.cos(dec) * Math.cos(h));
  return { alt: alt / r, morning: Math.sin(h) < 0 };
}

/* ---------- time-of-day palette, keyed by sun altitude in degrees ---------- */
const KEYS = [ // alt, zenith, mid, horizon, sunlight, sun strength, ambient sky, ambient ground, ambient strength
  [-18, '#070d24', '#101c40', '#1d2c55', '#8fa8e0', .55, '#4a62a8', '#343a58', 2.6],
  [-7, '#16204a', '#3a3a72', '#8a5a80', '#8fa0dc', .6, '#5a66a8', '#3c3852', 2.1],
  [-1, '#3d4a86', '#b06f92', '#ff9d62', '#ff9a6a', 1.3, '#a98fc0', '#7a6068', 2.5],
  [5, '#7088c0', '#e8a8a0', '#ffd08a', '#ffb870', 3.0, '#d8c0d0', '#a08468', 2.5],
  [16, '#2f74c4', '#86bce6', '#f3e3c6', '#ffdca4', 4.1, '#b4cdf0', '#9c8f70', 1.9],
  [40, '#1f6cc8', '#68b0ea', '#d3ebf7', '#fff0cf', 4.3, '#b8d4f4', '#98946e', 1.9],
].map(k => k.map((v, i) => typeof v === 'string' ? new T.Color(v) : v));
function palette(alt) {
  let i = 0; while (i < KEYS.length - 2 && alt > KEYS[i + 1][0]) i++;
  const a = KEYS[i], b = KEYS[i + 1], t = clamp((alt - a[0]) / (b[0] - a[0]));
  return a.map((v, j) => v.isColor ? v.clone().lerp(b[j], t) : lerp(v, b[j], t));
}

/* ---------- small helpers ---------- */
const canvasTex = (w, h, draw, rep) => {
  const c = document.createElement('canvas'); c.width = w; c.height = h; draw(c.getContext('2d'), w, h);
  const t = new T.CanvasTexture(c); t.colorSpace = T.SRGBColorSpace; t.anisotropy = 4;
  if (rep) { t.wrapS = t.wrapT = T.RepeatWrapping; t.repeat.set(...rep); } return t;
};
const mat = (color, o = {}) => new T.MeshStandardMaterial({ color, roughness: .85, metalness: 0, ...o });
const box = (w, h, d, x = 0, y = 0, z = 0) => new T.BoxGeometry(w, h, d).translate(x, y, z);
const beam = (a, b, w) => { // square bar between two points
  const A = new T.Vector3(...a), B = new T.Vector3(...b), L = A.distanceTo(B);
  const m = new T.Matrix4().compose(A.clone().add(B).multiplyScalar(.5), new T.Quaternion().setFromUnitVectors(new T.Vector3(0, 1, 0), B.clone().sub(A).normalize()), new T.Vector3(1, 1, 1));
  return new T.BoxGeometry(w, L, w).applyMatrix4(m);
};
const brickTex = (rep, base, dark, mortar) => canvasTex(256, 256, (g, w, h) => {
  g.fillStyle = mortar; g.fillRect(0, 0, w, h);
  for (let r = 0; r < 16; r++) for (let c = -1; c < 8; c++) {
    g.fillStyle = new T.Color(base).lerp(new T.Color(dark), rnd() * .8).getStyle(); g.fillRect(c * 32 + (r % 2) * 16 + 1, r * 16 + 1, 30, 14);
  }
}, rep);

// Character textures pack unrelated patches side by side, and ordinary mipmaps bleed them together as light specks
// when the figure is small. Average 16 finer samples per pixel instead.
// Marks the hands using their bone weights so crisp() can paint knitted gloves over them.
const addGloves = m => {
  const { skinIndex: I, skinWeight: W, position: P } = m.geometry.attributes, hands = new Set(m.skeleton.bones.map((b, i) => /Hand$/.test(b.name) ? i : -1)), a = new Float32Array(P.count);
  for (let i = 0; i < P.count; i++) for (const k of ['X', 'Y', 'Z', 'W']) if (hands.has(I['get' + k](i))) a[i] += W['get' + k](i);
  m.geometry.setAttribute('glove', new T.BufferAttribute(a, 1));
};
const crisp = (m, gloves) => { m.customProgramCacheKey = () => 'crisp' + !!gloves; m.onBeforeCompile = sh => { sh.fragmentShader = sh.fragmentShader.replace('#include <map_fragment>', `
  vec2 gx=dFdx(vMapUv),gy=dFdy(vMapUv);vec4 acc=vec4(0.);
  for(int i=0;i<16;i++){vec2 o=(vec2(float(i%4),float(i/4))+.5)/4.-.5;acc+=textureGrad(map,vMapUv+gx*o.x+gy*o.y,gx*.2,gy*.2);}
  diffuseColor*=acc/16.;${gloves ? `vec3 dc=diffuseColor.rgb;float skin=smoothstep(.05,.16,dc.r-dc.b)*smoothstep(.35,.6,vGlove),lu=dot(dc,vec3(.3,.6,.1));diffuseColor.rgb=mix(dc,vec3(.085,.092,.095)*(.75+.5*lu),skin);` : ''}`);
  if (gloves) { sh.vertexShader = 'attribute float glove;varying float vGlove;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\nvGlove=glove;'); sh.fragmentShader = 'varying float vGlove;\n' + sh.fragmentShader; } }; };
const GLSL_NOISE = `
float h21(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
float vn(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(h21(i),h21(i+vec2(1,0)),f.x),mix(h21(i+vec2(0,1)),h21(i+vec2(1,1)),f.x),f.y);}
float fbm(vec2 p){float a=.5,s=0.;for(int i=0;i<5;i++){s+=a*vn(p);p=p*2.03+17.1;a*=.5;}return s;}
float puff(vec2 p){vec2 i=floor(p),f=fract(p);float m=1.;for(int y=-1;y<2;y++)for(int x=-1;x<2;x++){vec2 o=vec2(float(x),float(y));float a=h21(i+o);vec2 c=o+vec2(a,fract(a*57.3))-f;m=min(m,length(c)/(.75+.4*fract(a*91.7)));}return 1.-m;}
vec3 skyCol(vec3 d,vec3 z,vec3 m,vec3 h){float y=max(d.y,0.);return mix(mix(h,m,smoothstep(0.,.22,y)),z,smoothstep(.15,.75,y));}`;

// Adds painted detail to a flat-coloured material: 'woods' draws lit tree crowns, 'lawn' drifts light and dark grass.
const detail = (m, kind, U) => { m.onBeforeCompile = sh => {
  sh.uniforms.uScroll = U.detail; sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vW;').replace('#include <project_vertex>', '#include <project_vertex>\nvW=(modelMatrix*vec4(position,1.)).xyz;');
  sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vW;uniform float uScroll;' + GLSL_NOISE).replace('#include <map_fragment>', '#include <map_fragment>\n' + (kind === 'woods'
    ? `vec2 q=vec2(vW.x+WSCROLL,vW.y*1.25)*.34;float cr=puff(q),ab=puff(q+vec2(.12,.34)),sm=puff(q*2.7);float tone=.62+cr*.5+(cr-ab)*1.1+sm*.18;
       diffuseColor.rgb*=clamp(tone,.35,1.6)*mix(vec3(.86,.98,.86),vec3(1.16,1.06,.78),vn(q*.55+4.));`
    : kind === 'path' ? '' : `vec2 q=vec2(vW.x+uScroll,vW.z);float n=fbm(q*.22),k=fbm(q*1.3+7.);diffuseColor.rgb*=mix(vec3(.72,.82,.66),vec3(1.2,1.12,.86),smoothstep(.25,.72,n))*(.82+.36*k);`).replace('WSCROLL', '(uScroll*' + (m.userData.sp || 0).toFixed(3) + ')'));
}; m.customProgramCacheKey = () => kind + (m.userData.sp || 0); return m; };
// Lets snow settle on whatever faces up, and darkens things when they are wet.
const weathered = (m, WX, settle = 1) => { const prev = m.onBeforeCompile, key = m.customProgramCacheKey.call(m); m.onBeforeCompile = (sh, rr) => {
  prev.call(m, sh, rr); sh.uniforms.uSnow = WX.snow; sh.uniforms.uWet = WX.wet; sh.uniforms.uSkyH = WX.sky;
  sh.fragmentShader = 'uniform float uSnow,uWet;uniform vec3 uSkyH;\n' + sh.fragmentShader.replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
    float upw=inverseTransformDirection(normal,viewMatrix).y;float sn=smoothstep(.95-uSnow*.9,1.1-uSnow*.75,upw)*min(1.,uSnow*1.6)*${settle.toFixed(2)};
    diffuseColor.rgb*=1.-.34*uWet*step(.3,upw);diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.86,.9,.96),sn);roughnessFactor=mix(roughnessFactor,.35,uWet*step(.5,upw)*(1.-sn));
    ${settle < .9 && settle > .5 ? `{vec2 pq=vec2(vW.x+uScroll,vW.z);float pud=smoothstep(.62-.22*uWet,.72-.18*uWet,fbm(pq*vec2(.55,.9)+3.))*uWet;float fr=pow(1.-max(dot(normalize(vViewPosition),normal),0.),2.5);totalEmissiveRadiance+=uSkyH*(pud*.75+.18*uWet)*fr*(1.-sn);diffuseColor.rgb*=1.-.45*pud;}` : ''}`);
}; m.customProgramCacheKey = () => key + '|wx' + settle; m.needsUpdate = true; };
/* ---------- scene ---------- */
export async function createRiverwalk(canvas, { walkers, now = () => new Date(), reducedMotion = false, hold = 16, move = 6, onNight = () => {} } = {}) {
  const renderer = new T.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 1.75));
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = T.PCFSoftShadowMap;
  renderer.toneMapping = T.NeutralToneMapping; renderer.toneMappingExposure = .92;
  const scene = new T.Scene(), cam = new T.PerspectiveCamera(35, 2, .1, 900);
  scene.fog = new T.Fog(0xffffff, 45, 260);
  const hemi = new T.HemisphereLight(0xffffff, 0x888888, 1); scene.add(hemi);
  const sun = new T.DirectionalLight(0xffffff, 3); sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -32, right: 20, top: 22, bottom: -22, near: 1, far: 140 }); sun.shadow.bias = -.0004; sun.shadow.normalBias = .04;
  scene.add(sun, sun.target);
  const fill = new T.DirectionalLight(0xffe8d8, .7); fill.position.set(10, 4, 4); scene.add(fill); // soft light on faces

  /* sky */
  const U = { z: { value: new T.Color() }, m: { value: new T.Color() }, h: { value: new T.Color() }, sunDir: { value: new T.Vector3(0, 1, 0) }, sunC: { value: new T.Color() }, t: { value: 0 }, night: { value: 0 }, cover: { value: .5 }, scroll: { value: 0 }, detail: { value: 0 }, grey: { value: 0 }, haze: { value: 0 }, flash: { value: 0 }, fogC: { value: new T.Color() }, fogR: { value: new T.Vector2(45, 260) } }; U.noise = GLSL_NOISE;
  const WX = { snow: { value: 0 }, wet: { value: 0 }, sky: U.h };
  const sky = new T.Mesh(new T.SphereGeometry(700, 32, 20), new T.ShaderMaterial({
    side: T.BackSide, depthWrite: false, fog: false, uniforms: (({ noise, ...u }) => u)(U),
    vertexShader: 'varying vec3 d;void main(){d=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
    fragmentShader: `varying vec3 d;uniform vec3 z,m,h,sunDir,sunC,fogC;uniform float t,night,cover,grey,haze,flash;${GLSL_NOISE}
    void main(){vec3 v=normalize(d);vec3 c=skyCol(v,z,m,h);float s=max(dot(v,sunDir),0.);
      float az=atan(v.z,-v.x);vec2 st=vec2(az*150.,v.y*210.);float star=step(.991,h21(floor(st)))*smoothstep(.34,.0,length(fract(st)-.5));
      float open=1.-grey;c+=star*night*open*smoothstep(.04,.3,v.y)*(.6+.4*sin(t*2.+h21(floor(st))*40.));
      c+=sunC*(pow(s,6.)*.16+pow(s,60.)*.35*open)*(1.-night*.75);
      c=mix(c,mix(sunC*1.5,vec3(.95,.97,1.),night),smoothstep(.99935,.9996,s)*smoothstep(-.02,.01,v.y)*open);
      vec2 p=v.xz/(v.y+.16)*1.1+vec2(t*.006,0.);float n=fbm(p),n2=fbm(p+sunDir.xz*.22);
      float a=smoothstep(1.-cover-.06,1.-cover+.24,n)*smoothstep(.0,.13,v.y);
      vec3 lit=mix(h,vec3(1.),.55)*(.55+.45*length(sunC)/1.7),shade=mix(m,z,.45);
      vec3 cl=mix(shade,lit,clamp(.5+(n-n2)*3.2,0.,1.));cl=mix(cl,z*1.9+.02,night*.85);
      c=mix(c,cl,a*.6);
      vec2 q=vec2(az*3.2+t*.0035,v.y*7.5);float bank=vn(vec2(az*2.1+t*.0035,3.))*.75+vn(vec2(az*5.3,8.))*.25;
      float top=.06+.34*smoothstep(.36,.85,bank),shape=puff(q*1.5)*.62+fbm(q*3.)*.38,up=puff(q*1.5+vec2(sunDir.x*.0-.10,.20))*.62+fbm(q*3.+vec2(-.2,.4))*.38;
      float body=smoothstep(.0,.10,shape-.30-.55*smoothstep(top*.35,top,v.y))*smoothstep(.025,.075,v.y)*smoothstep(.36,.46,bank);
      float l=clamp(.62+(shape-up)*2.3+(v.y/top-.45)*.45,0.,1.);
      vec3 bright=mix(vec3(1.02,1.,.97),h*1.05,.28)*(.4+.6*min(1.,length(sunC)/1.6)),dark=mix(mix(m,h,.45),z,.28)*.92;
      vec3 cu=mix(mix(dark,bright,l),z*2.+.02,night*.88);c=mix(c,mix(cu,h,.3*smoothstep(.16,.03,v.y)),body*mix(.96,.6,night)*smoothstep(0.,.2,cover)*open);
      vec2 o=v.xz/(v.y+.22)*.9+vec2(t*.012,t*.004);float od=fbm(o*1.3+fbm(o*.8)*1.2);c=mix(c,skyCol(v,z,m,h)*(.72+.56*od),grey*smoothstep(.0,.2,v.y));
      c+=flash*vec3(.55,.6,.75)*(.35+.9*od);c=mix(c,fogC,min(1.,haze*1.6)*smoothstep(.15+haze*1.1,haze*.28,v.y));gl_FragColor=vec4(c,1.);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }` })); sky.renderOrder = -10; scene.add(sky);

  /* river */
  const river = new T.Mesh(new T.PlaneGeometry(900, 110, 1, 1).rotateX(-Math.PI / 2).translate(-100, -2.6, -63), new T.ShaderMaterial({
    transparent: true, uniforms: { ...(({ noise, ...u }) => u)(U), cam: { value: cam.position }, hz: { value: new T.Color() } },
    vertexShader: 'varying vec3 w;void main(){w=(modelMatrix*vec4(position,1.)).xyz;gl_Position=projectionMatrix*viewMatrix*vec4(w,1.);}',
    fragmentShader: `varying vec3 w;uniform vec3 z,m,h,sunDir,sunC,cam,fogC;uniform vec2 fogR;uniform float t,night,scroll,grey,flash;${GLSL_NOISE}
    void main(){vec2 p=vec2(w.x+scroll,w.z);float dist=length(w-cam);float k=1./(1.+dist*.018);
      vec2 q=p*vec2(.35,1.1);float a=fbm(q+vec2(t*.25,t*.12)),b=fbm(q*1.9-vec2(t*.2,-t*.18)+9.);
      vec3 n=normalize(vec3((a-.5)*.5*k,1.,(b-.5)*.75*k));vec3 v=normalize(w-cam),r=reflect(v,n);r.y=abs(r.y);
      vec3 c=skyCol(r,z,m,h);float f=.25+.75*pow(1.-max(dot(-v,n),0.),3.);
      vec3 deep=mix(vec3(.035,.16,.21),vec3(.012,.025,.06),night)*(.5+.5*length(sunC));
      float shore=smoothstep(.17+.05*vn(vec2(w.x*.05+scroll*.02,1.)),.05,r.y+(b-.5)*.12)*smoothstep(12.,60.,dist)*step(r.z,-.05);c=mix(c,mix(vec3(.13,.24,.11),h*.35,.35)*(.35+.4*length(sunC)),shore*.72*(1.-night*.7));
      c=mix(deep,c*.92,f);float g=max(dot(r,sunDir),0.);
      c+=sunC*(pow(g,90.)*1.3+pow(g,9.)*.12)*(1.-night*.55);c+=smoothstep(.6,.75,b)*.07*(1.-night);float sp=step(.985,h21(floor(p*vec2(5.,9.))+floor(t*3.)))*smoothstep(.5,.62,a);c+=sunC*sp*.55*(1.-night)*smoothstep(90.,10.,dist);
      c+=flash*.12;c=mix(c,h,smoothstep(120.,420.,dist)*.8);float fo=smoothstep(fogR.x,fogR.y,dist)*step(fogR.y,250.);c=mix(c,fogC,fo);gl_FragColor=vec4(c,mix(.84,1.,fo));
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }` })); scene.add(river);

  /* ground that never ends: texture offset scrolls */
  const grassTex = canvasTex(512, 512, (g, w, h) => {
    g.fillStyle = '#6b8446'; g.fillRect(0, 0, w, h);
    for (let i = 0; i < 9000; i++) { g.strokeStyle = ['#5d763c', '#7d9650', '#94a660', '#526a38'][i % 4]; g.globalAlpha = .5; g.beginPath(); const x = rnd() * w, y = rnd() * h; g.moveTo(x, y); g.lineTo(x + rnd() * 4 - 2, y - 4 - rnd() * 6); g.stroke(); }
  }, [75, 10]);
  const paverTex = canvasTex(512, 512, (g, w, h) => {   // warm pavers with a brick border, like the concept art
    g.fillStyle = '#b9a58f'; g.fillRect(0, 0, w, h);
    for (let y = 0; y < 16; y++) for (let x = -1; x < 8; x++) { const edge = y < 2 || y > 13; g.fillStyle = new T.Color(edge ? '#9a6450' : '#c9b6a0').lerp(new T.Color(edge ? '#7f4d3c' : '#b09a85'), rnd()).getStyle(); g.fillRect(x * 64 + (y % 2) * 32 + 1, y * 32 + 1, 62, 30); }
    g.fillStyle = '#9a6450'; g.fillRect(0, 0, 18, h);
  }, [75, 1]);
  const strip = (tex, w, x, y, z, rx = 0) => { const m = new T.Mesh(new T.PlaneGeometry(300, w).rotateX(-Math.PI / 2 + rx), mat(0xffffff, { map: tex })); m.position.set(-60 + x, y, z); m.receiveShadow = true; scene.add(m); return m; };
  const path = detail(strip(paverTex, 4.4, 0, .01, 0).material, 'path', U); path.userData.settle = .72; detail(strip(grassTex, 40, 0, -.02, 22.2).material, 'lawn', U);
  const bank = grassTex.clone(); bank.repeat.set(75, 1.5); detail(strip(bank, 7, 0, -1.5, -5.35, -.45).material, 'lawn', U);
  const curb = mat(0xcfc2ae); for (const z of [-2.35, 2.35]) { const m = new T.Mesh(box(300, .22, .3, -60, .06, z), curb); m.receiveShadow = true; scene.add(m); }

  /* scrolling props */
  const props = [];                       // {o, x}
  const put = (o, x, z, ry = 0, s = 1) => { o.position.set(0, 0, z); o.rotation.y = ry; o.scale.setScalar(s); o.userData.s = s; scene.add(o); props.push({ o, x }); return o; };
  const shadow = m => { m.castShadow = m.receiveShadow = true; return m; };
  const iron = mat(0x23282c, { roughness: .5 });

  // river railing with stone posts, one 6 m bay repeated
  const bars = [box(6, .06, .07, 0, 1.08, 0), box(6, .05, .05, 0, .18, 0), box(6, .04, .04, 0, .92, 0)];
  for (let i = -19; i < 20; i++) bars.push(box(.028, .9, .028, i * .15, .62, 0));
  const railG = mergeGeometries(bars), postG = mergeGeometries([box(.5, 1.15, .5, 3, .57, 0), box(.64, .12, .64, 3, 1.2, 0)]), stone = mat(0xc8b79e);
  for (let i = 0; i < LOOP / 6; i++) { const g = new T.Group(); g.add(shadow(new T.Mesh(railG, iron)), shadow(new T.Mesh(postG, stone))); put(g, i * 6, -2.75); }

  // lamps
  const lampG = mergeGeometries([new T.CylinderGeometry(.05, .07, 3, 10).translate(0, 1.5, 0), new T.CylinderGeometry(.13, .2, .5, 10).translate(0, .25, 0), new T.ConeGeometry(.27, .24, 6).translate(0, 3.72, 0), new T.CylinderGeometry(.2, .12, .08, 6).translate(0, 3.06, 0), new T.SphereGeometry(.05).translate(0, 3.88, 0)]);
  const glassM = new T.MeshStandardMaterial({ color: 0xfff0d0, emissive: 0xffb45a, emissiveIntensity: 0, roughness: .4 });
  const glowTex = canvasTex(128, 128, g => { const r = g.createRadialGradient(64, 64, 0, 64, 64, 64); r.addColorStop(0, 'rgba(255,210,140,1)'); r.addColorStop(.25, 'rgba(255,180,90,.35)'); r.addColorStop(1, 'rgba(255,160,70,0)'); g.fillStyle = r; g.fillRect(0, 0, 128, 128); });
  const glowM = new T.SpriteMaterial({ map: glowTex, blending: T.AdditiveBlending, depthWrite: false, opacity: 0 });
  const poolM = new T.MeshBasicMaterial({ map: glowTex, blending: T.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0 });
  for (let i = 0; i < LOOP / 12; i++) {
    const g = new T.Group(), s = new T.Sprite(glowM), p = new T.Mesh(new T.PlaneGeometry(8, 8).rotateX(-Math.PI / 2), poolM);
    s.position.y = 3.35; s.scale.setScalar(3); p.position.y = .05;
    g.add(shadow(new T.Mesh(lampG, iron)), new T.Mesh(new T.CylinderGeometry(.2, .13, .5, 6).translate(0, 3.35, 0), glassM), s, p); put(g, i * 12 + 6, -2.42);
  }
  const lampLights = [0, 1].map(i => { const l = new T.PointLight(0xffb060, 0, 16, 1.6); l.position.set(0, 3.3, -2.2); scene.add(l); return l; });

  // trees: leaf cards on a few blobs, lit as if round
  const leafTex = canvasTex(128, 128, g => { for (let i = 0; i < 46; i++) { const a = rnd() * 6.28, r = Math.sqrt(rnd()) * 48; g.save(); g.translate(64 + Math.cos(a) * r, 64 + Math.sin(a) * r); g.rotate(rnd() * 6.28); const v = 190 + rnd() * 65 | 0; g.fillStyle = `rgb(${v},${v},${v})`; g.beginPath(); g.ellipse(0, 0, 12, 6, 0, 0, 6.28); g.fill(); g.restore(); } });
  const leafM = new T.MeshStandardMaterial({ map: leafTex, alphaTest: .5, side: T.DoubleSide, vertexColors: true, roughness: .9 });
  const leafShadow = new T.MeshDepthMaterial({ depthPacking: T.RGBADepthPacking, map: leafTex, alphaTest: .5 });
  const barkM = mat(0x7d6a58);
  const makeTree = (tones) => {
    const H = 2.2 + rnd() * .8, blobs = [[0, H + 2.4, 0, 2.0]]; for (let i = 0; i < 6; i++) { const a = i / 6 * 6.28 + rnd(); blobs.push([Math.cos(a) * 1.5, H + 1.1 + rnd() * 1.9, Math.sin(a) * 1.5, 1.1 + rnd() * .5]); }
    const P = [], N = [], C = [], UV = [], I = [], c = new T.Color(), A = new T.Color(tones[0]), B = new T.Color(tones[1]);
    for (const [bx, by, bz, br] of blobs) for (let k = 0; k < 150 * br; k++) {
      const u = rnd() * 2 - 1, a = rnd() * 6.28, s = Math.sqrt(1 - u * u), n = new T.Vector3(s * Math.cos(a), u, s * Math.sin(a)), p = n.clone().multiplyScalar(br * (.72 + rnd() * .34)).add(new T.Vector3(bx, by, bz));
      const q = new T.Quaternion().setFromUnitVectors(new T.Vector3(0, 0, 1), n).multiply(new T.Quaternion().setFromAxisAngle(new T.Vector3(1, 0, 0), (rnd() - .5) * 1.4)).multiply(new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 0, 1), rnd() * 6.28)), z = .42 + rnd() * .3, o = P.length / 3;
      const out = p.clone().sub(new T.Vector3(0, H + 1.8, 0)).normalize().lerp(n, .5).normalize(); c.copy(A).lerp(B, clamp((p.y - H) / 4.4 + (rnd() - .5) * .4));
      for (const [x, y] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) { const v = new T.Vector3(x * z, y * z, 0).applyQuaternion(q).add(p); P.push(v.x, v.y, v.z); N.push(out.x, out.y, out.z); C.push(c.r, c.g, c.b); UV.push((x + 1) / 2, (y + 1) / 2); }
      I.push(o, o + 1, o + 2, o, o + 2, o + 3);
    }
    const g = new T.BufferGeometry(); g.setAttribute('position', new T.Float32BufferAttribute(P, 3)); g.setAttribute('normal', new T.Float32BufferAttribute(N, 3)); g.setAttribute('color', new T.Float32BufferAttribute(C, 3)); g.setAttribute('uv', new T.Float32BufferAttribute(UV, 2)); g.setIndex(I);
    const tr = [new T.CylinderGeometry(.11, .21, H + 1, 9).translate(0, (H + 1) / 2, 0)]; for (const b of blobs.slice(1)) tr.push(beam([0, H * .8, 0], [b[0] * .8, b[1], b[2] * .8], .09).toNonIndexed().deleteAttribute('uv')); tr[0] = tr[0].toNonIndexed().deleteAttribute('uv');
    return { leaf: g, trunk: mergeGeometries(tr) };
  };
  const TREES = [['#2f4a26', '#8ba356'], ['#2b4630', '#759656'], ['#3f5628', '#a8ad5c'], ['#264334', '#6a8f58']].map(makeTree);
  const tree = (x, z, s) => { const k = TREES[rnd() * 4 | 0], g = new T.Group(), l = new T.Mesh(k.leaf, leafM); l.customDepthMaterial = leafShadow; g.add(shadow(l), shadow(new T.Mesh(k.trunk, barkM))); put(g, x, z, rnd() * 6.28, s); };
  for (let x = 2; x < LOOP; x += 8.5) { if (Math.abs(x - 60) > 9) tree(x + rnd() * 3, 12 + rnd() * 2, 1 + rnd() * .35); tree(x + 4 + rnd() * 3, 19 + rnd() * 4, 1.3 + rnd() * .5); tree(x + rnd() * 4, 29 + rnd() * 6, 1.7 + rnd() * .5); }
  // bushes and riverbank rocks
  const bushG = TREES.map(t => t.leaf.clone().translate(0, -4, 0).scale(.28, .2, .28));
  for (let x = 0; x < LOOP; x += 5) put(shadow(new T.Mesh(bushG[x % 4], leafM)), x + rnd() * 3, 3.7 + rnd() * .4, rnd() * 6, .5 + rnd() * .3).position.y = .1;
  for (let x = 3; x < LOOP; x += 7) put(shadow(new T.Mesh(bushG[x % 4], leafM)), x + rnd() * 4, -4.6 - rnd() * 1.4, rnd() * 6, .6 + rnd() * .4).position.y = -1.3; // low shrubs only: trees here would block the over-river camera
  const flowerTex = canvasTex(128, 128, g => { g.strokeStyle = '#4d6b35'; g.lineWidth = 3; for (let i = 0; i < 16; i++) { const x = 14 + rnd() * 100, y = 18 + rnd() * 62; g.beginPath(); g.moveTo(64 + (x - 64) * .6, 128); g.quadraticCurveTo(x, 100, x, y); g.stroke(); g.fillStyle = ['#f4d35e', '#f2ead8', '#d9668a', '#8f7ad0'][i % 4]; for (let k = 0; k < 6; k++) { g.beginPath(); g.arc(x + Math.cos(k * 1.05) * 5, y + Math.sin(k * 1.05) * 5, 4.4, 0, 7); g.fill(); } g.fillStyle = '#8a5a20'; g.beginPath(); g.arc(x, y, 3, 0, 7); g.fill(); } });
  const flowerM = new T.MeshStandardMaterial({ map: flowerTex, alphaTest: .45, side: T.DoubleSide, roughness: 1 }), flowerG = mergeGeometries([0, 1, 2].map(i => new T.PlaneGeometry(.75, .55).translate(0, .27, 0).rotateY(i * 1.05)));
  const blooms = [];
  for (let x = 1; x < LOOP; x += 5) { const g = new T.Group(); for (let i = 0; i < 6; i++) { const f = new T.Mesh(flowerG, flowerM); f.receiveShadow = true; f.position.set((rnd() - .5) * 2.4, 0, (rnd() - .5) * .9); f.rotation.y = rnd() * 3; f.scale.setScalar(.7 + rnd() * .5); g.add(f); } blooms.push(put(g, x + 2.5 + rnd(), 3.25)); }
  const rockG = new T.IcosahedronGeometry(.6, 1); { const p = rockG.attributes.position; for (let i = 0; i < p.count; i++) { const f = .8 + .4 * Math.abs(Math.sin(p.getX(i) * 9 + p.getY(i) * 7 + p.getZ(i) * 5)); p.setXYZ(i, p.getX(i) * f * 1.3, p.getY(i) * f * .8, p.getZ(i) * f); } rockG.computeVertexNormals(); }
  const rockM = mat(0xa39684, { flatShading: true }); for (let x = 0; x < LOOP; x += 1.5) { const r = put(new T.Mesh(rockG, rockM), x + rnd(), -7.9 - rnd() * 1.2, rnd() * 6, .5 + rnd() * .9); r.position.y = -2.5; }
  // benches facing the river
  const wood = mat(0x8a5a38), benchG = mergeGeometries([0, 1, 2].map(i => box(1.7, .05, .12, 0, .46, -.16 + i * .15)).concat([0, 1, 2].map(i => box(1.7, .12, .04, 0, .62 + i * .16, .28)))), legG = mergeGeometries([-.7, .7].flatMap(x => [box(.06, .46, .45, x, .23, 0), box(.06, .6, .06, x, .7, .31)]));
  for (let x = 16; x < LOOP; x += 24) { const g = new T.Group(); g.add(shadow(new T.Mesh(benchG, wood)), shadow(new T.Mesh(legG, iron))); put(g, x, 2.95); }

  /* clock tower with footbridge */
  const tower = new T.Group(), brick = mat(0xffffff, { map: brickTex([3, 9], '#a8523c', '#7e3526', '#b89a86') }), roofM = mat(0x5a4a44, { roughness: .6 });
  const M = (g, m) => tower.add(shadow(new T.Mesh(g, m)));
  M(box(5, 2, 5, 0, 1, 0), stone); M(mergeGeometries([-1.9, 1.9].flatMap(x => [-1.9, 1.9].map(z => box(1.2, 9, 1.2, x, 6.5, z)))), brick); M(box(3.4, 9, 3.4, 0, 6.5, 0), brick); M(box(5.3, .9, 5.3, 0, 7, 0), stone); M(box(5.5, 1.2, 5.5, 0, 11.6, 0), stone);
  M(new T.ConeGeometry(4.6, 3.2, 4).rotateY(Math.PI / 4).translate(0, 13.8, 0), roofM); M(mergeGeometries([-.55, .55].flatMap(x => [-.55, .55].map(z => box(.16, 1.6, .16, x, 15.4, z))).concat([box(1.5, .2, 1.5, 0, 14.7, 0)])), stone); M(new T.ConeGeometry(1.2, 1.1, 4).rotateY(Math.PI / 4).translate(0, 16.7, 0), roofM); M(box(.06, 2, .06, 0, 18, 0), iron);
  const face = document.createElement('canvas'); face.width = face.height = 256; const faceTex = new T.CanvasTexture(face); faceTex.colorSpace = T.SRGBColorSpace; const faceM = new T.MeshStandardMaterial({ map: faceTex, emissiveMap: faceTex, emissive: 0xffe2b0, emissiveIntensity: 0 });
  for (let i = 0; i < 4; i++) { const f = new T.Mesh(new T.CircleGeometry(1.05, 40), faceM), a = i * Math.PI / 2; f.position.set(Math.sin(a) * 1.74, 9.4, Math.cos(a) * 1.74); f.rotation.y = a; tower.add(f); }
  let clockMin = -1; const drawClock = d => { const m = d.getHours() * 60 + d.getMinutes(); if (m === clockMin) return; clockMin = m; const g = face.getContext('2d'); g.setTransform(1, 0, 0, 1, 128, 128); g.fillStyle = '#f6efe0'; g.fillRect(-128, -128, 256, 256); g.strokeStyle = '#2b2522'; g.lineWidth = 9; g.beginPath(); g.arc(0, 0, 121, 0, 7); g.stroke(); for (let i = 0; i < 12; i++) { g.save(); g.rotate(i * Math.PI / 6); g.fillStyle = '#2b2522'; g.fillRect(-4, -110, 8, i % 3 ? 16 : 28); g.restore(); } for (const [a, l, w] of [[m / 720, 62, 13], [m % 60 / 60, 94, 8]]) { g.save(); g.rotate(a * Math.PI * 2); g.fillRect(-w / 2, -l, w, l + 12); g.restore(); } faceTex.needsUpdate = true; };
  const rust = mat(0x7a4536, { roughness: .6 }), fb = []; for (const x of [-1.1, 1.1]) { fb.push(beam([x, 5.2, 2.5], [x, 5.2, 30], .25), beam([x, 7.8, 2.5], [x, 7.8, 30], .25)); for (let z = 2.5; z < 30; z += 2.75) fb.push(beam([x, 5.2, z], [x, 7.8, z + 2.75], .14), beam([x, 5.2, z], [x, 7.8, z], .14)); } fb.push(box(2.3, .15, 27.5, 0, 5.2, 16.2)); M(mergeGeometries(fb), rust);
  put(tower, 60, 10.5, 0);

  /* railroad truss bridge with a centre swing span, plus its reflection */
  const bridge = new T.Group(), steel = mat(0x54463f, { roughness: .6 }), pier = mat(0xa89c8c), bg = [], pg = [];
  const truss = (z0, z1, n, hf) => { for (const x of [-2.2, 2.2]) { const dz = (z1 - z0) / n, y = i => 6 + hf(i / n); for (let i = 0; i < n; i++) { const a = z0 + i * dz, b = a + dz; bg.push(beam([x, 6, a], [x, 6, b], .42), beam([x, y(i), a], [x, y(i + 1), b], .4), beam([x, 6, a], [x, y(i), a], .22)); i < n / 2 ? bg.push(beam([x, 6, b], [x, y(i), a], .2)) : bg.push(beam([x, 6, a], [x, y(i + 1), b], .2)); } } for (let i = 1; i < n; i++) bg.push(beam([-2.2, 6 + hf(i / n), z0 + (z1 - z0) * i / n], [2.2, 6 + hf(i / n), z0 + (z1 - z0) * i / n], .18)); bg.push(box(5, .5, z1 - z0, 0, 5.7, (z0 + z1) / 2)); };
  const arch = t => .01 + 7.2 * Math.pow(Math.sin(Math.PI * clamp(t, .0, 1)), .55), swing = t => .01 + (t < .5 ? 4.2 + 5.2 * Math.pow(t * 2, 1.6) : 4.2 + 5.2 * Math.pow((1 - t) * 2, 1.6)) * smooth(0, .1, Math.min(t, 1 - t));
  truss(-36, -8, 8, arch); truss(-72, -36, 12, swing); truss(-100, -72, 8, arch); bg.push(box(3, 1.6, 3.4, 0, 13.6, -54));
  for (const z of [-8, -36, -72, -100]) pg.push(new T.CylinderGeometry(1.5, 1.9, 9, 14).translate(0, 1.1, z)); pg.push(new T.CylinderGeometry(2.6, 3, 9, 18).translate(0, 1.1, -54)); bg.push(box(5, .6, 60, 0, 5.7, 22)); for (let z = 2; z < 50; z += 9) pg.push(box(3, 8, 1, 0, 1.6, z));
  const bG = mergeGeometries(bg.map(g => g.toNonIndexed())), pG = mergeGeometries(pg.map(g => g.toNonIndexed())); bridge.add(new T.Mesh(bG, steel), new T.Mesh(pG, pier));
  const refl = new T.Group(); refl.add(new T.Mesh(bG, steel.clone()), new T.Mesh(pG, pier.clone())); refl.children.forEach(m => m.material.side = T.BackSide); refl.scale.y = -1; refl.position.y = -5.2; bridge.add(refl); bridge.position.set(-82, 0, 0); scene.add(bridge);

  /* far shore and hills, drifting slowly */
  const hills = []; const hillBand = (z, h, col, sp, seed) => { const n = 900, L = 900, g = new T.PlaneGeometry(L, 1, n, 1), p = g.attributes.position; for (let i = 0; i <= n; i++) { const a = i / n * 6.28318; const y = h * (.62 + .2 * Math.sin(a * 4 + seed) + .1 * Math.sin(a * 9 + seed * 2)) + 1.1 * Math.abs(Math.sin(a * 61 + seed)) + .8 * Math.abs(Math.sin(a * 97 + 1)) + .5 * Math.abs(Math.sin(a * 171)); p.setY(i, y); p.setY(i + n + 1, -3); } const m = mat(col); m.userData.sp = sp; detail(m, 'woods', U); for (const k of [-1, 0, 1]) { const o = new T.Mesh(g, m); o.position.set(0, 0, z); scene.add(o); hills.push({ o, k, L, sp }); } g.computeVertexNormals(); };
  hillBand(-116, 8, 0x6f9150, .35, 1); hillBand(-150, 17, 0x7d9a66, .2, 3); hillBand(-210, 27, 0x8ea488, .1, 5);
  const backHill = new T.Mesh(new T.SphereGeometry(1, 40, 20), detail(mat(0x6a8658), 'woods', U)); backHill.scale.set(70, 22, 130); backHill.position.set(-290, -8, -40); scene.add(backHill);
  const landHill = new T.Mesh(new T.SphereGeometry(1, 40, 20), detail(mat(0x5f7c44), 'woods', U)); landHill.scale.set(200, 15, 30); landHill.position.set(-60, -2, 62); scene.add(landHill);

  { const seen = new Set(); scene.traverse(o => { const m = o.material; if (!m || !m.isMeshStandardMaterial || seen.has(m) || m === glassM) return; seen.add(m); weathered(m, WX, m.userData.settle || (m.userData.sp !== undefined ? .5 : 1)); }); }
  const wx = createWeather(scene, cam, U, { reducedMotion });

  /* walkers */
  let mixers = [], arms = null, speed = 1.25, wanted = 0; const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder), people = new T.Group(); scene.add(people);
  const load = async w => {
    const g = await loader.loadAsync(w.url), o = g.scene; o.rotation.y = Math.PI / 2; o.position.set(w.x || 0, .01, w.z || 0);
    o.traverse(m => { if (!m.isMesh) return; m.frustumCulled = false; shadow(m); m.material.metalness = 0; m.material.roughness = .85; m.material.side = T.DoubleSide; if (w.gloves) addGloves(m); crisp(m.material, w.gloves); });
    const mx = new T.AnimationMixer(o); mx.clipAction(g.animations[0]).play(); return { o, mx, phase: w.phase || 0 };
  };
  // Swap in a new pair once both have loaded, so nobody vanishes while an outfit downloads.
  const setWalkers = async list => {
    const mine = ++wanted, next = await Promise.all(list.map(load)); if (mine !== wanted) return false;
    const beat = mixers[0] ? mixers[0].time : 0;
    for (const o of [...people.children]) { people.remove(o); o.traverse(m => { if (m.isMesh) { m.geometry.dispose(); m.material.map && m.material.map.dispose(); m.material.dispose(); m.skeleton && m.skeleton.dispose(); } }); }
    mixers = next.map(n => n.mx); next.forEach(n => { people.add(n.o); n.mx.setTime(beat + n.phase); });
    arms = next.length === 2 ? ['Left', 'Right'].map((side, i) => { const g = n => next[i].o.getObjectByName(side + n); return { up: g('Arm'), lo: g('ForeArm'), hand: g('Hand'), dir: i ? 1 : -1 }; }) : null;
    return true;
  };
  await setWalkers(walkers || []);

  { // measure ground speed from the planted foot of the first walker so feet do not slide
    const o = people.children[0], mx = mixers[0], foot = o && (o.getObjectByName('LeftToeBase') || o.getObjectByName('LeftFoot'));
    if (foot) { const v = new T.Vector3(), S = [], keep = mx.time, D = mx._actions[0].getClip().duration; for (let i = 0; i <= 64; i++) { mx.setTime(i / 64 * D); o.updateMatrixWorld(true); foot.getWorldPosition(v); S.push([v.x, v.y]); } const lo = Math.min(...S.map(q => q[1])), d = []; for (let i = 1; i < S.length; i++) if (S[i][1] < lo + .02) d.push((S[i - 1][0] - S[i][0]) * 64 / D); d.sort((a, b) => a - b); const med = d[d.length >> 1]; if (med > .3 && med < 3) speed = med; mx.setTime(keep); }
  }

  /* holding hands: bend each inner arm so both wrists meet at one gently swinging point */
  const A = new T.Vector3(), B = new T.Vector3(), C = new T.Vector3(), D = new T.Vector3(), E = new T.Vector3(), q1 = new T.Quaternion(), q2 = new T.Quaternion(), q3 = new T.Quaternion();
  const aim = (bone, from, to, want) => { // turn a bone in world space so direction (from->to) becomes want
    q1.setFromUnitVectors(D.copy(to).sub(from).normalize(), want); bone.parent.getWorldQuaternion(q2); bone.getWorldQuaternion(q3); bone.quaternion.copy(q2.invert().multiply(q1.multiply(q3))); bone.updateWorldMatrix(false, true);
  };
  const joint = new T.Vector3(), want = new T.Vector3(), elbow = new T.Vector3(), tipV = new T.Vector3();
  const holdHands = () => {
    if (!arms) return; people.updateMatrixWorld(true);
    const sh = arms.map(a => a.up.getWorldPosition(new T.Vector3())), ph = mixers[0].time / mixers[0]._actions[0].getClip().duration * Math.PI * 2;
    joint.copy(sh[0]).add(sh[1]).multiplyScalar(.5); joint.y = Math.min(sh[0].y, sh[1].y) - .43 + Math.cos(ph * 2) * .008; joint.x += .05 + Math.sin(ph + HAND.phase) * .07;
    arms.forEach((a, i) => {
      a.up.getWorldPosition(A); a.lo.getWorldPosition(B); a.hand.getWorldPosition(C); const l1 = A.distanceTo(B), l2 = B.distanceTo(C);
      E.copy(joint); E.z -= a.dir * HAND.gap; E.x += i ? -HAND.lead : HAND.lead; want.copy(E).sub(A); const d = Math.min(want.length(), (l1 + l2) * .995); want.normalize();
      const along = (l1 * l1 - l2 * l2 + d * d) / (2 * d), out = Math.sqrt(Math.max(0, l1 * l1 - along * along)); elbow.set(-1, -.15, -a.dir * .25); elbow.addScaledVector(want, -elbow.dot(want)).normalize();
      tipV.copy(A).addScaledVector(want, d); elbow.multiplyScalar(out).addScaledVector(want, along).add(A);
      aim(a.up, A, B, want.copy(elbow).sub(A).normalize()); a.lo.getWorldPosition(B); a.hand.getWorldPosition(C); aim(a.lo, B, C, want.copy(tipV).sub(B).normalize());
      a.hand.getWorldPosition(C); tipV.set(0, 1, 0).applyQuaternion(a.hand.getWorldQuaternion(q3)).add(C); aim(a.hand, C, tipV, want.set(.12, -.9, a.dir * .36).normalize());
    });
  };

  /* camera: slow glides between framings, all with the bridge behind them */
  const SHOTS = [
    { n: 'hero', p: [8, 1.95, 3.5], t: [-9, 2.5, -5.2], f: 32 },
    { n: 'close', p: [4.3, 1.3, .55], t: [-.3, 1.08, -.55], f: 34 },
    { n: 'side', p: [2.6, 1.7, 7.8], t: [-5.2, 2.3, -8], f: 34 },
    { n: 'crane', p: [12, 6.6, 6.2], t: [-13, -.7, -8], f: 40 },
    { n: 'low', p: [5.9, .7, -.5], t: [-8, 2.9, -1.2], f: 38 },
    { n: 'river', p: [7.5, 2.5, -6.8], t: [-9, 2.5, .6], f: 36 },
  ];
  const HAND = { gap: .045, lead: .015, phase: 0 }, HOLD = hold, MOVE = move, V = a => new T.Vector3(...a), look = new T.Vector3(); let forced = null;
  const camera = t => {
    let i = 0, k = 0, u = .5; if (forced != null) i = forced; else if (!reducedMotion) { const c = t / (HOLD + MOVE); i = Math.floor(c) % SHOTS.length; u = (c % 1) * (HOLD + MOVE) / HOLD; k = smooth(HOLD / (HOLD + MOVE), 1, c % 1); }
    const a = SHOTS[i], b = SHOTS[(i + 1) % SHOTS.length]; cam.position.copy(V(a.p)).lerp(V(b.p), k); look.copy(V(a.t)).lerp(V(b.t), k);
    if (!reducedMotion) { cam.position.x += Math.sin(t * .13) * .7; cam.position.y += Math.sin(t * .17) * .15; cam.position.z += Math.sin(t * .1 + 1) * .5; }
    cam.position.y += Math.sin(k * Math.PI) * 1.2; look.y -= Math.sin(k * Math.PI) * 1.6; cam.fov = lerp(a.f, b.f, k) * (cam.aspect < 1.6 ? 1.25 : 1); cam.updateProjectionMatrix(); cam.lookAt(look);
  };

  /* lighting for the current time */
  const tmpC = new T.Color(), fallC = new T.Color(); let baseHemi = 1, wasNight = null;
  const relight = date => {
    const { alt, morning } = sunAltAz(date), [, z, m, h, sc, si, as, ag, ai] = palette(alt), night = smooth(-2, -10, alt);
    const w = wx.cur, gr = w.grey, lum = c => c.r * .25 + c.g * .65 + c.b * .1, L = (lum(z) * .25 + lum(m) * .35 + lum(h) * .4) * lerp(w.dark, 1.5, night), over = (c, k) => c.lerp(tmpC.setRGB(L * k * .93, L * k * .99, L * k * 1.1), gr * .94);
    over(z, .62); over(m, .85); over(h, 1.08); sc.lerp(tmpC.setRGB(.85, .9, 1), gr * .7); as.lerp(tmpC.setRGB(.8, .86, .95), gr * .6 * (1 - night));
    if ((alt < -1) !== wasNight) onNight(wasNight = alt < -1);
    U.cover.value = w.cover; U.grey.value = gr; WX.snow.value = w.ground; WX.wet.value = w.wet; blooms.forEach(b => b.visible = w.ground < .25);
    U.z.value.copy(z); U.m.value.copy(m); U.h.value.copy(h); U.night.value = night; U.sunC.value.copy(sc).multiplyScalar(lerp(1, .6, night) * (1 - gr * .88));
    const e = (night > .5 ? 32 : Math.max(alt, 1.5)) * Math.PI / 180, az = night > .5 ? -2.45 : lerp(morning ? -2.1 : -2.55, morning ? -.9 : -1.2, smooth(0, 45, alt)); // azimuth is staged so light rakes across the river side
    U.sunDir.value.set(Math.cos(az) * Math.cos(e), Math.sin(e), Math.sin(az) * Math.cos(e));
    const le = Math.max(e, .3), la = az + (night > .5 ? 1.5 : 1.15); sun.position.set(Math.cos(la) * Math.cos(le), Math.sin(le), Math.sin(la) * Math.cos(le)).multiplyScalar(70); sun.color.copy(sc); sun.intensity = si * (1 - gr * .8);
    hemi.color.copy(as); hemi.groundColor.copy(ag); hemi.intensity = baseHemi = ai * (1 + gr * .35 * (1 - night)) * lerp(1, w.dark, .7 * (1 - night)) * (1 + gr * night * .25); fill.intensity = lerp(.9, .55, night); scene.fog.color.copy(h).lerp(m, .35); U.fogC.value.copy(scene.fog.color); U.haze.value = w.fog; fallC.copy(h).lerp(tmpC.set(0xffffff), lerp(.5, .18, night));
    const thick = Math.pow(w.fog, .45); scene.fog.near = lerp(45, 3, thick); scene.fog.far = lerp(260, 42, thick); U.fogR.value.set(scene.fog.near, scene.fog.far);
    const on = Math.max(smooth(4, -3, alt), smooth(.9, .6, w.dark) * .75, w.fog * .8); glassM.emissiveIntensity = on * 3.5; glowM.opacity = on * .9; poolM.opacity = on * .42; faceM.emissiveIntensity = on * .75; lampLights.forEach(l => l.intensity = on * 26); drawClock(date);
  };

  /* frame */
  let dist = 0, T0 = 0, lastLight = -1e9;
  const place = () => {
    for (const p of props) { const x = NEAR - LOOP + (((p.x - dist) % LOOP) + LOOP) % LOOP; p.o.position.x = x; p.o.scale.setScalar(p.o.userData.s * smooth(NEAR - LOOP, NEAR - LOOP + 10, x)); }
    for (const t of [grassTex, paverTex, bank]) t.offset.x = (dist / 4) % 1;
    for (const q of hills) q.o.position.x = -80 + q.k * q.L - ((dist * q.sp) % q.L);
    const lx = NEAR - LOOP + (((6 - dist) % 12) + 12) % 12; lampLights[0].position.x = lx + Math.ceil((-6 - lx) / 12) * 12; lampLights[1].position.x = lampLights[0].position.x + 12 * (lampLights[0].position.x > 0 ? -1 : 1); U.scroll.value = dist * .6; U.detail.value = dist;
  };
  const resize = () => { const w = canvas.clientWidth, h = canvas.clientHeight; if (!w || !h) return; renderer.setSize(w, h, false); cam.aspect = w / h; cam.updateProjectionMatrix(); };
  new ResizeObserver(resize).observe(canvas); resize();
  const step = dt => {
    dt = Math.min(dt, .1); T0 += dt; U.t.value = T0; if (!reducedMotion) { dist += dt * speed; mixers.forEach(m => m.update(dt)); }
    wx.step(dt, T0, reducedMotion ? 0 : speed, fallC); hemi.intensity = baseHemi + U.flash.value * 1.6;
    if (wx.moving || wasMoving || T0 - lastLight > 1 || forcedDate !== litDate) { const d = forcedDate || now(); relight(d); lastLight = T0; litDate = forcedDate; wasMoving = wx.moving; hemi.intensity += U.flash.value * 1.6; }
    place(); holdHands(); camera(T0); sky.position.copy(cam.position); renderer.render(scene, cam);
  };
  let wasMoving = true, forcedDate = null, litDate = null, raf = 0, prev = 0;
  // If a device can't keep up, draw fewer pixels, then drop shadow updates, until it can.
  let slow = 0, seen = 0, level = 0; const ratio = renderer.getPixelRatio();
  const pace = ms => {
    if (ms > 1500 || ++seen < 12) return; slow = lerp(slow || ms, ms, .06); if (seen < 45 || slow < 30 || level > 3) return;
    level++; seen = 0; slow = 0; if (level < 4) { renderer.setPixelRatio(ratio * [1, .75, .55, .42][level]); resize(); } else renderer.shadowMap.autoUpdate = false;
  };
  const loop = t => { raf = requestAnimationFrame(loop); if (prev) pace(t - prev); step(prev ? (t - prev) / 1000 : 0); prev = t; };
  return {
    start() { if (!raf) { prev = 0; raf = requestAnimationFrame(loop); } }, stop() { cancelAnimationFrame(raf); raf = 0; },
    step, setWalkers, setWeather(text, instant) { wx.set(text, instant); wasMoving = true; }, setDate(d) { forcedDate = d; }, setShot(i) { forced = i; }, setSpeed(s) { speed = s; }, quality: () => level, getSpeed: () => speed, seek(t) { T0 = t; lastLight = -1e9; dist = t * speed; mixers.forEach((m, i) => m.setTime(t)); }, shots: SHOTS.map(s => s.n), info: () => renderer.info.render,
  };
}
