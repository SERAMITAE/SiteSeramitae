/**
 * <robot-showcase> — progressive robot media.
 *
 * The children are the static fallback and are always rendered first (no JS, reduced motion,
 * Save-Data, or missing richer media all leave the static image in place):
 *
 *   <robot-showcase mode="static">
 *     <img src="assets/web/robot-nasu2.webp" width="354" height="323" alt="…">
 *   </robot-showcase>
 *
 * Modes
 *   static    Only the fallback image (default).
 *   autoplay  Muted, looping inline video. Pauses while off screen.
 *   scroll    Playback follows scroll position inside a sticky stage. Narrow screens fall back
 *             to autoplay when a video exists, otherwise to the static image.
 *
 * Media attributes (all optional, use only what you have)
 *   video-hevc     MP4 (HEVC with alpha) for a transparent robot in Safari
 *   video-webm     WebM (VP9, may carry alpha)
 *   video-mp4      MP4 (H.264) for everything else
 *   poster         Poster image for the video (defaults to the fallback <img>)
 *   sequence       Image sequence pattern, e.g. "assets/biobuzz/frame-{i}.webp"
 *   frames         Number of frames in the sequence (1-based: frame-1 … frame-N)
 *   pad            Zero padding for {i}, e.g. pad="4" → frame-0001.webp
 *   width, height  Pixel size of the video or sequence frames (sets the aspect ratio)
 *   scroll-length  Height of the scroll track in scroll mode (default 250vh)
 *   loop="false"   Play an autoplay video once instead of looping
 *
 * A future GLB/GLTF model fits the same slot: put <model-viewer> (modelviewer.dev) inside the
 * element in place of the <img>, keeping the image as its poster. Nothing here needs changing.
 *
 * Scroll-scrubbed video must be encoded with a keyframe on every frame, or seeking stutters:
 *   ffmpeg -i in.mov -an -c:v libx264 -crf 20 -g 1 -pix_fmt yuv420p -movflags +faststart scrub.mp4
 *   ffmpeg -i in.mov -an -c:v libvpx-vp9 -crf 32 -b:v 0 -g 1 scrub.webm
 * An image sequence (WebP, ~60–120 frames) is the smoothest option and the one to prefer.
 *
 * Seeking needs a server that answers HTTP Range requests. GitHub Pages and Cloudflare do;
 * `python -m http.server` does not, so scroll-scrubbed video will not move in that local preview
 * (image sequences and autoplay work everywhere).
 *
 * Fallbacks: reduced motion, Save-Data, a missing first frame, or video sources that all fail
 * return the element to the static image. Looping autoplay video gets a pause button (WCAG 2.2.2).
 */
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const saveData = navigator.connection?.saveData === true;
const narrow = matchMedia('(max-width: 767px)').matches;

