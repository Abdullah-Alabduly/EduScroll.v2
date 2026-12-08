import { detectIsVerticalVideo } from '../../shared/video-orientation.ts';
import {
  buildFallbackQueryTiers,
  createTimedAbortSignal,
  DEFAULT_MAX_DURATION_SECONDS,
  DEFAULT_PROVIDER_TIMEOUT_MS,
  FALLBACK_MAX_DURATION_SECONDS,
  FALLBACK_MIN_DURATION_SECONDS,
  type IVideoProvider,
  isDurationInRange,
  type NormalizedVideoCandidate,
  normalizeLanguageCode,
  prioritizeShortFallbackCandidates,
  type ProviderSearchRequest,
  type ProviderSearchResult,
  sanitizeExternalVideoUrl,
  sanitizeProviderVideoId,
  stripHtmlTags,
} from './types.ts';

const DAILYMOTION_API_BASE = 'https://api.dailymotion.com/videos';
const DAILYMOTION_ALLOWED_HOSTS = ['dailymotion.com', 'geo.dailymotion.com', 'dmcdn.net'] as const;

export interface DailymotionRawItem {
  id?: unknown;
  title?: unknown;
  description?: unknown;
  duration?: unknown;
  thumbnail_720_url?: unknown;
  embed_url?: unknown;
  'owner.screenname'?: unknown;
  owner?: { screenname?: unknown } | string;
  views_total?: unknown;
  language?: unknown;
  created_time?: unknown;
  aspect_ratio?: unknown;
  width?: unknown;
  height?: unknown;
  tags?: unknown;
}

interface DailymotionResponse {
  list?: DailymotionRawItem[];
  error?: { message?: string; code?: number; type?: string };
}

export function normalizeDailymotionItems(
  items: DailymotionRawItem[],
  request: Pick<ProviderSearchRequest, 'userTargetLanguage' | 'minDurationSeconds' | 'maxDurationSeconds'>,
): NormalizedVideoCandidate[] {
  const minDur = Math.max(10, Math.floor(request.minDurationSeconds ?? FALLBACK_MIN_DURATION_SECONDS));
  const maxDur = Math.min(
    FALLBACK_MAX_DURATION_SECONDS,
    Math.max(minDur, Math.floor(request.maxDurationSeconds ?? FALLBACK_MAX_DURATION_SECONDS)),
  );
  const nowIso = new Date().toISOString();
  const results: NormalizedVideoCandidate[] = [];
  const seen = new Set<string>();

  for (const item of items) {
    const rawId = sanitizeProviderVideoId(item.id);
    if (!rawId || !/^[a-zA-Z0-9_-]{4,32}$/.test(rawId)) continue;
    if (seen.has(rawId)) continue;

    const duration = typeof item.duration === 'number' ? Math.round(item.duration) : Number(item.duration);
    if (!isDurationInRange(duration, minDur, maxDur)) continue;

    const title = stripHtmlTags(item.title, 220);
    if (title.length < 3) continue;

    const description = stripHtmlTags(item.description, 800);
    const ownerScreenname =
      typeof item['owner.screenname'] === 'string'
        ? item['owner.screenname'].trim()
        : typeof item.owner === 'object' && item.owner && typeof item.owner.screenname === 'string'
          ? item.owner.screenname.trim()
          : 'Dailymotion Creator';

    // Always use the official HTTPS geo.dailymotion.com player embed for reliable playback
    const safeEmbedUrl = `https://geo.dailymotion.com/player.html?video=${encodeURIComponent(rawId)}`;
    const safeThumb =
      sanitizeExternalVideoUrl(item.thumbnail_720_url, { allowedHosts: DAILYMOTION_ALLOWED_HOSTS }) ??
      `https://www.dailymotion.com/thumbnail/video/${encodeURIComponent(rawId)}`;
    const externalUrl = `https://www.dailymotion.com/video/${encodeURIComponent(rawId)}`;

    const createdSec = typeof item.created_time === 'number' ? item.created_time : Number(item.created_time);
    const publishedAt =
      Number.isFinite(createdSec) && createdSec > 0
        ? new Date(createdSec * 1000).toISOString()
        : nowIso;

    const hasExplicitLang = typeof item.language === 'string' && item.language.trim().length >= 2;
    const lang = hasExplicitLang
      ? normalizeLanguageCode(item.language, request.userTargetLanguage)
      : request.userTargetLanguage;
    const viewCount =
      typeof item.views_total === 'number' && Number.isFinite(item.views_total)
        ? Math.max(0, Math.floor(item.views_total))
        : 0;

    const aspectRatio =
      typeof item.aspect_ratio === 'number' && Number.isFinite(item.aspect_ratio) && item.aspect_ratio > 0
        ? item.aspect_ratio
        : undefined;
    const width =
      typeof item.width === 'number' && Number.isFinite(item.width) && item.width > 0
        ? Math.round(item.width)
        : undefined;
    const height =
      typeof item.height === 'number' && Number.isFinite(item.height) && item.height > 0
        ? Math.round(item.height)
        : undefined;
    const tags = Array.isArray(item.tags)
      ? item.tags.filter((t): t is string => typeof t === 'string')
      : [];
    const isVertical = detectIsVerticalVideo({
      urls: [externalUrl, safeEmbedUrl],
      title,
      tags,
      width,
      height,
      aspectRatio,
    });

    seen.add(rawId);
    results.push({
      id: `dailymotion:${rawId}`,
      provider: 'DAILYMOTION',
      externalVideoId: rawId,
      title,
      description,
      channelId: `dm:${ownerScreenname.toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 48) || rawId}`,
      channelTitle: ownerScreenname || 'Dailymotion Creator',
      thumbnailUrl: safeThumb,
      durationSeconds: duration,
      language: lang,
      publishedAt,
      viewCount,
      likeCount: 0,
      defaultAudioLanguage: hasExplicitLang ? lang : undefined,
      embeddable: true,
      externalUrl,
      embedUrl: safeEmbedUrl,
      isVertical,
      ...(width ? { width } : {}),
      ...(height ? { height } : {}),
      cachedAt: nowIso,
    });
  }

  return prioritizeShortFallbackCandidates(results, DEFAULT_MAX_DURATION_SECONDS);
}

