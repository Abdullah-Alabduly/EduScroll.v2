import { Innertube } from 'youtubei.js';
import type { CanonicalVideo } from '../../../src/shared/contracts.ts';
import type { TargetLanguage } from '../../../src/shared/sequential-curation.ts';
import { detectIsVerticalVideo } from '../../../src/shared/video-orientation.ts';
import {
  CircuitBreaker,
  type CircuitBreakerSnapshot,
  DEFAULT_CIRCUIT_COOLDOWN_MS,
  isRateLimitOrBlockError,
  SerialJitterQueue,
  withTimeout,
} from './queue-and-circuit.ts';

// ============================================================================
// InnerTube Provider (youtubei.js) — Server-Only Metadata & Search Adapter
// Never downloads/deciphers base.js player streams (`retrieve_player: false`).
// ============================================================================

const SAFE_YOUTUBE_ID_REGEX = /^[a-zA-Z0-9_-]{11}$/;
const DEFAULT_INNERTUBE_TIMEOUT_MS = 8_000;

export interface InnerTubeSearchOptions {
  language: TargetLanguage;
  limit: number;
  preferShorts?: boolean;
  strictShortsOnly?: boolean;
  signal?: AbortSignal;
}

export interface InnerTubeSearchResult {
  videos: CanonicalVideo[];
  status: 'ok' | 'empty' | 'blocked' | 'error';
  errorReason?: string;
}

export interface InnerTubeClientLike {
  search(
    query: string,
    filters?: {
      type?: 'all' | 'video' | 'shorts' | 'channel' | 'playlist' | 'movie';
      duration?: 'all' | 'over_twenty_mins' | 'under_three_mins' | 'three_to_twenty_mins';
    },
  ): Promise<{ videos?: unknown[]; results?: unknown[] }>;
}

export interface InnerTubeProviderOptions {
  clientFactory?: () => Promise<InnerTubeClientLike>;
  queue?: SerialJitterQueue;
  circuitBreaker?: CircuitBreaker;
  timeoutMs?: number;
  env?: Record<string, string | undefined>;
  nowFn?: () => number;
}

function readTextValue(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (!value || typeof value !== 'object') return '';
  const rec = value as { text?: unknown; toString?: () => string };
  if (typeof rec.text === 'string' && rec.text.trim()) {
    return rec.text.trim();
  }
  if (typeof rec.toString === 'function') {
    const str = rec.toString();
    if (str && str !== '[object Object]') {
      return str.trim();
    }
  }
  return '';
}

export function parseDurationTextToSeconds(raw: string): number {
  const cleaned = raw.trim();
  if (!cleaned) return 0;
  // Support HH:MM:SS or MM:SS
  const colonMatch = cleaned.match(/^(?:(\d{1,2}):)?(\d{1,2}):(\d{2})$/);
  if (colonMatch) {
    const hours = Number(colonMatch[1] ?? 0);
    const mins = Number(colonMatch[2] ?? 0);
    const secs = Number(colonMatch[3] ?? 0);
    if (Number.isFinite(hours) && Number.isFinite(mins) && Number.isFinite(secs)) {
      return hours * 3600 + mins * 60 + secs;
    }
  }
  return 0;
}

export function parseViewCountText(raw: string): number {
  const normalized = raw.replace(/\u00a0/g, ' ').trim();
  if (!normalized) return 0;
  const compactMatch = normalized.match(/([\d.,]+)\s*([KMBkmb])\b/);
  if (compactMatch) {
    const base = Number.parseFloat(compactMatch[1]!.replace(/,/g, ''));
    const unit = compactMatch[2]!.toUpperCase();
    if (Number.isFinite(base)) {
      const mult = unit === 'B' ? 1_000_000_000 : unit === 'M' ? 1_000_000 : 1_000;
      return Math.max(0, Math.round(base * mult));
    }
  }
  const digitsOnly = normalized.replace(/[^\d]/g, '');
  if (!digitsOnly) return 0;
  const parsed = Number.parseInt(digitsOnly, 10);
  return Number.isFinite(parsed) ? Math.max(0, parsed) : 0;
}

