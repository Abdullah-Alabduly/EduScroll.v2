import type { CanonicalVideo } from '../shared/contracts.ts';
import {
  hasExplicitVideoDimensions,
  resolveVideoIsVertical,
} from '../shared/video-orientation.ts';
import {
  YT_PLAYER_STATE,
  type YTPlayerInstance,
  type YTPlayerVars,
} from './youtube-iframe-api.ts';

export const YOUTUBE_PURE_PLAYER_VARS = {
  controls: 0,
  fs: 0,
  rel: 0,
  iv_load_policy: 3,
  disablekb: 1,
  playsinline: 1,
  cc_load_policy: 0,
  modestbranding: 1,
  enablejsapi: 1,
  loop: 1,
} as const;

/** Settle delay after YT.PlayerState.PLAYING before fading out the anti-flash curtain. */
export const ANTI_FLASH_SETTLE_DELAY_MS = 350;

/** Lead time before video duration end to seamlessly seek back to 0 and prevent end-screen cards. */
export const YOUTUBE_LOOP_PREEMPT_SECONDS = 0.45;

export function buildYouTubePlayerVars(
  videoId: string,
  options: {
    autoplay: boolean;
    muted: boolean;
    origin?: string;
  },
): YTPlayerVars {
  return {
    ...YOUTUBE_PURE_PLAYER_VARS,
    autoplay: options.autoplay ? 1 : 0,
    mute: options.muted ? 1 : 0,
    playlist: videoId,
    ...(options.origin ? { origin: options.origin } : {}),
  };
}

/**
 * Builds a static fallback YouTube embed URL with identical pure-video parameters
 * (used only if the YouTube IFrame API script cannot load; never rebuilt on pause/play).
 */
export function buildYouTubeFallbackEmbedSrc(
  videoId: string,
  options: { autoplay: boolean; muted: boolean; origin?: string },
): string {
  const vars = buildYouTubePlayerVars(videoId, options);
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(vars)) {
    if (v !== undefined && v !== null) {
      params.set(k, String(v));
    }
  }
  return `https://www.youtube-nocookie.com/embed/${encodeURIComponent(videoId)}?${params.toString()}`;
}

/**
 * Computes orientation from HTML5 <video> element intrinsic dimensions (`onLoadedMetadata`).
 */
export function detectHtml5VideoIsVertical(
  videoWidth: number,
  videoHeight: number,
): boolean | null {
  if (
    !Number.isFinite(videoWidth) ||
    !Number.isFinite(videoHeight) ||
    videoWidth <= 0 ||
    videoHeight <= 0
  ) {
    return null;
  }
  return videoHeight > videoWidth;
}

/**
 * Resolves effective orientation (`isVertical`) for rendering:
 * - Uses backend `video.isVertical` when present.
 * - For direct `<video>` elements (or when orientation metadata is missing),
 *   applies `detectedMetadataOrientation` from `onLoadedMetadata` (`videoHeight > videoWidth`).
 */
export function resolveEffectiveVideoOrientation(
  video: Pick<
    CanonicalVideo,
    'provider' | 'isVertical' | 'externalUrl' | 'embedUrl' | 'directVideoUrl' | 'title' | 'width' | 'height'
  >,
  detectedMetadataOrientation: boolean | null,
): boolean {
  const isDirectVideo = video.provider === 'WIKIMEDIA' || Boolean(video.directVideoUrl);

  if (detectedMetadataOrientation !== null) {
    if (video.isVertical === undefined) {
      return detectedMetadataOrientation;
    }
    if (isDirectVideo && !hasExplicitVideoDimensions(video)) {
      return detectedMetadataOrientation;
    }
  }

  if (typeof video.isVertical === 'boolean') {
    return video.isVertical;
  }

  return resolveVideoIsVertical(video);
}

export interface OrientationLayoutClasses {
  stageClassName: string;
  frameClassName: string;
  mediaClassName: string;
  thumbnailClassName: string;
  iframeContainerClassName: string;
}

/**
 * Smart Orientation-Aware Rendering layout classes:
 * - Vertical (`isVertical === true`): full-screen vertical mode (full-height / 9:16 fill),
 *   never shrunk inside a 16:9 horizontal box, with a subtle ~14% centered vertical overscan
 *   on the iframe container inside an `overflow-hidden` frame to clip any residual top title
 *   bar or bottom YouTube branding edge outside the visible frame.
 * - Horizontal (`isVertical === false`): centered vertically on a pure black background
 *   in its natural 16:9 aspect ratio (`w-full aspect-video`), `object-contain`, zero cropping & zero zooming.
 */
