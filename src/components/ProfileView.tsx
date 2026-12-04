import { useMemo, useState } from 'react';
import {
  Bookmark,
  BookMarked,
  Check,
  FilePlus2,
  FileText,
  Globe,
  LayoutGrid,
  MapPin,
  Play,
  Plus,
  Settings,
  Share2,
  Trash2,
} from 'lucide-react';
import libraryImg from '../assets/images/explore_library_reading_1796000361367.jpg';
import mathImg from '../assets/images/explore_math_notebook_1796000361180.jpg';
import programmingImg from '../assets/images/explore_programming_study_1796000359550.jpg';
import { formatUserHandle, getUserInitials } from '../lib/activity.js';
import type { LocalProfileExtras } from '../lib/social-local.js';
import {
  type FeedRecommendationDTO,
  formatDurationMMSS,
  type Locale,
  type SavedVideoDTO,
  type StudySessionSummaryDTO,
  type UserProfile,
} from '../shared/contracts.js';
import type { Translations } from '../shared/i18n.js';
import { ReelsIcon } from './ReelsIcon.js';
import type { ShortVideoItem } from './ShortVideoModal.js';
import { EmptyStateCard, GradientButton, OutlineButton, StoryCircle } from './ui/DesignPrimitives.js';

type ProfileTab = 'videos' | 'saved' | 'sources';

interface ProfileViewProps {
  user: UserProfile;
  profileExtras: LocalProfileExtras;
  sessions: StudySessionSummaryDTO[];
  savedVideos: SavedVideoDTO[];
  recommendations: FeedRecommendationDTO[];
  locale: Locale;
  t: Translations;
  onOpenSettings: (subPage?: 'root' | 'profile') => void;
  onOpenSession: (sessionId: string) => void;
  onDeleteSession: (sessionId: string) => Promise<void>;
  onOpenShortPlayer: (items: ShortVideoItem[], initialIndex: number) => void;
  onGoToAddSource: () => void;
}

/**
 * Screen F — User Profile matching the bottom-left phone in all 3 reference sheets:
 * - Circular avatar with Orange->Pink->Purple gradient ring
 * - Display name, @handle, editable bio & location
 * - 3-column real stats (Sources, Saved, Watched)
 * - Full-width Edit Profile button
 * - Circular Study Highlights (Learning, Saved, Sources, + More)
 * - 3-icon Instagram tab switcher (Grid Clips | Reels Saved | Bookmark Sources)
 * - 3-column visual thumbnail grid
 */
