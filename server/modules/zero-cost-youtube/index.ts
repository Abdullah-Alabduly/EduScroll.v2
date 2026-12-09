import type { CanonicalVideo } from '../../../src/shared/contracts.ts';
import {
  type LanguagePreferenceMode,
  passesInterestLanguageGate,
} from '../../../src/shared/recommendation/index.ts';
import type { TargetLanguage } from '../../../src/shared/sequential-curation.ts';
import { resolveVideoIsVertical } from '../../../src/shared/video-orientation.ts';
import {
  InnerTubeProvider,
  type InnerTubeProviderOptions,
} from './innertube-provider.ts';
import {
  InvidiousProvider,
  type InvidiousProviderOptions,
} from './invidious-provider.ts';
import {
  YouTubeOEmbedVerifier,
  type OEmbedVerifierOptions,
} from './oembed-verifier.ts';
import {
  type CircuitBreakerSnapshot,
  InFlightDeduplicator,
} from './queue-and-circuit.ts';

import {
  buildYouTubeEscalationTiers,
  normalizeEscalationQueryKey,
  type YouTubeEscalationQueryInput,
  type YouTubeEscalationTier,
} from './query-strategies.ts';

export {
  CircuitBreaker,
  DEFAULT_CIRCUIT_COOLDOWN_MS,
  InFlightDeduplicator,
  isRateLimitOrBlockError,
  SerialJitterQueue,
  type CircuitBreakerOptions,
  type CircuitBreakerSnapshot,
  type SerialJitterQueueOptions,
} from './queue-and-circuit.ts';
export {
  InnerTubeProvider,
  parseDurationTextToSeconds,
  parseRelativePublishedAt,
  parseViewCountText,
  type InnerTubeClientLike,
  type InnerTubeProviderOptions,
  type InnerTubeSearchOptions,
  type InnerTubeSearchResult,
} from './innertube-provider.ts';
export {
  DEFAULT_INVIDIOUS_INSTANCES,
  DEFAULT_INVIDIOUS_TIMEOUT_MS,
  DEFAULT_MAX_INSTANCES_PER_SEARCH,
  InvidiousProvider,
  REGISTRY_FETCH_TIMEOUT_MS,
  type InvidiousProviderOptions,
  type InvidiousSearchOptions,
  type InvidiousSearchResult,
} from './invidious-provider.ts';
export {
  YouTubeOEmbedVerifier,
  type OEmbedBatchResult,
  type OEmbedVerifierOptions,
} from './oembed-verifier.ts';
export {
  buildYouTubeEscalationTiers,
  normalizeEscalationQueryKey,
  type YouTubeEscalationQueryInput,
  type YouTubeEscalationTier,
} from './query-strategies.ts';
export {
  extractCaptionTracksFromWatchHtml,
  fetchBoundedYouTubeTranscriptExcerpt,
  HARD_MAX_TRANSCRIPT_CHARS,
  HARD_MAX_TRANSCRIPT_TIMEOUT_MS,
  parseTimedTextPayload,
  type BoundedTranscriptFetchOptions,
} from './transcript-fetcher.ts';

// ============================================================================
// Zero-Cost YouTube Discovery Engine Waterfall:
// 1. InFlightDeduplicator on normalized (query, language, preferShorts)
// 2. InnerTubeProvider (youtubei.js, retrieve_player: false)
// 3. Multi-tier sticky escalation inside InnerTube before leaving YouTube
// 4. Hard-failure short-circuit to InvidiousProvider multi-instance pool
// 5. YouTubeOEmbedVerifier on candidate batch (<= 12)
// ============================================================================

export interface ZeroCostSearchRequest {
  query: string;
  language: TargetLanguage;
  languageMode?: LanguagePreferenceMode;
  limit?: number;
  preferShorts?: boolean;
  strictShortsOnly?: boolean;
  signal?: AbortSignal;
}

