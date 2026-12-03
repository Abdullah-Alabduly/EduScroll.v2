import {
  buildProviderSearchQuery,
  createTimedAbortSignal,
  DEFAULT_MAX_DURATION_SECONDS,
  DEFAULT_MIN_DURATION_SECONDS,
  DEFAULT_PROVIDER_TIMEOUT_MS,
  type IVideoProvider,
  isDurationInRange,
  type NormalizedVideoCandidate,
  type ProviderSearchRequest,
  type ProviderSearchResult,
  sanitizeExternalVideoUrl,
  stripHtmlTags,
} from './types.js';

const WIKIMEDIA_API_BASE = 'https://commons.wikimedia.org/w/api.php';
const WIKIMEDIA_ALLOWED_HOSTS = ['upload.wikimedia.org', 'commons.wikimedia.org'] as const;
const ALLOWED_VIDEO_MIMES = new Set(['video/webm', 'video/mp4', 'video/ogg']);

interface WikimediaInfoEntry {
  url?: unknown;
  descriptionurl?: unknown;
  thumburl?: unknown;
  mime?: unknown;
  duration?: unknown;
  timestamp?: unknown;
  user?: unknown;
  extmetadata?: {
    ImageDescription?: { value?: unknown };
    ObjectName?: { value?: unknown };
    Artist?: { value?: unknown };
  };
}

interface WikimediaPageEntry {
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
  const maxDur = Math.min(300, Math.max(minDur, Math.floor(request.maxDurationSeconds ?? DEFAULT_MAX_DURATION_SECONDS)));
  const nowIso = new Date().toISOString();
  const results: NormalizedVideoCandidate[] = [];
  const seen = new Set<string>();

  for (const page of Object.values(pages)) {
    const infoList = Array.isArray(page.videoinfo) && page.videoinfo.length > 0
      ? page.videoinfo
      : Array.isArray(page.imageinfo) && page.imageinfo.length > 0
        ? page.imageinfo
        : [];
    const info = infoList[0];
    if (!info) continue;

    const mime = typeof info.mime === 'string' ? info.mime.trim().toLowerCase() : '';
    if (!ALLOWED_VIDEO_MIMES.has(mime)) continue;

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
      artist ||
      (typeof info.user === 'string' && info.user.trim()) ||
      'Wikimedia Commons';

    const externalUrl =
      sanitizeExternalVideoUrl(info.descriptionurl, { allowedHosts: WIKIMEDIA_ALLOWED_HOSTS }) ??
      `https://commons.wikimedia.org/wiki/?curid=${pageIdStr}`;
    const thumbnailUrl =
      sanitizeExternalVideoUrl(info.thumburl, { allowedHosts: WIKIMEDIA_ALLOWED_HOSTS }) ?? '';

    const publishedAt =
      typeof info.timestamp === 'string' && Number.isFinite(Date.parse(info.timestamp))
        ? new Date(info.timestamp).toISOString()
        : nowIso;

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
      defaultAudioLanguage: request.userTargetLanguage,
      embeddable: true,
      externalUrl,
      directVideoUrl,
      mimeType: mime,
      cachedAt: nowIso,
    });
  }

  return results;
}

export class WikimediaCommonsProvider implements IVideoProvider {
  public readonly id = 'wikimedia' as const;
  public readonly displayName = 'Wikimedia';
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

    const limit = Math.max(1, Math.min(15, Math.floor(request.limit ?? 10)));
    const params = new URLSearchParams({
      action: 'query',
      generator: 'search',
      gsrnamespace: '6',
      gsrsearch: `${query} filetype:video`,
      gsrlimit: String(limit),
      prop: 'videoinfo',
      viprop: 'url|mime|size|timestamp|user|extmetadata',
      viurlwidth: '720',
      format: 'json',
      origin: '*',
    });

    const { signal, cleanup, didTimeout } = createTimedAbortSignal(this.timeoutMs, request.signal);
    try {
      const response = await this.fetchFn(`${WIKIMEDIA_API_BASE}?${params.toString()}`, {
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
          errorReason: `Wikimedia HTTP ${response.status}`,
        };
      }

      const payload = (await response.json()) as WikimediaQueryResponse;
      const videos = normalizeWikimediaPages(payload.query?.pages, request);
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
            : 'Wikimedia Commons request failed',
      };
    } finally {
      cleanup();
    }
  }
}
