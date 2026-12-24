"use client";

/**
 * WebinarJam-style student YouTube player.
 *
 * - YouTube IFrame API on youtube-nocookie with controls=0, rel=0,
 *   disablekb=1, iv_load_policy=3, playsinline=1, fs=0, origin set to the
 *   hosting origin (https://digitalskillx.com in production).
 * - The video id is fetched from the authenticated, enrolment-checked
 *   /api/student/lessons/[lessonId]/video endpoint only when the student
 *   presses play (lazy load). It never appears in page HTML.
 * - A transparent click layer sits over the iframe: tap toggles play/pause,
 *   double-tap left/right seeks -/+10s. Right-click, long-press, selection
 *   and drag are blocked on the whole player.
 * - Our own cover, pause screen, end screen (0.5s before the end, next
 *   lesson 5s countdown with Watch again / Cancel), and auto-hiding
 *   controls. The video is never cropped: 16:9 full width, letterboxed by
 *   YouTube itself in fullscreen.
 * - Resume position saves to the server every 10s (cross-device) and the
 *   lesson is marked complete at 90% watched.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  Captions,
  CheckCircle2,
  Loader2,
  Maximize,
  Minimize,
  Pause,
  Play,
  RotateCcw,
  SkipForward,
  Volume2,
  VolumeX,
} from "lucide-react";
import { cn } from "@/lib/utils";
import {
  CONTROLS_HIDE_AFTER_MS,
  NEXT_LESSON_COUNTDOWN_SECONDS,
  PLAYER_SPEEDS,
  RESUME_SAVE_INTERVAL_MS,
  YOUTUBE_IFRAME_API_SRC,
  YOUTUBE_NOCOOKIE_HOST,
  doubleTapAction,
  formatPlayerTime,
  isCompleteAt,
  isIPhoneLike,
  resumeStartSeconds,
  seekTarget,
  shouldShowEndScreen,
  youtubePlayerVars,
} from "@/lib/youtube-player";

/* Minimal IFrame API surface (no @types/youtube dependency). */
type YtPlayer = {
  playVideo: () => void;
  pauseVideo: () => void;
  seekTo: (seconds: number, allowSeekAhead: boolean) => void;
  getCurrentTime: () => number;
  getDuration: () => number;
  getVideoLoadedFraction: () => number;
  getPlayerState: () => number;
  setVolume: (volume: number) => void;
  getVolume: () => number;
  mute: () => void;
  unMute: () => void;
  isMuted: () => boolean;
  setPlaybackRate: (rate: number) => void;
  getIframe: () => HTMLIFrameElement;
  loadModule: (module: string) => void;
  unloadModule: (module: string) => void;
  getOptions?: () => string[];
  getOption?: (module: string, option: string) => unknown;
  setOption?: (module: string, option: string, value: unknown) => void;
  destroy: () => void;
};

type YtNamespace = {
  Player: new (
    element: HTMLElement,
    options: Record<string, unknown>,
  ) => YtPlayer;
  PlayerState: { ENDED: number; PLAYING: number; PAUSED: number; BUFFERING: number };
};

declare global {
  interface Window {
    YT?: YtNamespace;
    onYouTubeIframeAPIReady?: () => void;
  }
}

let iframeApiPromise: Promise<YtNamespace> | null = null;
function loadIframeApi(): Promise<YtNamespace> {
  if (typeof window === "undefined") return Promise.reject(new Error("no window"));
  if (window.YT?.Player) return Promise.resolve(window.YT);
  if (iframeApiPromise) return iframeApiPromise;
  iframeApiPromise = new Promise<YtNamespace>((resolve, reject) => {
    const previous = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      previous?.();
      if (window.YT?.Player) resolve(window.YT);
      else reject(new Error("YouTube player failed to load."));
    };
    const script = document.createElement("script");
    script.src = YOUTUBE_IFRAME_API_SRC;
    script.async = true;
    script.onerror = () => {
      iframeApiPromise = null;
      reject(new Error("YouTube player failed to load."));
    };
    document.head.appendChild(script);
  });
  return iframeApiPromise;
}

type VideoPayload = {
  videoId: string;
  title: string;
  durationSeconds: number | null;
  resumeSeconds: number;
  completed: boolean;
  nextLesson: { id: string; title: string } | null;
};

type Phase = "cover" | "loading" | "playing" | "paused" | "ended";

const PREFS_KEY = "dsx-player-prefs";

