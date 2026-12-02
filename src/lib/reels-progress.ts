export type ReelsFeedMode = 'DOCUMENT_MODE' | 'INTEREST_MODE';

export interface ReelsPositionRecord {
  index: number;
  videoId: string;
  updatedAt: number;
}

export interface ReelsProgressState {
  lastFeedMode: ReelsFeedMode | null;
  lastConceptBySession: Record<string, string | null>;
  positionsByFeedKey: Record<string, ReelsPositionRecord>;
}

export const DEFAULT_REELS_PROGRESS: ReelsProgressState = {
  lastFeedMode: null,
  lastConceptBySession: {},
  positionsByFeedKey: {},
};

const STORAGE_PREFIX = 'eduscroll_reels_progress_v1_';
const memoryFallback = new Map<string, ReelsProgressState>();

export function buildReelsFeedKey(
  feedMode: ReelsFeedMode,
  sessionId: string | null,
  concept: string | null,
): string {
  const scope = feedMode === 'INTEREST_MODE' ? 'interest' : (sessionId ?? 'none');
  const conceptScope = feedMode === 'DOCUMENT_MODE' && concept ? concept : 'all';
  return `${feedMode}:${scope}:${conceptScope}`;
}

export function resolveRestoredReelIndex(
  videoIds: string[],
  saved: ReelsPositionRecord | undefined,
): number {
  if (!saved || videoIds.length === 0) return 0;
  if (saved.videoId) {
    const exactIndex = videoIds.indexOf(saved.videoId);
    if (exactIndex >= 0) return exactIndex;
  }
  if (!Number.isFinite(saved.index) || saved.index < 0) return 0;
  return Math.min(Math.floor(saved.index), videoIds.length - 1);
}

export function updateReelsProgressState(
  prev: ReelsProgressState,
  input: {
    feedMode: ReelsFeedMode;
    sessionId: string | null;
    concept: string | null;
    index: number;
    videoId: string;
    now?: number;
  },
): ReelsProgressState {
  const safeIndex = Math.max(0, Math.floor(input.index));
  const feedKey = buildReelsFeedKey(input.feedMode, input.sessionId, input.concept);
  const existing = prev.positionsByFeedKey[feedKey];
  if (
    prev.lastFeedMode === input.feedMode &&
    existing &&
    existing.index === safeIndex &&
    existing.videoId === input.videoId
  ) {
    return prev;
  }

  return {
    lastFeedMode: input.feedMode,
    lastConceptBySession:
      input.feedMode === 'DOCUMENT_MODE' && input.sessionId
        ? {
            ...prev.lastConceptBySession,
            [input.sessionId]: input.concept,
          }
        : prev.lastConceptBySession,
    positionsByFeedKey: {
      ...prev.positionsByFeedKey,
      [feedKey]: {
        index: safeIndex,
        videoId: input.videoId,
        updatedAt: input.now ?? Date.now(),
      },
    },
  };
}

export function loadReelsProgress(userId: string): ReelsProgressState {
  const key = `${STORAGE_PREFIX}${userId}`;
  try {
    const raw = window.localStorage.getItem(key);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<ReelsProgressState>;
      const hydrated: ReelsProgressState = {
        lastFeedMode:
          parsed.lastFeedMode === 'DOCUMENT_MODE' || parsed.lastFeedMode === 'INTEREST_MODE'
            ? parsed.lastFeedMode
            : null,
        lastConceptBySession:
          parsed.lastConceptBySession && typeof parsed.lastConceptBySession === 'object'
            ? parsed.lastConceptBySession
            : {},
        positionsByFeedKey:
          parsed.positionsByFeedKey && typeof parsed.positionsByFeedKey === 'object'
            ? parsed.positionsByFeedKey
            : {},
      };
      memoryFallback.set(userId, hydrated);
      return hydrated;
    }
  } catch {
    // Ignore storage unavailability
  }
  return memoryFallback.get(userId) ?? DEFAULT_REELS_PROGRESS;
}

export function saveReelsProgress(userId: string, state: ReelsProgressState): void {
  memoryFallback.set(userId, state);
  const key = `${STORAGE_PREFIX}${userId}`;
  try {
    window.localStorage.setItem(key, JSON.stringify(state));
  } catch {
    // Ignore storage quota/availability errors
  }
}

export function clearReelsMemoryCache(userId?: string): void {
  if (userId) {
    memoryFallback.delete(userId);
  } else {
    memoryFallback.clear();
  }
}
