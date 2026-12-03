import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityView } from './components/ActivityView.js';
import { AppShell, type NavDestination } from './components/AppShell.js';
import { AuthView } from './components/AuthView.js';
import { ExploreView } from './components/ExploreView.js';
import { clearHomeFeedCache, HomeFeedView } from './components/HomeFeedView.js';
import { OnboardingFlow } from './components/OnboardingFlow.js';
import { ProfileView } from './components/ProfileView.js';
import { type SettingsSubPage, SettingsView } from './components/SettingsView.js';
import { type ShortVideoItem, ShortVideoModal } from './components/ShortVideoModal.js';
import { SourceComposer } from './components/SourceComposer.js';
import { SplashScreen } from './components/SplashScreen.js';
import { StudySessionView } from './components/StudySessionView.js';
import { api, setApiLocale } from './lib/api.js';
import { progressiveDiscoveryService } from './lib/progressive-discovery.js';
import { clearReelsMemoryCache } from './lib/reels-progress.js';
import {
  appendLocalComment,
  DEFAULT_LOCAL_SOCIAL_STATE,
  isChannelFollowed,
  loadLocalSocialState,
  type LocalPreferences,
  type LocalProfileExtras,
  type LocalSocialState,
  saveLocalSocialState,
  toggleFollowedChannel,
} from './lib/social-local.js';
import {
  applyThemeClass,
  loadStoredThemePreference,
  persistThemePreference,
  resolveEffectiveTheme,
  type ThemePreference,
} from './lib/theme.js';
import type {
  FeedbackReaction,
  FeedRecommendationDTO,
  Locale,
  SamplePreset,
  SavedVideoDTO,
  StudySessionDetailDTO,
  StudySessionSummaryDTO,
  UserProfile,
} from './shared/contracts.js';
import { getTranslations } from './shared/i18n.js';

const ONBOARDING_KEY = 'eduscroll_onboarding_done';

function getInitialLocale(): Locale {
  try {
    const stored = window.localStorage.getItem('eduscroll_locale');
    if (stored === 'ar' || stored === 'en') return stored;
  } catch {
    // Ignore storage unavailability
  }
  return 'en';
}

function isAutostartMode(): boolean {
  try {
    return new URLSearchParams(window.location.search).get('autostart') === '1';
  } catch {
    return false;
  }
}

function shouldShowOnboardingInitially(): boolean {
  try {
    if (isAutostartMode()) return false;
    return window.localStorage.getItem(ONBOARDING_KEY) !== '1';
  } catch {
    return false;
  }
}

