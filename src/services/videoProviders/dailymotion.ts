import {
  buildProviderSearchQuery,
  createTimedAbortSignal,
  DEFAULT_MAX_DURATION_SECONDS,
  DEFAULT_MIN_DURATION_SECONDS,
  DEFAULT_PROVIDER_TIMEOUT_MS,
  type IVideoProvider,
  isDurationInRange,
  type NormalizedVideoCandidate,
  normalizeLanguageCode,
  type ProviderSearchRequest,
  type ProviderSearchResult,
  sanitizeExternalVideoUrl,
  sanitizeProviderVideoId,
  stripHtmlTags,
} from './types.js';

const DAILYMOTION_API_BASE = 'https://api.dailymotion.com/videos';
const DAILYMOTION_ALLOWED_HOSTS = ['dailymotion.com', 'geo.dailymotion.com', 'dmcdn.net'] as const;

interface DailymotionRawItem {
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
}

interface DailymotionResponse {
  list?: DailymotionRawItem[];
  error?: { message?: string; code?: number; type?: string };
}

export function normalizeDailymotionItems(
  items: DailymotionRawItem[],
  request: Pick<ProviderSearchRequest, 'userTargetLanguage' | 'minDurationSeconds' | 'maxDurationSeconds'>,
): NormalizedVideoCandidate[] {
  const minDur = Math.max(10, Math.floor(request.minDurationSeconds ?? DEFAULT_MIN_DURATION_SECONDS));
  const maxDur = Math.min(300, Math.max(minDur, Math.floor(request.maxDurationSeconds ?? DEFAULT_MAX_DURATION_SECONDS)));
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

    const safeEmbedUrl =
      sanitizeExternalVideoUrl(item.embed_url, { allowedHosts: ['dailymotion.com', 'geo.dailymotion.com'] }) ??
      `https://geo.dailymotion.com/player.html?video=${encodeURIComponent(rawId)}`;
    const safeThumb =
      sanitizeExternalVideoUrl(item.thumbnail_720_url, { allowedHosts: DAILYMOTION_ALLOWED_HOSTS }) ??
      `https://www.dailymotion.com/thumbnail/video/${encodeURIComponent(rawId)}`;
    const externalUrl = `https://www.dailymotion.com/video/${encodeURIComponent(rawId)}`;

    const createdSec = typeof item.created_time === 'number' ? item.created_time : Number(item.created_time);
    const publishedAt =
      Number.isFinite(createdSec) && createdSec > 0
        ? new Date(createdSec * 1000).toISOString()
        : nowIso;

    const lang = normalizeLanguageCode(item.language, request.userTargetLanguage);
    const viewCount = typeof item.views_total === 'number' && Number.isFinite(item.views_total)
      ? Math.max(0, Math.floor(item.views_total))
      : 0;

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
      defaultAudioLanguage: lang,
      embeddable: true,
      externalUrl,
      embedUrl: safeEmbedUrl,
      cachedAt: nowIso,
    });
  }

  return results;
}

export class DailymotionProvider implements IVideoProvider {
  public readonly id = 'dailymotion' as const;
  public readonly displayName = 'Dailymotion';
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;

  constructor(options?: { fetchFn?: typeof fetch; timeoutMs?: number }) {
    this.fetchFn = options?.fetchFn ?? globalThis.fetch.bind(globalThis);
    this.timeoutMs = options?.timeoutMs ?? DEFAULT_PROVIDER_TIMEOUT_MS;
  }

  async search(request: ProviderSearchRequest): Promise<ProviderSearchResult> {
    if (request.signal?.aborted) {
      return { provider: this.id, videos: [], status: 'error', errorReason: 'Aborted' };
    }

    const query = buildProviderSearchQuery(request);
    if (!query) {
      return { provider: this.id, videos: [], status: 'empty' };
    }

    const minDur = Math.max(10, Math.floor(request.minDurationSeconds ?? DEFAULT_MIN_DURATION_SECONDS));
    const maxDur = Math.min(300, Math.max(minDur, Math.floor(request.maxDurationSeconds ?? DEFAULT_MAX_DURATION_SECONDS)));
    const limit = Math.max(1, Math.min(15, Math.floor(request.limit ?? 10)));

    // Dailymotion API expects `shorter_than` and `longer_than` in MINUTES (exact second bounds enforced in normalizeDailymotionItems)
    const shorterThanMinutes = Math.max(1, Math.ceil(maxDur / 60));
    const params = new URLSearchParams({
      search: query,
      fields: 'id,title,description,duration,thumbnail_720_url,embed_url,owner.screenname,views_total,language,created_time',
      languages: request.userTargetLanguage,
      shorter_than: String(shorterThanMinutes),
      limit: String(limit),
      flags: 'no_live',
      sort: 'relevance',
    });
    if (minDur >= 60) {
      params.set('longer_than', String(Math.floor(minDur / 60)));
    }

    const { signal, cleanup, didTimeout } = createTimedAbortSignal(this.timeoutMs, request.signal);
    try {
      const response = await this.fetchFn(`${DAILYMOTION_API_BASE}?${params.toString()}`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal,
      });

      if (!response.ok) {
        return {
          provider: this.id,
          videos: [],
          status: response.status === 429 ? 'quota_exceeded' : 'error',
          httpStatus: response.status,
          errorReason: `Dailymotion HTTP ${response.status}`,
        };
      }

      const payload = (await response.json()) as DailymotionResponse;
      if (payload.error) {
        return {
          provider: this.id,
          videos: [],
          status: 'error',
          errorReason: payload.error.message || 'Dailymotion API error',
        };
      }

      const videos = normalizeDailymotionItems(Array.isArray(payload.list) ? payload.list : [], request);
      return {
        provider: this.id,
        videos,
        status: videos.length > 0 ? 'ok' : 'empty',
      };
    } catch (err) {
      return {
        provider: this.id,
        videos: [],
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
}
