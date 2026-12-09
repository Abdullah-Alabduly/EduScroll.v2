import type { CanonicalVideo } from '../../../src/shared/contracts.ts';
import type { TargetLanguage } from '../../../src/shared/sequential-curation.ts';
import { detectIsVerticalVideo } from '../../../src/shared/video-orientation.ts';
import {
  CircuitBreaker,
  type CircuitBreakerSnapshot,
  DEFAULT_CIRCUIT_COOLDOWN_MS,
} from './queue-and-circuit.ts';

// ============================================================================
// Invidious Multi-Instance Pool Provider — Server-Only Zero-Cost YouTube Backup
// Supports INVIDIOUS_INSTANCES priority override, dynamic live registry fetch
// (2s timeout, 12h in-memory cache), 1.8s per-instance timeout, max 2 attempts
// per search, and per-instance 15-minute CircuitBreaker.
// ============================================================================

const SAFE_YOUTUBE_ID_REGEX = /^[a-zA-Z0-9_-]{11}$/;
export const DEFAULT_INVIDIOUS_TIMEOUT_MS = 1_800;
export const REGISTRY_FETCH_TIMEOUT_MS = 2_000;
const INSTANCE_REFRESH_TTL_MS = 12 * 3600 * 1000; // 12 hours
export const DEFAULT_MAX_INSTANCES_PER_SEARCH = 2;
const INSTANCES_REGISTRY_URL = 'https://api.invidious.io/instances.json?sort_by=health';

export const DEFAULT_INVIDIOUS_INSTANCES: readonly string[] = [
  'https://inv.nadeko.net',
  'https://invidious.nerdvpn.de',
] as const;

export interface InvidiousSearchOptions {
  language: TargetLanguage;
  limit: number;
  preferShorts?: boolean;
  strictShortsOnly?: boolean;
  signal?: AbortSignal;
}

export interface InvidiousSearchResult {
  videos: CanonicalVideo[];
  status: 'ok' | 'empty' | 'blocked';
  instanceUsed?: string;
  attemptedInstances: string[];
  errorReason?: string;
}

export interface InvidiousProviderOptions {
  instances?: readonly string[];
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  registryTimeoutMs?: number;
  maxInstancesPerSearch?: number;
  cooldownMs?: number;
  enableRemoteRefresh?: boolean;
  nowFn?: () => number;
}

interface InvidiousRawVideo {
  type?: unknown;
  videoId?: unknown;
  title?: unknown;
  description?: unknown;
  author?: unknown;
  authorId?: unknown;
  lengthSeconds?: unknown;
  viewCount?: unknown;
  published?: unknown;
  liveNow?: unknown;
  isUpcoming?: unknown;
  url?: unknown;
  keywords?: unknown;
  width?: unknown;
  height?: unknown;
  videoThumbnails?: Array<{
    quality?: unknown;
    url?: unknown;
    width?: unknown;
  }>;
}

const PRIVATE_IPV4_PATTERNS = [
  /^127\./,
  /^10\./,
  /^0\./,
  /^169\.254\./,
  /^192\.168\./,
  /^172\.(1[6-9]|2\d|3[0-1])\./,
  /^100\.(6[4-9]|[7-9]\d|1[0-1]\d|12[0-7])\./,
];

