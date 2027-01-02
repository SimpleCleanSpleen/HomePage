// Weather for the riverwalk: turns a weather description into targets, eases towards them, and draws what falls or blows.
import * as T from 'three';

const NONE = { cover: .5, grey: 0, dark: 1, fog: 0, rain: 0, snow: 0, hail: 0, wet: 0, ground: 0, wind: 0, tornado: 0, thunder: 0 };
export function parseWeather(text = '') {
  const s = text.toLowerCase(), w = { ...NONE }, set = o => Object.assign(w, o);
  const heavy = /heavy|torrential|blizzard/.test(s), light = /light|patchy|drizzle|slight/.test(s), amt = heavy ? 1 : light ? .35 : .65;
  if (/clear|sunny/.test(s)) set({ cover: .42 });
  if (/partly/.test(s)) set({ cover: .6, grey: .12 });
  else if (/cloudy/.test(s)) set({ cover: .7, grey: .6, dark: .97 });
  else if (/overcast/.test(s)) set({ cover: .8, grey: .9, dark: .92 });
  if (/fog|mist|haze/.test(s)) set({ grey: .9, dark: .95, fog: /mist|haze/.test(s) ? .55 : 1, wet: .25 });
  if (/rain|drizzle|shower|storm|thunder/.test(s) && !/snow/.test(s)) set({ grey: 1, dark: lerp(.82, .6, amt), fog: lerp(.12, .3, amt), rain: amt, wet: lerp(.55, 1, amt), wind: amt * .5 });
  if (/sleet/.test(s)) set({ grey: 1, dark: .8, fog: .25, rain: .3, snow: .35, ground: .35, wet: .6, wind: .3 });
  else if (/snow|blizzard/.test(s)) set({ grey: .95, dark: .96, fog: lerp(.2, .5, amt), snow: amt, ground: lerp(.7, 1, amt), wind: heavy ? .8 : .2 });
  if (/hail|ice pellets/.test(s)) set({ grey: 1, dark: .62, fog: .2, hail: Math.max(.6, amt), rain: .25, wet: .7, ground: .3, wind: .4 });
  if (/thunder/.test(s)) set({ thunder: 1, dark: Math.min(w.dark, .55) });
  if (/tornado/.test(s)) set({ grey: 1, dark: .48, fog: .12, rain: .2, wet: .7, wind: 1, tornado: 1, thunder: 1 });
  return w;
}
const lerp = (a, b, t) => a + (b - a) * t;

const FALL = {
  rain: { n: 4200, v: [-1.6, -11, .5], len: .5, wid: .011, sway: 0, kind: 0 },
  snow: { n: 3600, v: [-.5, -1.15, .25], len: .055, wid: .055, sway: .35, kind: 1 },
  hail: { n: 1100, v: [-1, -13, .3], len: .045, wid: .04, sway: 0, kind: 2 },
};
const BOX = new T.Vector3(32, 15, 28);

