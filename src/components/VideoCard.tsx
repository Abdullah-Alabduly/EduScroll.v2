import { useState } from 'react';
import {
  Bookmark,
  BookmarkCheck,
  Check,
  CheckCircle2,
  ExternalLink,
  EyeOff,
  Heart,
  Maximize2,
  MessageCircle,
  Play,
  Send,
} from 'lucide-react';
import { getUserInitials } from '../lib/activity.js';
import {
  type CanonicalVideo,
  type FeedbackReaction,
  formatDurationMMSS,
  type ViewerState,
} from '../shared/contracts.js';
import type { Translations } from '../shared/i18n.js';

interface VideoCardProps {
  video: CanonicalVideo;
  viewerState: ViewerState;
  matchedConcept?: string;
  reasonShort?: string;
  preservedOriginLabel?: string;
  isFallbackLanguage?: boolean;
  isFollowed?: boolean;
  commentCount?: number;
  t: Translations;
  onFeedback: (payload: {
    reaction?: FeedbackReaction;
    isCompleted?: boolean;
    event?: 'WATCH' | 'SKIP';
  }) => Promise<void>;
  onToggleSave: () => Promise<void>;
  onNotInterested?: () => Promise<void>;
  onToggleFollow?: (channelTitle: string) => void;
  onOpenComments?: (video: CanonicalVideo) => void;
  onOpenImmersive?: () => void;
}

const SAFE_YT_ID = /^[a-zA-Z0-9_-]{11}$/;

function formatCompactCount(num: number): string {
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(1)}M`;
  if (num >= 1_000) return `${(num / 1_000).toFixed(1)}K`;
  return String(num);
}

function buildHashtag(value: string): string {
  const cleaned = value
    .replace(/[^\p{L}\p{N}\s]/gu, '')
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : ''))
    .join('');
  return cleaned ? `#${cleaned}` : '';
}