function sanitizePublicHttpsOrigin(raw: string): string | null {
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password) return null;
    const host = parsed.hostname.toLowerCase();
    if (!host || !host.includes('.') || host.includes(':')) return null;
    if (
      host === 'localhost' ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      host.endsWith('.localhost')
    ) {
      return null;
    }
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) && PRIVATE_IPV4_PATTERNS.some((re) => re.test(host))) {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

function parseEnvInvidiousInstances(env?: Record<string, string | undefined>): string[] {
  const raw = (env?.INVIDIOUS_INSTANCES ?? '').trim();
  if (!raw) return [];
  const parsed: string[] = [];
  for (const entry of raw.split(',')) {
    const safe = sanitizePublicHttpsOrigin(entry);
    if (safe && !parsed.includes(safe)) {
      parsed.push(safe);
    }
  }
  return parsed;
}

function pickThumbnailUrl(
  thumbnails: InvidiousRawVideo['videoThumbnails'],
  instanceOrigin: string,
  videoId: string,
): string {
  if (Array.isArray(thumbnails)) {
    const preferredOrder = ['high', 'medium', 'sddefault', 'maxresdefault', 'default'];
    for (const quality of preferredOrder) {
      const match = thumbnails.find((t) => t?.quality === quality && typeof t.url === 'string');
      if (match && typeof match.url === 'string') {
        const raw = match.url.trim();
        if (raw.startsWith('https://i.ytimg.com/') || raw.startsWith('https://')) {
          return raw;
        }
        if (raw.startsWith('/')) {
          return `${instanceOrigin}${raw}`;
        }
      }
    }
  }
  return `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
}

function mapInvidiousItems(
  rawItems: unknown,
  instanceOrigin: string,
  language: TargetLanguage,
  limit: number,
  nowMs: number,
  preferVerticalFirst: boolean = false,
): CanonicalVideo[] {
  if (!Array.isArray(rawItems)) return [];
  const seenIds = new Set<string>();
  const videos: CanonicalVideo[] = [];

  for (const item of rawItems) {
    if (!item || typeof item !== 'object') continue;
    const raw = item as InvidiousRawVideo;
    if (raw.type && raw.type !== 'video') continue;
    if (raw.liveNow === true || raw.isUpcoming === true) continue;

    const videoId = typeof raw.videoId === 'string' ? raw.videoId.trim() : '';
    if (!SAFE_YOUTUBE_ID_REGEX.test(videoId) || seenIds.has(videoId)) continue;

    const title = typeof raw.title === 'string' ? raw.title.trim() : '';
    const channelTitle = typeof raw.author === 'string' ? raw.author.trim() : '';
    if (title.length < 2 || channelTitle.length < 1) continue;

    const durationSeconds =
      typeof raw.lengthSeconds === 'number' && Number.isFinite(raw.lengthSeconds)
        ? Math.max(0, Math.round(raw.lengthSeconds))
        : 0;
    if (durationSeconds <= 0) continue;

    const publishedSec =
      typeof raw.published === 'number' && Number.isFinite(raw.published) && raw.published > 0
        ? raw.published
        : null;
    const publishedAt = publishedSec
      ? new Date(publishedSec * 1000).toISOString()
      : new Date(nowMs).toISOString();

    const viewCount =
      typeof raw.viewCount === 'number' && Number.isFinite(raw.viewCount)
        ? Math.max(0, Math.round(raw.viewCount))
        : 0;

    const description =
      typeof raw.description === 'string' ? raw.description.trim().slice(0, 600) : '';
    const channelId =
      typeof raw.authorId === 'string' && raw.authorId.trim()
        ? raw.authorId.trim()
        : 'unknown-channel';

    const rawUrl = typeof raw.url === 'string' ? raw.url : '';
    const rawTags = Array.isArray(raw.keywords)
      ? raw.keywords.filter((t): t is string => typeof t === 'string')
      : [];
    const width =
      typeof raw.width === 'number' && Number.isFinite(raw.width) && raw.width > 0
        ? Math.round(raw.width)
        : undefined;
    const height =
      typeof raw.height === 'number' && Number.isFinite(raw.height) && raw.height > 0
        ? Math.round(raw.height)
        : undefined;
    const isShortUrl = /\/shorts\//i.test(rawUrl);
    const externalUrl = isShortUrl
      ? `https://www.youtube.com/shorts/${videoId}`
      : `https://www.youtube.com/watch?v=${videoId}`;
    const isVertical = detectIsVerticalVideo({
      urls: [externalUrl, rawUrl],
      title,
      tags: rawTags,
      width,
      height,
    });

    const rawAudioLanguage =
      typeof (raw as { defaultAudioLanguage?: unknown }).defaultAudioLanguage === 'string' &&
      (raw as { defaultAudioLanguage: string }).defaultAudioLanguage.trim()
        ? (raw as { defaultAudioLanguage: string }).defaultAudioLanguage.trim()
        : null;
    const rawDefaultLanguage =
      typeof (raw as { defaultLanguage?: unknown }).defaultLanguage === 'string' &&
      (raw as { defaultLanguage: string }).defaultLanguage.trim()
        ? (raw as { defaultLanguage: string }).defaultLanguage.trim()
        : null;

    seenIds.add(videoId);
    videos.push({
      id: `yt:${videoId}`,
      provider: 'YOUTUBE',
      externalVideoId: videoId,
      title,
      description,
      channelId,
      channelTitle,
      thumbnailUrl: pickThumbnailUrl(raw.videoThumbnails, instanceOrigin, videoId),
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
      ...(width ? { width } : {}),
      ...(height ? { height } : {}),
      cachedAt: new Date(nowMs).toISOString(),
    });

    if (!preferVerticalFirst && videos.length >= limit) break;
  }

  if (preferVerticalFirst) {
    videos.sort((a, b) => (b.isVertical === true ? 1 : 0) - (a.isVertical === true ? 1 : 0));
    return videos.slice(0, limit);
  }

  return videos;
}

