(() => {
  const root = document.documentElement;
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const finePointer = matchMedia('(hover: hover) and (pointer: fine)');
  const desktopNav = matchMedia('(min-width: 768px)');
  const LANG_KEY = 'seramitae-language';
  const TRANSLATED_ATTRS = ['aria-label', 'placeholder', 'alt', 'content', 'title'];

  const strings = {
    en: {
      langLabel: 'Schimbă limba în română',
      menuOpen: 'Open menu',
      menuClose: 'Close menu',
      formOpened: 'Gmail opened in a new tab. Send the message from there.',
      formFallback: 'Your email app should open with the message filled in.',
    },
    ro: {
      langLabel: 'Switch language to English',
      menuOpen: 'Deschide meniul',
      menuClose: 'Închide meniul',
      formOpened: 'Gmail s-a deschis într-o filă nouă. Trimite mesajul de acolo.',
      formFallback: 'Aplicația ta de email ar trebui să se deschidă cu mesajul completat.',
    },
  };

  const currentLang = () => (root.lang === 'ro' ? 'ro' : 'en');
  const t = (key) => strings[currentLang()][key];

  /* ---------------------------------------------------------------- Language */
  const formatNumber = (value, decimals) =>
    new Intl.NumberFormat(currentLang() === 'ro' ? 'ro-RO' : 'en-GB', {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
      useGrouping: false,
    }).format(value);

  function applyLanguage(lang) {
    document.querySelectorAll('[data-ro]').forEach((el) => {
      if (el.dataset.en === undefined) el.dataset.en = el.textContent;
      el.textContent = lang === 'ro' ? el.dataset.ro : el.dataset.en;
    });

    TRANSLATED_ATTRS.forEach((attr) => {
      const roKey = `data-ro-${attr}`;
      const enKey = `data-en-${attr}`;
      document.querySelectorAll(`[${roKey}]`).forEach((el) => {
        if (!el.hasAttribute(enKey)) el.setAttribute(enKey, el.getAttribute(attr) ?? '');
        el.setAttribute(attr, lang === 'ro' ? el.getAttribute(roKey) : el.getAttribute(enKey));
      });
    });

    root.lang = lang;
    document.querySelectorAll('[data-count]').forEach((el) => {
      el.textContent = formatNumber(Number(el.dataset.count), decimalsOf(el.dataset.count));
    });
    document.querySelectorAll('[data-lang-toggle]').forEach((button) => {
      button.setAttribute('aria-label', strings[lang].langLabel);
      button.lang = lang === 'ro' ? 'en' : 'ro'; // the label is written in the language it switches to
    });
    syncMenuLabel();
    try {
      localStorage.setItem(LANG_KEY, lang);
    } catch {}
  }

  document.querySelectorAll('[data-lang-toggle]').forEach((button) => {
    button.addEventListener('click', () => {
      applyLanguage(currentLang() === 'ro' ? 'en' : 'ro');
      placeIndicator(activeLink, false);
    });
  });

  /* ------------------------------------------------------------------ Header */
  const header = document.querySelector('[data-header]');
  let scrollTicking = false;
  const syncHeader = () => {
    header?.toggleAttribute('data-scrolled', window.scrollY > 12);
    scrollTicking = false;
  };
  window.addEventListener(
    'scroll',
    () => {
      if (!scrollTicking) {
        scrollTicking = true;
        requestAnimationFrame(syncHeader);
      }
    },
    { passive: true }
  );
  syncHeader();

  /* --------------------------------------------------------- Nav indicator */
  const navList = document.querySelector('.site-nav__list');
  const indicator = document.querySelector('.site-nav__indicator');
  const activeLink = document.querySelector('.site-nav__link[aria-current="page"]');

  function placeIndicator(link, animate = true) {
    if (!indicator || !navList || !desktopNav.matches) return;
    if (!link) {
      indicator.style.opacity = '0';
      return;
    }
    const listBox = navList.getBoundingClientRect();
    const box = link.getBoundingClientRect();
    const inset = 12;
    if (!animate) indicator.removeAttribute('data-ready');
    indicator.style.opacity = '';
    indicator.style.transform = `translateX(${box.left - listBox.left + inset}px) scaleX(${Math.max(box.width - inset * 2, 1)})`;
    if (!animate) {
      indicator.getBoundingClientRect();
      requestAnimationFrame(() => indicator.setAttribute('data-ready', ''));
    }
  }

  if (navList && indicator) {
    navList.querySelectorAll('.site-nav__link').forEach((link) => {
      link.addEventListener('pointerenter', () => finePointer.matches && placeIndicator(link));
      link.addEventListener('focus', () => placeIndicator(link));
    });
    navList.addEventListener('pointerleave', () => placeIndicator(activeLink));
    navList.addEventListener('focusout', (event) => {
      if (!navList.contains(event.relatedTarget)) placeIndicator(activeLink);
    });
    const settle = () => placeIndicator(activeLink, false);
    document.fonts?.ready.then(settle);
    window.addEventListener('resize', settle, { passive: true });
    settle();
  }

  /* ------------------------------------------------------------ Mobile menu */
  const menuButton = document.querySelector('[data-menu-toggle]');
  const nav = document.getElementById('site-nav');
  const outside = [document.querySelector('main'), document.querySelector('footer')].filter(Boolean);

  function syncMenuLabel() {
    if (!menuButton) return;
    const open = menuButton.getAttribute('aria-expanded') === 'true';
    menuButton.setAttribute('aria-label', open ? t('menuClose') : t('menuOpen'));
  }

  function setMenu(open, { restoreFocus = true } = {}) {
    if (!menuButton || !nav) return;
    menuButton.setAttribute('aria-expanded', String(open));
    nav.toggleAttribute('data-open', open);
    header?.toggleAttribute('data-menu-open', open);
    root.style.overflow = open ? 'hidden' : '';
    outside.forEach((el) => (el.inert = open));
    syncMenuLabel();
    if (open) {
      nav.querySelector('a')?.focus({ preventScroll: true });
    } else if (restoreFocus) {
      menuButton.focus({ preventScroll: true });
    }
  }

  menuButton?.addEventListener('click', () => {
    setMenu(menuButton.getAttribute('aria-expanded') !== 'true');
  });
  nav?.addEventListener('click', (event) => {
    if (event.target.closest('a')) setMenu(false, { restoreFocus: false });
  });
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || menuButton?.getAttribute('aria-expanded') !== 'true') return;
    // Keyboard-initiated: close without animation.
    nav.setAttribute('data-instant', '');
    setMenu(false);
    requestAnimationFrame(() => requestAnimationFrame(() => nav.removeAttribute('data-instant')));
  });
  desktopNav.addEventListener('change', (event) => {
    if (event.matches && menuButton?.getAttribute('aria-expanded') === 'true') setMenu(false, { restoreFocus: false });
  });

  /* ---------------------------------------------------------------- Reveals */
  const revealables = document.querySelectorAll('[data-reveal]');
  const staggerDelay = (index) => Math.round(340 * (1 - Math.pow(0.78, index)));

  if ('IntersectionObserver' in window) {
    // A clip-path that hides an element also hides it from IntersectionObserver,
    // so clipped reveals are watched through their (unclipped) parent.
    const watchTarget = (el) => (el.dataset.reveal?.startsWith('wipe') ? el.parentElement : el);
    const pending = new Map();
    revealables.forEach((el) => {
      const target = watchTarget(el);
      pending.set(target, [...(pending.get(target) || []), el]);
    });
    const revealObserver = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((entry) => entry.isIntersecting)
          .flatMap((entry) => {
            revealObserver.unobserve(entry.target);
            return pending.get(entry.target) || [];
          });
        visible.forEach((el, index) => {
          if (el.closest('[data-stagger]') && !el.style.getPropertyValue('--d')) {
            el.style.setProperty('--d', `${staggerDelay(index)}ms`);
          }
          el.setAttribute('data-revealed', '');
        });
      },
      { rootMargin: '0px 0px -8% 0px', threshold: 0.12 }
    );
    pending.forEach((_, target) => revealObserver.observe(target));
  } else {
    revealables.forEach((el) => el.setAttribute('data-revealed', ''));
  }

  /* --------------------------------------------------------------- Counters */
  function decimalsOf(value) {
    const [, fraction = ''] = String(value).split('.');
    return fraction.length;
  }

  const counters = document.querySelectorAll('[data-count-up]');
  counters.forEach((el) => {
    el.style.display = 'inline-block';
    el.style.minWidth = `${el.dataset.count.length}ch`;
  });

  function runCounter(el) {
    const target = Number(el.dataset.count);
    const decimals = decimalsOf(el.dataset.count);
    if (reduceMotion.matches || !Number.isFinite(target)) return;
    const duration = 900;
    const start = performance.now();
    const tick = (now) => {
      const progress = Math.min((now - start) / duration, 1);
      const eased = 1 - Math.pow(1 - progress, 4);
      el.textContent = formatNumber(target * eased, decimals);
      if (progress < 1) requestAnimationFrame(tick);
    };
    el.textContent = formatNumber(0, decimals);
    requestAnimationFrame(tick);
  }

  if ('IntersectionObserver' in window && counters.length) {
    const counterObserver = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (!entry.isIntersecting) return;
          runCounter(entry.target);
          counterObserver.unobserve(entry.target);
        });
      },
      { threshold: 0.6 }
    );
    counters.forEach((el) => counterObserver.observe(el));
  }

  /* ------------------------------------------------- Hero light and depth */
  // The light follows the pointer; the wordmark behind the robot and the floor
  // grid drift the other way by less, so the hero separates into depth layers.
  const light = document.querySelector('[data-hero-light]');
  const hero = light?.closest('.orbit__stage, .hero');
  if (light && hero && finePointer.matches && !reduceMotion.matches) {
    const current = { x: 0, y: 0 };
    const target = { x: 0, y: 0 };
    const letters = hero.querySelector('.wordmark__letters');
    const grid = hero.querySelector('.hero__grid');
    let frame = 0;
    const step = () => {
      current.x += (target.x - current.x) * 0.075;
      current.y += (target.y - current.y) * 0.075;
      light.style.transform = `translate3d(${current.x.toFixed(1)}px, ${current.y.toFixed(1)}px, 0)`;
      if (letters) letters.style.transform = `translate3d(${(current.x * -0.055).toFixed(2)}px, ${(current.y * -0.05).toFixed(2)}px, 0)`;
      if (grid) grid.style.transform = `translate3d(${(current.x * -0.025).toFixed(2)}px, ${(current.y * -0.025).toFixed(2)}px, 0)`;
      frame = Math.abs(target.x - current.x) + Math.abs(target.y - current.y) > 0.2 ? requestAnimationFrame(step) : 0;
    };
    hero.addEventListener('pointermove', (event) => {
      const box = hero.getBoundingClientRect();
      target.x = ((event.clientX - box.left) / box.width - 0.5) * 260;
      target.y = ((event.clientY - box.top) / box.height - 0.5) * 140;
      if (!frame) frame = requestAnimationFrame(step);
    });
    hero.addEventListener('pointerleave', () => {
      target.x = 0;
      target.y = 0;
      if (!frame) frame = requestAnimationFrame(step);
    });
  }

  /* ------------------------------------------------------------ Video facade */
  document.querySelectorAll('[data-film]').forEach((film) => {
    const link = film.querySelector('.film__play');
    link?.addEventListener('click', (event) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.button === 1) return;
      event.preventDefault();
      const iframe = document.createElement('iframe');
      iframe.src = `https://www.youtube-nocookie.com/embed/${film.dataset.videoId}?autoplay=1&rel=0&playsinline=1`;
      iframe.title = film.dataset.title || 'YouTube video';
      iframe.allow = 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share';
      iframe.referrerPolicy = 'strict-origin-when-cross-origin';
      iframe.allowFullscreen = true;
      film.append(iframe);
      film.setAttribute('data-playing', '');
      iframe.focus();
    });
  });

  /* ------------------------------------------------------- Season navigation */
  const seasonLinks = [...document.querySelectorAll('[data-season-link]')];
  const seasons = seasonLinks.map((link) => document.getElementById(link.hash.slice(1)));
  if (seasonLinks.length && seasons.every(Boolean)) {
    // The current season is the last one whose top has passed 45% of the viewport;
    // above all of them, the first season is current.
    let queued = false;
    let current = -1;
    const syncSeason = () => {
      queued = false;
      const line = window.innerHeight * 0.45;
      let active = 0;
      seasons.forEach((section, index) => {
        if (section.getBoundingClientRect().top <= line) active = index;
      });
      if (active === current) return;
      current = active;
      seasonLinks.forEach((link, index) => {
        if (index === active) link.setAttribute('aria-current', 'true');
        else link.removeAttribute('aria-current');
      });
      // On narrow screens the bar scrolls sideways: keep the current link in view.
      const list = seasonLinks[active].closest('ul');
      const link = seasonLinks[active].parentElement;
      if (list && list.scrollWidth > list.clientWidth) {
        const left = link.offsetLeft - (list.clientWidth - link.offsetWidth) / 2;
        list.scrollTo({ left: Math.max(0, left), behavior: reduceMotion.matches ? 'auto' : 'smooth' });
      }
    };
    const queueSeason = () => {
      if (!queued) {
        queued = true;
        requestAnimationFrame(syncSeason);
      }
    };
    window.addEventListener('scroll', queueSeason, { passive: true });
    window.addEventListener('resize', queueSeason, { passive: true });
    syncSeason();
  }

  /* ------------------------------------------------------------ Back to top */
  document.querySelectorAll('[data-to-top]').forEach((button) => {
    button.addEventListener('click', () => {
      window.scrollTo({ top: 0, behavior: reduceMotion.matches ? 'auto' : 'smooth' });
      // Keyboard users continue from the top of the page, not from the footer.
      const start = document.querySelector('.skip-link, [data-header] a');
      start?.focus({ preventScroll: true });
    });
  });

  /* ----------------------------------------------------------- Contact form */
  const form = document.querySelector('[data-contact-form]');
  if (form) {
    const status = form.querySelector('[data-form-status]');
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const data = new FormData(form);
      const name = String(data.get('name') || '').trim();
      const email = String(data.get('email') || '').trim();
      const subjectType = String(data.get('subject') || '');
      const message = String(data.get('message') || '').trim();
      const target = form.dataset.mailTo;
      const subject = encodeURIComponent(name);
      const body = encodeURIComponent(
        `From: ${name}\nReply-To: ${email}\nInquiry Type: ${subjectType}\n\nMessage:\n${message}`
      );
      const gmailUrl = `https://mail.google.com/mail/?view=cm&fs=1&to=${target}&su=${subject}&body=${body}`;
      const opened = window.open(gmailUrl, '_blank');
      if (opened) {
        opened.opener = null;
        if (status) status.textContent = t('formOpened');
      } else {
        window.location.href = `mailto:${target}?subject=${subject}&body=${body}`;
        if (status) status.textContent = t('formFallback');
      }
    });
  }

  /* ------------------------------------------------------------------ Start */
  let savedLang = 'en';
  try {
    savedLang = localStorage.getItem(LANG_KEY) === 'ro' ? 'ro' : 'en';
  } catch {}
  applyLanguage(savedLang);
  window.__seramitae = true;
})();
