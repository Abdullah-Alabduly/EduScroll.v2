import type { CanonicalVideo } from '../../shared/contracts.ts';

export type VideoProviderId = 'youtube' | 'invidious' | 'dailymotion' | 'peertube' | 'wikimedia';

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
  subConceptTitle?: string;
  searchableConceptEn?: string;
  fallbackEnglishQueries?: string[];
  technicalTerms?: string[];
  userTargetLanguage: ProviderTargetLanguage;
  requiredContextAnchors?: string[];
  forbiddenDriftTerms?: string[];
  minDurationSeconds?: number;
  maxDurationSeconds?: number;
  limit?: number;
  retryPass?: number;
  excludeVideoIds?: string[];
  signal?: AbortSignal;
}

export interface ProviderSearchResult {
  provider: VideoProviderId;
  videos: NormalizedVideoCandidate[];
  status: ProviderSearchStatus;
  errorReason?: string;
  httpStatus?: number;
  queryUsed?: string;
  tierUsed?: 'A' | 'B' | 'C';
}

export interface IVideoProvider {
  readonly id: VideoProviderId;
  readonly displayName: string;
  search(request: ProviderSearchRequest): Promise<ProviderSearchResult>;
}

export interface ProviderFailoverEvent {
  type:
    | 'youtube_circuit_opened'
    | 'provider_failover'
    | 'provider_circuit_opened'
    | 'provider_selected'
    | 'fallback_diagnostic';
  fromProvider?: VideoProviderId;
  toProvider?: VideoProviderId;
  winningProvider?: VideoProviderId;
  provider?: VideoProviderId;
  query?: string;
  rawCount?: number;
  acceptedCount?: number;
  droppedReasons?: Record<string, number>;
  reason?: ProviderFailoverReason;
  detail?: string;
  timestamp: string;
}

export const PROVIDER_CHAIN_ORDER: readonly VideoProviderId[] = [
  'youtube',
  'invidious',
  'dailymotion',
  'peertube',
  'wikimedia',
] as const;

export const DEFAULT_MIN_DURATION_SECONDS = 10;
export const DEFAULT_MAX_DURATION_SECONDS = 240;
export const FALLBACK_MIN_DURATION_SECONDS = 15;
export const FALLBACK_MAX_DURATION_SECONDS = 600;
export const DEFAULT_PROVIDER_TIMEOUT_MS = 8_000;

