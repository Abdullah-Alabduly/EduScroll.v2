import type { CanonicalVideo } from '../../shared/contracts.js';

export type VideoProviderId = 'youtube' | 'dailymotion' | 'peertube' | 'wikimedia';

export type CanonicalVideoProvider = 'YOUTUBE' | 'DAILYMOTION' | 'PEERTUBE' | 'WIKIMEDIA';

export type ProviderTargetLanguage = 'ar' | 'en' | 'ru';

export type ProviderSearchStatus = 'ok' | 'empty' | 'quota_exceeded' | 'error';

export type ProviderFailoverReason =
  | 'QUOTA_EXHAUSTED'
  | 'QUOTA_CIRCUIT_OPEN'
  | 'PROVIDER_CIRCUIT_OPEN'
  | 'API_ERROR'
  | 'TIMEOUT'
  | 'NO_QUALIFYING_RESULTS';

export interface NormalizedVideoCandidate extends CanonicalVideo {
  provider: CanonicalVideoProvider;
  embedUrl?: string;
  directVideoUrl?: string;
  mimeType?: string;
}

export interface ProviderSearchRequest {
  query: string;
  queries?: string[];
  userTargetLanguage: ProviderTargetLanguage;
  requiredContextAnchors?: string[];
  forbiddenDriftTerms?: string[];
  minDurationSeconds?: number;
  maxDurationSeconds?: number;
  limit?: number;
  signal?: AbortSignal;
}

export interface ProviderSearchResult {
  provider: VideoProviderId;
  videos: NormalizedVideoCandidate[];
  status: ProviderSearchStatus;
  errorReason?: string;
  httpStatus?: number;
}

export interface IVideoProvider {
  readonly id: VideoProviderId;
  readonly displayName: string;
  search(request: ProviderSearchRequest): Promise<ProviderSearchResult>;
}

export interface ProviderFailoverEvent {
  type: 'youtube_circuit_opened' | 'provider_failover' | 'provider_circuit_opened' | 'provider_selected';
  fromProvider?: VideoProviderId;
  toProvider?: VideoProviderId;
  winningProvider?: VideoProviderId;
  reason?: ProviderFailoverReason;
  detail?: string;
  timestamp: string;
}

export const PROVIDER_CHAIN_ORDER: readonly VideoProviderId[] = [
  'youtube',
  'dailymotion',
  'peertube',
  'wikimedia',
] as const;

export const DEFAULT_MIN_DURATION_SECONDS = 10;
export const DEFAULT_MAX_DURATION_SECONDS = 240;
export const DEFAULT_PROVIDER_TIMEOUT_MS = 8_000;

export function toCanonicalProvider(id: VideoProviderId): CanonicalVideoProvider {
  switch (id) {
    case 'youtube':
      return 'YOUTUBE';
    case 'dailymotion':
      return 'DAILYMOTION';
    case 'peertube':
      return 'PEERTUBE';
    case 'wikimedia':
      return 'WIKIMEDIA';
  }
}

export function fromCanonicalProvider(provider: CanonicalVideoProvider): VideoProviderId {
  switch (provider) {
    case 'YOUTUBE':
      return 'youtube';
    case 'DAILYMOTION':
      return 'dailymotion';
    case 'PEERTUBE':
      return 'peertube';
    case 'WIKIMEDIA':
      return 'wikimedia';
  }
}

export function getProviderDisplayName(provider: CanonicalVideoProvider | VideoProviderId): string {
  switch (provider) {
    case 'YOUTUBE':
    case 'youtube':
      return 'YouTube';
    case 'DAILYMOTION':
    case 'dailymotion':
      return 'Dailymotion';
    case 'PEERTUBE':
    case 'peertube':
      return 'PeerTube';
    case 'WIKIMEDIA':
    case 'wikimedia':
      return 'Wikimedia';
  }
}

export function buildVideoDedupKey(
  provider: CanonicalVideoProvider | VideoProviderId,
  externalVideoId: string,
): string {
  return `${String(provider).toUpperCase()}:${externalVideoId.trim()}`;
}