export function parseRelativePublishedAt(raw: string, nowMs: number = Date.now()): string {
  const text = raw.trim();
  if (!text) return new Date(nowMs).toISOString();

  // Direct ISO or parseable absolute date
  if (/^\d{4}-\d{2}-\d{2}/.test(text)) {
    const ts = Date.parse(text);
    if (Number.isFinite(ts)) return new Date(ts).toISOString();
  }

  const relMatch = text.match(
    /(\d+)\s+(second|minute|hour|day|week|month|year)s?\s+ago/i,
  );
  if (relMatch) {
    const qty = Number.parseInt(relMatch[1]!, 10);
    const unit = relMatch[2]!.toLowerCase();
    const unitMs: Record<string, number> = {
      second: 1_000,
      minute: 60_000,
      hour: 3_600_000,
      day: 86_400_000,
      week: 7 * 86_400_000,
      month: 30 * 86_400_000,
      year: 365 * 86_400_000,
    };
    const delta = qty * (unitMs[unit] ?? 0);
    if (Number.isFinite(delta) && delta > 0) {
      return new Date(Math.max(0, nowMs - delta)).toISOString();
    }
  }

  return new Date(nowMs).toISOString();
}

function pickHttpsThumbnailUrl(thumbnails: unknown, videoId: string): string {
  if (Array.isArray(thumbnails)) {
    // Prefer widest/highest-resolution https thumbnail
    const sorted = [...thumbnails]
      .filter((t): t is { url?: unknown; width?: unknown } => Boolean(t && typeof t === 'object'))
      .sort((a, b) => (Number(b.width ?? 0) || 0) - (Number(a.width ?? 0) || 0));

    for (const thumb of sorted) {
      const rawUrl = typeof thumb.url === 'string' ? thumb.url.trim() : '';
      if (!rawUrl) continue;
      const normalized = rawUrl.startsWith('//') ? `https:${rawUrl}` : rawUrl;
      if (normalized.startsWith('https://')) {
        return normalized;
      }
    }
  }
  return `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
}

function collectRawVideoNodes(searchResponse: { videos?: unknown[]; results?: unknown[] }): unknown[] {
  const out: unknown[] = [];

  const pushNode = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    const rec = node as {
      type?: unknown;
      items?: unknown[];
      contents?: unknown[];
      content?: { items?: unknown[]; contents?: unknown[] };
    };
    // Unwrap Shelf / ReelShelf / RichShelf containers
    if (Array.isArray(rec.items)) {
      for (const child of rec.items) pushNode(child);
      return;
    }
    if (Array.isArray(rec.contents)) {
      for (const child of rec.contents) pushNode(child);
      return;
    }
    if (rec.content && Array.isArray(rec.content.items)) {
      for (const child of rec.content.items) pushNode(child);
      return;
    }
    if (rec.content && Array.isArray(rec.content.contents)) {
      for (const child of rec.content.contents) pushNode(child);
      return;
    }
    out.push(node);
  };

  if (Array.isArray(searchResponse.videos) && searchResponse.videos.length > 0) {
    for (const item of searchResponse.videos) pushNode(item);
  }
  if (Array.isArray(searchResponse.results)) {
    for (const item of searchResponse.results) pushNode(item);
  }
  return out;
}

function extractDescriptionFromNode(rec: Record<string, unknown>): string {
  const direct = readTextValue(rec.description_snippet);
  if (direct) return direct.slice(0, 600);

  if (typeof rec.description === 'string' && rec.description.trim()) {
    return rec.description.trim().slice(0, 600);
  }

  if (Array.isArray(rec.snippets)) {
    const joined = rec.snippets
      .map((s) => (s && typeof s === 'object' ? readTextValue((s as { text?: unknown }).text) : ''))
      .filter(Boolean)
      .join(' ')
      .trim();
    if (joined) return joined.slice(0, 600);
  }

  return '';
}

function extractEndpointUrl(ep: unknown): string {
  if (!ep || typeof ep !== 'object') return '';
  const obj = ep as { metadata?: { url?: unknown }; url?: unknown };
  return String(obj.metadata?.url ?? obj.url ?? '');
}

function extractVideoIdFromEndpoint(ep: unknown): string {
  if (!ep || typeof ep !== 'object') return '';
  const obj = ep as {
    payload?: { videoId?: unknown; video_id?: unknown };
    metadata?: { url?: unknown };
    url?: unknown;
  };
  if (typeof obj.payload?.videoId === 'string' && obj.payload.videoId.trim()) {
    return obj.payload.videoId.trim();
  }
  if (typeof obj.payload?.video_id === 'string' && obj.payload.video_id.trim()) {
    return obj.payload.video_id.trim();
  }
  const urlStr = extractEndpointUrl(ep);
  const shortsMatch = urlStr.match(/\/shorts\/([a-zA-Z0-9_-]{11})/);
  if (shortsMatch?.[1]) return shortsMatch[1];
  const watchMatch = urlStr.match(/[?&]v=([a-zA-Z0-9_-]{11})/);
  if (watchMatch?.[1]) return watchMatch[1];
  return '';
}

function extractVideoFromInnerTubeNode(
  node: unknown,
  language: TargetLanguage,
  nowMs: number,
): { video: CanonicalVideo; isShortsNode: boolean } | null {
  if (!node || typeof node !== 'object') return null;
  const rec = node as Record<string, unknown>;

  // Skip live streams & upcoming premieres
  if (rec.is_live === true || rec.is_upcoming === true) return null;

  const nodeType = typeof rec.type === 'string' ? rec.type : '';
  const entityId = typeof rec.entity_id === 'string' ? rec.entity_id.trim() : '';
  const entityIdMatch =
    /shorts|reel/i.test(`${nodeType} ${entityId}`)
      ? entityId.match(/([a-zA-Z0-9_-]{11})$/)
      : null;

  // Support standard Video, CompactVideo, GridVideo, ReelItem, and ShortsLockupView
  const rawId =
    (typeof rec.video_id === 'string' && rec.video_id) ||
    (typeof rec.id === 'string' && rec.id) ||
    extractVideoIdFromEndpoint(rec.on_tap_endpoint) ||
    extractVideoIdFromEndpoint(rec.on_tap) ||
    extractVideoIdFromEndpoint(rec.endpoint) ||
    extractVideoIdFromEndpoint(rec.inline_player_data) ||
    (entityIdMatch?.[1] ?? '');

  const videoId = rawId.trim();
  if (!SAFE_YOUTUBE_ID_REGEX.test(videoId)) return null;

  const overlayMeta =
    rec.overlay_metadata && typeof rec.overlay_metadata === 'object'
      ? (rec.overlay_metadata as { primary_text?: unknown; secondary_text?: unknown })
      : null;

  const title = readTextValue(rec.title) || readTextValue(overlayMeta?.primary_text);
  if (title.length < 2) return null;

  const authorObj =
    rec.author && typeof rec.author === 'object'
      ? (rec.author as { id?: unknown; name?: unknown })
      : null;
  const channelId =
    (typeof authorObj?.id === 'string' && authorObj.id.trim()) || 'unknown-channel';
  const channelTitle =
    (typeof authorObj?.name === 'string' && authorObj.name.trim()) ||
    readTextValue(rec.byline_text) ||
    'YouTube';

  const endpointUrl = extractEndpointUrl(rec.endpoint);
  const onTapUrl = extractEndpointUrl(rec.on_tap);
  const onTapEndpointUrl = extractEndpointUrl(rec.on_tap_endpoint);
  const inlinePlayerUrl = extractEndpointUrl(rec.inline_player_data);
  const rawNodeUrl = typeof rec.url === 'string' ? rec.url : '';

  const isShortsNode =
    /shorts|reel/i.test(nodeType) ||
    rec.is_short === true ||
    /shorts/i.test(entityId) ||
    /\/shorts\//i.test(`${rawNodeUrl} ${endpointUrl} ${onTapUrl} ${onTapEndpointUrl} ${inlinePlayerUrl}`);

  const durationObj =
    rec.duration && typeof rec.duration === 'object'
      ? (rec.duration as { seconds?: unknown; text?: unknown })
      : null;
  let durationSeconds =
    typeof durationObj?.seconds === 'number' && Number.isFinite(durationObj.seconds)
      ? Math.max(0, Math.round(durationObj.seconds))
      : 0;

  if (durationSeconds <= 0) {
    const durationText =
      (typeof durationObj?.text === 'string' ? durationObj.text : '') ||
      readTextValue(rec.length_text);
    durationSeconds = parseDurationTextToSeconds(durationText);
  }

  // ShortsLockupView / ReelItem often omits duration_seconds; treat as 55s short if explicitly a Shorts node
  if (durationSeconds <= 0 && isShortsNode) {
    durationSeconds = 55;
  }
  if (durationSeconds <= 0) return null;

  const viewText =
    readTextValue(rec.view_count) ||
    readTextValue(rec.short_view_count) ||
    readTextValue(rec.views) ||
    readTextValue(overlayMeta?.secondary_text);
  const viewCount = parseViewCountText(viewText);

  const publishedText = readTextValue(rec.published);
  const publishedAt = parseRelativePublishedAt(publishedText, nowMs);

  const thumbViewModelSources =
    rec.thumbnail_view_model && typeof rec.thumbnail_view_model === 'object'
      ? (rec.thumbnail_view_model as { image?: { sources?: unknown } }).image?.sources
      : undefined;
  const thumbnailUrl = pickHttpsThumbnailUrl(
    rec.thumbnails ?? rec.thumbnail ?? thumbViewModelSources,
    videoId,
  );
  const description = extractDescriptionFromNode(rec);

  const rawTags = Array.isArray(rec.tags)
    ? rec.tags.filter((t): t is string => typeof t === 'string')
    : [];
  const rawWidth =
    typeof rec.width === 'number' && Number.isFinite(rec.width) && rec.width > 0
      ? Math.round(rec.width)
      : undefined;
  const rawHeight =
    typeof rec.height === 'number' && Number.isFinite(rec.height) && rec.height > 0
      ? Math.round(rec.height)
      : undefined;

  const externalUrl = isShortsNode
    ? `https://www.youtube.com/shorts/${videoId}`
    : `https://www.youtube.com/watch?v=${videoId}`;

  const isVertical = detectIsVerticalVideo({
    urls: [externalUrl, rawNodeUrl, endpointUrl, onTapUrl, onTapEndpointUrl, inlinePlayerUrl],
    title,
    tags: rawTags,
    width: rawWidth,
    height: rawHeight,
    explicitIsVertical: isShortsNode,
  });

  const rawAudioLanguage =
    typeof rec.defaultAudioLanguage === 'string' && rec.defaultAudioLanguage.trim()
      ? rec.defaultAudioLanguage.trim()
      : typeof rec.default_audio_language === 'string' && rec.default_audio_language.trim()
        ? rec.default_audio_language.trim()
        : null;
  const rawDefaultLanguage =
    typeof rec.defaultLanguage === 'string' && rec.defaultLanguage.trim()
      ? rec.defaultLanguage.trim()
      : typeof rec.default_language === 'string' && rec.default_language.trim()
        ? rec.default_language.trim()
        : null;

  return {
    isShortsNode,
    video: {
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
      viewCount,
      likeCount: 0,
      defaultAudioLanguage: rawAudioLanguage,
      ...(rawDefaultLanguage ? { defaultLanguage: rawDefaultLanguage } : {}),
      ...(rawTags.length > 0 ? { tags: rawTags } : {}),
      embeddable: true,
      externalUrl,
      embedUrl: `https://www.youtube-nocookie.com/embed/${videoId}`,
      isVertical,
      ...(rawWidth ? { width: rawWidth } : {}),
      ...(rawHeight ? { height: rawHeight } : {}),
      cachedAt: new Date(nowMs).toISOString(),
    },
  };
}

