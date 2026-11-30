"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { registerScene, type Range } from "@/lib/scroll-engine";
import { useLanguage, type Lang } from "@/components/LanguageProvider";

interface SceneProps {
  /** Unique id; also the DOM id, used by the nav rail and scrollToScene(). */
  id: string;
  /** Total scroll length in viewport heights (100 = no pin, 300 = 2 screens of pinned scroll). */
  length?: number;
  /** Keep an extra 100svh sticky hold cushion for the next overlapped scene (set false on the last scene). */
  tail?: boolean;
  /** Named sub-ranges of --p exposed as CSS variables, e.g. { title: [0.1, 0.3] } -> --title. */
  vars?: Record<string, Range>;
  /** Fraction of the scene used to fade in from / out to black. 0 disables. */
  fadeIn?: number;
  fadeOut?: number;
  /** Progress callback for discrete state changes. Keep it cheap; it runs every frame while scrolling. */
  onProgress?: (p: number) => void;
  /** Called when the scene enters or leaves the near-viewport window (`data-on`). */
  onVisibility?: (on: boolean) => void;
  className?: string;
  children: ReactNode;
}

/**
 * A pinned scroll scene. Children are rendered inside a sticky, viewport-sized
 * stage and can read --p, --fade and any named `vars` from CSS.
 */
export function Scene({
  id,
  length = 300,
  tail = true,
  vars,
  fadeIn,
  fadeOut,
  onProgress,
  onVisibility,
  className = "",
  children,
}: SceneProps) {
  const ref = useRef<HTMLElement | null>(null);
  const pinRef = useRef<HTMLDivElement | null>(null);
  const onProgressRef = useRef(onProgress);
  const onVisibilityRef = useRef(onVisibility);
  useEffect(() => {
    onProgressRef.current = onProgress;
    onVisibilityRef.current = onVisibility;
  });

  // vars are static per scene; serialise so a fresh object literal doesn't re-register.
  const varsKey = JSON.stringify(vars ?? {});

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    return registerScene({
      id,
      el,
      pin: pinRef.current,
      tail,
      vars: JSON.parse(varsKey),
      fadeIn,
      fadeOut,
      onProgress: (p) => onProgressRef.current?.(p),
      onVisibility: (on) => onVisibilityRef.current?.(on),
    });
  }, [id, tail, varsKey, fadeIn, fadeOut]);

  return (
    <section
      ref={ref}
      id={id}
      data-scene={id}
      data-tail={tail ? "true" : "false"}
      data-on="false"
      data-active={fadeIn === 0 ? "true" : "false"}
      className="scene"
      style={{ "--scene-len": length } as CSSProperties}
    >
      <div ref={pinRef} className={`scene-pin ${className}`}>
        {children}
      </div>
    </section>
  );
}

/**
 * Pace discrete forward step transitions so a fast scroll flick plays each beat
 * cleanly instead of unmounting one-shot animations mid-frame, while still
 * snapping immediately when scrolling backward or under reduced motion.
 */
export function usePacedStep(
  cuts: readonly number[],
  dwellMs: readonly number[]
): [number, (p: number) => void] {
  const [step, setStep] = useState(0);
  const shownRef = useRef(0);
  const desiredRef = useRef(0);
  const enteredAtRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const reducedRef = useRef(false);

  useEffect(() => {
    reducedRef.current = window.matchMedia(
      "(prefers-reduced-motion: reduce)"
    ).matches;
    return () => {
      if (timerRef.current !== undefined) clearTimeout(timerRef.current);
    };
  }, []);

  const advance = useCallback(
    function tick() {
      timerRef.current = undefined;
      const cur = shownRef.current;
      const want = desiredRef.current;
      if (want <= cur) return;
      const next = cur + 1;
      shownRef.current = next;
      enteredAtRef.current = performance.now();
      setStep(next);
      if (want > next) {
        const wait = dwellMs[next] ?? 260;
        timerRef.current = setTimeout(tick, wait);
      }
    },
    [dwellMs]
  );

  const onProgress = useCallback(
    (p: number) => {
      let desired = 0;
      for (const c of cuts) if (p >= c) desired++;
      desiredRef.current = desired;
      const cur = shownRef.current;

      // Backward scroll, scene exit/reset, or reduced motion: sync immediately.
      if (reducedRef.current || p <= 0.005 || p >= 0.985 || desired < cur) {
        if (timerRef.current !== undefined) {
          clearTimeout(timerRef.current);
          timerRef.current = undefined;
        }
        if (cur !== desired) {
          shownRef.current = desired;
          enteredAtRef.current = performance.now();
          setStep(desired);
        }
        return;
      }

      if (desired === cur) {
        if (timerRef.current !== undefined) {
          clearTimeout(timerRef.current);
          timerRef.current = undefined;
        }
        return;
      }

      // Forward transition: wait out any remaining dwell on the active step.
      if (timerRef.current !== undefined) return;
      const minDwell = dwellMs[cur] ?? 260;
      const elapsed = performance.now() - enteredAtRef.current;
      const remaining = minDwell - elapsed;
      if (remaining <= 8) {
        advance();
      } else {
        timerRef.current = setTimeout(advance, remaining);
      }
    },
    [cuts, dwellMs, advance]
  );

  return [step, onProgress];
}

interface SpriteProps {
  src: string;
  /** Size of one frame in source pixels. */
  frameW: number;
  frameH: number;
  /** Full sheet size in source pixels. */
  sheetW: number;
  sheetH: number;
  /** Number of frames to play, starting at `startFrame` on `row`. */
  frames: number;
  row?: number;
  startFrame?: number;
  fps?: number;
  /** Integer upscale factor (pixel art stays crisp). */
  scale?: number;
  /** Play once and hold the last frame instead of looping. */
  once?: boolean;
  flip?: boolean;
  className?: string;
  style?: CSSProperties;
}

/** Animated pixel-art sprite from a horizontal strip / grid sheet. */
export function Sprite({
  src,
  frameW,
  frameH,
  sheetW,
  sheetH,
  frames,
  row = 0,
  startFrame = 0,
  fps = 8,
  scale = 2,
  once = false,
  flip = false,
  className = "",
  style,
}: SpriteProps) {
  const fromX = -startFrame * frameW * scale;
  // Looping: step past the last frame and wrap. Once: land on the last frame and hold it.
  const toX = -(startFrame + frames - (once ? 1 : 0)) * frameW * scale;
  return (
    <div
      aria-hidden="true"
      className={`sprite ${className}`}
      style={
        {
          width: frameW * scale,
          height: frameH * scale,
          backgroundImage: `url('${src}')`,
          backgroundSize: `${sheetW * scale}px ${sheetH * scale}px`,
          backgroundPositionY: -row * frameH * scale,
          "--sprite-from": `${fromX}px`,
          "--sprite-to": `${toX}px`,
          animationDuration: `${frames / fps}s`,
          animationTimingFunction: once
            ? `steps(${frames}, jump-none)`
            : `steps(${frames})`,
          animationIterationCount: once ? 1 : "infinite",
          animationFillMode: once ? "forwards" : undefined,
          transform: flip ? "scaleX(-1)" : undefined,
          ...style,
        } as CSSProperties
      }
    />
  );
}

/** Pick the current-language entry from a `{ en, id }` copy object. */
export function useCopy<T>(copy: Record<Lang, T>): T {
  const { lang } = useLanguage();
  return copy[lang];
}