export class InvidiousProvider {
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly registryTimeoutMs: number;
  private readonly maxInstancesPerSearch: number;
  private readonly cooldownMs: number;
  private readonly enableRemoteRefresh: boolean;
  private readonly nowFn: () => number;
  private readonly priorityEnvInstances: string[];

  private instances: string[];
  private readonly circuits = new Map<string, CircuitBreaker>();
  private roundRobinCursor = 0;
  private lastRefreshAtMs = 0;
  private refreshInFlight: Promise<void> | null = null;

  constructor(options: InvidiousProviderOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.timeoutMs = Math.max(100, Math.floor(options.timeoutMs ?? DEFAULT_INVIDIOUS_TIMEOUT_MS));
    this.registryTimeoutMs = Math.max(
      100,
      Math.floor(options.registryTimeoutMs ?? REGISTRY_FETCH_TIMEOUT_MS),
    );
    this.maxInstancesPerSearch = Math.max(
      1,
      Math.min(5, Math.floor(options.maxInstancesPerSearch ?? DEFAULT_MAX_INSTANCES_PER_SEARCH)),
    );
    this.cooldownMs = Math.max(1, Math.floor(options.cooldownMs ?? DEFAULT_CIRCUIT_COOLDOWN_MS));
    this.nowFn = options.nowFn ?? (() => Date.now());

    const envInstances = parseEnvInvidiousInstances(options.env ?? process.env);
    this.priorityEnvInstances = envInstances;

    const explicitInstances = options.instances
      ? options.instances
          .map(sanitizePublicHttpsOrigin)
          .filter((u): u is string => Boolean(u))
      : [];

    this.enableRemoteRefresh =
      options.enableRemoteRefresh ?? (!options.instances && envInstances.length === 0);

    const initialPool =
      explicitInstances.length > 0
        ? explicitInstances
        : envInstances.length > 0
          ? Array.from(new Set([...envInstances, ...DEFAULT_INVIDIOUS_INSTANCES]))
          : [...DEFAULT_INVIDIOUS_INSTANCES];

    this.instances =
      initialPool.length > 0 ? Array.from(new Set(initialPool)) : [...DEFAULT_INVIDIOUS_INSTANCES];

    for (const origin of this.instances) {
      this.getOrCreateCircuit(origin);
    }
  }

  private getOrCreateCircuit(origin: string): CircuitBreaker {
    let cb = this.circuits.get(origin);
    if (!cb) {
      cb = new CircuitBreaker({
        cooldownMs: this.cooldownMs,
        failureThreshold: 1,
        nowFn: this.nowFn,
      });
      this.circuits.set(origin, cb);
    }
    return cb;
  }

  public getInstances(): string[] {
    return [...this.instances];
  }

