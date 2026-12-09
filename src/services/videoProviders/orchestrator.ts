import { DailymotionProvider } from './dailymotion.ts';
import { InvidiousFallbackProvider } from './invidious.ts';
import { PeerTubeProvider } from './peertube.ts';
import {
  buildVideoDedupKey,
  FALLBACK_MAX_DURATION_SECONDS,
  FALLBACK_MIN_DURATION_SECONDS,
  type IVideoProvider,
  type NormalizedVideoCandidate,
  PROVIDER_CHAIN_ORDER,
  type ProviderFailoverEvent,
  type ProviderFailoverReason,
  type ProviderSearchRequest,
  type ProviderSearchResult,
  type VideoProviderId,
} from './types.ts';
import { WikimediaCommonsProvider } from './wikimedia.ts';

export const YOUTUBE_QUOTA_COOLDOWN_MS = 15 * 60 * 1000; // 15 minutes
export const FALLBACK_FAILURE_COOLDOWN_MS = 5 * 60 * 1000; // 5 minutes
export const FALLBACK_FAILURE_THRESHOLD = 3;

export interface CircuitBreakerSnapshot {
  youtubeQuotaOpen: boolean;
  youtubeCooldownUntilMs: number | null;
  providerStates: Record<
    VideoProviderId,
    {
      consecutiveFailures: number;
      cooldownUntilMs: number | null;
      isOpen: boolean;
    }
  >;
}

export interface ProviderAttemptTrace {
  provider: VideoProviderId;
  skipped: boolean;
  skipReason?: 'QUOTA_CIRCUIT_OPEN' | 'PROVIDER_CIRCUIT_OPEN';
  rawCount: number;
  qualifiedCount: number;
  status?: ProviderSearchResult['status'];
  failoverReason?: ProviderFailoverReason;
  errorReason?: string;
}

export interface QualifyResult<TQualified> {
  accepted: TQualified[];
  rejectedCount?: number;
  droppedReasons?: Record<string, number>;
}

export interface OrchestratorDiscoverOptions<TQualified = NormalizedVideoCandidate> {
  request: ProviderSearchRequest;
  /**
   * Optional YouTube Priority #1 provider override (allows injecting per-request adapter wrapping existing YouTube logic).
   */
  youtubeProvider?: IVideoProvider;
  /**
   * Optional existing composite keys (`${PROVIDER}:${externalVideoId}`) to deduplicate across providers.
   */
  seenKeys?: Set<string>;
  /**
   * Exact existing quality gate (e.g. `verifyCandidatesWithStrictGate` or `evaluateHardGates` + `calculateRelevanceScore`).
   * If 0 candidates pass this gate, Trigger B activates and the orchestrator automatically fails over to the next provider.
   */
  qualifyCandidates?: (
    candidates: NormalizedVideoCandidate[],
    providerId: VideoProviderId,
  ) => Promise<QualifyResult<TQualified>> | QualifyResult<TQualified>;
  /**
   * Optional callback invoked whenever failover or circuit breaker state transitions occur.
   */
  onFailoverEvent?: (event: ProviderFailoverEvent) => void;
  /**
   * Minimum number of qualified videos desired before stopping the failover chain (default: 1).
   */
  minQualifiedVideos?: number;
  /**
   * When true, skips Priority #1 YouTube and queries only Stage 4 alternative providers
   * (Invidious -> Dailymotion -> PeerTube -> Wikimedia).
   */
  skipYouTube?: boolean;
}

export interface OrchestratorDiscoverResult<TQualified = NormalizedVideoCandidate> {
  accepted: TQualified[];
  rawCandidates: NormalizedVideoCandidate[];
  winningProvider: VideoProviderId | null;
  triedProviders: ProviderAttemptTrace[];
  youtubeCircuitOpen: boolean;
  allProvidersExhausted: boolean;
  aborted: boolean;
}

interface ProviderCircuitState {
  consecutiveFailures: number;
  cooldownUntilMs: number | null;
}

