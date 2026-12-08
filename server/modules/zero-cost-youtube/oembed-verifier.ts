import type { CanonicalVideo } from '../../../src/shared/contracts.ts';
import { detectIsVerticalVideo } from '../../../src/shared/video-orientation.ts';

// ============================================================================
// YouTube oEmbed Embeddability Verifier — Lightweight, Cached, Fail-Open
// Drops HTTP 401/403/404 (deleted/private/non-embeddable) videos while failing
// open on transient timeouts/network errors so Reels never stall.
// ============================================================================

const SAFE_YOUTUBE_ID_REGEX = /^[a-zA-Z0-9_-]{11}$/;
const DEFAULT_OEMBED_TIMEOUT_MS = 2_500;
const DEFAULT_OEMBED_CONCURRENCY = 4;
const DEFAULT_OEMBED_CACHE_TTL_MS = 6 * 3600 * 1000; // 6 hours
const MAX_CACHE_ENTRIES = 2_000;

interface CachedOEmbedEntry {
  embeddable: boolean;
  title?: string;
  authorName?: string;
  thumbnailUrl?: string;
  width?: number;
  height?: number;
  expiresAtMs: number;
}

export interface OEmbedVerifierOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  concurrency?: number;
  cacheTtlMs?: number;
  nowFn?: () => number;
}

export interface OEmbedBatchResult {
  verified: CanonicalVideo[];
  droppedCount: number;
  failOpenCount: number;
  cacheHitCount: number;
}

export class YouTubeOEmbedVerifier {
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly concurrency: number;
  private readonly cacheTtlMs: number;
  private readonly nowFn: () => number;
  private readonly cache = new Map<string, CachedOEmbedEntry>();

  constructor(options: OEmbedVerifierOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.timeoutMs = Math.max(50, Math.floor(options.timeoutMs ?? DEFAULT_OEMBED_TIMEOUT_MS));
    this.concurrency = Math.max(1, Math.min(8, Math.floor(options.concurrency ?? DEFAULT_OEMBED_CONCURRENCY)));
    this.cacheTtlMs = Math.max(1_000, Math.floor(options.cacheTtlMs ?? DEFAULT_OEMBED_CACHE_TTL_MS));
    this.nowFn = options.nowFn ?? (() => Date.now());
  }

  public clearCache(): void {
    this.cache.clear();
  }

  public getCacheSize(): number {
    return this.cache.size;
  }

  private getCached(videoId: string): CachedOEmbedEntry | null {
    const entry = this.cache.get(videoId);
    if (!entry) return null;
    if (this.nowFn() >= entry.expiresAtMs) {
      this.cache.delete(videoId);
      return null;
    }
    return entry;
  }