  public getHealthSnapshot(): {
    totalInstances: number;
    healthyInstances: number;
    circuits: Record<string, CircuitBreakerSnapshot>;
  } {
    const circuits: Record<string, CircuitBreakerSnapshot> = {};
    let healthyInstances = 0;
    for (const origin of this.instances) {
      const snap = this.getOrCreateCircuit(origin).getSnapshot();
      circuits[origin] = snap;
      if (!snap.open) healthyInstances += 1;
    }
    return {
      totalInstances: this.instances.length,
      healthyInstances,
      circuits,
    };
  }

  public resetCircuits(): void {
    for (const cb of this.circuits.values()) {
      cb.reset();
    }
  }

  private async ensureFreshInstances(signal?: AbortSignal): Promise<void> {
    if (!this.enableRemoteRefresh) return;
    if (signal?.aborted) return;

    const now = this.nowFn();
    const isCold = this.lastRefreshAtMs === 0;
    if (!isCold && now - this.lastRefreshAtMs < INSTANCE_REFRESH_TTL_MS) {
      return;
    }

    if (!this.refreshInFlight) {
      this.lastRefreshAtMs = now;
      this.refreshInFlight = this.refreshInstancesFromRegistry()
        .then(() => undefined)
        .catch(() => undefined)
        .finally(() => {
          this.refreshInFlight = null;
        });
    }

    // On first cold call, await the 2000ms-bounded registry fetch so live healthy instances
    // are used immediately instead of dead defaults; subsequent 12h refreshes run in background.
    if (isCold && this.refreshInFlight) {
      await this.refreshInFlight;
    }
  }

