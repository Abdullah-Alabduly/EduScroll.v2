import { useMemo, useState } from 'react';
import {
  Bell,
  Bookmark,
  BookOpen,
  CheckCircle2,
  Heart,
  Loader2,
} from 'lucide-react';
import {
  type ActivityFilter,
  type ActivityItem,
  buildActivityItems,
  formatRelativeTime,
  groupAndFilterActivity,
} from '../lib/activity.js';
import type {
  FeedRecommendationDTO,
  Locale,
  SavedVideoDTO,
  StudySessionSummaryDTO,
} from '../shared/contracts.js';
import type { Translations } from '../shared/i18n.js';
import { CategoryChip, EmptyStateCard } from './ui/DesignPrimitives.js';

interface ActivityViewProps {
  sessions: StudySessionSummaryDTO[];
  savedVideos: SavedVideoDTO[];
  recommendations: FeedRecommendationDTO[];
  locale: Locale;
  t: Translations;
  onOpenSession: (sessionId: string) => void;
  onOpenVideo: (videoId: string) => void;
}

export function ActivityView({
  sessions,
  savedVideos,
  recommendations,
  locale,
  t,
  onOpenSession,
  onOpenVideo,
}: ActivityViewProps) {
  const [filter, setFilter] = useState<ActivityFilter>('all');

  const items = useMemo(
    () => buildActivityItems({ sessions, savedVideos, recommendations }),
    [recommendations, savedVideos, sessions],
  );

  const grouped = useMemo(() => groupAndFilterActivity(items, filter), [filter, items]);

  const filters: Array<{ id: ActivityFilter; label: string }> = [
    { id: 'all', label: t.activityFilterAll },
    { id: 'liked', label: t.activityFilterLiked },
    { id: 'saved', label: t.activityFilterSaved },
    { id: 'sessions', label: t.activityFilterSessions },
  ];

  function renderIconBadge(item: ActivityItem) {
    switch (item.type) {
      case 'liked':
        return (
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#EC4899] text-white shadow-xs">
            <Heart className="h-4 w-4 fill-current" aria-hidden="true" />
          </span>
        );
      case 'saved':
        return (
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--bg-sage-soft)] text-[var(--accent-primary)]">
            <Bookmark className="h-4 w-4 fill-current" aria-hidden="true" />
          </span>
        );
      case 'watched':
        return (
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--success-bg)] text-[var(--success-text)]">
            <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
          </span>
        );
      case 'session_processing':
        return (
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--bg-muted)] text-[var(--accent-pink)]">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          </span>
        );
      default:
        return (
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--bg-sage-soft)] text-[var(--accent-primary)]">
            <BookOpen className="h-4 w-4" aria-hidden="true" />
          </span>
        );
    }
  }

  function getPrefix(item: ActivityItem): string {
    switch (item.type) {
      case 'liked':
        return t.activityLikedPrefix;
      case 'saved':
        return t.activitySavedPrefix;
      case 'watched':
        return t.activityWatchedPrefix;
      case 'session_processing':
        return t.activitySessionProcessingPrefix;
      default:
        return t.activitySessionReadyPrefix;
    }
  }

  function renderRow(item: ActivityItem) {
    const canOpenVideo = Boolean(item.videoId);
    const canOpenSession = Boolean(item.sessionId);

    return (
      <li
        key={item.id}
        className="flex items-center justify-between gap-3 px-4 py-3.5 transition-colors hover:bg-[var(--bg-muted)]/60"
      >
        <div className="flex min-w-0 flex-1 items-center gap-3">
          {renderIconBadge(item)}

          <div className="min-w-0 flex-1">
            <p className="line-clamp-2 text-sm leading-snug text-[var(--text-primary)]">
              <span className="font-semibold">{getPrefix(item)}</span>{' '}
              <span className="text-[var(--text-primary)]">{item.title}</span>
            </p>
            <div className="mt-0.5 flex items-center gap-1.5 text-xs text-[var(--text-secondary)]">
              <span className="truncate">{item.subtitle}</span>
              <span>·</span>
              <span className="shrink-0 font-mono text-[11px] tabular-nums">
                {formatRelativeTime(item.timestamp, locale)}
              </span>
            </div>
          </div>
        </div>

        {item.thumbnailUrl?.trim() ? (
          <button
            type="button"
            onClick={() => {
              if (canOpenVideo && item.videoId) onOpenVideo(item.videoId);
              else if (canOpenSession && item.sessionId) onOpenSession(item.sessionId);
            }}
            aria-label={item.title}
            className="h-12 w-12 shrink-0 overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[#101116] transition-transform active:scale-95"
          >
            <img
              src={item.thumbnailUrl}
              alt=""
              loading="lazy"
              className="h-full w-full object-cover"
            />
          </button>
        ) : canOpenSession && item.sessionId ? (
          <button
            type="button"
            onClick={() => onOpenSession(item.sessionId!)}
            className="min-h-[34px] shrink-0 rounded-full bg-[var(--accent-primary)] px-4 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-[var(--accent-primary-hover)]"
          >
            {t.activityOpenAction}
          </button>
        ) : null}
      </li>
    );
  }

  const isEmpty = grouped.today.length === 0 && grouped.earlier.length === 0;

  return (
    <div className="mx-auto max-w-2xl space-y-6 animate-fade-subtle">
      <header className="space-y-3.5">
        <h1 className="text-2xl font-bold tracking-tight text-[var(--text-primary)]">
          {t.activityTitle}
        </h1>

        <div className="no-scrollbar flex items-center gap-2 overflow-x-auto pb-0.5">
          {filters.map((f) => (
            <CategoryChip
              key={f.id}
              label={f.label}
              active={filter === f.id}
              onClick={() => setFilter(f.id)}
            />
          ))}
        </div>
      </header>

      {isEmpty ? (
        <EmptyStateCard
          icon={<Bell className="h-6 w-6" aria-hidden="true" />}
          title={t.activityEmptyTitle}
          description={t.activityEmptyDesc}
        />
      ) : (
        <div className="space-y-6">
          {grouped.today.length > 0 && (
            <section className="space-y-2.5">
              <h2 className="px-1 text-sm font-semibold text-[var(--text-primary)]">
                {t.activityToday}
              </h2>
              <ul className="divide-y divide-[var(--border-subtle)] overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
                {grouped.today.map(renderRow)}
              </ul>
            </section>
          )}

          {grouped.earlier.length > 0 && (
            <section className="space-y-2.5">
              <h2 className="px-1 text-sm font-semibold text-[var(--text-primary)]">
                {t.activityEarlier}
              </h2>
              <ul className="divide-y divide-[var(--border-subtle)] overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
                {grouped.earlier.map(renderRow)}
              </ul>
            </section>
          )}
        </div>
      )}
    </div>
  );
}
