import { Router } from 'express';
import { z } from 'zod';
import {
  ACADEMIC_SPECIALIZATIONS,
  DEFAULT_ADAPTIVE_CONFIG,
  INTEREST_TOPIC_CATALOG,
  RecommendationEventSchema,
  UpdateUserPreferencesSchema,
} from '../../src/shared/recommendation/index.ts';
import { store } from '../store.ts';
import { getAiProviderConfiguration, resolveActiveAnalysisModelSummary } from './ai-analysis.ts';
import { firestoreAdmin } from './firebase/admin.ts';
import { requireAuthMiddleware } from './identity.ts';
import { embeddingProvider } from './recommendation-providers.ts';
import {
  buildInterestFeedForUser,
  getAdaptiveFeedForUser,
  ingestRecommendationEvent,
  invalidatePreparedInterestFallbackCache,
  loadNextAdaptiveBatchForUser,
  switchUserFeedMode,
} from './recommendation-service.ts';
import {
  type AppRequest,
  isValidRouteId,
  logStructured,
  redactSensitiveText,
  sendError,
  sendSuccess,
} from './shared.ts';

const NextBatchBodySchema = z.object({
  sessionId: z.string().trim().min(1).max(80).optional(),
  page: z.number().int().min(1).max(20).optional(),
  concept: z.string().trim().max(80).optional(),
  existingExternalVideoIds: z.array(z.string().trim().min(1).max(32)).max(200).optional(),
});

const SwitchModeBodySchema = z.object({
  mode: z.enum(['DOCUMENT_MODE', 'INTEREST_MODE']),
  documentSessionId: z.string().trim().min(1).max(80).optional(),
});

const MarkSeenVideosBodySchema = z.object({
  entries: z
    .array(
      z
        .object({
          videoId: z.string().trim().min(1).max(80).optional(),
          externalVideoId: z.string().trim().min(1).max(64).optional(),
          surface: z.enum(['reels', 'home']).optional(),
        })
        .refine((e) => Boolean(e.videoId || e.externalVideoId), 'Video identifier required'),
    )
    .min(1)
    .max(50),
});

function parseBoundedCsvParam(raw: unknown, maxItems: number, maxItemLen: number = 64): string[] {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  return raw
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0 && entry.length <= maxItemLen)
    .slice(0, maxItems);
}

function parseDailySeedParam(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!/^[a-zA-Z0-9:_-]{4,64}$/.test(trimmed)) return undefined;
  return trimmed;
}

