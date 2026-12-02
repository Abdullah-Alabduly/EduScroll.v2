import { uuidv7 } from '../contracts.js';
import {
  type AdaptiveFeedConfig,
  type AdaptiveTransitionNotification,
  DEFAULT_ADAPTIVE_CONFIG,
  type FeedMode,
  type FeedSessionState,
  type FeedTransitionReason,
  type ScoredCandidate,
} from './types.js';

// ============================================================================
// Phase I / Sections 12, 13, 14, 15 — Centralized Adaptive Feed State Machine
//
// Supported states:
//   - INTEREST_MODE
//   - DOCUMENT_ANALYZING
//   - DOCUMENT_MODE
//   - FALLBACK_PREPARING
//   - DOCUMENT_CONTENT_EXHAUSTED
//
// Features:
//   - Validated state transition graph
//   - Batch-based relevance monitoring (3 consecutive low batches < 65)
//   - Silent fallback preparation (no premature notification, no playback interrupt)
//   - Exact bilingual EN/AR non-intrusive transition notification with dedup ID
//   - Hysteresis + cooldown protection for returning to DOCUMENT_MODE
// ============================================================================

export const ALLOWED_FEED_TRANSITIONS: Record<FeedMode, FeedMode[]> = {
  INTEREST_MODE: ['DOCUMENT_ANALYZING', 'DOCUMENT_MODE'],
  DOCUMENT_ANALYZING: ['DOCUMENT_MODE', 'INTEREST_MODE'],
  DOCUMENT_MODE: ['FALLBACK_PREPARING', 'DOCUMENT_CONTENT_EXHAUSTED', 'INTEREST_MODE', 'DOCUMENT_ANALYZING'],
  FALLBACK_PREPARING: ['DOCUMENT_MODE', 'DOCUMENT_CONTENT_EXHAUSTED', 'INTEREST_MODE'],
  DOCUMENT_CONTENT_EXHAUSTED: ['INTEREST_MODE', 'DOCUMENT_MODE', 'DOCUMENT_ANALYZING'],
};

export const FALLBACK_NOTIFICATION_COPY = {
  default: {
    en: "We've explored most videos related to your document. We're now showing videos based on your interests to help you continue learning.",
    ar: 'استكشفنا معظم الفيديوهات المرتبطة بملفك. نعرض لك الآن فيديوهات بناءً على اهتماماتك لمواصلة التعلم.',
  },
  providerLimited: {
    en: "Current provider results for your document are limited right now. We're showing videos based on your interests while keeping your study session ready.",
    ar: 'نتائج مزود الفيديو المرتبطة بملفك محدودة حالياً. نعرض لك الآن فيديوهات بناءً على اهتماماتك مع إبقاء جلسة دراستك متاحة للعودة.',
  },
  returnedToDocument: {
    en: 'Fresh high-relevance videos matching your document are available again. Returning to your document feed.',
    ar: 'توفرت فيديوهات جديدة عالية الصلة بملفك الدراسي. تمت العودة إلى خلاصة ملفك.',
  },
} as const;

export function isValidFeedTransition(from: FeedMode, to: FeedMode): boolean {
  if (from === to) return true;
  return ALLOWED_FEED_TRANSITIONS[from]?.includes(to) ?? false;
}

export function createInitialFeedSessionState(
  userId: string,
  activeDocumentSessionId: string | null = null,
  initialMode: FeedMode = activeDocumentSessionId ? 'DOCUMENT_MODE' : 'INTEREST_MODE',
): FeedSessionState {
  return {
    id: uuidv7(),
    userId,
    activeDocumentSessionId,
    currentMode: initialMode,
    consecutiveLowBatches: 0,
    lastTransitionAt: null,
    lastTransitionReason: null,
    lastNotifiedTransitionId: null,
    fallbackPreparedCount: 0,
    updatedAt: new Date().toISOString(),
  };
}

export function isTransitionCooldownActive(
  state: FeedSessionState,
  config: AdaptiveFeedConfig = DEFAULT_ADAPTIVE_CONFIG,
  nowMs: number = Date.now(),
): boolean {
  if (!state.lastTransitionAt || config.transitionCooldownMs <= 0) return false;
  const lastMs = Date.parse(state.lastTransitionAt);
  if (!Number.isFinite(lastMs)) return false;
  return nowMs - lastMs < config.transitionCooldownMs;
}

