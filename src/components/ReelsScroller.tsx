import { type FormEvent, type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  Bookmark,
  BookmarkCheck,
  BookOpen,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  Globe,
  Heart,
  Loader2,
  Maximize2,
  MessageCircle,
  Minimize2,
  Play,
  RefreshCw,
  Send,
  Sparkles,
} from 'lucide-react';
import { formatRelativeTime, getUserInitials } from '../lib/activity.js';
import type { LocalComment } from '../lib/social-local.js';
import {
  getProviderDisplayName,
  sanitizeExternalVideoUrl,
} from '../services/videoProviders/types.js';
import {
  type CanonicalVideo,
  type FeedbackReaction,
  type Locale,
  type ViewerState,
} from '../shared/contracts.js';
import type { Translations } from '../shared/i18n.js';
import {
  type ConceptFallbackCardItem,
  resolveSubTopicDisplayState,
  type ScoredVideo,
  type SubTopicUnit,
  type TargetLanguage,
} from '../shared/sequential-curation.js';
import { BottomSheetModal, GradientButton } from './ui/DesignPrimitives.js';

const SAFE_YT_ID = /^[a-zA-Z0-9_-]{11}$/;

function ExpandableReelCaption({
  index,
  title,
  dir,
  moreLabel,
  lessLabel,
}: {
  index: number;
  title: string;
  dir: 'rtl' | 'ltr';
  moreLabel: string;
  lessLabel: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const [isTruncated, setIsTruncated] = useState(false);
  const textRef = useRef<HTMLParagraphElement | null>(null);

  useEffect(() => {
    setExpanded(false);
  }, [title]);

  useLayoutEffect(() => {
    if (expanded) return;
    const el = textRef.current;
    if (!el) return;

    const measure = () => {
      setIsTruncated(el.scrollWidth > el.clientWidth + 1);
    };

    measure();

    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(measure);
      observer.observe(el);
      return () => observer.disconnect();
    }
    return undefined;
  }, [title, expanded]);

  if (expanded) {
    return (
      <div
        dir={dir}
        data-testid={`reel-caption-${index}`}
        data-expanded="true"
        className="text-[12px] font-normal leading-snug text-white/95 drop-shadow"
      >
        <span>{title}</span>{' '}
        <button
          type="button"
          data-testid={`reel-caption-toggle-${index}`}
          aria-expanded="true"
          onTouchStart={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            setExpanded(false);
          }}
          className="inline-block rounded px-1 py-0.5 text-[10px] font-semibold text-white/80 hover:text-white"
        >
          {lessLabel}
        </button>
      </div>
    );
  }

  return (
    <div
      dir={dir}
      data-testid={`reel-caption-${index}`}
      data-expanded="false"
      className="flex items-baseline gap-1.5"
    >
      <p
        ref={textRef}
        className="min-w-0 flex-1 truncate text-[12px] font-normal leading-snug text-white/95 drop-shadow"
      >
        {title}
      </p>
      {isTruncated && (
        <button
          type="button"
          data-testid={`reel-caption-toggle-${index}`}
          aria-expanded="false"
          onTouchStart={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            setExpanded(true);
          }}
          className="shrink-0 rounded bg-black/35 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-white/90 backdrop-blur-xs hover:bg-black/55 hover:text-white"
        >
          {moreLabel}
        </button>
      )}
    </div>
  );
}

export type SubTopicFallbackAction =
  | 'ADD_ENGLISH'
  | 'EXPAND_DURATION_300'
  | 'RETRY_SEARCH'
  | 'RETRY_LANGUAGE';

export interface ShortVideoItem {
  kind?: 'VIDEO_REEL' | 'CONCEPT_FALLBACK_CARD';
  unitId?: string;
  pageNumber?: number;
  orderIndex?: number;
  subTopic?: SubTopicUnit;
  matchedVideosByLang?: Record<string, ScoredVideo>;
  activeLanguage?: TargetLanguage;
  accuracyScore?: number;
  matchScore?: number;
  mainConceptTitle?: string;
  curriculumTag?: string;
  fallbackItem?: ConceptFallbackCardItem;
  video: CanonicalVideo;
  viewerState: ViewerState;
  matchedConcept?: string;
  reasonShort?: string;
  isFallbackLanguage?: boolean;
  sessionId?: string | null;
  sourceTitle?: string;
}

interface ReelsScrollerProps {
  items: ShortVideoItem[];
  initialIndex?: number;
  jumpToIndexRequest?: { index: number; nonce: number } | null;
  locale?: Locale;
  t: Translations;
  hasMore?: boolean;
  loadingMore?: boolean;
  lastBatchAdded?: number | null;
  topOverlay?: ReactNode;
  showDesktopNavArrows?: boolean;
  isChannelFollowed?: (channelTitle: string) => boolean;
  onToggleFollow?: (channelTitle: string) => void;
  getComments?: (videoId: string) => LocalComment[];
  onAddComment?: (videoId: string, text: string) => void;
  onLoadMore?: () => void | Promise<void>;
  onRunFallbackSearch?: (
    unitId: string,
    action: SubTopicFallbackAction,
    language?: 'ar' | 'en',
  ) => Promise<{ upgraded: boolean }>;
  onFeedback: (
    videoId: string,
    payload: { reaction?: FeedbackReaction; isCompleted?: boolean; event?: 'WATCH' | 'SKIP' },
  ) => Promise<void>;
  onToggleSave: (item: ShortVideoItem) => Promise<void>;
  onActiveIndexChange?: (index: number, videoId: string) => void;
}

function formatHashtag(text: string): string {
  const cleaned = text
    .replace(/[^\p{L}\p{N}\s]/gu, '')
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : ''))
    .join('');
  return cleaned ? `#${cleaned}` : '';
}