export class InnerTubeProvider {
  private readonly clientFactory: () => Promise<InnerTubeClientLike>;
  private readonly queue: SerialJitterQueue;
  private readonly circuitBreaker: CircuitBreaker;
  private readonly timeoutMs: number;
  private readonly env: Record<string, string | undefined>;
  private readonly nowFn: () => number;

  private clientInstance: InnerTubeClientLike | null = null;
  private clientInitPromise: Promise<InnerTubeClientLike> | null = null;

  constructor(options: InnerTubeProviderOptions = {}) {
    this.clientFactory =
      options.clientFactory ??
      (async () =>
        (await Innertube.create({
          retrieve_player: false,
        })) as unknown as InnerTubeClientLike);
    this.queue = options.queue ?? new SerialJitterQueue({ minDelayMs: 800, maxDelayMs: 1500 });
    this.circuitBreaker =
      options.circuitBreaker ??
      new CircuitBreaker({
        cooldownMs: DEFAULT_CIRCUIT_COOLDOWN_MS,
        failureThreshold: 1,
        nowFn: options.nowFn,
      });
    this.timeoutMs = Math.max(100, Math.floor(options.timeoutMs ?? DEFAULT_INNERTUBE_TIMEOUT_MS));
    this.env = options.env ?? process.env;
    this.nowFn = options.nowFn ?? (() => Date.now());
  }