  public async refreshInstancesFromRegistry(): Promise<number> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.registryTimeoutMs);
    try {
      const res = await this.fetchImpl(INSTANCES_REGISTRY_URL, {
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      if (!res.ok) return 0;
      const json = (await res.json()) as unknown;
      if (!Array.isArray(json)) return 0;

      const discovered: string[] = [];
      for (const entry of json) {
        if (!Array.isArray(entry) || entry.length < 2) continue;
        const meta = entry[1] as { api?: unknown; type?: unknown; uri?: unknown } | null;
        if (!meta || meta.api !== true || meta.type !== 'https') continue;
        if (typeof meta.uri !== 'string') continue;
        const safeOrigin = sanitizePublicHttpsOrigin(meta.uri);
        if (safeOrigin && !discovered.includes(safeOrigin)) {
          discovered.push(safeOrigin);
        }
        if (discovered.length >= 10) break;
      }

      if (discovered.length > 0) {
        const merged = Array.from(
          new Set([
            ...this.priorityEnvInstances,
            ...discovered,
            ...DEFAULT_INVIDIOUS_INSTANCES,
          ]),
        ).slice(0, 12);
        this.instances = merged;
        for (const origin of merged) {
          this.getOrCreateCircuit(origin);
        }
      }
      return discovered.length;
    } catch {
      return 0;
    } finally {
      clearTimeout(timer);
    }
  }

  private selectHealthyInstances(maxCount: number): string[] {
    const healthy = this.instances.filter((origin) => !this.getOrCreateCircuit(origin).isOpen());
    if (healthy.length === 0) return [];

    // Keep env-configured priority instances at the front when healthy
    if (this.priorityEnvInstances.length > 0) {
      const envHealthy = this.priorityEnvInstances.filter(
        (origin) => healthy.includes(origin),
      );
      const restHealthy = healthy.filter((origin) => !envHealthy.includes(origin));
      const rotatedRest =
        restHealthy.length > 0
          ? [
              ...restHealthy.slice(this.roundRobinCursor % restHealthy.length),
              ...restHealthy.slice(0, this.roundRobinCursor % restHealthy.length),
            ]
          : [];
      if (restHealthy.length > 0) {
        this.roundRobinCursor = (this.roundRobinCursor + 1) % restHealthy.length;
      }
      return [...envHealthy, ...rotatedRest].slice(0, maxCount);
    }

    const start = this.roundRobinCursor % healthy.length;
    const rotated = [...healthy.slice(start), ...healthy.slice(0, start)];
    this.roundRobinCursor = (this.roundRobinCursor + 1) % healthy.length;
    return rotated.slice(0, maxCount);
  }

  public async search(
    query: string,
    options: InvidiousSearchOptions,
  ): Promise<InvidiousSearchResult> {
    const cleanQuery = query.trim();
    if (!cleanQuery) {
      return { videos: [], status: 'empty', attemptedInstances: [] };
    }

    await this.ensureFreshInstances(options.signal);

    const candidates = this.selectHealthyInstances(this.maxInstancesPerSearch);
    if (candidates.length === 0) {
      return {
        videos: [],
        status: 'blocked',
        attemptedInstances: [],
        errorReason: 'ALL_INVIDIOUS_INSTANCES_CIRCUIT_OPEN',
      };
    }

    const limit = Math.max(1, Math.min(25, Math.floor(options.limit || 10)));
    const attemptedInstances: string[] = [];
    let lastErrorReason: string | undefined;
    let hadSuccessfulEmpty = false;

    for (const instanceOrigin of candidates) {
      if (options.signal?.aborted) {
        return {
          videos: [],
          status: 'blocked',
          attemptedInstances,
          errorReason: 'ABORTED',
        };
      }

      attemptedInstances.push(instanceOrigin);
      const circuit = this.getOrCreateCircuit(instanceOrigin);

      const url = new URL(`${instanceOrigin}/api/v1/search`);
      url.searchParams.set('q', cleanQuery);
      url.searchParams.set('type', 'video');
      if (options.preferShorts || options.strictShortsOnly) {
        url.searchParams.set('duration', 'short');
      }

      const controller = new AbortController();
      const onParentAbort = () => controller.abort(options.signal?.reason);
      options.signal?.addEventListener('abort', onParentAbort, { once: true });
      const timer = setTimeout(() => controller.abort(new Error('INVIDIOUS_TIMEOUT')), this.timeoutMs);

      try {
        const res = await this.fetchImpl(url.toString(), {
          headers: { Accept: 'application/json' },
          signal: controller.signal,
        });

        if (!res.ok) {
          const reason = `HTTP_${res.status}`;
          lastErrorReason = `${instanceOrigin}: ${reason}`;
          if (res.status === 403 || res.status === 429 || res.status >= 500) {
            circuit.trip(reason);
          } else {
            circuit.recordFailure(reason);
          }
          continue;
        }

        let parsed: unknown;
        try {
          parsed = await res.json();
        } catch {
          lastErrorReason = `${instanceOrigin}: INVALID_JSON`;
          circuit.trip('INVALID_JSON');
          continue;
        }

        if (!Array.isArray(parsed)) {
          lastErrorReason = `${instanceOrigin}: UNEXPECTED_PAYLOAD`;
          circuit.trip('UNEXPECTED_PAYLOAD');
          continue;
        }

        circuit.recordSuccess();
        const videos = mapInvidiousItems(
          parsed,
          instanceOrigin,
          options.language,
          limit,
          this.nowFn(),
          Boolean(options.preferShorts || options.strictShortsOnly),
        );
        if (videos.length > 0) {
          return {
            videos,
            status: 'ok',
            instanceUsed: instanceOrigin,
            attemptedInstances,
          };
        }

        hadSuccessfulEmpty = true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        lastErrorReason = `${instanceOrigin}: ${msg.slice(0, 100)}`;
        circuit.trip(msg.slice(0, 80) || 'NETWORK_OR_TIMEOUT');
      } finally {
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', onParentAbort);
      }
    }

    return {
      videos: [],
      status: hadSuccessfulEmpty ? 'empty' : 'blocked',
      attemptedInstances,
      errorReason: hadSuccessfulEmpty ? undefined : (lastErrorReason ?? 'INVIDIOUS_UNAVAILABLE'),
    };
  }
}