export interface MultiProviderOrchestratorConfig {
  providers?: Partial<Record<VideoProviderId, IVideoProvider>>;
  /** Explicitly opt into default Invidious provider even when passing a partial custom `providers` map. */
  includeDefaultInvidious?: boolean;
  nowFn?: () => number;
  youtubeCooldownMs?: number;
  fallbackCooldownMs?: number;
  fallbackFailureThreshold?: number;
  logger?: Pick<Console, 'info' | 'warn'>;
}

export class MultiProviderOrchestrator {
  private readonly providers: Map<VideoProviderId, IVideoProvider>;
  private readonly nowFn: () => number;
  private readonly youtubeCooldownMs: number;
  private readonly fallbackCooldownMs: number;
  private readonly fallbackFailureThreshold: number;
  private readonly logger: Pick<Console, 'info' | 'warn'>;

  private youtubeQuotaCooldownUntilMs: number | null = null;
  private lastYouTubeKeySignature: string | null = null;
  private lastYouTubeCircuitReason: string | null = null;
  private readonly circuitStates: Record<VideoProviderId, ProviderCircuitState> = {
    youtube: { consecutiveFailures: 0, cooldownUntilMs: null },
    invidious: { consecutiveFailures: 0, cooldownUntilMs: null },
    dailymotion: { consecutiveFailures: 0, cooldownUntilMs: null },
    peertube: { consecutiveFailures: 0, cooldownUntilMs: null },
    wikimedia: { consecutiveFailures: 0, cooldownUntilMs: null },
  };

  constructor(config?: MultiProviderOrchestratorConfig) {
    this.nowFn = config?.nowFn ?? (() => Date.now());
    this.youtubeCooldownMs = config?.youtubeCooldownMs ?? YOUTUBE_QUOTA_COOLDOWN_MS;
    this.fallbackCooldownMs = config?.fallbackCooldownMs ?? FALLBACK_FAILURE_COOLDOWN_MS;
    this.fallbackFailureThreshold = config?.fallbackFailureThreshold ?? FALLBACK_FAILURE_THRESHOLD;
    this.logger = config?.logger ?? console;

    this.providers = new Map<VideoProviderId, IVideoProvider>();
    if (config?.providers?.invidious) {
      this.providers.set('invidious', config.providers.invidious);
    } else if (!config?.providers || config.includeDefaultInvidious) {
      // Production default: full Stage 4 alternative provider chain (Invidious -> Dailymotion -> PeerTube -> Wikimedia)
      this.providers.set('invidious', new InvidiousFallbackProvider());
    }
    this.providers.set('dailymotion', config?.providers?.dailymotion ?? new DailymotionProvider());
    this.providers.set('peertube', config?.providers?.peertube ?? new PeerTubeProvider());
    this.providers.set('wikimedia', config?.providers?.wikimedia ?? new WikimediaCommonsProvider());
    if (config?.providers?.youtube) {
      this.providers.set('youtube', config.providers.youtube);
    }
  }

  public isYouTubeQuotaCircuitOpen(): boolean {
    if (this.youtubeQuotaCooldownUntilMs === null) return false;
    if (this.nowFn() >= this.youtubeQuotaCooldownUntilMs) {
      this.youtubeQuotaCooldownUntilMs = null;
      return false;
    }
    return true;
  }

  public isProviderCircuitOpen(providerId: VideoProviderId): boolean {
    if (providerId === 'youtube' && this.isYouTubeQuotaCircuitOpen()) {
      return true;
    }
    const state = this.circuitStates[providerId];
    if (state.cooldownUntilMs === null) return false;
    if (this.nowFn() >= state.cooldownUntilMs) {
      state.cooldownUntilMs = null;
      state.consecutiveFailures = 0;
      return false;
    }
    return true;
  }