export interface ZeroCostEscalationRequest extends ZeroCostSearchRequest {
  queries?: string[];
  subConceptTitle?: string;
  searchableConceptEn?: string;
  technicalTerms?: string[];
  requiredContextAnchors?: string[];
  retryPass?: number;
  excludeVideoIds?: string[];
}

export interface ZeroCostEscalationOptions {
  minDesiredResults?: number;
  maxTiers?: number;
  excludeVideoIds?: string[];
  retryPass?: number;
}

export interface ZeroCostHealthSnapshot {
  innertube: CircuitBreakerSnapshot;
  invidious: {
    totalInstances: number;
    healthyInstances: number;
    circuits: Record<string, CircuitBreakerSnapshot>;
  };
  oembedCacheSize: number;
  inFlightCount: number;
}

export interface ZeroCostSearchResult {
  videos: CanonicalVideo[];
  source: 'innertube' | 'invidious' | 'none';
  status: 'ok' | 'empty' | 'blocked';
  tiersAttempted?: number;
  winningTier?: number;
  attemptedQueries?: string[];
  errorReason?: string;
  healthSnapshot: ZeroCostHealthSnapshot;
}

export interface ZeroCostEscalationResult extends ZeroCostSearchResult {
  tiersAttempted: number;
  winningTier?: number;
  attemptedQueries: string[];
}

export interface ZeroCostYouTubeEngineLike {
  search(request: ZeroCostSearchRequest): Promise<ZeroCostSearchResult>;
  searchWithEscalation?(
    request: ZeroCostEscalationRequest,
    options?: ZeroCostEscalationOptions,
  ): Promise<ZeroCostEscalationResult>;
  getHealthSnapshot(): ZeroCostHealthSnapshot;
  resetCircuits(): void;
}

export interface ZeroCostYouTubeEngineOptions {
  innertube?: InnerTubeProvider;
  invidious?: InvidiousProvider;
  oembedVerifier?: YouTubeOEmbedVerifier;
  deduplicator?: InFlightDeduplicator;
  innertubeOptions?: InnerTubeProviderOptions;
  invidiousOptions?: InvidiousProviderOptions;
  oembedOptions?: OEmbedVerifierOptions;
}

function normalizeDedupKey(request: ZeroCostSearchRequest): string {
  const normQuery = request.query.normalize('NFC').trim().toLowerCase().replace(/\s+/g, ' ');
  const strictSuffix = request.strictShortsOnly ? ':strict' : '';
  const langModeSuffix = request.languageMode ? `:lm=${request.languageMode}` : '';
  const shortMode = request.strictShortsOnly || request.preferShorts ? 'short' : 'any';
  return `${request.language}:${shortMode}${strictSuffix}${langModeSuffix}:${normQuery}`;
}

export class ZeroCostYouTubeEngine implements ZeroCostYouTubeEngineLike {
  private readonly innertube: InnerTubeProvider;
  private readonly invidious: InvidiousProvider;
  private readonly oembedVerifier: YouTubeOEmbedVerifier;
  private readonly deduplicator: InFlightDeduplicator;

  constructor(options: ZeroCostYouTubeEngineOptions = {}) {
    this.innertube = options.innertube ?? new InnerTubeProvider(options.innertubeOptions);
    this.invidious = options.invidious ?? new InvidiousProvider(options.invidiousOptions);
    this.oembedVerifier =
      options.oembedVerifier ?? new YouTubeOEmbedVerifier(options.oembedOptions);
    this.deduplicator = options.deduplicator ?? new InFlightDeduplicator();
  }

  public getHealthSnapshot(): ZeroCostHealthSnapshot {
    return {
      innertube: this.innertube.getCircuitSnapshot(),
      invidious: this.invidious.getHealthSnapshot(),
      oembedCacheSize: this.oembedVerifier.getCacheSize(),
      inFlightCount: this.deduplicator.size(),
    };
  }

  public resetCircuits(): void {
    this.innertube.resetCircuit();
    this.invidious.resetCircuits();
    this.oembedVerifier.clearCache();
  }

