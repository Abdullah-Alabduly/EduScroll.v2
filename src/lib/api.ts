import type {
  FeedbackReaction,
  FeedRecommendationDTO,
  Locale,
  SamplePreset,
  SavedVideoDTO,
  SessionStatus,
  StudySessionDetailDTO,
  StudySessionSummaryDTO,
  UserProfile,
  ViewerState,
} from '../shared/contracts.js';
import type {
  SequentialCurationConfig,
  SequentialFeedItem,
  SequentialSessionPlan,
} from '../shared/sequential-curation.js';
import type {
  AdaptiveFeedConfig,
  AdaptiveTransitionNotification,
  FeedMode,
  FeedModeTransitionRecord,
  FeedSessionState,
  RecommendationEventInput,
  ScoreBreakdown,
  ScoredCandidate,
  UpdateUserPreferencesInput,
  UserPreferenceProfile,
} from '../shared/recommendation/index.js';

export interface AdaptiveFeedItemDTO extends FeedRecommendationDTO {
  score100: number;
  finalRankingScore: number;
  diversityPenalty: number;
  breakdown: ScoreBreakdown;
  matchType: ScoredCandidate['matchType'];
  semanticSource: ScoredCandidate['semanticSource'];
  confidence: number;
  reasons: string[];
  reasonsAr: string[];
  sourceMode: 'DOCUMENT_MODE' | 'INTEREST_MODE';
}

export interface AdaptiveFeedResponsePayload {
  mode: FeedMode;
  feedSession: FeedSessionState;
  activeDocumentSessionId: string | null;
  activeDocumentTopic: string | null;
  activeDocumentTitle: string | null;
  canReturnToDocument: boolean;
  items: AdaptiveFeedItemDTO[];
  notification: AdaptiveTransitionNotification | null;
  providerStatus: {
    youtubeConfigured: boolean;
    embeddingsConfigured: boolean;
    quotaMode: string;
  };
  hasMore: boolean;
  nextPage: number;
}

export interface AdaptiveNextBatchResponse {
  mode: FeedMode;
  previousMode: FeedMode;
  transitioned: boolean;
  feedSession: FeedSessionState;
  added: AdaptiveFeedItemDTO[];
  notification: AdaptiveTransitionNotification | null;
  canReturnToDocument: boolean;
  batchMetrics: {
    candidateCount: number;
    acceptedCount: number;
    averageRelevance: number;
  };
  hasMore: boolean;
  nextPage: number;
}

export class ApiClientError extends Error {
  constructor(
    public readonly code: string,
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'ApiClientError';
  }
}

let activeLocale: Locale = 'en';
let refreshInFlight: Promise<boolean> | null = null;
// Strictly RAM-only fallback for embedded mobile WebViews that block third-party iframe cookies;
// never written to localStorage or sessionStorage.
let memoryAccessToken: string | null = null;
let authExpiredHandler: (() => void) | null = null;

export function setApiLocale(locale: Locale): void {
  activeLocale = locale;
}

export function setAuthExpiredHandler(handler: (() => void) | null): void {
  authExpiredHandler = handler;
}

export function clearInMemoryAuthToken(): void {
  memoryAccessToken = null;
}

export function getInMemoryAuthHeader(): string | null {
  return memoryAccessToken ? `Bearer ${memoryAccessToken}` : null;
}

async function attemptSilentRefresh(): Promise<boolean> {
  if (!refreshInFlight) {
    refreshInFlight = fetch('/api/v1/auth/refresh', {
      method: 'POST',
      credentials: 'include',
      headers: {
        'X-EduScroll-Client': 'web',
        'X-EduScroll-Locale': activeLocale,
      },
    })
      .then(async (res) => {
        if (!res.ok) {
          memoryAccessToken = null;
          return false;
        }
        const json = (await res.json().catch(() => null)) as
          | { data?: { accessToken?: string } }
          | null;
        if (json?.data?.accessToken) {
          memoryAccessToken = json.data.accessToken;
        }
        return true;
      })
      .catch(() => false)
      .finally(() => {
        refreshInFlight = null;
      });
  }
  return refreshInFlight;
}