class RobotShowcase extends HTMLElement {
  connectedCallback() {
    if (this.dataset.mode) return;
    const requested = this.getAttribute('mode') || 'static';
    const hasVideo = ['video-hevc', 'video-webm', 'video-mp4'].some((name) => this.hasAttribute(name));
    const hasSequence = this.hasAttribute('sequence') && Number(this.getAttribute('frames')) > 1;

    let mode = requested;
    if (reduceMotion || saveData) mode = 'static';
    if (mode === 'scroll' && narrow) mode = hasVideo ? 'autoplay' : 'static';
    if (mode === 'scroll' && !hasVideo && !hasSequence) mode = 'static';
    if (mode === 'autoplay' && !hasVideo) mode = 'static';
    this.dataset.mode = mode;
    if (mode === 'static') return;

    this.fallback = this.querySelector('img, picture');
    if (mode === 'scroll') {
      this.style.setProperty('--scroll-length', this.getAttribute('scroll-length') || '250vh');
      this.stage = document.createElement('div');
      this.stage.className = 'robot-showcase__sticky';
      this.stage.append(...this.childNodes);
      this.append(this.stage);
    }

    const io = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        io.disconnect();
        if (mode === 'autoplay') this.mountAutoplay();
        else if (hasSequence) this.mountSequence();
        else this.mountScrubVideo();
      },
      { rootMargin: '300px 0px' }
    );
    io.observe(this);
  }

  disconnectedCallback() {
    this.cleanup?.();
  }

  /** Media failed to load: undo the scroll stage and keep the static image. */
  revertToStatic(media) {
    this.cleanup?.();
    media?.remove();
    if (this.stage) {
      this.append(...this.stage.childNodes);
      this.stage.remove();
      this.stage = null;
    }
    this.style.removeProperty('--scroll-length');
    this.dataset.mode = 'static';
  }

  /** Looping motion longer than five seconds needs a way to stop it (WCAG 2.2.2). */
  addPauseControl(video) {
    const labels = {
      en: ['Pause animation', 'Play animation'],
      ro: ['Oprește animația', 'Pornește animația'],
    };
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'robot-showcase__toggle';
    const sync = () => {
      const [pause, play] = labels[document.documentElement.lang === 'ro' ? 'ro' : 'en'];
      const paused = this.hasAttribute('data-paused');
      button.setAttribute('aria-label', paused ? play : pause);
      button.setAttribute('aria-pressed', String(paused));
    };
    button.addEventListener('click', () => {
      this.toggleAttribute('data-paused');
      if (this.hasAttribute('data-paused')) video.pause();
      else video.play().catch(() => {});
      sync();
    });
    const langWatch = new MutationObserver(sync);
    langWatch.observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
    sync();
    this.append(button);
    return () => langWatch.disconnect();
  }

  createVideo() {
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.setAttribute('aria-hidden', 'true');
    const poster = this.getAttribute('poster') || this.fallback?.querySelector?.('img')?.src || this.fallback?.src;
    if (poster) video.poster = poster;
    const sources = [
      ['video-hevc', 'video/mp4; codecs="hvc1"'],
      ['video-webm', 'video/webm'],
      ['video-mp4', 'video/mp4'],
    ];
    sources.forEach(([attr, type]) => {
      if (!this.hasAttribute(attr)) return;
      const source = document.createElement('source');
      source.src = this.getAttribute(attr);
      source.type = type;
      video.append(source);
    });
    // When every source fails, the last <source> fires "error".
    video.lastElementChild?.addEventListener('error', () => this.revertToStatic(video), { once: true });
    this.sizeMedia(video);
    return video;
  }

  sizeMedia(el) {
    const w = this.getAttribute('width');
    const h = this.getAttribute('height');
    if (w && h) el.style.aspectRatio = `${w} / ${h}`;
  }

  swapIn(media) {
    const host = this.stage || this;
    media.style.opacity = '0';
    media.style.transition = 'opacity 400ms ease';
    host.append(media);
    requestAnimationFrame(() => {
      media.style.opacity = '1';
      if (this.fallback) {
        this.fallback.setAttribute('aria-hidden', 'true');
        this.fallback.style.position = 'absolute';
        this.fallback.style.inset = '0';
        this.fallback.style.opacity = '0';
        this.fallback.style.transition = 'opacity 400ms ease';
      }
    });
  }

  mountAutoplay() {
    const video = this.createVideo();
    video.loop = this.getAttribute('loop') !== 'false';
    video.autoplay = true;
    video.preload = 'auto';
    let stopLangWatch = () => {};
    video.addEventListener(
      'loadeddata',
      () => {
        this.swapIn(video);
        if (video.loop) stopLangWatch = this.addPauseControl(video);
      },
      { once: true }
    );
    const visibility = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting && !this.hasAttribute('data-paused')) video.play().catch(() => {});
      else video.pause();
    });
    visibility.observe(this);
    this.cleanup = () => {
      visibility.disconnect();
      stopLangWatch();
    };
    video.load();
  }

  progress() {
    const box = this.getBoundingClientRect();
    const stageHeight = this.stage?.offsetHeight || 0;
    const travel = box.height - stageHeight;
    return travel > 0 ? Math.min(Math.max(-box.top / travel, 0), 1) : 0;
  }

  onScroll(render) {
    let queued = false;
    const handler = () => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => {
        queued = false;
        render(this.progress());
      });
    };
    window.addEventListener('scroll', handler, { passive: true });
    window.addEventListener('resize', handler, { passive: true });
    this.cleanup = () => {
      window.removeEventListener('scroll', handler);
      window.removeEventListener('resize', handler);
    };
    handler();
  }

  mountScrubVideo() {
    const video = this.createVideo();
    video.preload = 'auto';
    video.addEventListener(
      'loadedmetadata',
      () => {
        this.swapIn(video);
        this.onScroll((p) => {
          // A stream without a known duration (Infinity) cannot be scrubbed.
          const time = p * (Number.isFinite(video.duration) ? video.duration : 0);
          if (!video.seeking && Math.abs(video.currentTime - time) > 1 / 60) video.currentTime = time;
        });
      },
      { once: true }
    );
    video.load();
  }

  mountSequence() {
    const total = Number(this.getAttribute('frames'));
    const pattern = this.getAttribute('sequence');
    const pad = Number(this.getAttribute('pad') || 0);
    const url = (i) => pattern.replace('{i}', String(i).padStart(pad, '0'));
    const canvas = document.createElement('canvas');
    canvas.setAttribute('aria-hidden', 'true');
    this.sizeMedia(canvas);
    const ctx = canvas.getContext('2d');
    const frames = new Array(total);
    let wanted = 0;
    let shown = -1;

    const draw = (index) => {
      let i = index;
      while (i > 0 && !frames[i]) i--;
      const img = frames[i];
      if (!img || i === shown) return;
      if (canvas.width !== img.naturalWidth) {
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
      }
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0);
      shown = i;
    };

    const load = (i) =>
      new Promise((resolve) => {
        const img = new Image();
        img.decoding = 'async';
        img.src = url(i + 1);
        img.decode().then(
          () => {
            frames[i] = img;
            if (Math.abs(i - wanted) < 2 || shown === -1) draw(wanted);
            resolve();
          },
          () => resolve()
        );
      });

    const order = [];
    for (let step = 8; step >= 1; step = Math.floor(step / 2)) {
      for (let i = 0; i < total; i += step) if (!order.includes(i)) order.push(i);
    }

    load(0).then(() => {
      if (!frames[0]) {
        this.revertToStatic(canvas);
        return;
      }
      this.swapIn(canvas);
      this.onScroll((p) => {
        wanted = Math.round(p * (total - 1));
        draw(wanted);
      });
      (async () => {
        for (let k = 0; k < order.length; k += 6) {
          await Promise.all(order.slice(k, k + 6).filter((i) => !frames[i]).map(load));
        }
      })();
    });
  }
}

customElements.define('robot-showcase', RobotShowcase);
