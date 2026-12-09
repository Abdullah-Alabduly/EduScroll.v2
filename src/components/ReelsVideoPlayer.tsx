import { type SyntheticEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Play } from 'lucide-react';
import {
  ANTI_FLASH_SETTLE_DELAY_MS,
  buildStablePlayerKey,
  buildYouTubeFallbackEmbedSrc,
  buildYouTubePlayerVars,
  checkAndLoopYouTubeBeforeEnd,
  detectHtml5VideoIsVertical,
  getOrientationLayoutClasses,
  handleYouTubePlayerStateChange,
  invokeYouTubePlaybackCommand,
  resolveEffectiveVideoOrientation,
  sendYouTubeIframeCommand,
  shouldShowAntiFlashCurtain,
  shouldShowCenteredPlayIcon,
} from '../lib/reels-video-player.js';
import {
  loadYouTubeIframeAPI,
  YT_PLAYER_STATE,
  type YTPlayerInstance,
} from '../lib/youtube-iframe-api.js';
import { sanitizeExternalVideoUrl } from '../services/videoProviders/types.js';
import type { CanonicalVideo } from '../shared/contracts.js';

const SAFE_YT_ID = /^[a-zA-Z0-9_-]{11}$/;

function hardenYouTubeIframe(iframe: HTMLIFrameElement | null, title: string): void {
  if (!iframe) return;
  iframe.style.pointerEvents = 'none';
  iframe.style.userSelect = 'none';
  iframe.style.width = '100%';
  iframe.style.height = '100%';
  iframe.style.border = '0';
  iframe.setAttribute('tabindex', '-1');
  iframe.setAttribute('aria-hidden', 'true');
  iframe.setAttribute('data-testid', 'active-reel-iframe');
  iframe.setAttribute('title', title);
}

export interface ReelsVideoPlayerProps {
  video: CanonicalVideo;
  index: number;
  isActive: boolean;
  muted: boolean;
  playLabel: string;
  pauseLabel: string;
  onDoubleTapLike?: () => void;
}

function buildStableFallbackProviderUrl(video: CanonicalVideo, initialMuted: boolean): string | null {
  const safe = sanitizeExternalVideoUrl(video.embedUrl);
  if (!safe) return null;
  try {
    const parsed = new URL(safe);
    if (video.provider === 'DAILYMOTION') {
      parsed.searchParams.set('autoplay', '1');
      parsed.searchParams.set('mute', initialMuted ? '1' : '0');
      parsed.searchParams.set('controls', 'false');
    } else if (video.provider === 'PEERTUBE') {
      parsed.searchParams.set('autoplay', '1');
      parsed.searchParams.set('muted', initialMuted ? '1' : '0');
      parsed.searchParams.set('loop', '1');
      parsed.searchParams.set('controls', '0');
      parsed.searchParams.set('title', '0');
      parsed.searchParams.set('warningTitle', '0');
      parsed.searchParams.set('peertubeLink', '0');
    }
    return parsed.toString();
  } catch {
    return safe;
  }
}

