/**
 * Client-side social & preference state isolated from backend API endpoints.
 * Keeps Follow, Comments, Profile Bio/Location, and Notification/Privacy toggles
 * genuinely responsive & persisted locally per user without inventing fake API routes.
 */

export interface LocalComment {
  id: string;
  authorName: string;
  text: string;
  createdAt: string;
}

export interface LocalProfileExtras {
  bio: string;
  location: string;
}

export interface LocalPreferences {
  notifyFeedReady: boolean;
  notifyStudyReminders: boolean;
  notifySavedUpdates: boolean;
  privateLearningHistory: boolean;
  autoPlayReels: boolean;
}

export interface LocalSocialState {
  followedChannels: string[];
  commentsByVideo: Record<string, LocalComment[]>;
  profileExtras: LocalProfileExtras;
  preferences: LocalPreferences;
}

export const DEFAULT_LOCAL_SOCIAL_STATE: LocalSocialState = {
  followedChannels: [],
  commentsByVideo: {},
  profileExtras: {
    bio: '',
    location: '',
  },
  preferences: {
    notifyFeedReady: true,
    notifyStudyReminders: true,
    notifySavedUpdates: true,
    privateLearningHistory: false,
    autoPlayReels: true,
  },
};

function storageKey(userId: string): string {
  return `eduscroll_local_social_${userId}`;
}

export function normalizeChannelKey(channelTitle?: string | null): string {
  return (channelTitle ?? '').trim().toLowerCase();
}

export function toggleFollowedChannel(
  state: LocalSocialState,
  channelTitle: string,
): LocalSocialState {
  const key = normalizeChannelKey(channelTitle);
  if (!key) return state;
  const exists = state.followedChannels.includes(key);
  return {
    ...state,
    followedChannels: exists
      ? state.followedChannels.filter((c) => c !== key)
      : [...state.followedChannels, key],
  };
}

export function isChannelFollowed(state: LocalSocialState, channelTitle: string): boolean {
  const key = normalizeChannelKey(channelTitle);
  return key.length > 0 && state.followedChannels.includes(key);
}

export function appendLocalComment(
  state: LocalSocialState,
  videoId: string,
  authorName: string,
  rawText: string,
  nowIso: string = new Date().toISOString(),
): LocalSocialState {
  const text = rawText.trim();
  if (!videoId || !text) return state;
  const existing = state.commentsByVideo[videoId] ?? [];
  const nextComment: LocalComment = {
    id: `c-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    authorName: authorName.trim() || 'Learner',
    text: text.slice(0, 280),
    createdAt: nowIso,
  };
  return {
    ...state,
    commentsByVideo: {
      ...state.commentsByVideo,
      [videoId]: [nextComment, ...existing].slice(0, 50),
    },
  };
}

export function loadLocalSocialState(userId: string): LocalSocialState {
  try {
    const raw = window.localStorage.getItem(storageKey(userId));
    if (!raw) return DEFAULT_LOCAL_SOCIAL_STATE;
    const parsed = JSON.parse(raw) as Partial<LocalSocialState>;
    return {
      followedChannels: Array.isArray(parsed.followedChannels)
        ? parsed.followedChannels.filter((x): x is string => typeof x === 'string')
        : [],
      commentsByVideo:
        parsed.commentsByVideo && typeof parsed.commentsByVideo === 'object'
          ? parsed.commentsByVideo
          : {},
      profileExtras: {
        bio: typeof parsed.profileExtras?.bio === 'string' ? parsed.profileExtras.bio : '',
        location:
          typeof parsed.profileExtras?.location === 'string' ? parsed.profileExtras.location : '',
      },
      preferences: {
        ...DEFAULT_LOCAL_SOCIAL_STATE.preferences,
        ...(parsed.preferences ?? {}),
      },
    };
  } catch {
    return DEFAULT_LOCAL_SOCIAL_STATE;
  }
}

export function saveLocalSocialState(userId: string, state: LocalSocialState): void {
  try {
    window.localStorage.setItem(storageKey(userId), JSON.stringify(state));
  } catch {
    // Ignore storage unavailability
  }
}
