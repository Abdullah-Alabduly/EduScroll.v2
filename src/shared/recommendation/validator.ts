import type { CanonicalVideo } from '../contracts.ts';
import { STRICT_MAX_VIDEO_DURATION_SECONDS } from './types.ts';

// ============================================================================
// Phase E / Section 6 — Strict Candidate Video Validation Layer
// Enforces <= 120s configurable max duration, verified duration, valid URL/ID,
// valid source, metadata completeness, duplicate filtering, watched exclusion,
// user excluded topics, and "Not Interested" suppression.
// ============================================================================

const YOUTUBE_ID_REGEX = /^[a-zA-Z0-9_-]{11}$/;
const SUPPORTED_SOURCES = new Set(['YOUTUBE']);

export type ValidationRejectionReason =
  | 'INVALID_SOURCE'
  | 'INVALID_VIDEO_ID'
  | 'INVALID_URL'
  | 'MISSING_METADATA'
  | 'UNKNOWN_DURATION'
  | 'DURATION_EXCEEDS_MAX'
  | 'UNAVAILABLE_VIDEO'
  | 'DUPLICATE_VIDEO'
  | 'ALREADY_WATCHED'
  | 'NOT_INTERESTED'
  | 'EXCLUDED_TOPIC';

export interface VideoValidationContext {
  maxDurationSeconds?: number; // default STRICT_MAX_VIDEO_DURATION_SECONDS (120)
  minDurationSeconds?: number; // default 10s so broken 0s/1s clips don't slip through
  excludeWatched?: boolean;
  watchedVideoIds?: Set<string>;
  notInterestedVideoIds?: Set<string>;
  excludedTopics?: string[];
  existingVideoIds?: Set<string>;
}

export interface VideoValidationResult {
  valid: boolean;
  reason?: ValidationRejectionReason;
}

export interface BatchValidationResult<T extends { video: CanonicalVideo }> {
  valid: T[];
  rejected: Array<{ item: T; reason: ValidationRejectionReason }>;
}

function isValidVideoUrl(rawUrl: string | null | undefined, provider: string, extId: string): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    if (provider === 'YOUTUBE') {
      const host = parsed.hostname.toLowerCase();
      const allowedHost =
        host === 'www.youtube.com' ||
        host === 'youtube.com' ||
        host === 'youtu.be' ||
        host === 'www.youtube-nocookie.com';
      if (!allowedHost) return false;
      return rawUrl.includes(extId);
    }
    return Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

function matchesExcludedTopic(video: CanonicalVideo, excludedTopics: string[]): boolean {
  if (excludedTopics.length === 0) return false;
  const text = `${video.title} ${video.description} ${video.channelTitle}`.toLowerCase();
  for (const topic of excludedTopics) {
    const cleaned = topic.trim().toLowerCase();
    if (cleaned.length >= 2 && text.includes(cleaned)) {
      return true;
    }
  }
  return false;
}

/**
 * Validates a single candidate video strictly against EduScroll short-video requirements.
 * Videos with unknown, missing, zero, or > maxDurationSeconds (default 120s) are rejected.
 */
export function validateCandidateVideo(
  video: Partial<CanonicalVideo> | null | undefined,
  ctx: VideoValidationContext = {},
): VideoValidationResult {
  if (!video || typeof video !== 'object') {
    return { valid: false, reason: 'MISSING_METADATA' };
  }

  const maxDuration = Math.min(
    STRICT_MAX_VIDEO_DURATION_SECONDS,
    Math.max(15, Math.floor(ctx.maxDurationSeconds ?? STRICT_MAX_VIDEO_DURATION_SECONDS)),
  );
  const minDuration = Math.max(1, Math.floor(ctx.minDurationSeconds ?? 10));

  if (!video.provider || !SUPPORTED_SOURCES.has(video.provider)) {
    return { valid: false, reason: 'INVALID_SOURCE' };
  }

  if (!video.externalVideoId || !YOUTUBE_ID_REGEX.test(video.externalVideoId.trim())) {
    return { valid: false, reason: 'INVALID_VIDEO_ID' };
  }

  if (!isValidVideoUrl(video.externalUrl, video.provider, video.externalVideoId.trim())) {
    return { valid: false, reason: 'INVALID_URL' };
  }

  if (!video.title?.trim() || !video.channelTitle?.trim() || !video.thumbnailUrl?.trim()) {
    return { valid: false, reason: 'MISSING_METADATA' };
  }

  if (video.embeddable === false) {
    return { valid: false, reason: 'UNAVAILABLE_VIDEO' };
  }

  // Strict verified duration enforcement: unknown / null / NaN / <= 0 are NOT valid short videos
  if (
    typeof video.durationSeconds !== 'number' ||
    !Number.isFinite(video.durationSeconds) ||
    video.durationSeconds <= 0
  ) {
    return { valid: false, reason: 'UNKNOWN_DURATION' };
  }

  if (video.durationSeconds < minDuration) {
    return { valid: false, reason: 'UNKNOWN_DURATION' };
  }

  if (video.durationSeconds > maxDuration) {
    return { valid: false, reason: 'DURATION_EXCEEDS_MAX' };
  }

  const canonical = video as CanonicalVideo;
  if (
    ctx.notInterestedVideoIds?.has(canonical.id) ||
    ctx.notInterestedVideoIds?.has(canonical.externalVideoId)
  ) {
    return { valid: false, reason: 'NOT_INTERESTED' };
  }

  if (
    ctx.excludeWatched &&
    (ctx.watchedVideoIds?.has(canonical.id) || ctx.watchedVideoIds?.has(canonical.externalVideoId))
  ) {
    return { valid: false, reason: 'ALREADY_WATCHED' };
  }

  if (ctx.excludedTopics && matchesExcludedTopic(canonical, ctx.excludedTopics)) {
    return { valid: false, reason: 'EXCLUDED_TOPIC' };
  }

  return { valid: true };
}

/**
 * Validates and deduplicates a batch of candidate videos while reporting exact rejection reasons.
 */
export function validateCandidateBatch<T extends { video: CanonicalVideo }>(
  items: T[],
  ctx: VideoValidationContext = {},
): BatchValidationResult<T> {
  const valid: T[] = [];
  const rejected: Array<{ item: T; reason: ValidationRejectionReason }> = [];
  const seenExternalIds = new Set<string>(ctx.existingVideoIds ?? []);

  for (const item of items) {
    const extId = item.video?.externalVideoId?.trim();
    if (extId && seenExternalIds.has(extId)) {
      rejected.push({ item, reason: 'DUPLICATE_VIDEO' });
      continue;
    }

    const result = validateCandidateVideo(item.video, ctx);
    if (!result.valid) {
      rejected.push({ item, reason: result.reason ?? 'MISSING_METADATA' });
      continue;
    }

    if (extId) seenExternalIds.add(extId);
    valid.push(item);
  }

  return { valid, rejected };
}
