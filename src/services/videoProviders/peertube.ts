import { detectIsVerticalVideo } from '../../shared/video-orientation.ts';
import {
  buildFallbackQueryTiers,
  createTimedAbortSignal,
  DEFAULT_MAX_DURATION_SECONDS,
  DEFAULT_PROVIDER_TIMEOUT_MS,
  FALLBACK_MAX_DURATION_SECONDS,
  FALLBACK_MIN_DURATION_SECONDS,
  isPublicHttpsHost,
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

const SEPIA_SEARCH_API_BASE = 'https://sepiasearch.org/api/v1/search/videos';

export interface PeerTubeRawItem {
  uuid?: unknown;
  shortUUID?: unknown;
  name?: unknown;
  description?: unknown;
  truncatedDescription?: unknown;
  duration?: unknown;
  embedPath?: unknown;
  url?: unknown;
  thumbnailUrl?: unknown;
  thumbnailPath?: unknown;
  previewPath?: unknown;
  views?: unknown;
  likes?: unknown;
  nsfw?: unknown;
  isLive?: unknown;
  publishedAt?: unknown;
  aspectRatio?: unknown;
  width?: unknown;
  height?: unknown;
  tags?: unknown;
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
  const minDur = Math.max(10, Math.floor(request.minDurationSeconds ?? FALLBACK_MIN_DURATION_SECONDS));
  const maxDur = Math.min(
    FALLBACK_MAX_DURATION_SECONDS,
    Math.max(minDur, Math.floor(request.maxDurationSeconds ?? FALLBACK_MAX_DURATION_SECONDS)),
  );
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
      (typeof item.thumbnailPath === 'string' && item.thumbnailPath.startsWith('/')
        ? sanitizeExternalVideoUrl(`https://${rawHost}${item.thumbnailPath}`)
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
    const hasExplicitLang = typeof langRaw === 'string' && langRaw.trim().length >= 2;
    const lang = hasExplicitLang
      ? normalizeLanguageCode(langRaw, request.userTargetLanguage)
      : request.userTargetLanguage;

    const viewCount =
      typeof item.views === 'number' && Number.isFinite(item.views) ? Math.max(0, Math.floor(item.views)) : 0;
    const likeCount =
      typeof item.likes === 'number' && Number.isFinite(item.likes) ? Math.max(0, Math.floor(item.likes)) : 0;

    const publishedAt =
      typeof item.publishedAt === 'string' && Number.isFinite(Date.parse(item.publishedAt))
        ? new Date(item.publishedAt).toISOString()
        : nowIso;

    const aspectRatio =
      typeof item.aspectRatio === 'number' && Number.isFinite(item.aspectRatio) && item.aspectRatio > 0
        ? item.aspectRatio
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
      urls: [safeExternalUrl, safeEmbedUrl],
      title,
      tags,
      width,
      height,
      aspectRatio,
    });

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
      defaultAudioLanguage: hasExplicitLang ? lang : undefined,
      embeddable: true,
      externalUrl: safeExternalUrl,
      embedUrl: safeEmbedUrl,
      isVertical,
      ...(width ? { width } : {}),
      ...(height ? { height } : {}),
      cachedAt: nowIso,
    });
  }

  return prioritizeShortFallbackCandidates(results, DEFAULT_MAX_DURATION_SECONDS);
}

export class PeerTubeProvider implements IVideoProvider {
  public readonly id = 'peertube' as const;
  public readonly displayName = 'PeerTube';
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;
  private readonly proxyUrl: string | null;

  constructor(options?: { fetchFn?: typeof fetch; timeoutMs?: number; proxyUrl?: string | null }) {
    this.fetchFn = options?.fetchFn ?? globalThis.fetch.bind(globalThis);
    this.timeoutMs = options?.timeoutMs ?? DEFAULT_PROVIDER_TIMEOUT_MS;
    const isBrowser = typeof window !== 'undefined' && typeof document !== 'undefined';
    this.proxyUrl =
      options?.proxyUrl !== undefined ? options.proxyUrl : isBrowser ? '/api/providers/peertube' : null;
  }

  private async fetchTierRaw(
    query: string,
    useLanguageParam: boolean,
    request: ProviderSearchRequest,
    minDur: number,
    maxDur: number,
    count: number,
  ): Promise<{
    items: PeerTubeRawItem[];
    status: ProviderSearchResult['status'];
    httpStatus?: number;
    errorReason?: string;
  }> {
    const params = new URLSearchParams({
      search: query,
      durationMin: String(minDur),
      durationMax: String(maxDur),
      nsfw: 'false',
      count: String(count),
      sort: '-match',
    });
    if (useLanguageParam) {
      params.set('languageOneOf', request.userTargetLanguage);
    }

    const { signal, cleanup, didTimeout } = createTimedAbortSignal(this.timeoutMs, request.signal);
    try {
      if (this.proxyUrl) {
        try {
          const proxyParams = new URLSearchParams({
            q: query,
            lang: request.userTargetLanguage,
            omitLang: useLanguageParam ? '0' : '1',
            minDuration: String(minDur),
            maxDuration: String(maxDur),
            limit: String(count),
          });
          const proxyRes = await this.fetchFn(`${this.proxyUrl}?${proxyParams.toString()}`, {
            method: 'GET',
            headers: { Accept: 'application/json' },
            signal,
          });
          if (proxyRes.ok) {
            const proxyJson = (await proxyRes.json()) as { data?: PeerTubeRawItem[] };
            if (Array.isArray(proxyJson.data)) {
              return { items: proxyJson.data, status: proxyJson.data.length > 0 ? 'ok' : 'empty' };
            }
          }
        } catch {
          // Fall through cleanly to direct fetch
        }
      }

      const response = await this.fetchFn(`${SEPIA_SEARCH_API_BASE}?${params.toString()}`, {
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
          errorReason: `PeerTube Sepia HTTP ${response.status}`,
        };
      }

      const payload = (await response.json()) as PeerTubeResponse;
      const data = Array.isArray(payload.data) ? payload.data : [];
      return { items: data, status: data.length > 0 ? 'ok' : 'empty' };
    } catch (err) {
      return {
        items: [],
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
    const count = Math.max(1, Math.min(15, Math.floor(request.limit ?? 12)));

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
        count,
      );

      if (tierRes.status === 'error' || tierRes.status === 'quota_exceeded') {
        lastErrorStatus = tierRes.status;
        lastErrorReason = tierRes.errorReason;
        lastHttpStatus = tierRes.httpStatus;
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

      const normalized = normalizePeerTubeItems(tierRes.items, {
        userTargetLanguage: request.userTargetLanguage,
        minDurationSeconds: minDur,
        maxDurationSeconds: maxDur,
      });

      for (const video of normalized) {
        if (seenIds.has(video.externalVideoId)) continue;
        seenIds.add(video.externalVideoId);
        collected.push(video);
      }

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