export function YoutubeLessonPlayer({
  lessonId,
  title,
  studentEmail,
  durationSeconds,
  nextLessonId,
  nextLessonTitle,
  seekSeconds = 0,
  autoplay = false,
}: {
  lessonId: string;
  title: string;
  studentEmail: string;
  durationSeconds?: number | null;
  nextLessonId?: string | null;
  nextLessonTitle?: string | null;
  seekSeconds?: number;
  autoplay?: boolean;
}) {
  const router = useRouter();
  const wrapperRef = useRef<HTMLDivElement>(null);
  const mountRef = useRef<HTMLDivElement>(null);
  const playerRef = useRef<YtPlayer | null>(null);
  const payloadRef = useRef<VideoPayload | null>(null);
  const phaseRef = useRef<Phase>("cover");
  const startedRef = useRef(false);
  const endScreenShownRef = useRef(false);
  const endCancelledRef = useRef(false);
  const completedRef = useRef(false);
  const lastSaveRef = useRef(0);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastTapRef = useRef<{ at: number; xRatio: number } | null>(null);
  const scrubbingRef = useRef(false);
  const captionsOnRef = useRef(false);

  const [phase, setPhaseState] = useState<Phase>("cover");
  const [error, setError] = useState<string | null>(null);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [current, setCurrent] = useState(0);
  const [duration, setDuration] = useState(durationSeconds ?? 0);
  const [buffered, setBuffered] = useState(0);
  const [volume, setVolume] = useState(100);
  const [muted, setMuted] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [captionsAvailable, setCaptionsAvailable] = useState(false);
  const [captionsOn, setCaptionsOn] = useState(false);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [nextLesson, setNextLesson] = useState<{ id: string; title: string } | null>(
    nextLessonId ? { id: nextLessonId, title: nextLessonTitle ?? "Next lesson" } : null,
  );
  const [completed, setCompleted] = useState(false);
  const [seekFlash, setSeekFlash] = useState<{ dir: "back" | "forward"; key: number } | null>(
    null,
  );
  const [thumbOk, setThumbOk] = useState(true);
  const [fillScreen, setFillScreen] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const setPhase = useCallback((next: Phase) => {
    phaseRef.current = next;
    setPhaseState(next);
  }, []);

  /* ---------- preferences (volume / speed) ---------- */
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(PREFS_KEY);
      if (!raw) return;
      const prefs = JSON.parse(raw) as { volume?: number; muted?: boolean; speed?: number };
      if (typeof prefs.volume === "number") setVolume(Math.min(100, Math.max(0, prefs.volume)));
      if (typeof prefs.muted === "boolean") setMuted(prefs.muted);
      if (typeof prefs.speed === "number" && (PLAYER_SPEEDS as readonly number[]).includes(prefs.speed)) {
        setSpeed(prefs.speed);
      }
    } catch {
      // preferences are best-effort
    }
  }, []);

  const savePrefs = useCallback((next: { volume: number; muted: boolean; speed: number }) => {
    try {
      window.localStorage.setItem(PREFS_KEY, JSON.stringify(next));
    } catch {
      // ignore
    }
  }, []);

  /* ---------- progress saving ---------- */
  const saveProgress = useCallback(
    (ended = false) => {
      const player = playerRef.current;
      if (!player || !payloadRef.current) return;
      const now = Date.now();
      if (!ended && now - lastSaveRef.current < 2_000) return;
      lastSaveRef.current = now;
      let position = 0;
      let total = 0;
      try {
        position = player.getCurrentTime() || 0;
        total = player.getDuration() || durationSeconds || 0;
      } catch {
        return;
      }
      if (!ended && position <= 0) return;
      void fetch(`/api/student/lessons/${lessonId}/progress`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        keepalive: true,
        body: JSON.stringify({ positionSeconds: position, durationSeconds: total, ended }),
      }).catch(() => undefined);
      if (!completedRef.current && (ended || isCompleteAt(position, total))) {
        completedRef.current = true;
        setCompleted(true);
        // Refresh the outline tick / completed state around the player.
        router.refresh();
      }
    },
    [durationSeconds, lessonId, router],
  );

  /* ---------- controls visibility ---------- */
  const pokeControls = useCallback(() => {
    setControlsVisible(true);
    if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
    hideTimerRef.current = setTimeout(() => {
      if (phaseRef.current === "playing") setControlsVisible(false);
    }, CONTROLS_HIDE_AFTER_MS);
  }, []);

  /* ---------- end screen ---------- */
  const showEndScreen = useCallback(() => {
    if (endScreenShownRef.current || endCancelledRef.current) return;
    endScreenShownRef.current = true;
    try {
      playerRef.current?.pauseVideo();
    } catch {
      // ignore
    }
    saveProgress(true);
    setPhase("ended");
    setControlsVisible(true);
    if (payloadRef.current?.nextLesson || nextLessonId) {
      setCountdown(NEXT_LESSON_COUNTDOWN_SECONDS);
    }
  }, [nextLessonId, saveProgress, setPhase]);

  useEffect(() => {
    if (countdown === null) return;
    if (countdown <= 0) {
      const next = payloadRef.current?.nextLesson ??
        (nextLessonId ? { id: nextLessonId, title: nextLessonTitle ?? "" } : null);
      if (next) router.push(`/lessons/${next.id}?autoplay=1`);
      return;
    }
    const timer = setTimeout(() => setCountdown((value) => (value === null ? null : value - 1)), 1000);
    return () => clearTimeout(timer);
  }, [countdown, nextLessonId, nextLessonTitle, router]);

  const watchAgain = useCallback(() => {
    setCountdown(null);
    endScreenShownRef.current = false;
    endCancelledRef.current = false;
    const player = playerRef.current;
    if (!player) return;
    player.seekTo(0, true);
    setCurrent(0);
    player.playVideo();
  }, []);

  const cancelEndScreen = useCallback(() => {
    setCountdown(null);
    endCancelledRef.current = true;
    setPhase("paused");
  }, [setPhase]);

  /* ---------- playback helpers ---------- */
  const togglePlay = useCallback(() => {
    const player = playerRef.current;
    if (!player) return;
    if (phaseRef.current === "playing") {
      player.pauseVideo();
    } else if (phaseRef.current === "ended") {
      watchAgain();
    } else {
      endCancelledRef.current = false;
      player.playVideo();
    }
    pokeControls();
  }, [pokeControls, watchAgain]);

  const seekBy = useCallback(
    (delta: number) => {
      const player = playerRef.current;
      if (!player) return;
      const total = player.getDuration() || duration;
      const target = seekTarget(player.getCurrentTime() || 0, delta, total);
      player.seekTo(target, true);
      setCurrent(target);
      if (total > 0 && total - target > 1) {
        endScreenShownRef.current = false;
        endCancelledRef.current = false;
        if (phaseRef.current === "ended") {
          setCountdown(null);
          setPhase("paused");
        }
      }
      setSeekFlash({ dir: delta < 0 ? "back" : "forward", key: Date.now() });
      pokeControls();
    },
    [duration, pokeControls, setPhase],
  );

  const seekToRatio = useCallback(
    (ratio: number) => {
      const player = playerRef.current;
      if (!player) return;
      const total = player.getDuration() || duration;
      if (!total) return;
      const target = Math.min(total, Math.max(0, ratio * total));
      player.seekTo(target, true);
      setCurrent(target);
      if (total - target > 1) {
        endScreenShownRef.current = false;
        endCancelledRef.current = false;
        if (phaseRef.current === "ended") {
          setCountdown(null);
          setPhase("paused");
        }
      }
      pokeControls();
    },
    [duration, pokeControls, setPhase],
  );

  /* ---------- start (lazy: fetch id + load API only on play) ---------- */
  const start = useCallback(async () => {
    if (startedRef.current) {
      togglePlay();
      return;
    }
    startedRef.current = true;
    setError(null);
    setPhase("loading");
    try {
      const response = await fetch(`/api/student/lessons/${lessonId}/video`, {
        credentials: "same-origin",
        cache: "no-store",
      });
      const payload = (await response.json().catch(() => null)) as
        | (VideoPayload & { error?: string })
        | null;
      if (!response.ok || !payload?.videoId) {
        throw new Error(payload?.error ?? "This lesson video could not be loaded.");
      }
      payloadRef.current = payload;
      if (payload.nextLesson) setNextLesson(payload.nextLesson);
      if (payload.completed) {
        completedRef.current = true;
        setCompleted(true);
      }
      if (payload.durationSeconds) setDuration(payload.durationSeconds);

      const YT = await loadIframeApi();
      const mount = mountRef.current;
      if (!mount) throw new Error("Player could not start.");

      const startAt = resumeStartSeconds({
        resumeSeconds: payload.resumeSeconds,
        durationSeconds: payload.durationSeconds,
        explicitSeekSeconds: seekSeconds,
      });
      setCurrent(startAt);

      const player = new YT.Player(mount, {
        host: YOUTUBE_NOCOOKIE_HOST,
        width: "100%",
        height: "100%",
        videoId: payload.videoId,
        playerVars: {
          ...youtubePlayerVars(window.location.origin),
          ...(startAt > 0 ? { start: startAt } : {}),
        },
        events: {
          onReady: (event: { target: YtPlayer }) => {
            const ready = event.target;
            try {
              const iframe = ready.getIframe();
              iframe.title = title;
              iframe.setAttribute(
                "allow",
                "accelerometer; autoplay; encrypted-media; gyroscope; picture-in-picture",
              );
              iframe.setAttribute("referrerpolicy", "strict-origin-when-cross-origin");
              iframe.style.width = "100%";
              iframe.style.height = "100%";
              iframe.style.display = "block";
            } catch {
              // iframe styling is cosmetic
            }
            const total = ready.getDuration();
            if (total > 0) setDuration(total);
            ready.setVolume(volume);
            if (muted) ready.mute();
            ready.setPlaybackRate(speed);
            try {
              // Load once to detect caption tracks; onApiChange unloads
              // it again unless the student turned captions on.
              ready.loadModule("captions");
            } catch {
              // no captions module on this video
            }
            ready.playVideo();
            // If autoplay is blocked (common on iPhone after the async
            // fetch), land on the pause screen so one tap resumes.
            window.setTimeout(() => {
              if (phaseRef.current === "loading") setPhase("paused");
            }, 1500);
            pokeControls();
          },
          onStateChange: (event: { data: number }) => {
            if (event.data === YT.PlayerState.PLAYING) {
              endCancelledRef.current = false;
              setPhase("playing");
              pokeControls();
            } else if (event.data === YT.PlayerState.PAUSED) {
              if (phaseRef.current !== "ended") {
                setPhase("paused");
                setControlsVisible(true);
                saveProgress();
              }
            } else if (event.data === YT.PlayerState.ENDED) {
              showEndScreen();
            }
          },
          onApiChange: () => {
            try {
              const options = playerRef.current?.getOptions?.() ?? [];
              const tracklist = playerRef.current?.getOption?.("captions", "tracklist");
              const hasTracks = Array.isArray(tracklist) && tracklist.length > 0;
              if (options.includes("captions") || hasTracks) setCaptionsAvailable(true);
              if (!captionsOnRef.current) playerRef.current?.unloadModule("captions");
            } catch {
              // captions detection is best-effort
            }
          },
          onError: () => {
            setError("This video could not be played. Please try again.");
            setPhase("paused");
          },
        },
      });
      playerRef.current = player;
    } catch (err) {
      startedRef.current = false;
      setPhase("cover");
      setError(err instanceof Error ? err.message : "This lesson video could not be loaded.");
    }
  }, [lessonId, muted, pokeControls, saveProgress, seekSeconds, setPhase, showEndScreen, speed, title, togglePlay, volume]);

  useEffect(() => {
    if (autoplay) void start();
    // Only on mount: auto-next lands here with ?autoplay=1.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ---------- tick: time, buffered, end-screen lead, 10s saves ---------- */
  useEffect(() => {
    if (phase === "cover" || phase === "loading") return;
    const tick = setInterval(() => {
      const player = playerRef.current;
      if (!player) return;
      try {
        const total = player.getDuration() || 0;
        const now = player.getCurrentTime() || 0;
        if (total > 0) setDuration(total);
        if (!scrubbingRef.current) setCurrent(now);
        setBuffered((player.getVideoLoadedFraction() || 0) * total);
        if (phaseRef.current === "playing" && shouldShowEndScreen(now, total)) {
          showEndScreen();
        }
      } catch {
        // player may be mid-teardown
      }
    }, 250);
    const saver = setInterval(() => {
      if (phaseRef.current === "playing") saveProgress();
    }, RESUME_SAVE_INTERVAL_MS);
    return () => {
      clearInterval(tick);
      clearInterval(saver);
    };
  }, [phase, saveProgress, showEndScreen]);

  /* Save on hide / leave so resume is exact on the next device. */
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === "hidden") saveProgress();
    };
    const onPageHide = () => saveProgress();
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", onPageHide);
      saveProgress();
      try {
        playerRef.current?.destroy();
      } catch {
        // ignore
      }
      playerRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ---------- fullscreen / iPhone fill-screen ---------- */
  const toggleFullscreen = useCallback(async () => {
    const wrapper = wrapperRef.current;
    if (!wrapper) return;
    const iphone = isIPhoneLike(navigator.userAgent, navigator.maxTouchPoints);
    if (iphone || typeof wrapper.requestFullscreen !== "function") {
      setFillScreen((value) => {
        const next = !value;
        if (next) {
          const orientation = screen.orientation as ScreenOrientation & {
            lock?: (orientation: string) => Promise<void>;
          };
          orientation.lock?.("landscape").catch(() => undefined);
        } else {
          try {
            screen.orientation.unlock();
          } catch {
            // ignore
          }
        }
        return next;
      });
      pokeControls();
      return;
    }
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await wrapper.requestFullscreen();
    } catch {
      setFillScreen((value) => !value);
    }
    pokeControls();
  }, [pokeControls]);

  useEffect(() => {
    const onChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  useEffect(() => {
    if (!fillScreen) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, [fillScreen]);

  /* ---------- keyboard: space, arrows, F, M ---------- */
  useEffect(() => {
    if (phase === "cover") return;
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      const key = event.key.toLowerCase();
      if (event.key === " " || key === "k") {
        if (target?.closest("button, a")) return; // let the focused control work
        event.preventDefault();
        togglePlay();
      } else if (event.key === "ArrowLeft") {
        event.preventDefault();
        seekBy(-10);
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        seekBy(10);
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        const next = Math.min(100, volume + 10);
        setVolume(next);
        setMuted(false);
        playerRef.current?.unMute();
        playerRef.current?.setVolume(next);
        savePrefs({ volume: next, muted: false, speed });
        pokeControls();
      } else if (event.key === "ArrowDown") {
        event.preventDefault();
        const next = Math.max(0, volume - 10);
        setVolume(next);
        playerRef.current?.setVolume(next);
        savePrefs({ volume: next, muted, speed });
        pokeControls();
      } else if (key === "f") {
        event.preventDefault();
        void toggleFullscreen();
      } else if (key === "m") {
        event.preventDefault();
        const nextMuted = !muted;
        setMuted(nextMuted);
        if (nextMuted) playerRef.current?.mute();
        else playerRef.current?.unMute();
        savePrefs({ volume, muted: nextMuted, speed });
        pokeControls();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [muted, phase, pokeControls, savePrefs, seekBy, speed, toggleFullscreen, togglePlay, volume]);

  /* ---------- tap / double-tap on the transparent layer ---------- */
  const onLayerTap = (event: React.PointerEvent<HTMLDivElement>) => {
    pokeControls();
    const rect = event.currentTarget.getBoundingClientRect();
    const xRatio = rect.width > 0 ? (event.clientX - rect.left) / rect.width : 0.5;
    const now = Date.now();
    const last = lastTapRef.current;
    if (last && now - last.at < 300) {
      lastTapRef.current = null;
      if (tapTimerRef.current) clearTimeout(tapTimerRef.current);
      const action = doubleTapAction(xRatio);
      if (action === "back") seekBy(-10);
      else if (action === "forward") seekBy(10);
      else togglePlay();
      return;
    }
    lastTapRef.current = { at: now, xRatio };
    if (tapTimerRef.current) clearTimeout(tapTimerRef.current);
    tapTimerRef.current = setTimeout(() => {
      lastTapRef.current = null;
      togglePlay();
    }, 280);
  };

  useEffect(() => {
    if (!seekFlash) return;
    const timer = setTimeout(() => setSeekFlash(null), 650);
    return () => clearTimeout(timer);
  }, [seekFlash]);

  const playedPct = duration > 0 ? Math.min(100, (current / duration) * 100) : 0;
  const bufferedPct = duration > 0 ? Math.min(100, (buffered / duration) * 100) : 0;
  const showControls = controlsVisible || phase !== "playing";
  const expanded = fillScreen || isFullscreen;

  return (
    <div
      ref={wrapperRef}
      data-testid="youtube-lesson-player"
      className={cn(
        "group/player relative w-full select-none overflow-hidden bg-black text-white outline-none",
        "[-webkit-touch-callout:none] [-webkit-user-select:none] [touch-action:manipulation]",
        fillScreen
          ? "fixed inset-0 z-[100] flex h-full items-center justify-center"
          : "aspect-video",
        isFullscreen && "flex h-full items-center justify-center",
        phase === "playing" && !controlsVisible && "cursor-none",
      )}
      onContextMenu={(event) => event.preventDefault()}
      onDragStart={(event) => event.preventDefault()}
      onMouseMove={pokeControls}
      onTouchStart={pokeControls}
    >
      {/* Video surface: full width 16:9, never cropped or scaled. */}
      <div
        className={cn(
          "absolute inset-0",
          expanded && "flex items-center justify-center",
        )}
      >
        <div
          ref={mountRef}
          className={cn(
            "h-full w-full [&_iframe]:block [&_iframe]:h-full [&_iframe]:w-full",
            expanded && "aspect-video max-h-full max-w-full",
          )}
          style={expanded ? { width: "min(100%, calc(100vh * 16 / 9))" } : undefined}
        />
      </div>

      {/* Transparent click layer over the iframe. */}
      {phase === "playing" || phase === "paused" ? (
        <div
          aria-hidden
          className="absolute inset-0 z-20"
          onPointerUp={onLayerTap}
        />
      ) : null}

      {/* Seek flash */}
      {seekFlash ? (
        <div
          key={seekFlash.key}
          className={cn(
            "pointer-events-none absolute top-1/2 z-30 -translate-y-1/2 bg-black/55 px-3 py-2 text-sm font-bold",
            seekFlash.dir === "back" ? "left-[12%]" : "right-[12%]",
          )}
          onAnimationEnd={() => setSeekFlash(null)}
        >
          {seekFlash.dir === "back" ? "-10s" : "+10s"}
        </div>
      ) : null}

      {/* Student watermark */}
      <div className="pointer-events-none absolute right-3 top-3 z-30 bg-black/45 px-2 py-0.5 text-[10px] text-white/70">
        {studentEmail}
      </div>
      {completed && phase !== "cover" ? (
        <div className="pointer-events-none absolute left-3 top-3 z-30 inline-flex items-center gap-1 bg-black/55 px-2 py-0.5 text-[11px] font-semibold text-green-300">
          <CheckCircle2 className="h-3.5 w-3.5" /> Completed
        </div>
      ) : null}

      {/* Cover */}
      {phase === "cover" || phase === "loading" ? (
        <button
          type="button"
          onClick={() => void start()}
          disabled={phase === "loading"}
          aria-label={`Play lesson: ${title}`}
          className="absolute inset-0 z-30 block h-full w-full text-left"
        >
          {thumbOk ? (
            // Proxied thumbnail: the URL carries only the lesson id.
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={`/api/student/lessons/${lessonId}/thumbnail`}
              alt=""
              draggable={false}
              onError={() => setThumbOk(false)}
              className="absolute inset-0 h-full w-full object-cover"
            />
          ) : (
            <span className="absolute inset-0 bg-gradient-to-br from-neutral-800 to-neutral-950" />
          )}
          <span className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/25 to-black/10" />
          <span className="absolute inset-x-0 bottom-0 flex items-end gap-4 p-4 sm:p-6">
            <span className="flex h-16 w-16 shrink-0 items-center justify-center rounded-full bg-brand text-white shadow-lg transition group-hover/player:scale-105 sm:h-20 sm:w-20">
              {phase === "loading" ? (
                <Loader2 className="h-8 w-8 animate-spin" />
              ) : (
                <Play className="ml-1 h-8 w-8 fill-current" />
              )}
            </span>
            <span className="min-w-0 pb-1">
              <span className="block truncate font-display text-lg font-bold leading-tight sm:text-2xl">
                {title}
              </span>
              <span className="mt-1 block text-sm text-white/75">
                {phase === "loading"
                  ? "Loading your lesson…"
                  : error
                    ? error
                    : duration > 0
                      ? `Watch now · ${formatPlayerTime(duration)}`
                      : "Watch now"}
              </span>
            </span>
          </span>
        </button>
      ) : null}

      {/* Pause screen */}
      {phase === "paused" ? (
        <div className="pointer-events-none absolute inset-0 z-30 flex flex-col items-center justify-center bg-gradient-to-t from-black/80 via-black/35 to-black/20 px-6 text-center">
          <button
            type="button"
            onClick={togglePlay}
            aria-label="Resume lesson"
            className="pointer-events-auto flex h-16 w-16 items-center justify-center rounded-full bg-brand text-white shadow-lg transition hover:scale-105 sm:h-20 sm:w-20"
          >
            <Play className="ml-1 h-8 w-8 fill-current" />
          </button>
          <p className="mt-4 max-w-xl truncate font-display text-base font-bold sm:text-xl">
            {title}
          </p>
          <p className="mt-1 text-sm text-white/75">
            Paused at {formatPlayerTime(current)}
            {duration > 0 ? ` of ${formatPlayerTime(duration)}` : ""}
          </p>
          {error ? <p className="mt-2 text-sm text-red-300">{error}</p> : null}
        </div>
      ) : null}

      {/* End screen */}
      {phase === "ended" ? (
        <div className="absolute inset-0 z-30 flex flex-col items-center justify-center bg-black/85 px-6 text-center">
          {nextLesson ? (
            <>
              <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-white/60">
                Next lesson
              </p>
              <p className="mt-2 max-w-xl font-display text-lg font-bold leading-tight sm:text-2xl">
                {nextLesson.title}
              </p>
              {countdown !== null ? (
                <p className="mt-3 text-sm text-white/75" aria-live="polite">
                  Starting in {countdown}…
                </p>
              ) : null}
              <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
                <button
                  type="button"
                  onClick={() =>
                    router.push(`/lessons/${nextLesson.id}?autoplay=1`)
                  }
                  className="inline-flex h-11 items-center gap-2 bg-brand px-5 text-sm font-bold text-white hover:bg-brand-700"
                >
                  <SkipForward className="h-4 w-4" /> Next lesson
                </button>
                <button
                  type="button"
                  onClick={watchAgain}
                  className="inline-flex h-11 items-center gap-2 border border-white/35 px-5 text-sm font-semibold text-white hover:bg-white/10"
                >
                  <RotateCcw className="h-4 w-4" /> Watch again
                </button>
                <button
                  type="button"
                  onClick={cancelEndScreen}
                  className="inline-flex h-11 items-center px-4 text-sm font-semibold text-white/80 hover:text-white"
                >
                  Cancel
                </button>
              </div>
            </>
          ) : (
            <>
              <CheckCircle2 className="h-10 w-10 text-green-400" />
              <p className="mt-3 font-display text-lg font-bold sm:text-2xl">
                Lesson complete
              </p>
              <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
                <button
                  type="button"
                  onClick={watchAgain}
                  className="inline-flex h-11 items-center gap-2 bg-brand px-5 text-sm font-bold text-white hover:bg-brand-700"
                >
                  <RotateCcw className="h-4 w-4" /> Watch again
                </button>
                <button
                  type="button"
                  onClick={cancelEndScreen}
                  className="inline-flex h-11 items-center px-4 text-sm font-semibold text-white/80 hover:text-white"
                >
                  Cancel
                </button>
              </div>
            </>
          )}
        </div>
      ) : null}

      {/* Rotate hint for iPhone fill-screen in portrait */}
      {fillScreen ? (
        <p className="pointer-events-none absolute inset-x-0 top-3 z-40 text-center text-xs font-semibold text-white/80 portrait:block landscape:hidden">
          Rotate your phone for full screen
        </p>
      ) : null}

      {/* Custom controls */}
      {phase !== "cover" && phase !== "loading" ? (
        <div
          className={cn(
            "absolute inset-x-0 bottom-0 z-40 bg-gradient-to-t from-black/85 via-black/45 to-transparent px-3 pb-2 pt-10 transition-opacity duration-300 sm:px-4",
            showControls ? "opacity-100" : "pointer-events-none opacity-0",
          )}
          onPointerUp={(event) => event.stopPropagation()}
        >
          {/* Progress with buffered */}
          <div
            role="slider"
            aria-label="Seek"
            aria-valuemin={0}
            aria-valuemax={Math.round(duration)}
            aria-valuenow={Math.round(current)}
            aria-valuetext={`${formatPlayerTime(current)} of ${formatPlayerTime(duration)}`}
            tabIndex={0}
            className="group/bar relative h-5 cursor-pointer touch-none"
            onPointerDown={(event) => {
              scrubbingRef.current = true;
              event.currentTarget.setPointerCapture(event.pointerId);
              const rect = event.currentTarget.getBoundingClientRect();
              setCurrent(
                Math.min(duration, Math.max(0, ((event.clientX - rect.left) / rect.width) * duration)),
              );
            }}
            onPointerMove={(event) => {
              if (!scrubbingRef.current) return;
              const rect = event.currentTarget.getBoundingClientRect();
              setCurrent(
                Math.min(duration, Math.max(0, ((event.clientX - rect.left) / rect.width) * duration)),
              );
            }}
            onPointerUp={(event) => {
              if (!scrubbingRef.current) return;
              scrubbingRef.current = false;
              const rect = event.currentTarget.getBoundingClientRect();
              seekToRatio((event.clientX - rect.left) / rect.width);
              saveProgress();
            }}
            onKeyDown={(event) => {
              if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
                event.stopPropagation();
                seekBy(event.key === "ArrowLeft" ? -10 : 10);
              }
            }}
          >
            <div className="absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 bg-white/25">
              <div className="absolute inset-y-0 left-0 bg-white/45" style={{ width: `${bufferedPct}%` }} />
              <div className="absolute inset-y-0 left-0 bg-brand" style={{ width: `${playedPct}%` }} />
            </div>
            <div
              className="absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-brand shadow"
              style={{ left: `${playedPct}%` }}
            />
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2">
            <button
              type="button"
              onClick={togglePlay}
              aria-label={phase === "playing" ? "Pause" : "Play"}
              className="flex h-10 w-10 shrink-0 items-center justify-center text-white hover:bg-white/10"
            >
              {phase === "playing" ? (
                <Pause className="h-5 w-5 fill-current" />
              ) : (
                <Play className="ml-0.5 h-5 w-5 fill-current" />
              )}
            </button>

            <span className="shrink-0 text-xs tabular-nums text-white/85">
              {formatPlayerTime(current)} / {formatPlayerTime(duration)}
            </span>

            <div className="ml-1 flex shrink-0 items-center gap-1">
              <button
                type="button"
                aria-label={muted || volume === 0 ? "Unmute" : "Mute"}
                onClick={() => {
                  const nextMuted = !(muted || volume === 0);
                  setMuted(nextMuted);
                  if (nextMuted) playerRef.current?.mute();
                  else {
                    playerRef.current?.unMute();
                    if (volume === 0) {
                      setVolume(50);
                      playerRef.current?.setVolume(50);
                    }
                  }
                  savePrefs({ volume: volume === 0 && !nextMuted ? 50 : volume, muted: nextMuted, speed });
                  pokeControls();
                }}
                className="flex h-10 w-9 items-center justify-center text-white hover:bg-white/10"
              >
                {muted || volume === 0 ? <VolumeX className="h-5 w-5" /> : <Volume2 className="h-5 w-5" />}
              </button>
              <input
                type="range"
                min={0}
                max={100}
                value={muted ? 0 : volume}
                aria-label="Volume"
                className="hidden w-16 accent-white sm:block"
                onChange={(event) => {
                  const next = Number(event.target.value);
                  setVolume(next);
                  setMuted(next === 0);
                  playerRef.current?.setVolume(next);
                  if (next > 0) playerRef.current?.unMute();
                  savePrefs({ volume: next, muted: next === 0, speed });
                  pokeControls();
                }}
              />
            </div>

            <div className="flex-1" />

            {captionsAvailable ? (
              <button
                type="button"
                aria-label={captionsOn ? "Turn captions off" : "Turn captions on"}
                aria-pressed={captionsOn}
                onClick={() => {
                  const player = playerRef.current;
                  if (!player) return;
                  if (captionsOn) {
                    player.unloadModule("captions");
                    captionsOnRef.current = false;
                    setCaptionsOn(false);
                  } else {
                    player.loadModule("captions");
                    try {
                      const tracklist = player.getOption?.("captions", "tracklist") as
                        | Array<Record<string, unknown>>
                        | undefined;
                      if (tracklist?.[0]) player.setOption?.("captions", "track", tracklist[0]);
                    } catch {
                      // default track is fine
                    }
                    captionsOnRef.current = true;
                    setCaptionsOn(true);
                  }
                  pokeControls();
                }}
                className={cn(
                  "flex h-10 w-10 shrink-0 items-center justify-center hover:bg-white/10",
                  captionsOn ? "bg-white/20 text-white" : "text-white",
                )}
              >
                <Captions className="h-5 w-5" />
              </button>
            ) : null}

            <label className="flex shrink-0 items-center gap-1 text-xs text-white/80">
              <span className="sr-only">Playback speed</span>
              <select
                value={speed}
                aria-label="Playback speed"
                className="h-10 cursor-pointer bg-transparent px-1 text-sm font-semibold text-white outline-none [&>option]:text-black"
                onChange={(event) => {
                  const next = Number(event.target.value);
                  setSpeed(next);
                  playerRef.current?.setPlaybackRate(next);
                  savePrefs({ volume, muted, speed: next });
                  pokeControls();
                }}
              >
                {PLAYER_SPEEDS.map((rate) => (
                  <option key={rate} value={rate}>
                    {rate}x
                  </option>
                ))}
              </select>
            </label>

            <button
              type="button"
              onClick={() => void toggleFullscreen()}
              aria-label={expanded ? "Exit full screen" : "Full screen"}
              className="flex h-10 w-10 shrink-0 items-center justify-center text-white hover:bg-white/10"
            >
              {expanded ? <Minimize className="h-5 w-5" /> : <Maximize className="h-5 w-5" />}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