  private async runInnerTubeDeduped(
    query: string,
    language: TargetLanguage,
    limit: number,
    preferShorts: boolean,
    signal?: AbortSignal,
    strictShortsOnly: boolean = false,
  ) {
    const effectivePreferShorts = strictShortsOnly ? true : preferShorts;
    const dedupKey = `it:${normalizeDedupKey({
      query,
      language,
      preferShorts: effectivePreferShorts,
      strictShortsOnly,
    })}`;
    return this.deduplicator.run(dedupKey, () =>
      this.innertube.search(query, {
        language,
        limit,
        preferShorts: effectivePreferShorts,
        strictShortsOnly,
        signal,
      }),
    );
  }

  private async runInvidiousDeduped(
    query: string,
    language: TargetLanguage,
    limit: number,
    preferShorts: boolean,
    signal?: AbortSignal,
    strictShortsOnly: boolean = false,
  ) {
    const effectivePreferShorts = strictShortsOnly ? true : preferShorts;
    const dedupKey = `inv:${normalizeDedupKey({
      query,
      language,
      preferShorts: effectivePreferShorts,
      strictShortsOnly,
    })}`;
    return this.deduplicator.run(dedupKey, () =>
      this.invidious.search(query, {
        language,
        limit,
        preferShorts: effectivePreferShorts,
        strictShortsOnly,
        signal,
      }),
    );
  }

  public async search(request: ZeroCostSearchRequest): Promise<ZeroCostSearchResult> {
    const cleanQuery = request.query.trim();
    if (!cleanQuery) {
      return {
        videos: [],
        source: 'none',
        status: 'empty',
        healthSnapshot: this.getHealthSnapshot(),
      };
    }

    const strictShortsOnly = Boolean(request.strictShortsOnly);
    const effectivePreferShorts = strictShortsOnly ? true : request.preferShorts;
    const dedupKey = normalizeDedupKey({
      ...request,
      preferShorts: effectivePreferShorts,
      strictShortsOnly,
    });
    const limit = Math.max(1, Math.min(20, Math.floor(request.limit ?? 10)));

    return this.deduplicator.run(dedupKey, async () => {
      let chosenSource: 'innertube' | 'invidious' | 'none' = 'none';
      let rawCandidates: CanonicalVideo[] = [];
      let innertubeBlockedOrErrored = false;
      let innertubeReason: string | undefined;

      // 1. Try InnerTube (youtubei.js) unless its circuit breaker is open
      if (!this.innertube.isCircuitOpen()) {
        const innerRes = await this.innertube.search(cleanQuery, {
          language: request.language,
          limit,
          preferShorts: effectivePreferShorts,
          strictShortsOnly,
          signal: request.signal,
        });

        if (innerRes.status === 'ok' && innerRes.videos.length > 0) {
          chosenSource = 'innertube';
          rawCandidates = innerRes.videos;
        } else if (innerRes.status === 'blocked' || innerRes.status === 'error') {
          innertubeBlockedOrErrored = true;
          innertubeReason = innerRes.errorReason;
        }
      } else {
        innertubeBlockedOrErrored = true;
        innertubeReason =
          this.innertube.getCircuitSnapshot().lastTripReason ?? 'INNERTUBE_CIRCUIT_OPEN';
      }

      // 2. Automatically fail over to Invidious multi-instance pool if InnerTube failed,
      //    was circuit-open, or returned 0 valid candidates
      let invidiousBlocked = false;
      let invidiousReason: string | undefined;

      if (rawCandidates.length === 0) {
        const invRes = await this.invidious.search(cleanQuery, {
          language: request.language,
          limit,
          preferShorts: effectivePreferShorts,
          strictShortsOnly,
          signal: request.signal,
        });

        if (invRes.status === 'ok' && invRes.videos.length > 0) {
          chosenSource = 'invidious';
          rawCandidates = invRes.videos;
        } else if (invRes.status === 'blocked') {
          invidiousBlocked = true;
          invidiousReason = invRes.errorReason;
        }
      }

      // 3. Verify top candidate batch via YouTube oEmbed (capped at 12)
      if (rawCandidates.length > 0) {
        const batchCap = Math.min(limit, 12);
        const oembedOut = await this.oembedVerifier.verifyBatch(rawCandidates, {
          maxToVerify: batchCap,
          signal: request.signal,
        });

        const matchesRequestGates = (v: CanonicalVideo): boolean => {
          if (strictShortsOnly && !resolveVideoIsVertical(v)) return false;
          if (request.languageMode && !passesInterestLanguageGate(v, request.languageMode)) {
            return false;
          }
          return true;
        };

        const verifiedVideos = oembedOut.verified.filter(matchesRequestGates);

        if (verifiedVideos.length > 0) {
          return {
            videos: verifiedVideos,
            source: chosenSource,
            status: 'ok',
            healthSnapshot: this.getHealthSnapshot(),
          };
        }

        // All InnerTube candidates failed oEmbed, vertical, or language check -> try Invidious once as backup if we haven't already
        if (chosenSource === 'innertube') {
          const invBackup = await this.invidious.search(cleanQuery, {
            language: request.language,
            limit,
            preferShorts: effectivePreferShorts,
            strictShortsOnly,
            signal: request.signal,
          });
          if (invBackup.status === 'ok' && invBackup.videos.length > 0) {
            const backupVerified = await this.oembedVerifier.verifyBatch(invBackup.videos, {
              maxToVerify: batchCap,
              signal: request.signal,
            });
            const verifiedBackupVideos = backupVerified.verified.filter(matchesRequestGates);
            if (verifiedBackupVideos.length > 0) {
              return {
                videos: verifiedBackupVideos,
                source: 'invidious',
                status: 'ok',
                healthSnapshot: this.getHealthSnapshot(),
              };
            }
          }
        }

        return {
          videos: [],
          source: chosenSource,
          status: 'empty',
          healthSnapshot: this.getHealthSnapshot(),
        };
      }

      // Both zero-cost paths returned nothing
      if (innertubeBlockedOrErrored && invidiousBlocked) {
        return {
          videos: [],
          source: 'none',
          status: 'blocked',
          errorReason: [innertubeReason, invidiousReason].filter(Boolean).join(' | ') || 'ZERO_COST_BLOCKED',
          healthSnapshot: this.getHealthSnapshot(),
        };
      }

      return {
        videos: [],
        source: 'none',
        status: 'empty',
        errorReason: innertubeBlockedOrErrored ? innertubeReason : undefined,
        healthSnapshot: this.getHealthSnapshot(),
      };
    });
  }

