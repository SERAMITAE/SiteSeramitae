/* BioBuzz turntable
   -----------------------------------------------------------------------------
   Plays a 360° orbit of CAD renders (120 frames, one every 3°) on a canvas.

   Markup (see index.html):
     <figure data-turntable data-frames="120" data-hero-frame="100"
             data-src-l=".../l/{i}.webp" data-src-s=".../s/{i}.webp">
       .turntable__body > poster <img>, <canvas>, [data-turntable-platter], [data-turntable-grip]
       [data-turntable-angle]   the angle readout
       [data-turntable-toggle]  pauses and resumes the rotation

   The angle the robot shows is   hero angle + scroll turn + offset
     - scroll turn: 0–360° across the hero's scroll runway (only when the hero is "live")
     - offset: everything else, driven by one angular velocity

   Motion: the velocity always eases towards a target speed — the idle turn, or 0
   while the visitor is hovering, focusing, holding or has paused it. The same
   rule runs the entrance (a virtual flick that slows into the idle turn), the
   glide after a real flick (momentum handed straight back to the idle turn) and
   the pause (the robot coasts to a stop). Drags track the pointer 1:1.
   The angle is continuous: between two renders the canvas cross-fades them, so
   slow turns glide instead of stepping 3° at a time. Whenever the robot stops it
   settles onto an exact render, so a still robot is never a blend.

   Loading: the poster <img> is the real hero image (it carries the alt text and is
   the LCP element). Frames start downloading once it has loaded, coarse first
   (every 8th frame), then filling in. A worker fetches each frame and decodes it
   once into an ImageBitmap at the size it is drawn, so the main thread never
   decodes; how large depends on the screen and on a per-device memory budget.
     - wide screens: all 120 frames, from the 1200 px set when the screen needs it
     - phones: the 720 px set; every 2nd frame on low memory or slow connections
     - Save-Data: every 4th frame and no idle turn
     - reduced motion: nothing turns on its own; frames load only when the
       visitor reaches for the robot (pointer or keyboard focus)
   If anything fails, the poster simply stays.
   ----------------------------------------------------------------------------- */
