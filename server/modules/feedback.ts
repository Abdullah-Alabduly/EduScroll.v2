import { Router } from 'express';
import { z } from 'zod';
import { store } from '../store.ts';
import { firestoreAdmin } from './firebase/admin.ts';
import { requireAuthMiddleware } from './identity.ts';
import { type AppRequest, isValidRouteId, sendError, sendSuccess } from './shared.ts';

const UpsertFeedbackSchema = z.object({
  reaction: z.enum(['NONE', 'LIKE', 'DISLIKE']).optional(),
  isCompleted: z.boolean().optional(),
  event: z.enum(['WATCH', 'SKIP']).optional(),
});

export function createFeedbackRouter(): Router {
  const router = Router();

  // API-027: Upsert single-row user video feedback (DEC-027)
  router.put('/videos/:videoId/feedback', requireAuthMiddleware, (req: AppRequest, res) => {
    const videoId = String(req.params.videoId);
    if (!isValidRouteId(videoId)) {
      sendError(req, res, 'VALIDATION_ERROR');
      return;
    }
    const parsed = UpsertFeedbackSchema.safeParse(req.body);
    if (!parsed.success) {
      sendError(req, res, 'VALIDATION_ERROR');
      return;
    }
    const video = store.getVideoById(videoId);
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

    if (
      parsed.data.event === 'WATCH' ||
      parsed.data.event === 'SKIP' ||
      parsed.data.isCompleted
    ) {
      store.markVideosSeen(req.userId!, [
        {
          videoId: video.id,
          externalVideoId: video.externalVideoId,
          surface: 'reels',
        },
      ]);
    }

    const viewerState = store.getViewerState(req.userId!, video.id);
    if (firestoreAdmin.isAvailable()) {
      const targetUid = req.firebaseUid ?? req.userId!;
      void firestoreAdmin.syncFeedback(targetUid, {
        videoKey: video.id,
        videoId: video.id,
        reaction: viewerState.reaction.toLowerCase(),
        isCompleted: viewerState.isCompleted,
        watchCount: viewerState.watchCount,
        skipCount: viewerState.skipCount,
      });
    }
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
