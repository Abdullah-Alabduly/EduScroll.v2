import type { ReelsFeedMode } from './reels-progress.js';

// ============================================================================
// Infinite Interest Reels Prefetch, Cross-Session Seen History & Daily Seed
// Strictly isolated to INTEREST_MODE — never mutates File-based (DOCUMENT_MODE)
// video lists.
// ============================================================================

/** Initial load size for Reels Interest Mode (Requirement 1: first 5 videos only). */
export const REELS_INITIAL_BATCH_SIZE = 5;

/** Silent background prefetch batch size for Reels Interest Mode (Requirement 1: 2–3 new videos). */
export const INTEREST_PREFETCH_BATCH_SIZE = 3;

/** Trigger background prefetch when within the last 2 videos (4th or 5th of 5). */
export const REELS_PREFETCH_THRESHOLD_FROM_END = 2;

/** Initial batch size for the Home screen personalized daily dynamic feed. */
export const HOME_DAILY_INITIAL_BATCH_SIZE = 8;

/** Home screen pagination batch size. */
export const HOME_DAILY_MORE_BATCH_SIZE = 6;

export const END_OF_FILE_TOAST_MESSAGE =
  'انتهت فيديوهات هذا الملف، نكمل لك الآن بمقاطع حسب اهتماماتك.';
export const END_OF_FILE_TOAST_DURATION_MS = 4000;

const SEEN_STORAGE_PREFIX = 'eduscroll_seen_videos_v1_';
const MAX_PERSISTED_SEEN_IDS = 500;
const seenMemoryFallback = new Map<string, string[]>();

export interface FeedItemIdentityLike {
  video: {
    id: string;
    externalVideoId: string;
  };
}

/**
 * Returns true strictly when Reels is in INTEREST_MODE and the viewer has reached
 * the 4th or 5th video (within 1–2 items before the end of the current loaded batch).
 * Never returns true in DOCUMENT_MODE ("من ملفك").
 */
export function shouldPrefetchInterestBatch(input: {
  feedMode: ReelsFeedMode;
  activeIndex: number;
  totalItems: number;
  isFetching: boolean;
  retryBlockedUntilMs?: number;
  nowMs?: number;
}): boolean {
  if (input.feedMode !== 'INTEREST_MODE') return false;
  if (input.isFetching) return false;
  if (input.totalItems <= 0) return false;
  const now = input.nowMs ?? Date.now();
  if (input.retryBlockedUntilMs && now < input.retryBlockedUntilMs) return false;

  const triggerIndex = Math.max(0, input.totalItems - REELS_PREFETCH_THRESHOLD_FROM_END);
  return input.activeIndex >= triggerIndex;
}

/**
 * Pre-warms the isolated Interest feed buffer when a File-mode viewer approaches
 * the final slide of their uploaded document (does NOT mutate File-mode slides).
 */
export function shouldPreloadInterestsForFileEnd(input: {
  feedMode: ReelsFeedMode;
  activeIndex: number;
  totalFileItems: number;
  interestItemsCount: number;
  isFetching: boolean;
}): boolean {
  if (input.feedMode !== 'DOCUMENT_MODE') return false;
  if (input.isFetching) return false;
  if (input.interestItemsCount > 0) return false;
  if (input.totalFileItems <= 0) return false;
  return input.activeIndex >= Math.max(0, input.totalFileItems - 2);
}

/**
 * Determines whether attempting to swipe past the end of a completed File-mode
 * list should seamlessly hand off into Interest Mode.
 */
export function shouldTransitionFileToInterests(input: {
  feedMode: ReelsFeedMode;
  activeIndex: number;
  totalFileItems: number;
  isStreamingFile: boolean;
}): boolean {
  if (input.feedMode !== 'DOCUMENT_MODE') return false;
  if (input.isStreamingFile) return false;
  if (input.totalFileItems <= 0) return false;
  return input.activeIndex >= input.totalFileItems - 1;
}

/**
 * Collects unique video identifiers (both canonical id and externalVideoId) from feed items.
 */
export function seedSeenVideoIds<T extends FeedItemIdentityLike>(
  items: readonly T[],
  existing?: ReadonlySet<string>,
): Set<string> {
  const next = new Set<string>(existing ?? []);
  for (const item of items) {
    if (item.video.externalVideoId) next.add(item.video.externalVideoId);
    if (item.video.id) next.add(item.video.id);
  }
  return next;
}

/**
 * Seamlessly appends unique incoming items to the end of `currentItems` without
 * modifying existing items or re-ordering the loaded array.
 */