  /**
   * Sticky multi-tier Zero-Cost YouTube escalation:
   * - Escalates sequentially across up to 4 distinct query strategies (Tier 1 -> Tier 2 -> Tier 3 -> Tier 4).
   * - Merges and deduplicates oEmbed-verified videos across tiers and stops as soon as `>= minDesiredResults`.
   * - Hard-Failure Short-Circuit: if InnerTube returns `blocked`/`error` or trips its circuit breaker on
   *   any tier, NEVER runs remaining tiers against InnerTube — switches that tier immediately to Invidious.
   *   If both InnerTube and Invidious are blocked/unavailable, aborts escalation immediately with `status: 'blocked'`.
   */
  public async searchWithEscalation(
    request: ZeroCostEscalationRequest,
    options: ZeroCostEscalationOptions = {},
  ): Promise<ZeroCostEscalationResult> {
    const cleanPrimary = request.query.trim();
    if (!cleanPrimary && (!request.queries || request.queries.length === 0)) {
      return {
        videos: [],
        source: 'none',
        status: 'empty',
        tiersAttempted: 0,
        attemptedQueries: [],
        healthSnapshot: this.getHealthSnapshot(),
      };
    }

    const limit = Math.max(1, Math.min(20, Math.floor(request.limit ?? 12)));
    const minDesiredResults = Math.max(1, Math.min(limit, Math.floor(options.minDesiredResults ?? 3)));
    const maxTiers = Math.max(1, Math.min(4, Math.floor(options.maxTiers ?? 4)));
    const retryPass = options.retryPass ?? request.retryPass ?? 1;

    const excludeSet = new Set<string>(
      [...(request.excludeVideoIds ?? []), ...(options.excludeVideoIds ?? [])]
        .map((id) => id.trim())
        .filter(Boolean),
    );

    const strictShortsOnly = Boolean(request.strictShortsOnly);
    const strategyInput: YouTubeEscalationQueryInput = {
      query: cleanPrimary || request.queries?.[0] || '',
      queries: request.queries,
      subConceptTitle: request.subConceptTitle,
      searchableConceptEn: request.searchableConceptEn,
      technicalTerms: request.technicalTerms,
      requiredContextAnchors: request.requiredContextAnchors,
      userTargetLanguage: request.language,
      preferShorts: strictShortsOnly ? true : (request.preferShorts ?? true),
      strictShortsOnly,
      retryPass,
    };

    const tiers = buildYouTubeEscalationTiers(strategyInput).slice(0, maxTiers);
    if (tiers.length === 0) {
      return {
        videos: [],
        source: 'none',
        status: 'empty',
        tiersAttempted: 0,
        attemptedQueries: [],
        healthSnapshot: this.getHealthSnapshot(),
      };
    }

    const collected: CanonicalVideo[] = [];
    const seenVideoIds = new Set<string>(excludeSet);
    const attemptedTierKeys = new Set<string>();
    const attemptedQueries: string[] = [];

    let tiersAttempted = 0;
    let winningTier: number | undefined;
    let winningSource: 'innertube' | 'invidious' | 'none' = 'none';

    let innertubeUnavailable = this.innertube.isCircuitOpen();
    let innertubeReason: string | undefined = innertubeUnavailable
      ? (this.innertube.getCircuitSnapshot().lastTripReason ?? 'INNERTUBE_CIRCUIT_OPEN')
      : undefined;
    let invidiousUnavailable = false;
    let invidiousReason: string | undefined;

    const verifyAndMerge = async (
      candidates: CanonicalVideo[],
      source: 'innertube' | 'invidious',
      tierNumber: number,
    ): Promise<number> => {
      const fresh = candidates.filter((v) => !seenVideoIds.has(v.externalVideoId));
      if (fresh.length === 0) return 0;

      const remainingNeed = Math.max(1, limit - collected.length);
      const batchCap = Math.min(remainingNeed + 4, 12);
      const oembedOut = await this.oembedVerifier.verifyBatch(fresh, {
        maxToVerify: batchCap,
        signal: request.signal,
      });

      let added = 0;
      for (const verified of oembedOut.verified) {
        if (strictShortsOnly && !resolveVideoIsVertical(verified)) continue;
        if (request.languageMode && !passesInterestLanguageGate(verified, request.languageMode)) {
          continue;
        }
        if (seenVideoIds.has(verified.externalVideoId)) continue;
        seenVideoIds.add(verified.externalVideoId);
        collected.push(verified);
        added += 1;
        if (collected.length >= limit) break;
      }

      if (added > 0) {
        winningTier = tierNumber;
        if (winningSource === 'none') {
          winningSource = source;
        }
      }
      return added;
    };

    for (const tier of tiers) {
      if (request.signal?.aborted) break;
      if (collected.length >= minDesiredResults) break;

      const tierKey = normalizeEscalationQueryKey(tier.query, tier.preferShorts);
      if (attemptedTierKeys.has(tierKey)) continue;
      attemptedTierKeys.add(tierKey);

      tiersAttempted += 1;
      attemptedQueries.push(tier.query);

      let tierHandledByInvidious = false;

      // 1. Try InnerTube if it has not been blocked/tripped during this session
      if (!innertubeUnavailable && !this.innertube.isCircuitOpen()) {
        const innerRes = await this.runInnerTubeDeduped(
          tier.query,
          request.language,
          limit,
          tier.preferShorts,
          request.signal,
          strictShortsOnly,
        );

        if (innerRes.status === 'ok' && innerRes.videos.length > 0) {
          await verifyAndMerge(innerRes.videos, 'innertube', tier.tier);
          if (collected.length >= minDesiredResults) {
            break;
          }
          // InnerTube is healthy; continue to next escalation tier if we still want more candidates
          continue;
        }

        if (innerRes.status === 'empty') {
          // InnerTube is healthy, just no hits for this phrasing -> escalate to next InnerTube tier
          continue;
        }

        // Hard failure or error on InnerTube -> short-circuit all remaining InnerTube tiers immediately
        innertubeUnavailable = true;
        innertubeReason = innerRes.errorReason ?? 'INNERTUBE_BLOCKED';
      } else if (!innertubeUnavailable && this.innertube.isCircuitOpen()) {
        innertubeUnavailable = true;
        innertubeReason =
          this.innertube.getCircuitSnapshot().lastTripReason ?? 'INNERTUBE_CIRCUIT_OPEN';
      }

      // 2. InnerTube is unavailable/blocked -> immediately switch this tier to Invidious
      if (innertubeUnavailable && !invidiousUnavailable) {
        tierHandledByInvidious = true;
        const invRes = await this.runInvidiousDeduped(
          tier.query,
          request.language,
          limit,
          tier.preferShorts,
          request.signal,
          strictShortsOnly,
        );

        if (invRes.status === 'ok' && invRes.videos.length > 0) {
          await verifyAndMerge(invRes.videos, 'invidious', tier.tier);
          if (collected.length >= minDesiredResults) {
            break;
          }
          continue;
        }

        if (invRes.status === 'blocked') {
          invidiousUnavailable = true;
          invidiousReason = invRes.errorReason ?? 'INVIDIOUS_UNAVAILABLE';
          // Both InnerTube AND Invidious are blocked/unavailable -> abort escalation immediately!
          break;
        }
        // Invidious returned 'empty' while healthy -> continue escalating remaining tiers via Invidious
      }

      if (innertubeUnavailable && invidiousUnavailable && !tierHandledByInvidious) {
        break;
      }
    }

    // If InnerTube was healthy across all tiers but yielded 0 verified videos total,
    // attempt one Invidious backup pass on the broadest tier (without ever marking healthy-empty as 'blocked').
    if (
      collected.length === 0 &&
      !innertubeUnavailable &&
      !invidiousUnavailable &&
      !request.signal?.aborted
    ) {
      const backupTier = tiers[1] ?? tiers[0];
      if (backupTier) {
        const invRes = await this.runInvidiousDeduped(
          backupTier.query,
          request.language,
          limit,
          strictShortsOnly,
          request.signal,
          strictShortsOnly,
        );
        if (invRes.status === 'ok' && invRes.videos.length > 0) {
          await verifyAndMerge(invRes.videos, 'invidious', backupTier.tier);
        }
      }
    }

    if (collected.length > 0) {
      return {
        videos: collected,
        source: winningSource === 'none' ? 'innertube' : winningSource,
        status: 'ok',
        tiersAttempted,
        winningTier,
        attemptedQueries,
        healthSnapshot: this.getHealthSnapshot(),
      };
    }

    if (innertubeUnavailable && invidiousUnavailable) {
      return {
        videos: [],
        source: 'none',
        status: 'blocked',
        tiersAttempted,
        attemptedQueries,
        errorReason:
          [innertubeReason, invidiousReason].filter(Boolean).join(' | ') || 'ZERO_COST_BLOCKED',
        healthSnapshot: this.getHealthSnapshot(),
      };
    }

    return {
      videos: [],
      source: 'none',
      status: 'empty',
      tiersAttempted,
      attemptedQueries,
      errorReason: innertubeUnavailable ? innertubeReason : undefined,
      healthSnapshot: this.getHealthSnapshot(),
    };
  }
}

export const zeroCostYouTubeEngine = new ZeroCostYouTubeEngine();