export function createWeather(scene, cam, U, { reducedMotion }) {
  const cur = { ...NONE }, falling = {}, ctr = { value: new T.Vector3() }, tint = { value: new T.Color() }, fwd = new T.Vector3();
  let goal = { ...NONE }, moving = true;
  for (const [name, f] of Object.entries(FALL)) {
    const g = new T.InstancedBufferGeometry(); g.index = new T.PlaneGeometry(1, 1).index; g.setAttribute('position', new T.PlaneGeometry(1, 1).attributes.position);
    const s = new Float32Array(f.n * 3); for (let i = 0; i < s.length; i++) s[i] = Math.random(); g.setAttribute('seed', new T.InstancedBufferAttribute(s, 3)); g.instanceCount = 0;
    const m = new T.ShaderMaterial({ transparent: true, depthWrite: false, side: T.DoubleSide, uniforms: { ctr, tint, t: U.t, off: { value: new T.Vector3() }, vel: { value: new T.Vector3() }, B: { value: BOX }, len: { value: f.len }, wid: { value: f.wid }, sway: { value: f.sway } },
      vertexShader: `attribute vec3 seed;uniform vec3 ctr,off,vel,B;uniform float t,len,wid,sway;varying vec2 q;varying float a;
      void main(){vec3 c=seed*B+off;c.xz+=sway*vec2(sin(t*.9+seed.x*40.),cos(t*.7+seed.z*40.));c=mod(c-ctr+B*.5,B)+ctr-B*.5;
        vec3 e=c-cameraPosition;float d=length(e);vec3 up=${f.kind ? 'vec3(viewMatrix[0][1],viewMatrix[1][1],viewMatrix[2][1])' : 'normalize(vel)'},rt=normalize(cross(up,e));float k=max(1.,d*.13);
        q=position.xy*2.;a=smoothstep(.9,2.5,d)*smoothstep(15.,9.,d)*(c.y<(c.z>-2.6?.02:-2.6)?0.:1.);
        c+=up*position.y*len*${f.kind ? '(.6+seed.y*.8)*k' : '(.7+seed.y*.6)'}+rt*position.x*wid*${f.kind ? '(.6+seed.y*.8)*' : ''}k;gl_Position=projectionMatrix*viewMatrix*vec4(c,1.);}`,
      fragmentShader: `uniform vec3 tint;varying vec2 q;varying float a;void main(){${['float o=(1.-abs(q.x))*smoothstep(1.,-.6,abs(q.y))*.8;vec3 c=tint*1.5+.05;', 'float o=smoothstep(1.,.35,length(q))*.92;vec3 c=tint*1.7+.06;', 'float o=smoothstep(1.,.8,length(q));vec3 c=tint*(1.5+.4*q.y)+.05;'][f.kind]}
        gl_FragColor=vec4(c,o*a);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }` });
    const o = new T.Mesh(g, m); o.frustumCulled = false; o.visible = false; o.renderOrder = 5; scene.add(o); falling[name] = { o, g, m, f };
  }
  /* drops landing on the walkway */
  const RN = 420, rg = new T.InstancedBufferGeometry(), rp = new T.PlaneGeometry(1, 1).rotateX(-Math.PI / 2); rg.index = rp.index; rg.setAttribute('position', rp.attributes.position); rg.setAttribute('uv', rp.attributes.uv);
  rg.setAttribute('seed', new T.InstancedBufferAttribute(Float32Array.from({ length: RN * 3 }, Math.random), 3)); rg.instanceCount = 0;
  const ringM = new T.ShaderMaterial({ transparent: true, depthWrite: false, uniforms: { tint, t: U.t, speed: { value: 1.3 } },
    vertexShader: `attribute vec3 seed;uniform float t,speed;varying vec2 q;varying float l;float h(float n){return fract(sin(n)*43758.5);}
      void main(){float k=t*1.9+seed.y*7.,n=floor(mod(k,997.));l=fract(k);vec3 c=vec3(mix(-26.,8.,h(seed.x*91.+n*1.7))-l*speed*.52,.03,mix(-2.2,2.2,h(seed.z*57.+n*2.3)));q=uv*2.-1.;
        gl_Position=projectionMatrix*viewMatrix*vec4(c+position*(.05+.2*l),1.);}`,
    fragmentShader: `uniform vec3 tint;varying vec2 q;varying float l;void main(){float r=length(q);gl_FragColor=vec4(tint*1.2,smoothstep(.5,.8,r)*smoothstep(1.,.85,r)*(1.-l)*.55);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }` }); const rings = new T.Mesh(rg, ringM); rings.frustumCulled = false; rings.visible = false; rings.renderOrder = 4; scene.add(rings);

  /* funnel over the far bank, with debris circling its foot */
  const spin = new T.Group(); spin.position.set(-70, -3, -74); spin.visible = false; scene.add(spin);
  const fogC = U.fogC, tM = new T.ShaderMaterial({ transparent: true, depthWrite: false, side: T.DoubleSide, uniforms: { t: U.t, fogC, amt: { value: 0 } },
    vertexShader: `uniform float t;varying vec2 q;varying float e;void main(){q=uv;float y=uv.y;vec3 p=position;float r=mix(2.6,11.,y)+42.*pow(y,5.)+4.*pow(1.-y,9.);p.xz*=r;
      p.x+=sin(y*4.-t*.55)*7.*y*(1.-y*.5)+sin(t*.2)*5.*(1.-y);p.z+=cos(y*3.+t*.4)*4.*y;vec4 v=modelViewMatrix*vec4(p,1.);vec3 n=normalize(normalMatrix*vec3(position.x,0.,position.z));e=abs(dot(n,normalize(v.xyz)));gl_Position=projectionMatrix*v;}`,
    fragmentShader: `uniform float t,amt;uniform vec3 fogC;varying vec2 q;varying float e;${U.noise}
      void main(){vec2 p=vec2(q.x*9.+q.y*5.-t*.9,q.y*9.-t*.25);p.x=mod(p.x,9.)/9.*6.2832;vec2 w=vec2(cos(p.x),sin(p.x))*1.6;float n=fbm(w+vec2(p.y,p.y*.7));
        vec3 c=mix(fogC*.1,fogC*.62,n*1.1);c=mix(c,fogC*.7,smoothstep(.72,1.,q.y));float a=smoothstep(.05,.6,e+(n-.5)*.5)*smoothstep(1.,.86,q.y)*.97;gl_FragColor=vec4(c,a*amt);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }` });
  spin.add(new T.Mesh(new T.CylinderGeometry(1, 1, 62, 48, 40, true).translate(0, 31, 0), tM));
  const DN = 260, dg = new T.BufferGeometry(); dg.setAttribute('position', new T.Float32BufferAttribute(Float32Array.from({ length: DN * 3 }, Math.random), 3));
  const dM = new T.ShaderMaterial({ transparent: true, depthWrite: false, uniforms: { t: U.t, fogC, amt: tM.uniforms.amt, px: { value: 1 } },
    vertexShader: `uniform float t,px;varying float s;void main(){s=position.z;float r=4.+position.x*17.,y=pow(position.y,2.2)*26.,a=position.z*6.283+t*(9./(r*.35+1.));vec4 v=modelViewMatrix*vec4(cos(a)*r+sin(t*.2)*5.,y+sin(t*2.+position.x*30.),sin(a)*r,1.);gl_Position=projectionMatrix*v;gl_PointSize=px*(1.+2.2*position.z)*120./-v.z;}`,
    fragmentShader: `uniform vec3 fogC;uniform float amt;varying float s;void main(){gl_FragColor=vec4(fogC*mix(.15,.45,s),amt*.85);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }` }); const debris = new T.Points(dg, dM); debris.frustumCulled = false; spin.add(debris);

  let nextFlash = 5, flashAt = -99;
  return {
    cur, get moving() { return moving; },
    set(text, instant) { goal = parseWeather(text); moving = true; if (instant) Object.assign(cur, goal); },
    step(dt, t, scrollV, light) {
      moving = false; const k = 1 - Math.exp(-dt * .9); for (const n in cur) { const d = goal[n] - cur[n]; if (Math.abs(d) > .002) { cur[n] += d * (n === 'ground' ? k * .35 : k); moving = true; } else cur[n] = goal[n]; }
      tint.value.copy(light); cam.getWorldDirection(fwd); ctr.value.copy(cam.position).addScaledVector(fwd, 7);
      for (const n in falling) { const { o, g, m, f } = falling[n], a = cur[n]; o.visible = a > .01; if (!o.visible) continue; g.instanceCount = Math.round(f.n * a);
        const v = m.uniforms.vel.value.set(f.v[0] * (1 + cur.wind * 2) - scrollV, f.v[1], f.v[2] * (1 + cur.wind * 2)); const s = m.uniforms.off.value.addScaledVector(v, reducedMotion ? dt * .5 : dt); for (const c of ['x', 'y', 'z']) s[c] %= BOX[c]; }
      const splash = Math.max(cur.rain, cur.hail * .7); rings.visible = splash > .02; rg.instanceCount = Math.round(RN * splash); ringM.uniforms.speed.value = scrollV;
      spin.visible = cur.tornado > .01; tM.uniforms.amt.value = cur.tornado; dM.uniforms.px.value = Math.min(devicePixelRatio || 1, 1.75);
      // lightning: one soft glow at a time, many seconds apart, and none for people who ask for less motion
      if (cur.thunder > .5 && !reducedMotion && t > nextFlash) { flashAt = t; nextFlash = t + 9 + Math.random() * 12; }
      const f = t - flashAt; U.flash.value = f < 1.2 ? Math.min(1, f / .12) * Math.exp(-f * 3.2) * .55 : 0;
    },
  };
}