export interface BatchEvaluationMetrics {
  candidateCount: number;
  acceptedCount: number;
  averageRelevance: number;
  isHealthyBatch: boolean;
  isLowRelevanceBatch: boolean;
  qualifiesForReturn: boolean;
}

/**
 * Evaluates an entire candidate batch (never a single candidate alone unless batch size === 1
 * and below floor) against configurable relevance and hysteresis thresholds.
 */
export function evaluateBatchRelevance(
  candidates: ScoredCandidate[],
  config: AdaptiveFeedConfig = DEFAULT_ADAPTIVE_CONFIG,
): BatchEvaluationMetrics {
  if (candidates.length === 0) {
    return {
      candidateCount: 0,
      acceptedCount: 0,
      averageRelevance: 0,
      isHealthyBatch: false,
      isLowRelevanceBatch: true,
      qualifiesForReturn: false,
    };
  }

  const totalScore = candidates.reduce((acc, c) => acc + c.score, 0);
  const averageRelevance = Number((totalScore / candidates.length).toFixed(2));
  const accepted = candidates.filter((c) => c.score >= config.minAcceptedRelevanceScore);
  const highRelevanceForReturn = candidates.filter(
    (c) => c.score >= config.returnToDocumentRelevanceTarget,
  );

  // Batch is considered low-relevance if average score < minAccepted (65) OR fewer than minFallbackBatchSize accepted
  const isLowRelevanceBatch =
    averageRelevance < config.minAcceptedRelevanceScore ||
    accepted.length < Math.min(config.minFallbackBatchSize, candidates.length);

  const isHealthyBatch =
    averageRelevance >= config.healthyRelevanceTarget &&
    accepted.length >= Math.min(config.minFallbackBatchSize, candidates.length);

  // Hysteresis: returning to Document Mode requires stronger relevance (>= 78) and enough verified items
  const qualifiesForReturn =
    highRelevanceForReturn.length >= config.minReturnBatchSize &&
    averageRelevance >= config.returnToDocumentRelevanceTarget;

  return {
    candidateCount: candidates.length,
    acceptedCount: accepted.length,
    averageRelevance,
    isHealthyBatch,
    isLowRelevanceBatch,
    qualifiesForReturn,
  };
}

export interface AdaptiveTransitionResult {
  nextState: FeedSessionState;
  transitioned: boolean;
  fromMode: FeedMode;
  toMode: FeedMode;
  reason: FeedTransitionReason | null;
  prepareInterestFallback: boolean;
  notification: AdaptiveTransitionNotification | null;
  metrics: BatchEvaluationMetrics;
}

/**
 * Explicit validated mode transition (e.g., document upload starts, analysis completes/fails,
 * or user manually switches between Document Mode and Interest Mode).
 */
export function applyExplicitModeTransition(
  state: FeedSessionState,
  targetMode: FeedMode,
  reason: FeedTransitionReason,
  options: {
    activeDocumentSessionId?: string | null;
    nowMs?: number;
  } = {},
): AdaptiveTransitionResult {
  const nowIso = new Date(options.nowMs ?? Date.now()).toISOString();
  const fromMode = state.currentMode;

  if (!isValidFeedTransition(fromMode, targetMode)) {
    throw new Error(`Invalid feed mode transition: ${fromMode} -> ${targetMode}`);
  }

  const nextActiveDocId =
    options.activeDocumentSessionId !== undefined
      ? options.activeDocumentSessionId
      : state.activeDocumentSessionId;

  const transitioned = fromMode !== targetMode;
  const nextState: FeedSessionState = {
    ...state,
    activeDocumentSessionId: nextActiveDocId,
    currentMode: targetMode,
    consecutiveLowBatches: targetMode === 'DOCUMENT_MODE' ? 0 : state.consecutiveLowBatches,
    lastTransitionAt: transitioned ? nowIso : state.lastTransitionAt,
    lastTransitionReason: transitioned ? reason : state.lastTransitionReason,
    updatedAt: nowIso,
  };

  return {
    nextState,
    transitioned,
    fromMode,
    toMode: targetMode,
    reason: transitioned ? reason : null,
    prepareInterestFallback: false,
    notification: null,
    metrics: evaluateBatchRelevance([]),
  };
}