export function ProfileView({
  user,
  profileExtras,
  sessions,
  savedVideos,
  recommendations,
  locale,
  t,
  onOpenSettings,
  onOpenSession,
  onDeleteSession,
  onOpenShortPlayer,
  onGoToAddSource,
}: ProfileViewProps) {
  const [activeTab, setActiveTab] = useState<ProfileTab>('videos');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [copiedProfile, setCopiedProfile] = useState(false);

  const uniqueVideos = useMemo<ShortVideoItem[]>(() => {
    const seen = new Set<string>();
    const list: ShortVideoItem[] = [];
    for (const rec of recommendations) {
      if (seen.has(rec.video.id)) continue;
      seen.add(rec.video.id);
      list.push({
        video: rec.video,
        viewerState: rec.viewerState,
        matchedConcept: rec.matchedConcept,
        reasonShort: rec.reasonShort,
        sessionId: rec.sessionId,
      });
    }
    return list;
  }, [recommendations]);

  const savedItems = useMemo<ShortVideoItem[]>(
    () =>
      savedVideos.map((sv) => ({
        video: sv.video,
        viewerState: sv.viewerState,
        matchedConcept: sv.preservedTopicLabel,
        sessionId: sv.originSessionId,
        sourceTitle: sv.preservedSourceTitle,
      })),
    [savedVideos],
  );

  const watchedCount = useMemo(() => {
    const watchedIds = new Set<string>();
    for (const rec of recommendations) {
      if (rec.viewerState.isCompleted || rec.viewerState.watchCount > 0) {
        watchedIds.add(rec.video.id);
      }
    }
    for (const sv of savedVideos) {
      if (sv.viewerState.isCompleted || sv.viewerState.watchCount > 0) {
        watchedIds.add(sv.videoId);
      }
    }
    return watchedIds.size;
  }, [recommendations, savedVideos]);

  const handle = formatUserHandle(user.email);

  async function handleShareProfile() {
    try {
      await navigator.clipboard.writeText(`${user.displayName} (${handle}) on EduScroll`);
      setCopiedProfile(true);
      window.setTimeout(() => setCopiedProfile(false), 1800);
    } catch {
      // Ignore clipboard permissions
    }
  }

  return (
    <div className="mx-auto max-w-2xl space-y-6 animate-fade-subtle">
      {/* Top Profile Action Row */}
      <div className="flex items-center justify-between">
        <button
          type="button"
          onClick={() => onOpenSettings('root')}
          aria-label={t.navSettings}
          className="flex h-10 w-10 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-muted)]"
        >
          <Settings className="h-[18px] w-[18px]" aria-hidden="true" />
        </button>

        <span className="text-sm font-bold text-[var(--text-primary)]">{handle}</span>

        <button
          type="button"
          onClick={() => void handleShareProfile()}
          aria-label={t.homeShareLabel}
          className="flex h-10 w-10 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-muted)]"
        >
          {copiedProfile ? (
            <Check className="h-[18px] w-[18px] text-[var(--success-text)]" aria-hidden="true" />
          ) : (
            <Share2 className="h-[18px] w-[18px]" aria-hidden="true" />
          )}
        </button>
      </div>

      {/* Profile Header Card */}
      <section className="space-y-5 rounded-3xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 sm:p-6">
        <div className="flex items-start gap-4">
          <div className="flex h-20 w-20 shrink-0 items-center justify-center rounded-full p-[3px] ring-brand-gradient shadow-sm shadow-[#EC4899]/20">
            <div className="flex h-full w-full items-center justify-center rounded-full bg-[var(--bg-surface)] p-[2px]">
              <div className="flex h-full w-full items-center justify-center rounded-full bg-[var(--bg-muted)] text-xl font-bold text-[var(--text-primary)]">
                {getUserInitials(user.displayName)}
              </div>
            </div>
          </div>

          <div className="min-w-0 flex-1 space-y-1">
            <h1 className="truncate text-2xl font-bold tracking-tight text-[var(--text-primary)]">
              {user.displayName}
            </h1>
            <p className="truncate text-xs font-medium text-[var(--text-secondary)]">{handle}</p>
            {profileExtras.bio ? (
              <p className="pt-1 text-sm leading-relaxed text-[var(--text-primary)]">
                {profileExtras.bio}
              </p>
            ) : (
              <p className="pt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
                {t.profileBioPlaceholder}
              </p>
            )}
            {profileExtras.location && (
              <p className="inline-flex items-center gap-1 pt-0.5 text-xs font-medium text-[var(--accent-pink)]">
                <MapPin className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{profileExtras.location}</span>
              </p>
            )}
          </div>
        </div>

        {/* 3-Column Stats matching Reference Sheet */}
        <div className="grid grid-cols-3 divide-x divide-[var(--border-subtle)] rtl:divide-x-reverse rounded-2xl bg-[var(--bg-canvas)] py-3 text-center">
          <div>
            <p className="font-mono text-lg font-bold text-[var(--text-primary)] tabular-nums">
              {sessions.length}
            </p>
            <p className="text-[11px] font-medium text-[var(--text-secondary)]">
              {t.profileStatSources}
            </p>
          </div>
          <div>
            <p className="font-mono text-lg font-bold text-[var(--text-primary)] tabular-nums">
              {savedVideos.length}
            </p>
            <p className="text-[11px] font-medium text-[var(--text-secondary)]">
              {t.profileStatSaved}
            </p>
          </div>
          <div>
            <p className="font-mono text-lg font-bold text-[var(--text-primary)] tabular-nums">
              {watchedCount}
            </p>
            <p className="text-[11px] font-medium text-[var(--text-secondary)]">
              {t.profileStatWatched}
            </p>
          </div>
        </div>

        {/* Full-Width Edit Profile Button */}
        <OutlineButton
          type="button"
          fullWidth
          onClick={() => onOpenSettings('profile')}
          className="rounded-full font-semibold"
        >
          {t.profileEditBtn}
        </OutlineButton>

        {/* Circular Study Highlights matching Light Reference Sheet 1 */}
        <div className="no-scrollbar flex items-center gap-3 overflow-x-auto pt-1">
          <StoryCircle
            label={t.profileHighlightLearning}
            imageUrl={programmingImg}
            active={activeTab === 'videos'}
            onClick={() => setActiveTab('videos')}
          />
          <StoryCircle
            label={t.profileHighlightSaved}
            imageUrl={libraryImg}
            active={activeTab === 'saved'}
            onClick={() => setActiveTab('saved')}
          />
          <StoryCircle
            label={t.profileHighlightSources}
            imageUrl={mathImg}
            active={activeTab === 'sources'}
            onClick={() => setActiveTab('sources')}
          />
          <StoryCircle
            label={t.profileHighlightMore}
            isCreate
            icon={<Plus className="h-5 w-5" aria-hidden="true" />}
            onClick={onGoToAddSource}
          />
        </div>
      </section>

      {/* Tab Bar */}
      <div
        role="tablist"
        aria-label="Profile library tabs"
        className="grid grid-cols-3 border-b border-[var(--border-subtle)]"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'videos'}
          onClick={() => setActiveTab('videos')}
          className={`flex min-h-[46px] items-center justify-center gap-2 border-b-2 text-xs font-semibold transition-colors ${
            activeTab === 'videos'
              ? 'border-[var(--accent-primary)] text-[var(--accent-text)]'
              : 'border-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
          }`}
        >
          <LayoutGrid className="h-4 w-4" aria-hidden="true" />
          <span>{t.profileTabVideos}</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'saved'}
          onClick={() => setActiveTab('saved')}
          className={`flex min-h-[46px] items-center justify-center gap-2 border-b-2 text-xs font-semibold transition-colors ${
            activeTab === 'saved'
              ? 'border-[var(--accent-primary)] text-[var(--accent-text)]'
              : 'border-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
          }`}
        >
          <ReelsIcon className="h-4 w-4" filled={activeTab === 'saved'} />
          <span>{t.profileTabSaved}</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'sources'}
          onClick={() => setActiveTab('sources')}
          className={`flex min-h-[46px] items-center justify-center gap-2 border-b-2 text-xs font-semibold transition-colors ${
            activeTab === 'sources'
              ? 'border-[var(--accent-primary)] text-[var(--accent-text)]'
              : 'border-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
          }`}
        >
          <Bookmark className="h-4 w-4" aria-hidden="true" />
          <span>{t.profileTabSources}</span>
        </button>
      </div>

      {/* Tab 1: Feed Clips 3-Column Visual Grid */}
      {activeTab === 'videos' && (
        uniqueVideos.length === 0 ? (
          <EmptyStateCard
            icon={<Play className="h-6 w-6" aria-hidden="true" />}
            title={t.profileEmptyVideosTitle}
            description={t.profileEmptyVideosDesc}
            action={
              <GradientButton
                type="button"
                fullWidth={false}
                onClick={onGoToAddSource}
                className="rounded-full"
              >
                <FilePlus2 className="h-4 w-4" aria-hidden="true" />
                <span>{t.sessionsNewCta}</span>
              </GradientButton>
            }
          />
        ) : (
          <div className="grid grid-cols-3 gap-1.5 sm:gap-2.5">
            {uniqueVideos.map((item, idx) => (
              <button
                key={item.video.id}
                type="button"
                onClick={() => onOpenShortPlayer(uniqueVideos, idx)}
                className="group relative aspect-[3/4] overflow-hidden rounded-xl bg-[#14141B] text-start"
              >
                {item.video.thumbnailUrl?.trim() ? (
                  <img
                    src={item.video.thumbnailUrl}
                    alt={item.video.title}
                    loading="lazy"
                    className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                  />
                ) : (
                  <div
                    aria-hidden="true"
                    className="h-full w-full bg-gradient-to-br from-[#1A1625] via-[#12121A] to-[#0B0B10]"
                  />
                )}
                <div
                  aria-hidden="true"
                  className="absolute inset-0 bg-gradient-to-t from-black/80 via-transparent to-transparent"
                />
                <span className="absolute bottom-1.5 start-1.5 end-1.5 line-clamp-2 text-[10px] font-medium leading-tight text-white">
                  {item.video.title}
                </span>
                <span className="absolute end-1.5 top-1.5 rounded-full bg-black/65 px-1.5 py-0.5 font-mono text-[9px] text-white tabular-nums">
                  {formatDurationMMSS(item.video.durationSeconds)}
                </span>
              </button>
            ))}
          </div>
        )
      )}

      {/* Tab 2: Saved Clips 3-Column Visual Grid */}
      {activeTab === 'saved' && (
        savedItems.length === 0 ? (
          <EmptyStateCard
            icon={<Bookmark className="h-6 w-6" aria-hidden="true" />}
            title={t.profileEmptySavedTitle}
            description={t.profileEmptySavedDesc}
          />
        ) : (
          <div className="grid grid-cols-3 gap-1.5 sm:gap-2.5">
            {savedItems.map((item, idx) => (
              <button
                key={item.video.id}
                type="button"
                onClick={() => onOpenShortPlayer(savedItems, idx)}
                className="group relative aspect-[3/4] overflow-hidden rounded-xl bg-[#14141B] text-start"
              >
                {item.video.thumbnailUrl?.trim() ? (
                  <img
                    src={item.video.thumbnailUrl}
                    alt={item.video.title}
                    loading="lazy"
                    className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                  />
                ) : (
                  <div
                    aria-hidden="true"
                    className="h-full w-full bg-gradient-to-br from-[#1A1625] via-[#12121A] to-[#0B0B10]"
                  />
                )}
                <div
                  aria-hidden="true"
                  className="absolute inset-0 bg-gradient-to-t from-black/80 via-transparent to-transparent"
                />
                <span className="absolute bottom-1.5 start-1.5 end-1.5 line-clamp-2 text-[10px] font-medium leading-tight text-white">
                  {item.video.title}
                </span>
                <span className="absolute end-1.5 top-1.5 rounded-full bg-black/65 px-1.5 py-0.5 font-mono text-[9px] text-white tabular-nums">
                  {formatDurationMMSS(item.video.durationSeconds)}
                </span>
              </button>
            ))}
          </div>
        )
      )}

      {/* Tab 3: Learning Sources List */}
      {activeTab === 'sources' && (
        sessions.length === 0 ? (
          <EmptyStateCard
            icon={<FilePlus2 className="h-6 w-6" aria-hidden="true" />}
            title={t.sessionsEmptyTitle}
            description={t.sessionsEmptyDesc}
            action={
              <GradientButton
                type="button"
                fullWidth={false}
                onClick={onGoToAddSource}
                className="rounded-full"
              >
                <FilePlus2 className="h-4 w-4" aria-hidden="true" />
                <span>{t.sessionsNewCta}</span>
              </GradientButton>
            }
          />
        ) : (
          <div className="space-y-2.5">
            {sessions.map((s) => {
              const Icon =
                s.sourceType === 'PDF' ? FileText : s.sourceType === 'URL' ? Globe : BookMarked;
              const confirming = confirmDeleteId === s.id;
              return (
                <article
                  key={s.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3.5"
                >
                  <button
                    type="button"
                    onClick={() => onOpenSession(s.id)}
                    className="flex min-w-0 flex-1 items-center gap-3 text-start"
                  >
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--bg-sage-soft)] text-[var(--accent-text)]">
                      <Icon className="h-4 w-4" aria-hidden="true" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <h3
                        dir={s.language === 'ar' ? 'rtl' : 'ltr'}
                        className="truncate text-sm font-semibold text-[var(--text-primary)]"
                      >
                        {s.topic ?? s.sourceTitle}
                      </h3>
                      <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                        {t.statusLabels[s.status]} ·{' '}
                        <span className="font-mono tabular-nums">
                          {s.recommendationCount} {t.sessionsClipsCount}
                        </span>
                      </p>
                    </div>
                  </button>

                  {confirming ? (
                    <div className="flex items-center gap-2 text-xs">
                      <button
                        type="button"
                        onClick={() => {
                          setConfirmDeleteId(null);
                          void onDeleteSession(s.id);
                        }}
                        className="min-h-[34px] rounded-xl bg-[var(--danger-text)] px-3 py-1 font-semibold text-white"
                      >
                        {t.sessionsConfirmDeleteBtn}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(null)}
                        className="min-h-[34px] px-2 font-medium text-[var(--text-secondary)]"
                      >
                        {t.sessionsCancelBtn}
                      </button>
                    </div>
                  ) : (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => onOpenSession(s.id)}
                        className="min-h-[36px] rounded-full bg-[var(--accent-primary)] px-4 py-1.5 text-xs font-semibold text-white hover:bg-[var(--accent-primary-hover)]"
                      >
                        {t.sessionsOpen}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(s.id)}
                        aria-label={`${t.sessionsDelete} ${s.topic ?? s.sourceTitle}`}
                        className="flex h-9 w-9 items-center justify-center rounded-xl text-[var(--text-secondary)] hover:bg-[var(--danger-bg)] hover:text-[var(--danger-text)]"
                      >
                        <Trash2 className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )
      )}
    </div>
  );
}
