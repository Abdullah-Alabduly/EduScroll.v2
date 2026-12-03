import {
  buildProviderSearchQuery,
  createTimedAbortSignal,
  DEFAULT_MAX_DURATION_SECONDS,
  DEFAULT_MIN_DURATION_SECONDS,
  DEFAULT_PROVIDER_TIMEOUT_MS,
  isPublicHttpsHost,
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

const SEPIA_SEARCH_API_BASE = 'https://sepiasearch.org/api/v1/search/videos';

interface PeerTubeRawItem {
  uuid?: unknown;
  shortUUID?: unknown;
  name?: unknown;
  description?: unknown;
  truncatedDescription?: unknown;
  duration?: unknown;
  embedPath?: unknown;
  url?: unknown;
  thumbnailUrl?: unknown;
  previewPath?: unknown;
  views?: unknown;
  likes?: unknown;
  nsfw?: unknown;
  isLive?: unknown;
  publishedAt?: unknown;
  language?: { id?: unknown; label?: unknown } | string | null;
  channel?: { id?: unknown; name?: unknown; displayName?: unknown; host?: unknown };
  account?: { id?: unknown; name?: unknown; displayName?: unknown; host?: unknown };
}

interface PeerTubeResponse {
  total?: number;
  data?: PeerTubeRawItem[];
}

export function normalizePeerTubeItems(
  items: PeerTubeRawItem[],
  request: Pick<ProviderSearchRequest, 'userTargetLanguage' | 'minDurationSeconds' | 'maxDurationSeconds'>,
): NormalizedVideoCandidate[] {
  const minDur = Math.max(10, Math.floor(request.minDurationSeconds ?? DEFAULT_MIN_DURATION_SECONDS));
  const maxDur = Math.min(300, Math.max(minDur, Math.floor(request.maxDurationSeconds ?? DEFAULT_MAX_DURATION_SECONDS)));
  const nowIso = new Date().toISOString();
  const results: NormalizedVideoCandidate[] = [];
  const seen = new Set<string>();

  for (const item of items) {
    if (item.nsfw === true || item.isLive === true) continue;

    const duration = typeof item.duration === 'number' ? Math.round(item.duration) : Number(item.duration);
    if (!isDurationInRange(duration, minDur, maxDur)) continue;

    const rawUuid = sanitizeProviderVideoId(item.uuid ?? item.shortUUID);
    if (!rawUuid) continue;

    const rawHost =
      (typeof item.account?.host === 'string' && item.account.host.trim()) ||
      (typeof item.channel?.host === 'string' && item.channel.host.trim()) ||
      (() => {
        if (typeof item.url === 'string') {
          try {
            return new URL(item.url).hostname;
          } catch {
            return '';
          }
        }
        return '';
      })();

    if (!rawHost || !isPublicHttpsHost(rawHost)) continue;

    const embedPath =
      typeof item.embedPath === 'string' && item.embedPath.startsWith('/')
        ? item.embedPath
        : `/videos/embed/${encodeURIComponent(rawUuid)}`;

    const safeEmbedUrl = sanitizeExternalVideoUrl(`https://${rawHost}${embedPath}`);
    if (!safeEmbedUrl) continue;

    const safeExternalUrl =
      sanitizeExternalVideoUrl(item.url) ?? `https://${rawHost}/w/${encodeURIComponent(rawUuid)}`;

    const safeThumb =
      sanitizeExternalVideoUrl(item.thumbnailUrl) ??
      (typeof item.previewPath === 'string' && item.previewPath.startsWith('/')
        ? sanitizeExternalVideoUrl(`https://${rawHost}${item.previewPath}`)
        : null) ??
      '';

    const title = stripHtmlTags(item.name, 220);
    if (title.length < 3) continue;

    const description = stripHtmlTags(item.description ?? item.truncatedDescription, 800);
    const channelTitle = stripHtmlTags(
      item.channel?.displayName ??
        item.channel?.name ??
        item.account?.displayName ??
        item.account?.name ??
        rawHost,
      100,
    );

    const externalVideoId = `${rawHost.toLowerCase()}__${rawUuid}`;
    if (seen.has(externalVideoId)) continue;
    seen.add(externalVideoId);

    const langRaw =
      typeof item.language === 'string'
        ? item.language
        : typeof item.language === 'object' && item.language
          ? item.language.id
          : null;
    const lang = normalizeLanguageCode(langRaw, request.userTargetLanguage);

    const viewCount = typeof item.views === 'number' && Number.isFinite(item.views)
      ? Math.max(0, Math.floor(item.views))
      : 0;
    const likeCount = typeof item.likes === 'number' && Number.isFinite(item.likes)
      ? Math.max(0, Math.floor(item.likes))
      : 0;

    const publishedAt =
      typeof item.publishedAt === 'string' && Number.isFinite(Date.parse(item.publishedAt))
        ? new Date(item.publishedAt).toISOString()
        : nowIso;

    results.push({
      id: `peertube:${externalVideoId}`,
      provider: 'PEERTUBE',
      externalVideoId,
      title,
      description,
      channelId: `pt:${rawHost.toLowerCase()}:${String(item.channel?.id ?? item.account?.id ?? 'ch')}`,
      channelTitle: channelTitle || rawHost,
      thumbnailUrl: safeThumb,
      durationSeconds: duration,
      language: lang,
      publishedAt,
      viewCount,
      likeCount,
      defaultAudioLanguage: lang,
      embeddable: true,
      externalUrl: safeExternalUrl,
      embedUrl: safeEmbedUrl,
      cachedAt: nowIso,
    });
  }

  return results;
}

export class PeerTubeProvider implements IVideoProvider {
  public readonly id = 'peertube' as const;
  public readonly displayName = 'PeerTube';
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
    const count = Math.max(1, Math.min(15, Math.floor(request.limit ?? 10)));

    const params = new URLSearchParams({
      search: query,
      languageOneOf: request.userTargetLanguage,
      durationMin: String(minDur),
      durationMax: String(maxDur),
      nsfw: 'false',
      count: String(count),
      sort: '-match',
    });

    const { signal, cleanup, didTimeout } = createTimedAbortSignal(this.timeoutMs, request.signal);
    try {
      const response = await this.fetchFn(`${SEPIA_SEARCH_API_BASE}?${params.toString()}`, {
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
          errorReason: `PeerTube Sepia HTTP ${response.status}`,
        };
      }

      const payload = (await response.json()) as PeerTubeResponse;
      const videos = normalizePeerTubeItems(Array.isArray(payload.data) ? payload.data : [], request);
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
            : 'PeerTube request failed',
      };
    } finally {
      cleanup();
    }
  }
}
