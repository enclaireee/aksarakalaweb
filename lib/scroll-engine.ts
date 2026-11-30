/**
 * Scroll engine: one rAF loop for the whole page.
 *
 * Each registered scene is a tall <section> with a sticky, viewport-sized pin
 * inside it. Every frame the engine works out how far the (smoothed) scroll
 * position is through each scene and writes that to CSS custom properties on
 * the section, so scene visuals are driven by CSS `calc()` instead of React
 * re-renders.
 *
 *   --p      0..1 across the pinned range of the scene
 *   --fade   0..1 opacity envelope (fades in at the start, out at the end)
 *   --<name> 0..1 for every named sub-range passed in `vars`
 */

export type Range = readonly [start: number, end: number];

export interface SceneConfig {
  id: string;
  el: HTMLElement;
  pin?: HTMLElement | null;
  /** Whether the section carries an extra 100svh sticky hold cushion at the bottom. */
  tail?: boolean;
  vars?: Record<string, Range>;
  /** Fraction of the scene spent fading in / out. 0 disables that side. */
  fadeIn?: number;
  fadeOut?: number;
  /** Called whenever progress changes (use for discrete state, not styling). */
  onProgress?: (p: number) => void;
  /** Called whenever the scene enters or leaves the near-viewport window (`data-on`). */
  onVisibility?: (on: boolean) => void;
}

interface Entry extends SceneConfig {
  /* Scratch values from the read phase, kept on the entry so a frame allocates nothing. */
  nextP: number;
  nextOn: boolean;
  nextCentred: boolean;
  lastP: number;
  lastFade: string;
  lastVars: Record<string, string>;
  lastOn: boolean | null;
  lastActive: boolean | null;
}

const entries = new Set<Entry>();
const activeListeners = new Set<(id: string | null) => void>();

let rafId = 0;
let listening = false;
let smoothY = 0;
let lastTargetY = 0;
let cachedPinH = 0;
let programmaticTarget: number | null = null;
let activeId: string | null = null;
let reducedMotion = false;

export const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
export const range = (p: number, start: number, end: number) =>
  clamp01((p - start) / (end - start));

/** Smoothing time constant in ms: higher = floatier scroll, lower = snappier. */
const SMOOTH_MS = 215;
/** Max manual scrub speed in screens/sec so casual flicks don't skip beats. */
const MAX_SCREENS_PER_SEC = 1.75;
/** Max distance smoothY may trail behind native scroll during sustained fast scrolling. */
const MAX_LAG_SCREENS = 0.85;
let lastT = 0;

function measurePinH() {
  for (const e of entries) {
    const h = e.pin?.offsetHeight ?? 0;
    if (h > 0) {
      cachedPinH = h;
      return;
    }
  }
  cachedPinH = window.innerHeight;
}

/*
 * Asset warm-up. Off-screen scenes use content-visibility: hidden, and the
 * browser neither fetches lazy <img>s nor CSS background images inside such a
 * subtree, so without this a scene's art would only start downloading about a
 * screen before it is shown.
 */
const warmedUrls = new Set<string>();
const URL_RE = /url\(\s*['"]?([^'")]+)['"]?\s*\)/g;

/** Fetch and decode images ahead of time (deduplicated, safe to call often). */
export function preloadImages(urls: Iterable<string>) {
  for (const url of urls) {
    if (!url || warmedUrls.has(url)) continue;
    warmedUrls.add(url);
    const img = new Image();
    img.decoding = "async";
    // Ahead-of-time art must never compete with what is on screen right now.
    img.fetchPriority = "low";
    img.src = url;
    img.decode?.().catch(() => {});
  }
}

function nextScene(el: HTMLElement): HTMLElement | null {
  let n = el.nextElementSibling;
  while (n && !(n instanceof HTMLElement && n.classList.contains("scene"))) {
    n = n.nextElementSibling;
  }
  return n as HTMLElement | null;
}

function warmScene(el: HTMLElement | null) {
  if (!el || el.dataset.warm) return;
  el.dataset.warm = "";
  el.querySelectorAll<HTMLImageElement>('img[loading="lazy"]').forEach((img) => {
    img.fetchPriority = "low";
    img.loading = "eager";
  });
  const urls: string[] = [];
  el.querySelectorAll<HTMLElement>('[style*="url("]').forEach((node) => {
    const style = node.getAttribute("style") ?? "";
    for (const m of style.matchAll(URL_RE)) urls.push(m[1]);
  });
  preloadImages(urls);
}

function cancelProgrammatic() {
  programmaticTarget = null;
}

