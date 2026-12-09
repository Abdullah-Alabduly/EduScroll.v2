import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  Check,
  ChevronDown,
  FilePlus2,
  Info,
  ListTree,
  Loader2,
  Plus,
  RefreshCw,
  SlidersHorizontal,
  Sparkles,
  X,
} from 'lucide-react';
import libraryImg from '../assets/images/explore_library_reading_1796000361367.jpg';
import mathImg from '../assets/images/explore_math_notebook_1796000361180.jpg';
import programmingImg from '../assets/images/explore_programming_study_1796000359550.jpg';
import scienceImg from '../assets/images/explore_science_botany_1796000363740.jpg';
import { formatRelativeTime } from '../lib/activity.js';
import { type AdaptiveFeedItemDTO, api, ApiClientError } from '../lib/api.js';
import {
  progressiveDiscoveryService,
  useProgressiveFeed,
} from '../lib/progressive-discovery.js';
import {
  appendUniqueFeedItems,
  buildExcludeVideoIdsParam,
  END_OF_FILE_TOAST_DURATION_MS,
  END_OF_FILE_TOAST_MESSAGE,
  getLocalDailyDateKey,
  HOME_DAILY_INITIAL_BATCH_SIZE,
  HOME_DAILY_MORE_BATCH_SIZE,
  INTEREST_PREFETCH_BATCH_SIZE,
  loadPersistedSeenVideoIds,
  mergePersistedSeenVideoIds,
  recordPersistedSeenVideoId,
  REELS_INITIAL_BATCH_SIZE,
  seedSeenVideoIds,
  shouldPrefetchInterestBatch,
  shouldPreloadInterestsForFileEnd,
  shouldTransitionFileToInterests,
} from '../lib/reels-infinite-feed.js';
import {
  buildReelsFeedKey,
  loadReelsProgress,
  type ReelsFeedMode,
  type ReelsProgressState,
  resolveRestoredReelIndex,
  saveReelsProgress,
  updateReelsProgressState,
} from '../lib/reels-progress.js';
import type { LocalComment } from '../lib/social-local.js';
import type {
  CanonicalVideo,
  FeedbackReaction,
  Locale,
  SamplePreset,
  SessionStatus,
  StudySessionDetailDTO,
  StudySessionSummaryDTO,
} from '../shared/contracts.js';
import { formatCurriculumTag } from '../shared/deep-curriculum.js';
import { resolveEmptyFeedDiagnostic } from '../shared/discovery-diagnostics.js';
import type { Translations } from '../shared/i18n.js';
import type { AdaptiveTransitionNotification } from '../shared/recommendation/index.js';
import { resolveSubTopicDisplayState } from '../shared/sequential-curation.js';
import { EduScrollLogo } from './EduScrollLogo.js';
import { PreferencesPanel } from './PreferencesPanel.js';
import { ReelsScroller, type ShortVideoItem, type SubTopicFallbackAction } from './ReelsScroller.js';
import { SourceComposer } from './SourceComposer.js';
import { BottomSheetModal, CategoryChip, GradientButton, StoryCircle } from './ui/DesignPrimitives.js';
import { VideoCard } from './VideoCard.js';

function SlidersHeartIcon({ className = 'h-6 w-6' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d="M3.5 7.5H7.2" />
      <path d="M16.2 7.5H20.5" />
      <path d="M11.7 11.1C9.5 9.4 7.8 7.9 7.8 6.1a2.2 2.2 0 0 1 3.9-1.4 2.2 2.2 0 0 1 3.9 1.4c0 1.8-1.7 3.3-3.9 5Z" />
      <path d="M3.5 16.5H12.2" />
      <path d="M17.2 16.5H20.5" />
      <circle cx="14.7" cy="16.5" r="2.5" />
    </svg>
  );
}

interface HomeFeedViewProps {
  userId: string;
  viewMode: 'reels' | 'home';
  sessions: StudySessionSummaryDTO[];
  samples: SamplePreset[];
  selectedSessionId: string | null;
  locale: Locale;
  t: Translations;
  activityBadgeCount?: number;
  followedChannels?: string[];
  isChannelFollowed?: (channelTitle: string) => boolean;
  onToggleFollow?: (channelTitle: string) => void;
  getComments?: (videoId: string) => LocalComment[];
  onAddComment?: (videoId: string, text: string) => void;
  onSelectSessionId: (sessionId: string) => void;
  onOpenStudyBrief?: (sessionId: string) => void;
  onOpenReels?: () => void;
  onOpenActivity: () => void;
  onGoToAddSource: () => void;
  onLaunchSample: (presetId: string) => Promise<void>;
  onOpenShortPlayer: (items: ShortVideoItem[], initialIndex: number) => void;
  onToggleLocale: () => void;
  onOpenSettings: () => void;
  onOpenPreferences?: () => void;
  onRecommendationsLoaded: (session: StudySessionDetailDTO) => void;
  onSavedChanged: () => void;
  onSessionCreated?: (sessionId: string) => void;
}

const PROCESSING_STATUSES = new Set<SessionStatus>([
  'QUEUED',
  'EXTRACTING',
  'ANALYZING',
  'DISCOVERING',
  'RANKING',
]);

interface StoryCategory {
  id: string;
  labelEn: string;
  labelAr: string;
  image: string;
  sampleMatch: string;
}

const STORY_CATEGORIES: StoryCategory[] = [
  { id: 'programming', labelEn: 'Programming', labelAr: 'البرمجة', image: programmingImg, sampleMatch: 'algorithm' },
  { id: 'ai', labelEn: 'AI', labelAr: 'الذكاء', image: libraryImg, sampleMatch: 'neural' },
  { id: 'science', labelEn: 'Science', labelAr: 'العلوم', image: scienceImg, sampleMatch: 'photosynthesis' },
  { id: 'math', labelEn: 'Math', labelAr: 'الرياضيات', image: mathImg, sampleMatch: 'calculus' },
  { id: 'tech', labelEn: 'Tech', labelAr: 'التقنية', image: programmingImg, sampleMatch: 'web' },
];

interface CachedHomeFeedSnapshot {
  detail: StudySessionDetailDTO | null;
  feedMode: ReelsFeedMode;
  selectedConcept: string | null;
  loadMorePage: number;
  hasMore: boolean;
  interestItems: AdaptiveFeedItemDTO[];
  interestPage: number;
  interestHasMore: boolean;
  homeInterestItems: AdaptiveFeedItemDTO[];
  homeInterestPage: number;
  homeInterestHasMore: boolean;
  homeDailyDateKey: string;
}

const homeFeedCacheByUser = new Map<string, CachedHomeFeedSnapshot>();

export function clearHomeFeedCache(userId?: string): void {
  if (userId) {
    homeFeedCacheByUser.delete(userId);
  } else {
    homeFeedCacheByUser.clear();
  }
}