export default function App() {
  const [locale, setLocale] = useState<Locale>(getInitialLocale);
  const [themePreference, setThemePreference] = useState<ThemePreference>(loadStoredThemePreference);
  const [user, setUser] = useState<UserProfile | null>(null);
  const [authBootstrapping, setAuthBootstrapping] = useState(true);
  const [splashDelayActive, setSplashDelayActive] = useState(() => !isAutostartMode());
  const [showOnboarding, setShowOnboarding] = useState<boolean>(shouldShowOnboardingInitially);

  // Navigation state — opens on Home Feed (with Story circles + Reels launch button + Reels bottom tab)
  const [destination, setDestination] = useState<NavDestination>('home');
  const [selectedFeedSessionId, setSelectedFeedSessionId] = useState<string | null>(null);
  const [studyBriefSessionId, setStudyBriefSessionId] = useState<string | null>(null);
  const [settingsSubPage, setSettingsSubPage] = useState<SettingsSubPage | null>(null);

  // Real API-backed data state
  const [sessions, setSessions] = useState<StudySessionSummaryDTO[]>([]);
  const [savedVideos, setSavedVideos] = useState<SavedVideoDTO[]>([]);
  const [samples, setSamples] = useState<SamplePreset[]>([]);
  const [recsBySession, setRecsBySession] = useState<Record<string, FeedRecommendationDTO[]>>({});

  // Isolated client-side social & preferences state (Follow, Comments, Bio/Location, Settings toggles)
  const [socialState, setSocialState] = useState<LocalSocialState>(DEFAULT_LOCAL_SOCIAL_STATE);

  // Immersive Short Video Modal state
  const [shortModal, setShortModal] = useState<{
    items: ShortVideoItem[];
    initialIndex: number;
  } | null>(null);

  const t = getTranslations(locale);

  // Brief branded splash reveal on cold launch (skipped when ?autostart=1)
  useEffect(() => {
    if (!splashDelayActive) return;
    const timer = window.setTimeout(() => setSplashDelayActive(false), 750);
    return () => window.clearTimeout(timer);
  }, [splashDelayActive]);

  // Sync <html lang dir> & API locale header
  useEffect(() => {
    document.documentElement.lang = locale;
    document.documentElement.dir = locale === 'ar' ? 'rtl' : 'ltr';
    setApiLocale(locale);
    try {
      window.localStorage.setItem('eduscroll_locale', locale);
    } catch {
      // Ignore storage unavailability
    }
  }, [locale]);

  // Sync Light / Dark / System theme preference to <html class="dark">
  useEffect(() => {
    const media = window.matchMedia?.('(prefers-color-scheme: dark)');
    const apply = () => {
      const resolved = resolveEffectiveTheme(themePreference, Boolean(media?.matches));
      applyThemeClass(resolved);
    };
    apply();
    persistThemePreference(themePreference);
    if (!media) return;
    media.addEventListener('change', apply);
    return () => media.removeEventListener('change', apply);
  }, [themePreference]);

  // Load isolated local social state whenever the authenticated user changes
  useEffect(() => {
    if (user) {
      setSocialState(loadLocalSocialState(user.id));
    } else {
      setSocialState(DEFAULT_LOCAL_SOCIAL_STATE);
    }
  }, [user]);

  const updateSocialState = useCallback(
    (updater: (prev: LocalSocialState) => LocalSocialState) => {
      setSocialState((prev) => {
        const next = updater(prev);
        if (user) saveLocalSocialState(user.id, next);
        return next;
      });
    },
    [user],
  );

  const handleToggleFollow = useCallback(
    (channelTitle: string) => {
      updateSocialState((prev) => toggleFollowedChannel(prev, channelTitle));
    },
    [updateSocialState],
  );

  const handleCheckFollow = useCallback(
    (channelTitle: string) => isChannelFollowed(socialState, channelTitle),
    [socialState],
  );

  const handleGetComments = useCallback(
    (videoId: string) => socialState.commentsByVideo[videoId] ?? [],
    [socialState.commentsByVideo],
  );

  const handleAddComment = useCallback(
    (videoId: string, text: string) => {
      const author = user?.displayName ?? 'Learner';
      updateSocialState((prev) => appendLocalComment(prev, videoId, author, text));
    },
    [updateSocialState, user?.displayName],
  );

  const handleProfileExtrasChange = useCallback(
    (extras: LocalProfileExtras) => {
      updateSocialState((prev) => ({ ...prev, profileExtras: extras }));
    },
    [updateSocialState],
  );

  const handleLocalPrefsChange = useCallback(
    (prefs: LocalPreferences) => {
      updateSocialState((prev) => ({ ...prev, preferences: prefs }));
    },
    [updateSocialState],
  );

  const refreshSessionsList = useCallback(async () => {
    try {
      const res = await api.listSessions();
      setSessions(res.sessions);
    } catch {
      // Handled via auth check
    }
  }, []);

  const refreshSavedList = useCallback(async () => {
    try {
      const res = await api.listSavedVideos();
      setSavedVideos(res.savedVideos);
    } catch {
      // Ignore when unauthenticated
    }
  }, []);

  useEffect(() => {
    api
      .getSamplePresets()
      .then((res) => setSamples(res.samples))
      .catch(() => setSamples([]));
  }, []);

  useEffect(() => {
    api
      .getSession()
      .then(async (res) => {
        if (res.authenticated && res.user) {
          setUser(res.user);
          setLocale(res.user.preferredLocale);
          await Promise.all([refreshSessionsList(), refreshSavedList()]);
        } else {
          setUser(null);
        }
      })
      .catch(() => {
        setUser(null);
      })
      .finally(() => {
        setAuthBootstrapping(false);
      });
  }, [refreshSavedList, refreshSessionsList]);

  const allRecommendations = useMemo(
    () => Object.values(recsBySession).flat(),
    [recsBySession],
  );

  const handleRecommendationsLoaded = useCallback((detail: StudySessionDetailDTO) => {
    setRecsBySession((prev) => ({
      ...prev,
      [detail.id]: detail.recommendations,
    }));
    setSessions((prev) =>
      prev.map((s) =>
        s.id === detail.id && s.recommendationCount !== detail.recommendationCount
          ? { ...s, recommendationCount: detail.recommendationCount }
          : s,
      ),
    );
  }, []);

  function handleLocaleChange(next: Locale) {
    setLocale(next);
    if (user) {
      api
        .updateProfile({ preferredLocale: next })
        .then((res) => setUser(res.user))
        .catch(() => {});
    }
  }

  function handleToggleLocale() {
    handleLocaleChange(locale === 'en' ? 'ar' : 'en');
  }

  function completeOnboarding() {
    setShowOnboarding(false);
    try {
      window.localStorage.setItem(ONBOARDING_KEY, '1');
    } catch {
      // Ignore storage unavailability
    }
  }

  async function handleSignOut() {
    await api.logout().catch(() => {});
    progressiveDiscoveryService.clear();
    clearHomeFeedCache();
    clearReelsMemoryCache();
    setUser(null);
    setSessions([]);
    setSavedVideos([]);
    setRecsBySession({});
    setSelectedFeedSessionId(null);
    setStudyBriefSessionId(null);
    setSettingsSubPage(null);
    setDestination('home');
  }

  async function handleSignOutAll() {
    await api.logoutAll().catch(() => {});
    progressiveDiscoveryService.clear();
    clearHomeFeedCache();
    clearReelsMemoryCache();
    setUser(null);
    setSessions([]);
    setSavedVideos([]);
    setRecsBySession({});
    setSelectedFeedSessionId(null);
    setStudyBriefSessionId(null);
    setSettingsSubPage(null);
    setDestination('home');
  }

  async function handleDeleteSession(sessionId: string) {
    try {
      await api.deleteSession(sessionId);
      setSessions((prev) => prev.filter((s) => s.id !== sessionId));
      setRecsBySession((prev) => {
        const next = { ...prev };
        delete next[sessionId];
        return next;
      });
      if (selectedFeedSessionId === sessionId) setSelectedFeedSessionId(null);
      if (studyBriefSessionId === sessionId) setStudyBriefSessionId(null);
    } catch {
      void refreshSessionsList();
    }
  }

  function handleSelectDestination(dest: NavDestination) {
    setDestination(dest);
    setStudyBriefSessionId(null);
    setSettingsSubPage(null);
    if (dest === 'home' || dest === 'reels' || dest === 'profile' || dest === 'activity') {
      void refreshSessionsList();
      void refreshSavedList();
    }
  }

  function handleSessionCreated(
    sessionId: string,
    options?: { openReelsImmediately?: boolean },
  ) {
    setSelectedFeedSessionId(sessionId);
    setSettingsSubPage(null);
    if (options?.openReelsImmediately) {
      setStudyBriefSessionId(null);
      setDestination('reels');
    } else {
      setStudyBriefSessionId(sessionId);
      setDestination('home');
    }
    void refreshSessionsList();
  }

  async function handleLaunchSample(presetId: string) {
    const preset = samples.find((s) => s.id === presetId);
    const targetLang = preset?.language === 'ar' ? 'ar' : locale === 'ar' ? 'ar' : 'en';
    const res = await api.submitSampleSource(presetId, {
      targetLanguages: [targetLang],
      minAccuracyThreshold: 80,
      progressive: true,
    });
    void progressiveDiscoveryService.startProgressiveStream({
      sessionId: res.sessionId,
      sourceTitle: preset?.title ?? 'Study Sample',
      userTargetLanguage: targetLang,
      minMatchScore: 80,
    });
    handleSessionCreated(res.sessionId, { openReelsImmediately: true });
  }

  function handleOpenStudyBrief(sessionId: string) {
    setSelectedFeedSessionId(sessionId);
    setStudyBriefSessionId(sessionId);
    setSettingsSubPage(null);
  }

  function handleOpenShortPlayer(items: ShortVideoItem[], initialIndex: number) {
    if (items.length === 0) return;
    setShortModal({ items, initialIndex });
  }

  function handleOpenVideoById(videoId: string) {
    const combined: ShortVideoItem[] = [];
    const seen = new Set<string>();
    for (const sv of savedVideos) {
      if (!seen.has(sv.videoId)) {
        seen.add(sv.videoId);
        combined.push({
          video: sv.video,
          viewerState: sv.viewerState,
          matchedConcept: sv.preservedTopicLabel,
          sessionId: sv.originSessionId,
          sourceTitle: sv.preservedSourceTitle,
        });
      }
    }
    for (const rec of allRecommendations) {
      if (!seen.has(rec.video.id)) {
        seen.add(rec.video.id);
        combined.push({
          video: rec.video,
          viewerState: rec.viewerState,
          matchedConcept: rec.matchedConcept,
          reasonShort: rec.reasonShort,
          sessionId: rec.sessionId,
        });
      }
    }
    const idx = combined.findIndex((item) => item.video.id === videoId);
    if (idx >= 0) {
      setShortModal({ items: combined, initialIndex: idx });
    }
  }

  async function handleModalFeedback(
    videoId: string,
    payload: { reaction?: FeedbackReaction; isCompleted?: boolean; event?: 'WATCH' | 'SKIP' },
  ) {
    const res = await api.updateVideoFeedback(videoId, payload);
    setShortModal((prev) =>
      prev
        ? {
            ...prev,
            items: prev.items.map((item) =>
              item.video.id === videoId ? { ...item, viewerState: res.viewerState } : item,
            ),
          }
        : null,
    );
    setRecsBySession((prev) => {
      const next: Record<string, FeedRecommendationDTO[]> = {};
      for (const [sid, list] of Object.entries(prev)) {
        next[sid] = list.map((rec) =>
          rec.video.id === videoId ? { ...rec, viewerState: res.viewerState } : rec,
        );
      }
      return next;
    });
    setSavedVideos((prev) =>
      prev.map((sv) => (sv.videoId === videoId ? { ...sv, viewerState: res.viewerState } : sv)),
    );
  }

  async function handleModalToggleSave(item: ShortVideoItem) {
    const currentlySaved = item.viewerState.isSaved;
    if (currentlySaved) {
      await api.unsaveVideo(item.video.id);
    } else {
      await api.saveVideo(item.video.id, {
        originSessionId: item.sessionId ?? null,
        preservedSourceTitle: item.sourceTitle ?? item.video.channelTitle,
        preservedTopicLabel: item.matchedConcept ?? item.video.title,
      });
    }
    setShortModal((prev) =>
      prev
        ? {
            ...prev,
            items: prev.items.map((entry) =>
              entry.video.id === item.video.id
                ? { ...entry, viewerState: { ...entry.viewerState, isSaved: !currentlySaved } }
                : entry,
            ),
          }
        : null,
    );
    void refreshSavedList();
  }

  // Screen A — Branded EduScroll Splash while bootstrapping
  if (authBootstrapping || splashDelayActive) {
    return <SplashScreen t={t} />;
  }

  // Unauthenticated Flow: Onboarding -> Screen B Authentication
  if (!user) {
    if (showOnboarding) {
      return (
        <OnboardingFlow
          locale={locale}
          t={t}
          onComplete={completeOnboarding}
          onToggleLocale={handleToggleLocale}
        />
      );
    }

    return (
      <AuthView
        locale={locale}
        t={t}
        onToggleLocale={handleToggleLocale}
        onReplayIntro={() => setShowOnboarding(true)}
        onAuthenticated={(authenticatedUser) => {
          completeOnboarding();
          setUser(authenticatedUser);
          setLocale(authenticatedUser.preferredLocale);
          void Promise.all([refreshSessionsList(), refreshSavedList()]);
        }}
      />
    );
  }

  const isImmersiveReels =
    destination === 'reels' &&
    studyBriefSessionId === null &&
    settingsSubPage === null;

  return (
    <>
      <AppShell
        user={user}
        locale={locale}
        t={t}
        activeDestination={destination}
        activityBadgeCount={sessions.length + savedVideos.length > 0 ? 1 : 0}
        immersiveReels={isImmersiveReels}
        onSelectDestination={handleSelectDestination}
        onOpenSettings={() => {
          setStudyBriefSessionId(null);
          setSettingsSubPage('root');
        }}
        onToggleLocale={handleToggleLocale}
      >
        {settingsSubPage !== null ? (
          <SettingsView
            user={user}
            locale={locale}
            themePreference={themePreference}
            profileExtras={socialState.profileExtras}
            localPrefs={socialState.preferences}
            initialSubPage={settingsSubPage}
            t={t}
            onBack={() => setSettingsSubPage(null)}
            onProfileUpdated={(updated) => {
              setUser(updated);
              setLocale(updated.preferredLocale);
            }}
            onProfileExtrasChange={handleProfileExtrasChange}
            onLocalPrefsChange={handleLocalPrefsChange}
            onThemeChange={setThemePreference}
            onLocaleChange={handleLocaleChange}
            onSignOut={handleSignOut}
            onSignOutAll={handleSignOutAll}
          />
        ) : studyBriefSessionId !== null ? (
          <StudySessionView
            sessionId={studyBriefSessionId}
            locale={locale}
            t={t}
            onBack={() => {
              setStudyBriefSessionId(null);
              void refreshSessionsList();
            }}
            onDeleted={() => {
              setStudyBriefSessionId(null);
              void refreshSessionsList();
            }}
            onOpenShortPlayer={handleOpenShortPlayer}
            onSessionLoaded={handleRecommendationsLoaded}
            onSavedChanged={() => void refreshSavedList()}
          />
        ) : destination === 'home' || destination === 'reels' ? (
          <HomeFeedView
            userId={user.id}
            viewMode={destination === 'reels' ? 'reels' : 'home'}
            sessions={sessions}
            samples={samples}
            selectedSessionId={selectedFeedSessionId}
            locale={locale}
            t={t}
            activityBadgeCount={sessions.length + savedVideos.length > 0 ? 1 : 0}
            isChannelFollowed={handleCheckFollow}
            onToggleFollow={handleToggleFollow}
            getComments={handleGetComments}
            onAddComment={handleAddComment}
            onSelectSessionId={(sid) => setSelectedFeedSessionId(sid)}
            onOpenStudyBrief={handleOpenStudyBrief}
            onOpenReels={() => handleSelectDestination('reels')}
            onOpenActivity={() => handleSelectDestination('activity')}
            onGoToAddSource={() => handleSelectDestination('add')}
            onLaunchSample={handleLaunchSample}
            onOpenShortPlayer={handleOpenShortPlayer}
            onToggleLocale={handleToggleLocale}
            onOpenSettings={() => {
              setStudyBriefSessionId(null);
              setSettingsSubPage('root');
            }}
            onOpenPreferences={() => {
              setStudyBriefSessionId(null);
              setSettingsSubPage('interests');
            }}
            onRecommendationsLoaded={handleRecommendationsLoaded}
            onSavedChanged={() => void refreshSavedList()}
          />
        ) : destination === 'explore' ? (
          <ExploreView
            samples={samples}
            recommendations={allRecommendations}
            savedVideos={savedVideos}
            locale={locale}
            t={t}
            onLaunchSample={handleLaunchSample}
            onOpenShortPlayer={handleOpenShortPlayer}
          />
        ) : destination === 'add' ? (
          <SourceComposer
            locale={locale}
            t={t}
            onSessionCreated={handleSessionCreated}
            onBack={() => handleSelectDestination('home')}
          />
        ) : destination === 'activity' ? (
          <ActivityView
            sessions={sessions}
            savedVideos={savedVideos}
            recommendations={allRecommendations}
            locale={locale}
            t={t}
            onOpenSession={handleOpenStudyBrief}
            onOpenVideo={handleOpenVideoById}
          />
        ) : (
          <ProfileView
            user={user}
            profileExtras={socialState.profileExtras}
            sessions={sessions}
            savedVideos={savedVideos}
            recommendations={allRecommendations}
            locale={locale}
            t={t}
            onOpenSettings={(sub) => setSettingsSubPage(sub ?? 'root')}
            onOpenSession={handleOpenStudyBrief}
            onDeleteSession={handleDeleteSession}
            onOpenShortPlayer={handleOpenShortPlayer}
            onGoToAddSource={() => handleSelectDestination('add')}
          />
        )}
      </AppShell>

      {shortModal && (
        <ShortVideoModal
          items={shortModal.items}
          initialIndex={shortModal.initialIndex}
          locale={locale}
          t={t}
          isChannelFollowed={handleCheckFollow}
          onToggleFollow={handleToggleFollow}
          getComments={handleGetComments}
          onAddComment={handleAddComment}
          onClose={() => setShortModal(null)}
          onFeedback={handleModalFeedback}
          onToggleSave={handleModalToggleSave}
        />
      )}
    </>
  );
}
