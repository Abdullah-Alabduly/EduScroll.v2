import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityView } from './components/ActivityView.js';
import { AppShell, type NavDestination } from './components/AppShell.js';
import { AuthView } from './components/AuthView.js';
import { ErrorBoundary } from './components/ErrorBoundary.js';
import { ExploreView } from './components/ExploreView.js';
import { clearHomeFeedCache, HomeFeedView } from './components/HomeFeedView.js';
import { InterestsSetupView } from './components/InterestsSetupView.js';
import { OnboardingFlow } from './components/OnboardingFlow.js';
import { ProfileView } from './components/ProfileView.js';
import { type SettingsSubPage, SettingsView } from './components/SettingsView.js';
import { type ShortVideoItem, ShortVideoModal } from './components/ShortVideoModal.js';
import { SourceComposer } from './components/SourceComposer.js';
import { SplashScreen } from './components/SplashScreen.js';
import { StudySessionView } from './components/StudySessionView.js';
import { api, clearInMemoryAuthToken, setApiLocale, setAuthExpiredHandler } from './lib/api.js';
import {
  clearCachedAuthUser,
  hasSavedUserInterests,
  isOnboardingDone,
  loadCachedAuthUser,
  markOnboardingDone,
  saveCachedAuthUser,
} from './lib/auth-onboarding.js';
import {
  consumeGoogleRedirectResult,
  isFirebaseClientConfigured,
  signOutFirebase,
  subscribeToFirebaseAuth,
} from './lib/firebase/client.js';
import { saveFirestoreUserInterests } from './lib/firebase/user-store.js';
import { progressiveDiscoveryService } from './lib/progressive-discovery.js';
import {
  clearReelsMemoryCache,
  loadReelsProgress,
  saveReelsProgress,
} from './lib/reels-progress.js';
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
import type { UserPreferenceProfile } from './shared/recommendation/index.js';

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
  if (isAutostartMode()) return false;
  return !isOnboardingDone();
}