export function HomeFeedView({
  userId,
  viewMode,
  sessions,
  samples,
  selectedSessionId,
  locale,
  t,
  activityBadgeCount = 0,
  followedChannels = [],
  isChannelFollowed,
  onToggleFollow,
  getComments,
  onAddComment,
  onSelectSessionId,
  onOpenActivity,
  onGoToAddSource,
  onLaunchSample,
  onOpenShortPlayer,
  onOpenPreferences,
  onRecommendationsLoaded,
  onSavedChanged,
  onSessionCreated,
}: HomeFeedViewProps) {
  const initialCache = homeFeedCacheByUser.get(userId);
  const todayDateKey = getLocalDailyDateKey();
  const cacheMatchesToday = initialCache?.homeDailyDateKey === todayDateKey;
  const [reelsProgress, setReelsProgress] = useState<ReelsProgressState>(() =>
    loadReelsProgress(userId),
  );
  const [detail, setDetail] = useState<StudySessionDetailDTO | null>(
    () => initialCache?.detail ?? null,
  );
  const [feedMode, setFeedMode] = useState<ReelsFeedMode>(() => {
    if (sessions.length === 0) return 'INTEREST_MODE';
    if (initialCache?.feedMode) return initialCache.feedMode;
    const savedMode = loadReelsProgress(userId).lastFeedMode;
    return savedMode ?? 'DOCUMENT_MODE';
  });
  const [interestItems, setInterestItems] = useState<AdaptiveFeedItemDTO[]>(
    () => initialCache?.interestItems ?? [],
  );
  const [interestLoading, setInterestLoading] = useState(false);
  const [interestHasMore, setInterestHasMore] = useState(
    () => initialCache?.interestHasMore ?? false,
  );
  const [interestPage, setInterestPage] = useState(() => initialCache?.interestPage ?? 1);

  // Separate Daily Dynamic Interest feed for the Home screen (rotates each calendar day)
  const [homeInterestItems, setHomeInterestItems] = useState<AdaptiveFeedItemDTO[]>(
    () => (cacheMatchesToday ? initialCache?.homeInterestItems ?? [] : []),
  );
  const [homeInterestLoading, setHomeInterestLoading] = useState(false);
  const [homeInterestHasMore, setHomeInterestHasMore] = useState(
    () => (cacheMatchesToday ? initialCache?.homeInterestHasMore ?? false : false),
  );
  const [homeInterestPage, setHomeInterestPage] = useState(
    () => (cacheMatchesToday ? initialCache?.homeInterestPage ?? 1 : 1),
  );
  const [homeDailyDateKey, setHomeDailyDateKey] = useState<string>(todayDateKey);

  const [fallbackBanner, setFallbackBanner] = useState<AdaptiveTransitionNotification | null>(null);
  const [hiddenVideoIds, setHiddenVideoIds] = useState<Set<string>>(() => new Set());
  const [liveViewerStates, setLiveViewerStates] = useState<
    Record<string, StudySessionDetailDTO['recommendations'][number]['viewerState']>
  >({});

  const [selectedConcept, setSelectedConcept] = useState<string | null>(
    () => initialCache?.selectedConcept ?? null,
  );
  const [activeStoryId, setActiveStoryId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [launchingSampleId, setLaunchingSampleId] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(() => initialCache?.hasMore ?? false);
  const [loadMorePage, setLoadMorePage] = useState(() => initialCache?.loadMorePage ?? 1);
  const [lastBatchAdded, setLastBatchAdded] = useState<number | null>(null);
  const [sourceDrawerOpen, setSourceDrawerOpen] = useState(false);
  const [addContentSheetOpen, setAddContentSheetOpen] = useState(false);
  const [interestsSheetOpen, setInterestsSheetOpen] = useState(false);
  const [homeSourceMenuOpen, setHomeSourceMenuOpen] = useState(false);
  const [pageOutlineOpen, setPageOutlineOpen] = useState(false);
  const [jumpToIndexRequest, setJumpToIndexRequest] = useState<{
    index: number;
    nonce: number;
  } | null>(null);
  const [commentVideo, setCommentVideo] = useState<CanonicalVideo | null>(null);
  const [commentDraft, setCommentDraft] = useState('');
  const [endOfFileToastVisible, setEndOfFileToastVisible] = useState(false);

  const progressiveFeed = useProgressiveFeed();
  const loadMoreInFlightRef = useRef(false);
  const isFetchingMoreInterestsRef = useRef(false);
  const isFetchingHomeInterestsRef = useRef(false);
  const persistedSeenIdsRef = useRef<Set<string>>(new Set(loadPersistedSeenVideoIds(userId)));
  const serverSyncedSeenIdsRef = useRef<Set<string>>(new Set());
  const seenInterestVideoIdsRef = useRef<Set<string>>(
    seedSeenVideoIds(initialCache?.interestItems ?? [], persistedSeenIdsRef.current),
  );
  const interestItemsRef = useRef<AdaptiveFeedItemDTO[]>(initialCache?.interestItems ?? []);
  const interestPageRef = useRef<number>(initialCache?.interestPage ?? 1);
  const homeInterestItemsRef = useRef<AdaptiveFeedItemDTO[]>(
    cacheMatchesToday ? initialCache?.homeInterestItems ?? [] : [],
  );
  const homeInterestPageRef = useRef<number>(
    cacheMatchesToday ? initialCache?.homeInterestPage ?? 1 : 1,
  );
  const followedChannelsRef = useRef<string[]>(followedChannels);
  const interestRetryCooldownUntilRef = useRef<number>(0);
  const endOfFileToastTimerRef = useRef<number | null>(null);
  const activeReelsIndexRef = useRef<number>(0);
  const prevReelsActiveVideoRef = useRef<CanonicalVideo | null>(null);
  const homeEndSentinelRef = useRef<HTMLDivElement | null>(null);
  const homeSourceMenuRef = useRef<HTMLDivElement | null>(null);
  const prevSessionCountRef = useRef(sessions.length);
  const syncedCompletedJobIdRef = useRef<string | null>(null);

  useEffect(() => {
    followedChannelsRef.current = followedChannels;
  }, [followedChannels]);

  // Hydrate cross-session seen history from backend SQLite and merge with localStorage
  useEffect(() => {
    let cancelled = false;
    const localIds = loadPersistedSeenVideoIds(userId);
    for (const id of localIds) {
      persistedSeenIdsRef.current.add(id);
    }
    api
      .getSeenVideos(500)
      .then((res) => {
        if (cancelled) return;
        const merged = mergePersistedSeenVideoIds(userId, res.seenVideoIds);
        persistedSeenIdsRef.current = new Set(merged);
        for (const id of merged) {
          seenInterestVideoIdsRef.current.add(id);
        }
      })
      .catch(() => {
        // Local storage history still active offline/on error
      });
    return () => {
      cancelled = true;
    };
  }, [userId]);

  const markVideoSeenPersistent = useCallback(
    (video: CanonicalVideo | null | undefined, surface: 'reels' | 'home') => {
      if (!video?.externalVideoId) return;
      const extId = video.externalVideoId;
      persistedSeenIdsRef.current.add(extId);
      seenInterestVideoIdsRef.current.add(extId);
      recordPersistedSeenVideoId(userId, extId);

      if (!serverSyncedSeenIdsRef.current.has(extId)) {
        serverSyncedSeenIdsRef.current.add(extId);
        api
          .markVideosSeen([{ videoId: video.id, externalVideoId: extId, surface }])
          .catch(() => {
            serverSyncedSeenIdsRef.current.delete(extId);
          });
      }
    },
    [userId],
  );

  useEffect(() => {
    interestItemsRef.current = interestItems;
    seenInterestVideoIdsRef.current = seedSeenVideoIds(
      interestItems,
      seenInterestVideoIdsRef.current,
    );
  }, [interestItems]);

  useEffect(() => {
    interestPageRef.current = interestPage;
  }, [interestPage]);

  useEffect(() => {
    homeInterestItemsRef.current = homeInterestItems;
  }, [homeInterestItems]);

  useEffect(() => {
    homeInterestPageRef.current = homeInterestPage;
  }, [homeInterestPage]);

  useEffect(() => {
    return () => {
      if (endOfFileToastTimerRef.current !== null) {
        window.clearTimeout(endOfFileToastTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (feedMode !== 'DOCUMENT_MODE' || sessions.length === 0) {
      setHomeSourceMenuOpen(false);
    }
  }, [feedMode, sessions.length]);

  useEffect(() => {
    if (!homeSourceMenuOpen) return;
    const handlePointerDown = (event: MouseEvent | TouchEvent) => {
      if (
        homeSourceMenuRef.current &&
        !homeSourceMenuRef.current.contains(event.target as Node)
      ) {
        setHomeSourceMenuOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setHomeSourceMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('touchstart', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('touchstart', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [homeSourceMenuOpen]);

  // Sync mode when sessions appear or disappear, or when a progressive stream starts
  useEffect(() => {
    if (
      progressiveFeed.sessionId &&
      (progressiveFeed.status === 'extracting_context' || progressiveFeed.status === 'streaming')
    ) {
      setFeedMode('DOCUMENT_MODE');
      return;
    }
    if (sessions.length === 0) {
      setFeedMode('INTEREST_MODE');
    } else if (prevSessionCountRef.current === 0 && sessions.length > 0) {
      setFeedMode('DOCUMENT_MODE');
    }
    prevSessionCountRef.current = sessions.length;
  }, [progressiveFeed.sessionId, progressiveFeed.status, sessions.length]);

  // Keep per-user in-memory feed snapshot updated so leaving Reels to other tabs restores instantaneously
  useEffect(() => {
    homeFeedCacheByUser.set(userId, {
      detail,
      feedMode,
      selectedConcept,
      loadMorePage,
      hasMore,
      interestItems,
      interestPage,
      interestHasMore,
      homeInterestItems,
      homeInterestPage,
      homeInterestHasMore,
      homeDailyDateKey,
    });
  }, [
    userId,
    detail,
    feedMode,
    selectedConcept,
    loadMorePage,
    hasMore,
    interestItems,
    interestPage,
    interestHasMore,
    homeInterestItems,
    homeInterestPage,
    homeInterestHasMore,
    homeDailyDateKey,
  ]);

  const activeSessionSummary = useMemo(() => {
    if (sessions.length === 0) return null;
    if (selectedSessionId) {
      const found = sessions.find((s) => s.id === selectedSessionId);
      if (found) return found;
    }
    return sessions.find((s) => s.status === 'READY') ?? sessions[0];
  }, [selectedSessionId, sessions]);

  const activeSessionId = activeSessionSummary?.id ?? null;

  const loadDetail = useCallback(
    async (sid: string, concept?: string | null, opts?: { silent?: boolean }) => {
      const silent = Boolean(opts?.silent);
      if (!silent) {
        setLoading(true);
        setError(null);
      }
      try {
        const res = await api.getSessionDetail(sid, concept ?? undefined);
        setDetail(res.session);
        if (!silent) {
          setLoadMorePage(1);
          setLastBatchAdded(null);
        }
        const canExpand =
          res.session.status === 'READY' &&
          res.session.quotaStatus.mode !== 'PROVIDER_UNCONFIGURED' &&
          res.session.quotaStatus.mode !== 'CACHE_ONLY';
        setHasMore(canExpand);
      } catch (err) {
        if (!silent) {
          setError(err instanceof ApiClientError ? err.message : 'Unable to load learning feed.');
        }
      } finally {
        if (!silent) {
          setLoading(false);
        }
      }
    },
    [],
  );

  useEffect(() => {
    if (detail) {
      onRecommendationsLoaded(detail);
    }
  }, [detail, onRecommendationsLoaded]);

  useEffect(() => {
    if (!activeSessionId) {
      setDetail(null);
      setHasMore(false);
      return;
    }
    const cached = homeFeedCacheByUser.get(userId);
    if (cached?.detail && cached.detail.id === activeSessionId && cached.detail.status === 'READY') {
      // Reuse already-loaded session detail immediately (preserves loaded batches & avoids Reels jump)
      return;
    }
    setSelectedConcept(null);
    loadMoreInFlightRef.current = false;
    void loadDetail(activeSessionId, null);
  }, [activeSessionId, loadDetail, userId]);

  const isProgressiveSessionActive = Boolean(
    viewMode === 'reels' &&
      feedMode === 'DOCUMENT_MODE' &&
      !selectedConcept &&
      progressiveFeed.sessionId &&
      progressiveFeed.status !== 'idle' &&
      (progressiveFeed.sessionId === selectedSessionId ||
        progressiveFeed.sessionId === activeSessionId ||
        !activeSessionId),
  );

  // Silently sync completed progressive session detail once without interrupting Reels scroll
  useEffect(() => {
    if (
      progressiveFeed.status === 'completed' &&
      progressiveFeed.sessionId &&
      progressiveFeed.jobId &&
      syncedCompletedJobIdRef.current !== progressiveFeed.jobId
    ) {
      syncedCompletedJobIdRef.current = progressiveFeed.jobId;
      void loadDetail(progressiveFeed.sessionId, null, { silent: true });
    }
  }, [loadDetail, progressiveFeed.jobId, progressiveFeed.sessionId, progressiveFeed.status]);

  useEffect(() => {
    if (!detail || !PROCESSING_STATUSES.has(detail.status)) return;
    // Do not poll legacy status while the SSE progressive stream owns this session
    if (
      progressiveFeed.sessionId === detail.id &&
      (progressiveFeed.status === 'extracting_context' || progressiveFeed.status === 'streaming')
    ) {
      return;
    }
    const timer = window.setInterval(async () => {
      try {
        const st = await api.getSessionStatus(detail.id);
        const changed = st.status !== detail.status || st.updatedAt !== detail.updatedAt;
        if (changed) {
          // Use silent refresh so active ReelsScroller does not unmount/reset scroll position during progressive updates
          await loadDetail(detail.id, selectedConcept, {
            silent: Boolean(detail.sequentialPlan && detail.sequentialPlan.items.length > 0),
          });
        }
      } catch {
        // Keep polling gently
      }
    }, 1800);
    return () => window.clearInterval(timer);
  }, [detail, loadDetail, progressiveFeed.sessionId, progressiveFeed.status, selectedConcept]);

  const dismissEndOfFileToast = useCallback(() => {
    if (endOfFileToastTimerRef.current !== null) {
      window.clearTimeout(endOfFileToastTimerRef.current);
      endOfFileToastTimerRef.current = null;
    }
    setEndOfFileToastVisible(false);
  }, []);

  const showEndOfFileToast = useCallback(() => {
    if (endOfFileToastTimerRef.current !== null) {
      window.clearTimeout(endOfFileToastTimerRef.current);
    }
    setEndOfFileToastVisible(true);
    endOfFileToastTimerRef.current = window.setTimeout(() => {
      endOfFileToastTimerRef.current = null;
      setEndOfFileToastVisible(false);
    }, END_OF_FILE_TOAST_DURATION_MS);
  }, []);

  // Reels Interest Mode: Initial Load fetches ONLY the first 5 fresh unseen videos
  const loadInterestFeed = useCallback(async () => {
    if (isFetchingMoreInterestsRef.current) return;
    isFetchingMoreInterestsRef.current = true;
    setInterestLoading(true);
    setError(null);
    try {
      const seenVideoIds = Array.from(persistedSeenIdsRef.current).slice(-200);
      const res = await api.getInterestFeed({
        page: 1,
        limit: REELS_INITIAL_BATCH_SIZE,
        surface: 'reels',
        dailySeed: getLocalDailyDateKey(),
        seenVideoIds,
        followedChannels: followedChannelsRef.current,
      });
      const merged = appendUniqueFeedItems(
        [],
        res.items,
        new Set<string>(),
        REELS_INITIAL_BATCH_SIZE,
      );
      seenInterestVideoIdsRef.current = new Set([
        ...persistedSeenIdsRef.current,
        ...merged.nextSeenIds,
      ]);
      const nextList = merged.nextItems as AdaptiveFeedItemDTO[];
      interestItemsRef.current = nextList;
      setInterestItems(nextList);
      setInterestHasMore(true);
      const nextPage = Math.max(2, res.nextPage || 2);
      interestPageRef.current = nextPage;
      setInterestPage(nextPage);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to load interest feed.');
    } finally {
      isFetchingMoreInterestsRef.current = false;
      setInterestLoading(false);
    }
  }, []);

  // File-mode end pre-warm (isolated buffer, loads 5 initial interest videos silently)
  const preloadInterestFeedSilently = useCallback(async () => {
    if (interestItemsRef.current.length > 0 || isFetchingMoreInterestsRef.current) return;
    isFetchingMoreInterestsRef.current = true;
    try {
      const seenVideoIds = Array.from(persistedSeenIdsRef.current).slice(-200);
      const res = await api.getInterestFeed({
        page: 1,
        limit: REELS_INITIAL_BATCH_SIZE,
        surface: 'reels',
        dailySeed: getLocalDailyDateKey(),
        seenVideoIds,
        followedChannels: followedChannelsRef.current,
      });
      if (res.items.length > 0) {
        const merged = appendUniqueFeedItems(
          interestItemsRef.current,
          res.items,
          seenInterestVideoIdsRef.current,
          REELS_INITIAL_BATCH_SIZE,
        );
        seenInterestVideoIdsRef.current = merged.nextSeenIds;
        const nextList = merged.nextItems as AdaptiveFeedItemDTO[];
        interestItemsRef.current = nextList;
        setInterestItems(nextList);
        setInterestHasMore(true);
        const nextPage = Math.max(2, res.nextPage || 2);
        interestPageRef.current = nextPage;
        setInterestPage(nextPage);
      }
    } catch {
      // Fail silently; will retry seamlessly when needed
    } finally {
      isFetchingMoreInterestsRef.current = false;
    }
  }, []);

  // Reels Interest Mode Background Prefetch: fetches 3 (2-3) fresh videos & appends seamlessly
  const prefetchNextInterestBatch = useCallback(async () => {
    if (isFetchingMoreInterestsRef.current) return;
    isFetchingMoreInterestsRef.current = true;
    try {
      const pageToFetch = Math.max(2, interestPageRef.current);
      const excludeVideoIds = buildExcludeVideoIdsParam(
        interestItemsRef.current,
        seenInterestVideoIdsRef.current,
        150,
      );
      const seenVideoIds = Array.from(persistedSeenIdsRef.current).slice(-200);
      const res = await api.getInterestFeed({
        page: pageToFetch,
        limit: INTEREST_PREFETCH_BATCH_SIZE,
        surface: 'reels',
        dailySeed: getLocalDailyDateKey(),
        excludeVideoIds,
        seenVideoIds,
        followedChannels: followedChannelsRef.current,
      });

      const nextPage = Math.max(pageToFetch + 1, res.nextPage || pageToFetch + 1);
      interestPageRef.current = nextPage;
      setInterestPage(nextPage);
      setInterestHasMore(true);

      if (res.items.length > 0) {
        const merged = appendUniqueFeedItems(
          interestItemsRef.current,
          res.items,
          seenInterestVideoIdsRef.current,
          INTEREST_PREFETCH_BATCH_SIZE,
        );
        seenInterestVideoIdsRef.current = merged.nextSeenIds;
        if (merged.addedCount > 0) {
          interestRetryCooldownUntilRef.current = 0;
          const nextList = merged.nextItems as AdaptiveFeedItemDTO[];
          interestItemsRef.current = nextList;
          setInterestItems(nextList);
        } else {
          interestRetryCooldownUntilRef.current = Date.now() + 2500;
        }
      } else {
        interestRetryCooldownUntilRef.current = Date.now() + 2500;
      }
    } catch {
      // Fail silently without crashing the feed or disabling retries on next swipe
      interestRetryCooldownUntilRef.current = 0;
    } finally {
      isFetchingMoreInterestsRef.current = false;
    }
  }, []);

  // Home Screen Daily Dynamic Personalized Feed (rotates every day + prioritizes recent unseen videos)
  const loadHomeDailyInterestFeed = useCallback(async () => {
    if (isFetchingHomeInterestsRef.current) return;
    isFetchingHomeInterestsRef.current = true;
    setHomeInterestLoading(true);
    setError(null);
    try {
      const currentDayKey = getLocalDailyDateKey();
      const seenVideoIds = Array.from(persistedSeenIdsRef.current).slice(-200);
      const res = await api.getInterestFeed({
        page: 1,
        limit: HOME_DAILY_INITIAL_BATCH_SIZE,
        surface: 'home',
        dailySeed: currentDayKey,
        seenVideoIds,
        followedChannels: followedChannelsRef.current,
      });
      const merged = appendUniqueFeedItems([], res.items, new Set<string>());
      const nextList = merged.nextItems as AdaptiveFeedItemDTO[];
      homeInterestItemsRef.current = nextList;
      setHomeInterestItems(nextList);
      setHomeDailyDateKey(currentDayKey);
      setHomeInterestHasMore(res.hasMore);
      const nextPage = Math.max(2, res.nextPage || 2);
      homeInterestPageRef.current = nextPage;
      setHomeInterestPage(nextPage);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to load daily home feed.');
    } finally {
      isFetchingHomeInterestsRef.current = false;
      setHomeInterestLoading(false);
    }
  }, []);

  const loadMoreHomeDailyInterestFeed = useCallback(async () => {
    if (isFetchingHomeInterestsRef.current) return;
    isFetchingHomeInterestsRef.current = true;
    try {
      const currentDayKey = getLocalDailyDateKey();
      const pageToFetch = Math.max(2, homeInterestPageRef.current);
      const excludeVideoIds = buildExcludeVideoIdsParam(
        homeInterestItemsRef.current,
        persistedSeenIdsRef.current,
        150,
      );
      const seenVideoIds = Array.from(persistedSeenIdsRef.current).slice(-200);
      const res = await api.getInterestFeed({
        page: pageToFetch,
        limit: HOME_DAILY_MORE_BATCH_SIZE,
        surface: 'home',
        dailySeed: currentDayKey,
        excludeVideoIds,
        seenVideoIds,
        followedChannels: followedChannelsRef.current,
      });
      const nextPage = Math.max(pageToFetch + 1, res.nextPage || pageToFetch + 1);
      homeInterestPageRef.current = nextPage;
      setHomeInterestPage(nextPage);
      setHomeInterestHasMore(res.hasMore);
      if (res.items.length > 0) {
        const merged = appendUniqueFeedItems(
          homeInterestItemsRef.current,
          res.items,
          new Set(homeInterestItemsRef.current.map((i) => i.video.externalVideoId)),
          HOME_DAILY_MORE_BATCH_SIZE,
        );
        if (merged.addedCount > 0) {
          setLastBatchAdded(merged.addedCount);
          const nextList = merged.nextItems as AdaptiveFeedItemDTO[];
          homeInterestItemsRef.current = nextList;
          setHomeInterestItems(nextList);
        }
      }
    } catch {
      // Non-fatal on pagination
    } finally {
      isFetchingHomeInterestsRef.current = false;
    }
  }, []);

  useEffect(() => {
    if (feedMode !== 'INTEREST_MODE') return;
    if (viewMode === 'reels') {
      if (interestItems.length === 0) {
        void loadInterestFeed();
      }
      return;
    }
    // Home screen: load fresh daily feed if empty OR if the calendar day rolled over
    const currentDayKey = getLocalDailyDateKey();
    if (homeInterestItems.length === 0 || homeDailyDateKey !== currentDayKey) {
      void loadHomeDailyInterestFeed();
    }
  }, [
    feedMode,
    homeDailyDateKey,
    homeInterestItems.length,
    interestItems.length,
    loadHomeDailyInterestFeed,
    loadInterestFeed,
    viewMode,
  ]);

  const handleSwitchMode = useCallback(
    async (target: 'DOCUMENT_MODE' | 'INTEREST_MODE', docSessionId?: string) => {
      if (target === 'DOCUMENT_MODE' && !activeSessionId && !docSessionId) return;
      setFeedMode(target);
      if (target === 'DOCUMENT_MODE') {
        setFallbackBanner(null);
        dismissEndOfFileToast();
      }
      api
        .switchFeedMode({
          mode: target,
          documentSessionId: docSessionId ?? activeSessionId ?? undefined,
        })
        .catch(() => {});
    },
    [activeSessionId, dismissEndOfFileToast],
  );

  const handleEndOfFileTransition = useCallback(() => {
    setFeedMode('INTEREST_MODE');
    showEndOfFileToast();
    api
      .switchFeedMode({
        mode: 'INTEREST_MODE',
        documentSessionId: activeSessionId ?? undefined,
      })
      .catch(() => {});

    if (interestItemsRef.current.length === 0) {
      void loadInterestFeed();
    } else if (interestItemsRef.current.length <= 2) {
      void prefetchNextInterestBatch();
    }
  }, [activeSessionId, loadInterestFeed, prefetchNextInterestBatch, showEndOfFileToast]);

  const handleLoadMore = useCallback(async () => {
    if (loadMoreInFlightRef.current) return;

    if (feedMode === 'INTEREST_MODE') {
      if (viewMode === 'home') {
        if (isFetchingHomeInterestsRef.current) return;
        loadMoreInFlightRef.current = true;
        setLoadingMore(true);
        try {
          await loadMoreHomeDailyInterestFeed();
        } finally {
          loadMoreInFlightRef.current = false;
          setLoadingMore(false);
        }
        return;
      }
      if (isFetchingMoreInterestsRef.current) return;
      loadMoreInFlightRef.current = true;
      setLoadingMore(true);
      try {
        await prefetchNextInterestBatch();
      } finally {
        loadMoreInFlightRef.current = false;
        setLoadingMore(false);
      }
      return;
    }

    if (!hasMore || !detail) return;
    if (PROCESSING_STATUSES.has(detail.status) || detail.status === 'FAILED') return;

    loadMoreInFlightRef.current = true;
    setLoadingMore(true);
    try {
      const existingExternalVideoIds = detail.recommendations.map((r) => r.video.externalVideoId);
      const res = await api.loadNextAdaptiveBatch({
        sessionId: detail.id,
        page: loadMorePage,
        concept: selectedConcept ?? undefined,
        existingExternalVideoIds,
      });

      setHasMore(res.hasMore);
      setLoadMorePage(res.nextPage);

      if (res.transitioned && res.mode === 'INTEREST_MODE') {
        if (res.notification) {
          setFallbackBanner(res.notification);
        }
        setFeedMode('INTEREST_MODE');
        if (res.added.length > 0) {
          setLastBatchAdded(res.added.length);
          setInterestItems((prev) => {
            const seen = new Set(prev.map((item) => item.video.id));
            return [...prev, ...res.added.filter((item) => !seen.has(item.video.id))];
          });
        }
      } else if (res.added.length > 0) {
        setLastBatchAdded(res.added.length);
        setDetail((prev) => {
          if (!prev) return prev;
          const existingIds = new Set(prev.recommendations.map((r) => r.video.id));
          const uniqueNew = res.added.filter((r) => !existingIds.has(r.video.id));
          return {
            ...prev,
            recommendationCount: prev.recommendationCount + uniqueNew.length,
            recommendations: [...prev.recommendations, ...uniqueNew],
          };
        });
      }
    } catch {
      setHasMore(false);
    } finally {
      loadMoreInFlightRef.current = false;
      setLoadingMore(false);
    }
  }, [
    detail,
    feedMode,
    hasMore,
    loadMoreHomeDailyInterestFeed,
    loadMorePage,
    prefetchNextInterestBatch,
    selectedConcept,
    viewMode,
  ]);

  useEffect(() => {
    if (viewMode !== 'home') return;
    const sentinel = homeEndSentinelRef.current;
    const effectiveHasMore = feedMode === 'INTEREST_MODE' ? homeInterestHasMore : hasMore;
    if (!sentinel || !effectiveHasMore || loadingMore) return;
    if (feedMode === 'DOCUMENT_MODE') {
      if (!detail || PROCESSING_STATUSES.has(detail.status) || detail.status === 'FAILED') return;
      if (detail.recommendations.length === 0) return;
    } else if (homeInterestItems.length === 0) {
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          void handleLoadMore();
        }
      },
      { rootMargin: '280px 0px', threshold: 0.05 },
    );

    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [
    detail,
    feedMode,
    handleLoadMore,
    hasMore,
    homeInterestHasMore,
    homeInterestItems.length,
    loadingMore,
    viewMode,
  ]);

  async function handleSelectConcept(concept: string | null) {
    if (!activeSessionId) return;
    setSelectedConcept(concept);
    setActiveStoryId(null);
    await loadDetail(activeSessionId, concept);
  }

  async function handleStoryCategoryTap(story: StoryCategory) {
    setActiveStoryId(story.id);
    // Try matching an existing session first so we don't unnecessarily hit Gemini quota
    const existing = sessions.find((s) =>
      `${s.topic ?? ''} ${s.sourceTitle}`.toLowerCase().includes(story.sampleMatch),
    );
    if (existing) {
      onSelectSessionId(existing.id);
      return;
    }
    // Otherwise launch the closest curated sample preset
    const matchedSample =
      samples.find((p) =>
        `${p.id} ${p.title} ${p.subtitle} ${p.subjectArea}`.toLowerCase().includes(story.sampleMatch),
      ) ?? samples[0];
    if (matchedSample) {
      await handleQuickSample(matchedSample.id);
    }
  }

  const handleFeedback = useCallback(
    async (
      videoId: string,
      payload: { reaction?: FeedbackReaction; isCompleted?: boolean; event?: 'WATCH' | 'SKIP' },
    ) => {
      const res = await api.updateVideoFeedback(videoId, payload);
      if (res?.viewerState) {
        setLiveViewerStates((prev) => ({
          ...prev,
          [videoId]: res.viewerState,
        }));
        setDetail((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            recommendations: prev.recommendations.map((rec) =>
              rec.video.id === videoId ? { ...rec, viewerState: res.viewerState } : rec,
            ),
          };
        });
        setInterestItems((prev) =>
          prev.map((rec) =>
            rec.video.id === videoId ? { ...rec, viewerState: res.viewerState } : rec,
          ),
        );
        setHomeInterestItems((prev) =>
          prev.map((rec) =>
            rec.video.id === videoId ? { ...rec, viewerState: res.viewerState } : rec,
          ),
        );
      }

      if (payload.event === 'WATCH' || payload.event === 'SKIP' || payload.isCompleted) {
        const matchedVideo =
          interestItemsRef.current.find((r) => r.video.id === videoId)?.video ??
          homeInterestItemsRef.current.find((r) => r.video.id === videoId)?.video ??
          detail?.recommendations.find((r) => r.video.id === videoId)?.video;
        if (matchedVideo) {
          markVideoSeenPersistent(matchedVideo, viewMode === 'home' ? 'home' : 'reels');
        }
      }

      const eventType =
        payload.reaction === 'LIKE'
          ? 'VIDEO_LIKED'
          : payload.reaction === 'DISLIKE'
            ? 'NOT_INTERESTED'
            : payload.isCompleted
              ? 'VIDEO_COMPLETED'
              : payload.event === 'SKIP'
                ? 'VIDEO_SKIPPED'
                : payload.event === 'WATCH'
                  ? 'VIDEO_STARTED'
                  : null;
      if (eventType) {
        api
          .recordRecommendationEvent({
            videoId,
            sessionId: feedMode === 'DOCUMENT_MODE' ? detail?.id ?? null : null,
            eventType,
            metadata: { surface: viewMode === 'home' ? 'home' : 'reels' },
          })
          .catch(() => {});
      }
    },
    [detail?.id, detail?.recommendations, feedMode, markVideoSeenPersistent, viewMode],
  );

  const handleNotInterested = useCallback(
    async (videoId: string) => {
      setHiddenVideoIds((prev) => new Set(prev).add(videoId));
      try {
        await api.recordRecommendationEvent({
          videoId,
          sessionId: feedMode === 'DOCUMENT_MODE' ? detail?.id ?? null : null,
          eventType: 'NOT_INTERESTED',
        });
      } catch {
        // Optimistic hide still protects feed UX
      }
    },
    [detail?.id, feedMode],
  );

  const handleToggleSave = useCallback(
    async (videoId: string, currentlySaved: boolean) => {
      if (currentlySaved) {
        await api.unsaveVideo(videoId);
      } else {
        const interestMatch = interestItems.find((item) => item.video.id === videoId);
        await api.saveVideo(videoId, {
          originSessionId: feedMode === 'DOCUMENT_MODE' ? detail?.id ?? null : null,
          preservedSourceTitle:
            feedMode === 'DOCUMENT_MODE' && detail
              ? detail.sourceTitle
              : interestMatch?.video.channelTitle ?? 'Interest Feed',
          preservedTopicLabel:
            feedMode === 'DOCUMENT_MODE' && detail
              ? detail.analysis?.topic ?? detail.sourceTitle
              : interestMatch?.matchedConcept ?? 'Learning',
        });
        api
          .recordRecommendationEvent({
            videoId,
            sessionId: feedMode === 'DOCUMENT_MODE' ? detail?.id ?? null : null,
            eventType: 'VIDEO_SAVED',
          })
          .catch(() => {});
      }
      setLiveViewerStates((prev) => {
        const current = prev[videoId] ?? {
          isSaved: currentlySaved,
          reaction: 'NONE' as const,
          isCompleted: false,
          watchCount: 0,
          skipCount: 0,
        };
        return {
          ...prev,
          [videoId]: { ...current, isSaved: !currentlySaved },
        };
      });
      setDetail((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          recommendations: prev.recommendations.map((rec) =>
            rec.video.id === videoId
              ? { ...rec, viewerState: { ...rec.viewerState, isSaved: !currentlySaved } }
              : rec,
          ),
        };
      });
      setInterestItems((prev) =>
        prev.map((rec) =>
          rec.video.id === videoId
            ? { ...rec, viewerState: { ...rec.viewerState, isSaved: !currentlySaved } }
            : rec,
        ),
      );
      setHomeInterestItems((prev) =>
        prev.map((rec) =>
          rec.video.id === videoId
            ? { ...rec, viewerState: { ...rec.viewerState, isSaved: !currentlySaved } }
            : rec,
        ),
      );
      onSavedChanged();
    },
    [detail, feedMode, interestItems, onSavedChanged],
  );

  const handleRunFallbackSearch = useCallback(
    async (
      unitId: string,
      action: SubTopicFallbackAction,
      language?: 'ar' | 'en',
    ): Promise<{ upgraded: boolean }> => {
      if (!detail) return { upgraded: false };
      try {
        const res = await api.runSubTopicFallbackSearch(detail.id, unitId, action, language);
        setDetail((prev) =>
          prev
            ? {
                ...prev,
                sequentialPlan: res.sequentialPlan,
              }
            : prev,
        );
        return { upgraded: res.upgraded };
      } catch {
        return { upgraded: false };
      }
    },
    [detail],
  );

  async function handleQuickSample(presetId: string) {
    setLaunchingSampleId(presetId);
    try {
      await onLaunchSample(presetId);
    } finally {
      setLaunchingSampleId(null);
    }
  }

  function handleSubmitHomeComment(e: FormEvent) {
    e.preventDefault();
    if (!commentVideo || !commentDraft.trim() || !onAddComment) return;
    onAddComment(commentVideo.id, commentDraft.trim());
    setCommentDraft('');
  }

  const visibleDocRecommendations = useMemo(
    () => (detail?.recommendations ?? []).filter((r) => !hiddenVideoIds.has(r.video.id)),
    [detail?.recommendations, hiddenVideoIds],
  );

  const visibleInterestItems = useMemo(
    () => interestItems.filter((r) => !hiddenVideoIds.has(r.video.id)),
    [interestItems, hiddenVideoIds],
  );

  const visibleHomeInterestItems = useMemo(
    () => homeInterestItems.filter((r) => !hiddenVideoIds.has(r.video.id)),
    [homeInterestItems, hiddenVideoIds],
  );

  const activeFeedList =
    feedMode === 'INTEREST_MODE'
      ? viewMode === 'home'
        ? visibleHomeInterestItems
        : visibleInterestItems
      : visibleDocRecommendations;
  const activeHasMore =
    feedMode === 'INTEREST_MODE'
      ? viewMode === 'home'
        ? homeInterestHasMore
        : interestHasMore
      : hasMore;
  const activeLoading =
    feedMode === 'INTEREST_MODE'
      ? viewMode === 'home'
        ? homeInterestLoading
        : interestLoading
      : loading;

  const concepts = feedMode === 'DOCUMENT_MODE' ? detail?.analysis?.concepts ?? [] : [];
  const isProcessing =
    feedMode === 'DOCUMENT_MODE' && detail ? PROCESSING_STATUSES.has(detail.status) : false;

  const sequentialPlan = feedMode === 'DOCUMENT_MODE' ? detail?.sequentialPlan ?? null : null;
  const useSequentialReels = Boolean(
    viewMode === 'reels' &&
      feedMode === 'DOCUMENT_MODE' &&
      !selectedConcept &&
      sequentialPlan &&
      sequentialPlan.items.length > 0,
  );

  const viewerStateByVideoId = useMemo(() => {
    const map = new Map<string, StudySessionDetailDTO['recommendations'][number]['viewerState']>();
    for (const rec of detail?.recommendations ?? []) {
      map.set(rec.video.id, rec.viewerState);
    }
    for (const [vid, st] of Object.entries(liveViewerStates)) {
      map.set(vid, st);
    }
    return map;
  }, [detail?.recommendations, liveViewerStates]);

  const useProgressiveReels = Boolean(
    isProgressiveSessionActive && progressiveFeed.feedItems.length > 0,
  );

  const shortItems: ShortVideoItem[] = useMemo(() => {
    const defaultViewerState = {
      isSaved: false,
      reaction: 'NONE' as const,
      isCompleted: false,
      watchCount: 0,
      skipCount: 0,
    };

    if (useProgressiveReels) {
      return progressiveFeed.feedItems.map((item): ShortVideoItem => ({
        kind: 'VIDEO_REEL',
        unitId: item.id,
        pageNumber: item.pageNumber,
        orderIndex: item.orderInPage,
        mainConceptTitle: item.mainConceptTitle,
        curriculumTag: formatCurriculumTag({
          pageNumber: item.pageNumber,
          mainConceptTitle: item.mainConceptTitle,
          subConceptTitle: item.subConceptTitle,
          language: item.targetLanguage,
        }),
        accuracyScore: item.matchScore,
        matchScore: item.matchScore,
        activeLanguage: item.targetLanguage,
        video: item.video,
        viewerState: viewerStateByVideoId.get(item.video.id) ?? defaultViewerState,
        matchedConcept: item.subConceptTitle,
        reasonShort: item.reasonShort,
        isFallbackLanguage: Boolean(item.isFallbackLanguage),
        sessionId: progressiveFeed.sessionId,
        sourceTitle: progressiveFeed.sourceTitle || detail?.sourceTitle,
      }));
    }

    if (useSequentialReels && sequentialPlan) {
      return sequentialPlan.items
        .filter((seqItem): seqItem is Extract<typeof seqItem, { kind: 'VIDEO_REEL' }> => seqItem.kind === 'VIDEO_REEL')
        .map((seqItem): ShortVideoItem => {
          const primary = seqItem.primaryVideo;
          const langForTag =
            seqItem.activeLanguage === 'ar' || seqItem.activeLanguage === 'ru'
              ? seqItem.activeLanguage
              : locale === 'ar'
                ? 'ar'
                : 'en';
          const pageObj = sequentialPlan.pages.find((p) => p.pageNumber === seqItem.pageNumber);
          const mainTitle = pageObj?.mainTopics[0] ?? seqItem.subTopic.title;
          return {
            kind: 'VIDEO_REEL',
            unitId: seqItem.unitId,
            pageNumber: seqItem.pageNumber,
            orderIndex: seqItem.orderIndex,
            subTopic: seqItem.subTopic,
            matchedVideosByLang: seqItem.matchedVideosByLang,
            activeLanguage: seqItem.activeLanguage,
            accuracyScore: primary.accuracyScore,
            mainConceptTitle: mainTitle,
            curriculumTag: formatCurriculumTag({
              pageNumber: seqItem.pageNumber,
              mainConceptTitle: mainTitle,
              subConceptTitle: seqItem.subTopic.title,
              language: langForTag,
            }),
            video: primary.video,
            viewerState: viewerStateByVideoId.get(primary.video.id) ?? defaultViewerState,
            matchedConcept: seqItem.subTopic.title,
            reasonShort: `${t.reelsPageLabel} ${seqItem.pageNumber} • ${seqItem.subTopic.title}`,
            isFallbackLanguage: !sequentialPlan.config.targetLanguages.includes(primary.language),
            sessionId: detail?.id ?? null,
            sourceTitle: detail?.sourceTitle,
          };
        });
    }

    return activeFeedList.map((rec) => {
      const parsedPageTag =
        rec.reasonShort && /^Page\s+\d+\s+•/.test(rec.reasonShort)
          ? rec.reasonShort.replace(/\s*\(\d+%\)\s*$/, '').trim()
          : undefined;
      return {
        kind: 'VIDEO_REEL' as const,
        video: rec.video,
        viewerState: rec.viewerState,
        matchedConcept: rec.matchedConcept,
        curriculumTag: parsedPageTag,
        matchScore:
          typeof rec.relevanceScore === 'number' && rec.relevanceScore > 0
            ? Math.round(rec.relevanceScore * 100)
            : undefined,
        reasonShort: rec.reasonShort,
        isFallbackLanguage: rec.isFallbackLanguage,
        sessionId: feedMode === 'DOCUMENT_MODE' ? detail?.id ?? null : null,
        sourceTitle: feedMode === 'DOCUMENT_MODE' ? detail?.sourceTitle : t.feedModeInterests,
      };
    });
  }, [
    activeFeedList,
    detail?.id,
    detail?.sourceTitle,
    feedMode,
    locale,
    progressiveFeed.feedItems,
    progressiveFeed.sessionId,
    progressiveFeed.sourceTitle,
    sequentialPlan,
    t.feedModeInterests,
    t.reelsPageLabel,
    useProgressiveReels,
    useSequentialReels,
    viewerStateByVideoId,
  ]);

  const fallbackNotificationBanner = fallbackBanner ? (
    <div
      role="status"
      data-testid="adaptive-fallback-banner"
      className="flex items-start justify-between gap-3 rounded-2xl border border-[var(--accent-primary)]/30 bg-[var(--bg-surface)]/95 px-4 py-3 text-xs shadow-sm backdrop-blur-md"
    >
      <div className="space-y-2">
        <p className="leading-relaxed text-[var(--text-primary)]">
          {locale === 'ar' ? fallbackBanner.messageAr : fallbackBanner.messageEn}
        </p>
        {fallbackBanner.canReturnToDocument && activeSessionId && (
          <button
            type="button"
            onClick={() => void handleSwitchMode('DOCUMENT_MODE', activeSessionId)}
            className="inline-flex items-center gap-1 font-semibold text-[var(--accent-primary)] hover:underline"
          >
            <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{t.feedModeBackToDocument}</span>
          </button>
        )}
      </div>
      <button
        type="button"
        onClick={() => setFallbackBanner(null)}
        aria-label={t.feedModeDismiss}
        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--bg-muted)]"
      >
        <X className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
    </div>
  ) : null;

  // Zero-document state only when ALSO no daily Home interest clips are available yet
  if (
    sessions.length === 0 &&
    viewMode === 'home' &&
    !homeInterestLoading &&
    visibleHomeInterestItems.length === 0
  ) {
    return (
      <div className="mx-auto max-w-xl space-y-6 py-4 animate-fade-subtle">
        {/* Story Circles Strip still visible for immediate category discovery */}
        <div className="no-scrollbar flex items-center gap-3 overflow-x-auto pb-1">
          <StoryCircle
            label={t.homeCreateStory}
            isCreate
            icon={<Plus className="h-6 w-6" strokeWidth={2} aria-hidden="true" />}
            onClick={onGoToAddSource}
            testId="story-create-btn"
          />
          {STORY_CATEGORIES.map((cat) => (
            <StoryCircle
              key={cat.id}
              label={locale === 'ar' ? cat.labelAr : cat.labelEn}
              imageUrl={cat.image}
              active={activeStoryId === cat.id}
              onClick={() => void handleStoryCategoryTap(cat)}
            />
          ))}
        </div>

        <section className="rounded-3xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-6 py-9 text-center space-y-5 shadow-xs">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-[var(--bg-sage-soft)]">
            <EduScrollLogo size={34} />
          </div>
          <div className="space-y-2">
            <h1 className="text-xl font-bold tracking-tight text-[var(--text-primary)]">
              {t.feedModeInterestEmptyTitle}
            </h1>
            <p className="mx-auto max-w-md text-sm leading-relaxed text-[var(--text-secondary)]">
              {t.feedModeInterestEmptyDesc}
            </p>
          </div>
          <div className="mx-auto flex max-w-sm flex-col gap-2.5 sm:flex-row">
            {onOpenPreferences && (
              <button
                type="button"
                data-testid="empty-edit-interests-btn"
                onClick={onOpenPreferences}
                className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-muted)] px-4 text-xs font-semibold text-[var(--text-primary)] hover:border-[var(--accent-primary)] hover:text-[var(--accent-primary)]"
              >
                <Sparkles className="h-4 w-4" aria-hidden="true" />
                <span>{t.feedModeEditInterests}</span>
              </button>
            )}
            <GradientButton type="button" onClick={onGoToAddSource} className="flex-1 rounded-full">
              <FilePlus2 className="h-4 w-4" aria-hidden="true" />
              <span>{t.homeAddSourceCta}</span>
            </GradientButton>
          </div>
        </section>

        {samples.length > 0 && (
          <section className="space-y-3">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
              {t.homeTryCuratedLabel}
            </h2>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {samples.slice(0, 4).map((preset) => {
                const title = preset.title;
                const desc = preset.subtitle;
                const busy = launchingSampleId === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    disabled={launchingSampleId !== null}
                    onClick={() => void handleQuickSample(preset.id)}
                    className="flex flex-col justify-between gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 text-start transition-colors hover:border-[var(--accent-primary)] disabled:opacity-60"
                  >
                    <div className="space-y-1">
                      <div className="flex items-center justify-between gap-2 text-[11px] font-semibold text-[var(--accent-primary)]">
                        <span>{t.languageLabels[preset.language]}</span>
                        <span className="text-[var(--text-secondary)]">{t.exploreStartTopic}</span>
                      </div>
                      <h3
                        dir={preset.language === 'ar' ? 'rtl' : 'ltr'}
                        className="text-sm font-semibold leading-snug text-[var(--text-primary)]"
                      >
                        {title}
                      </h3>
                      <p
                        dir={preset.language === 'ar' ? 'rtl' : 'ltr'}
                        className="line-clamp-2 text-xs leading-relaxed text-[var(--text-secondary)]"
                      >
                        {desc}
                      </p>
                    </div>
                    {busy && (
                      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--accent-pink)]">
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        <span>{t.composerSubmitting}</span>
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </section>
        )}
      </div>
    );
  }

  // =========================================================================
  // SCREEN D: FULL-SCREEN IMMERSIVE REELS MODE
  // =========================================================================
  if (viewMode === 'reels') {
    const isProgressiveStreaming =
      isProgressiveSessionActive &&
      (progressiveFeed.status === 'extracting_context' || progressiveFeed.status === 'streaming');

    const hasOutline = Boolean(
      (useProgressiveReels && progressiveFeed.pages.length > 0) ||
        (useSequentialReels && sequentialPlan),
    );

    const reelsTopOverlay = (
      <div className="flex flex-col items-center gap-2 px-3.5 pt-[calc(0.65rem+env(safe-area-inset-top,0px))] text-white">
        <div className="flex w-full items-center justify-between gap-2">
          {/* Start (+): Add Content Sheet */}
          <button
            type="button"
            data-testid="reels-add-content-btn"
            onClick={() => setAddContentSheetOpen(true)}
            aria-label={t.homeAddSourceCta}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-white transition-transform active:scale-90"
          >
            <Plus className="h-6 w-6" strokeWidth={2} aria-hidden="true" />
          </button>

          {/* Center Tabs: ريلز / Reels  |  ملفاتك / Files */}
          <div
            role="tablist"
            aria-label={t.reelsSourcesTitle}
            data-testid="reels-mode-switcher"
            className="flex min-w-0 items-center justify-center gap-5"
          >
            <button
              type="button"
              role="tab"
              data-testid="reels-mode-interests-btn"
              aria-selected={feedMode === 'INTEREST_MODE'}
              onClick={() => void handleSwitchMode('INTEREST_MODE')}
              className={`inline-flex min-h-[40px] items-center gap-1 px-1 text-[17px] tracking-tight transition-colors ${
                feedMode === 'INTEREST_MODE'
                  ? 'font-bold text-white'
                  : 'font-semibold text-white/60 hover:text-white/85'
              }`}
            >
              <span>{t.reelsTitle}</span>
            </button>

            <button
              type="button"
              role="tab"
              data-testid="reels-mode-file-btn"
              aria-selected={feedMode === 'DOCUMENT_MODE'}
              onClick={() => {
                if (sessions.length === 0) {
                  setAddContentSheetOpen(true);
                } else if (feedMode === 'DOCUMENT_MODE') {
                  setSourceDrawerOpen(true);
                } else {
                  void handleSwitchMode('DOCUMENT_MODE');
                }
              }}
              className={`inline-flex min-h-[40px] items-center gap-1 px-1 text-[17px] tracking-tight transition-colors ${
                feedMode === 'DOCUMENT_MODE'
                  ? 'font-bold text-white'
                  : 'font-semibold text-white/60 hover:text-white/85'
              }`}
            >
              <span>{t.reelsFilesTab}</span>
              {feedMode === 'DOCUMENT_MODE' && sessions.length > 0 && (
                <ChevronDown className="h-4 w-4 shrink-0 opacity-85" strokeWidth={2} aria-hidden="true" />
              )}
            </button>
          </div>

          {/* End (Sliders): Interests Editor Bottom Sheet */}
          <button
            type="button"
            data-testid="reels-interests-btn"
            onClick={() => setInterestsSheetOpen(true)}
            aria-label={t.feedModeEditInterests}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-white transition-transform active:scale-90"
          >
            <SlidersHeartIcon className="h-6 w-6" />
          </button>
        </div>

        {hasOutline && feedMode === 'DOCUMENT_MODE' && (
          <button
            type="button"
            data-testid="reels-page-outline-btn"
            onClick={() => setPageOutlineOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-black/50 px-3 py-1 text-[11px] font-medium text-white/90 backdrop-blur-md transition-colors hover:bg-black/70"
          >
            <ListTree className="h-3.5 w-3.5 shrink-0" strokeWidth={2} aria-hidden="true" />
            <span>{t.reelsPageOutlineBtn}</span>
          </button>
        )}

        {endOfFileToastVisible && (
          <div
            role="status"
            aria-live="polite"
            dir="rtl"
            data-testid="file-end-transition-toast"
            className="pointer-events-none mx-auto max-w-[92%] rounded-full border border-white/15 bg-[#1E2126]/95 px-4 py-2 text-center text-xs font-medium text-white backdrop-blur-md animate-fade-subtle"
          >
            {END_OF_FILE_TOAST_MESSAGE}
          </div>
        )}

        {fallbackBanner && (
          <div className="w-full max-w-sm text-[var(--text-primary)]">{fallbackNotificationBanner}</div>
        )}

        {isProgressiveSessionActive && progressiveFeed.status === 'error' && shortItems.length > 0 && (
          <div
            role="status"
            data-testid="reels-stream-disconnect-banner"
            className="flex w-full max-w-sm items-center justify-between gap-2 rounded-2xl border border-amber-400/35 bg-[#1E2126]/95 px-3.5 py-2 text-xs text-amber-100 backdrop-blur-md"
          >
            <span className="truncate">
              {progressiveFeed.errorMessage ||
                (locale === 'ar' ? 'انقطع البث مؤقتاً' : 'Discovery stream interrupted')}
            </span>
            <button
              type="button"
              onClick={() => void progressiveDiscoveryService.retryLastStream()}
              className="shrink-0 rounded-full bg-amber-400/20 px-3 py-1 text-[11px] font-semibold text-amber-200 hover:bg-amber-400/30"
            >
              {t.studyRetryPipeline}
            </button>
          </div>
        )}
      </div>
    );

    const stableSessionKey =
      feedMode === 'DOCUMENT_MODE'
        ? selectedSessionId ?? activeSessionId ?? progressiveFeed.sessionId ?? detail?.id ?? 'doc'
        : 'interest';

    return (
      <>
        <div className="relative flex h-full w-full items-center justify-center bg-black md:bg-transparent">
          {shortItems.length === 0 ? (
            <div className="relative flex h-full w-full flex-col items-center justify-center overflow-hidden bg-black md:aspect-[9/16] md:h-full md:w-auto md:max-w-[440px] md:min-w-[360px] md:rounded-[24px] md:border md:border-[var(--border-subtle)]">
              <div className="pointer-events-none absolute inset-x-0 top-0 z-30">
                <div className="bg-gradient-to-b from-black/75 via-black/35 to-transparent pb-8">
                  <div className="pointer-events-auto">{reelsTopOverlay}</div>
                </div>
              </div>

              {(isProgressiveStreaming || activeLoading) ? (
                <div className="flex flex-col items-center justify-center gap-3 text-white">
                  <Loader2 className="h-7 w-7 animate-spin text-white/90" strokeWidth={2} />
                </div>
              ) : ((error) || (isProgressiveSessionActive && progressiveFeed.status === 'error')) ? (
                <div className="mx-4 max-w-sm space-y-3 rounded-2xl border border-[#262A30] bg-[#1E2126] p-6 text-center text-[#F5F6F7]">
                  <p className="text-sm text-[#FF3040]">
                    {error || progressiveFeed.errorMessage || t.studyFailedTitle}
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      if (isProgressiveSessionActive && progressiveFeed.status === 'error' && progressiveDiscoveryService.canRetryLastStream()) {
                        void progressiveDiscoveryService.retryLastStream();
                      } else if (feedMode === 'INTEREST_MODE') {
                        void loadInterestFeed();
                      } else if (activeSessionId) {
                        void loadDetail(activeSessionId, selectedConcept);
                      }
                    }}
                    className="rounded-lg bg-[#0095F6] px-5 py-2 text-xs font-semibold text-white transition-opacity hover:opacity-90"
                  >
                    {t.studyRetryPipeline}
                  </button>
                </div>
              ) : isProcessing && !useSequentialReels && !useProgressiveReels ? (
                <div className="mx-4 max-w-sm space-y-3 rounded-2xl border border-[#262A30] bg-[#1E2126] p-6 text-center text-[#F5F6F7]">
                  <Loader2 className="mx-auto h-7 w-7 animate-spin text-[#0095F6]" strokeWidth={2} />
                  <p className="text-sm font-semibold">{t.studyProcessingTitle}</p>
                  <p className="text-xs text-[#9AA0A6]">{t.studyProcessingSubtitle}</p>
                </div>
              ) : (() => {
                const emptyDiag = resolveEmptyFeedDiagnostic({
                  locale,
                  selectedConcept,
                  emptyReason: isProgressiveSessionActive ? progressiveFeed.emptyReason : null,
                  degradedReason: detail?.degradedReason ?? null,
                  rejectedCount: isProgressiveSessionActive ? progressiveFeed.rejectedCount : 0,
                  quotaMode: detail?.quotaStatus?.mode ?? null,
                  failoverReason: isProgressiveSessionActive
                    ? progressiveFeed.providerFailoverNotice?.reason ?? null
                    : null,
                });
                const isErrorTone = emptyDiag.severity === 'error';
                const isWarnTone = emptyDiag.severity === 'warning';
                return (
                  <div
                    data-testid="reels-empty-diagnostic"
                    data-diagnostic-code={emptyDiag.code}
                    className="mx-4 max-w-sm space-y-3 rounded-2xl border border-[#262A30] bg-[#1E2126] p-6 text-center text-[#F5F6F7]"
                  >
                    <div
                      className={`mx-auto flex h-10 w-10 items-center justify-center rounded-full ${
                        isErrorTone
                          ? 'bg-[#FF3040]/15 text-[#FF3040]'
                          : isWarnTone
                            ? 'bg-amber-400/15 text-amber-300'
                            : 'bg-[#26292E] text-[#F5F6F7]'
                      }`}
                    >
                      {isErrorTone || isWarnTone ? (
                        <AlertTriangle className="h-5 w-5" strokeWidth={2} aria-hidden="true" />
                      ) : (
                        <Info className="h-5 w-5" strokeWidth={2} aria-hidden="true" />
                      )}
                    </div>
                    <p className="text-sm font-semibold text-[#F5F6F7]">{emptyDiag.title}</p>
                    <p className="text-xs leading-relaxed text-[#9AA0A6]">{emptyDiag.description}</p>
                    <p className="rounded-xl border border-[#262A30] bg-[#0C0F14] px-3 py-2 text-[11px] leading-relaxed text-[#9AA0A6]">
                      {emptyDiag.actionHint}
                    </p>
                    <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                      {emptyDiag.canClearConceptFilter && (
                        <button
                          type="button"
                          onClick={() => void handleSelectConcept(null)}
                          className="rounded-lg bg-[#0095F6] px-4 py-2 text-xs font-semibold text-white"
                        >
                          {t.studyAllConcepts}
                        </button>
                      )}
                      {emptyDiag.canRetry && (
                        <button
                          type="button"
                          onClick={() =>
                            feedMode === 'INTEREST_MODE'
                              ? void loadInterestFeed()
                              : activeSessionId && void loadDetail(activeSessionId, selectedConcept)
                          }
                          className="inline-flex items-center gap-1.5 rounded-lg bg-[#0095F6] px-4 py-2 text-xs font-semibold text-white"
                        >
                          <RefreshCw className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />
                          <span>{t.studyRetryPipeline}</span>
                        </button>
                      )}
                    </div>
                  </div>
                );
              })()}
            </div>
          ) : (
            <ReelsScroller
              key={`${feedMode}-${stableSessionKey}-${selectedConcept ?? 'all'}`}
              items={shortItems}
              initialIndex={
                useProgressiveReels
                  ? 0
                  : (() => {
                      const saved =
                        reelsProgress.positionsByFeedKey[
                          buildReelsFeedKey(
                            feedMode,
                            feedMode === 'DOCUMENT_MODE' ? detail?.id ?? activeSessionId : null,
                            selectedConcept,
                          )
                        ];
                      if (feedMode === 'INTEREST_MODE') {
                        // On fresh re-entry with newly fetched unseen videos, start at slide 0;
                        // only restore position if returning in-session to the exact same videoId.
                        if (!saved?.videoId) return 0;
                        const exactIdx = shortItems.findIndex(
                          (item) => (item.unitId ?? item.video.id) === saved.videoId,
                        );
                        return exactIdx >= 0 ? exactIdx : 0;
                      }
                      return resolveRestoredReelIndex(
                        shortItems.map((item) => item.unitId ?? item.video.id),
                        saved,
                      );
                    })()
              }
              jumpToIndexRequest={jumpToIndexRequest}
              locale={locale}
              t={t}
              hasMore={false}
              loadingMore={false}
              hideLoadMoreSlide={true}
              lastBatchAdded={lastBatchAdded}
              topOverlay={reelsTopOverlay}
              isChannelFollowed={isChannelFollowed}
              onToggleFollow={onToggleFollow}
              getComments={getComments}
              onAddComment={onAddComment}
              onLoadMore={undefined}
              onReachEndNext={
                feedMode === 'DOCUMENT_MODE' && !isProgressiveStreaming && shortItems.length > 0
                  ? () => {
                      if (
                        shouldTransitionFileToInterests({
                          feedMode,
                          activeIndex: activeReelsIndexRef.current,
                          totalFileItems: shortItems.length,
                          isStreamingFile: isProgressiveStreaming,
                        })
                      ) {
                        handleEndOfFileTransition();
                      }
                    }
                  : feedMode === 'INTEREST_MODE' && shortItems.length > 0
                    ? () => {
                        void prefetchNextInterestBatch();
                      }
                    : undefined
              }
              onRunFallbackSearch={useSequentialReels && !useProgressiveReels ? handleRunFallbackSearch : undefined}
              onFeedback={handleFeedback}
              onToggleSave={(item) => handleToggleSave(item.video.id, item.viewerState.isSaved)}
              onActiveIndexChange={(idx, videoId) => {
                const prevIdx = activeReelsIndexRef.current;
                activeReelsIndexRef.current = idx;
                if (useProgressiveReels) {
                  progressiveDiscoveryService.setActiveIndex(idx);
                }

                // Track & persist cross-session seenVideoIds whenever watched or scrolled past
                const activeItem = shortItems[idx];
                if (prevReelsActiveVideoRef.current && prevIdx !== idx) {
                  markVideoSeenPersistent(prevReelsActiveVideoRef.current, 'reels');
                }
                if (activeItem && activeItem.kind !== 'CONCEPT_FALLBACK_CARD') {
                  markVideoSeenPersistent(activeItem.video, 'reels');
                  prevReelsActiveVideoRef.current = activeItem.video;
                }

                // Infinite Interest Mode ONLY: silently prefetch 3 (2-3) fresh videos when
                // viewer reaches the 4th or 5th video (within 1-2 videos before the end)
                if (
                  shouldPrefetchInterestBatch({
                    feedMode,
                    activeIndex: idx,
                    totalItems: shortItems.length,
                    isFetching: isFetchingMoreInterestsRef.current,
                    retryBlockedUntilMs: interestRetryCooldownUntilRef.current,
                  })
                ) {
                  void prefetchNextInterestBatch();
                }

                // File Mode: silently warm interest feed near end of file (strictly isolated array)
                if (
                  shouldPreloadInterestsForFileEnd({
                    feedMode,
                    activeIndex: idx,
                    totalFileItems: shortItems.length,
                    interestItemsCount: interestItemsRef.current.length,
                    isFetching: isFetchingMoreInterestsRef.current,
                  })
                ) {
                  void preloadInterestFeedSilently();
                }

                setReelsProgress((prev) => {
                  const next = updateReelsProgressState(prev, {
                    feedMode,
                    sessionId:
                      feedMode === 'DOCUMENT_MODE'
                        ? detail?.id ?? activeSessionId ?? progressiveFeed.sessionId
                        : null,
                    concept: selectedConcept,
                    index: idx,
                    videoId,
                  });
                  if (next !== prev) {
                    saveReelsProgress(userId, next);
                  }
                  return next;
                });
              }}
            />
          )}
        </div>

        {/* Page Outline Drawer ("خريطة الصفحات") */}
        <BottomSheetModal
          open={pageOutlineOpen && hasOutline}
          title={t.reelsPageOutlineTitle}
          closeLabel={t.shortVideoClose}
          onClose={() => setPageOutlineOpen(false)}
        >
          {useProgressiveReels && progressiveFeed.pages.length > 0 ? (
            <div data-testid="page-outline-list" className="space-y-4">
              {progressiveFeed.pages.map((page) => (
                <div key={page.pageNumber} className="space-y-1.5">
                  <div className="flex items-center justify-between gap-3 text-xs font-bold text-[var(--accent-primary)]">
                    <span className="shrink-0 whitespace-nowrap">
                      {t.reelsPageLabel} {page.pageNumber}
                    </span>
                    {page.mainConcept.title && (
                      <span dir="auto" className="truncate text-[11px] font-medium text-[var(--text-secondary)]">
                        {page.mainConcept.title}
                      </span>
                    )}
                  </div>
                  <div className="space-y-1.5">
                    {page.subConcepts.map((sub) => {
                      const itemIdx = progressiveFeed.feedItems.findIndex(
                        (it) => it.subConceptId === sub.id,
                      );
                      const matched = itemIdx >= 0 ? progressiveFeed.feedItems[itemIdx] : null;
                      return (
                        <button
                          key={sub.id}
                          type="button"
                          data-testid={`outline-jump-${sub.id}`}
                          disabled={itemIdx < 0}
                          onClick={() => {
                            if (itemIdx >= 0) {
                              setJumpToIndexRequest({ index: itemIdx, nonce: Date.now() });
                            }
                            setPageOutlineOpen(false);
                          }}
                          className="flex min-h-[44px] w-full items-center justify-between gap-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-2 text-start transition-colors hover:border-[var(--accent-primary)] disabled:opacity-60"
                        >
                          <div className="flex min-w-0 flex-1 items-center gap-1.5">
                            <span className="shrink-0 text-xs font-bold text-[var(--text-secondary)]">
                              {sub.orderInPage}.
                            </span>
                            <span dir="auto" className="truncate text-xs font-semibold text-[var(--text-primary)]">
                              {sub.title}
                            </span>
                          </div>
                          <span
                            className={`shrink-0 rounded-full px-2.5 py-0.5 text-[10px] font-semibold ${
                              matched
                                ? 'bg-[var(--bg-sage-soft)] text-[var(--accent-primary)]'
                                : isProgressiveStreaming
                                  ? 'bg-[#EC4899]/15 text-[#EC4899]'
                                  : 'bg-[var(--bg-muted)] text-[var(--text-secondary)]'
                            }`}
                          >
                            {matched
                              ? `${t.reelsMatchedVideoTag} · ${matched.matchScore}%`
                              : isProgressiveStreaming
                                ? t.reelsCardSearchingBadge
                                : t.reelsConceptCardTag}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          ) : sequentialPlan ? (
            <div data-testid="page-outline-list" className="space-y-4">
              {sequentialPlan.pages.map((page) => (
                <div key={page.pageNumber} className="space-y-1.5">
                  <div className="flex items-center justify-between gap-3 text-xs font-bold text-[var(--accent-primary)]">
                    <span className="shrink-0 whitespace-nowrap">
                      {t.reelsPageLabel} {page.pageNumber}
                    </span>
                    {page.mainTopics[0] && (
                      <span dir="auto" className="truncate text-[11px] font-medium text-[var(--text-secondary)]">
                        {page.mainTopics[0]}
                      </span>
                    )}
                  </div>
                  <div className="space-y-1.5">
                    {page.subTopics.map((sub) => {
                      const feedItem = sequentialPlan.items.find(
                        (it) => it.unitId === sub.unitId,
                      ) ?? null;
                      const videoReelIdx = shortItems.findIndex(
                        (it) => it.unitId === sub.unitId,
                      );
                      const isVideo = feedItem?.kind === 'VIDEO_REEL' && videoReelIdx >= 0;
                      const itemState = feedItem ? resolveSubTopicDisplayState(feedItem) : 'NoSuitableVideo';
                      return (
                        <button
                          key={sub.unitId}
                          type="button"
                          data-testid={`outline-jump-${sub.unitId}`}
                          disabled={!isVideo}
                          onClick={() => {
                            if (videoReelIdx >= 0) {
                              setJumpToIndexRequest({ index: videoReelIdx, nonce: Date.now() });
                            }
                            setPageOutlineOpen(false);
                          }}
                          className="flex min-h-[44px] w-full items-center justify-between gap-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-2 text-start transition-colors hover:border-[var(--accent-primary)] disabled:opacity-60"
                        >
                          <div className="flex min-w-0 flex-1 items-center gap-1.5">
                            <span className="shrink-0 text-xs font-bold text-[var(--text-secondary)]">
                              {sub.orderIndex}.
                            </span>
                            <span dir="auto" className="truncate text-xs font-semibold text-[var(--text-primary)]">
                              {sub.title}
                            </span>
                          </div>
                          <span
                            className={`shrink-0 rounded-full px-2.5 py-0.5 text-[10px] font-semibold ${
                              isVideo
                                ? 'bg-[var(--bg-sage-soft)] text-[var(--accent-primary)]'
                                : itemState === 'Searching'
                                  ? 'bg-[#EC4899]/15 text-[#EC4899]'
                                  : itemState === 'SearchFailed'
                                    ? 'bg-amber-500/15 text-amber-600 dark:text-amber-300'
                                    : 'bg-[var(--bg-muted)] text-[var(--text-secondary)]'
                            }`}
                          >
                            {isVideo && feedItem.kind === 'VIDEO_REEL'
                              ? `${t.reelsMatchedVideoTag} · ${feedItem.primaryVideo.accuracyScore}%`
                              : itemState === 'Searching'
                                ? t.reelsCardSearchingBadge
                                : itemState === 'SearchFailed'
                                  ? t.reelsCardSearchFailedBadge
                                  : t.reelsConceptCardTag}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          ) : null}
        </BottomSheetModal>

        {/* Source & Feed Mode Switcher Bottom Sheet */}
        {sourceDrawerOpen && (
          <div
            role="dialog"
            aria-modal="true"
            aria-label={t.reelsSourcesTitle}
            className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 backdrop-blur-xs md:items-center md:p-4"
            onClick={() => setSourceDrawerOpen(false)}
          >
            <div
              className="w-full max-w-md rounded-t-3xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 text-[var(--text-primary)] shadow-2xl md:rounded-3xl"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="mb-3 flex items-center justify-between">
                <h2 className="text-sm font-bold text-[var(--text-primary)]">
                  {t.reelsSourcesTitle}
                </h2>
                <button
                  type="button"
                  onClick={() => setSourceDrawerOpen(false)}
                  aria-label={t.shortVideoClose}
                  className="flex h-9 w-9 items-center justify-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--bg-muted)]"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
              <div className="max-h-[55vh] space-y-1.5 overflow-y-auto">
                <button
                  type="button"
                  onClick={() => {
                    void handleSwitchMode('INTEREST_MODE');
                    setSourceDrawerOpen(false);
                  }}
                  className={`flex min-h-[48px] w-full items-center justify-between gap-3 rounded-2xl border px-3.5 py-2.5 text-start transition-colors ${
                    feedMode === 'INTEREST_MODE'
                      ? 'border-[var(--accent-primary)] bg-[var(--bg-sage-soft)] font-semibold text-[var(--accent-primary)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-primary)] hover:border-[var(--accent-primary)]/50'
                  }`}
                >
                  <span className="inline-flex items-center gap-2 text-sm">
                    <Sparkles className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>{t.feedModeInterests}</span>
                  </span>
                </button>
                {sessions.map((s) => {
                  const selected = feedMode === 'DOCUMENT_MODE' && s.id === activeSessionId;
                  return (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => {
                        onSelectSessionId(s.id);
                        void handleSwitchMode('DOCUMENT_MODE', s.id);
                        setSourceDrawerOpen(false);
                      }}
                      className={`flex min-h-[48px] w-full items-center justify-between gap-3 rounded-2xl border px-3.5 py-2.5 text-start transition-colors ${
                        selected
                          ? 'border-[var(--accent-primary)] bg-[var(--bg-sage-soft)] font-semibold text-[var(--accent-primary)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-primary)] hover:border-[var(--accent-primary)]/50'
                      }`}
                    >
                      <span className="truncate text-sm">{s.topic ?? s.sourceTitle}</span>
                      <span className="shrink-0 font-mono text-xs text-[var(--text-secondary)] tabular-nums">
                        {s.recommendationCount} {t.sessionsClipsCount}
                      </span>
                    </button>
                  );
                })}
              </div>
              <div className="mt-4">
                <button
                  type="button"
                  onClick={() => {
                    setSourceDrawerOpen(false);
                    setAddContentSheetOpen(true);
                  }}
                  className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-[#0095F6] px-4 text-sm font-semibold text-white transition-opacity hover:opacity-90"
                >
                  <FilePlus2 className="h-4 w-4" strokeWidth={2} aria-hidden="true" />
                  <span>{t.homeAddSourceCta}</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Reels (+) Add Content Bottom Sheet */}
        <BottomSheetModal
          open={addContentSheetOpen}
          title={t.composerTitle}
          closeLabel={t.shortVideoClose}
          onClose={() => setAddContentSheetOpen(false)}
        >
          <SourceComposer
            userId={userId}
            locale={locale}
            t={t}
            compact
            onSessionCreated={(sessionId) => {
              setAddContentSheetOpen(false);
              onSelectSessionId(sessionId);
              onSessionCreated?.(sessionId);
              void handleSwitchMode('DOCUMENT_MODE', sessionId);
            }}
          />
        </BottomSheetModal>

        {/* Reels (Sliders) Interests Editor Bottom Sheet */}
        <BottomSheetModal
          open={interestsSheetOpen}
          title={t.prefsTitle}
          closeLabel={t.shortVideoClose}
          onClose={() => setInterestsSheetOpen(false)}
        >
          <PreferencesPanel
            locale={locale}
            t={t}
            onSaved={async () => {
              setInterestsSheetOpen(false);
              interestItemsRef.current = [];
              setInterestItems([]);
              if (feedMode === 'INTEREST_MODE') {
                await loadInterestFeed();
              }
            }}
          />
        </BottomSheetModal>
      </>
    );
  }

  // =========================================================================
  // SCREEN C: INSTAGRAM-STYLE HOME FEED (Story Circles + Video Cards)
  // =========================================================================
  const activeComments = commentVideo && getComments ? getComments(commentVideo.id) : [];

  return (
    <div className="mx-auto max-w-xl space-y-5 animate-fade-subtle">
      {/* Top Story / Category Circles Row matching 3rd phone in all 3 reference sheets */}
      <div className="no-scrollbar flex items-center gap-3 overflow-x-auto pb-1">
        <StoryCircle
          label={t.homeCreateStory}
          isCreate
          icon={<Plus className="h-6 w-6" strokeWidth={2} aria-hidden="true" />}
          onClick={onGoToAddSource}
          testId="story-create-btn"
        />
        {STORY_CATEGORIES.map((cat) => (
          <StoryCircle
            key={cat.id}
            label={locale === 'ar' ? cat.labelAr : cat.labelEn}
            imageUrl={cat.image}
            active={activeStoryId === cat.id}
            onClick={() => void handleStoryCategoryTap(cat)}
            testId={`story-cat-${cat.id}`}
          />
        ))}
      </div>

      {/* Feed Mode Switcher & Merged Document Source Selector */}
      <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          {/* Feed Mode Indicator Toggle: Document Mode (with File Dropdown) vs For You (Interest Mode) */}
          <div ref={homeSourceMenuRef} className="relative">
            <div
              role="tablist"
              aria-label="Feed mode"
              className="inline-flex rounded-xl bg-[var(--bg-muted)] p-1"
            >
              {sessions.length > 0 && (
                <button
                  type="button"
                  role="tab"
                  data-testid="feed-mode-document-btn"
                  aria-selected={feedMode === 'DOCUMENT_MODE'}
                  aria-haspopup="listbox"
                  aria-expanded={feedMode === 'DOCUMENT_MODE' && homeSourceMenuOpen}
                  onClick={() => {
                    if (feedMode === 'DOCUMENT_MODE') {
                      setHomeSourceMenuOpen((prev) => !prev);
                    } else {
                      setHomeSourceMenuOpen(false);
                      void handleSwitchMode('DOCUMENT_MODE');
                    }
                  }}
                  className={`inline-flex min-h-[32px] items-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition-colors ${
                    feedMode === 'DOCUMENT_MODE'
                      ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-2xs'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <BookOpen className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{t.feedModeDocument}</span>
                  <ChevronDown
                    className={`h-3.5 w-3.5 shrink-0 transition-transform ${
                      feedMode === 'DOCUMENT_MODE' && homeSourceMenuOpen ? 'rotate-180' : ''
                    }`}
                    aria-hidden="true"
                  />
                </button>
              )}
              <button
                type="button"
                role="tab"
                data-testid="feed-mode-interest-btn"
                aria-selected={feedMode === 'INTEREST_MODE'}
                onClick={() => {
                  setHomeSourceMenuOpen(false);
                  void handleSwitchMode('INTEREST_MODE');
                }}
                className={`inline-flex min-h-[32px] items-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition-colors ${
                  feedMode === 'INTEREST_MODE'
                    ? 'bg-[var(--bg-surface)] text-[var(--accent-primary)] shadow-2xs'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Sparkles className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{t.feedModeInterests}</span>
              </button>
            </div>

            {/* Uploaded Document / Session Selector Dropdown anchored to "من ملفك" */}
            {feedMode === 'DOCUMENT_MODE' && homeSourceMenuOpen && sessions.length > 0 && (
              <div
                role="listbox"
                aria-label={t.homeSwitchSource}
                data-testid="home-source-dropdown"
                className="absolute start-0 top-full z-40 mt-2 max-h-64 w-[min(22rem,calc(100vw-2.5rem))] space-y-1 overflow-y-auto rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5 shadow-xl"
              >
                {sessions.map((s) => {
                  const selected = s.id === activeSessionId;
                  return (
                    <button
                      key={s.id}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      data-testid={`home-source-option-${s.id}`}
                      onClick={() => {
                        onSelectSessionId(s.id);
                        setHomeSourceMenuOpen(false);
                      }}
                      className={`flex min-h-[40px] w-full items-center justify-between gap-2.5 rounded-xl px-3 py-2 text-start text-xs transition-colors ${
                        selected
                          ? 'bg-[var(--bg-sage-soft)] font-semibold text-[var(--accent-primary)]'
                          : 'font-medium text-[var(--text-primary)] hover:bg-[var(--bg-muted)]'
                      }`}
                    >
                      <span dir="auto" className="min-w-0 flex-1 truncate">
                        {s.topic ?? s.sourceTitle} ({s.recommendationCount})
                      </span>
                      {selected && (
                        <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {feedMode === 'INTEREST_MODE' && onOpenPreferences && (
            <button
              type="button"
              data-testid="home-edit-interests-btn"
              onClick={onOpenPreferences}
              className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-muted)] px-3 py-1 text-xs font-semibold text-[var(--text-primary)] hover:border-[var(--accent-primary)] hover:text-[var(--accent-primary)]"
            >
              <SlidersHorizontal className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{t.feedModeEditInterests}</span>
            </button>
          )}
        </div>
      </div>

      {/* Non-intrusive Adaptive Fallback Transition Notification */}
      {fallbackNotificationBanner}

      {/* Horizontal Concept Filter Bar (Document Mode) */}
      {concepts.length > 0 && (
        <div className="no-scrollbar flex items-center gap-2 overflow-x-auto pb-0.5">
          <CategoryChip
            label={t.homeAllTopics}
            active={selectedConcept === null}
            onClick={() => void handleSelectConcept(null)}
          />
          {concepts.map((concept) => (
            <CategoryChip
              key={concept}
              label={concept}
              dir={detail?.language === 'ar' ? 'rtl' : 'ltr'}
              active={selectedConcept === concept}
              onClick={() => void handleSelectConcept(concept)}
            />
          ))}
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="rounded-xl border border-[var(--danger-border)] bg-[var(--danger-bg)] px-4 py-3 text-sm text-[var(--danger-text)]"
        >
          {error}
        </div>
      )}

      {activeLoading && activeFeedList.length === 0 ? (
        <div className="flex items-center justify-center py-16">
          <Loader2 className="h-6 w-6 animate-spin text-[var(--accent-primary)]" />
        </div>
      ) : isProcessing ? (
        <div className="flex items-center gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-5 py-6">
          <Loader2 className="h-5 w-5 shrink-0 animate-spin text-[var(--accent-primary)]" />
          <div className="space-y-0.5">
            <p className="text-sm font-semibold text-[var(--text-primary)]">
              {t.studyProcessingTitle}
            </p>
            <p className="text-xs text-[var(--text-secondary)]">{t.studyProcessingSubtitle}</p>
          </div>
        </div>
      ) : activeFeedList.length > 0 ? (
        <div className="space-y-5">
          {activeFeedList.map((rec, idx) => (
            <VideoCard
              key={rec.id}
              video={rec.video}
              viewerState={rec.viewerState}
              matchedConcept={rec.matchedConcept}
              reasonShort={rec.reasonShort}
              isFallbackLanguage={rec.isFallbackLanguage}
              isFollowed={isChannelFollowed ? isChannelFollowed(rec.video.channelTitle) : false}
              commentCount={getComments ? getComments(rec.video.id).length : 0}
              t={t}
              onFeedback={(payload) => handleFeedback(rec.video.id, payload)}
              onToggleSave={() => handleToggleSave(rec.video.id, rec.viewerState.isSaved)}
              onNotInterested={() => handleNotInterested(rec.video.id)}
              onToggleFollow={onToggleFollow}
              onOpenComments={onAddComment ? (vid) => setCommentVideo(vid) : undefined}
              onOpenImmersive={() => onOpenShortPlayer(shortItems, idx)}
            />
          ))}

          {/* Auto-fetch Infinite Scroll Sentinel */}
          <div
            ref={homeEndSentinelRef}
            data-testid="home-feed-end-sentinel"
            className="flex flex-col items-center justify-center gap-2 py-5 text-center"
          >
            {loadingMore ? (
              <div
                role="status"
                aria-live="polite"
                className="inline-flex items-center gap-2 text-sm font-medium text-[var(--accent-primary)]"
              >
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                <span>{t.studyLoadingMore}</span>
              </div>
            ) : activeHasMore ? (
              <>
                {lastBatchAdded !== null && lastBatchAdded > 0 && (
                  <p className="text-xs font-medium text-[var(--success-text)]">
                    +{lastBatchAdded} {t.studyNewClipsAdded}
                  </p>
                )}
                <button
                  type="button"
                  onClick={() => void handleLoadMore()}
                  className="inline-flex min-h-[42px] items-center gap-2 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-5 py-2 text-xs font-semibold text-[var(--text-primary)] hover:border-[var(--accent-primary)] hover:text-[var(--accent-primary)]"
                >
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{t.studyLoadMoreBtn}</span>
                </button>
              </>
            ) : (
              <p className="text-xs text-[var(--text-secondary)]">{t.studyEndOfFeed}</p>
            )}
          </div>
        </div>
      ) : (() => {
        if (feedMode === 'INTEREST_MODE') {
          return (
            <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-6 py-10 text-center space-y-3">
              <p className="text-sm font-semibold text-[var(--text-primary)]">
                {t.feedModeInterestEmptyTitle}
              </p>
              <p className="text-xs text-[var(--text-secondary)]">
                {t.feedModeInterestEmptyDesc}
              </p>
              {onOpenPreferences && (
                <button
                  type="button"
                  onClick={onOpenPreferences}
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-full bg-brand-gradient px-4 py-1.5 text-xs font-semibold text-white"
                >
                  <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{t.feedModeEditInterests}</span>
                </button>
              )}
            </div>
          );
        }

        const emptyDiag = resolveEmptyFeedDiagnostic({
          locale,
          selectedConcept,
          emptyReason: isProgressiveSessionActive ? progressiveFeed.emptyReason : null,
          degradedReason: detail?.degradedReason ?? null,
          rejectedCount: isProgressiveSessionActive ? progressiveFeed.rejectedCount : 0,
          quotaMode: detail?.quotaStatus?.mode ?? null,
          failoverReason: isProgressiveSessionActive
            ? progressiveFeed.providerFailoverNotice?.reason ?? null
            : null,
        });
        const isErrorTone = emptyDiag.severity === 'error';
        const isWarnTone = emptyDiag.severity === 'warning';

        return (
          <div
            data-testid="home-empty-diagnostic"
            data-diagnostic-code={emptyDiag.code}
            className={`rounded-2xl border px-6 py-8 text-center space-y-3 ${
              isErrorTone
                ? 'border-[var(--danger-border)] bg-[var(--danger-bg)]/50'
                : isWarnTone
                  ? 'border-[var(--accent-terracotta)]/35 bg-[var(--accent-terracotta-soft)]/40'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-surface)]'
            }`}
          >
            <div
              className={`mx-auto flex h-10 w-10 items-center justify-center rounded-full ${
                isErrorTone
                  ? 'bg-[var(--danger-bg)] text-[var(--danger-text)]'
                  : isWarnTone
                    ? 'bg-[var(--accent-terracotta-soft)] text-[var(--accent-terracotta)]'
                    : 'bg-[var(--bg-muted)] text-[var(--text-secondary)]'
              }`}
            >
              {isErrorTone || isWarnTone ? (
                <AlertTriangle className="h-5 w-5" aria-hidden="true" />
              ) : (
                <Info className="h-5 w-5" aria-hidden="true" />
              )}
            </div>
            <p className="text-sm font-semibold text-[var(--text-primary)]">{emptyDiag.title}</p>
            <p className="mx-auto max-w-md text-xs leading-relaxed text-[var(--text-secondary)]">
              {emptyDiag.description}
            </p>
            <p className="mx-auto max-w-md rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-2 text-[11px] leading-relaxed text-[var(--text-secondary)]">
              {emptyDiag.actionHint}
            </p>
            <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
              {emptyDiag.canClearConceptFilter && (
                <button
                  type="button"
                  onClick={() => void handleSelectConcept(null)}
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-full bg-brand-gradient px-4 py-1.5 text-xs font-semibold text-white"
                >
                  {t.studyAllConcepts}
                </button>
              )}
              {emptyDiag.canRetry && activeSessionId && (
                <button
                  type="button"
                  onClick={() => void loadDetail(activeSessionId, selectedConcept)}
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-full bg-brand-gradient px-4 py-1.5 text-xs font-semibold text-white"
                >
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{t.studyRetryPipeline}</span>
                </button>
              )}
            </div>
          </div>
        );
      })()}

      {/* Home Feed Study Notes & Comments Bottom Sheet */}
      <BottomSheetModal
        open={commentVideo !== null}
        title={t.homeCommentsTitle}
        closeLabel={t.shortVideoClose}
        onClose={() => setCommentVideo(null)}
      >
        {commentVideo && (
          <div className="space-y-4">
            <p className="text-xs text-[var(--text-secondary)]">{t.homeCommentsLocalNote}</p>

            <form onSubmit={handleSubmitHomeComment} className="flex gap-2">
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