export function sanitizeProviderVideoId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().replace(/[\r\n\t\0]/g, '');
  if (cleaned.length < 2 || cleaned.length > 160) return null;
  if (/[<>'"`\\]/.test(cleaned)) return null;
  return cleaned;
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

const BLOCKED_HOSTS = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'metadata.google.internal',
  'metadata',
]);

export function isPublicHttpsHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/\.$/, '');
  if (!host || host.length > 253) return false;
  if (BLOCKED_HOSTS.has(host)) return false;
  if (host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.localhost')) {
    return false;
  }
  // Reject IPv6 brackets or colons (avoid loopback [::1] / ULA fc00::/7 / link-local fe80::)
  if (host.includes(':') || host.startsWith('[')) {
    return false;
  }
  // Reject private/reserved IPv4 literals
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
    if (PRIVATE_IPV4_PATTERNS.some((re) => re.test(host))) {
      return false;
    }
  }
  // Must have at least one dot (public FQDN)
  if (!host.includes('.')) return false;
  if (!/^[a-z0-9.-]+$/.test(host)) return false;
  return true;
}

export function sanitizeExternalVideoUrl(
  rawUrl: unknown,
  options?: { allowedHosts?: readonly string[] },
): string | null {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password) return null;

  const host = parsed.hostname.toLowerCase();
  if (!isPublicHttpsHost(host)) return null;

  if (options?.allowedHosts && options.allowedHosts.length > 0) {
    const matched = options.allowedHosts.some(
      (allowed) => host === allowed || host.endsWith(`.${allowed}`),
    );
    if (!matched) return null;
  }

  return parsed.toString();
}

export function stripHtmlTags(raw: unknown, maxLen = 600): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/<[^>]*>/g, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

export function normalizeLanguageCode(
  raw: unknown,
  fallback: ProviderTargetLanguage,
): ProviderTargetLanguage {
  if (typeof raw === 'string') {
    const lower = raw.trim().toLowerCase();
    if (lower.startsWith('ar')) return 'ar';
    if (lower.startsWith('ru')) return 'ru';
    if (lower.startsWith('en')) return 'en';
  }
  return fallback;
}

export function isDurationInRange(
  seconds: unknown,
  minSeconds = DEFAULT_MIN_DURATION_SECONDS,
  maxSeconds = DEFAULT_MAX_DURATION_SECONDS,
): boolean {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds)) return false;
  const rounded = Math.round(seconds);
  return rounded >= minSeconds && rounded <= maxSeconds;
}

export function createTimedAbortSignal(
  timeoutMs: number,
  parentSignal?: AbortSignal,
): { signal: AbortSignal; cleanup: () => void; didTimeout: () => boolean } {
  const controller = new AbortController();
  let timedOut = false;

  const onParentAbort = () => {
    controller.abort(parentSignal?.reason ?? new Error('Aborted by caller'));
  };

  if (parentSignal) {
    if (parentSignal.aborted) {
      controller.abort(parentSignal.reason ?? new Error('Aborted by caller'));
    } else {
      parentSignal.addEventListener('abort', onParentAbort, { once: true });
    }
  }

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error(`Provider request timed out after ${timeoutMs}ms`));
  }, timeoutMs);

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      if (parentSignal) {
        parentSignal.removeEventListener('abort', onParentAbort);
      }
    },
  };
}

export function buildProviderSearchQuery(request: ProviderSearchRequest): string {
  const base = request.query.trim();
  if (!base) return '';
  if (!request.requiredContextAnchors || request.requiredContextAnchors.length === 0) {
    return base;
  }
  const lower = base.toLowerCase();
  const missingAnchor = request.requiredContextAnchors.find(
    (anchor) => anchor.trim().length >= 3 && !lower.includes(anchor.trim().toLowerCase()),
  );
  if (!missingAnchor) return base;
  return `${base} ${missingAnchor.trim()}`.slice(0, 140);
}
