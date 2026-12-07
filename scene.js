import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';

// The page as a graph: every milestone is a node, and the scroll walks the
// shortest path between them. Breadth-first waves light the graph up.

const V = THREE.Vector3;
const UP = new V(0, 1, 0);
const lerp = THREE.MathUtils.lerp;
const clamp = THREE.MathUtils.clamp;
const smooth = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

function mulberry32(a) {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------- shaders ----------------

const FADE = /* glsl */ `
  uniform float uNear, uFar;
  float fadeOf(float depth) {
    return smoothstep(1.5, 7.0, depth) * (1.0 - smoothstep(uNear, uFar, depth));
  }
`;

const nodeVert = /* glsl */ `
  uniform float uTime, uPR, uProgress, uBaseLit, uScale;
  uniform vec3 cDim, cAmber, cIce, cFlash;
  attribute float aVisit, aSize, aPathT;
  varying vec3 vColor;
  varying float vAlpha;
  ${FADE}
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    float depth = -mv.z;
    float age = uTime - aVisit;
    float lit = max(uBaseLit, smoothstep(0.0, 0.5, age));
    float flash = age >= 0.0 ? exp(-age * 2.6) : 0.0;
    float onPath = aPathT >= 0.0 ? smoothstep(aPathT - 0.004, aPathT, uProgress) : 0.0;
    vColor = mix(mix(cDim, cAmber, lit), cIce, onPath) + cFlash * flash * 1.4;
    vAlpha = (mix(0.3, 0.8, lit) + flash + onPath * 0.4) * fadeOf(depth);
    float s = aSize * (1.0 + flash * 1.4 + onPath * 0.7) * uScale / depth;
    gl_PointSize = clamp(s, 1.5, 48.0) * uPR;
    gl_Position = projectionMatrix * mv;
  }
`;

const nodeFrag = /* glsl */ `
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    float d = length(gl_PointCoord - 0.5);
    if (d > 0.5) discard;
    float halo = smoothstep(0.5, 0.0, d);
    float core = smoothstep(0.16, 0.02, d);
    gl_FragColor = vec4(vColor * (0.35 * halo + core * 1.2), vAlpha * (halo * 0.5 + core));
  }
`;

const edgeVert = /* glsl */ `
  uniform float uTime;
  attribute float aVisit;
  varying float vAge;
  varying float vFade;
  ${FADE}
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vAge = uTime - aVisit;
    vFade = fadeOf(-mv.z);
    gl_Position = projectionMatrix * mv;
  }
`;

const edgeFrag = /* glsl */ `
  uniform float uBaseLit;
  uniform vec3 cEdge, cAmber, cFlash;
  varying float vAge;
  varying float vFade;
  void main() {
    float lit = max(uBaseLit, smoothstep(0.0, 0.5, vAge));
    float flash = vAge >= 0.0 ? exp(-vAge * 3.2) : 0.0;
    vec3 c = mix(cEdge, cAmber, lit * 0.42) + cFlash * flash;
    float a = (0.13 + 0.12 * lit + flash * 0.9) * vFade;
    gl_FragColor = vec4(c, a);
  }
`;

const pathVert = /* glsl */ `
  attribute float aT;
  varying float vT;
  varying float vFade;
  ${FADE}
  void main() {
    #ifdef TUBE
      vT = uv.x;
    #else
      vT = aT;
    #endif
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vFade = smoothstep(4.0, 16.0, -mv.z) * (1.0 - smoothstep(uNear, uFar + 120.0, -mv.z));
    gl_Position = projectionMatrix * mv;
  }
`;

const pathFrag = /* glsl */ `
  uniform float uProgress, uTime;
  uniform vec3 cIce;
  varying float vT;
  varying float vFade;
  void main() {
    float vis = 1.0 - smoothstep(uProgress - 0.0015, uProgress, vT);
    float head = exp(-pow((vT - uProgress) * 90.0, 2.0)) * step(0.002, uProgress);
    float cp = fract(uTime * 0.07) * uProgress;
    float comet = exp(-pow((vT - cp) * 160.0, 2.0)) * vis;
    float a = (vis * 0.55 + comet * 1.4 + head * 1.2) * vFade;
    if (a < 0.003) discard;
    gl_FragColor = vec4(cIce * (1.0 + comet * 1.5 + head), a);
  }
`;

const markVert = /* glsl */ `
  uniform float uTime, uPR, uBaseLit, uActive, uScale;
  attribute float aIdx, aVisit;
  varying float vAct, vLit, vFlash, vFade;
  uniform float uNear, uFar;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    float depth = -mv.z;
    float age = uTime - aVisit;
    vLit = max(uBaseLit, smoothstep(0.0, 0.4, age));
    vFlash = age >= 0.0 ? exp(-age * 2.0) : 0.0;
    vAct = 1.0 - clamp(abs(aIdx - uActive) * 1.6, 0.0, 1.0);
    vFade = smoothstep(2.0, 8.0, depth) * (1.0 - smoothstep(uFar, uFar + 140.0, depth));
    float s = (5.0 + vAct * 2.5) * uScale / depth;
    gl_PointSize = clamp(s, 16.0, 150.0) * uPR;
    gl_Position = projectionMatrix * mv;
  }
`;

const markFrag = /* glsl */ `
  uniform float uTime;
  uniform vec3 cAmber, cIce, cFlash;
  varying float vAct, vLit, vFlash, vFade;
  void main() {
    float d = length(gl_PointCoord - 0.5) * 2.0;
    if (d > 1.0) discard;
    float core = smoothstep(0.2, 0.05, d);
    float halo = smoothstep(1.0, 0.0, d);
    halo *= halo * 0.45;
    float ring = smoothstep(0.035, 0.0, abs(d - 0.62)) * 0.7;
    float ph = fract(uTime * 0.45);
    float pulse = smoothstep(0.04, 0.0, abs(d - mix(0.3, 0.98, ph))) * (1.0 - ph) * vAct;
    vec3 c = mix(cAmber, cIce, vAct);
    vec3 rgb = c * (halo + ring + pulse) + vec3(1.0) * core + cFlash * vFlash * halo * 2.0;
    float a = (core + halo + ring + pulse + vFlash * halo) * vLit * vFade;
    gl_FragColor = vec4(rgb, a);
  }
`;

const dustVert = /* glsl */ `
  uniform float uPR, uFar, uTime;
  attribute float aSeed;
  varying float vA;
  void main() {
    vec3 p = position;
    p.y += sin(uTime * 0.2 + aSeed * 6.2831) * 0.8;
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    float depth = -mv.z;
    vA = (0.25 + 0.4 * aSeed) * smoothstep(2.0, 10.0, depth) * (1.0 - smoothstep(uFar * 1.1, uFar * 1.7, depth));
    gl_PointSize = clamp(70.0 * (0.6 + aSeed) / depth, 1.0, 6.0) * uPR;
    gl_Position = projectionMatrix * mv;
  }
`;

const dustFrag = /* glsl */ `
  uniform vec3 cDust;
  varying float vA;
  void main() {
    float d = length(gl_PointCoord - 0.5);
    if (d > 0.5) discard;
    gl_FragColor = vec4(cDust, vA * smoothstep(0.5, 0.0, d));
  }
`;

// ---------------- scene ----------------

export function initScene({ state, canvas, wire, labels, goTo, reduceMotion, onReady }) {
  // Colours are authored in sRGB and composited as-is; no conversion anywhere.
  THREE.ColorManagement.enabled = false;
  const rand = mulberry32(240812);

  // One milestone node per page section, weaving left and right down the path.
  const NM = state.sections.length;
  const GAP = 48;
  const L = (NM - 1) * GAP;
  const MIL = Array.from({ length: NM }, (_, i) => {
    if (i === 0) return new V(0, 0, 0);
    if (i === NM - 1) return new V(0, -2, -L);
    const sgn = i % 2 ? 1 : -1;
    return new V(sgn * (10 + ((i * 37) % 7)), Math.sin(i * 1.9) * 8, -i * GAP);
  });
  const CENTER = new V(0, 0, -L / 2);
  const backbone = new THREE.CatmullRomCurve3([new V(0, 2, 44), ...MIL, new V(-4, 0, -L - 47)], false, 'centripetal');
  const uOf = (i) => (i + 1) / (NM + 1); // getPoint(u) hits control point i+1 here

  // ---- nodes scattered in a tube around the backbone ----
  const pos = MIL.map((v) => v.clone());
  {
    const tan = new V();
    const side = new V();
    const up2 = new V();
    while (pos.length < NM + Math.round(L * 1.95)) {
      const t = rand();
      const p = backbone.getPointAt(t);
      backbone.getTangentAt(t, tan);
      side.crossVectors(tan, UP).normalize();
      up2.crossVectors(side, tan).normalize();
      const a = rand() * Math.PI * 2;
      const r = 2.5 + 24 * Math.pow(rand(), 1.35);
      p.addScaledVector(side, Math.cos(a) * r)
        .addScaledVector(up2, Math.sin(a) * r * 0.7)
        .addScaledVector(tan, (rand() - 0.5) * 5);
      if (MIL.some((m) => m.distanceToSquared(p) < 16)) continue;
      pos.push(p);
    }
  }
  const N = pos.length;

  // ---- k-nearest-neighbour edges ----
  const adj = Array.from({ length: N }, () => new Map());
  const link = (a, b) => {
    if (a === b) return;
    const d = pos[a].distanceTo(pos[b]);
    adj[a].set(b, d);
    adj[b].set(a, d);
  };
  for (let i = 0; i < N; i++) {
    const ds = [];
    for (let j = 0; j < N; j++) if (j !== i) ds.push([pos[i].distanceToSquared(pos[j]), j]);
    ds.sort((x, y) => x[0] - y[0]);
    const k = i < NM ? 5 : 3;
    for (let m = 0; m < k; m++) link(i, ds[m][1]);
  }

  const bfs = (src) => {
    const d = new Int32Array(N).fill(-1);
    d[src] = 0;
    const q = [src];
    for (let h = 0; h < q.length; h++) {
      const u = q[h];
      for (const v of adj[u].keys()) if (d[v] < 0) { d[v] = d[u] + 1; q.push(v); }
    }
    return d;
  };

  // Join any stray components so every wave reaches every node.
  for (let depth = bfs(0); depth.some((x) => x < 0); depth = bfs(0)) {
    let best = [Infinity, -1, -1];
    for (let i = 0; i < N; i++) {
      if (depth[i] < 0) continue;
      for (let j = 0; j < N; j++) {
        if (depth[j] >= 0) continue;
        const d = pos[i].distanceToSquared(pos[j]);
        if (d < best[0]) best = [d, i, j];
      }
    }
    link(best[1], best[2]);
  }

  // ---- Dijkstra between consecutive milestones ----
  const shortest = (a, b) => {
    const dist = new Float64Array(N).fill(Infinity);
    const prev = new Int32Array(N).fill(-1);
    const done = new Uint8Array(N);
    dist[a] = 0;
    for (;;) {
      let u = -1;
      let best = Infinity;
      for (let i = 0; i < N; i++) if (!done[i] && dist[i] < best) { best = dist[i]; u = i; }
      if (u < 0 || u === b) break;
      done[u] = 1;
      for (const [v, w] of adj[u]) if (dist[u] + w < dist[v]) { dist[v] = dist[u] + w; prev[v] = u; }
    }
    const out = [];
    for (let u = b; u !== -1; u = prev[u]) out.push(u);
    return out.reverse();
  };
  const pathIdx = [0];
  for (let i = 0; i < NM - 1; i++) pathIdx.push(...shortest(i, i + 1).slice(1));
  const pathCurve = new THREE.CatmullRomCurve3(pathIdx.map((i) => pos[i]), false, 'centripetal');

  const SAMPLES = 3000;
  const samples = pathCurve.getSpacedPoints(SAMPLES);
  const nearestT = (p) => {
    let bi = 0;
    let bd = Infinity;
    for (let k = 0; k <= SAMPLES; k++) {
      const d = samples[k].distanceToSquared(p);
      if (d < bd) { bd = d; bi = k; }
    }
    return bi / SAMPLES;
  };
  const mT = MIL.map((m) => nearestT(m));
  mT[0] = 0;
  mT[NM - 1] = 1;
  const pathT = new Float32Array(N).fill(-1);
  for (const i of pathIdx) pathT[i] = nearestT(pos[i]);

  // ---------------- three.js setup ----------------
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
  renderer.setClearColor(0x0a1128, 1);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(50, innerWidth / innerHeight, 0.1, 1200);

  const col = (h) => new THREE.Color(h);
  const U = {
    uTime: { value: 0 },
    uPR: { value: 1 },
    uScale: { value: 170 },
    uProgress: { value: 0 },
    uBaseLit: { value: reduceMotion ? 1 : 0 },
    uNear: { value: 45 },
    uFar: { value: 210 },
    uActive: { value: 0 },
    cDim: { value: col(0x34406a) },
    cEdge: { value: col(0x2b3760) },
    cAmber: { value: col(0xffb547) },
    cIce: { value: col(0x9ee7ff) },
    cFlash: { value: col(0xffe2b0) },
    cDust: { value: col(0x6d7db0) },
  };
  const mat = (vertexShader, fragmentShader, extra = {}) =>
    new THREE.ShaderMaterial({
      uniforms: U,
      vertexShader,
      fragmentShader,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      ...extra,
    });

  // nodes
  const nPos = new Float32Array(N * 3);
  const nVisit = new Float32Array(N);
  const nSize = new Float32Array(N);
  pos.forEach((p, i) => {
    p.toArray(nPos, i * 3);
    nSize[i] = i < NM ? 2.2 : 0.9 + rand() * 1.3;
  });
  const nodeGeo = new THREE.BufferGeometry();
  nodeGeo.setAttribute('position', new THREE.BufferAttribute(nPos, 3));
  nodeGeo.setAttribute('aVisit', new THREE.BufferAttribute(nVisit, 1));
  nodeGeo.setAttribute('aSize', new THREE.BufferAttribute(nSize, 1));
  nodeGeo.setAttribute('aPathT', new THREE.BufferAttribute(pathT, 1));
  const nodes = new THREE.Points(nodeGeo, mat(nodeVert, nodeFrag));
  nodes.frustumCulled = false;

  // edges
  const edgeList = [];
  for (let a = 0; a < N; a++) for (const b of adj[a].keys()) if (a < b) edgeList.push(a, b);
  const ePos = new Float32Array(edgeList.length * 3);
  const eVisit = new Float32Array(edgeList.length);
  edgeList.forEach((n, k) => pos[n].toArray(ePos, k * 3));
  const edgeGeo = new THREE.BufferGeometry();
  edgeGeo.setAttribute('position', new THREE.BufferAttribute(ePos, 3));
  edgeGeo.setAttribute('aVisit', new THREE.BufferAttribute(eVisit, 1));
  const edges = new THREE.LineSegments(edgeGeo, mat(edgeVert, edgeFrag));
  edges.frustumCulled = false;

  // path: a tube for close-up, a hairline so it still reads from far away
  const tube = new THREE.Mesh(
    new THREE.TubeGeometry(pathCurve, 1400, 0.09, 8, false),
    mat(pathVert, pathFrag, { defines: { TUBE: '' } }),
  );
  tube.frustumCulled = false;
  const linePts = pathCurve.getSpacedPoints(1600);
  const lineGeo = new THREE.BufferGeometry().setFromPoints(linePts);
  lineGeo.setAttribute('aT', new THREE.BufferAttribute(new Float32Array(linePts.map((_, k) => k / 1600)), 1));
  const pathLine = new THREE.Line(lineGeo, mat(pathVert, pathFrag));
  pathLine.frustumCulled = false;

  // milestone markers
  const mPos = new Float32Array(NM * 3);
  const mIdx = new Float32Array(NM);
  const mVisit = new Float32Array(NM);
  MIL.forEach((m, i) => { m.toArray(mPos, i * 3); mIdx[i] = i; });
  const markGeo = new THREE.BufferGeometry();
  markGeo.setAttribute('position', new THREE.BufferAttribute(mPos, 3));
  markGeo.setAttribute('aIdx', new THREE.BufferAttribute(mIdx, 1));
  markGeo.setAttribute('aVisit', new THREE.BufferAttribute(mVisit, 1));
  const marks = new THREE.Points(markGeo, mat(markVert, markFrag));
  marks.frustumCulled = false;

  // dust
  const DUST = Math.round(1700 * (L + 230) / 520);
  const dPos = new Float32Array(DUST * 3);
  const dSeed = new Float32Array(DUST);
  for (let i = 0; i < DUST; i++) {
    dPos[i * 3] = (rand() - 0.5) * 460;
    dPos[i * 3 + 1] = (rand() - 0.5) * 280;
    dPos[i * 3 + 2] = 90 - rand() * (L + 230);
    dSeed[i] = rand();
  }
  const dustGeo = new THREE.BufferGeometry();
  dustGeo.setAttribute('position', new THREE.BufferAttribute(dPos, 3));
  dustGeo.setAttribute('aSeed', new THREE.BufferAttribute(dSeed, 1));
  const dust = new THREE.Points(dustGeo, mat(dustVert, dustFrag));
  dust.frustumCulled = false;

  scene.add(dust, edges, pathLine, tube, nodes, marks);

  // ---- breadth-first waves ----
  const WAVE = 0.07; // seconds per hop
  function wave(src, t0) {
    const d = bfs(src);
    let maxD = 0;
    for (let i = 0; i < N; i++) {
      nVisit[i] = reduceMotion ? -100 : t0 + d[i] * WAVE;
      if (d[i] > maxD) maxD = d[i];
    }
    for (let k = 0; k < edgeList.length; k++) eVisit[k] = nVisit[edgeList[k]];
    for (let i = 0; i < NM; i++) mVisit[i] = nVisit[i];
    nodeGeo.attributes.aVisit.needsUpdate = true;
    edgeGeo.attributes.aVisit.needsUpdate = true;
    markGeo.attributes.aVisit.needsUpdate = true;
    return t0 + maxD * WAVE + 0.6;
  }
  let firstWaveEnd = wave(0, 0.35);

  // ---- post ----
  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.9, 0.5, 0.3);
  composer.addPass(bloom);

  function resize() {
    const w = innerWidth;
    const h = innerHeight;
    const pr = Math.min(devicePixelRatio || 1, 1.75);
    renderer.setPixelRatio(pr);
    renderer.setSize(w, h, false);
    composer.setPixelRatio(pr);
    composer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    U.uPR.value = pr;
    U.uScale.value = 200 * (h / 900);
  }
  addEventListener('resize', resize);
  resize();

  // ---- pointer: parallax, hover, click to search ----
  const mouse = { x: 0, y: 0, sx: 0, sy: 0 };
  const tmp = new V();
  const tmp2 = new V();
  const toScreen = (p, out) => {
    tmp.copy(p).project(camera);
    out.x = (tmp.x * 0.5 + 0.5) * innerWidth;
    out.y = (-tmp.y * 0.5 + 0.5) * innerHeight;
    out.z = tmp.z;
    return out;
  };
  const scr = { x: 0, y: 0, z: 0 };
  const markAt = (x, y) => {
    let hit = -1;
    let best = 30 * 30;
    for (let i = 0; i < NM; i++) {
      toScreen(MIL[i], scr);
      if (scr.z > 1) continue;
      const d = (scr.x - x) ** 2 + (scr.y - y) ** 2;
      if (d < best) { best = d; hit = i; }
    }
    return hit;
  };

  addEventListener('pointermove', (e) => {
    mouse.x = (e.clientX / innerWidth) * 2 - 1;
    mouse.y = (e.clientY / innerHeight) * 2 - 1;
    if (e.target === canvas) document.body.classList.toggle('pointer-node', markAt(e.clientX, e.clientY) >= 0);
    else document.body.classList.remove('pointer-node');
  }, { passive: true });

  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  let down = null;
  canvas.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY }; });
  canvas.addEventListener('pointerup', (e) => {
    if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6) { down = null; return; }
    down = null;
    const m = markAt(e.clientX, e.clientY);
    U.uBaseLit.value = 1;
    U.cFlash.value.set(0xc9f3ff);
    if (m >= 0) {
      wave(m, time);
      goTo(m);
      return;
    }
    ndc.set((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
    raycaster.setFromCamera(ndc, camera);
    const ray = raycaster.ray;
    let best = -1;
    let bd = Infinity;
    for (let i = 0; i < N; i++) {
      tmp2.copy(pos[i]).sub(ray.origin);
      const along = tmp2.dot(ray.direction);
      if (along < 2) continue;
      const d = ray.distanceSqToPoint(pos[i]) / (along * along);
      if (d < bd) { bd = d; best = i; }
    }
    if (best >= 0) wave(best, time);
  });

  // ---- connector from the active panel to its node ----
  const wLine = wire.querySelector('line');
  const wCirc = wire.querySelector('circle');
  const ports = state.sections.map((s) => s.querySelector('.port'));
  function updateWire(s, small) {
    const r = Math.round(s);
    const port = ports[r];
    const w = 1 - Math.min(1, Math.abs(s - r) * 3);
    if (small || !port || w <= 0.01) { wire.style.opacity = 0; return; }
    toScreen(MIL[r], scr);
    if (scr.z > 1) { wire.style.opacity = 0; return; }
    const pr = port.getBoundingClientRect();
    const px = pr.left + pr.width / 2;
    const py = pr.top + pr.height / 2;
    const dx = scr.x - px;
    const dy = scr.y - py;
    const len = Math.hypot(dx, dy) || 1;
    const R = 14;
    wLine.setAttribute('x1', px.toFixed(1));
    wLine.setAttribute('y1', py.toFixed(1));
    wLine.setAttribute('x2', (scr.x - (dx / len) * R).toFixed(1));
    wLine.setAttribute('y2', (scr.y - (dy / len) * R).toFixed(1));
    wCirc.setAttribute('cx', scr.x.toFixed(1));
    wCirc.setAttribute('cy', scr.y.toFixed(1));
    wCirc.setAttribute('r', R);
    wire.style.opacity = (w * 0.9).toFixed(3);
  }

  // ---- floating labels on the milestone nodes ----
  const labelEls = state.sections.map((sec, i) => {
    const text = sec.dataset.node;
    if (!text || !labels) return null;
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'node-label';
    b.tabIndex = -1;
    const t = document.createElement('span');
    t.textContent = text;
    b.appendChild(t);
    b.addEventListener('click', () => goTo(i));
    labels.appendChild(b);
    return b;
  });
  const lv = new V();
  const blocks = state.sections.map((sec) => sec.querySelector('.panel, .hero-copy, .contact-copy'));
  const widths = new Array(NM).fill(0);
  const cand = [];
  const placed = [];
  const hit = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  const rectOf = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left - 8, y: r.top - 8, w: r.width + 16, h: r.height + 16 };
  };
  function updateLabels(s, small, ok) {
    const w = innerWidth;
    const h = innerHeight;
    const active = Math.round(s);
    // things a label must never sit on: the panels on screen, and the active node
    const avoid = [rectOf(blocks[Math.floor(s)]), rectOf(blocks[Math.ceil(s)])].filter(Boolean);
    toScreen(MIL[active], scr);
    if (ok < 0.5) avoid.push({ x: scr.x - 40, y: scr.y - 40, w: 80, h: 80 });

    cand.length = 0;
    for (let i = 0; i < NM; i++) {
      const el = labelEls[i];
      if (!el) continue;
      toScreen(MIL[i], scr);
      const depth = -lv.copy(MIL[i]).applyMatrix4(camera.matrixWorldInverse).z;
      let o = 0;
      if (scr.z < 1 && depth > 0) {
        const far = 1 - smooth(U.uFar.value * lerp(0.6, 0.85, ok), U.uFar.value * lerp(0.9, 1.05, ok), depth);
        const here = Math.abs(s - i) < 0.6 && ok < 0.5;
        o = smooth(8, 22, depth) * far * (here ? 0 : 1);
        if (small && ok < 0.5 && scr.y > h * 0.48) o = 0;
      }
      if (!widths[i]) widths[i] = el.firstChild.offsetWidth;
      cand.push({ i, el, o, depth, box: null, dy: 0, x: scr.x, y: scr.y });
    }
    // in the overview the stops sit on one line, so stagger labels into rows
    // on a shared baseline above and below the path
    let base = 0;
    let nb = 0;
    for (const c of cand) if (c.o > 0) { base += c.y; nb++; }
    base = nb ? base / nb : 0;
    for (const c of cand) {
      if (ok > 0.5) c.dy = base + (c.i % 2 ? 1 : -1) * (c.i % 4 < 2 ? 46 : 92) - c.y;
      c.box = { x: c.x + 14, y: c.y + c.dy - 15, w: widths[c.i] + 4, h: 30 };
      const b = c.box;
      if (b.x < 0 || b.x + b.w > w - 50 || b.y < 70 || b.y + b.h > h - 10) c.o = 0;
    }
    // nearest labels win; anything colliding with a placed label or a panel hides
    cand.sort((a, b) => a.depth - b.depth);
    placed.length = 0;
    for (const c of cand) {
      if (c.o >= 0.03 && (avoid.some((r) => hit(c.box, r)) || placed.some((r) => hit(c.box, r)))) c.o = 0;
      if (c.o >= 0.03) placed.push(c.box);
      c.el.style.opacity = c.o.toFixed(3);
      c.el.style.visibility = c.o < 0.03 ? 'hidden' : 'visible';
      if (c.o >= 0.03) {
        c.el.style.transform = `translate3d(${c.x.toFixed(1)}px, ${c.y.toFixed(1)}px, 0)`;
        if (c.el._dy !== c.dy) {
          c.el._dy = c.dy;
          c.el.style.setProperty('--dy', `${c.dy}px`);
          c.el.style.setProperty('--st', `${Math.min(0, c.dy)}px`);
          c.el.style.setProperty('--sh', `${Math.abs(c.dy)}px`);
        }
        c.el.classList.toggle('passed', c.i < s - 0.5);
      }
    }
  }

  // ---- camera rig ----
  const clock = new THREE.Clock();
  let time = 0;
  let camStep = state.step;
  const P = new V();
  const T = new V();
  const R = new V();
  const camPos = new V();
  const look = new V();
  const oPos = new V();
  const oLook = new V();
  let started = false;

  function frame() {
    const dt = Math.min(clock.getDelta(), 0.05);
    time += dt;
    U.uTime.value = time;
    if (!U.uBaseLit.value && time > firstWaveEnd) U.uBaseLit.value = 1;

    camStep += (state.step - camStep) * (reduceMotion ? 1 : 1 - Math.exp(-dt * 3.2));
    const last = NM - 1;
    const s = clamp(camStep, 0, last);
    const i = Math.min(last - 1, Math.floor(s));
    const f = s - i;
    const small = innerWidth < 860;

    // ride the backbone
    const u = lerp(uOf(i), uOf(i + 1), f);
    backbone.getPoint(u, P);
    backbone.getTangent(u, T).normalize();
    R.crossVectors(T, UP).normalize();
    const hk = 1 - smooth(0, 1, s); // 1 on the hero
    const dist = lerp(small ? 23 : 17, 44, hk);
    camPos.copy(P).addScaledVector(T, -dist).addScaledVector(UP, lerp(3.5, 10, hk)).addScaledVector(R, -7 * hk);
    look.copy(P).addScaledVector(T, lerp(5, 34, hk));
    if (small) look.addScaledVector(UP, -lerp(4.5, 1, hk));

    // pull back to see the whole path at the end
    const ok = smooth(last - 1, last, s);
    if (ok > 0) {
      const portrait = innerWidth / innerHeight < 1;
      if (portrait) { oPos.set(0, 0.59 * L, 0.24 * L); oLook.set(0, -12, -0.52 * L); }
      else { oPos.set(1.38 * L, 0.42 * L, -0.5 * L); oLook.set(-6, -6, -0.5 * L); }
      oPos.sub(CENTER).applyAxisAngle(UP, Math.sin(time * 0.08) * 0.08).add(CENTER);
      camPos.lerp(oPos, ok);
      look.lerp(oLook, ok);
    }

    // a little parallax from the pointer
    const k = 1 - Math.exp(-dt * 2.5);
    mouse.sx += (mouse.x - mouse.sx) * k;
    mouse.sy += (mouse.y - mouse.sy) * k;
    const par = reduceMotion ? 0 : lerp(1.6, 6, ok);
    camPos.addScaledVector(R, mouse.sx * par).addScaledVector(UP, -mouse.sy * par * 0.6);
    camera.position.copy(camPos);
    camera.lookAt(look);

    // shift the frame so the node sits beside its panel
    const sideOf = (j) => (small ? 0 : state.sides[j] || 0);
    const film = lerp(sideOf(i), sideOf(i + 1), f) * 11;
    if (Math.abs(film - camera.filmOffset) > 0.001) {
      camera.filmOffset = film;
      camera.updateProjectionMatrix();
    }

    U.uProgress.value = lerp(mT[i], mT[i + 1], f);
    U.uActive.value = s;
    U.uNear.value = lerp(45, 1.6 * L, ok);
    U.uFar.value = lerp(210, 2.4 * L, ok);

    composer.render();
    updateWire(s, small);
    updateLabels(s, small, ok);

    if (!started) {
      started = true;
      onReady();
    }
  }
  renderer.setAnimationLoop(frame);
}
