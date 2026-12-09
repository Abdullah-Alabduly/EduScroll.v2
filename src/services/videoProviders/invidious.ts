import {
  buildFallbackQueryTiers,
  createTimedAbortSignal,
  DEFAULT_PROVIDER_TIMEOUT_MS,
  FALLBACK_MAX_DURATION_SECONDS,
  FALLBACK_MIN_DURATION_SECONDS,
  isDurationInRange,
  isPublicHttpsHost,
  type IVideoProvider,
  type NormalizedVideoCandidate,
  normalizeLanguageCode,
  prioritizeShortFallbackCandidates,
  type ProviderSearchRequest,
  type ProviderSearchResult,
  sanitizeExternalVideoUrl,
  stripHtmlTags,
} from './types.ts';

const YOUTUBE_ID_REGEX = /^[A-Za-z0-9_-]{11}$/;

const DEFAULT_INVIDIOUS_INSTANCES = [
  'https://inv.nadeko.net',
  'https://invidious.nerdvpn.de',
  'https://yewtu.be',
  'https://invidious.jing.rocks',
] as const;

interface RawInvidiousSearchItem {
  type?: string;
  videoId?: string;
  title?: string;
  description?: string;
  descriptionHtml?: string;
  author?: string;
  authorId?: string;
  lengthSeconds?: number;
  viewCount?: number;
  published?: number;
  liveNow?: boolean;
  isUpcoming?: boolean;
  videoThumbnails?: Array<{ quality?: string; url?: string; width?: number; height?: number }>;
}

function detectScriptLanguage(text: string, fallback: 'ar' | 'en' | 'ru'): 'ar' | 'en' | 'ru' {
  if (/[\u0600-\u06FF]{2,}/.test(text)) return 'ar';
  if (/[\u0400-\u04FF]{2,}/.test(text)) return 'ru';
  if (/[A-Za-z]{3,}/.test(text)) return 'en';
  return fallback;
}

export function normalizeInvidiousItems(
  items: unknown[],
  request: Pick<
    ProviderSearchRequest,
    'userTargetLanguage' | 'minDurationSeconds' | 'maxDurationSeconds'
  >,
): NormalizedVideoCandidate[] {
  const minDur = request.minDurationSeconds ?? FALLBACK_MIN_DURATION_SECONDS;
  const maxDur = request.maxDurationSeconds ?? FALLBACK_MAX_DURATION_SECONDS;
  const nowIso = new Date().toISOString();
  const normalized: NormalizedVideoCandidate[] = [];

  for (const raw of items) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as RawInvidiousSearchItem;
    if (item.type && item.type !== 'video') continue;
    if (item.liveNow || item.isUpcoming) continue;

    const videoId = typeof item.videoId === 'string' ? item.videoId.trim() : '';
    if (!YOUTUBE_ID_REGEX.test(videoId)) continue;

    const durationSeconds = Math.round(Number(item.lengthSeconds ?? 0));
    if (!isDurationInRange(durationSeconds, minDur, maxDur)) continue;

    const title = stripHtmlTags(String(item.title ?? '')).slice(0, 180);
    if (title.length < 3) continue;

    const description = stripHtmlTags(
      String(item.description ?? item.descriptionHtml ?? ''),
    ).slice(0, 800);
    const channelTitle = stripHtmlTags(String(item.author ?? 'YouTube Creator')).slice(0, 90) || 'YouTube Creator';
    const channelId =
      typeof item.authorId === 'string' && item.authorId.trim().length > 0
        ? item.authorId.trim().slice(0, 120)
        : `invidious:${channelTitle.toLowerCase().replace(/\s+/g, '-')}`;

    const bestThumb = Array.isArray(item.videoThumbnails)
      ? item.videoThumbnails.find((t) => t.quality === 'high' || t.quality === 'medium' || t.url)
      : undefined;
    const thumbnailUrl =
      sanitizeExternalVideoUrl(bestThumb?.url) ??
      `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;

    const publishedAt =
      typeof item.published === 'number' && Number.isFinite(item.published) && item.published > 0
        ? new Date(item.published * 1000).toISOString()
        : nowIso;

    const detectedLang = detectScriptLanguage(`${title} ${description.slice(0, 200)}`, request.userTargetLanguage);
    const language = normalizeLanguageCode(detectedLang, request.userTargetLanguage);
    const isShortHint = /#shorts?\b|\bshorts\b/i.test(`${title} ${description}`) || durationSeconds <= 62;

    normalized.push({
      id: `yt:${videoId}`,
      provider: 'YOUTUBE',
      externalVideoId: videoId,
      title,
      description,
      channelId,
      channelTitle,
      thumbnailUrl,
      durationSeconds,
      language,
      publishedAt,
      viewCount: Math.max(0, Math.round(Number(item.viewCount ?? 0))),
      likeCount: 0,
      defaultAudioLanguage: language,
      embeddable: true,
      externalUrl: isShortHint
        ? `https://www.youtube.com/shorts/${videoId}`
        : `https://www.youtube.com/watch?v=${videoId}`,
      isVertical: isShortHint,
      cachedAt: nowIso,
    });
  }

  return prioritizeShortFallbackCandidates(normalized);
}