export class DailymotionProvider implements IVideoProvider {
  public readonly id = 'dailymotion' as const;
  public readonly displayName = 'Dailymotion';
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;
  private readonly proxyUrl: string | null;

  constructor(options?: { fetchFn?: typeof fetch; timeoutMs?: number; proxyUrl?: string | null }) {
    this.fetchFn = options?.fetchFn ?? globalThis.fetch.bind(globalThis);
    this.timeoutMs = options?.timeoutMs ?? DEFAULT_PROVIDER_TIMEOUT_MS;
    const isBrowser = typeof window !== 'undefined' && typeof document !== 'undefined';
    this.proxyUrl =
      options?.proxyUrl !== undefined ? options.proxyUrl : isBrowser ? '/api/providers/dailymotion' : null;
  }

  private async fetchTierRaw(
    query: string,
    useLanguageParam: boolean,
    request: ProviderSearchRequest,
    minDur: number,
    maxDur: number,
    limit: number,
  ): Promise<{
    items: DailymotionRawItem[];
    status: ProviderSearchResult['status'];
    httpStatus?: number;
    errorReason?: string;
  }> {
    // Dailymotion API `shorter_than` / `longer_than` are specified in minutes (exact seconds enforced after fetch)
    const shorterThanMinutes = Math.max(1, Math.min(10, Math.ceil(maxDur / 60)));
    const directParams = new URLSearchParams({
      search: query,
      fields:
        'id,title,description,duration,thumbnail_720_url,embed_url,owner.screenname,views_total,language,created_time,aspect_ratio',
      shorter_than: String(shorterThanMinutes),
      limit: String(limit),
      flags: 'no_live',
      sort: 'relevance',
    });
    if (useLanguageParam) {
      directParams.set('languages', request.userTargetLanguage);
    }
    if (minDur >= 60) {
      directParams.set('longer_than', String(Math.floor(minDur / 60)));
    }

    const { signal, cleanup, didTimeout } = createTimedAbortSignal(this.timeoutMs, request.signal);
    try {
      // Browser proxy-first path with clean direct-fetch fallback
      if (this.proxyUrl) {
        try {
          const proxyParams = new URLSearchParams({
            q: query,
            lang: request.userTargetLanguage,
            omitLang: useLanguageParam ? '0' : '1',
            minDuration: String(minDur),
            maxDuration: String(maxDur),
            limit: String(limit),
          });
          const proxyRes = await this.fetchFn(`${this.proxyUrl}?${proxyParams.toString()}`, {
            method: 'GET',
            headers: { Accept: 'application/json' },
            signal,
          });
          if (proxyRes.ok) {
            const proxyJson = (await proxyRes.json()) as { list?: DailymotionRawItem[] };
            if (Array.isArray(proxyJson.list)) {
              return { items: proxyJson.list, status: proxyJson.list.length > 0 ? 'ok' : 'empty' };
            }
          }
        } catch {
          // Fall through to direct fetch cleanly
        }
      }

      const response = await this.fetchFn(`${DAILYMOTION_API_BASE}?${directParams.toString()}`, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'User-Agent': 'EduScroll/1.0 (+https://eduscroll.app)',
        },
        signal,
      });