(() => {
  const figure = document.querySelector('[data-turntable]');
  if (!figure) return;
  const scriptUrl = document.currentScript?.src;

  const root = document.documentElement;
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const wideScreen = matchMedia('(min-width: 768px)');

  const FRAMES = Number(figure.dataset.frames) || 120;
  const STEP = 360 / FRAMES;
  const HERO_FRAME = Number(figure.dataset.heroFrame) || 0;
  const HERO_ANGLE = HERO_FRAME * STEP;
  const ASPECT = 1200 / 982; // the renders' width / height

  const IDLE_SPEED = 0.025; // degrees per ms: one turn every 14.4 s
  const SPIN_VELOCITY = 1.15; // degrees per ms at the start of the entrance turn (≈ one extra turn)
  const SPIN_WINDOW_MS = 2500; // after the robot appears; later, an entrance turn would interrupt the reader
  const RELAX = 0.997; // per ms: how quickly the speed eases to its target (time constant ≈ 330 ms)
  const MAX_VELOCITY = 2.4; // degrees per ms, for flicks
  const SETTLE_SPEED = 0.006; // degrees per ms: slower than this, a stopping robot settles onto a render
  const SETTLE_MS = 70; // time constant of that last settle
  const SCROLL_REST_MS = 120; // the scroll counts as stopped after this long without a change
  const BLEND_MAX_SPEED = 0.12; // degrees per ms; faster, a new render shows every display frame anyway
  const RESUME_AFTER_MS = 2500; // after a slow release, let the visitor look before turning again
  const DRAG_TURN = 1.4; // dragging across 1.4 grip widths turns the robot 360°
  const PLATTER_TILT = 'rotateX(67deg)'; // 90° − the renders' 23° camera elevation
  const STORAGE_KEY = 'seramitae-turntable-rotate';

  const body = figure.querySelector('.turntable__body');
  const canvas = figure.querySelector('.turntable__canvas');
  const poster = figure.querySelector('.turntable__poster');
  const grip = figure.querySelector('[data-turntable-grip]');
  const readout = figure.querySelector('[data-turntable-angle]');
  const hint = figure.querySelector('[data-turntable-hint]');
  const toggle = figure.querySelector('[data-turntable-toggle]');
  const platter = figure.querySelector('[data-turntable-platter]');
  const orbit = figure.closest('[data-orbit]');
  const stage = orbit?.querySelector('.orbit__stage');
  const ctx = canvas?.getContext('2d');
  if (!body || !canvas || !ctx || !poster || !grip) return;

  const mod = (n, m) => ((n % m) + m) % m;
  const clamp = (n, lo, hi) => Math.min(Math.max(n, lo), hi);
  const frameAt = (deg) => mod(Math.round(deg / STEP), FRAMES);
  const saveData = navigator.connection?.saveData === true;
  const slowNetwork = /(^|-)(2g|3g)$/.test(navigator.connection?.effectiveType || '');

  /* ------------------------------------------------------------- Easing */
  // The site's --ease-out token, evaluated exactly (same solver as browsers use).
  function cubicBezier(x1, y1, x2, y2) {
    const cx = 3 * x1;
    const bx = 3 * (x2 - x1) - cx;
    const ax = 1 - cx - bx;
    const cy = 3 * y1;
    const by = 3 * (y2 - y1) - cy;
    const ay = 1 - cy - by;
    const sampleX = (t) => ((ax * t + bx) * t + cx) * t;
    const sampleY = (t) => ((ay * t + by) * t + cy) * t;
    const slopeX = (t) => (3 * ax * t + 2 * bx) * t + cx;
    return (x) => {
      if (x <= 0) return 0;
      if (x >= 1) return 1;
      let t = x;
      for (let i = 0; i < 8; i++) {
        const error = sampleX(t) - x;
        if (Math.abs(error) < 1e-6) return sampleY(t);
        const slope = slopeX(t);
        if (Math.abs(slope) < 1e-6) break;
        t -= error / slope;
      }
      let lo = 0;
      let hi = 1;
      t = x;
      while (hi - lo > 1e-6) {
        if (sampleX(t) < x) lo = t;
        else hi = t;
        t = (lo + hi) / 2;
      }
      return sampleY(t);
    };
  }

  const easeOut = (() => {
    const values = getComputedStyle(root).getPropertyValue('--ease-out').match(/-?\d*\.?\d+/g)?.map(Number);
    return values?.length === 4 ? cubicBezier(...values) : cubicBezier(0.23, 1, 0.32, 1);
  })();

  /* ------------------------------------------------------------ Platter */
  function buildPlatter() {
    if (!platter) return;
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '-100 -100 200 200');
    svg.setAttribute('focusable', 'false');
    const paths = { minor: '', mid: '', major: '' };
    for (let i = 0; i < FRAMES; i++) {
      const a = (i * STEP * Math.PI) / 180;
      const kind = i % 30 === 0 ? 'major' : i % 10 === 0 ? 'mid' : 'minor';
      const inner = kind === 'major' ? 82 : kind === 'mid' ? 87 : 91;
      const sin = Math.sin(a);
      const cos = Math.cos(a);
      paths[kind] += `M${(sin * inner).toFixed(2)} ${(cos * inner).toFixed(2)}L${(sin * 96).toFixed(2)} ${(cos * 96).toFixed(2)}`;
    }
    const add = (tag, attrs) => {
      const el = document.createElementNS(ns, tag);
      Object.entries(attrs).forEach(([key, value]) => el.setAttribute(key, value));
      svg.append(el);
    };
    add('circle', { r: 99, fill: 'rgb(255 255 255 / 0.018)', stroke: 'rgb(255 255 255 / 0.14)', 'stroke-width': 0.5 });
    add('circle', { r: 72, fill: 'none', stroke: 'rgb(255 255 255 / 0.06)', 'stroke-width': 0.5 });
    add('path', { d: paths.minor, stroke: 'rgb(255 255 255 / 0.2)', 'stroke-width': 0.5 });
    add('path', { d: paths.mid, stroke: 'rgb(255 255 255 / 0.36)', 'stroke-width': 0.7 });
    add('path', { d: paths.major, stroke: 'rgb(255 255 255 / 0.55)', 'stroke-width': 1 });
    // The robot's front (the intake) at 0°: it travels round with the robot.
    add('path', { d: 'M0 74L0 99', stroke: 'var(--accent-text)', 'stroke-width': 1.8, 'stroke-linecap': 'round' });
    platter.append(svg);
  }

  /* ------------------------------------------------------------- Frames */
  const images = new Array(FRAMES); // the moving set, decoded at drawing size
  const sharp = new Map(); // frame -> full-size bitmap for a robot at rest, most recent last
  const SHARP_KEEP = 8;
  let loading = false;
  let shownAt = 0;
  let stride = 1;
  let decodeWidth = 720;
  let sharpWidth = 0; // 0: no separate sharp frames
  let smooth = false; // frames are close enough together to cross-fade a turn
  let sharpTimer = 0;

  // How many frames, from which set, decoded how large.
  function plan() {
    const phone = !wideScreen.matches;
    const memory = navigator.deviceMemory || 4; // GB; only Chromium reports it
    stride = saveData ? 4 : memory < 4 || (phone && slowNetwork) ? 2 : 1;
    const count = Math.ceil(FRAMES / stride);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const needed = Math.ceil(body.offsetWidth * dpr * (phone ? 1.15 : 1.3)); // the chapters zoom the robot in
    const budget = (memory >= 8 ? 360 : memory >= 4 ? 200 : 110) * 1048576;
    const byBudget = Math.floor(Math.sqrt((budget / count) * ASPECT / 4));
    const hasLarge = Boolean(figure.dataset.srcL) && !phone && !saveData;
    const wanted = Math.min(needed, byBudget);
    const large = hasLarge && wanted > 760;
    const source = large ? 1200 : 720;
    decodeWidth = Math.max(320, Math.min(source, wanted));
    if (decodeWidth >= source * 0.9 && source <= byBudget) decodeWidth = source; // not worth a resize
    const full = Math.min(needed, 1200);
    sharpWidth = hasLarge && full > decodeWidth + 40 ? full : 0;
    return large ? figure.dataset.srcL : figure.dataset.srcS;
  }

  // Coarse to fine, starting from the hero frame: every 8th, then 4th, 2nd, 1st.
  function passes() {
    const seen = new Set();
    return [8, 4, 2, 1]
      .filter((size) => size >= stride)
      .map((size) => {
        const pass = [];
        for (let k = 0; k < FRAMES; k += size) {
          const i = (HERO_FRAME + k) % FRAMES;
          if (!seen.has(i)) {
            seen.add(i);
            pass.push(i);
          }
        }
        return { size, frames: pass };
      });
  }

  const frameUrl = (pattern, i) => new URL(pattern.replace('{i}', String(i).padStart(3, '0')), location.href).href;

  // Decoding happens in two workers; if they cannot start, the main thread
  // decodes instead (createImageBitmap still keeps most of that work off it).
  const pending = new Map();
  let workers = null;
  let jobId = 0;

  function startWorkers() {
    if (workers || !scriptUrl || !('Worker' in window) || !('createImageBitmap' in window)) return;
    try {
      workers = Array.from({ length: 2 }, () => {
        const worker = new Worker(new URL('turntable-worker.js', scriptUrl));
        worker.onmessage = ({ data }) => {
          const job = pending.get(data.id);
          if (!job) return;
          pending.delete(data.id);
          if (data.bitmap) job.resolve(data.bitmap);
          else job.reject(new Error(data.error));
        };
        worker.onerror = () => {
          workers = null;
          pending.forEach((job) => job.reject(new Error('worker failed')));
          pending.clear();
        };
        return worker;
      });
    } catch {
      workers = null;
    }
  }

  function decodeInWorker(url, width) {
    return new Promise((resolve, reject) => {
      const id = ++jobId;
      pending.set(id, { resolve, reject });
      workers[id % workers.length].postMessage({ id, url, width, height: width ? Math.round(width / ASPECT) : 0 });
    });
  }

  async function decodeHere(url) {
    if (!('createImageBitmap' in window)) {
      const img = new Image();
      img.src = url;
      await img.decode();
      return img;
    }
    const response = await fetch(url, { priority: 'low' });
    if (!response.ok) throw new Error(response.status);
    return createImageBitmap(await response.blob());
  }

  async function getBitmap(url, width) {
    if (workers) {
      try {
        return await decodeInWorker(url, width);
      } catch {
        // fall through to the main thread
      }
    }
    return decodeHere(url);
  }

  async function loadPass(list, pattern, width, concurrency) {
    let next = 0;
    const run = async () => {
      while (next < list.length) {
        const i = list[next++];
        try {
          images[i] = await getBitmap(frameUrl(pattern, i), width);
          requestRender();
        } catch {
          // A missing frame is skipped; its neighbours stand in.
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, list.length) }, run));
  }

  async function startLoading() {
    if (loading || !figure.dataset.srcS) return;
    loading = true;
    shownAt = performance.now(); // the poster is on screen
    startWorkers();
    const pattern = plan();
    const width = pattern === figure.dataset.srcL ? (decodeWidth < 1200 ? decodeWidth : 0) : decodeWidth < 720 ? decodeWidth : 0;
    sizeDirty = true;
    // The poster is already the full-size hero frame when the browser picked the large file.
    if (sharpWidth && poster.currentSrc.includes('/l/') && 'createImageBitmap' in window) {
      createImageBitmap(poster).then((bitmap) => keepSharp(HERO_FRAME, bitmap), () => {});
    }
    const [first, ...rest] = passes();
    await loadPass(first.frames, pattern, width, 6);
    maybeSpin();
    for (const pass of rest) {
      await loadPass(pass.frames, pattern, width, 4);
      if (pass.size <= 2) markSmooth();
    }
    if (first.size <= 2) markSmooth();
  }

  function markSmooth() {
    if (smooth) return;
    smooth = true;
    syncToggle();
    requestRender();
  }

  // The loaded frames either side of an angle, and how far between them it is.
  function bracket(deg) {
    const pos = deg / STEP;
    const base = Math.floor(pos);
    let lo = null;
    let hi = null;
    for (let d = 0; d < FRAMES; d++) {
      if (images[mod(base - d, FRAMES)]) {
        lo = base - d;
        break;
      }
    }
    for (let d = 1; d <= FRAMES; d++) {
      if (images[mod(base + d, FRAMES)]) {
        hi = base + d;
        break;
      }
    }
    if (lo === null) return null;
    return { lo, hi, t: (pos - lo) / (hi - lo) };
  }

  function keepSharp(i, bitmap) {
    sharp.get(i)?.close?.();
    sharp.delete(i);
    sharp.set(i, bitmap);
    while (sharp.size > SHARP_KEEP) {
      const [oldest, old] = sharp.entries().next().value;
      sharp.delete(oldest);
      old.close?.();
    }
    drawnKey = '';
    requestRender();
  }

  // Once the robot has been still for a moment, swap in the full-size frame.
  function scheduleSharp() {
    if (!sharpWidth || sharpTimer) return;
    sharpTimer = setTimeout(async () => {
      sharpTimer = 0;
      const i = frameAt(angle());
      if (sharp.has(i) || velocity || drag || !settled) return;
      try {
        keepSharp(i, await getBitmap(frameUrl(figure.dataset.srcL, i), sharpWidth < 1200 ? sharpWidth : 0));
      } catch {}
    }, 160);
  }

  /* -------------------------------------------------------------- State */
  let offset = 0; // degrees; see the header
  let scrollTurn = 0; // degrees from the scroll runway
  let velocity = 0; // degrees per ms
  let drag = null;
  let interacted = false; // a hand has turned the robot: no entrance turn after that
  let hovered = false;
  let focused = false;
  let holdUntil = 0;
  let settled = true;
  let onScreen = true;
  let autoOn = (() => {
    try {
      return localStorage.getItem(STORAGE_KEY) !== 'off';
    } catch {
      return true;
    }
  })();

  const angle = () => HERO_ANGLE + scrollTurn + offset;
  const canTurnAlone = () => !reduceMotion.matches && !saveData;

  function targetSpeed(now) {
    if (!autoOn || !smooth || !canTurnAlone()) return 0;
    if (hovered || focused || drag || now < holdUntil) return 0;
    if (inRunway) return 0; // the scroll owns the angle there, so scrolling back retraces it exactly
    return IDLE_SPEED;
  }

  // Eases the angle onto the nearest render. Returns true once it is there.
  function settle(dt) {
    const span = bracket(angle());
    if (!span) return true;
    const target = (span.t < 0.5 ? span.lo : span.hi) * STEP;
    const delta = target - angle();
    if (Math.abs(delta) < 0.01 || reduceMotion.matches) {
      offset += delta;
      return true;
    }
    offset += delta * (1 - Math.exp(-dt / SETTLE_MS));
    return false;
  }

  /* ------------------------------------------------------------- Render */
  let rafId = 0;
  let lastTime = 0;
  let sizeDirty = true;
  let drawnKey = '';
  let shownDegrees = -1;
  let resumeTimer = 0;
  let lastAngle = null;
  let lastScrolled = -Infinity;

  function requestRender() {
    if (!rafId) rafId = requestAnimationFrame(tick);
  }

  function sizeCanvas() {
    // Layout size (not the transformed box), times the zoom the robot reaches in
    // the scroll chapters, capped at the largest frames in use.
    const cssWidth = canvas.offsetWidth;
    const cssHeight = canvas.offsetHeight;
    if (!cssWidth || !cssHeight) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const zoom = live ? Math.max(1, move.scale) : 1;
    const width = Math.round(Math.min(cssWidth * dpr * zoom, sharpWidth || decodeWidth));
    const height = Math.round((width * cssHeight) / cssWidth);
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
      drawnKey = '';
    }
    sizeDirty = false;
  }

  function paint(source, alpha, operation) {
    ctx.globalAlpha = alpha;
    ctx.globalCompositeOperation = operation;
    ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  }

  function draw(speed) {
    if (sizeDirty) sizeCanvas();
    const deg = angle();
    const span = bracket(deg);
    if (!span) return;
    const a = mod(span.lo, FRAMES);
    const b = mod(span.hi, FRAMES);
    // Cross-fade neighbours up to 6° apart; further apart (while coarse frames are
    // still loading, or with Save-Data) a blend would ghost, so show the nearer one.
    // Fast turns (scrolling, flicks) show a new render every display frame anyway:
    // they skip the blend, which halves the drawing work while the page scrolls.
    const blend = speed < BLEND_MAX_SPEED && span.hi - span.lo <= 2 && span.t > 0.004 && span.t < 0.996;
    const single = span.t < 0.5 ? a : b;
    const full = velocity === 0 && !drag ? sharp.get(single) : null; // full-size frames only at rest
    const t = Math.round(span.t * 255) / 255; // the canvas has 8 bits per channel anyway
    const key = blend ? `${a}>${b}@${t}` : `${single}${full ? '+' : ''}`;
    if (key !== drawnKey) {
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      if (blend) {
        // Additive mix of premultiplied pixels: exactly (1 − t)·A + t·B, transparency included.
        paint(images[a], 1 - t, 'source-over');
        paint(images[b], t, 'lighter');
        ctx.globalAlpha = 1;
        ctx.globalCompositeOperation = 'source-over';
      } else {
        paint(full || images[single], 1, 'source-over');
      }
      drawnKey = key;
    }
    const degrees = mod(deg, 360);
    if (platter) platter.style.transform = `translate(-50%, -50%) ${PLATTER_TILT} rotateZ(${degrees.toFixed(2)}deg)`;
    // The dial reads in render steps (3°): a text change costs a layout and a paint,
    // so it changes ~8 times a second during the idle turn rather than every frame.
    const shown = Math.round(frameAt(deg) * STEP);
    if (readout && shown !== shownDegrees) {
      const text = `${String(shown).padStart(3, '0')}°`;
      if (readout.firstChild?.nodeType === Node.TEXT_NODE) readout.firstChild.data = text; // no node swap
      else readout.textContent = text;
      shownDegrees = shown;
    }
    if (!figure.classList.contains('is-ready')) {
      figure.classList.add('is-ready');
      grip.hidden = false;
      if (hint) hint.hidden = false;
    }
  }

  function syncSlider() {
    // While it turns on its own the value is in flux; it is reported once the robot rests
    // (and always while the slider has focus, when it does not turn on its own).
    if (velocity && document.activeElement !== grip) return;
    const value = Math.round(frameAt(angle()) * STEP);
    if (grip.getAttribute('aria-valuenow') !== String(value)) {
      grip.setAttribute('aria-valuenow', value);
      grip.setAttribute('aria-valuetext', `${value}°`);
    }
  }

  function tick(now) {
    rafId = 0;
    const dt = lastTime ? Math.min(now - lastTime, 50) : 1000 / 60;
    lastTime = now;
    let busy = false;

    if (live && readScroll()) lastScrolled = now;

    if (!drag) {
      const target = targetSpeed(now);
      const before = velocity;
      velocity += (target - velocity) * (1 - Math.pow(RELAX, dt));
      offset += ((before + velocity) / 2) * dt;
      if (target === 0 && Math.abs(velocity) < SETTLE_SPEED) {
        velocity = 0;
        // While the scroll turns the robot it glides between renders; once the
        // scroll stops, it settles onto the nearest one.
        settled = now - lastScrolled > SCROLL_REST_MS ? settle(dt) : false;
      } else {
        settled = false;
      }
      busy = busy || velocity !== 0 || !settled;
    }

    const deg = angle();
    const speed = lastAngle === null ? 0 : Math.abs(deg - lastAngle) / dt;
    lastAngle = deg;
    draw(speed);
    syncSlider();

    if (busy && onScreen) requestRender();
    else {
      lastTime = 0;
      lastAngle = null;
    }
    if (!busy && settled && !drag) scheduleSharp();
  }

  // Wakes the loop when a hold after a slow release runs out.
  function wakeAt(time) {
    clearTimeout(resumeTimer);
    const wait = time - performance.now();
    if (wait > 0) resumeTimer = setTimeout(requestRender, wait + 16);
  }

  /* ------------------------------------------------- Scroll choreography */
  // A pinned runway under the hero: the robot turns once, the hero copy steps
  // aside and the close-ups play as chapters. Values are scrubbed 1:1 with the
  // scroll position (browsers already smooth wheel scrolling), so scrolling back
  // plays everything in reverse.
  let live = false;
  let stageHeight = 0;
  let lastProgress = -1;
  let inRunway = false;
  const fades = orbit ? [...orbit.querySelectorAll('[data-orbit-fade]')] : [];
  const dim = orbit?.querySelector('[data-orbit-dim]');
  const lift = orbit?.querySelector('[data-orbit-lift]');
  const chapters = orbit
    ? [...orbit.querySelectorAll('[data-orbit-chapter]')].map((el) => {
        const [from, to] = el.dataset.orbitChapter.split(' ').map(Number);
        return { el, from, to };
      })
    : [];

  const ramp = (p, from, to) => easeOut(clamp((p - from) / (to - from), 0, 1));
  const title = chapters.find(({ el }) => !el.matches('figure'))?.el;
  const firstDetail = chapters.find(({ el }) => el.matches('figure'))?.el;

  // Where the robot goes while the chapters play: the free space beside them
  // (left of the right-hand column on wide screens, between title and card on
  // phones), as large as fits. Measured with the scroll transforms removed.
  let move = { x: 0, y: 0, scale: 1 };
  function measureMove() {
    const moved = [figure, lift, title, firstDetail].filter(Boolean);
    const saved = moved.map((el) => el.style.transform);
    moved.forEach((el) => (el.style.transform = 'none'));
    const stageBox = stage.getBoundingClientRect();
    const box = body.getBoundingClientRect();
    const top = box.top - stageBox.top;
    const header = document.querySelector('[data-header]')?.getBoundingClientRect().height || 0;
    const room = 0.1 * box.height + 48; // platter rim and readout below the robot
    let area;
    if (wideScreen.matches && firstDetail) {
      const card = firstDetail.getBoundingClientRect();
      const wrapLeft = stage.querySelector('.hero__inner').getBoundingClientRect().left;
      area = { left: wrapLeft, right: card.left - 24, top: header + 16, bottom: stageBox.height - 16 };
    } else {
      const titleBottom = title ? title.getBoundingClientRect().bottom - stageBox.top : header;
      const cardTop = firstDetail ? firstDetail.getBoundingClientRect().top - stageBox.top : stageBox.height;
      area = { left: box.left, right: box.right, top: titleBottom + 12, bottom: cardTop - 8 };
    }
    const scale = clamp(
      Math.min((area.right - area.left) / box.width, (area.bottom - area.top - room) / box.height),
      0.85,
      1.32
    );
    // The body scales from its bottom centre.
    move = {
      x: (area.left + area.right) / 2 - (box.left + box.width / 2),
      y: (area.top + area.bottom - room) / 2 + (box.height * scale) / 2 - (top + box.height),
      scale,
    };
    moved.forEach((el, i) => (el.style.transform = saved[i]));
  }

  function choreograph(p) {
    // The hero copy steps aside for good; the robot and the wordmark come back
    // to the hero composition as the last chapter leaves.
    const away = ramp(p, 0.015, 0.12);
    const aside = away * (1 - ramp(p, 0.92, 0.995));
    fades.forEach((el) => {
      el.style.opacity = String(1 - away);
      el.style.transform = away ? `translateY(${(-24 * away).toFixed(2)}px)` : '';
      el.style.visibility = away >= 1 ? 'hidden' : '';
    });
    if (dim) dim.style.opacity = String(1 - 0.88 * aside);
    figure.style.transform = aside ? `translate(${(move.x * aside).toFixed(2)}px, ${(move.y * aside).toFixed(2)}px)` : '';
    if (lift) lift.style.transform = aside ? `scale(${(1 + (move.scale - 1) * aside).toFixed(4)})` : '';
    chapters.forEach(({ el, from, to }) => {
      const enter = ramp(p, from, from + 0.05);
      const leave = ramp(p, to - 0.05, to);
      el.style.opacity = String(enter * (1 - leave));
      el.style.transform = `translateY(${((1 - enter) * 28 - leave * 28).toFixed(2)}px)`;
    });
  }

  function clearChoreography() {
    [...fades, dim, figure, lift, ...chapters.map((c) => c.el)].forEach((el) => {
      if (!el) return;
      el.style.opacity = '';
      el.style.transform = '';
      el.style.visibility = '';
    });
    lastProgress = -1;
  }

  function readScroll() {
    const box = orbit.getBoundingClientRect();
    const run = box.height - stageHeight;
    const progress = run > 0 ? clamp(-box.top / run, 0, 1) : 0;
    scrollTurn = progress * 360;
    inRunway = progress > 0;
    if (progress === lastProgress) return false;
    lastProgress = progress;
    choreograph(progress);
    return true;
  }

  function updateLive() {
    const fits = window.innerHeight >= (wideScreen.matches ? 560 : 620);
    const next = Boolean(orbit && stage) && !reduceMotion.matches && fits;
    if (next !== live) {
      live = next;
      if (live) orbit.setAttribute('data-live', '');
      else {
        orbit.removeAttribute('data-live');
        clearChoreography();
        scrollTurn = 0;
        inRunway = false;
      }
    }
    if (live) {
      stageHeight = stage.getBoundingClientRect().height;
      measureMove();
      lastProgress = -1; // re-apply the choreography for the new measurements
    }
    sizeDirty = true;
    requestRender();
  }

  /* ----------------------------------------------------- Entrance turn */
  // A virtual flick: the robot sets off at speed and slows into its idle turn.
  function maybeSpin() {
    if (!autoOn || interacted || !canTurnAlone() || document.visibilityState !== 'visible') return;
    if (performance.now() - shownAt > SPIN_WINDOW_MS || window.scrollY > 40) return;
    velocity = SPIN_VELOCITY;
    settled = false;
    requestRender();
  }

  /* -------------------------------------------------------------- Input */
  grip.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || drag) return;
    interacted = true;
    startLoading();
    velocity = 0; // catch it where it is on screen
    settled = false;
    drag = {
      id: event.pointerId,
      x: event.clientX,
      start: offset,
      width: grip.getBoundingClientRect().width,
      history: [{ x: event.clientX, t: event.timeStamp }],
    };
    grip.setPointerCapture(event.pointerId);
    grip.classList.add('is-dragging');
    requestRender();
  });

  grip.addEventListener('pointermove', (event) => {
    if (!drag || event.pointerId !== drag.id) return;
    offset = drag.start - ((event.clientX - drag.x) / (drag.width * DRAG_TURN)) * 360;
    drag.history.push({ x: event.clientX, t: event.timeStamp });
    if (drag.history.length > 8) drag.history.shift();
    requestRender();
  });

  function endDrag(event) {
    if (!drag || event.pointerId !== drag.id) return;
    // Release speed: the movement over the last 100 ms before the pointer last moved
    // (so slow or coalesced events still count). If it had stopped for longer than
    // that before letting go, the robot is being held still: no glide.
    const { history } = drag;
    const last = history[history.length - 1];
    let release = 0;
    if (event.type === 'pointerup' && history.length > 1 && event.timeStamp - last.t < 100) {
      let first = history.find((entry) => last.t - entry.t <= 100);
      if (first === last) first = history[history.length - 2];
      const dt = last.t - first.t;
      if (dt > 0 && dt <= 200) release = (-((last.x - first.x) / (drag.width * DRAG_TURN)) * 360) / dt;
    }
    drag = null;
    grip.classList.remove('is-dragging');
    velocity = reduceMotion.matches ? 0 : clamp(release, -MAX_VELOCITY, MAX_VELOCITY);
    // A flick hands its momentum straight back to the idle turn; a slow release
    // means the visitor is looking at something, so wait before turning again.
    if (Math.abs(velocity) < IDLE_SPEED * 2) {
      holdUntil = performance.now() + RESUME_AFTER_MS;
      wakeAt(holdUntil);
    } else {
      holdUntil = 0;
    }
    requestRender();
  }

  grip.addEventListener('pointerup', endDrag);
  grip.addEventListener('pointercancel', endDrag);
  grip.addEventListener('lostpointercapture', endDrag);

  // Hovering the robot with a mouse means "let me look": it coasts to a stop.
  grip.addEventListener('pointerenter', (event) => {
    if (event.pointerType === 'touch') return;
    hovered = true;
    requestRender();
  });
  grip.addEventListener('pointerleave', (event) => {
    if (event.pointerType === 'touch') return;
    hovered = false;
    requestRender();
  });

  // Keyboard focus on the slider holds the robot still, so the keys own the angle.
  grip.addEventListener('focus', () => {
    startLoading();
    focused = grip.matches(':focus-visible');
    requestRender();
  });
  grip.addEventListener('blur', () => {
    focused = false;
    requestRender();
  });

  grip.addEventListener('keydown', (event) => {
    const steps = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1, PageUp: 10, PageDown: -10 };
    const current = frameAt(angle()) * STEP;
    let target;
    if (event.key in steps) target = current + steps[event.key] * STEP;
    else if (event.key === 'Home') target = 0;
    else if (event.key === 'End') target = 360 - STEP;
    else return;
    event.preventDefault();
    interacted = true;
    focused = true;
    startLoading();
    // Keys move straight to the next frame: no animation on keyboard input.
    velocity = 0;
    offset += target - mod(angle(), 360);
    requestRender();
  });

  /* ------------------------------------------------------ Pause control */
  function syncToggle() {
    if (!toggle) return;
    toggle.setAttribute('aria-pressed', String(!autoOn));
    figure.classList.toggle('can-turn', smooth && canTurnAlone());
  }

  toggle?.addEventListener('click', () => {
    autoOn = !autoOn;
    holdUntil = 0;
    try {
      if (autoOn) localStorage.removeItem(STORAGE_KEY);
      else localStorage.setItem(STORAGE_KEY, 'off');
    } catch {}
    syncToggle();
    requestRender();
  });

  /* -------------------------------------------------------------- Start */
  buildPlatter();
  if (saveData) figure.classList.add('no-turn');
  syncToggle();

  if (reduceMotion.matches) {
    // Nothing moves on its own; the robot still turns by hand.
    grip.hidden = false;
    if (hint) hint.hidden = false;
    ['pointerenter', 'focus', 'touchstart'].forEach((type) =>
      grip.addEventListener(type, startLoading, { once: true, passive: true })
    );
  } else if (poster.complete) {
    startLoading();
  } else {
    poster.addEventListener('load', startLoading, { once: true });
    poster.addEventListener('error', startLoading, { once: true });
  }

  updateLive();
  new ResizeObserver(() => {
    sizeDirty = true;
    requestRender();
  }).observe(body);
  // Off screen, nothing is drawn and the loop sleeps.
  if ('IntersectionObserver' in window) {
    new IntersectionObserver(([entry]) => {
      onScreen = entry.isIntersecting;
      if (onScreen) requestRender();
    }).observe(orbit || figure);
  }
  document.addEventListener('visibilitychange', () => {
    lastTime = 0;
    if (document.visibilityState === 'visible') requestRender();
  });
  window.addEventListener('resize', updateLive, { passive: true });
  document.fonts?.ready.then(updateLive); // the chapter title's wrap decides where the robot goes
  window.addEventListener('scroll', () => live && requestRender(), { passive: true });
  reduceMotion.addEventListener?.('change', () => {
    syncToggle();
    updateLive();
  });
})();