  public openYouTubeQuotaCircuit(reason: string, onFailoverEvent?: (event: ProviderFailoverEvent) => void): void {
    const alreadyOpen = this.isYouTubeQuotaCircuitOpen();
    this.youtubeQuotaCooldownUntilMs = this.nowFn() + this.youtubeCooldownMs;
    this.lastYouTubeCircuitReason = reason;
    if (!alreadyOpen) {
      this.logger.info(
        `[CircuitBreaker] YouTube quota/API cooldown opened for ${Math.round(this.youtubeCooldownMs / 60_000)}m (${reason})`,
      );
      this.logger.info(
        '[ProviderOrchestrator] YouTube API unavailable/quota exceeded -> bypassing directly to fallback providers',
      );
      onFailoverEvent?.({
        type: 'youtube_circuit_opened',
        fromProvider: 'youtube',
        toProvider: this.providers.has('invidious') ? 'invidious' : 'dailymotion',
        reason: 'QUOTA_EXHAUSTED',
        detail: reason,
        timestamp: new Date(this.nowFn()).toISOString(),
      });
    }
  }

  public getLastYouTubeCircuitReason(): string | null {
    return this.isYouTubeQuotaCircuitOpen() ? this.lastYouTubeCircuitReason : null;
  }

  /**
   * Resets the YouTube circuit breaker immediately if the configured API key signature changed
   * (for example, when the user replaces an exhausted key with a new working API key).
   */
  public syncYouTubeKeySignature(signature: string): boolean {
    const normalized = signature.trim();
    if (!normalized) return false;
    if (this.lastYouTubeKeySignature !== null && this.lastYouTubeKeySignature !== normalized) {
      this.youtubeQuotaCooldownUntilMs = null;
      this.lastYouTubeCircuitReason = null;
      this.circuitStates.youtube = { consecutiveFailures: 0, cooldownUntilMs: null };
      this.lastYouTubeKeySignature = normalized;
      return true;
    }
    this.lastYouTubeKeySignature = normalized;
    return false;
  }

  public resetCircuitBreakers(): void {
    this.youtubeQuotaCooldownUntilMs = null;
    this.lastYouTubeCircuitReason = null;
    for (const id of PROVIDER_CHAIN_ORDER) {
      this.circuitStates[id] = { consecutiveFailures: 0, cooldownUntilMs: null };
    }
  }

  public getCircuitSnapshot(): CircuitBreakerSnapshot {
    const now = this.nowFn();
    const ytOpen = this.isYouTubeQuotaCircuitOpen();
    const providerStates = {} as CircuitBreakerSnapshot['providerStates'];
    for (const id of PROVIDER_CHAIN_ORDER) {
      const st = this.circuitStates[id];
      const open = id === 'youtube' ? ytOpen || (st.cooldownUntilMs !== null && now < st.cooldownUntilMs) : st.cooldownUntilMs !== null && now < st.cooldownUntilMs;
      providerStates[id] = {
        consecutiveFailures: st.consecutiveFailures,
        cooldownUntilMs: id === 'youtube' ? (this.youtubeQuotaCooldownUntilMs ?? st.cooldownUntilMs) : st.cooldownUntilMs,
        isOpen: open,
      };
    }
    return {
      youtubeQuotaOpen: ytOpen,
      youtubeCooldownUntilMs: this.youtubeQuotaCooldownUntilMs,
      providerStates,
    };
  }

  private recordProviderOutcome(
    providerId: VideoProviderId,
    status: ProviderSearchResult['status'],
    errorReason?: string,
    onFailoverEvent?: (event: ProviderFailoverEvent) => void,
  ): void {
    const state = this.circuitStates[providerId];

    if (providerId === 'youtube' && status === 'quota_exceeded') {
      this.openYouTubeQuotaCircuit(errorReason ?? 'QUOTA_EXHAUSTED', onFailoverEvent);
      return;
    }

    if (status === 'ok' || status === 'empty') {
      state.consecutiveFailures = 0;
      state.cooldownUntilMs = null;
      return;
    }

    // status === 'error' or fallback 'quota_exceeded'
    state.consecutiveFailures += 1;
    if (state.consecutiveFailures >= this.fallbackFailureThreshold) {
      state.cooldownUntilMs = this.nowFn() + this.fallbackCooldownMs;
      this.logger.info(
        `[CircuitBreaker] Provider "${providerId}" reached ${state.consecutiveFailures} consecutive misses -> cooldown for ${Math.round(this.fallbackCooldownMs / 60_000)}m (${errorReason ?? 'unavailable'})`,
      );
      onFailoverEvent?.({
        type: 'provider_circuit_opened',
        fromProvider: providerId,
        reason: 'PROVIDER_CIRCUIT_OPEN',
        detail: errorReason,
        timestamp: new Date(this.nowFn()).toISOString(),
      });
    }
  }

