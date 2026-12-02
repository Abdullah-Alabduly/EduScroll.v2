import type { CanonicalVideo, UserVideoFeedbackRecord } from '../contracts.js';
import type { StoredVideoInteraction } from './types.js';

// ============================================================================
// Phase J / Section 16 — Behavioral Personalization Signals
//
// Signal semantics:
// - Completed video: positive (+4..+6 pts)
// - Saved video: strong positive (+6..+9 pts)
// - Liked video: positive (+4..+6 pts)
// - Immediate single skip: weak & contextual (-1.5 pts; never a definitive dislike)
// - Not Interested: strong negative (hard exclusion of video + channel demotion)
// - Repeated impressions without engagement: gradual priority decay (-1.5 per unengaged view, capped)
// ============================================================================

export interface BehavioralProfile {
  notInterestedVideoIds: Set<string>;
  watchedVideoIds: Set<string>;
  savedVideoIds: Set<string>;
  likedVideoIds: Set<string>;
  skipCountByVideoId: Map<string, number>;
  impressionCountByVideoId: Map<string, number>;
  engagedVideoIds: Set<string>;
  channelAffinity: Map<string, number>; // bounded [-12, +10]
}

export function buildBehavioralProfile(
  interactions: StoredVideoInteraction[],
  feedbackHistory: UserVideoFeedbackRecord[],
  videoChannelLookup: Map<string, string> = new Map(),
): BehavioralProfile {
  const notInterestedVideoIds = new Set<string>();
  const watchedVideoIds = new Set<string>();
  const savedVideoIds = new Set<string>();
  const likedVideoIds = new Set<string>();
  const skipCountByVideoId = new Map<string, number>();
  const impressionCountByVideoId = new Map<string, number>();
  const engagedVideoIds = new Set<string>();
  const channelScoreRaw = new Map<string, number>();

  const bumpChannel = (channelId: string | undefined, delta: number) => {
    if (!channelId) return;
    channelScoreRaw.set(channelId, (channelScoreRaw.get(channelId) ?? 0) + delta);
  };

  // Legacy feedback table signals
  for (const fb of feedbackHistory) {
    if (fb.reaction === 'DISLIKE') {
      notInterestedVideoIds.add(fb.videoId);
      bumpChannel(fb.channelId, -4.5);
    } else if (fb.reaction === 'LIKE') {
      likedVideoIds.add(fb.videoId);
      engagedVideoIds.add(fb.videoId);
      bumpChannel(fb.channelId, 2.5);
    }
    if (fb.isCompleted) {
      watchedVideoIds.add(fb.videoId);
      engagedVideoIds.add(fb.videoId);
      bumpChannel(fb.channelId, 3.0);
    } else if (fb.watchCount > 0) {
      watchedVideoIds.add(fb.videoId);
    }
    if (fb.skipCount > 0) {
      skipCountByVideoId.set(fb.videoId, (skipCountByVideoId.get(fb.videoId) ?? 0) + fb.skipCount);
      if (fb.skipCount >= 2 && !fb.isCompleted) {
        bumpChannel(fb.channelId, -1.0);
      }
    }
  }

  // Structured event stream signals
  for (const ev of interactions) {
    const vid = ev.videoId;
    const chId =
      (typeof ev.metadata?.channelId === 'string' ? ev.metadata.channelId : undefined) ??
      (vid ? videoChannelLookup.get(vid) : undefined);

    switch (ev.eventType) {
      case 'NOT_INTERESTED':
        if (vid) notInterestedVideoIds.add(vid);
        bumpChannel(chId, -5.0);
        break;
      case 'VIDEO_SAVED':
        if (vid) {
          savedVideoIds.add(vid);
          engagedVideoIds.add(vid);
        }
        bumpChannel(chId, 4.0);
        break;
      case 'VIDEO_COMPLETED':
        if (vid) {
          watchedVideoIds.add(vid);
          engagedVideoIds.add(vid);
        }
        bumpChannel(chId, 3.0);
        break;
      case 'VIDEO_LIKED':
        if (vid) {
          likedVideoIds.add(vid);
          engagedVideoIds.add(vid);
        }
        bumpChannel(chId, 2.5);
        break;
      case 'VIDEO_SHARED':
        if (vid) engagedVideoIds.add(vid);
        bumpChannel(chId, 2.0);
        break;
      case 'VIDEO_STARTED':
        if (vid) watchedVideoIds.add(vid);
        break;
      case 'WATCH_DURATION':
        if (vid && ev.watchSeconds >= 25) {
          watchedVideoIds.add(vid);
          engagedVideoIds.add(vid);
          bumpChannel(chId, 1.5);
        }
        break;
      case 'VIDEO_SKIPPED':
        if (vid) {
          skipCountByVideoId.set(vid, (skipCountByVideoId.get(vid) ?? 0) + 1);
        }
        // Single skip is weak & contextual — tiny channel nudge only
        bumpChannel(chId, -0.5);
        break;
      case 'VIDEO_IMPRESSION':
        if (vid) {
          impressionCountByVideoId.set(vid, (impressionCountByVideoId.get(vid) ?? 0) + 1);
        }
        break;
      case 'FEED_MODE_CHANGED':
        break;
    }
  }

  const channelAffinity = new Map<string, number>();
  for (const [channelId, raw] of channelScoreRaw.entries()) {
    channelAffinity.set(channelId, Number(Math.max(-12, Math.min(10, raw)).toFixed(2)));
  }

  return {
    notInterestedVideoIds,
    watchedVideoIds,
    savedVideoIds,
    likedVideoIds,
    skipCountByVideoId,
    impressionCountByVideoId,
    engagedVideoIds,
    channelAffinity,
  };
}

/**
 * Computes bounded behavioral score adjustment (in 0..100 score points, bounded [-15, +10])
 * for a candidate video based on structured user interaction history.
 */
export function computeBehavioralAdjustment(
  video: CanonicalVideo,
  profile: BehavioralProfile,
): { excluded: boolean; delta: number } {
  if (
    profile.notInterestedVideoIds.has(video.id) ||
    profile.notInterestedVideoIds.has(video.externalVideoId)
  ) {
    return { excluded: true, delta: 0 };
  }

  let delta = 0;

  // Channel-level positive/negative affinity (bounded [-8, +6])
  const chAffinity = profile.channelAffinity.get(video.channelId) ?? 0;
  delta += Math.max(-8, Math.min(6, chAffinity * 0.7));

  // Direct video signals
  if (profile.savedVideoIds.has(video.id)) delta += 4;
  if (profile.likedVideoIds.has(video.id)) delta += 2.5;

  // Weak contextual penalty for skips (single skip = -1.5, never an outright ban)
  const skips = profile.skipCountByVideoId.get(video.id) ?? 0;
  if (skips > 0 && !profile.engagedVideoIds.has(video.id)) {
    delta -= Math.min(6, skips * 1.5);
  }

  // Repeated impressions without engagement -> gradual priority decay
  const impressions = profile.impressionCountByVideoId.get(video.id) ?? 0;
  if (impressions >= 2 && !profile.engagedVideoIds.has(video.id)) {
    delta -= Math.min(7.5, (impressions - 1) * 1.5);
  }

  return {
    excluded: false,
    delta: Number(Math.max(-15, Math.min(10, delta)).toFixed(2)),
  };
}
