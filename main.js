// ------------------------------------------------------------
// Photos shown in each milestone panel. Files live in assets/photos/.
// Each entry: { src, thumb?, alt, caption? }. Empty sets are hidden.
// ------------------------------------------------------------
const P = 'assets/photos/';
const photo = (slug, alt, caption) => ({ src: `${P}${slug}.jpg`, thumb: `${P}${slug}-thumb.jpg`, alt, caption });
const PHOTOS = {
  takeoff: [
    photo('takeoff-award', 'Receiving the 8th place award at DIU Take Off Programming Contest, Fall 2024', 'Collecting the 8th place award, Take Off Fall 2024'),
  ],
  brac: [
    photo('brac-stage', 'Our team of four on stage at AI Hackathon 2025, BRAC University', 'On stage at AI Hackathon 2025'),
    photo('brac-selfie', 'Team selfie in the hackathon hall with the AI Hackathon stage behind', 'In the hall during the hackathon'),
    photo('brac-stage-2', 'Our team standing in front of the AI Hackathon screen', 'Team photo at the venue'),
  ],
  nasa2025: [
    photo('nasa-trophy', 'Our team of five holding the 2nd runner-up trophy at NASA Space Apps Challenge 2025, Barishal', '2nd runner-up trophy, Barishal division, 2025'),
    photo('nasa-selfie', 'Team selfie with the 2nd runner-up trophy at the Space Apps 2025 ceremony', 'Celebrating at the ceremony'),
  ],
  nasa2026: [
    photo('nasa-global-nominee', 'Space Apps 2026 listing for team Shunno, Khulna, marked Global Nominee, challenge Field Shift: Adapting Farms with NASA Data', 'Team Shunno, listed as a Global Nominee'),
  ],
  icpc: [],
  showcase: [
    photo('showcase-cheque', 'Our team holding the Champion of FSIT cheque for 25,000 BDT at DIU Project Showcasing Competition 2024', 'Champion of FSIT, 23 November 2024'),
    photo('showcase-selfie', 'Team selfie with the Champion of FSIT cheque outside the venue', 'Celebrating with the team'),
  ],
  proctor: [
    photo('proctor-launch', 'The DIU Smart Proctor team with university officials at the launching ceremony', 'Launching ceremony of DIU Smart Proctor'),
  ],
};

const root = document.documentElement;
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
document.getElementById('year').textContent = new Date().getFullYear();

// ---------- name: split into letters so the search wave can light them ----------
let ci = 0;
document.querySelectorAll('.hero h1 .line').forEach((line) => {
  const text = line.textContent;
  line.textContent = '';
  for (const c of text) {
    const s = document.createElement('span');
    s.className = 'ch';
    s.setAttribute('aria-hidden', 'true');
    s.textContent = c;
    s.style.setProperty('--i', ci++);
    line.appendChild(s);
  }
});

// ---------- scroll → step (0 = hero … last = contact) ----------
const sections = [...document.querySelectorAll('main .step')];
const state = {
  step: 0,
  sections,
  sides: sections.map((s, i) => {
    if (s.dataset.side === 'left') return -1;
    if (s.dataset.side === 'right') return 1;
    return i === 0 ? -0.55 : -0.93;
  }),
};

let centers = [];
function measure() {
  const maxScroll = Math.max(0, root.scrollHeight - innerHeight);
  centers = sections.map((s) => Math.min(maxScroll, Math.max(0, s.offsetTop + s.offsetHeight / 2 - innerHeight / 2)));
  centers[0] = 0;
  centers[centers.length - 1] = maxScroll;
}

// Hold still while a panel is being read, then travel.
const dwell = (f) => {
  const x = Math.min(1, Math.max(0, (f - 0.14) / 0.72));
  return x * x * (3 - 2 * x);
};

function readScroll() {
  const y = scrollY;
  let i = 0;
  while (i < centers.length - 2 && y >= centers[i + 1]) i++;
  const span = centers[i + 1] - centers[i] || 1;
  const f = (y - centers[i]) / span;
  state.step = Math.max(0, Math.min(sections.length - 1, i + dwell(f)));
  updateRail();
}

function goTo(i) {
  scrollTo({ top: centers[i], behavior: reduceMotion ? 'auto' : 'smooth' });
}

// ---------- side rail ----------
const rail = document.querySelector('.rail');
const railBtns = sections.map((s, i) => {
  const b = document.createElement('button');
  b.type = 'button';
  b.innerHTML = `<span class="lbl">${s.dataset.label}</span><span class="dot"></span>`;
  b.addEventListener('click', () => goTo(i));
  rail.appendChild(b);
  return b;
});
function updateRail() {
  const r = Math.round(state.step);
  railBtns.forEach((b, i) => {
    b.classList.toggle('on', i === r);
    b.classList.toggle('passed', i < r);
    if (i === r) b.setAttribute('aria-current', 'step');
    else b.removeAttribute('aria-current');
  });
  rail.style.setProperty('--p', (state.step / (sections.length - 1)).toFixed(4));
  updateTrail(r);
}