/**
 * Core Adaptive Feed State Machine step (Sections 12-15):
 * Processes a newly discovered & scored document batch and determines whether to:
 *  - Stay in DOCUMENT_MODE
 *  - Enter FALLBACK_PREPARING (silently prepare interest candidates, no notification!)
 *  - Recover back to DOCUMENT_MODE
 *  - Transition to INTEREST_MODE (with non-intrusive bilingual notification)
 *  - Return from INTEREST_MODE back to DOCUMENT_MODE (cooldown + hysteresis gated)
 */
export function processDocumentBatchAdaptive(input: {
  state: FeedSessionState;
  batchCandidates: ScoredCandidate[];
  providerLimited?: boolean;
  documentSessionActive?: boolean;
  adaptiveFallbackEnabled?: boolean;
  config?: AdaptiveFeedConfig;
  nowMs?: number;
}): AdaptiveTransitionResult {
  const config = input.config ?? DEFAULT_ADAPTIVE_CONFIG;
  const nowMs = input.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const state = input.state;
  const fromMode = state.currentMode;
  const metrics = evaluateBatchRelevance(input.batchCandidates, config);
  const docActive = input.documentSessionActive ?? Boolean(state.activeDocumentSessionId);
  const fallbackEnabled = input.adaptiveFallbackEnabled ?? true;

  // Case A: Currently in INTEREST_MODE or DOCUMENT_CONTENT_EXHAUSTED — check Return-to-Document hysteresis
  if (fromMode === 'INTEREST_MODE' || fromMode === 'DOCUMENT_CONTENT_EXHAUSTED') {
    const cooldownActive = isTransitionCooldownActive(state, config, nowMs);
    if (docActive && !cooldownActive && metrics.qualifiesForReturn) {
      const transitionId = uuidv7(nowMs);
      const nextState: FeedSessionState = {
        ...state,
        currentMode: 'DOCUMENT_MODE',
        consecutiveLowBatches: 0,
        lastTransitionAt: nowIso,
        lastTransitionReason: 'RETURN_TO_DOCUMENT',
        lastNotifiedTransitionId: transitionId,
        updatedAt: nowIso,
      };
      return {
        nextState,
        transitioned: true,
        fromMode,
        toMode: 'DOCUMENT_MODE',
        reason: 'RETURN_TO_DOCUMENT',
        prepareInterestFallback: false,
        notification: {
          transitionId,
          fromMode,
          toMode: 'DOCUMENT_MODE',
          reason: 'RETURN_TO_DOCUMENT',
          messageEn: FALLBACK_NOTIFICATION_COPY.returnedToDocument.en,
          messageAr: FALLBACK_NOTIFICATION_COPY.returnedToDocument.ar,
          canReturnToDocument: false,
          createdAt: nowIso,
        },
        metrics,
      };
    }

    return {
      nextState: { ...state, updatedAt: nowIso },
      transitioned: false,
      fromMode,
      toMode: fromMode,
      reason: null,
      prepareInterestFallback: false,
      notification: null,
      metrics,
    };
  }

  // Case B: Currently in DOCUMENT_MODE or FALLBACK_PREPARING
  if (fromMode === 'DOCUMENT_MODE' || fromMode === 'FALLBACK_PREPARING') {
    // Healthy or acceptable document batch -> keep/restore DOCUMENT_MODE and reset low counter
    if (!metrics.isLowRelevanceBatch && !input.providerLimited) {
      const recovered = fromMode === 'FALLBACK_PREPARING';
      const nextState: FeedSessionState = {
        ...state,
        currentMode: 'DOCUMENT_MODE',
        consecutiveLowBatches: 0,
        lastTransitionAt: recovered ? nowIso : state.lastTransitionAt,
        lastTransitionReason: recovered ? 'RELEVANCE_RECOVERED' : state.lastTransitionReason,
        updatedAt: nowIso,
      };
      return {
        nextState,
        transitioned: recovered,
        fromMode,
        toMode: 'DOCUMENT_MODE',
        reason: recovered ? 'RELEVANCE_RECOVERED' : null,
        prepareInterestFallback: false,
        notification: null,
        metrics,
      };
    }

    // If adaptive fallback is disabled by user settings, retain DOCUMENT_MODE cleanly
    if (!fallbackEnabled) {
      return {
        nextState: {
          ...state,
          consecutiveLowBatches: state.consecutiveLowBatches + 1,
          updatedAt: nowIso,
        },
        transitioned: false,
        fromMode,
        toMode: fromMode,
        reason: null,
        prepareInterestFallback: false,
        notification: null,
        metrics,
      };
    }

    const nextConsecutiveLow = state.consecutiveLowBatches + 1;
    const strictlyEmptyBatch = metrics.candidateCount === 0;
    const confirmedLowBatches = nextConsecutiveLow >= config.lowRelevanceConfirmationBatches;
    const shouldTransitionNow =
      confirmedLowBatches ||
      (strictlyEmptyBatch && (fromMode === 'FALLBACK_PREPARING' || Boolean(input.providerLimited))) ||
      (strictlyEmptyBatch && config.lowRelevanceConfirmationBatches <= 1);

    // Cooldown prevents rapid ping-ponging between major user-visible modes (DOCUMENT_MODE <-> INTEREST_MODE),
    // not silent FALLBACK_PREPARING confirming its own transition to INTEREST_MODE.
    const cooldownActive =
      state.lastTransitionReason !== 'LOW_RELEVANCE_DETECTED' &&
      isTransitionCooldownActive(state, config, nowMs);
    if (shouldTransitionNow && (!cooldownActive || strictlyEmptyBatch)) {
      const transitionId = uuidv7(nowMs);
      const reason: FeedTransitionReason = input.providerLimited
        ? 'PROVIDER_LIMITATIONS'
        : confirmedLowBatches
          ? 'LOW_RELEVANCE_CONFIRMED'
          : 'NO_VALID_DOCUMENT_VIDEOS';

      const copy =
        reason === 'PROVIDER_LIMITATIONS'
          ? FALLBACK_NOTIFICATION_COPY.providerLimited
          : FALLBACK_NOTIFICATION_COPY.default;

      // Avoid duplicate notification if somehow already emitted
      const shouldEmitNotification = state.lastNotifiedTransitionId !== transitionId;

      const nextState: FeedSessionState = {
        ...state,
        currentMode: 'INTEREST_MODE',
        consecutiveLowBatches: nextConsecutiveLow,
        lastTransitionAt: nowIso,
        lastTransitionReason: reason,
        lastNotifiedTransitionId: shouldEmitNotification ? transitionId : state.lastNotifiedTransitionId,
        updatedAt: nowIso,
      };

      return {
        nextState,
        transitioned: true,
        fromMode,
        toMode: 'INTEREST_MODE',
        reason,
        prepareInterestFallback: true,
        notification: shouldEmitNotification
          ? {
              transitionId,
              fromMode,
              toMode: 'INTEREST_MODE',
              reason,
              messageEn: copy.en,
              messageAr: copy.ar,
              canReturnToDocument: docActive,
              createdAt: nowIso,
            }
          : null,
        metrics,
      };
    }

    // Not yet confirmed for transition -> silently enter/stay in FALLBACK_PREPARING
    // Background interest preparation happens WITHOUT notifying or interrupting playback
    const enteringPreparing = fromMode !== 'FALLBACK_PREPARING';
    const nextState: FeedSessionState = {
      ...state,
      currentMode: 'FALLBACK_PREPARING',
      consecutiveLowBatches: nextConsecutiveLow,
      lastTransitionAt: enteringPreparing ? nowIso : state.lastTransitionAt,
      lastTransitionReason: enteringPreparing ? 'LOW_RELEVANCE_DETECTED' : state.lastTransitionReason,
      updatedAt: nowIso,
    };

    return {
      nextState,
      transitioned: enteringPreparing,
      fromMode,
      toMode: 'FALLBACK_PREPARING',
      reason: enteringPreparing ? 'LOW_RELEVANCE_DETECTED' : null,
      prepareInterestFallback: true,
      notification: null, // NEVER notify prematurely during FALLBACK_PREPARING
      metrics,
    };
  }

  return {
    nextState: { ...state, updatedAt: nowIso },
    transitioned: false,
    fromMode,
    toMode: fromMode,
    reason: null,
    prepareInterestFallback: false,
    notification: null,
    metrics,
  };
}