export function appendUniqueFeedItems<T extends FeedItemIdentityLike>(
  currentItems: readonly T[],
  incomingItems: readonly T[],
  seenIds: ReadonlySet<string>,
  maxToAdd?: number,
): {
  nextItems: T[];
  nextSeenIds: Set<string>;
  addedCount: number;
} {
  const nextSeenIds = new Set<string>(seenIds);
  const existingKeys = new Set<string>();
  for (const item of currentItems) {
    if (item.video.id) existingKeys.add(item.video.id);
    if (item.video.externalVideoId) existingKeys.add(item.video.externalVideoId);
  }

  const additions: T[] = [];
  const cap = typeof maxToAdd === 'number' && maxToAdd > 0 ? Math.floor(maxToAdd) : Infinity;

  for (const item of incomingItems) {
    if (additions.length >= cap) break;
    const vid = item.video.id;
    const extId = item.video.externalVideoId;
    if ((vid && existingKeys.has(vid)) || (extId && existingKeys.has(extId))) {
      continue;
    }
    if (vid) {
      existingKeys.add(vid);
      nextSeenIds.add(vid);
    }
    if (extId) {
      existingKeys.add(extId);
      nextSeenIds.add(extId);
    }
    additions.push(item);
  }

  if (additions.length === 0) {
    return {
      nextItems: [...currentItems],
      nextSeenIds,
      addedCount: 0,
    };
  }

  return {
    nextItems: [...currentItems, ...additions],
    nextSeenIds,
    addedCount: additions.length,
  };
}

/**
 * Builds a bounded list of external video IDs to exclude on the next API request,
 * prioritizing currently loaded items and the most recently seen cross-session IDs.
 */
export function buildExcludeVideoIdsParam<T extends FeedItemIdentityLike>(
  currentItems: readonly T[],
  seenIds: ReadonlySet<string> | readonly string[],
  maxCount: number = 150,
): string[] {
  const result: string[] = [];
  const added = new Set<string>();
  const push = (raw: string) => {
    const clean = raw.trim();
    if (!clean || added.has(clean)) return;
    // Strip internal `yt:` prefix if present so backend externalVideoId checks always match
    const normalized = clean.startsWith('yt:') ? clean.slice(3) : clean;
    if (!normalized || added.has(normalized)) return;
    added.add(normalized);
    result.push(normalized);
  };

  for (const item of currentItems) {
    if (result.length >= maxCount) break;
    push(item.video.externalVideoId);
  }

  const seenList = Array.isArray(seenIds) ? seenIds : Array.from(seenIds);
  // Iterate from the end so the most recently seen videos are always included within the cap
  for (let i = seenList.length - 1; i >= 0 && result.length < maxCount; i--) {
    push(seenList[i]!);
  }

  return result;
}

// ============================================================================
// Per-User Cross-Session Seen Video Persistence (localStorage + memory fallback)
// ============================================================================

function normalizeSeenIdsList(ids: readonly string[]): string[] {
  const dedup = new Set<string>();
  const cleaned: string[] = [];
  for (const raw of ids) {
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (!trimmed || trimmed.length > 64) continue;
    const ext = trimmed.startsWith('yt:') ? trimmed.slice(3) : trimmed;
    if (!ext) continue;
    if (dedup.has(ext)) {
      const idx = cleaned.indexOf(ext);
      if (idx >= 0) cleaned.splice(idx, 1);
    }
    dedup.add(ext);
    cleaned.push(ext);
  }
  return cleaned.length > MAX_PERSISTED_SEEN_IDS
    ? cleaned.slice(cleaned.length - MAX_PERSISTED_SEEN_IDS)
    : cleaned;
}

export function loadPersistedSeenVideoIds(userId: string): string[] {
  if (!userId) return [];
  const key = `${SEEN_STORAGE_PREFIX}${userId}`;
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const raw = window.localStorage.getItem(key);
      if (raw) {
        const parsed = JSON.parse(raw) as unknown;
        if (Array.isArray(parsed)) {
          const normalized = normalizeSeenIdsList(
            parsed.filter((item): item is string => typeof item === 'string'),
          );
          seenMemoryFallback.set(userId, normalized);
          return normalized;
        }
      }
    }
  } catch {
    // Ignore storage unavailability
  }
  return [...(seenMemoryFallback.get(userId) ?? [])];
}

export function savePersistedSeenVideoIds(userId: string, ids: readonly string[]): string[] {
  if (!userId) return [];
  const normalized = normalizeSeenIdsList(ids);
  seenMemoryFallback.set(userId, normalized);
  const key = `${SEEN_STORAGE_PREFIX}${userId}`;
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(key, JSON.stringify(normalized));
    }
  } catch {
    // Ignore storage quota/availability errors
  }
  return normalized;
}

export function recordPersistedSeenVideoId(userId: string, externalVideoId: string): string[] {
  if (!userId || !externalVideoId.trim()) return loadPersistedSeenVideoIds(userId);
  const current = loadPersistedSeenVideoIds(userId);
  return savePersistedSeenVideoIds(userId, [...current, externalVideoId]);
}

export function mergePersistedSeenVideoIds(
  userId: string,
  incomingIds: readonly string[],
): string[] {
  const current = loadPersistedSeenVideoIds(userId);
  return savePersistedSeenVideoIds(userId, [...current, ...incomingIds]);
}

export function clearPersistedSeenMemoryCache(userId?: string): void {
  if (userId) {
    seenMemoryFallback.delete(userId);
  } else {
    seenMemoryFallback.clear();
  }
}

/**
 * Returns the local calendar date key (`YYYY-MM-DD`) used to rotate the Home screen
 * personalized feed dynamically every day.
 */
export function getLocalDailyDateKey(now: Date = new Date()): string {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}
