import { detectIsVerticalVideo } from '../../shared/video-orientation.ts';
import {
  buildFallbackQueryTiers,
  createTimedAbortSignal,
  DEFAULT_MAX_DURATION_SECONDS,
  DEFAULT_MIN_DURATION_SECONDS,
  DEFAULT_PROVIDER_TIMEOUT_MS,
  FALLBACK_MAX_DURATION_SECONDS,
  type IVideoProvider,
  isDurationInRange,
  type NormalizedVideoCandidate,
  prioritizeShortFallbackCandidates,
  type ProviderSearchRequest,
  type ProviderSearchResult,
  sanitizeExternalVideoUrl,
  stripHtmlTags,
} from './types.ts';

const WIKIMEDIA_API_BASE = 'https://commons.wikimedia.org/w/api.php';
const WIKIMEDIA_ALLOWED_HOSTS = ['upload.wikimedia.org', 'commons.wikimedia.org'] as const;
const ALLOWED_VIDEO_MIMES = new Set(['video/webm', 'video/mp4', 'video/ogg']);

function isAllowedWikimediaVideoMime(mime: string, urlOrTitle: string): boolean {
  if (ALLOWED_VIDEO_MIMES.has(mime)) return true;
  if (mime === 'application/ogg' && /\.ogv(?:$|\?)/i.test(urlOrTitle)) return true;
  return false;
}

export interface WikimediaInfoEntry {
  url?: unknown;
  descriptionurl?: unknown;
  thumburl?: unknown;
  mime?: unknown;
  duration?: unknown;
  width?: unknown;
  height?: unknown;
  timestamp?: unknown;
  user?: unknown;
  extmetadata?: {
    ImageDescription?: { value?: unknown };
    ObjectName?: { value?: unknown };
    Artist?: { value?: unknown };
  };
}

export interface WikimediaPageEntry {
  pageid?: unknown;
  title?: unknown;
  videoinfo?: WikimediaInfoEntry[];
  imageinfo?: WikimediaInfoEntry[];
}

interface WikimediaQueryResponse {
  query?: {
    pages?: Record<string, WikimediaPageEntry>;
  };
}