function buildAutoplayEmbedUrl(video: CanonicalVideo, muted: boolean): string | null {
  const safe = sanitizeExternalVideoUrl(video.embedUrl);
  if (!safe) return null;
  try {
    const parsed = new URL(safe);
    if (video.provider === 'DAILYMOTION') {
      parsed.searchParams.set('autoplay', '1');
      parsed.searchParams.set('mute', muted ? '1' : '0');
    } else if (video.provider === 'PEERTUBE') {
      parsed.searchParams.set('autoplay', '1');
      parsed.searchParams.set('muted', muted ? '1' : '0');
      parsed.searchParams.set('loop', '1');
    }
    return parsed.toString();
  } catch {
    return safe;
  }
}

function WikimediaDirectVideo({
  src,
  poster,
  title,
  isActive,
  paused,
  muted,
  fillMode,
}: {
  src: string;
  poster?: string;
  title: string;
  isActive: boolean;
  paused: boolean;
  muted: boolean;
  fillMode: 'cover' | 'contain';
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    el.muted = muted;
    if (isActive && !paused) {
      void el.play().catch(() => {
        // Ignore browser autoplay policy rejection; native controls remain accessible
      });
    } else {
      el.pause();
    }
  }, [isActive, paused, muted]);

  return (
    <div className="absolute inset-x-0 top-14 bottom-40 z-10 flex items-center justify-center bg-black/90">
      <video
        ref={videoRef}
        data-testid="active-reel-html5-video"
        src={src}
        poster={poster || undefined}
        title={title}
        playsInline
        controls
        loop
        muted={muted}
        autoPlay={isActive && !paused}
        className={
          fillMode === 'cover'
            ? 'h-full w-full object-cover bg-black'
            : 'h-full w-full object-contain bg-black'
        }
      />
    </div>
  );
}