export function getOrientationLayoutClasses(isVertical: boolean): OrientationLayoutClasses {
  if (isVertical) {
    return {
      stageClassName: 'absolute inset-0 h-full w-full overflow-hidden bg-black',
      frameClassName: 'relative h-full w-full overflow-hidden bg-black',
      mediaClassName: 'h-full w-full object-cover bg-black pointer-events-none select-none',
      thumbnailClassName: 'absolute inset-0 h-full w-full object-cover bg-black',
      iframeContainerClassName:
        'absolute left-0 right-0 top-1/2 h-[114%] w-full -translate-y-1/2 pointer-events-none select-none [&_iframe]:h-full [&_iframe]:w-full [&_iframe]:border-0 [&_iframe]:pointer-events-none',
    };
  }

  return {
    stageClassName: 'absolute inset-0 flex items-center justify-center overflow-hidden bg-black',
    frameClassName: 'relative w-full aspect-video overflow-hidden bg-black',
    mediaClassName: 'h-full w-full object-contain bg-black pointer-events-none select-none',
    thumbnailClassName: 'absolute inset-0 h-full w-full object-contain bg-black',
    iframeContainerClassName:
      'absolute inset-0 h-full w-full pointer-events-none select-none [&_iframe]:h-full [&_iframe]:w-full [&_iframe]:border-0 [&_iframe]:pointer-events-none',
  };
}

/**
 * Generates a stable React key for a video player instance.
 * Strictly NEVER includes playback toggle state (`isPlaying`/`paused`) or `muted`.
 */
export function buildStablePlayerKey(provider: string, videoId: string): string {
  return `${provider}:${videoId}`;
}

/**
 * Custom centered Play icon must appear ONLY when paused and hide immediately when playing.
 */
export function shouldShowCenteredPlayIcon(isActive: boolean, isPlaying: boolean): boolean {
  return isActive && !isPlaying;
}

/**
 * Determines whether the anti-flash cover curtain positioned above the YouTube iframe
 * should remain visible to conceal startup title/share bar and buffering spinners.
 */
export function shouldShowAntiFlashCurtain(params: {
  isActive: boolean;
  provider: string;
  isCurtainRevealed: boolean;
}): boolean {
  if (!params.isActive) return true;
  if (params.provider === 'YOUTUBE') {
    return !params.isCurtainRevealed;
  }
  return false;
}

/**
 * Returns true when YouTube playback is within the final `thresholdSeconds` before the end,
 * allowing a preemptive `seekTo(0, true)` before YouTube can display end-screen cards.
 */
export function shouldPreemptivelyLoopYouTube(
  currentTime: number,
  duration: number,
  thresholdSeconds: number = YOUTUBE_LOOP_PREEMPT_SECONDS,
): boolean {
  if (
    !Number.isFinite(currentTime) ||
    !Number.isFinite(duration) ||
    duration <= 2 ||
    currentTime <= 0
  ) {
    return false;
  }
  return currentTime >= duration - thresholdSeconds;
}

/**
 * Polls a YouTube player instance and seamlessly loops back to 0 right before video end
 * so native end-screen recommendation cards never appear.
 */
export function checkAndLoopYouTubeBeforeEnd(
  player: Pick<YTPlayerInstance, 'getCurrentTime' | 'getDuration' | 'seekTo' | 'playVideo'> | null,
  thresholdSeconds: number = YOUTUBE_LOOP_PREEMPT_SECONDS,
): boolean {
  if (!player) return false;
  try {
    const currentTime = player.getCurrentTime?.() ?? 0;
    const duration = player.getDuration?.() ?? 0;
    if (!shouldPreemptivelyLoopYouTube(currentTime, duration, thresholdSeconds)) {
      return false;
    }
    player.seekTo(0, true);
    player.playVideo();
    return true;
  } catch {
    return false;
  }
}

/**
 * Processes a YouTube IFrame API `onStateChange` event:
 * - PLAYING (1) -> returns `{ isPlaying: true }`
 * - PAUSED (2) -> returns `{ isPlaying: false }`
 * - ENDED (0) -> seamlessly restarts via `seekTo(0, true)` + `playVideo()` to avoid end-screen cards
 * - BUFFERING (3) / UNSTARTED (-1) / CUED (5) -> returns `null` (preserves current UI state)
 */
export function handleYouTubePlayerStateChange(
  state: number,
  player: Pick<YTPlayerInstance, 'seekTo' | 'playVideo'> | null,
): { isPlaying: boolean } | null {
  if (state === YT_PLAYER_STATE.PLAYING) {
    return { isPlaying: true };
  }
  if (state === YT_PLAYER_STATE.PAUSED) {
    return { isPlaying: false };
  }
  if (state === YT_PLAYER_STATE.ENDED) {
    try {
      player?.seekTo(0, true);
      player?.playVideo();
    } catch {
      // Ignore player state races during unmount
    }
    return { isPlaying: true };
  }
  return null;
}

/**
 * Direct imperative YouTube API playback toggle (no remounting, no src changes).
 */
export function invokeYouTubePlaybackCommand(
  player: Pick<YTPlayerInstance, 'playVideo' | 'pauseVideo'> | null,
  shouldPlay: boolean,
): boolean {
  if (!player) return false;
  try {
    if (shouldPlay) {
      player.playVideo();
    } else {
      player.pauseVideo();
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Fallback postMessage command for YouTube iframes if the YT script failed to load.
 */
export function sendYouTubeIframeCommand(
  iframe: HTMLIFrameElement | null,
  func: 'playVideo' | 'pauseVideo' | 'mute' | 'unMute',
): void {
  try {
    iframe?.contentWindow?.postMessage(
      JSON.stringify({ event: 'command', func, args: [] }),
      '*',
    );
  } catch {
    // Ignore cross-origin postMessage issues
  }
}
