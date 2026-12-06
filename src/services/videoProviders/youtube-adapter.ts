import type { CanonicalVideo } from '../../shared/contracts.ts';
import {
  createTimedAbortSignal,
  DEFAULT_PROVIDER_TIMEOUT_MS,
  type IVideoProvider,
  type NormalizedVideoCandidate,
  type ProviderSearchRequest,
  type ProviderSearchResult,
} from './types.ts';

export type YouTubeRetrievalStatusLike =
  | 'OK'
  | 'CACHE_HIT'
  | 'EMPTY_RESULTS'
  | 'QUOTA_EXHAUSTED'
  | 'BUDGET_EXHAUSTED'
  | 'NETWORK_ERROR'
  | 'API_ERROR'
  | 'PROVIDER_UNCONFIGURED'
  | 'UNSUPPORTED_LANGUAGE'
  | string;

export interface YouTubeDelegateResponse {
  videos: CanonicalVideo[];
  retrievalStatus?: YouTubeRetrievalStatusLike;
  providerConfigured?: boolean;
  httpStatus?: number;
  errorReason?: string;
}

export type YouTubeSearchDelegate = (
  request: ProviderSearchRequest,
) => Promise<YouTubeDelegateResponse>;

const QUOTA_ERROR_PATTERNS = [
  /quotaexceeded/i,
  /dailylimitexceeded/i,
  /accessnotconfigured/i,
  /api_not_enabled/i,
  /keyinvalid/i,
  /key_invalid/i,
  /key_restricted/i,
  /iprefererblocked/i,
  /invalid.*api.*key/i,
  /api key not valid/i,
  /provider_unconfigured/i,
  /quota_exhausted/i,
  /quota/i,
];

export function classifyYouTubeFailureStatus(input: {
  retrievalStatus?: YouTubeRetrievalStatusLike;
  providerConfigured?: boolean;
  httpStatus?: number;
  errorReason?: string;
}): 'quota_exceeded' | 'error' | null {
  if (input.providerConfigured === false) {
    return 'quota_exceeded';
  }
  if (
    input.retrievalStatus === 'QUOTA_EXHAUSTED' ||
    input.retrievalStatus === 'PROVIDER_UNCONFIGURED' ||
    input.retrievalStatus === 'BUDGET_EXHAUSTED'
  ) {
    return 'quota_exceeded';
  }
  if (
    input.httpStatus === 400 ||
    input.httpStatus === 401 ||
    input.httpStatus === 403 ||
    input.httpStatus === 429
  ) {
    return 'quota_exceeded';
  }
  if (input.errorReason && QUOTA_ERROR_PATTERNS.some((re) => re.test(input.errorReason!))) {
    return 'quota_exceeded';
  }
  if (
    input.retrievalStatus === 'NETWORK_ERROR' ||
    input.retrievalStatus === 'API_ERROR' ||
    (typeof input.httpStatus === 'number' && input.httpStatus >= 500)
  ) {
    return 'error';
  }
  return null;
}

/**
 * Priority #1 adapter wrapping the existing YouTube discovery pipeline untouched.
 * Normalizes quota/auth/network/empty statuses for the MultiProviderOrchestrator.
 */
export class YouTubeProviderAdapter implements IVideoProvider {
  public readonly id = 'youtube' as const;
  public readonly displayName = 'YouTube';
  private readonly delegate: YouTubeSearchDelegate;
  private readonly timeoutMs: number;

  constructor(delegate: YouTubeSearchDelegate, options?: { timeoutMs?: number }) {
    this.delegate = delegate;
    this.timeoutMs = options?.timeoutMs ?? DEFAULT_PROVIDER_TIMEOUT_MS;
  }

  async search(request: ProviderSearchRequest): Promise<ProviderSearchResult> {
    if (request.signal?.aborted) {
      return { provider: this.id, videos: [], status: 'error', errorReason: 'Aborted' };
    }

    const { signal, cleanup, didTimeout } = createTimedAbortSignal(this.timeoutMs, request.signal);
    try {
      const result = await Promise.race<YouTubeDelegateResponse>([
        this.delegate({ ...request, signal }),
        new Promise<never>((_, reject) => {
          const onAbort = () => reject(new Error(didTimeout() ? 'YouTube timeout' : 'Aborted'));
          if (signal.aborted) {
            onAbort();
          } else {
            signal.addEventListener('abort', onAbort, { once: true });
          }
        }),
      ]);

      const excludeSet =
        request.excludeVideoIds && request.excludeVideoIds.length > 0
          ? new Set(request.excludeVideoIds.map((id) => id.trim()).filter(Boolean))
          : null;

      const videos: NormalizedVideoCandidate[] = (result.videos ?? [])
        .filter((v) => !excludeSet || !excludeSet.has(v.externalVideoId))
        .map((v) => ({
          ...v,
          provider: 'YOUTUBE',
        }));

      if (videos.length > 0) {
        return {
          provider: this.id,
          videos,
          status: 'ok',
          httpStatus: result.httpStatus,
        };
      }

      const failureStatus = classifyYouTubeFailureStatus(result);
      if (failureStatus) {
        return {
          provider: this.id,
          videos: [],
          status: failureStatus,
          httpStatus: result.httpStatus,
          errorReason:
            result.errorReason ??
            (result.providerConfigured === false
              ? 'PROVIDER_UNCONFIGURED'
              : result.retrievalStatus ?? 'YouTube failure'),
        };
      }

      return {
        provider: this.id,
        videos: [],
        status: 'empty',
        httpStatus: result.httpStatus,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const httpStatus =
        typeof (err as { status?: unknown })?.status === 'number'
          ? (err as { status: number }).status
          : undefined;

      const classified = classifyYouTubeFailureStatus({
        httpStatus,
        errorReason: message,
      });

      return {
        provider: this.id,
        videos: [],
        status: classified ?? 'error',
        httpStatus,
        errorReason: didTimeout() ? `Timeout after ${this.timeoutMs}ms` : message,
      };
    } finally {
      cleanup();
    }
  }
}
