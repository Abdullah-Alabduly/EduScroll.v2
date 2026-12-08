import { Router } from 'express';
import { z } from 'zod';
import type { SavedVideoDTO } from '../../src/shared/contracts.ts';
import { store } from '../store.ts';
import { firestoreAdmin } from './firebase/admin.ts';
import { requireAuthMiddleware } from './identity.ts';
import { type AppRequest, isValidRouteId, sendError, sendSuccess } from './shared.ts';

const SaveVideoBodySchema = z.object({
  originSessionId: z.string().trim().min(2).max(80).nullable().optional(),
  preservedSourceTitle: z.string().trim().min(1).max(160).optional(),
  preservedTopicLabel: z.string().trim().min(1).max(140).optional(),
});

export function createLibraryRouter(): Router {
  const router = Router();

  // API-030: List Saved Videos library (survives deleted origin sessions per DEC-009)
  router.get('/saved-videos', requireAuthMiddleware, (req: AppRequest, res) => {
    const query = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
    const rows = store.listSavedVideosForUser(req.userId!);

    const items: SavedVideoDTO[] = [];
    for (const row of rows) {
      const video = store.getVideoById(row.videoId);
      if (!video) continue;

      if (query) {
        const haystack = `${video.title} ${video.channelTitle} ${row.preservedSourceTitle} ${row.preservedTopicLabel}`.toLowerCase();
        if (!haystack.includes(query)) continue;
      }

      items.push({
        id: row.id,
        videoId: row.videoId,
        originSessionId: row.originSessionId,
        preservedSourceTitle: row.preservedSourceTitle,
        preservedTopicLabel: row.preservedTopicLabel,
        savedAt: row.savedAt,
        video,
        viewerState: store.getViewerState(req.userId!, video.id),
      });
    }

    sendSuccess(req, res, { savedVideos: items });
  });

  // API-031: Save a video with preserved source & topic snapshots (DEC-009)
  router.put('/saved-videos/:videoId', requireAuthMiddleware, (req: AppRequest, res) => {
    const videoId = String(req.params.videoId);
    if (!isValidRouteId(videoId)) {
      sendError(req, res, 'VALIDATION_ERROR');
      return;
    }
    const parsed = SaveVideoBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      sendError(req, res, 'VALIDATION_ERROR');
      return;
    }

    const video = store.getVideoById(videoId);
    if (!video) {
      sendError(req, res, 'NOT_FOUND');
      return;
    }

    let preservedSourceTitle = parsed.data.preservedSourceTitle ?? 'Study Session';
    let preservedTopicLabel = parsed.data.preservedTopicLabel ?? video.title;
    let originSessionId = parsed.data.originSessionId ?? null;

    if (originSessionId) {
      const session = store.getSessionForUser(req.userId!, originSessionId);
      if (session) {
        const src = store.getSourceById(session.sourceId);
        if (src) preservedSourceTitle = src.title;
        if (session.analysis?.topic) preservedTopicLabel = session.analysis.topic;
      } else {
        originSessionId = null;
      }
    }

    const saved = store.saveVideoForUser({
      userId: req.userId!,
      videoId: video.id,
      originSessionId,
      preservedSourceTitle,
      preservedTopicLabel,
    });

    if (firestoreAdmin.isAvailable()) {
      const targetUid = req.firebaseUid ?? req.userId!;
      void firestoreAdmin.syncSavedVideo(targetUid, {
        videoKey: video.id,
        videoId: video.id,
        isSaved: true,
        originSessionId,
        preservedSourceTitle,
        preservedTopicLabel,
        title: video.title,
        channelTitle: video.channelTitle,
        thumbnailUrl: video.thumbnailUrl,
      });
    }

    sendSuccess(req, res, {
      savedVideo: {
        ...saved,
        video,
        viewerState: store.getViewerState(req.userId!, video.id),
      },
    });
  });

  // API-032: Remove video from Saved Library
  router.delete('/saved-videos/:videoId', requireAuthMiddleware, (req: AppRequest, res) => {
    const videoId = String(req.params.videoId);
    if (!isValidRouteId(videoId)) {
      sendError(req, res, 'VALIDATION_ERROR');
      return;
    }
    store.unsaveVideoForUser(req.userId!, videoId);
    if (firestoreAdmin.isAvailable()) {
      const targetUid = req.firebaseUid ?? req.userId!;
      void firestoreAdmin.syncSavedVideo(targetUid, {
        videoKey: videoId,
        videoId,
        isSaved: false,
      });
    }
    sendSuccess(req, res, { removed: true });
  });

  return router;
}