export function ReelsScroller({
  items,
  initialIndex = 0,
  jumpToIndexRequest = null,
  locale = 'en',
  t,
  hasMore = false,
  loadingMore = false,
  lastBatchAdded = null,
  topOverlay,
  showDesktopNavArrows = true,
  isChannelFollowed,
  onToggleFollow,
  getComments,
  onAddComment,
  onLoadMore,
  onRunFallbackSearch,
  onFeedback,
  onToggleSave,
  onActiveIndexChange,
}: ReelsScrollerProps) {
  const safeInitial = Math.max(0, Math.min(initialIndex, Math.max(0, items.length - 1)));
  const [activeIndex, setActiveIndex] = useState(safeInitial);
  const [muted, setMuted] = useState(false);
  const [paused, setPaused] = useState(false);
  const [fillMode, setFillMode] = useState<'cover' | 'contain'>('cover');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [heartBurstId, setHeartBurstId] = useState<string | null>(null);
  const [busyVideoId, setBusyVideoId] = useState<string | null>(null);
  const [commentVideo, setCommentVideo] = useState<CanonicalVideo | null>(null);
  const [commentDraft, setCommentDraft] = useState('');
  const [selectedLangByUnitId, setSelectedLangByUnitId] = useState<Record<string, TargetLanguage>>({});
  const [fallbackBusyUnitKey, setFallbackBusyUnitKey] = useState<string | null>(null);
  const [fallbackNoMatchByUnit, setFallbackNoMatchByUnit] = useState<Record<string, boolean>>({});

  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const slideRefs = useRef<Array<HTMLDivElement | null>>([]);
  const watchedIdsRef = useRef<Set<string>>(new Set());
  const tapTimerRef = useRef<number | null>(null);
  const lastTapRef = useRef<number>(0);
  const initializedRef = useRef(false);
  const restoringScrollRef = useRef(safeInitial > 0);

  useLayoutEffect(() => {
    const container = scrollerRef.current;
    if (!container || items.length === 0) return;
    if (!initializedRef.current) {
      initializedRef.current = true;
      const clamped = Math.max(0, Math.min(initialIndex, items.length - 1));
      setActiveIndex(clamped);
      if (clamped > 0) {
        restoringScrollRef.current = true;
        const applyJump = () => {
          const target = slideRefs.current[clamped];
          const top = target && target.offsetTop > 0 ? target.offsetTop : clamped * container.clientHeight;
          container.scrollTop = top;
        };
        applyJump();
        let raf2 = 0;
        const raf1 = requestAnimationFrame(() => {
          applyJump();
          raf2 = requestAnimationFrame(() => {
            restoringScrollRef.current = false;
          });
        });
        return () => {
          cancelAnimationFrame(raf1);
          cancelAnimationFrame(raf2);
        };
      }
      restoringScrollRef.current = false;
    } else if (activeIndex >= items.length) {
      setActiveIndex(Math.max(0, items.length - 1));
    }
  }, [activeIndex, initialIndex, items.length]);

  const scrollToIndex = useCallback(
    (nextIndex: number) => {
      const container = scrollerRef.current;
      if (!container || items.length === 0) return;
      const clamped = Math.max(0, Math.min(nextIndex, items.length - 1));
      const target = slideRefs.current[clamped];
      setActiveIndex(clamped);
      if (target) {
        container.scrollTo({ top: target.offsetTop, behavior: 'smooth' });
      }
    },
    [items.length],
  );

  useEffect(() => {
    if (!jumpToIndexRequest) return;
    scrollToIndex(jumpToIndexRequest.index);
  }, [jumpToIndexRequest, scrollToIndex]);

  useEffect(() => {
    const container = scrollerRef.current;
    if (!container || items.length === 0) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (restoringScrollRef.current) return;
        for (const entry of entries) {
          if (entry.isIntersecting && entry.intersectionRatio >= 0.6) {
            const idxAttr = (entry.target as HTMLElement).dataset.reelIndex;
            const parsed = idxAttr !== undefined ? Number(idxAttr) : NaN;
            if (!Number.isNaN(parsed) && parsed >= 0 && parsed < items.length) {
              setActiveIndex(parsed);
            }
          }
        }
      },
      { root: container, threshold: [0.6, 0.85] },
    );

    for (let i = 0; i < items.length; i++) {
      const node = slideRefs.current[i];
      if (node) observer.observe(node);
    }

    let rafId = 0;
    const handleScroll = () => {
      if (restoringScrollRef.current) return;
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        if (restoringScrollRef.current) return;
        const h = container.clientHeight;
        if (h <= 0) return;
        const approx = Math.round(container.scrollTop / h);
        if (approx >= 0 && approx < items.length) {
          setActiveIndex((prev) => (prev === approx ? prev : approx));
        }
      });
    };

    container.addEventListener('scroll', handleScroll, { passive: true });
    return () => {
      observer.disconnect();
      container.removeEventListener('scroll', handleScroll);
      cancelAnimationFrame(rafId);
    };
  }, [items.length]);

  useEffect(() => {
    setPaused(false);
    const activeItem = items[activeIndex];
    if (activeItem) {
      const activeKey = activeItem.unitId ?? activeItem.video.id;
      onActiveIndexChange?.(activeIndex, activeKey);
    }

    if (
      activeItem &&
      activeItem.kind !== 'CONCEPT_FALLBACK_CARD' &&
      !watchedIdsRef.current.has(activeItem.video.id)
    ) {
      watchedIdsRef.current.add(activeItem.video.id);
      void onFeedback(activeItem.video.id, { event: 'WATCH' }).catch(() => {});
    }

    if (
      items.length > 0 &&
      activeIndex >= items.length - 2 &&
      hasMore &&
      !loadingMore &&
      onLoadMore
    ) {
      void onLoadMore();
    }
  }, [activeIndex, hasMore, items, loadingMore, onActiveIndexChange, onFeedback, onLoadMore]);

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (commentVideo) return;
      if (e.key === 'ArrowDown' || e.key === 'j') {
        e.preventDefault();
        scrollToIndex(activeIndex + 1);
      } else if (e.key === 'ArrowUp' || e.key === 'k') {
        e.preventDefault();
        scrollToIndex(activeIndex - 1);
      } else if (e.key === 'm' || e.key === 'M') {
        setMuted((prev) => !prev);
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [activeIndex, commentVideo, scrollToIndex]);

  useEffect(() => {
    return () => {
      if (tapTimerRef.current) window.clearTimeout(tapTimerRef.current);
    };
  }, []);

  async function runAction(videoId: string, fn: () => Promise<void>) {
    if (busyVideoId === videoId) return;
    setBusyVideoId(videoId);
    try {
      await fn();
    } catch {
      // Parent handles errors
    } finally {
      setBusyVideoId((prev) => (prev === videoId ? null : prev));
    }
  }

  function handleStageTap(item: ShortVideoItem) {
    const now = Date.now();
    const delta = now - lastTapRef.current;
    lastTapRef.current = now;

    if (delta < 280) {
      if (tapTimerRef.current) {
        window.clearTimeout(tapTimerRef.current);
        tapTimerRef.current = null;
      }
      setHeartBurstId(item.video.id);
      window.setTimeout(() => {
        setHeartBurstId((prev) => (prev === item.video.id ? null : prev));
      }, 720);
      if (item.viewerState.reaction !== 'LIKE') {
        void runAction(item.video.id, () => onFeedback(item.video.id, { reaction: 'LIKE' }));
      }
      return;
    }

    tapTimerRef.current = window.setTimeout(() => {
      setPaused((prev) => !prev);
      tapTimerRef.current = null;
    }, 240);
  }

  async function handleShare(video: CanonicalVideo) {
    try {
      await navigator.clipboard.writeText(video.externalUrl);
      setCopiedId(video.id);
      window.setTimeout(() => setCopiedId((prev) => (prev === video.id ? null : prev)), 1800);
    } catch {
      // Ignore clipboard permissions
    }
  }

  function handleSubmitComment(e: FormEvent) {
    e.preventDefault();
    if (!commentVideo || !commentDraft.trim() || !onAddComment) return;
    onAddComment(commentVideo.id, commentDraft.trim());
    setCommentDraft('');
  }

  const hasPrev = activeIndex > 0;
  const hasNext = activeIndex < items.length - 1;
  const activeComments = commentVideo && getComments ? getComments(commentVideo.id) : [];

  return (
    <div className="relative flex h-full w-full items-center justify-center md:gap-4">
      {/* Main 9:16 Full-Screen Reels Stage */}
      <div
        data-testid="reels-stage"
        className="relative h-full w-full overflow-hidden bg-[#09090D] md:aspect-[9/16] md:h-full md:w-auto md:max-w-[440px] md:min-w-[360px] md:rounded-[28px] md:border md:border-white/10 md:shadow-2xl"
      >
        {topOverlay && (
          <div className="pointer-events-none absolute inset-x-0 top-0 z-30">
            <div className="bg-gradient-to-b from-black/80 via-black/45 to-transparent pb-6">
              <div className="pointer-events-auto">{topOverlay}</div>
            </div>
          </div>
        )}

        <div
          ref={scrollerRef}
          data-testid="reels-scroller"
          className="reels-snap-container no-scrollbar h-full w-full overflow-y-auto"
        >
          {items.map((item, idx) => {
            const isActive = idx === activeIndex;

            // =================================================================
            // SMART CONCEPT FALLBACK CARD (Zero Weak-Video Padding, 5 Explicit States)
            // =================================================================
            if (item.kind === 'CONCEPT_FALLBACK_CARD' && item.subTopic) {
              const subTopic = item.subTopic;
              const unitId = item.unitId ?? subTopic.unitId;
              const pageNum = item.pageNumber ?? subTopic.pageNumber;
              const orderIdx = item.orderIndex ?? subTopic.orderIndex;
              const resolutionState = item.fallbackItem
                ? resolveSubTopicDisplayState(item.fallbackItem)
                : 'NoSuitableVideo';
              const isSearchingState = resolutionState === 'Searching';
              const isSearchFailedState = resolutionState === 'SearchFailed';
              const busyEn = fallbackBusyUnitKey === `${unitId}:ADD_ENGLISH`;
              const busyExpand = fallbackBusyUnitKey === `${unitId}:EXPAND_DURATION_300`;
              const busyRetry = fallbackBusyUnitKey === `${unitId}:RETRY_SEARCH`;
              const anyBusy = busyEn || busyExpand || busyRetry || isSearchingState;
              const noMatchYet = Boolean(fallbackNoMatchByUnit[unitId]);
              const dir = locale === 'ar' ? 'rtl' : 'ltr';
              const hasAlreadyTriedEnglish = Boolean(
                item.fallbackItem?.attemptedLanguages.includes('en'),
              );

              const triggerFallback = async (
                action: SubTopicFallbackAction,
                language?: 'ar' | 'en',
              ) => {
                if (!onRunFallbackSearch || anyBusy) return;
                setFallbackBusyUnitKey(`${unitId}:${action}`);
                setFallbackNoMatchByUnit((prev) => ({ ...prev, [unitId]: false }));
                try {
                  const res = await onRunFallbackSearch(unitId, action, language);
                  if (!res.upgraded) {
                    setFallbackNoMatchByUnit((prev) => ({ ...prev, [unitId]: true }));
                  }
                } finally {
                  setFallbackBusyUnitKey(null);
                }
              };

              const stateBadgeLabel =
                resolutionState === 'Searching'
                  ? t.reelsCardSearchingBadge
                  : resolutionState === 'SearchFailed'
                    ? t.reelsCardSearchFailedBadge
                    : resolutionState === 'NoSuitableVideo'
                      ? t.reelsCardNoSuitableBadge
                      : t.reelsConceptCardBadge;

              return (
                <section
                  key={`fallback-${unitId}`}
                  ref={(el) => {
                    slideRefs.current[idx] = el as HTMLDivElement | null;
                  }}
                  data-reel-index={idx}
                  data-testid={`reel-fallback-card-${idx}`}
                  data-resolution-state={resolutionState}
                  data-active={isActive ? 'true' : 'false'}
                  aria-label={subTopic.title}
                  className="reels-snap-item relative flex h-full w-full shrink-0 flex-col justify-center overflow-hidden bg-gradient-to-b from-[#13131E] via-[#0E0E16] to-[#09090D] px-5 pb-10 pt-20 text-white"
                >
                  <div
                    dir={dir}
                    className="mx-auto w-full max-w-sm space-y-4 rounded-3xl border border-white/12 bg-white/[0.05] p-5 shadow-2xl backdrop-blur-md"
                  >
                    {/* Page & Paragraph Badge */}
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span
                        data-testid={`fallback-breadcrumb-${idx}`}
                        className="inline-flex items-center gap-1.5 rounded-full bg-[#7C3AED]/25 px-3 py-1 text-[11px] font-semibold text-[#DDD6FE] ring-1 ring-[#8B5CF6]/40"
                      >
                        <BookOpen className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <span>
                          {t.reelsPageLabel} {pageNum} • {t.reelsParagraphLabel} {orderIdx}
                        </span>
                      </span>
                      <span
                        data-testid={`fallback-state-badge-${idx}`}
                        className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[10px] font-semibold ${
                          isSearchFailedState
                            ? 'bg-amber-500/20 text-amber-200 ring-1 ring-amber-400/35'
                            : isSearchingState
                              ? 'bg-[#EC4899]/20 text-[#FBCFE8] ring-1 ring-[#EC4899]/40'
                              : 'bg-white/10 text-[#F9A8D4]'
                        }`}
                      >
                        {isSearchingState ? (
                          <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                        ) : (
                          <Sparkles className="h-3 w-3" aria-hidden="true" />
                        )}
                        <span>{stateBadgeLabel}</span>
                      </span>
                    </div>

                    {/* Sub-Topic Title & Concept Summary */}
                    <div className="space-y-2 text-start">
                      <h3 className="text-lg font-bold leading-snug text-white">
                        {subTopic.title}
                      </h3>
                      <p className="text-sm leading-relaxed text-white/85">
                        {subTopic.conceptSummary}
                      </p>
                      {isSearchingState && (
                        <p className="text-xs leading-relaxed text-[#F9A8D4]">
                          {t.reelsCardSearchingDesc}
                        </p>
                      )}
                      {isSearchFailedState && (
                        <p className="text-xs leading-relaxed text-amber-200/90">
                          {t.reelsCardSearchFailedDesc}
                        </p>
                      )}
                    </div>

                    {/* Extracted Academic Keywords */}
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {Array.from(
                        new Set([...subTopic.keywordsPrimary, ...subTopic.keywordsEnglish]),
                      )
                        .slice(0, 6)
                        .map((kw) => (
                          <span
                            key={kw}
                            className="rounded-lg border border-white/12 bg-white/[0.06] px-2.5 py-1 text-[11px] font-medium text-white/85"
                          >
                            {kw}
                          </span>
                        ))}
                    </div>

                    {/* Interactive Single-Card Fallback & Targeted Retry Action Buttons */}
                    {onRunFallbackSearch && !isSearchingState && (
                      <div className="space-y-2 pt-2 border-t border-white/10">
                        {isSearchFailedState ? (
                          <button
                            type="button"
                            data-testid={`fallback-retry-${idx}`}
                            disabled={anyBusy}
                            onClick={() => void triggerFallback('RETRY_SEARCH')}
                            className="flex min-h-[42px] w-full items-center justify-center gap-2 rounded-2xl bg-brand-gradient px-4 py-2 text-xs font-semibold text-white shadow-sm transition-opacity hover:opacity-95 disabled:opacity-60"
                          >
                            {busyRetry ? (
                              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                            ) : (
                              <RefreshCw className="h-4 w-4" aria-hidden="true" />
                            )}
                            <span>
                              {busyRetry ? t.reelsFallbackSearching : t.reelsFallbackRetrySearch}
                            </span>
                          </button>
                        ) : (
                          <>
                            {!hasAlreadyTriedEnglish && (
                              <button
                                type="button"
                                data-testid={`fallback-search-en-${idx}`}
                                disabled={anyBusy}
                                onClick={() => void triggerFallback('ADD_ENGLISH')}
                                className="flex min-h-[42px] w-full items-center justify-center gap-2 rounded-2xl bg-brand-gradient px-4 py-2 text-xs font-semibold text-white shadow-sm transition-opacity hover:opacity-95 disabled:opacity-60"
                              >
                                {busyEn ? (
                                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                                ) : (
                                  <Globe className="h-4 w-4" aria-hidden="true" />
                                )}
                                <span>
                                  {busyEn ? t.reelsFallbackSearching : t.reelsFallbackSearchEnglish}
                                </span>
                              </button>
                            )}

                            <button
                              type="button"
                              data-testid={`fallback-expand-300-${idx}`}
                              disabled={anyBusy}
                              onClick={() => void triggerFallback('EXPAND_DURATION_300')}
                              className={`flex min-h-[42px] w-full items-center justify-center gap-2 rounded-2xl px-4 py-2 text-xs font-semibold text-white transition-opacity disabled:opacity-60 ${
                                hasAlreadyTriedEnglish
                                  ? 'bg-brand-gradient shadow-sm hover:opacity-95'
                                  : 'border border-white/20 bg-white/10 hover:bg-white/15'
                              }`}
                            >
                              {busyExpand ? (
                                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                              ) : (
                                <Clock className="h-4 w-4" aria-hidden="true" />
                              )}
                              <span>
                                {busyExpand ? t.reelsFallbackSearching : t.reelsFallbackExpandDuration}
                              </span>
                            </button>

                            <button
                              type="button"
                              data-testid={`fallback-retry-${idx}`}
                              disabled={anyBusy}
                              onClick={() => void triggerFallback('RETRY_SEARCH')}
                              className="flex min-h-[40px] w-full items-center justify-center gap-2 rounded-2xl border border-white/15 bg-white/5 px-4 py-2 text-xs font-semibold text-white/90 transition-colors hover:bg-white/10 disabled:opacity-60"
                            >
                              {busyRetry ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                              ) : (
                                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                              )}
                              <span>
                                {busyRetry ? t.reelsFallbackSearching : t.reelsFallbackRetrySearch}
                              </span>
                            </button>
                          </>
                        )}

                        {noMatchYet && (
                          <p className="text-center text-[11px] text-[#FCD34D]">
                            {t.reelsFallbackNoMatch}
                          </p>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Sleek Gradient Progress Track */}
                  <div className="pointer-events-none absolute inset-x-0 bottom-0 z-20 h-[2.5px] bg-white/15">
                    <div
                      className="h-full bg-brand-gradient transition-all duration-300"
                      style={{ width: `${((idx + 1) / Math.max(1, items.length)) * 100}%` }}
                    />
                  </div>
                </section>
              );
            }

            // Resolve active language video when multiple languages matched this sub-topic
            const matchedByLang = item.matchedVideosByLang;
            const availableLangs = matchedByLang
              ? (Object.keys(matchedByLang) as TargetLanguage[])
              : [];
            const chosenLang =
              (item.unitId ? selectedLangByUnitId[item.unitId] : undefined) ??
              item.activeLanguage;
            const activeScored =
              matchedByLang && chosenLang && matchedByLang[chosenLang]
                ? matchedByLang[chosenLang]
                : undefined;

            const video = activeScored?.video ?? item.video;
            const accuracyScore = activeScored?.accuracyScore ?? item.accuracyScore;
            const { viewerState, matchedConcept } = item;
            const provider = video.provider ?? 'YOUTUBE';
            const providerLabel = getProviderDisplayName(provider);
            const safeId =
              provider === 'YOUTUBE' && SAFE_YT_ID.test(video.externalVideoId)
                ? video.externalVideoId
                : null;
            const safeFallbackEmbedUrl =
              provider === 'DAILYMOTION' || provider === 'PEERTUBE'
                ? buildAutoplayEmbedUrl(video, muted)
                : null;
            const safeDirectVideoUrl =
              provider === 'WIKIMEDIA'
                ? sanitizeExternalVideoUrl(video.directVideoUrl)
                : null;
            const contentDir = video.language === 'ar' ? 'rtl' : 'ltr';
            const followed = isChannelFollowed ? isChannelFollowed(video.channelTitle) : false;
            const videoComments = getComments ? getComments(video.id) : [];
            const conceptHashtag = matchedConcept ? formatHashtag(matchedConcept) : '';
            const activeItemWithVideo: ShortVideoItem =
              video.id === item.video.id ? item : { ...item, video };

            return (
              <section
                key={item.unitId ? `${item.unitId}-${video.id}` : video.id}
                ref={(el) => {
                  slideRefs.current[idx] = el as HTMLDivElement | null;
                }}
                data-reel-index={idx}
                data-testid={`reel-slide-${idx}`}
                data-video-provider={provider}
                data-resolution-state="VideoAvailable"
                data-active={isActive ? 'true' : 'false'}
                aria-label={video.title}
                className="reels-snap-item relative h-full w-full shrink-0 overflow-hidden bg-[#09090D]"
              >
                {video.thumbnailUrl ? (
                  <img
                    src={video.thumbnailUrl}
                    alt={video.title}
                    loading={idx <= 1 ? 'eager' : 'lazy'}
                    className={`absolute inset-0 h-full w-full transition-opacity duration-300 ${
                      fillMode === 'cover' ? 'object-cover' : 'object-contain bg-black'
                    }`}
                  />
                ) : (
                  <div
                    aria-hidden="true"
                    className="absolute inset-0 bg-gradient-to-br from-[#1A1625] via-[#101018] to-[#09090D]"
                  />
                )}

                {isActive && !paused && provider === 'YOUTUBE' && safeId && (
                  <iframe
                    key={`${safeId}-${muted ? 'm' : 'u'}`}
                    data-testid="active-reel-iframe"
                    src={`https://www.youtube-nocookie.com/embed/${safeId}?autoplay=1&mute=${muted ? 1 : 0}&playsinline=1&loop=1&playlist=${safeId}&rel=0&modestbranding=1&iv_load_policy=3&controls=0&enablejsapi=1`}
                    title={video.title}
                    allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                    allowFullScreen
                    className={
                      fillMode === 'cover'
                        ? 'absolute left-1/2 top-1/2 aspect-video h-[104%] min-w-full -translate-x-1/2 -translate-y-1/2 border-0'
                        : 'absolute inset-0 h-full w-full border-0 bg-black'
                    }
                  />
                )}

                {isActive &&
                  !paused &&
                  (provider === 'DAILYMOTION' || provider === 'PEERTUBE') &&
                  safeFallbackEmbedUrl && (
                    <iframe
                      key={`${provider}-${video.externalVideoId}-${muted ? 'm' : 'u'}`}
                      data-testid="active-reel-fallback-iframe"
                      src={safeFallbackEmbedUrl}
                      title={video.title}
                      allow="autoplay; fullscreen; picture-in-picture"
                      sandbox="allow-scripts allow-same-origin allow-presentation"
                      className="absolute inset-0 h-full w-full border-0 bg-black"
                    />
                  )}

                {provider === 'WIKIMEDIA' && safeDirectVideoUrl && (
                  <WikimediaDirectVideo
                    src={safeDirectVideoUrl}
                    poster={video.thumbnailUrl}
                    title={video.title}
                    isActive={isActive}
                    paused={paused}
                    muted={muted}
                    fillMode={fillMode}
                  />
                )}

                {provider !== 'WIKIMEDIA' && (
                  <div
                    role="button"
                    tabIndex={0}
                    aria-label={paused ? t.reelsPlay : t.reelsPause}
                    onClick={() => handleStageTap(item)}
                    onKeyDown={(e) => {
                      if (e.key === ' ' || e.key === 'Enter') {
                        e.preventDefault();
                        setPaused((prev) => !prev);
                      }
                    }}
                    className="absolute inset-0 z-10 cursor-pointer touch-pan-y select-none"
                  />
                )}

                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-60 bg-gradient-to-t from-black/90 via-black/45 to-transparent"
                />

                {isActive && paused && (
                  <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center">
                    <span className="flex h-16 w-16 items-center justify-center rounded-full bg-black/55 text-white ring-1 ring-white/25 backdrop-blur-sm">
                      <Play className="ms-1 h-7 w-7 fill-current" aria-hidden="true" />
                    </span>
                  </div>
                )}

                {/* Pink Double-Tap Heart Burst Animation */}
                {heartBurstId === video.id && (
                  <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center">
                    <Heart
                      className="h-24 w-24 fill-[#EC4899] text-[#EC4899] drop-shadow-2xl animate-heart-burst"
                      aria-hidden="true"
                    />
                  </div>
                )}

                {/* Multi-Language Toggle (shown only when >1 language exists for this unit) */}
                {availableLangs.length > 1 && item.unitId && matchedByLang && (
                  <div className="pointer-events-none absolute inset-x-3 top-14 z-20 flex flex-col items-center gap-1.5">
                    <div
                      data-testid={`reel-lang-switcher-${idx}`}
                      className="pointer-events-auto inline-flex items-center gap-1 rounded-full bg-black/55 p-0.5 ring-1 ring-white/15 backdrop-blur-md"
                    >
                      {availableLangs.map((lang) => {
                        const scored = matchedByLang[lang];
                        if (!scored) return null;
                        const isCurrent = (activeScored?.language ?? video.language) === lang;
                        const langLabel =
                          lang === 'ar'
                            ? t.curationLangAr
                            : lang === 'ru'
                              ? t.curationLangRu
                              : t.curationLangEn;
                        return (
                          <button
                            key={lang}
                            type="button"
                            data-testid={`reel-lang-btn-${idx}-${lang}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedLangByUnitId((prev) => ({
                                ...prev,
                                [item.unitId!]: lang,
                              }));
                            }}
                            className={`rounded-full px-2.5 py-0.5 text-[10px] font-semibold transition-colors ${
                              isCurrent
                                ? 'bg-[#7C3AED] text-white'
                                : 'text-white/80 hover:text-white'
                            }`}
                          >
                            {langLabel} ({scored.accuracyScore}%)
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Floating Vertical Right/End Action Rail matching Reference Sheet 4th phone */}
                <div className="absolute bottom-6 end-2.5 z-20 flex flex-col items-center gap-2.5">
                  {/* Heart / Like */}
                  <button
                    type="button"
                    data-testid={`reel-like-${idx}`}
                    aria-label={t.videoLike}
                    aria-pressed={viewerState.reaction === 'LIKE'}
                    disabled={busyVideoId === video.id}
                    onClick={(e) => {
                      e.stopPropagation();
                      void runAction(video.id, () =>
                        onFeedback(video.id, {
                          reaction: viewerState.reaction === 'LIKE' ? 'NONE' : 'LIKE',
                        }),
                      );
                    }}
                    className="group flex flex-col items-center gap-0.5 text-white"
                  >
                    <span
                      className={`flex h-10 w-10 items-center justify-center rounded-full backdrop-blur-sm transition-transform active:scale-90 ${
                        viewerState.reaction === 'LIKE'
                          ? 'bg-[#EC4899]/25 text-[#EC4899] ring-1 ring-[#EC4899]/60'
                          : 'bg-black/40 text-white hover:bg-black/60'
                      }`}
                    >
                      <Heart
                        className={`h-5 w-5 ${viewerState.reaction === 'LIKE' ? 'fill-current' : ''}`}
                        strokeWidth={1.9}
                        aria-hidden="true"
                      />
                    </span>
                    <span className="text-[10px] font-medium text-white/95 drop-shadow">
                      {t.videoLike}
                    </span>
                  </button>

                  {/* Comments / Study Notes */}
                  {onAddComment && (
                    <button
                      type="button"
                      data-testid={`reel-comments-${idx}`}
                      aria-label={t.homeCommentsTitle}
                      onClick={(e) => {
                        e.stopPropagation();
                        setCommentVideo(video);
                      }}
                      className="group flex flex-col items-center gap-0.5 text-white"
                    >
                      <span className="flex h-10 w-10 items-center justify-center rounded-full bg-black/40 text-white backdrop-blur-sm transition-transform hover:bg-black/60 active:scale-90">
                        <MessageCircle className="h-5 w-5" strokeWidth={1.9} aria-hidden="true" />
                      </span>
                      <span className="font-mono text-[10px] font-medium text-white/95 tabular-nums drop-shadow">
                        {videoComments.length}
                      </span>
                    </button>
                  )}

                  {/* Share */}
                  <button
                    type="button"
                    aria-label={t.homeShareLabel}
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleShare(video);
                    }}
                    className="group flex flex-col items-center gap-0.5 text-white"
                  >
                    <span className="flex h-10 w-10 items-center justify-center rounded-full bg-black/40 text-white backdrop-blur-sm transition-transform hover:bg-black/60 active:scale-90">
                      {copiedId === video.id ? (
                        <Check className="h-5 w-5 text-[#34D399]" strokeWidth={2.2} aria-hidden="true" />
                      ) : (
                        <Send className="h-4 w-4" strokeWidth={1.9} aria-hidden="true" />
                      )}
                    </span>
                    <span className="text-[10px] font-medium text-white/95 drop-shadow">
                      {copiedId === video.id ? t.homeShareCopied : t.homeShareLabel}
                    </span>
                  </button>

                  {/* Save / Bookmark */}
                  <button
                    type="button"
                    data-testid={`reel-save-${idx}`}
                    aria-label={viewerState.isSaved ? t.videoSaved : t.videoSave}
                    aria-pressed={viewerState.isSaved}
                    disabled={busyVideoId === video.id}
                    onClick={(e) => {
                      e.stopPropagation();
                      void runAction(video.id, () => onToggleSave(activeItemWithVideo));
                    }}
                    className="group flex flex-col items-center gap-0.5 text-white"
                  >
                    <span
                      className={`flex h-10 w-10 items-center justify-center rounded-full backdrop-blur-sm transition-transform active:scale-90 ${
                        viewerState.isSaved
                          ? 'bg-[#8B5CF6]/30 text-[#C4B5FD] ring-1 ring-[#8B5CF6]/65'
                          : 'bg-black/40 text-white hover:bg-black/60'
                      }`}
                    >
                      {viewerState.isSaved ? (
                        <BookmarkCheck className="h-5 w-5" strokeWidth={1.9} aria-hidden="true" />
                      ) : (
                        <Bookmark className="h-5 w-5" strokeWidth={1.9} aria-hidden="true" />
                      )}
                    </span>
                    <span className="text-[10px] font-medium text-white/95 drop-shadow">
                      {viewerState.isSaved ? t.videoSaved : t.videoSave}
                    </span>
                  </button>

                  {/* Fill / Fit Screen Toggle */}
                  <button
                    type="button"
                    aria-label={fillMode === 'cover' ? t.reelsFitVideo : t.reelsFillScreen}
                    onClick={(e) => {
                      e.stopPropagation();
                      setFillMode((prev) => (prev === 'cover' ? 'contain' : 'cover'));
                    }}
                    className="group flex flex-col items-center gap-0.5 text-white"
                  >
                    <span className="flex h-9 w-9 items-center justify-center rounded-full bg-black/40 text-white backdrop-blur-sm transition-transform hover:bg-black/60 active:scale-90">
                      {fillMode === 'cover' ? (
                        <Minimize2 className="h-4 w-4" strokeWidth={1.9} aria-hidden="true" />
                      ) : (
                        <Maximize2 className="h-4 w-4" strokeWidth={1.9} aria-hidden="true" />
                      )}
                    </span>
                  </button>
                </div>

                {/* Bottom-Start Floating Creator + Follow + Caption Overlay */}
                <div className="absolute bottom-5 start-3.5 end-[76px] z-20 space-y-2 text-start">
                  <div className="flex items-center gap-2">
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full p-[1.5px] ring-brand-gradient">
                      <span className="flex h-full w-full items-center justify-center rounded-full bg-[#14141B] text-[11px] font-bold text-white">
                        {getUserInitials(video.channelTitle)}
                      </span>
                    </span>
                    <div className="flex min-w-0 flex-1 items-center gap-2">
                      <span
                        dir={contentDir}
                        className="truncate text-sm font-semibold text-white drop-shadow"
                      >
                        {video.channelTitle}
                      </span>
                      {onToggleFollow && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onToggleFollow(video.channelTitle);
                          }}
                          className={`shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-semibold backdrop-blur-sm transition-colors ${
                            followed
                              ? 'bg-white/20 text-white ring-1 ring-white/30'
                              : 'bg-white/15 text-white ring-1 ring-white/60 hover:bg-[#7C3AED] hover:ring-[#7C3AED]'
                          }`}
                        >
                          {followed ? t.homeFollowing : t.homeFollow}
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    {item.curriculumTag && (
                      <div
                        data-testid={`reel-curriculum-tag-${idx}`}
                        dir="auto"
                        className="inline-flex max-w-full items-center gap-1.5 rounded-full bg-black/50 px-2.5 py-0.5 text-[10px] font-medium text-[#E9D5FF] ring-1 ring-white/15 backdrop-blur-xs"
                      >
                        <BookOpen className="h-3 w-3 shrink-0 text-[#C4B5FD]" aria-hidden="true" />
                        <span className="truncate">{item.curriculumTag}</span>
                      </div>
                    )}
                    <div
                      data-testid={`reel-meta-badges-${idx}`}
                      className="flex flex-wrap items-center gap-1.5 text-[10px] font-semibold"
                    >
                      {(accuracyScore ?? item.matchScore) !== undefined && (
                        <span className="rounded-md bg-[#7C3AED]/80 px-2 py-0.5 text-white ring-1 ring-[#C4B5FD]/40 backdrop-blur-xs">
                          {t.reelsAccuracyBadge} {accuracyScore ?? item.matchScore}%
                        </span>
                      )}
                      <span
                        data-testid={`reel-provider-badge-${idx}`}
                        className="rounded-full bg-black/45 px-2 py-0.5 text-[10px] font-medium text-white/85 ring-1 ring-white/15 backdrop-blur-xs"
                      >
                        {providerLabel}
                      </span>
                    </div>
                    <ExpandableReelCaption
                      index={idx}
                      title={video.title}
                      dir={contentDir}
                      moreLabel={t.reelsMore}
                      lessLabel={t.reelsLess}
                    />
                    {conceptHashtag && (
                      <p dir={contentDir} className="truncate text-[10px] font-medium text-[#F9A8D4] drop-shadow">
                        {conceptHashtag} #EduScroll
                      </p>
                    )}
                  </div>
                </div>

                {/* Sleek Gradient Progress Track */}
                <div className="pointer-events-none absolute inset-x-0 bottom-0 z-20 h-[2.5px] bg-white/15">
                  <div
                    className="h-full bg-brand-gradient transition-all duration-300"
                    style={{ width: `${((idx + 1) / Math.max(1, items.length)) * 100}%` }}
                  />
                </div>
              </section>
            );
          })}

          {(hasMore || loadingMore) && (
            <section
              data-testid="reels-load-more-slide"
              className="reels-snap-item flex h-full w-full shrink-0 flex-col items-center justify-center gap-4 bg-[#0D0D12] px-6 text-center text-white"
            >
              {loadingMore ? (
                <>
                  <Loader2 className="h-8 w-8 animate-spin text-[#EC4899]" aria-hidden="true" />
                  <p className="text-sm font-medium text-white">{t.reelsPullingMore}</p>
                </>
              ) : (
                <>
                  {lastBatchAdded !== null && lastBatchAdded > 0 && (
                    <p className="text-xs font-medium text-[#C4B5FD]">
                      +{lastBatchAdded} {t.studyNewClipsAdded}
                    </p>
                  )}
                  <button
                    type="button"
                    data-testid="reels-manual-load-more"
                    onClick={() => void onLoadMore?.()}
                    className="inline-flex min-h-[46px] items-center gap-2 rounded-full bg-brand-gradient px-6 py-2.5 text-sm font-semibold text-white shadow-sm hover:opacity-95"
                  >
                    <RefreshCw className="h-4 w-4" aria-hidden="true" />
                    <span>{t.studyLoadMoreBtn}</span>
                  </button>
                </>
              )}
            </section>
          )}
        </div>
      </div>

      {/* Desktop External Up/Down Reel Switcher Arrows */}
      {showDesktopNavArrows && items.length > 1 && (
        <div className="hidden md:flex md:flex-col md:items-center md:gap-2.5">
          <button
            type="button"
            disabled={!hasPrev}
            onClick={() => scrollToIndex(activeIndex - 1)}
            aria-label={t.shortVideoPrev}
            data-testid="reels-desktop-prev"
            className="flex h-11 w-11 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-sm transition-colors hover:border-[var(--accent-primary)] hover:text-[var(--accent-primary)] disabled:opacity-30"
          >
            <ChevronUp className="h-5 w-5" aria-hidden="true" />
          </button>

          <span className="font-mono text-[11px] font-medium text-[var(--text-secondary)] tabular-nums">
            {activeIndex + 1}/{items.length}
          </span>

          <button
            type="button"
            disabled={!hasNext}
            onClick={() => scrollToIndex(activeIndex + 1)}
            aria-label={t.shortVideoNext}
            data-testid="reels-desktop-next"
            className="flex h-11 w-11 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-sm transition-colors hover:border-[var(--accent-primary)] hover:text-[var(--accent-primary)] disabled:opacity-30"
          >
            <ChevronDown className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Study Notes & Comments Bottom Sheet */}
      <BottomSheetModal
        open={commentVideo !== null}
        title={t.homeCommentsTitle}
        closeLabel={t.shortVideoClose}
        onClose={() => setCommentVideo(null)}
      >
        {commentVideo && (
          <div className="space-y-4">
            <p className="text-xs text-[var(--text-secondary)]">{t.homeCommentsLocalNote}</p>

            <form onSubmit={handleSubmitComment} className="flex gap-2">
              <input
                type="text"
                value={commentDraft}
                onChange={(e) => setCommentDraft(e.target.value)}
                placeholder={t.homeCommentPlaceholder}
                className="min-h-[44px] flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-muted)] px-3.5 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-primary)] focus:bg-[var(--bg-surface)] focus:outline-none"
              />
              <GradientButton
                type="submit"
                fullWidth={false}
                size="md"
                disabled={!commentDraft.trim()}
                className="rounded-xl px-4"
              >
                {t.homeCommentPost}
              </GradientButton>
            </form>

            {activeComments.length === 0 ? (
              <p className="py-6 text-center text-sm text-[var(--text-secondary)]">
                {t.homeCommentsEmpty}
              </p>
            ) : (
              <ul className="space-y-3">
                {activeComments.map((c) => (
                  <li
                    key={c.id}
                    className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-2.5"
                  >
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-semibold text-[var(--text-primary)]">
                        {c.authorName}
                      </span>
                      <span className="text-[11px] text-[var(--text-secondary)]">
                        {formatRelativeTime(c.createdAt, locale)}
                      </span>
                    </div>
                    <p className="mt-1 text-sm leading-relaxed text-[var(--text-primary)]">
                      {c.text}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </BottomSheetModal>
    </div>
  );
}