export class InvidiousFallbackProvider implements IVideoProvider {
  public readonly id = 'invidious' as const;
  public readonly displayName = 'Invidious';

  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;
  private readonly instances: string[];

  constructor(options?: {
    fetchFn?: typeof fetch;
    timeoutMs?: number;
    instances?: string[];
  }) {
    this.fetchFn = options?.fetchFn ?? fetch;
    this.timeoutMs = options?.timeoutMs ?? Math.min(DEFAULT_PROVIDER_TIMEOUT_MS, 5_500);
    const configured = (options?.instances ?? [...DEFAULT_INVIDIOUS_INSTANCES]).filter((inst) => {
      try {
        return isPublicHttpsHost(new URL(inst));
      } catch {
        return false;
      }
    });
    this.instances = configured.length > 0 ? configured : [...DEFAULT_INVIDIOUS_INSTANCES];
  }

  public async search(request: ProviderSearchRequest): Promise<ProviderSearchResult> {
    const tiers = buildFallbackQueryTiers(request);
    if (tiers.length === 0) {
      return { provider: this.id, videos: [], status: 'empty' };
    }

    const limit = Math.min(20, Math.max(4, request.limit ?? 12));
    const collected: NormalizedVideoCandidate[] = [];
    const seenIds = new Set<string>();
    let lastErrorReason: string | undefined;
    let lastHttpStatus: number | undefined;
    let lastQueryUsed = tiers[0]!.query;
    let lastTierUsed: 'A' | 'B' | 'C' = tiers[0]!.tier;
    let anyInstanceSucceeded = false;

    for (const tier of tiers) {
      if (request.signal?.aborted) break;
      lastQueryUsed = tier.query;
      lastTierUsed = tier.tier;

      for (const instanceBase of this.instances) {
        if (request.signal?.aborted) break;
        const { signal, cleanup } = createTimedAbortSignal(this.timeoutMs, request.signal);
        try {
          const endpoint = new URL('/api/v1/search', instanceBase);
          endpoint.searchParams.set('q', tier.query);
          endpoint.searchParams.set('type', 'video');
          endpoint.searchParams.set('sort_by', 'relevance');
          if ((request.maxDurationSeconds ?? 240) <= 240) {
            endpoint.searchParams.set('duration', 'short');
          }

          const resp = await this.fetchFn(endpoint.toString(), {
            method: 'GET',
            headers: {
              Accept: 'application/json',
              'User-Agent': 'EduScroll/1.0 (Educational Curated Study Feed)',
            },
            signal,
          });

          if (!resp.ok) {
            lastHttpStatus = resp.status;
            lastErrorReason = `HTTP ${resp.status}`;
            continue;
          }

          const payload = (await resp.json()) as unknown;
          if (!Array.isArray(payload)) {
            lastErrorReason = 'Invalid Invidious JSON response';
            continue;
          }

          anyInstanceSucceeded = true;
          const normalized = normalizeInvidiousItems(payload, request);
          for (const v of normalized) {
            if (seenIds.has(v.externalVideoId)) continue;
            seenIds.add(v.externalVideoId);
            collected.push(v);
            if (collected.length >= limit) break;
          }
          // Got a healthy response from an Invidious instance for this tier -> stop rotating instances
          break;
        } catch (err) {
          lastErrorReason = err instanceof Error ? err.message : String(err);
        } finally {
          cleanup();
        }
      }

      if (collected.length >= 3) {
        break;
      }
    }

    if (collected.length > 0) {
      return {
        provider: this.id,
        videos: prioritizeShortFallbackCandidates(collected).slice(0, limit),
        status: 'ok',
        queryUsed: lastQueryUsed,
        tierUsed: lastTierUsed,
      };
    }

    if (anyInstanceSucceeded) {
      return {
        provider: this.id,
        videos: [],
        status: 'empty',
        queryUsed: lastQueryUsed,
        tierUsed: lastTierUsed,
      };
    }

    return {
      provider: this.id,
      videos: [],
      status: 'error',
      httpStatus: lastHttpStatus,
      errorReason: lastErrorReason ?? 'All Invidious instances unavailable',
      queryUsed: lastQueryUsed,
      tierUsed: lastTierUsed,
    };
  }
}
