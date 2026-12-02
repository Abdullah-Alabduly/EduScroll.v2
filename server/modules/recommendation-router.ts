import { Router } from 'express';
import { z } from 'zod';
import {
  ACADEMIC_SPECIALIZATIONS,
  DEFAULT_ADAPTIVE_CONFIG,
  INTEREST_TOPIC_CATALOG,
  RecommendationEventSchema,
  UpdateUserPreferencesSchema,
} from '../../src/shared/recommendation/index.js';
import { store } from '../store.js';
import { getAiProviderConfiguration, resolveActiveAnalysisModelSummary } from './ai-analysis.js';
import { requireAuthMiddleware } from './identity.js';
import { embeddingProvider } from './recommendation-providers.js';
import {
  buildInterestFeedForUser,
  getAdaptiveFeedForUser,
  ingestRecommendationEvent,
  loadNextAdaptiveBatchForUser,
  switchUserFeedMode,
} from './recommendation-service.js';
import { type AppRequest, logStructured, sendError, sendSuccess } from './shared.js';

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
      const limit = Math.min(30, Math.max(4, Number(req.query.limit ?? 15) || 15));

      const feed = await getAdaptiveFeedForUser(req.userId!, {
        sessionId,
        requestedMode,
        conceptFilter,
        limit,
      });

      sendSuccess(req, res, feed);
    } catch (err) {
      logStructured('error', 'recommendation.adaptive_feed_failed', {
        userId: req.userId,
        error: err instanceof Error ? err.message : 'unknown',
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
        error: err instanceof Error ? err.message : 'unknown',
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
      const page = Math.max(1, Math.min(10, Number(req.query.page ?? 1) || 1));
      const limit = Math.min(30, Math.max(4, Number(req.query.limit ?? 12) || 12));
      const result = await buildInterestFeedForUser(req.userId!, { page, limit });
      sendSuccess(req, res, {
        items: result.items,
        providerStatus: {
          youtubeConfigured: result.providerConfigured,
          embeddingsConfigured: embeddingProvider.isConfigured(),
          quotaMode: result.quotaMode,
        },
        hasMore: result.hasMore,
        nextPage: result.nextPage,
      });
    } catch (err) {
      logStructured('error', 'recommendation.interest_feed_failed', {
        userId: req.userId,
        error: err instanceof Error ? err.message : 'unknown',
      });
      sendError(req, res, 'INTERNAL_ERROR');
    }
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
