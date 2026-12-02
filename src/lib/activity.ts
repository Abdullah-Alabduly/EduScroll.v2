import type {
  FeedRecommendationDTO,
  SavedVideoDTO,
  StudySessionSummaryDTO,
} from '../shared/contracts.js';

export type ActivityFilter = 'all' | 'liked' | 'saved' | 'sessions';
export type ActivityType = 'session_ready' | 'session_processing' | 'saved' | 'liked' | 'watched';

export interface ActivityItem {
  id: string;
  type: ActivityType;
  category: Exclude<ActivityFilter, 'all'>;
  timestamp: string;
  title: string;
  subtitle: string;
  thumbnailUrl?: string;
  sessionId?: string;
  videoId?: string;
}

export interface GroupedActivity {
  today: ActivityItem[];
  earlier: ActivityItem[];
}

export function isSameUtcDay(isoTimestamp: string, nowMs: number): boolean {
  const ts = Date.parse(isoTimestamp);
  if (!Number.isFinite(ts)) return false;
  const diffMs = nowMs - ts;
  if (diffMs >= 0 && diffMs < 86_400_000) {
    const a = new Date(ts);
    const b = new Date(nowMs);
    return (
      a.getFullYear() === b.getFullYear() &&
      a.getMonth() === b.getMonth() &&
      a.getDate() === b.getDate()
    );
  }
  return false;
}

export function buildActivityItems(input: {
  sessions: StudySessionSummaryDTO[];
  savedVideos: SavedVideoDTO[];
  recommendations: FeedRecommendationDTO[];
}): ActivityItem[] {
  const items: ActivityItem[] = [];

  for (const s of input.sessions) {
    const isReady = s.status === 'READY' || s.status === 'PARTIAL_DEGRADED';
    items.push({
      id: `session-${s.id}`,
      type: isReady ? 'session_ready' : 'session_processing',
      category: 'sessions',
      timestamp: s.updatedAt || s.createdAt,
      title: s.topic ?? s.sourceTitle,
      subtitle:
        isReady && s.recommendationCount > 0
          ? `${s.recommendationCount} clips curated from ${s.sourceType}`
          : s.sourceTitle,
      sessionId: s.id,
    });
  }

  const seenSaved = new Set<string>();
  for (const sv of input.savedVideos) {
    seenSaved.add(sv.videoId);
    items.push({
      id: `saved-${sv.id}`,
      type: 'saved',
      category: 'saved',
      timestamp: sv.savedAt,
      title: sv.video.title,
      subtitle: sv.preservedTopicLabel || sv.video.channelTitle,
      thumbnailUrl: sv.video.thumbnailUrl,
      sessionId: sv.originSessionId ?? undefined,
      videoId: sv.videoId,
    });
  }

  const seenVideoInteraction = new Set<string>();
  for (const rec of input.recommendations) {
    if (seenVideoInteraction.has(rec.video.id)) continue;
    if (rec.viewerState.reaction === 'LIKE') {
      seenVideoInteraction.add(rec.video.id);
      items.push({
        id: `liked-${rec.video.id}`,
        type: 'liked',
        category: 'liked',
        timestamp: rec.video.cachedAt,
        title: rec.video.title,
        subtitle: `${rec.video.channelTitle} · ${rec.matchedConcept}`,
        thumbnailUrl: rec.video.thumbnailUrl,
        sessionId: rec.sessionId,
        videoId: rec.video.id,
      });
    } else if (rec.viewerState.isCompleted) {
      seenVideoInteraction.add(rec.video.id);
      items.push({
        id: `watched-${rec.video.id}`,
        type: 'watched',
        category: 'liked',
        timestamp: rec.video.cachedAt,
        title: rec.video.title,
        subtitle: `${rec.video.channelTitle} · ${rec.matchedConcept}`,
        thumbnailUrl: rec.video.thumbnailUrl,
        sessionId: rec.sessionId,
        videoId: rec.video.id,
      });
    }
  }

  return items.sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));
}

export function groupAndFilterActivity(
  items: ActivityItem[],
  filter: ActivityFilter,
  nowMs: number = Date.now(),
): GroupedActivity {
  const filtered = filter === 'all' ? items : items.filter((item) => item.category === filter);
  const today: ActivityItem[] = [];
  const earlier: ActivityItem[] = [];

  for (const item of filtered) {
    if (isSameUtcDay(item.timestamp, nowMs)) {
      today.push(item);
    } else {
      earlier.push(item);
    }
  }

  return { today, earlier };
}

export function formatUserHandle(email: string): string {
  const localPart = email.split('@')[0] ?? 'learner';
  const cleaned = localPart.replace(/[^a-zA-Z0-9._-]/g, '').toLowerCase();
  return `@${cleaned || 'learner'}`;
}

export function getUserInitials(displayName: string): string {
  const parts = displayName.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'ES';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] ?? ''}${parts[parts.length - 1][0] ?? ''}`.toUpperCase();
}

export function formatRelativeTime(isoTimestamp: string, locale: 'en' | 'ar', nowMs: number = Date.now()): string {
  const ts = Date.parse(isoTimestamp);
  if (!Number.isFinite(ts)) return '';
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 60) return locale === 'ar' ? 'الآن' : 'Just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return locale === 'ar' ? `منذ ${diffMin} د` : `${diffMin}m`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return locale === 'ar' ? `منذ ${diffHr} س` : `${diffHr}h`;
  const diffDays = Math.floor(diffHr / 24);
  if (diffDays < 7) return locale === 'ar' ? `منذ ${diffDays} ي` : `${diffDays}d`;
  return new Date(ts).toLocaleDateString(locale === 'ar' ? 'ar-SA' : 'en-US', {
    month: 'short',
    day: 'numeric',
  });
}