  public isCircuitOpen(): boolean {
    return this.circuitBreaker.isOpen();
  }

  public getCircuitSnapshot(): CircuitBreakerSnapshot {
    return this.circuitBreaker.getSnapshot();
  }

  public resetCircuit(): void {
    this.circuitBreaker.reset();
  }

  private async getClient(signal?: AbortSignal): Promise<InnerTubeClientLike> {
    if (this.clientInstance) return this.clientInstance;
    if (!this.clientInitPromise) {
      this.clientInitPromise = this.clientFactory()
        .then((client) => {
          this.clientInstance = client;
          return client;
        })
        .catch((err) => {
          this.clientInitPromise = null;
          throw err;
        });
    }
    return withTimeout(this.clientInitPromise, this.timeoutMs, 'InnerTube.create', signal);
  }

  public async search(
    query: string,
    options: InnerTubeSearchOptions,
  ): Promise<InnerTubeSearchResult> {
    const cleanQuery = query.trim();
    if (!cleanQuery) {
      return { videos: [], status: 'empty' };
    }

    // Safe test hook to verify circuit breaker + Invidious failover deterministically
    if (this.env.SIMULATE_INNERTUBE_BLOCK === 'true') {
      this.circuitBreaker.trip('SIMULATED_429_BLOCK');
      return {
        videos: [],
        status: 'blocked',
        errorReason: 'SIMULATED_429_BLOCK',
      };
    }

    if (this.circuitBreaker.isOpen()) {
      return {
        videos: [],
        status: 'blocked',
        errorReason: this.circuitBreaker.getSnapshot().lastTripReason ?? 'INNERTUBE_CIRCUIT_OPEN',
      };
    }

    const limit = Math.max(1, Math.min(25, Math.floor(options.limit || 10)));

    try {
      const response = await this.queue.enqueue(async () => {
        const client = await this.getClient(options.signal);
        const filters = options.strictShortsOnly
          ? ({ type: 'shorts', duration: 'under_three_mins' } as const)
          : options.preferShorts
            ? ({ type: 'video', duration: 'under_three_mins' } as const)
            : ({ type: 'video' } as const);

        return withTimeout(
          client.search(cleanQuery, filters),
          this.timeoutMs,
          'InnerTube.search',
          options.signal,
        );
      }, options.signal);

      const rawNodes = collectRawVideoNodes(response ?? {});
      const nowMs = this.nowFn();
      const seenIds = new Set<string>();
      const extracted: Array<{ video: CanonicalVideo; isShortsNode: boolean; order: number }> = [];

      for (const node of rawNodes) {
        const mapped = extractVideoFromInnerTubeNode(node, options.language, nowMs);
        if (!mapped || seenIds.has(mapped.video.externalVideoId)) continue;
        seenIds.add(mapped.video.externalVideoId);
        extracted.push({
          video: mapped.video,
          isShortsNode: mapped.isShortsNode,
          order: extracted.length,
        });
      }

      if (options.preferShorts || options.strictShortsOnly) {
        // Prioritize explicit ShortsLockupView/ReelItem nodes first, then other vertical videos,
        // preserving InnerTube relevance order within each tier.
        extracted.sort((a, b) => {
          const aShorts = a.isShortsNode ? 1 : 0;
          const bShorts = b.isShortsNode ? 1 : 0;
          if (bShorts !== aShorts) return bShorts - aShorts;
          const aVert = a.video.isVertical === true ? 1 : 0;
          const bVert = b.video.isVertical === true ? 1 : 0;
          if (bVert !== aVert) return bVert - aVert;
          return a.order - b.order;
        });
      }

      const videos = extracted.slice(0, limit).map((entry) => entry.video);

      this.circuitBreaker.recordSuccess();
      return {
        videos,
        status: videos.length > 0 ? 'ok' : 'empty',
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (isRateLimitOrBlockError(err)) {
        this.circuitBreaker.trip(`INNERTUBE_BLOCKED: ${message.slice(0, 120)}`);
        return {
          videos: [],
          status: 'blocked',
          errorReason: message.slice(0, 180),
        };
      }
      return {
        videos: [],
        status: 'error',
        errorReason: message.slice(0, 180),
      };
    }
  }
}