export function createRecommendationRouter(): Router {
  const router = Router();

  // User Learning Preference Profile (Section 3)
  router.get('/preferences', requireAuthMiddleware, (req: AppRequest, res) => {
    const preferences = store.getUserPreferences(req.userId!);
    sendSuccess(req, res, {
      preferences,
      specializations: ACADEMIC_SPECIALIZATIONS,
      interestCatalog: INTEREST_TOPIC_CATALOG,
    });
  });

  router.put('/preferences', requireAuthMiddleware, (req: AppRequest, res) => {
    const parsed = UpdateUserPreferencesSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      sendError(req, res, 'VALIDATION_ERROR', { issues: parsed.error.issues });
      return;
    }

    const preferences = store.upsertUserPreferences(req.userId!, parsed.data);
    invalidatePreparedInterestFallbackCache(req.userId!);
    if (firestoreAdmin.isAvailable()) {
      const targetUid = req.firebaseUid ?? req.userId!;
      const combinedInterests = Array.from(
        new Set([
          ...preferences.selectedInterests,
          ...preferences.preferredLearningTopics,
        ]),
      ).slice(0, 25);
      const onboardingCompleted =
        combinedInterests.length > 0 || preferences.academicSpecialization.trim().length > 0;
      void firestoreAdmin.updateUserInterests(targetUid, combinedInterests, onboardingCompleted);
    }
    sendSuccess(req, res, { preferences });
  });

  // Unified Adaptive Feed (Document Mode or Interest Mode; works with 0 documents)
  router.get('/feed/adaptive', requireAuthMiddleware, async (req: AppRequest, res) => {
    try {
      const sessionId =
        typeof req.query.sessionId === 'string' && req.query.sessionId.trim()
          ? req.query.sessionId.trim()
          : undefined;
      const requestedMode =
        req.query.mode === 'DOCUMENT_MODE' || req.query.mode === 'INTEREST_MODE'
          ? req.query.mode
          : undefined;
      const conceptFilter =
        typeof req.query.concept === 'string' && req.query.concept.trim()
          ? req.query.concept.trim()
          : undefined;
      const limit = Math.min(30, Math.max(1, Number(req.query.limit ?? 15) || 15));
      const surface: 'reels' | 'home' = req.query.surface === 'home' ? 'home' : 'reels';
      const dailySeed = parseDailySeedParam(req.query.dailySeed);
      const existingExternalVideoIds = new Set(parseBoundedCsvParam(req.query.exclude, 250, 64));
      const clientSeenExternalVideoIds = new Set(parseBoundedCsvParam(req.query.seen, 300, 64));
      const followedChannels = parseBoundedCsvParam(req.query.followed, 50, 80);

      if (sessionId) {
        if (!isValidRouteId(sessionId)) {
          sendError(req, res, 'VALIDATION_ERROR');
          return;
        }
        if (!store.getSessionForUser(req.userId!, sessionId)) {
          sendError(req, res, 'NOT_FOUND');
          return;
        }
      }

      const feed = await getAdaptiveFeedForUser(req.userId!, {
        sessionId,
        requestedMode,
        conceptFilter,
        limit,
        surface,
        dailySeed,
        followedChannels,
        existingExternalVideoIds,
        clientSeenExternalVideoIds,
      });

      sendSuccess(req, res, feed);
    } catch (err) {
      logStructured('error', 'recommendation.adaptive_feed_failed', {
        userId: req.userId,
        error: redactSensitiveText(err instanceof Error ? err.message : 'unknown', 180),
      });
      sendError(req, res, 'INTERNAL_ERROR');
    }
  });

  // Adaptive Next-Batch Loader (Relevance Monitor + Smooth Fallback Transition)
  router.post('/feed/adaptive/next-batch', requireAuthMiddleware, async (req: AppRequest, res) => {
    const parsed = NextBatchBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      sendError(req, res, 'VALIDATION_ERROR', { issues: parsed.error.issues });
      return;
    }

    if (parsed.data.sessionId) {
      if (!isValidRouteId(parsed.data.sessionId)) {
        sendError(req, res, 'VALIDATION_ERROR');
        return;
      }
      if (!store.getSessionForUser(req.userId!, parsed.data.sessionId)) {
        sendError(req, res, 'NOT_FOUND');
        return;
      }
    }

    try {
      const result = await loadNextAdaptiveBatchForUser(req.userId!, {
        sessionId: parsed.data.sessionId,
        page: parsed.data.page,
        conceptFilter: parsed.data.concept,
        existingExternalVideoIds: parsed.data.existingExternalVideoIds,
      });

      sendSuccess(req, res, result);
    } catch (err) {
      logStructured('error', 'recommendation.next_batch_failed', {
        userId: req.userId,
        error: redactSensitiveText(err instanceof Error ? err.message : 'unknown', 180),
      });
      sendError(req, res, 'INTERNAL_ERROR');
    }
  });

  // Explicit Feed Mode Switch (Document Mode <-> Interest Mode)
  router.post('/feed/mode', requireAuthMiddleware, (req: AppRequest, res) => {
    const parsed = SwitchModeBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      sendError(req, res, 'VALIDATION_ERROR', { issues: parsed.error.issues });
      return;
    }

    if (parsed.data.documentSessionId) {
      if (!isValidRouteId(parsed.data.documentSessionId)) {
        sendError(req, res, 'VALIDATION_ERROR');
        return;
      }
      if (!store.getSessionForUser(req.userId!, parsed.data.documentSessionId)) {
        sendError(req, res, 'NOT_FOUND');
        return;
      }
    }

    try {
      const result = switchUserFeedMode(
        req.userId!,
        parsed.data.mode,
        parsed.data.documentSessionId,
      );
      sendSuccess(req, res, result);
    } catch (err) {
      if (err instanceof Error && err.message === 'NO_ACTIVE_DOCUMENT_SESSION') {
        sendError(req, res, 'VALIDATION_ERROR', {
          reason: 'No active document session available to switch to Document Mode.',
        });
        return;
      }
      sendError(req, res, 'INTERNAL_ERROR');
    }
  });

  // Standalone Interest-Based Feed (Section 11)
  router.get('/feed/interest', requireAuthMiddleware, async (req: AppRequest, res) => {
    try {
      const page = Math.max(1, Math.min(1000, Number(req.query.page ?? 1) || 1));
      const limit = Math.min(30, Math.max(1, Number(req.query.limit ?? 5) || 5));
      const surface: 'reels' | 'home' = req.query.surface === 'home' ? 'home' : 'reels';
      const dailySeed = parseDailySeedParam(req.query.dailySeed);
      const existingExternalVideoIds = new Set(parseBoundedCsvParam(req.query.exclude, 250, 64));
      const clientSeenExternalVideoIds = new Set(parseBoundedCsvParam(req.query.seen, 300, 64));
      const followedChannels = parseBoundedCsvParam(req.query.followed, 50, 80);

      const result = await buildInterestFeedForUser(req.userId!, {
        page,
        limit,
        surface,
        dailySeed,
        followedChannels,
        existingExternalVideoIds,
        clientSeenExternalVideoIds,
        preferRecent: true,
      });
      sendSuccess(req, res, {
        items: result.items,
        providerStatus: {
          youtubeConfigured: result.providerConfigured,
          embeddingsConfigured: embeddingProvider.isConfigured(),
          quotaMode: result.quotaMode,
        },
        hasMore: result.hasMore,
        nextPage: result.nextPage,
        dailyDateKey: result.dailyDateKey,
      });
    } catch (err) {
      logStructured('error', 'recommendation.interest_feed_failed', {
        userId: req.userId,
        error: redactSensitiveText(err instanceof Error ? err.message : 'unknown', 180),
      });
      sendError(req, res, 'INTERNAL_ERROR');
    }
  });

  // Cross-Session Seen Video History Sync (Reels & Home)
  router.get('/feed/seen', requireAuthMiddleware, (req: AppRequest, res) => {
    const limit = Math.min(1000, Math.max(1, Number(req.query.limit ?? 500) || 500));
    const seenVideoIds = store.listSeenExternalVideoIds(req.userId!, limit);
    const totalSeenCount = store.getSeenHistoryCount(req.userId!);
    sendSuccess(req, res, { seenVideoIds, totalSeenCount });
  });

  router.post('/feed/seen', requireAuthMiddleware, (req: AppRequest, res) => {
    const parsed = MarkSeenVideosBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      sendError(req, res, 'VALIDATION_ERROR', { issues: parsed.error.issues });
      return;
    }
    const recorded = store.markVideosSeen(req.userId!, parsed.data.entries);
    const totalSeenCount = store.getSeenHistoryCount(req.userId!);
    sendSuccess(req, res, { recorded, totalSeenCount }, 201);
  });

  // Feed Mode Transition History
  router.get('/feed/transitions', requireAuthMiddleware, (req: AppRequest, res) => {
    const limit = Math.min(50, Math.max(1, Number(req.query.limit ?? 20) || 20));
    const transitions = store.listFeedModeTransitions(req.userId!, limit);
    const feedSession = store.getFeedSessionForUser(req.userId!);
    sendSuccess(req, res, { feedSession, transitions });
  });

  // Structured Behavioral Interaction Events (Section 16)
  router.post('/recommendations/events', requireAuthMiddleware, (req: AppRequest, res) => {
    const parsed = RecommendationEventSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      sendError(req, res, 'VALIDATION_ERROR', { issues: parsed.error.issues });
      return;
    }

    const interaction = ingestRecommendationEvent(req.userId!, parsed.data);
    sendSuccess(req, res, { interaction }, 201);
  });

  // Publicly inspectable non-secret recommendation engine configuration
  router.get('/recommendations/config', requireAuthMiddleware, (req: AppRequest, res) => {
    const { aiConfigured, groqConfigured, openRouterConfigured } = getAiProviderConfiguration();
    const youtubeConfigured = Boolean(process.env.YOUTUBE_API_KEY?.trim());
    sendSuccess(req, res, {
      config: DEFAULT_ADAPTIVE_CONFIG,
      providers: {
        geminiConfigured: aiConfigured, // legacy field name kept for frontend contract compatibility
        aiConfigured,
        groqConfigured,
        openRouterConfigured,
        analysisModel: resolveActiveAnalysisModelSummary(),
        embeddingsConfigured: embeddingProvider.isConfigured(),
        embeddingModel: embeddingProvider.getModelName(),
        youtubeConfigured,
      },
    });
  });

  return router;
}