function cleanFileTitle(rawTitle: string): string {
  return rawTitle
    .replace(/^File:/i, '')
    .replace(/\.(webm|mp4|ogv|ogg)$/i, '')
    .replace(/_/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeWikimediaPages(
  pages: Record<string, WikimediaPageEntry> | undefined,
  request: Pick<ProviderSearchRequest, 'userTargetLanguage' | 'minDurationSeconds' | 'maxDurationSeconds'>,
): NormalizedVideoCandidate[] {
  if (!pages || typeof pages !== 'object') return [];
  const minDur = Math.max(10, Math.floor(request.minDurationSeconds ?? DEFAULT_MIN_DURATION_SECONDS));
  const maxDur = Math.min(
    FALLBACK_MAX_DURATION_SECONDS,
    Math.max(minDur, Math.floor(request.maxDurationSeconds ?? FALLBACK_MAX_DURATION_SECONDS)),
  );
  const nowIso = new Date().toISOString();
  const results: NormalizedVideoCandidate[] = [];
  const seen = new Set<string>();

  for (const page of Object.values(pages)) {
    const infoList =
      Array.isArray(page.videoinfo) && page.videoinfo.length > 0
        ? page.videoinfo
        : Array.isArray(page.imageinfo) && page.imageinfo.length > 0
          ? page.imageinfo
          : [];
    const info = infoList[0];
    if (!info) continue;

    const mime = typeof info.mime === 'string' ? info.mime.trim().toLowerCase() : '';
    const rawUrlStr = typeof info.url === 'string' ? info.url : '';
    const rawTitleStr = typeof page.title === 'string' ? page.title : '';
    if (!isAllowedWikimediaVideoMime(mime, `${rawUrlStr} ${rawTitleStr}`)) continue;

    const duration = typeof info.duration === 'number' ? Math.round(info.duration) : Number(info.duration);
    if (!isDurationInRange(duration, minDur, maxDur)) continue;

    const directVideoUrl = sanitizeExternalVideoUrl(info.url, { allowedHosts: WIKIMEDIA_ALLOWED_HOSTS });
    if (!directVideoUrl) continue;

    const pageIdStr = String(page.pageid ?? '').trim();
    if (!/^\d+$/.test(pageIdStr)) continue;
    const externalVideoId = `wm-${pageIdStr}`;
    if (seen.has(externalVideoId)) continue;
    seen.add(externalVideoId);

    const rawPageTitle = typeof page.title === 'string' ? page.title : '';
    const metaTitle = stripHtmlTags(info.extmetadata?.ObjectName?.value, 180);
    const title = metaTitle.length >= 4 ? metaTitle : cleanFileTitle(rawPageTitle);
    if (title.length < 3) continue;

    const description = stripHtmlTags(info.extmetadata?.ImageDescription?.value, 800) || title;
    const artist = stripHtmlTags(info.extmetadata?.Artist?.value, 100);
    const channelTitle =
      artist || (typeof info.user === 'string' && info.user.trim()) || 'Wikimedia Commons';

    const externalUrl =
      sanitizeExternalVideoUrl(info.descriptionurl, { allowedHosts: WIKIMEDIA_ALLOWED_HOSTS }) ??
      `https://commons.wikimedia.org/wiki/?curid=${pageIdStr}`;
    const thumbnailUrl =
      sanitizeExternalVideoUrl(info.thumburl, { allowedHosts: WIKIMEDIA_ALLOWED_HOSTS }) ?? '';

    const publishedAt =
      typeof info.timestamp === 'string' && Number.isFinite(Date.parse(info.timestamp))
        ? new Date(info.timestamp).toISOString()
        : nowIso;

    const width =
      typeof info.width === 'number' && Number.isFinite(info.width) && info.width > 0
        ? Math.round(info.width)
        : undefined;
    const height =
      typeof info.height === 'number' && Number.isFinite(info.height) && info.height > 0
        ? Math.round(info.height)
        : undefined;
    const isVertical = detectIsVerticalVideo({
      urls: [directVideoUrl, externalUrl],
      title,
      width,
      height,
    });

    results.push({
      id: `wikimedia:${externalVideoId}`,
      provider: 'WIKIMEDIA',
      externalVideoId,
      title,
      description,
      channelId: `wm:${channelTitle.toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 48) || pageIdStr}`,
      channelTitle,
      thumbnailUrl,
      durationSeconds: duration,
      language: request.userTargetLanguage,
      publishedAt,
      viewCount: 0,
      likeCount: 0,
      defaultAudioLanguage: undefined,
      embeddable: true,
      externalUrl,
      directVideoUrl,
      isVertical,
      ...(width ? { width } : {}),
      ...(height ? { height } : {}),
      mimeType: mime,
      cachedAt: nowIso,
    });
  }

  return prioritizeShortFallbackCandidates(results, DEFAULT_MAX_DURATION_SECONDS);
}

export class WikimediaCommonsProvider implements IVideoProvider {
  public readonly id = 'wikimedia' as const;
  public readonly displayName = 'Wikimedia';
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;
  private readonly proxyUrl: string | null;

  constructor(options?: { fetchFn?: typeof fetch; timeoutMs?: number; proxyUrl?: string | null }) {
    this.fetchFn = options?.fetchFn ?? globalThis.fetch.bind(globalThis);
    this.timeoutMs = options?.timeoutMs ?? DEFAULT_PROVIDER_TIMEOUT_MS;
    const isBrowser = typeof window !== 'undefined' && typeof document !== 'undefined';
    this.proxyUrl =
      options?.proxyUrl !== undefined ? options.proxyUrl : isBrowser ? '/api/providers/wikimedia' : null;
  }

  private async fetchTierRaw(
    query: string,
    request: ProviderSearchRequest,
    limit: number,
  ): Promise<{
    pages: Record<string, WikimediaPageEntry> | undefined;
    status: ProviderSearchResult['status'];
    httpStatus?: number;
    errorReason?: string;
  }> {
    const params = new URLSearchParams({
      action: 'query',
      generator: 'search',
      gsrnamespace: '6',
      gsrsearch: `${query} filetype:video`,
      gsrlimit: String(limit),
      prop: 'videoinfo|imageinfo',
      iiprop: 'url|mime|duration|size|timestamp|user|extmetadata',
      viprop: 'url|mime|duration|size|timestamp|user|extmetadata',
      iiurlwidth: '720',
      viurlwidth: '720',
      format: 'json',
      origin: '*',
    });

    const { signal, cleanup, didTimeout } = createTimedAbortSignal(this.timeoutMs, request.signal);
    try {
      if (this.proxyUrl) {
        try {
          const proxyParams = new URLSearchParams({
            q: query,
            limit: String(limit),
          });
          const proxyRes = await this.fetchFn(`${this.proxyUrl}?${proxyParams.toString()}`, {
            method: 'GET',
            headers: { Accept: 'application/json' },
            signal,
          });
          if (proxyRes.ok) {
            const proxyJson = (await proxyRes.json()) as WikimediaQueryResponse;
            if (proxyJson.query?.pages) {
              return { pages: proxyJson.query.pages, status: 'ok' };
            }
          }
        } catch {
          // Fall through to direct fetch cleanly
        }
      }

      const response = await this.fetchFn(`${WIKIMEDIA_API_BASE}?${params.toString()}`, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'User-Agent': 'EduScroll/1.0 (https://eduscroll.app; educational-reels)',
        },
        signal,
      });

      if (!response.ok) {
        return {
          pages: undefined,
          status: response.status === 429 ? 'quota_exceeded' : 'error',
          httpStatus: response.status,
          errorReason: `Wikimedia HTTP ${response.status}`,
        };
      }

      const payload = (await response.json()) as WikimediaQueryResponse;
      const pages = payload.query?.pages;
      return {
        pages,
        status: pages && Object.keys(pages).length > 0 ? 'ok' : 'empty',
      };
    } catch (err) {
      return {
        pages: undefined,
        status: 'error',
        errorReason: didTimeout()
          ? `Timeout after ${this.timeoutMs}ms`
          : err instanceof Error
            ? err.message
            : 'Wikimedia Commons request failed',
      };
    } finally {
      cleanup();
    }
  }

  async search(request: ProviderSearchRequest): Promise<ProviderSearchResult> {
    if (request.signal?.aborted) {
      return { provider: this.id, videos: [], status: 'error', errorReason: 'Aborted' };
    }

    // Deduplicate query strings across tiers (Wikimedia has no API language param)
    const rawTiers = buildFallbackQueryTiers(request);
    const tiers: typeof rawTiers = [];
    const seenQ = new Set<string>();
    for (const t of rawTiers) {
      const key = t.query.toLowerCase();
      if (seenQ.has(key)) continue;
      seenQ.add(key);
      tiers.push(t);
    }
    if (tiers.length === 0) {
      return { provider: this.id, videos: [], status: 'empty' };
    }

    const minDur = Math.max(10, Math.floor(request.minDurationSeconds ?? DEFAULT_MIN_DURATION_SECONDS));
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

      const tierRes = await this.fetchTierRaw(tier.query, request, limit);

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

      const normalized = normalizeWikimediaPages(tierRes.pages, {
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