export default function App() {
  const [locale, setLocale] = useState<Locale>(getInitialLocale);
  const [themePreference, setThemePreference] = useState<ThemePreference>(loadStoredThemePreference);
  const [user, setUser] = useState<UserProfile | null>(() => loadCachedAuthUser());
  const [needsInterestsSetup, setNeedsInterestsSetup] = useState(false);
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
    setAuthExpiredHandler(() => {
      clearCachedAuthUser();
      clearInMemoryAuthToken();
      progressiveDiscoveryService.clear();
      clearHomeFeedCache();
      clearReelsMemoryCache();
      setUser(null);
      setNeedsInterestsSetup(false);
      setShowOnboarding(false);
      setSessions([]);
      setSavedVideos([]);
      setRecsBySession({});
      setSelectedFeedSessionId(null);
      setStudyBriefSessionId(null);
      setSettingsSubPage(null);
    });
    return () => setAuthExpiredHandler(null);
  }, []);

  useEffect(() => {
    api
      .getSamplePresets()
      .then((res) => setSamples(res.samples))
      .catch(() => setSamples([]));
  }, []);

  useEffect(() => {
    let active = true;
    let initialBootstrapDone = false;

    const hydrateAuthenticatedUser = async (
      authenticatedUser: UserProfile,
      hintOnboardingCompleted?: boolean,
    ) => {
      if (!active) return;
      markOnboardingDone();
      saveCachedAuthUser(authenticatedUser);
      setShowOnboarding(false);
      setUser(authenticatedUser);
      setLocale(authenticatedUser.preferredLocale);

      const [prefsResult] = await Promise.allSettled([
        api.getPreferences(),
        refreshSessionsList(),
        refreshSavedList(),
      ]);
      if (!active) return;

      const prefs =
        prefsResult.status === 'fulfilled' ? prefsResult.value.preferences : null;
      const configured =
        Boolean(hintOnboardingCompleted) || hasSavedUserInterests(prefs);
      setNeedsInterestsSetup(!configured);
      if (configured) {
        setDestination('reels');
      }
    };

    const fallbackToLocalSessionCheck = async () => {
      try {
        const res = await api.getSession();
        if (res.authenticated && res.user) {
          await hydrateAuthenticatedUser(res.user);
        } else {
          if (!active) return;
          clearCachedAuthUser();
          setUser(null);
          setNeedsInterestsSetup(false);
          setShowOnboarding(shouldShowOnboardingInitially());
        }
      } catch {
        if (!active) return;
        clearCachedAuthUser();
        setUser(null);
        setNeedsInterestsSetup(false);
        setShowOnboarding(shouldShowOnboardingInitially());
      } finally {
        if (active) {
          initialBootstrapDone = true;
          setAuthBootstrapping(false);
        }
      }
    };

    if (!isFirebaseClientConfigured()) {
      void fallbackToLocalSessionCheck();
      return () => {
        active = false;
      };
    }

    // Check if returning from a mobile Google signInWithRedirect first
    void consumeGoogleRedirectResult().catch(() => null);

    const unsubscribe = subscribeToFirebaseAuth((firebaseUser) => {
      if (!active) return;
      if (firebaseUser) {
        void (async () => {
          try {
            const idToken = await firebaseUser.getIdToken();
            const exchanged = await api.firebaseSession({
              idToken,
              displayName: firebaseUser.displayName ?? undefined,
              preferredLocale: getInitialLocale(),
            });
            await hydrateAuthenticatedUser(exchanged.user, exchanged.onboardingCompleted);
          } catch {
            await fallbackToLocalSessionCheck();
          } finally {
            if (active && !initialBootstrapDone) {
              initialBootstrapDone = true;
              setAuthBootstrapping(false);
            }
          }
        })();
      } else {
        void fallbackToLocalSessionCheck();
      }
    });

    return () => {
      active = false;
      unsubscribe();
    };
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
        .then((res) => {
          saveCachedAuthUser(res.user);
          setUser(res.user);
        })
        .catch(() => {});
    }
  }

  function handleToggleLocale() {
    handleLocaleChange(locale === 'en' ? 'ar' : 'en');
  }

  function completeOnboarding() {
    markOnboardingDone();
    setShowOnboarding(false);
  }

  async function handleInterestsSetupComplete(savedPreferences: UserPreferenceProfile) {
    if (user) {
      clearHomeFeedCache(user.id);
      const currentProgress = loadReelsProgress(user.id);
      saveReelsProgress(user.id, {
        ...currentProgress,
        lastFeedMode: 'INTEREST_MODE',
      });
      const combinedInterests = Array.from(
        new Set([
          ...savedPreferences.selectedInterests,
          ...savedPreferences.preferredLearningTopics,
        ]),
      ).slice(0, 25);
      void saveFirestoreUserInterests(
        user.id,
        combinedInterests,
        true,
        undefined,
        { silentOnPermissionDenied: true },
      ).catch(() => {});
    }
    await Promise.allSettled([
      api.switchFeedMode({ mode: 'INTEREST_MODE' }),
      api.getInterestFeed({ page: 1, limit: 5, surface: 'reels' }),
    ]);
    setNeedsInterestsSetup(false);
    setDestination('reels');
  }

  async function handleSignOut() {
    clearCachedAuthUser();
    await signOutFirebase().catch(() => {});
    await api.logout().catch(() => {});
    progressiveDiscoveryService.clear();
    clearHomeFeedCache();
    clearReelsMemoryCache();
    setUser(null);
    setNeedsInterestsSetup(false);
    setShowOnboarding(false);
    setSessions([]);
    setSavedVideos([]);
    setRecsBySession({});
    setSelectedFeedSessionId(null);
    setStudyBriefSessionId(null);
    setSettingsSubPage(null);
    setDestination('home');
  }

  async function handleSignOutAll() {
    clearCachedAuthUser();
    await signOutFirebase().catch(() => {});
    await api.logoutAll().catch(() => {});
    progressiveDiscoveryService.clear();
    clearHomeFeedCache();
    clearReelsMemoryCache();
    setUser(null);
    setNeedsInterestsSetup(false);
    setShowOnboarding(false);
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
    const outcome = await progressiveDiscoveryService.waitForInitialClips(res.sessionId, 1);
    if (outcome === 'ready' || outcome === 'empty') {
      handleSessionCreated(res.sessionId, { openReelsImmediately: true });
    }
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
        onAuthenticated={async (authenticatedUser, meta) => {
          markOnboardingDone();
          saveCachedAuthUser(authenticatedUser);
          setShowOnboarding(false);
          setLocale(authenticatedUser.preferredLocale);

          let prefs: UserPreferenceProfile | null = null;
          try {
            const prefsRes = await api.getPreferences();
            prefs = prefsRes.preferences;
          } catch {
            prefs = null;
          }

          const shouldSetupInterests =
            meta.onboardingCompleted === true
              ? false
              : meta.isNewRegistration || !hasSavedUserInterests(prefs);
          setNeedsInterestsSetup(shouldSetupInterests);
          setDestination('reels');
          setUser(authenticatedUser);
          void Promise.all([refreshSessionsList(), refreshSavedList()]);
        }}
      />
    );
  }

  // Step 3 — Post-Auth Interests Setup (right after registration or first login without interests)
  if (needsInterestsSetup) {
    return (
      <InterestsSetupView
        user={user}
        locale={locale}
        t={t}
        onToggleLocale={handleToggleLocale}
        onSignOut={handleSignOut}
        onComplete={handleInterestsSetupComplete}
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
              saveCachedAuthUser(updated);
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
          <ErrorBoundary locale={locale} compact>
            <HomeFeedView
              userId={user.id}
              viewMode={destination === 'reels' ? 'reels' : 'home'}
              sessions={sessions}
              samples={samples}
              selectedSessionId={selectedFeedSessionId}
              locale={locale}
              t={t}
              activityBadgeCount={sessions.length + savedVideos.length > 0 ? 1 : 0}
              followedChannels={socialState.followedChannels}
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
              onSessionCreated={(sid) => handleSessionCreated(sid, { openReelsImmediately: true })}
            />
          </ErrorBoundary>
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
          <ErrorBoundary locale={locale} compact onReset={() => handleSelectDestination('home')}>
            <SourceComposer
              userId={user.id}
              locale={locale}
              t={t}
              onSessionCreated={handleSessionCreated}
              onBack={() => handleSelectDestination('home')}
            />
          </ErrorBoundary>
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
        <ErrorBoundary locale={locale} compact onReset={() => setShortModal(null)}>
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
        </ErrorBoundary>
      )}
    </>
  );
}