// ---------- header trail: each nav item is a node, the line fills as you go ----------
const indexOf = (id) => sections.findIndex((s) => s.id === id);
const trail = [...document.querySelectorAll('.trail a')].map((a) => ({
  a,
  li: a.parentElement,
  from: indexOf(a.dataset.from),
  to: indexOf(a.dataset.to),
}));
function updateTrail(r) {
  trail.forEach((g, k) => {
    const on = r >= g.from && r <= g.to;
    g.a.classList.toggle('on', on);
    g.a.classList.toggle('passed', r > g.to);
    if (on) g.a.setAttribute('aria-current', 'location');
    else g.a.removeAttribute('aria-current');
    if (k > 0) {
      const prev = trail[k - 1].from;
      const f = Math.min(1, Math.max(0, (state.step - prev) / (g.from - prev)));
      g.li.style.setProperty('--f', f.toFixed(3));
    }
  });
}

// Keep in-page links in step with the camera.
document.querySelectorAll('a[href^="#"]').forEach((a) => {
  const idx = sections.findIndex((s) => '#' + s.id === a.getAttribute('href'));
  if (idx < 0) return;
  a.addEventListener('click', (e) => {
    e.preventDefault();
    goTo(idx);
  });
});

addEventListener('scroll', readScroll, { passive: true });
addEventListener('resize', () => { measure(); readScroll(); });
new ResizeObserver(() => { measure(); readScroll(); }).observe(document.body);
document.fonts?.ready.then(() => { measure(); readScroll(); });
measure();
readScroll();

// ---------- photo stacks + lightbox ----------
const lb = document.getElementById('lightbox');
const lbImg = document.getElementById('lb-img');
const lbCap = document.getElementById('lb-cap');
let lbSet = [];
let lbIdx = 0;

function showPhoto(i) {
  lbIdx = (i + lbSet.length) % lbSet.length;
  const p = lbSet[lbIdx];
  lbImg.src = p.src;
  lbImg.alt = p.alt;
  lbCap.textContent = lbSet.length > 1 ? `${p.caption || p.alt} (${lbIdx + 1} of ${lbSet.length})` : (p.caption || p.alt);
}
function openLightbox(set, i) {
  lbSet = set;
  lb.classList.toggle('single', set.length < 2);
  showPhoto(i);
  lb.showModal();
}
lb.querySelector('.lb-prev').addEventListener('click', () => showPhoto(lbIdx - 1));
lb.querySelector('.lb-next').addEventListener('click', () => showPhoto(lbIdx + 1));
lb.querySelector('.lb-close').addEventListener('click', () => lb.close());
lb.addEventListener('click', (e) => {
  if (e.target === lb || e.target.tagName === 'FIGURE') lb.close();
});
addEventListener('keydown', (e) => {
  if (!lb.open || lbSet.length < 2) return;
  if (e.key === 'ArrowLeft') showPhoto(lbIdx - 1);
  if (e.key === 'ArrowRight') showPhoto(lbIdx + 1);
});

document.querySelectorAll('.photos').forEach((el) => {
  const set = PHOTOS[el.dataset.set] || [];
  if (!set.length) return;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'stack';
  const thumbs = document.createElement('span');
  thumbs.className = 'thumbs';
  set.slice(0, 3).forEach((p, i) => {
    const img = document.createElement('img');
    img.src = p.thumb || p.src;
    img.alt = i === 0 ? p.alt : '';
    img.loading = 'lazy';
    img.decoding = 'async';
    thumbs.appendChild(img);
  });
  const label = document.createElement('span');
  label.className = 'stack-label';
  label.textContent = set.length === 1 ? 'View photo' : `View all ${set.length} photos`;
  btn.append(thumbs, label);
  btn.addEventListener('click', () => openLightbox(set, 0));
  el.appendChild(btn);
});

// ---------- start: 3D scene + the opening search wave ----------
let lit = false;
function light() {
  if (lit) return;
  lit = true;
  document.body.classList.add('lit');
}
const fallback = setTimeout(light, 2200);

const hasWebGL = (() => {
  try {
    const c = document.createElement('canvas');
    return !!(c.getContext('webgl2') || c.getContext('webgl'));
  } catch {
    return false;
  }
})();

function noScene(err) {
  if (err) console.warn('3D scene unavailable:', err);
  document.body.classList.add('no-webgl');
  clearTimeout(fallback);
  light();
}

if (hasWebGL) {
  import('./scene.js')
    .then((m) => m.initScene({
      state,
      canvas: document.getElementById('scene'),
      wire: document.getElementById('wire'),
      labels: document.getElementById('labels'),
      goTo,
      reduceMotion,
      onReady() {
        clearTimeout(fallback);
        document.body.classList.add('ready');
        light();
      },
    }))
    .catch(noScene);
} else {
  noScene();
}