export function VideoCard({
  video,
  viewerState,
  matchedConcept,
  reasonShort,
  isFallbackLanguage,
  isFollowed = false,
  commentCount = 0,
  t,
  onFeedback,
  onToggleSave,
  onNotInterested,
  onToggleFollow,
  onOpenComments,
  onOpenImmersive,
}: VideoCardProps) {
  const [playingInline, setPlayingInline] = useState(false);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  const safeVideoId = SAFE_YT_ID.test(video.externalVideoId) ? video.externalVideoId : null;
  const contentDir = video.language === 'ar' ? 'rtl' : 'ltr';

  async function runAction(fn: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
    } finally {
      setBusy(false);
    }
  }

  async function handleStartPlay() {
    setPlayingInline(true);
    await runAction(() => onFeedback({ event: 'WATCH' }));
  }

  async function handleShare() {
    try {
      await navigator.clipboard.writeText(video.externalUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Ignore clipboard unavailability
    }
  }

  const conceptTag = matchedConcept ? buildHashtag(matchedConcept) : '';
  const channelTag = buildHashtag(video.channelTitle);

  return (
    <article className="overflow-hidden rounded-3xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-2xs transition-colors">
      {/* Creator Header Row matching Reference Sheet Home Feed */}
      <div className="flex items-center justify-between gap-3 px-4 py-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full p-[1.5px] ring-brand-gradient">
            <span className="flex h-full w-full items-center justify-center rounded-full bg-[var(--bg-surface)] text-xs font-bold text-[var(--text-primary)]">
              {getUserInitials(video.channelTitle)}
            </span>
          </span>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <p className="truncate text-sm font-semibold text-[var(--text-primary)]">
                {video.channelTitle}
              </p>
              <span
                dir="ltr"
                className="shrink-0 font-mono text-[11px] text-[var(--text-secondary)] tabular-nums"
              >
                · {formatDurationMMSS(video.durationSeconds)}
              </span>
            </div>
            {matchedConcept && (
              <p className="truncate text-[11px] font-medium text-[var(--text-secondary)]">
                {matchedConcept}
                {video.viewCount ? ` · ${formatCompactCount(video.viewCount)} views` : ''}
              </p>
            )}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {onToggleFollow && (
            <button
              type="button"
              onClick={() => onToggleFollow(video.channelTitle)}
              className={`min-h-[32px] rounded-full px-3.5 py-1 text-xs font-semibold transition-colors ${
                isFollowed
                  ? 'border border-[var(--border-subtle)] bg-[var(--bg-muted)] text-[var(--text-primary)]'
                  : 'bg-[var(--accent-primary)] text-white hover:bg-[var(--accent-primary-hover)]'
              }`}
            >
              {isFollowed ? t.homeFollowing : t.homeFollow}
            </button>
          )}
          {onOpenImmersive && (
            <button
              type="button"
              onClick={onOpenImmersive}
              aria-label={t.reelsTitle}
              className="flex h-9 w-9 items-center justify-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--bg-muted)] hover:text-[var(--text-primary)]"
            >
              <Maximize2 className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      {/* Immersive Video Stage (Balanced 4:3 on mobile so caption + actions stay visible, 16:10 on desktop) */}
      <div className="relative aspect-[4/3] w-full overflow-hidden bg-[#0D0D12] sm:aspect-[16/10]">
        {playingInline && safeVideoId && video.embeddable ? (
          <iframe
            src={`https://www.youtube-nocookie.com/embed/${safeVideoId}?autoplay=1&rel=0&modestbranding=1`}
            title={video.title}
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
            allowFullScreen
            className="h-full w-full border-0"
          />
        ) : (
          <>
            <img
              src={video.thumbnailUrl}
              alt={video.title}
              loading="lazy"
              className={`h-full w-full object-cover ${
                video.thumbnailUrl.includes('hqdefault') ? 'scale-[1.18]' : ''
              }`}
            />
            {/* Soft bottom scrim */}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 bottom-0 h-32 bg-gradient-to-t from-black/75 via-black/25 to-transparent"
            />

            {/* Center Play Button */}
            <button
              type="button"
              onClick={() => (onOpenImmersive ? onOpenImmersive() : void handleStartPlay())}
              aria-label={t.videoPlayHere}
              className="group absolute inset-0 flex items-center justify-center"
            >
              <span className="flex h-14 w-14 items-center justify-center rounded-full bg-black/55 text-white ring-1 ring-white/25 backdrop-blur-sm transition-transform group-hover:scale-105 group-active:scale-95">
                <Play className="ms-0.5 h-6 w-6 fill-current" aria-hidden="true" />
              </span>
            </button>

            {/* Bottom-Start Duration & Play Inline Trigger */}
            <div className="absolute bottom-3 start-3.5 z-10 flex items-center gap-2">
              <button
                type="button"
                onClick={() => void handleStartPlay()}
                className="inline-flex min-h-[30px] items-center gap-1.5 rounded-full bg-black/65 px-2.5 py-1 font-mono text-[11px] font-medium text-white backdrop-blur-sm hover:bg-black/80"
              >
                <Play className="h-3 w-3 fill-current" aria-hidden="true" />
                <span dir="ltr" className="tabular-nums">
                  {formatDurationMMSS(video.durationSeconds)}
                </span>
              </button>
              {isFallbackLanguage && (
                <span className="rounded-full bg-black/65 px-2.5 py-1 text-[10px] font-medium text-white/90 backdrop-blur-sm">
                  {t.videoFallbackBadge}
                </span>
              )}
            </div>

            {/* Right-Side Vertical Overlay Action Stack matching Reference Sheets */}
            <div className="absolute bottom-3 end-3 z-10 flex flex-col items-center gap-2.5">
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void runAction(() =>
                    onFeedback({
                      reaction: viewerState.reaction === 'LIKE' ? 'NONE' : 'LIKE',
                    }),
                  )
                }
                aria-label={t.videoLike}
                aria-pressed={viewerState.reaction === 'LIKE'}
                className="flex flex-col items-center gap-0.5 text-white"
              >
                <span
                  className={`flex h-10 w-10 items-center justify-center rounded-full backdrop-blur-sm transition-transform active:scale-90 ${
                    viewerState.reaction === 'LIKE'
                      ? 'bg-[#EC4899]/25 text-[#EC4899] ring-1 ring-[#EC4899]/60'
                      : 'bg-black/45 text-white hover:bg-black/65'
                  }`}
                >
                  <Heart
                    className={`h-5 w-5 ${viewerState.reaction === 'LIKE' ? 'fill-current' : ''}`}
                    strokeWidth={1.9}
                    aria-hidden="true"
                  />
                </span>
              </button>

              {onOpenComments && (
                <button
                  type="button"
                  onClick={() => onOpenComments(video)}
                  aria-label={t.homeCommentsTitle}
                  className="flex flex-col items-center gap-0.5 text-white"
                >
                  <span className="flex h-10 w-10 items-center justify-center rounded-full bg-black/45 text-white backdrop-blur-sm transition-transform hover:bg-black/65 active:scale-90">
                    <MessageCircle className="h-5 w-5" strokeWidth={1.9} aria-hidden="true" />
                  </span>
                  {commentCount > 0 && (
                    <span className="font-mono text-[10px] font-semibold text-white drop-shadow tabular-nums">
                      {commentCount}
                    </span>
                  )}
                </button>
              )}

              <button
                type="button"
                onClick={() => void handleShare()}
                aria-label={t.homeShareLabel}
                className="flex flex-col items-center gap-0.5 text-white"
              >
                <span className="flex h-10 w-10 items-center justify-center rounded-full bg-black/45 text-white backdrop-blur-sm transition-transform hover:bg-black/65 active:scale-90">
                  {copied ? (
                    <Check className="h-5 w-5 text-[#34D399]" strokeWidth={2.2} aria-hidden="true" />
                  ) : (
                    <Send className="h-4 w-4" strokeWidth={1.9} aria-hidden="true" />
                  )}
                </span>
              </button>

              <button
                type="button"
                disabled={busy}
                onClick={() => void runAction(onToggleSave)}
                aria-label={viewerState.isSaved ? t.videoSaved : t.videoSave}
                aria-pressed={viewerState.isSaved}
                className="flex flex-col items-center gap-0.5 text-white"
              >
                <span
                  className={`flex h-10 w-10 items-center justify-center rounded-full backdrop-blur-sm transition-transform active:scale-90 ${
                    viewerState.isSaved
                      ? 'bg-[#8B5CF6]/30 text-[#C4B5FD] ring-1 ring-[#8B5CF6]/60'
                      : 'bg-black/45 text-white hover:bg-black/65'
                  }`}
                >
                  {viewerState.isSaved ? (
                    <BookmarkCheck className="h-5 w-5" strokeWidth={1.9} aria-hidden="true" />
                  ) : (
                    <Bookmark className="h-5 w-5" strokeWidth={1.9} aria-hidden="true" />
                  )}
                </span>
              </button>
            </div>
          </>
        )}
      </div>

      {/* Caption, Hashtags & Study Actions Footer */}
      <div className="space-y-2.5 px-4 py-3.5">
        <h3
          dir={contentDir}
          className="line-clamp-2 text-[15px] font-semibold leading-snug text-[var(--text-primary)]"
        >
          {video.title}
        </h3>

        {reasonShort && (
          <p
            dir={contentDir}
            className="line-clamp-2 text-xs leading-relaxed text-[var(--text-secondary)]"
          >
            {reasonShort}
          </p>
        )}

        {/* Clean Accent Hashtags (unboxed typography, zero pill clutter) */}
        {(conceptTag || channelTag) && (
          <p dir={contentDir} className="truncate text-xs font-medium text-[var(--accent-primary)]">
            {[conceptTag, channelTag, '#EduScroll'].filter(Boolean).join(' ')}
          </p>
        )}

        {/* Compact Utility Row */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)]/70 pt-2.5 text-xs">
          <div className="flex items-center gap-3">
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void runAction(() => onFeedback({ isCompleted: !viewerState.isCompleted }))
              }
              aria-pressed={viewerState.isCompleted}
              className={`inline-flex min-h-[34px] items-center gap-1.5 font-medium transition-colors ${
                viewerState.isCompleted
                  ? 'text-[var(--success-text)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              <CheckCircle2 className="h-4 w-4" strokeWidth={1.9} aria-hidden="true" />
              <span>{viewerState.isCompleted ? t.videoCompleted : t.videoComplete}</span>
            </button>

            {onNotInterested && (
              <button
                type="button"
                disabled={busy}
                data-testid={`not-interested-${video.id}`}
                onClick={() => void runAction(onNotInterested)}
                className="inline-flex min-h-[34px] items-center gap-1 font-medium text-[var(--text-secondary)] transition-colors hover:text-[var(--danger-text)]"
              >
                <EyeOff className="h-3.5 w-3.5" strokeWidth={1.9} aria-hidden="true" />
                <span>{t.videoNotInterested}</span>
              </button>
            )}

            {copied && (
              <span className="text-[11px] font-semibold text-[var(--success-text)]">
                {t.homeShareCopied}
              </span>
            )}
          </div>

          <a
            href={video.externalUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-[34px] items-center gap-1 font-medium text-[var(--text-secondary)] hover:text-[var(--accent-primary)]"
          >
            <span>{t.videoOpenYoutube}</span>
            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
          </a>
        </div>
      </div>
    </article>
  );
}