  private setCached(videoId: string, entry: Omit<CachedOEmbedEntry, 'expiresAtMs'>): void {
    if (this.cache.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey) this.cache.delete(oldestKey);
    }
    this.cache.set(videoId, {
      ...entry,
      expiresAtMs: this.nowFn() + this.cacheTtlMs,
    });
  }

  private applyEnrichment(video: CanonicalVideo, entry: CachedOEmbedEntry): CanonicalVideo {
    const nextTitle =
      (!video.title || video.title.trim().length < 2) && entry.title
        ? entry.title
        : video.title;
    const nextChannel =
      (!video.channelTitle || video.channelTitle.trim() === '' || video.channelTitle === 'YouTube') &&
      entry.authorName
        ? entry.authorName
        : video.channelTitle;
    const nextThumb =
      (!video.thumbnailUrl || !video.thumbnailUrl.startsWith('https://')) &&
      entry.thumbnailUrl &&
      entry.thumbnailUrl.startsWith('https://')
        ? entry.thumbnailUrl
        : video.thumbnailUrl;

    const width = entry.width ?? video.width;
    const height = entry.height ?? video.height;
    const isVertical = detectIsVerticalVideo({
      urls: [video.externalUrl, video.embedUrl, video.directVideoUrl],
      title: nextTitle,
      width,
      height,
      explicitIsVertical: video.isVertical === true,
    });

    if (
      nextTitle === video.title &&
      nextChannel === video.channelTitle &&
      nextThumb === video.thumbnailUrl &&
      video.isVertical === isVertical &&
      video.width === width &&
      video.height === height
    ) {
      return video;
    }
    return {
      ...video,
      title: nextTitle,
      channelTitle: nextChannel,
      thumbnailUrl: nextThumb,
      isVertical,
      ...(typeof width === 'number' ? { width } : {}),
      ...(typeof height === 'number' ? { height } : {}),
    };
  }

  private async verifySingle(
    video: CanonicalVideo,
    signal?: AbortSignal,
  ): Promise<{ keep: boolean; video: CanonicalVideo; failOpen: boolean; cacheHit: boolean }> {
    const videoId = video.externalVideoId.trim();
    if (!SAFE_YOUTUBE_ID_REGEX.test(videoId)) {
      return { keep: false, video, failOpen: false, cacheHit: false };
    }

    const cached = this.getCached(videoId);
    if (cached) {
      return {
        keep: cached.embeddable,
        video: cached.embeddable ? this.applyEnrichment(video, cached) : video,
        failOpen: false,
        cacheHit: true,
      };
    }

    const watchUrl = `https://www.youtube.com/watch?v=${videoId}`;
    const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(watchUrl)}&format=json`;

    const controller = new AbortController();
    const onParentAbort = () => controller.abort(signal?.reason);
    signal?.addEventListener('abort', onParentAbort, { once: true });
    const timer = setTimeout(() => controller.abort(new Error('OEMBED_TIMEOUT')), this.timeoutMs);

    try {
      const res = await this.fetchImpl(oembedUrl, {
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });

      if (res.status === 401 || res.status === 403 || res.status === 404) {
        this.setCached(videoId, { embeddable: false });
        return { keep: false, video, failOpen: false, cacheHit: false };
      }

      if (!res.ok) {
        // Transient 5xx / 429 -> fail open without caching negative status
        return { keep: true, video, failOpen: true, cacheHit: false };
      }

      let title: string | undefined;
      let authorName: string | undefined;
      let thumbnailUrl: string | undefined;
      let width: number | undefined;
      let height: number | undefined;

      try {
        const json = (await res.json()) as {
          title?: unknown;
          author_name?: unknown;
          thumbnail_url?: unknown;
          width?: unknown;
          height?: unknown;
        };
        if (typeof json.title === 'string' && json.title.trim()) {
          title = json.title.trim();
        }
        if (typeof json.author_name === 'string' && json.author_name.trim()) {
          authorName = json.author_name.trim();
        }
        if (typeof json.thumbnail_url === 'string' && json.thumbnail_url.trim().startsWith('https://')) {
          thumbnailUrl = json.thumbnail_url.trim();
        }
        if (typeof json.width === 'number' && Number.isFinite(json.width) && json.width > 0) {
          width = Math.round(json.width);
        }
        if (typeof json.height === 'number' && Number.isFinite(json.height) && json.height > 0) {
          height = Math.round(json.height);
        }
      } catch {
        // Malformed body on 200 -> still embeddable
      }

      const entry: CachedOEmbedEntry = {
        embeddable: true,
        title,
        authorName,
        thumbnailUrl,
        width,
        height,
        expiresAtMs: this.nowFn() + this.cacheTtlMs,
      };
      this.setCached(videoId, {
        embeddable: true,
        title,
        authorName,
        thumbnailUrl,
        width,
        height,
      });

      return {
        keep: true,
        video: this.applyEnrichment(video, entry),
        failOpen: false,
        cacheHit: false,
      };
    } catch {
      // Fail-open on transient network/timeout errors so valid search results are never lost
      return { keep: true, video, failOpen: true, cacheHit: false };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onParentAbort);
    }
  }

  public async verifyBatch(
    videos: CanonicalVideo[],
    options?: { maxToVerify?: number; signal?: AbortSignal },
  ): Promise<OEmbedBatchResult> {
    if (videos.length === 0) {
      return { verified: [], droppedCount: 0, failOpenCount: 0, cacheHitCount: 0 };
    }

    const maxToVerify = Math.max(1, Math.min(12, Math.floor(options?.maxToVerify ?? 12)));
    const batch = videos.slice(0, maxToVerify);
    const results = new Array<{ keep: boolean; video: CanonicalVideo; failOpen: boolean; cacheHit: boolean }>(
      batch.length,
    );

    let cursor = 0;
    const workerCount = Math.min(this.concurrency, batch.length);

    const worker = async () => {
      while (cursor < batch.length) {
        const idx = cursor;
        cursor += 1;
        results[idx] = await this.verifySingle(batch[idx]!, options?.signal);
      }
    };

    await Promise.all(Array.from({ length: workerCount }, () => worker()));

    const verified: CanonicalVideo[] = [];
    let droppedCount = 0;
    let failOpenCount = 0;
    let cacheHitCount = 0;

    for (const r of results) {
      if (!r) continue;
      if (r.cacheHit) cacheHitCount += 1;
      if (r.failOpen) failOpenCount += 1;
      if (r.keep) {
        verified.push(r.video);
      } else {
        droppedCount += 1;
      }
    }

    return {
      verified,
      droppedCount,
      failOpenCount,
      cacheHitCount,
    };
  }
}
