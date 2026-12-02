import { Router } from 'express';
import { z } from 'zod';
import { store } from '../store.js';
import { requireAuthMiddleware } from './identity.js';
import { type AppRequest, sendError, sendSuccess } from './shared.js';

const UpsertFeedbackSchema = z.object({
  reaction: z.enum(['NONE', 'LIKE', 'DISLIKE']).optional(),
  isCompleted: z.boolean().optional(),
  event: z.enum(['WATCH', 'SKIP']).optional(),
});

export function createFeedbackRouter(): Router {
  const router = Router();

  // API-027: Upsert single-row user video feedback (DEC-027)
  router.put('/videos/:videoId/feedback', requireAuthMiddleware, (req: AppRequest, res) => {
    const parsed = UpsertFeedbackSchema.safeParse(req.body);
    if (!parsed.success) {
      sendError(req, res, 'VALIDATION_ERROR');
      return;
    }
    const video = store.getVideoById(String(req.params.videoId));
    if (!video) {
      sendError(req, res, 'NOT_FOUND');
      return;
    }

    store.upsertFeedback({
      userId: req.userId!,
      video,
      reaction: parsed.data.reaction,
      isCompleted: parsed.data.isCompleted,
      incrementWatch: parsed.data.event === 'WATCH',
      incrementSkip: parsed.data.event === 'SKIP',
    });

    const viewerState = store.getViewerState(req.userId!, video.id);
    sendSuccess(req, res, { videoId: video.id, viewerState });
  });

  // API-029: Summary of learner's feedback signals
  router.get('/feedback/summary', requireAuthMiddleware, (req: AppRequest, res) => {
    const history = store.getUserFeedbackHistory(req.userId!);
    sendSuccess(req, res, {
      totalSignals: history.length,
      likedCount: history.filter((h) => h.reaction === 'LIKE').length,
      dislikedCount: history.filter((h) => h.reaction === 'DISLIKE').length,
      completedCount: history.filter((h) => h.isCompleted).length,
    });
  });

  return router;
}
