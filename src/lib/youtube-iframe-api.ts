// ============================================================================
// YouTube IFrame Player API Loader (Singleton, Safe Chaining, Typed Interface)
// ============================================================================

export const YT_PLAYER_STATE = {
  UNSTARTED: -1,
  ENDED: 0,
  PLAYING: 1,
  PAUSED: 2,
  BUFFERING: 3,
  CUED: 5,
} as const;

export interface YTPlayerVars {
  autoplay?: 0 | 1;
  controls: 0;
  modestbranding: 1;
  rel: 0;
  iv_load_policy: 3;
  disablekb: 1;
  fs: 0;
  playsinline: 1;
  cc_load_policy: 0;
  loop: 1;
  playlist?: string;
  enablejsapi: 1;
  mute?: 0 | 1;
  origin?: string;
}

export interface YTPlayerInstance {
  playVideo: () => void;
  pauseVideo: () => void;
  mute: () => void;
  unMute: () => void;
  isMuted?: () => boolean;
  seekTo: (seconds: number, allowSeekAhead?: boolean) => void;
  getCurrentTime?: () => number;
  getDuration?: () => number;
  getPlayerState?: () => number;
  getIframe?: () => HTMLIFrameElement | null;
  destroy: () => void;
}

export interface YTPlayerOptions {
  videoId: string;
  host?: string;
  width?: string | number;
  height?: string | number;
  playerVars?: YTPlayerVars;
  events?: {
    onReady?: (event: { target: YTPlayerInstance }) => void;
    onStateChange?: (event: { data: number; target: YTPlayerInstance }) => void;
    onError?: (event: { data: number; target: YTPlayerInstance }) => void;
  };
}

export interface YTNamespace {
  Player: new (element: HTMLElement | string, options: YTPlayerOptions) => YTPlayerInstance;
  PlayerState?: typeof YT_PLAYER_STATE;
}

declare global {
  interface Window {
    YT?: YTNamespace;
    onYouTubeIframeAPIReady?: () => void;
  }
}

const YOUTUBE_IFRAME_API_SRC = 'https://www.youtube.com/iframe_api';

let apiLoadPromise: Promise<YTNamespace> | null = null;

/**
 * Loads the official YouTube IFrame Player API once and resolves with `window.YT`.
 * Chains any pre-existing `window.onYouTubeIframeAPIReady` callback safely.
 */
export function loadYouTubeIframeAPI(): Promise<YTNamespace> {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return Promise.reject(new Error('YouTube IFrame API requires a browser environment'));
  }

  if (window.YT && typeof window.YT.Player === 'function') {
    return Promise.resolve(window.YT);
  }

  if (apiLoadPromise) {
    return apiLoadPromise;
  }

  apiLoadPromise = new Promise<YTNamespace>((resolve, reject) => {
    let settled = false;

    const finish = () => {
      if (settled) return;
      if (window.YT && typeof window.YT.Player === 'function') {
        settled = true;
        resolve(window.YT);
      }
    };

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      apiLoadPromise = null;
      reject(err);
    };

    const previousReady = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      try {
        if (typeof previousReady === 'function') {
          previousReady();
        }
      } catch {
        // Ignore errors from unrelated listeners
      }
      finish();
    };

    const existingScript = document.querySelector<HTMLScriptElement>(
      `script[src="${YOUTUBE_IFRAME_API_SRC}"]`,
    );

    if (!existingScript) {
      const script = document.createElement('script');
      script.src = YOUTUBE_IFRAME_API_SRC;
      script.async = true;
      script.onerror = () => fail(new Error('Failed to load YouTube IFrame API script'));
      document.head.appendChild(script);
    }

    // Safety poll in case the API script already finished before callback attachment
    const pollId = window.setInterval(() => {
      if (window.YT && typeof window.YT.Player === 'function') {
        window.clearInterval(pollId);
        finish();
      }
    }, 100);

    window.setTimeout(() => {
      window.clearInterval(pollId);
      if (!settled) {
        if (window.YT && typeof window.YT.Player === 'function') {
          finish();
        } else {
          fail(new Error('Timed out waiting for YouTube IFrame API'));
        }
      }
    }, 12_000);
  });

  return apiLoadPromise;
}

/**
 * Resets cached singleton promise (intended for unit tests only).
 */
export function resetYouTubeIframeAPILoaderForTests(): void {
  apiLoadPromise = null;
}