export function toCanonicalProvider(id: VideoProviderId): CanonicalVideoProvider {
  switch (id) {
    case 'youtube':
    case 'invidious':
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
    case 'invidious':
      return 'Invidious';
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

const FALLBACK_QUERY_NOISE_PHRASES = [
  /\bsite:\S+/gi,
  /#shorts\b/gi,
  /\bexplained\s+simply\b/gi,
  /\bquick\s+tutorial\b/gi,
  /\bin\s+\d+\s+minutes?\b/gi,
  /\bwhat\s+is\b/gi,
  /\btutorial\b/gi,
  /\bexplained\b/gi,
  /شرح\s+قصير/g,
  /شرح\s+باختصار/g,
  /بالعربي/g,
  /باختصار/g,
  /في\s+دقيقة/g,
  /ما\s+هو/g,
  /شرح/g,
  /объяснение\s+простыми\s+словами/gi,
  /объяснение\s+на\s+русском/gi,
  /разбор\s+за\s+\d+\s+минуты?/gi,
  /урок\s+кратко/gi,
  /урок\s+за\s+\d+\s+минуты?/gi,
  /кратко/gi,
  /что\s+такое/gi,
];

const FALLBACK_STOP_WORDS = new Set([
  'the', 'a', 'an', 'of', 'in', 'to', 'for', 'with', 'and', 'or', 'on', 'at', 'by', 'from', 'as', 'is', 'are',
  'how', 'why', 'what', 'about', 'into', 'over', 'under', 'this', 'that', 'these', 'those', 'their', 'its',
  'في', 'من', 'على', 'إلى', 'عن', 'مع', 'هذا', 'هذه', 'التي', 'الذي', 'أو', 'و', 'ما', 'كيف',
  'и', 'в', 'на', 'с', 'по', 'для', 'как', 'что', 'это', 'из', 'от', 'к', 'о',
]);

function compactFallbackPhrase(raw: string, maxWords: number): string {
  let cleaned = raw.normalize('NFC');
  for (const rx of FALLBACK_QUERY_NOISE_PHRASES) {
    cleaned = cleaned.replace(rx, ' ');
  }
  cleaned = cleaned
    .replace(/[^\p{L}\p{N}.+#/\-\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';

  const seen = new Set<string>();
  const kept: string[] = [];
  for (const word of cleaned.split(/\s+/)) {
    const lower = word.toLowerCase();
    if (word.length < 2) continue;
    if (FALLBACK_STOP_WORDS.has(lower)) continue;
    if (seen.has(lower)) continue;
    seen.add(lower);
    kept.push(word);
    if (kept.length >= maxWords) break;
  }
  return kept.join(' ').trim();
}

function extractLatinTechnicalTokens(raw: string): string[] {
  const matches =
    raw.match(/(?:\.?NET\b|ASP\.NET(?:\s+Core)?|C#|C\+\+|F#|[A-Za-z][A-Za-z0-9.+#/-]{1,28})/g) ?? [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const m of matches) {
    const lower = m.toLowerCase();
    if (FALLBACK_STOP_WORDS.has(lower) || seen.has(lower)) continue;
    seen.add(lower);
    out.push(m);
  }
  return out;
}

export interface FallbackQueryTier {
  tier: 'A' | 'B' | 'C';
  query: string;
  useLanguageParam: boolean;
}

/**
 * Builds the 3-tier progressive query relaxation cascade for literal-search fallback providers
 * (Dailymotion, PeerTube Sepia Search, Wikimedia Commons):
 * - Tier A: Compact 3-5 word query combining primary anchor + sub-concept (with language param).
 * - Tier B: Same concise query WITHOUT strict API language param (catches untagged ar/ru uploads).
 * - Tier C: Clean 2-4 word core technical/academic anchor query (high recall on PeerTube/Wikimedia).
 */
export function buildFallbackQueryTiers(request: ProviderSearchRequest): FallbackQueryTier[] {
  const anchor = compactFallbackPhrase(request.requiredContextAnchors?.[0] ?? '', 3);
  const conceptSource = request.subConceptTitle?.trim() || request.query.trim();
  const compactConcept = compactFallbackPhrase(conceptSource, 4);
  const compactRawQuery = compactFallbackPhrase(request.query, 5);

  // Build Tier A (compact 3-5 words combining anchor + core concept)
  let tierAQuery = compactConcept || compactRawQuery;
  if (anchor && tierAQuery && !tierAQuery.toLowerCase().includes(anchor.toLowerCase())) {
    tierAQuery = compactFallbackPhrase(`${anchor} ${tierAQuery}`, 5);
  } else if (!tierAQuery && anchor) {
    tierAQuery = anchor;
  }
  if (!tierAQuery) {
    const trimmed = request.query.trim();
    tierAQuery =
      trimmed.length <= 60
        ? trimmed
        : trimmed.slice(0, 60).replace(/\s+\S*$/, '').trim() || trimmed.slice(0, 60);
  }
  if (!tierAQuery) return [];

  // Build Tier C (clean 2-4 word core technical / academic anchor query, using cross-lingual
  // English fallback hints when provided for non-English target languages on literal-search providers)
  const fallbackEnglishPhrase = [
    ...(request.fallbackEnglishQueries ?? []),
    request.searchableConceptEn ?? '',
  ]
    .map((candidate) => compactFallbackPhrase(candidate, 4))
    .find((cleaned) => cleaned.length >= 3 && /[A-Za-z]/.test(cleaned));

  const techSources = [
    ...(request.technicalTerms ?? []),
    ...(request.searchableConceptEn ? [request.searchableConceptEn] : []),
    ...extractLatinTechnicalTokens(
      `${request.requiredContextAnchors?.join(' ') ?? ''} ${conceptSource} ${request.query}`,
    ),
  ];
  const uniqueTech: string[] = [];
  const seenTech = new Set<string>();
  for (const t of techSources) {
    const clean = compactFallbackPhrase(t, 3);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seenTech.has(key)) continue;
    seenTech.add(key);
    uniqueTech.push(clean);
    if (uniqueTech.length >= 3) break;
  }

  let tierCQuery = '';
  if (fallbackEnglishPhrase && request.userTargetLanguage !== 'en') {
    const primaryLatinAnchor =
      anchor && /[A-Za-z]/.test(anchor) ? anchor : '';
    tierCQuery =
      primaryLatinAnchor &&
      !fallbackEnglishPhrase.toLowerCase().includes(primaryLatinAnchor.toLowerCase())
        ? compactFallbackPhrase(`${primaryLatinAnchor} ${fallbackEnglishPhrase}`, 4)
        : fallbackEnglishPhrase;
  }
  if (!tierCQuery && uniqueTech.length > 0) {
    const primaryLatinAnchor =
      anchor && /[A-Za-z]/.test(anchor) ? anchor : uniqueTech[0]!;
    const secondTerm = uniqueTech.find(
      (t) => t.toLowerCase() !== primaryLatinAnchor.toLowerCase() && !primaryLatinAnchor.toLowerCase().includes(t.toLowerCase()),
    );
    tierCQuery = compactFallbackPhrase(
      secondTerm ? `${primaryLatinAnchor} ${secondTerm}` : primaryLatinAnchor,
      4,
    );
  }
  if (!tierCQuery) {
    tierCQuery = compactFallbackPhrase(anchor || tierAQuery, 3);
  }

  const tiers: FallbackQueryTier[] = [
    { tier: 'A', query: tierAQuery, useLanguageParam: true },
    { tier: 'B', query: tierAQuery, useLanguageParam: false },
  ];

  if (tierCQuery && tierCQuery.toLowerCase() !== tierAQuery.toLowerCase()) {
    tiers.push({ tier: 'C', query: tierCQuery, useLanguageParam: false });
  } else if (anchor && anchor.toLowerCase() !== tierAQuery.toLowerCase()) {
    tiers.push({ tier: 'C', query: anchor, useLanguageParam: false });
  }

  return tiers;
}

/**
 * Sorts fallback candidates so preferred short micro-lessons (<= 240s) rank ahead of
 * longer fallback lessons (241s..600s) while keeping API relevance order within each bucket.
 */
export function prioritizeShortFallbackCandidates(
  candidates: NormalizedVideoCandidate[],
  preferredMaxSeconds = DEFAULT_MAX_DURATION_SECONDS,
): NormalizedVideoCandidate[] {
  return [...candidates].sort((a, b) => {
    const aShort = a.durationSeconds <= preferredMaxSeconds ? 0 : 1;
    const bShort = b.durationSeconds <= preferredMaxSeconds ? 0 : 1;
    return aShort - bShort;
  });
}