const SKIP_REFRESH_PATHS = new Set([
  '/auth/refresh',
  '/auth/login',
  '/auth/register',
  '/auth/firebase-session',
  '/auth/logout',
  '/auth/logout-all',
  '/auth/session',
]);

async function apiFetch<T>(
  path: string,
  init: RequestInit = {},
  allowRefreshRetry = true,
): Promise<T> {
  const headers = new Headers(init.headers ?? {});
  headers.set('X-EduScroll-Client', 'web');
  headers.set('X-EduScroll-Locale', activeLocale);
  if (memoryAccessToken && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${memoryAccessToken}`);
  }
  if (!(init.body instanceof FormData) && init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(`/api/v1${path}`, {
    ...init,
    credentials: 'include',
    headers,
  });

  if (res.status === 401 && allowRefreshRetry && !SKIP_REFRESH_PATHS.has(path)) {
    const refreshed = await attemptSilentRefresh();
    if (refreshed) {
      return apiFetch<T>(path, init, false);
    }
    memoryAccessToken = null;
    if (path !== '/auth/me') {
      authExpiredHandler?.();
    }
  }

  const json = (await res.json().catch(() => null)) as
    | { data?: T; error?: { code?: string; localizedMessage?: string } }
    | null;

  if (!res.ok || !json || json.error) {
    throw new ApiClientError(
      json?.error?.code ?? 'INTERNAL_ERROR',
      res.status,
      json?.error?.localizedMessage ?? 'Request failed. Please try again.',
    );
  }

  return json.data as T;
}

export const api = {
  getAuthMe: () => apiFetch<{ user: UserProfile }>('/auth/me'),
  refreshAuthSession: () => attemptSilentRefresh(),
  getSession: async () => {
    const data = await apiFetch<{ authenticated: boolean; user: UserProfile | null; accessToken?: string }>(
      '/auth/session',
      {},
      false,
    );
    if (data.accessToken) memoryAccessToken = data.accessToken;
    return { authenticated: data.authenticated, user: data.user };
  },
  getCurrentUser: () => apiFetch<{ user: UserProfile }>('/users/me'),

  register: async (payload: {
    email: string;
    password: string;
    displayName: string;
    preferredLocale: Locale;
  }) => {
    const data = await apiFetch<{ user: UserProfile; accessToken?: string }>('/auth/register', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (data.accessToken) memoryAccessToken = data.accessToken;
    return { user: data.user };
  },

  login: async (payload: { email: string; password: string }) => {
    const data = await apiFetch<{ user: UserProfile; accessToken?: string }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (data.accessToken) memoryAccessToken = data.accessToken;
    return { user: data.user };
  },

  firebaseSession: async (payload: {
    idToken: string;
    displayName?: string;
    preferredLocale?: Locale;
  }) => {
    const data = await apiFetch<{
      user: UserProfile;
      accessToken?: string;
      firebaseUid: string;
      photoURL: string | null;
      authProvider: 'google' | 'password';
      interests: string[];
      onboardingCompleted: boolean;
      firestoreSynced?: boolean;
    }>(
      '/auth/firebase-session',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${payload.idToken}`,
        },
        body: JSON.stringify({
          displayName: payload.displayName,
          preferredLocale: payload.preferredLocale,
        }),
      },
      false,
    );
    if (data.accessToken) memoryAccessToken = data.accessToken;
    return data;
  },

  logout: () => {
    memoryAccessToken = null;
    return apiFetch<{ loggedOut: boolean }>('/auth/logout', {
      method: 'POST',
    });
  },

  logoutAll: () => {
    memoryAccessToken = null;
    return apiFetch<{ loggedOutAll: boolean }>('/auth/logout-all', {
      method: 'POST',
    });
  },

  updateProfile: (payload: { displayName?: string; preferredLocale?: Locale }) =>
    apiFetch<{ user: UserProfile }>('/users/me', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  changePassword: async (payload: { currentPassword: string; newPassword: string }) => {
    const data = await apiFetch<{ updated: boolean; accessToken?: string }>('/users/me/password', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (data.accessToken) memoryAccessToken = data.accessToken;
    return { updated: data.updated };
  },

  getSamplePresets: () => apiFetch<{ samples: SamplePreset[] }>('/sources/samples', {}, false),

  submitUrlSource: (
    payload: { url: string; title?: string; progressive?: boolean } & Partial<SequentialCurationConfig>,
    idempotencyKey?: string,
  ) =>
    apiFetch<{ sessionId: string; sourceId: string; status: SessionStatus }>('/sources/url', {
      method: 'POST',
      headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      body: JSON.stringify(payload),
    }),

  submitPdfSource: (
    file: File,
    idempotencyKey?: string,
    curationConfig?: Partial<SequentialCurationConfig> & { progressive?: boolean },
  ) => {
    const form = new FormData();
    form.append('file', file);
    if (curationConfig?.targetLanguages && curationConfig.targetLanguages.length > 0) {
      form.append('targetLanguages', JSON.stringify(curationConfig.targetLanguages));
    }
    if (typeof curationConfig?.maxDurationSeconds === 'number') {
      form.append('maxDurationSeconds', String(curationConfig.maxDurationSeconds));
    }
    if (typeof curationConfig?.minAccuracyThreshold === 'number') {
      form.append('minAccuracyThreshold', String(curationConfig.minAccuracyThreshold));
    }
    if (curationConfig?.progressive) {
      form.append('progressive', 'true');
    }
    return apiFetch<{
      sessionId: string;
      sourceId: string;
      contentHash?: string;
      fileSizeBytes?: number;
      pageCount?: number;
      status: SessionStatus;
    }>('/sources/pdf', {
      method: 'POST',
      headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      body: form,
    });
  },

  submitSampleSource: (
    presetId: string,
    curationConfig?: Partial<SequentialCurationConfig> & { progressive?: boolean },
  ) =>
    apiFetch<{ sessionId: string; sourceId: string; status: SessionStatus }>('/sources/sample', {
      method: 'POST',
      body: JSON.stringify({
        presetId,
        ...(curationConfig?.targetLanguages ? { targetLanguages: curationConfig.targetLanguages } : {}),
        ...(typeof curationConfig?.maxDurationSeconds === 'number'
          ? { maxDurationSeconds: curationConfig.maxDurationSeconds }
          : {}),
        ...(typeof curationConfig?.minAccuracyThreshold === 'number'
          ? { minAccuracyThreshold: curationConfig.minAccuracyThreshold }
          : {}),
        ...(curationConfig?.progressive ? { progressive: true } : {}),
      }),
    }),

  runSubTopicFallbackSearch: (
    sessionId: string,
    unitId: string,
    action: 'ADD_ENGLISH' | 'EXPAND_DURATION_300' | 'RETRY_SEARCH' | 'RETRY_LANGUAGE',
    language?: 'ar' | 'en' | 'ru',
  ) =>
    apiFetch<{
      upgraded: boolean;
      updatedItem: SequentialFeedItem;
      sequentialPlan: SequentialSessionPlan;
    }>(
      `/sessions/${encodeURIComponent(sessionId)}/units/${encodeURIComponent(unitId)}/fallback-search`,
      {
        method: 'POST',
        body: JSON.stringify(language ? { action, language } : { action }),
      },
    ),

  listSessions: () => apiFetch<{ sessions: StudySessionSummaryDTO[] }>('/sessions'),

  getSessionDetail: (sessionId: string, concept?: string) => {
    const qs = concept ? `?concept=${encodeURIComponent(concept)}` : '';
    return apiFetch<{ session: StudySessionDetailDTO }>(`/sessions/${encodeURIComponent(sessionId)}${qs}`);
  },

  getSessionStatus: (sessionId: string) =>
    apiFetch<{
      id: string;
      status: SessionStatus;
      degradedReason: string | null;
      errorCode: string | null;
      errorMessage: string | null;
      updatedAt: string;
    }>(`/sessions/${encodeURIComponent(sessionId)}/status`),

  retrySession: (sessionId: string) =>
    apiFetch<{ sessionId: string; status: SessionStatus }>(
      `/sessions/${encodeURIComponent(sessionId)}/retry`,
      { method: 'POST' },
    ),

  refreshSession: (sessionId: string) =>
    apiFetch<{ sessionId: string; status: SessionStatus }>(
      `/sessions/${encodeURIComponent(sessionId)}/refresh`,
      { method: 'POST' },
    ),

  loadMoreRecommendations: (sessionId: string, payload: { page: number; concept?: string }) =>
    apiFetch<{
      added: FeedRecommendationDTO[];
      totalCount: number;
      hasMore: boolean;
      nextPage: number;
      quotaStatus?: StudySessionDetailDTO['quotaStatus'];
    }>(`/sessions/${encodeURIComponent(sessionId)}/recommendations/load-more`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  deleteSession: (sessionId: string) =>
    apiFetch<{ deleted: boolean }>(`/sessions/${encodeURIComponent(sessionId)}`, {
      method: 'DELETE',
    }),

  updateVideoFeedback: (
    videoId: string,
    payload: { reaction?: FeedbackReaction; isCompleted?: boolean; event?: 'WATCH' | 'SKIP' },
  ) =>
    apiFetch<{ videoId: string; viewerState: ViewerState }>(
      `/videos/${encodeURIComponent(videoId)}/feedback`,
      {
        method: 'PUT',
        body: JSON.stringify(payload),
      },
    ),

  listSavedVideos: (query?: string) => {
    const qs = query ? `?q=${encodeURIComponent(query)}` : '';
    return apiFetch<{ savedVideos: SavedVideoDTO[] }>(`/saved-videos${qs}`);
  },

  saveVideo: (
    videoId: string,
    payload: {
      originSessionId?: string | null;
      preservedSourceTitle?: string;
      preservedTopicLabel?: string;
    },
  ) =>
    apiFetch<{ savedVideo: SavedVideoDTO }>(`/saved-videos/${encodeURIComponent(videoId)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  unsaveVideo: (videoId: string) =>
    apiFetch<{ removed: boolean }>(`/saved-videos/${encodeURIComponent(videoId)}`, {
      method: 'DELETE',
    }),

  // ---- Advanced Recommendation Engine Endpoints ----

  getPreferences: () =>
    apiFetch<{
      preferences: UserPreferenceProfile;
      specializations: Array<{ id: string; labelEn: string; labelAr: string }>;
      interestCatalog: Array<{ id: string; labelEn: string; labelAr: string }>;
    }>('/preferences'),

  updatePreferences: (payload: UpdateUserPreferencesInput) =>
    apiFetch<{ preferences: UserPreferenceProfile }>('/preferences', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  getAdaptiveFeed: (params?: {
    sessionId?: string;
    mode?: 'DOCUMENT_MODE' | 'INTEREST_MODE';
    concept?: string;
    limit?: number;
    surface?: 'reels' | 'home';
    dailySeed?: string;
    excludeVideoIds?: string[];
    seenVideoIds?: string[];
    followedChannels?: string[];
  }) => {
    const qs = new URLSearchParams();
    if (params?.sessionId) qs.set('sessionId', params.sessionId);
    if (params?.mode) qs.set('mode', params.mode);
    if (params?.concept) qs.set('concept', params.concept);
    if (params?.limit) qs.set('limit', String(params.limit));
    if (params?.surface) qs.set('surface', params.surface);
    if (params?.dailySeed) qs.set('dailySeed', params.dailySeed);
    if (params?.excludeVideoIds && params.excludeVideoIds.length > 0) {
      qs.set('exclude', params.excludeVideoIds.slice(-150).join(','));
    }
    if (params?.seenVideoIds && params.seenVideoIds.length > 0) {
      qs.set('seen', params.seenVideoIds.slice(-200).join(','));
    }
    if (params?.followedChannels && params.followedChannels.length > 0) {
      qs.set('followed', params.followedChannels.slice(0, 40).join(','));
    }
    const query = qs.toString();
    return apiFetch<AdaptiveFeedResponsePayload>(`/feed/adaptive${query ? `?${query}` : ''}`);
  },

  loadNextAdaptiveBatch: (payload: {
    sessionId?: string;
    page?: number;
    concept?: string;
    existingExternalVideoIds?: string[];
  }) =>
    apiFetch<AdaptiveNextBatchResponse>('/feed/adaptive/next-batch', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  switchFeedMode: (payload: {
    mode: 'DOCUMENT_MODE' | 'INTEREST_MODE';
    documentSessionId?: string;
  }) =>
    apiFetch<{ feedSession: FeedSessionState; transitioned: boolean }>('/feed/mode', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getInterestFeed: (params?: {
    page?: number;
    limit?: number;
    surface?: 'reels' | 'home';
    dailySeed?: string;
    excludeVideoIds?: string[];
    seenVideoIds?: string[];
    followedChannels?: string[];
  }) => {
    const qs = new URLSearchParams();
    if (params?.page) qs.set('page', String(params.page));
    if (params?.limit) qs.set('limit', String(params.limit));
    if (params?.surface) qs.set('surface', params.surface);
    if (params?.dailySeed) qs.set('dailySeed', params.dailySeed);
    if (params?.excludeVideoIds && params.excludeVideoIds.length > 0) {
      qs.set('exclude', params.excludeVideoIds.slice(-150).join(','));
    }
    if (params?.seenVideoIds && params.seenVideoIds.length > 0) {
      qs.set('seen', params.seenVideoIds.slice(-200).join(','));
    }
    if (params?.followedChannels && params.followedChannels.length > 0) {
      qs.set('followed', params.followedChannels.slice(0, 40).join(','));
    }
    const query = qs.toString();
    return apiFetch<{
      items: AdaptiveFeedItemDTO[];
      providerStatus: {
        youtubeConfigured: boolean;
        embeddingsConfigured: boolean;
        quotaMode: string;
      };
      hasMore: boolean;
      nextPage: number;
      dailyDateKey?: string;
    }>(`/feed/interest${query ? `?${query}` : ''}`);
  },

  getSeenVideos: (limit: number = 500) =>
    apiFetch<{ seenVideoIds: string[]; totalSeenCount: number }>(
      `/feed/seen?limit=${encodeURIComponent(String(limit))}`,
    ),

  markVideosSeen: (
    entries: Array<{ videoId?: string; externalVideoId?: string; surface?: 'reels' | 'home' }>,
  ) =>
    apiFetch<{ recorded: number; totalSeenCount: number }>('/feed/seen', {
      method: 'POST',
      body: JSON.stringify({ entries }),
    }),

  getFeedTransitions: () =>
    apiFetch<{
      feedSession: FeedSessionState;
      transitions: FeedModeTransitionRecord[];
    }>('/feed/transitions'),

  recordRecommendationEvent: (payload: RecommendationEventInput) =>
    apiFetch<{ interaction: { id: string } }>('/recommendations/events', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getRecommendationConfig: () =>
    apiFetch<{
      config: AdaptiveFeedConfig;
      providers: {
        geminiConfigured: boolean;
        analysisModel: string;
        embeddingsConfigured: boolean;
        embeddingModel: string;
        youtubeConfigured: boolean;
      };
    }>('/recommendations/config'),
};