      if (!response.ok) {
        return {
          items: [],
          status: response.status === 429 ? 'quota_exceeded' : 'error',
          httpStatus: response.status,
          errorReason: `Dailymotion HTTP ${response.status}`,
        };
      }

      const payload = (await response.json()) as DailymotionResponse;
      if (payload.error) {
        return {
          items: [],
          status: 'error',
          errorReason: payload.error.message || 'Dailymotion API error',
        };
      }

      const list = Array.isArray(payload.list) ? payload.list : [];
      return { items: list, status: list.length > 0 ? 'ok' : 'empty' };
    } catch (err) {
      return {
        items: [],
        status: 'error',
        errorReason: didTimeout()
          ? `Timeout after ${this.timeoutMs}ms`
          : err instanceof Error
            ? err.message
            : 'Dailymotion request failed',
      };
    } finally {
      cleanup();
    }
  }

  async search(request: ProviderSearchRequest): Promise<ProviderSearchResult> {
    if (request.signal?.aborted) {
      return { provider: this.id, videos: [], status: 'error', errorReason: 'Aborted' };
    }

    const tiers = buildFallbackQueryTiers(request);
    if (tiers.length === 0) {
      return { provider: this.id, videos: [], status: 'empty' };
    }

    const minDur = Math.max(10, Math.floor(request.minDurationSeconds ?? FALLBACK_MIN_DURATION_SECONDS));
    const maxDur = Math.min(
      FALLBACK_MAX_DURATION_SECONDS,
      Math.max(minDur, Math.floor(request.maxDurationSeconds ?? FALLBACK_MAX_DURATION_SECONDS)),
    );
    const limit = Math.max(1, Math.min(15, Math.floor(request.limit ?? 12)));

    const collected: NormalizedVideoCandidate[] = [];
    const seenIds = new Set<string>();
    let lastErrorStatus: ProviderSearchResult['status'] = 'empty';
    let lastErrorReason: string | undefined;
    let lastHttpStatus: number | undefined;
    let lastQueryUsed = tiers[0]!.query;
    let lastTierUsed: 'A' | 'B' | 'C' = 'A';

    for (const tier of tiers) {
      if (request.signal?.aborted) {
        return { provider: this.id, videos: [], status: 'error', errorReason: 'Aborted' };
      }

      lastQueryUsed = tier.query;
      lastTierUsed = tier.tier;

      const tierRes = await this.fetchTierRaw(
        tier.query,
        tier.useLanguageParam,
        request,
        minDur,
        maxDur,
        limit,
      );

      if (tierRes.status === 'error' || tierRes.status === 'quota_exceeded') {
        lastErrorStatus = tierRes.status;
        lastErrorReason = tierRes.errorReason;
        lastHttpStatus = tierRes.httpStatus;
        // Stop retrying immediately if rate-limited or network error on Tier A
        if (collected.length === 0 && (tierRes.status === 'quota_exceeded' || tier.tier === 'A')) {
          return {
            provider: this.id,
            videos: [],
            status: tierRes.status,
            httpStatus: tierRes.httpStatus,
            errorReason: tierRes.errorReason,
            queryUsed: lastQueryUsed,
            tierUsed: lastTierUsed,
          };
        }
        continue;
      }

      const normalized = normalizeDailymotionItems(tierRes.items, {
        userTargetLanguage: request.userTargetLanguage,
        minDurationSeconds: minDur,
        maxDurationSeconds: maxDur,
      });

      for (const video of normalized) {
        if (seenIds.has(video.externalVideoId)) continue;
        seenIds.add(video.externalVideoId);
        collected.push(video);
      }

      // Stop relaxing as soon as at least 3 valid raw candidates are available
      if (collected.length >= 3) break;
    }

    const ordered = prioritizeShortFallbackCandidates(collected, DEFAULT_MAX_DURATION_SECONDS);
    if (ordered.length > 0) {
      return {
        provider: this.id,
        videos: ordered,
        status: 'ok',
        queryUsed: lastQueryUsed,
        tierUsed: lastTierUsed,
      };
    }

    return {
      provider: this.id,
      videos: [],
      status: lastErrorStatus,
      httpStatus: lastHttpStatus,
      errorReason: lastErrorReason,
      queryUsed: lastQueryUsed,
      tierUsed: lastTierUsed,
    };
  }
}