  public async discover<TQualified = NormalizedVideoCandidate>(
    options: OrchestratorDiscoverOptions<TQualified>,
  ): Promise<OrchestratorDiscoverResult<TQualified>> {
    const { request, onFailoverEvent } = options;
    const minQualified = Math.max(1, options.minQualifiedVideos ?? 1);
    const seenKeys = options.seenKeys ?? new Set<string>();
    const triedProviders: ProviderAttemptTrace[] = [];

    if (request.signal?.aborted) {
      return {
        accepted: [],
        rawCandidates: [],
        winningProvider: null,
        triedProviders,
        youtubeCircuitOpen: this.isYouTubeQuotaCircuitOpen(),
        allProvidersExhausted: false,
        aborted: true,
      };
    }

    for (let idx = 0; idx < PROVIDER_CHAIN_ORDER.length; idx++) {
      if (request.signal?.aborted) {
        return {
          accepted: [],
          rawCandidates: [],
          winningProvider: null,
          triedProviders,
          youtubeCircuitOpen: this.isYouTubeQuotaCircuitOpen(),
          allProvidersExhausted: false,
          aborted: true,
        };
      }

      const providerId = PROVIDER_CHAIN_ORDER[idx]!;
      if (providerId === 'youtube' && options.skipYouTube) {
        continue;
      }
      const nextProviderId = PROVIDER_CHAIN_ORDER[idx + 1];
      const provider =
        providerId === 'youtube'
          ? options.youtubeProvider ?? this.providers.get('youtube')
          : this.providers.get(providerId);

      if (!provider) continue;

      // Instant 0ms circuit-breaker bypass
      if (providerId === 'youtube' && this.isYouTubeQuotaCircuitOpen()) {
        this.logger.info(
          '[ProviderOrchestrator] YouTube API unavailable/quota exceeded -> bypassing directly to fallback providers',
        );
        triedProviders.push({
          provider: providerId,
          skipped: true,
          skipReason: 'QUOTA_CIRCUIT_OPEN',
          rawCount: 0,
          qualifiedCount: 0,
          failoverReason: 'QUOTA_CIRCUIT_OPEN',
        });
        continue;
      }

      if (this.isProviderCircuitOpen(providerId)) {
        this.logger.info(
          `[CircuitBreaker] Skipping "${providerId}" (cooldown active) -> moving to ${nextProviderId ?? 'end'}`,
        );
        triedProviders.push({
          provider: providerId,
          skipped: true,
          skipReason: 'PROVIDER_CIRCUIT_OPEN',
          rawCount: 0,
          qualifiedCount: 0,
          failoverReason: 'PROVIDER_CIRCUIT_OPEN',
        });
        continue;
      }

      // Fallback providers (Dailymotion, PeerTube, Wikimedia) allow up to 600s while preferring <= 240s,
      // whereas YouTube stays strictly on the caller's configured short-form duration limit.
      const providerRequest: ProviderSearchRequest =
        providerId === 'youtube'
          ? request
          : {
              ...request,
              minDurationSeconds:
                providerId === 'wikimedia'
                  ? Math.max(10, Math.min(request.minDurationSeconds ?? 10, 10))
                  : Math.max(
                      10,
                      Math.min(
                        request.minDurationSeconds ?? FALLBACK_MIN_DURATION_SECONDS,
                        FALLBACK_MIN_DURATION_SECONDS,
                      ),
                    ),
              maxDurationSeconds: Math.max(
                request.maxDurationSeconds ?? 240,
                FALLBACK_MAX_DURATION_SECONDS,
              ),
            };

      let searchResult: ProviderSearchResult;
      try {
        searchResult = await provider.search(providerRequest);
      } catch (err) {
        searchResult = {
          provider: providerId,
          videos: [],
          status: 'error',
          errorReason: err instanceof Error ? err.message : String(err),
        };
      }

      if (request.signal?.aborted) {
        return {
          accepted: [],
          rawCandidates: [],
          winningProvider: null,
          triedProviders,
          youtubeCircuitOpen: this.isYouTubeQuotaCircuitOpen(),
          allProvidersExhausted: false,
          aborted: true,
        };
      }

      // Record circuit breaker health
      this.recordProviderOutcome(providerId, searchResult.status, searchResult.errorReason, onFailoverEvent);

      const usedQuery = searchResult.queryUsed ?? request.query;
      const emitFallbackDiag = (
        rawCount: number,
        acceptedCount: number,
        droppedReasons: Record<string, number>,
      ) => {
        if (providerId === 'youtube') return;
        const entries = Object.entries(droppedReasons).filter(([, count]) => count > 0);
        const reasonsLabel =
          entries.length > 0 ? entries.map(([k, v]) => `${k}=${v}`).join(', ') : 'none';
        this.logger.info(
          `[Fallback:${provider.displayName}] query="${usedQuery}" -> rawCount=${rawCount} -> acceptedCount=${acceptedCount} (droppedReasons: ${reasonsLabel})`,
        );
        onFailoverEvent?.({
          type: 'fallback_diagnostic',
          provider: providerId,
          query: usedQuery,
          rawCount,
          acceptedCount,
          droppedReasons,
          timestamp: new Date(this.nowFn()).toISOString(),
        });
      };

      // Deduplicate raw candidates using composite key `${PROVIDER}:${externalVideoId}`
      const dedupedRaw: NormalizedVideoCandidate[] = [];
      const localSeen = new Set<string>();
      for (const candidate of searchResult.videos) {
        const key = buildVideoDedupKey(candidate.provider, candidate.externalVideoId);
        if (seenKeys.has(key) || localSeen.has(key)) continue;
        localSeen.add(key);
        dedupedRaw.push(candidate);
      }

      // Trigger A: Failure / Quota / Error / Timeout
      if (searchResult.status === 'quota_exceeded' || searchResult.status === 'error') {
        const isTimeout = Boolean(searchResult.errorReason && /timeout/i.test(searchResult.errorReason));
        const failoverReason: ProviderFailoverReason =
          searchResult.status === 'quota_exceeded'
            ? 'QUOTA_EXHAUSTED'
            : isTimeout
              ? 'TIMEOUT'
              : 'API_ERROR';

        emitFallbackDiag(0, 0, {
          [searchResult.errorReason || failoverReason]: 1,
        });

        triedProviders.push({
          provider: providerId,
          skipped: false,
          rawCount: 0,
          qualifiedCount: 0,
          status: searchResult.status,
          failoverReason,
          errorReason: searchResult.errorReason,
        });

        this.logger.info(
          `[ProviderOrchestrator] Switching from "${providerId}" to "${nextProviderId ?? 'ConceptFallback'}" (reason=${failoverReason})`,
        );
        onFailoverEvent?.({
          type: 'provider_failover',
          fromProvider: providerId,
          toProvider: nextProviderId,
          reason: failoverReason,
          detail: searchResult.errorReason,
          timestamp: new Date(this.nowFn()).toISOString(),
        });
        continue;
      }

      // Trigger B: Empty raw results
      if (dedupedRaw.length === 0) {
        emitFallbackDiag(0, 0, { NO_RAW_RESULTS: 1 });

        triedProviders.push({
          provider: providerId,
          skipped: false,
          rawCount: 0,
          qualifiedCount: 0,
          status: 'empty',
          failoverReason: 'NO_QUALIFYING_RESULTS',
        });

        this.logger.info(
          `[ProviderOrchestrator] Provider "${providerId}" returned 0 videos (NO_QUALIFYING_RESULTS) -> trying ${nextProviderId ?? 'ConceptFallback'}`,
        );
        onFailoverEvent?.({
          type: 'provider_failover',
          fromProvider: providerId,
          toProvider: nextProviderId,
          reason: 'NO_QUALIFYING_RESULTS',
          timestamp: new Date(this.nowFn()).toISOString(),
        });
        continue;
      }

      // Run caller's exact quality/relevance/context-lock gate
      let accepted: TQualified[];
      let droppedReasons: Record<string, number> = {};
      if (options.qualifyCandidates) {
        const qualified = await options.qualifyCandidates(dedupedRaw, providerId);
        accepted = qualified.accepted;
        droppedReasons = qualified.droppedReasons ?? {};
      } else {
        accepted = dedupedRaw as unknown as TQualified[];
      }

      if (request.signal?.aborted) {
        return {
          accepted: [],
          rawCandidates: [],
          winningProvider: null,
          triedProviders,
          youtubeCircuitOpen: this.isYouTubeQuotaCircuitOpen(),
          allProvidersExhausted: false,
          aborted: true,
        };
      }

      emitFallbackDiag(dedupedRaw.length, accepted.length, droppedReasons);

      if (accepted.length >= minQualified) {
        triedProviders.push({
          provider: providerId,
          skipped: false,
          rawCount: dedupedRaw.length,
          qualifiedCount: accepted.length,
          status: 'ok',
        });
        this.logger.info(
          `[ProviderOrchestrator] Winning provider="${providerId}" (qualified=${accepted.length}/${dedupedRaw.length})`,
        );
        onFailoverEvent?.({
          type: 'provider_selected',
          winningProvider: providerId,
          timestamp: new Date(this.nowFn()).toISOString(),
        });
        return {
          accepted,
          rawCandidates: dedupedRaw,
          winningProvider: providerId,
          triedProviders,
          youtubeCircuitOpen: this.isYouTubeQuotaCircuitOpen(),
          allProvidersExhausted: false,
          aborted: false,
        };
      }

      // Sticky YouTube Quality-Gate Retry (Pass 2):
      // When YouTube succeeded (`status === 'ok'`) with raw candidates but 0 passed the strict quality gate
      // (and YouTube's circuit is NOT open), run 1 deep retry pass on YouTube excluding rejected IDs
      // BEFORE leaving YouTube for Dailymotion -> PeerTube -> Wikimedia.
      let totalRawCount = dedupedRaw.length;
      if (
        providerId === 'youtube' &&
        searchResult.status === 'ok' &&
        accepted.length === 0 &&
        (request.retryPass ?? 1) < 2 &&
        !this.isYouTubeQuotaCircuitOpen() &&
        !this.isProviderCircuitOpen('youtube') &&
        !request.signal?.aborted
      ) {
        const rejectedIds = Array.from(
          new Set([
            ...(request.excludeVideoIds ?? []),
            ...dedupedRaw.map((c) => c.externalVideoId),
          ]),
        );

        this.logger.info(
          `[ProviderOrchestrator] YouTube Pass 1 yielded 0 qualifying videos out of ${dedupedRaw.length} -> running deep retry Pass 2 on YouTube (excluding ${rejectedIds.length} IDs)`,
        );

        let retryResult: ProviderSearchResult;
        try {
          retryResult = await provider.search({
            ...providerRequest,
            retryPass: 2,
            excludeVideoIds: rejectedIds,
          });
        } catch (err) {
          retryResult = {
            provider: providerId,
            videos: [],
            status: 'error',
            errorReason: err instanceof Error ? err.message : String(err),
          };
        }

        if (request.signal?.aborted) {
          return {
            accepted: [],
            rawCandidates: [],
            winningProvider: null,
            triedProviders,
            youtubeCircuitOpen: this.isYouTubeQuotaCircuitOpen(),
            allProvidersExhausted: false,
            aborted: true,
          };
        }

        this.recordProviderOutcome(
          providerId,
          retryResult.status,
          retryResult.errorReason,
          onFailoverEvent,
        );

        if (retryResult.status === 'quota_exceeded' || retryResult.status === 'error') {
          const isTimeout = Boolean(
            retryResult.errorReason && /timeout/i.test(retryResult.errorReason),
          );
          const failoverReason: ProviderFailoverReason =
            retryResult.status === 'quota_exceeded'
              ? 'QUOTA_EXHAUSTED'
              : isTimeout
                ? 'TIMEOUT'
                : 'API_ERROR';

          triedProviders.push({
            provider: providerId,
            skipped: false,
            rawCount: totalRawCount,
            qualifiedCount: 0,
            status: retryResult.status,
            failoverReason,
            errorReason: retryResult.errorReason,
          });
          this.logger.info(
            `[ProviderOrchestrator] Switching from "${providerId}" to "${nextProviderId ?? 'ConceptFallback'}" (reason=${failoverReason})`,
          );
          onFailoverEvent?.({
            type: 'provider_failover',
            fromProvider: providerId,
            toProvider: nextProviderId,
            reason: failoverReason,
            detail: retryResult.errorReason,
            timestamp: new Date(this.nowFn()).toISOString(),
          });
          continue;
        }

        const rejectedIdSet = new Set(rejectedIds);
        const retryDeduped: NormalizedVideoCandidate[] = [];
        for (const candidate of retryResult.videos) {
          if (rejectedIdSet.has(candidate.externalVideoId)) continue;
          const key = buildVideoDedupKey(candidate.provider, candidate.externalVideoId);
          if (seenKeys.has(key) || localSeen.has(key)) continue;
          localSeen.add(key);
          retryDeduped.push(candidate);
        }

        totalRawCount += retryDeduped.length;

        if (retryDeduped.length > 0) {
          let retryAccepted: TQualified[];
          if (options.qualifyCandidates) {
            const retryQualified = await options.qualifyCandidates(retryDeduped, providerId);
            retryAccepted = retryQualified.accepted;
          } else {
            retryAccepted = retryDeduped as unknown as TQualified[];
          }

          if (request.signal?.aborted) {
            return {
              accepted: [],
              rawCandidates: [],
              winningProvider: null,
              triedProviders,
              youtubeCircuitOpen: this.isYouTubeQuotaCircuitOpen(),
              allProvidersExhausted: false,
              aborted: true,
            };
          }

          if (retryAccepted.length >= minQualified) {
            triedProviders.push({
              provider: providerId,
              skipped: false,
              rawCount: totalRawCount,
              qualifiedCount: retryAccepted.length,
              status: 'ok',
            });
            this.logger.info(
              `[ProviderOrchestrator] Winning provider="${providerId}" on Pass 2 (qualified=${retryAccepted.length}/${retryDeduped.length})`,
            );
            onFailoverEvent?.({
              type: 'provider_selected',
              winningProvider: providerId,
              timestamp: new Date(this.nowFn()).toISOString(),
            });
            return {
              accepted: retryAccepted,
              rawCandidates: [...dedupedRaw, ...retryDeduped],
              winningProvider: providerId,
              triedProviders,
              youtubeCircuitOpen: this.isYouTubeQuotaCircuitOpen(),
              allProvidersExhausted: false,
              aborted: false,
            };
          }
        }
      }

      // Trigger B: Candidates returned, but 0 passed strict quality/relevance filter!
      triedProviders.push({
        provider: providerId,
        skipped: false,
        rawCount: totalRawCount,
        qualifiedCount: accepted.length,
        status: 'empty',
        failoverReason: 'NO_QUALIFYING_RESULTS',
      });
      this.logger.info(
        `[ProviderOrchestrator] Provider "${providerId}" yielded 0 qualifying videos out of ${totalRawCount} (NO_QUALIFYING_RESULTS) -> trying ${nextProviderId ?? 'ConceptFallback'}`,
      );
      onFailoverEvent?.({
        type: 'provider_failover',
        fromProvider: providerId,
        toProvider: nextProviderId,
        reason: 'NO_QUALIFYING_RESULTS',
        timestamp: new Date(this.nowFn()).toISOString(),
      });
    }

    return {
      accepted: [],
      rawCandidates: [],
      winningProvider: null,
      triedProviders,
      youtubeCircuitOpen: this.isYouTubeQuotaCircuitOpen(),
      allProvidersExhausted: true,
      aborted: false,
    };
  }
}

export const defaultMultiProviderOrchestrator = new MultiProviderOrchestrator();