export function ReelsVideoPlayer({
  video,
  index,
  isActive,
  muted,
  playLabel,
  pauseLabel,
  onDoubleTapLike,
}: ReelsVideoPlayerProps) {
  const provider = video.provider ?? 'YOUTUBE';
  const safeYouTubeId =
    provider === 'YOUTUBE' && SAFE_YT_ID.test(video.externalVideoId)
      ? video.externalVideoId
      : null;
  const safeDirectVideoUrl =
    provider === 'WIKIMEDIA' || Boolean(video.directVideoUrl)
      ? sanitizeExternalVideoUrl(video.directVideoUrl)
      : null;

  // Compute fallback provider URL once per video (NEVER rebuild on pause/play or mute)
  const initialMutedRef = useRef(muted);
  const stableFallbackEmbedUrl = useMemo(() => {
    if (provider !== 'DAILYMOTION' && provider !== 'PEERTUBE') return null;
    return buildStableFallbackProviderUrl(video, initialMutedRef.current);
  }, [provider, video.id, video.embedUrl]);

  // Playback state: starts playing when slide becomes active
  const [isPlaying, setIsPlaying] = useState<boolean>(isActive);
  const [ytReady, setYtReady] = useState<boolean>(false);
  const [ytApiFailed, setYtApiFailed] = useState<boolean>(false);
  const [ytCurtainRevealed, setYtCurtainRevealed] = useState<boolean>(false);
  const [detectedHtml5Vertical, setDetectedHtml5Vertical] = useState<boolean | null>(null);

  // Persistent refs: player instances survive all pause/play/mute toggles cleanly
  const ytHostRef = useRef<HTMLDivElement | null>(null);
  const ytPlayerRef = useRef<YTPlayerInstance | null>(null);
  const ytReadyRef = useRef<boolean>(false);
  const ytCurtainRevealedRef = useRef<boolean>(false);
  const curtainTimerRef = useRef<number | null>(null);
  const ytFallbackIframeRef = useRef<HTMLIFrameElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  const desiredPlayingRef = useRef<boolean>(isActive);
  const desiredMutedRef = useRef<boolean>(muted);
  const tapTimerRef = useRef<number | null>(null);
  const lastTapRef = useRef<number>(0);

  const clearCurtainTimer = useCallback(() => {
    if (curtainTimerRef.current !== null) {
      window.clearTimeout(curtainTimerRef.current);
      curtainTimerRef.current = null;
    }
  }, []);

  const scheduleCurtainReveal = useCallback(
    (delayMs: number = ANTI_FLASH_SETTLE_DELAY_MS) => {
      if (ytCurtainRevealedRef.current || curtainTimerRef.current !== null) {
        return;
      }
      curtainTimerRef.current = window.setTimeout(() => {
        curtainTimerRef.current = null;
        ytCurtainRevealedRef.current = true;
        setYtCurtainRevealed(true);
      }, delayMs);
    },
    [],
  );

  // Reset HTML5 detected orientation when video changes
  useEffect(() => {
    setDetectedHtml5Vertical(null);
  }, [video.id]);

  // Sync desired playing state when slide active state changes
  useEffect(() => {
    desiredPlayingRef.current = isActive;
    setIsPlaying(isActive);

    if (provider === 'YOUTUBE') {
      if (ytReadyRef.current && ytPlayerRef.current) {
        invokeYouTubePlaybackCommand(ytPlayerRef.current, isActive);
      } else if (ytFallbackIframeRef.current) {
        sendYouTubeIframeCommand(
          ytFallbackIframeRef.current,
          isActive ? 'playVideo' : 'pauseVideo',
        );
      }
    } else if (videoRef.current) {
      if (isActive) {
        void videoRef.current.play().catch(() => {});
      } else {
        videoRef.current.pause();
      }
    }
  }, [isActive, provider]);

  // Sync mute state via direct API methods without ever remounting or changing src
  useEffect(() => {
    desiredMutedRef.current = muted;
    if (provider === 'YOUTUBE') {
      if (ytReadyRef.current && ytPlayerRef.current) {
        try {
          if (muted) ytPlayerRef.current.mute();
          else ytPlayerRef.current.unMute();
        } catch {
          // Ignore race during init
        }
      } else if (ytFallbackIframeRef.current) {
        sendYouTubeIframeCommand(ytFallbackIframeRef.current, muted ? 'mute' : 'unMute');
      }
    } else if (videoRef.current) {
      videoRef.current.muted = muted;
    }
  }, [muted, provider]);

  // Mount YouTube IFrame API Player stably ONCE per active videoId.
  // CRITICAL: `isPlaying` and `muted` are NOT in this dependency array!
  useEffect(() => {
    clearCurtainTimer();
    ytCurtainRevealedRef.current = false;
    setYtCurtainRevealed(false);

    if (!isActive || provider !== 'YOUTUBE' || !safeYouTubeId) {
      return;
    }

    let cancelled = false;
    setYtReady(false);
    setYtApiFailed(false);
    ytReadyRef.current = false;

    const mountPlayer = async () => {
      try {
        const YT = await loadYouTubeIframeAPI();
        if (cancelled) return;
        const hostEl = ytHostRef.current;
        if (!hostEl) return;

        // Create an imperative mount element so React never touches YT's replaced <iframe>
        const mountEl = document.createElement('div');
        mountEl.className = 'h-full w-full pointer-events-none select-none';
        hostEl.replaceChildren(mountEl);

        const origin =
          typeof window !== 'undefined' && window.location?.origin
            ? window.location.origin
            : undefined;

        const playerVars = buildYouTubePlayerVars(safeYouTubeId, {
          autoplay: desiredPlayingRef.current,
          muted: desiredMutedRef.current,
          origin,
        });

        const player = new YT.Player(mountEl, {
          videoId: safeYouTubeId,
          host: 'https://www.youtube-nocookie.com',
          width: '100%',
          height: '100%',
          playerVars,
          events: {
            onReady: (event) => {
              if (cancelled) return;
              const target = event.target;
              ytPlayerRef.current = target;
              ytReadyRef.current = true;
              setYtReady(true);

              // Harden iframe DOM node: permanent pointer-events: none + accessible testid
              hardenYouTubeIframe(target.getIframe?.() ?? null, video.title);

              try {
                if (desiredMutedRef.current) {
                  target.mute();
                } else {
                  target.unMute();
                }
                if (desiredPlayingRef.current) {
                  target.playVideo();
                } else {
                  target.pauseVideo();
                }
                if (target.getPlayerState?.() === YT_PLAYER_STATE.PLAYING) {
                  scheduleCurtainReveal(ANTI_FLASH_SETTLE_DELAY_MS);
                }
              } catch {
                // Ignore autoplay policy restrictions
              }
            },
            onStateChange: (event) => {
              if (cancelled) return;
              const next = handleYouTubePlayerStateChange(event.data, event.target);
              if (next) {
                desiredPlayingRef.current = next.isPlaying;
                setIsPlaying(next.isPlaying);
              }
              if (event.data === YT_PLAYER_STATE.PLAYING) {
                scheduleCurtainReveal(ANTI_FLASH_SETTLE_DELAY_MS);
              } else if (!ytCurtainRevealedRef.current) {
                clearCurtainTimer();
              }
            },
          },
        });

        ytPlayerRef.current = player;

        // Apply pointer-events: none immediately if YT created the iframe synchronously
        const immediateIframe =
          player.getIframe?.() ?? hostEl.querySelector<HTMLIFrameElement>('iframe');
        hardenYouTubeIframe(immediateIframe, video.title);
      } catch {
        if (!cancelled) {
          setYtApiFailed(true);
        }
      }
    };

    void mountPlayer();

    return () => {
      cancelled = true;
      clearCurtainTimer();
      ytCurtainRevealedRef.current = false;
      setYtCurtainRevealed(false);
      ytReadyRef.current = false;
      setYtReady(false);
      const instance = ytPlayerRef.current;
      ytPlayerRef.current = null;
      if (instance) {
        try {
          instance.destroy();
        } catch {
          // Ignore cleanup errors
        }
      }
      if (ytHostRef.current) {
        ytHostRef.current.replaceChildren();
      }
    };
  }, [isActive, provider, safeYouTubeId, clearCurtainTimer, scheduleCurtainReveal]);

  // Pre-end seamless loop guard: seeks back to 0 right before video ends so end-screen cards never appear
  useEffect(() => {
    if (!isActive || provider !== 'YOUTUBE' || !isPlaying || !ytReady || ytApiFailed) {
      return;
    }

    const intervalId = window.setInterval(() => {
      checkAndLoopYouTubeBeforeEnd(ytPlayerRef.current);
    }, 250);

    return () => {
      window.clearInterval(intervalId);
    };
  }, [isActive, provider, isPlaying, ytReady, ytApiFailed]);

  useEffect(() => {
    return () => {
      if (tapTimerRef.current !== null) {
        window.clearTimeout(tapTimerRef.current);
      }
      clearCurtainTimer();
    };
  }, [clearCurtainTimer]);

  // Direct imperative Play/Pause toggle using player API methods ONLY (no remount, no src rebuild)
  const togglePlayback = useCallback(() => {
    if (!isActive) return;
    const nextPlaying = !desiredPlayingRef.current;
    desiredPlayingRef.current = nextPlaying;
    setIsPlaying(nextPlaying);

    if (provider === 'YOUTUBE') {
      if (ytPlayerRef.current && ytReadyRef.current) {
        invokeYouTubePlaybackCommand(ytPlayerRef.current, nextPlaying);
      } else if (ytFallbackIframeRef.current) {
        sendYouTubeIframeCommand(
          ytFallbackIframeRef.current,
          nextPlaying ? 'playVideo' : 'pauseVideo',
        );
      }
      return;
    }

    if (videoRef.current) {
      if (nextPlaying) {
        void videoRef.current.play().catch(() => {});
      } else {
        videoRef.current.pause();
      }
    }
  }, [isActive, provider]);

  // Handle single tap (Play/Pause) vs double tap (Like heart burst) on transparent overlay
  const handleOverlayTap = useCallback(() => {
    if (!isActive) return;
    const now = Date.now();
    const delta = now - lastTapRef.current;
    lastTapRef.current = now;

    if (onDoubleTapLike && delta > 0 && delta < 260) {
      if (tapTimerRef.current !== null) {
        window.clearTimeout(tapTimerRef.current);
        tapTimerRef.current = null;
      }
      onDoubleTapLike();
      return;
    }

    if (!onDoubleTapLike) {
      togglePlayback();
      return;
    }

    if (tapTimerRef.current !== null) {
      window.clearTimeout(tapTimerRef.current);
    }
    tapTimerRef.current = window.setTimeout(() => {
      tapTimerRef.current = null;
      togglePlayback();
    }, 220);
  }, [isActive, onDoubleTapLike, togglePlayback]);

  // Frontend Fallback: detect direct HTML5 <video> orientation via onLoadedMetadata
  const handleLoadedMetadata = useCallback((e: SyntheticEvent<HTMLVideoElement>) => {
    const el = e.currentTarget;
    const detected = detectHtml5VideoIsVertical(el.videoWidth, el.videoHeight);
    if (detected !== null) {
      setDetectedHtml5Vertical(detected);
    }
  }, []);

  // Build stable fallback YouTube iframe src ONCE per videoId (never changes on pause/play/mute)
  const stableYtFallbackSrc = useMemo(() => {
    if (!safeYouTubeId) return null;
    const origin =
      typeof window !== 'undefined' && window.location?.origin
        ? window.location.origin
        : undefined;
    return buildYouTubeFallbackEmbedSrc(safeYouTubeId, {
      autoplay: true,
      muted: initialMutedRef.current,
      origin,
    });
  }, [safeYouTubeId]);

  const effectiveIsVertical = resolveEffectiveVideoOrientation(video, detectedHtml5Vertical);
  const layout = getOrientationLayoutClasses(effectiveIsVertical);
  const showPlayIcon = shouldShowCenteredPlayIcon(isActive, isPlaying);
  const showCurtain = shouldShowAntiFlashCurtain({
    isActive,
    provider,
    isCurtainRevealed: ytCurtainRevealed,
  });
  const stableKey = buildStablePlayerKey(provider, video.externalVideoId || video.id);

  return (
    <div
      data-testid={`reel-player-stage-${index}`}
      data-orientation={effectiveIsVertical ? 'vertical' : 'horizontal'}
      data-playback-state={isPlaying ? 'playing' : 'paused'}
      className={layout.stageClassName}
    >
      <div
        data-testid={`reel-video-frame-${index}`}
        data-is-vertical={effectiveIsVertical ? 'true' : 'false'}
        className={layout.frameClassName}
      >
        {/* Clean pure-black backdrop behind all media layers */}
        <div aria-hidden="true" className="absolute inset-0 bg-black" />

        {/* Non-YouTube poster/thumbnail (visible behind direct video or on inactive slides) */}
        {provider !== 'YOUTUBE' && video.thumbnailUrl?.trim() ? (
          <img
            src={video.thumbnailUrl}
            alt={video.title}
            loading={index <= 1 ? 'eager' : 'lazy'}
            className={`${layout.thumbnailClassName} transition-opacity duration-200 ${
              isActive ? 'opacity-0' : 'opacity-100'
            }`}
          />
        ) : null}

        {/* YouTube IFrame Player API container (never unmounted or re-keyed on pause/play!) */}
        {isActive && provider === 'YOUTUBE' && safeYouTubeId && !ytApiFailed && (
          <div
            key={stableKey}
            ref={ytHostRef}
            data-testid={`reel-yt-host-${index}`}
            className={`${layout.iframeContainerClassName} z-[5]`}
          />
        )}

        {/* Resilient fallback YouTube iframe if YT script failed to load (still stable, never rebuilt) */}
        {isActive && provider === 'YOUTUBE' && safeYouTubeId && ytApiFailed && stableYtFallbackSrc && (
          <div
            key={`${stableKey}-fallback`}
            data-testid={`reel-yt-fallback-host-${index}`}
            className={`${layout.iframeContainerClassName} z-[5]`}
          >
            <iframe
              ref={ytFallbackIframeRef}
              data-testid="active-reel-iframe"
              src={stableYtFallbackSrc}
              title={video.title}
              tabIndex={-1}
              aria-hidden="true"
              onLoad={() => scheduleCurtainReveal(ANTI_FLASH_SETTLE_DELAY_MS)}
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
              className="pointer-events-none select-none h-full w-full border-0 bg-black"
            />
          </div>
        )}

        {/* Anti-Flash Curtain positioned directly OVER YouTube iframe until PLAYING + 350ms settle delay */}
        {provider === 'YOUTUBE' && (
          <div
            aria-hidden="true"
            data-testid={`reel-anti-flash-curtain-${index}`}
            data-curtain-visible={showCurtain ? 'true' : 'false'}
            className={`pointer-events-none select-none absolute inset-0 z-[8] overflow-hidden bg-black transition-opacity duration-300 ease-out ${
              showCurtain ? 'opacity-100' : 'opacity-0'
            }`}
          >
            {video.thumbnailUrl?.trim() ? (
              <>
                <img
                  src={video.thumbnailUrl}
                  alt=""
                  loading={index <= 1 ? 'eager' : 'lazy'}
                  className={layout.thumbnailClassName}
                />
                <div className="absolute inset-0 bg-black/25" />
              </>
            ) : null}
          </div>
        )}

        {/* Fallback embed providers (Dailymotion / PeerTube) */}
        {isActive &&
          (provider === 'DAILYMOTION' || provider === 'PEERTUBE') &&
          stableFallbackEmbedUrl && (
            <iframe
              key={stableKey}
              data-testid="active-reel-fallback-iframe"
              src={stableFallbackEmbedUrl}
              title={video.title}
              tabIndex={-1}
              allow="autoplay; picture-in-picture"
              sandbox="allow-scripts allow-same-origin allow-presentation"
              className="pointer-events-none absolute inset-0 z-[5] h-full w-full border-0 bg-black"
            />
          )}

        {/* Direct HTML5 <video> element (Wikimedia or direct stream) with onLoadedMetadata fallback */}
        {safeDirectVideoUrl && (
          <video
            key={stableKey}
            ref={videoRef}
            data-testid="active-reel-html5-video"
            src={safeDirectVideoUrl}
            poster={video.thumbnailUrl?.trim() || undefined}
            title={video.title}
            playsInline
            loop
            muted={muted}
            autoPlay={isActive}
            onLoadedMetadata={handleLoadedMetadata}
            onPlay={() => {
              desiredPlayingRef.current = true;
              setIsPlaying(true);
            }}
            onPause={() => {
              desiredPlayingRef.current = false;
              setIsPlaying(false);
            }}
            className={`${layout.mediaClassName} absolute inset-0 z-[5]`}
          />
        )}
      </div>

      {/* Full-area transparent click overlay blocking all native player UI interaction */}
      <button
        type="button"
        data-testid={`reel-tap-overlay-${index}`}
        aria-label={isPlaying ? pauseLabel : playLabel}
        aria-pressed={!isPlaying}
        onClick={handleOverlayTap}
        className="pointer-events-auto absolute inset-0 z-10 h-full w-full cursor-pointer touch-pan-y select-none border-0 bg-transparent p-0 focus-visible:outline-none"
      />

      {/* Custom App-Only Centered Play Icon — shown ONLY when paused, hidden immediately when playing */}
      {showPlayIcon && (
        <div
          data-testid={`reel-play-indicator-${index}`}
          className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center"
        >
          <span className="flex h-16 w-16 items-center justify-center rounded-full bg-black/60 text-white ring-1 ring-white/25 backdrop-blur-sm shadow-xl">
            <Play className="ms-1 h-7 w-7 fill-current" aria-hidden="true" />
          </span>
        </div>
      )}
    </div>
  );
}