function frame(now: number) {
  // Time-based easing so 60Hz and 120Hz screens feel the same (a fixed
  // per-frame factor is twice as stiff at 120Hz). dt is capped so a
  // background-tab pause doesn't land as one big jump.
  const dt = Math.min(64, lastT ? now - lastT : 16.7);
  lastT = now;
  const targetY = window.scrollY;
  const vh = cachedPinH || window.innerHeight;

  if (programmaticTarget !== null && Math.abs(targetY - programmaticTarget) < 2) {
    programmaticTarget = null;
  }

  // A jump of over a screen in one frame (Home key, scrollbar drag) or an
  // active nav-rail scrollToScene() follows targetY directly without lag.
  const jumped =
    programmaticTarget !== null || Math.abs(targetY - lastTargetY) > vh * 1.15;
  lastTargetY = targetY;
  const diff = targetY - smoothY;

  if (reducedMotion || jumped || Math.abs(diff) < 0.5) {
    smoothY = targetY;
  } else {
    const eased = diff * (1 - Math.exp(-dt / SMOOTH_MS));
    const maxStep = MAX_SCREENS_PER_SEC * vh * (dt / 1000);
    smoothY += Math.sign(eased) * Math.min(Math.abs(eased), maxStep);
    // Sustained fast scrolling: never trail more than MAX_LAG_SCREENS behind.
    const leash = vh * MAX_LAG_SCREENS;
    smoothY = Math.min(targetY + leash, Math.max(targetY - leash, smoothY));
  }

  const lag = targetY - smoothY;

  // Read phase
  let idx = 0;
  let firstId: string | null = null;
  for (const e of entries) {
    if (idx === 0) firstId = e.id;
    const rect = e.el.getBoundingClientRect();
    const tailPx = e.tail !== false ? vh : 0;
    const span = Math.max(1, rect.height - vh - tailPx);
    // An overlapped scene hasn't physically pinned at y = 0 while rect.top > 0.
    const top = idx > 0 && rect.top > 0 ? rect.top : rect.top + lag;
    const p = clamp01(-top / span);
    // Visibility follows the real position: the pin is on screen there, not at the smoothed one.
    const on = rect.top < vh * 1.25 && rect.bottom > -vh * 0.25;
    e.nextP = p;
    e.nextOn = on;
    e.nextCentred = top <= 0 && -top <= span;
    idx++;
  }

  // Write phase
  let nextActive: string | null = null;
  for (const e of entries) {
    const p = e.nextP;
    const on = e.nextOn;
    if (e.nextCentred) nextActive = e.id;
    if (on !== e.lastOn) {
      e.lastOn = on;
      e.el.dataset.on = on ? "true" : "false";
      if (on) {
        // The scene's own lazy art can now load; start the next scene's too, so
        // it is decoded before its pin slides in instead of popping in late.
        warmScene(e.el);
        warmScene(nextScene(e.el));
      }
      e.onVisibility?.(on);
    }
    const fi = e.fadeIn ?? 0.04;
    const fo = e.fadeOut ?? 0.04;
    const fade = Math.min(
      fi > 0 ? clamp01(p / fi) : 1,
      fo > 0 ? clamp01((1 - p) / fo) : 1
    );
    const interactive = fade > 0.05;
    if (interactive !== e.lastActive) {
      e.lastActive = interactive;
      e.el.dataset.active = interactive ? "true" : "false";
    }
    if (Math.abs(p - e.lastP) < 0.0002) continue;
    e.lastP = p;
    const s = e.el.style;
    s.setProperty("--p", p.toFixed(4));
    const fadeStr = fade.toFixed(4);
    if (fadeStr !== e.lastFade) {
      e.lastFade = fadeStr;
      s.setProperty("--fade", fadeStr);
    }
    if (e.vars) {
      for (const name in e.vars) {
        const [a, b] = e.vars[name];
        const val = range(p, a, b).toFixed(4);
        if (val !== e.lastVars[name]) {
          e.lastVars[name] = val;
          s.setProperty(`--${name}`, val);
        }
      }
    }
    e.onProgress?.(p);
  }

  if (nextActive === null && targetY <= 0 && firstId !== null) {
    nextActive = firstId;
  }

  if (nextActive !== activeId) {
    activeId = nextActive;
    activeListeners.forEach((cb) => cb(activeId));
  }

  // Settled: sleep until the next scroll/resize instead of spinning 60 times a second.
  rafId = smoothY === targetY ? 0 : requestAnimationFrame(frame);
}

function wake() {
  if (rafId) return;
  lastT = 0;
  rafId = requestAnimationFrame(frame);
}

function onResize() {
  measurePinH();
  wake();
}

function start() {
  if (listening) return;
  listening = true;
  smoothY = lastTargetY = window.scrollY;
  reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  measurePinH();
  window.addEventListener("scroll", wake, { passive: true });
  window.addEventListener("resize", onResize);
  window.addEventListener("wheel", cancelProgrammatic, { passive: true });
  window.addEventListener("touchstart", cancelProgrammatic, { passive: true });
  window.addEventListener("keydown", cancelProgrammatic, { passive: true });
}

function stop() {
  cancelAnimationFrame(rafId);
  rafId = 0;
  listening = false;
  window.removeEventListener("scroll", wake);
  window.removeEventListener("resize", onResize);
  window.removeEventListener("wheel", cancelProgrammatic);
  window.removeEventListener("touchstart", cancelProgrammatic);
  window.removeEventListener("keydown", cancelProgrammatic);
}

export function registerScene(config: SceneConfig) {
  const entry: Entry = {
    ...config,
    nextP: 0,
    nextOn: false,
    nextCentred: false,
    lastP: -1,
    lastFade: "",
    lastVars: {},
    lastOn: null,
    lastActive: null,
  };
  entries.add(entry);
  start();
  measurePinH();
  wake();
  return () => {
    entries.delete(entry);
    if (entries.size === 0) stop();
  };
}

/** Subscribe to the id of the scene currently pinned on the viewport. */
export function onActiveScene(cb: (id: string | null) => void) {
  activeListeners.add(cb);
  cb(activeId);
  return () => {
    activeListeners.delete(cb);
  };
}

/** Smooth-scroll to a point (0..1) inside a scene's pinned range. */
export function scrollToScene(id: string, at = 0) {
  const vh = cachedPinH || window.innerHeight;
  for (const e of entries) {
    if (e.id !== id) continue;
    const rect = e.el.getBoundingClientRect();
    const tailPx = e.tail !== false ? vh : 0;
    const span = Math.max(0, rect.height - vh - tailPx);
    const dest = Math.max(0, window.scrollY + rect.top + span * at);
    programmaticTarget = reducedMotion ? null : dest;
    window.scrollTo({
      top: dest,
      behavior: reducedMotion ? "auto" : "smooth",
    });
    return;
  }
}
