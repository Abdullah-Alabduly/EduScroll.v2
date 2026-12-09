import type { ContentLanguage, DifficultyLevel, Locale, SessionStatus } from './contracts.ts';

export interface Translations {
  brandTagline: string;
  brandMotto: string;
  navStudy: string;
  navSessions: string;
  navSaved: string;
  navHome: string;
  navExplore: string;
  navAddSource: string;
  navReels: string;
  navActivity: string;
  navProfile: string;
  navSettings: string;
  navSignIn: string;
  navAccount: string;
  navSignOut: string;
  toggleLocaleLabel: string;

  onboardingSkip: string;
  onboardingContinue: string;
  onboardingGetStarted: string;
  onboardingStep1Title: string;
  onboardingStep1Desc: string;
  onboardingStep2Title: string;
  onboardingStep2Desc: string;
  onboardingStep3Title: string;
  onboardingStep3Desc: string;

  authWelcomeTitle: string;
  authWelcomeSubtitle: string;
  authSignInTab: string;
  authRegisterTab: string;
  authDisplayName: string;
  authDisplayNamePlaceholder: string;
  authEmail: string;
  authEmailPlaceholder: string;
  authPassword: string;
  authPasswordPlaceholder: string;
  authPasswordHint: string;
  authSignInCta: string;
  authRegisterCta: string;
  authSubmitting: string;
  authNoAccountPrompt: string;
  authHasAccountPrompt: string;
  authForgotPassword: string;
  authForgotPasswordNotice: string;
  authShowIntroAgain: string;
  authOrDivider: string;
  authContinueWithGoogle: string;

  homeAllTopics: string;
  homeActiveSource: string;
  homeViewStudyBrief: string;
  homeSwitchSource: string;
  homeEmptyTitle: string;
  homeEmptyDesc: string;
  homeAddSourceCta: string;
  homeTryCuratedLabel: string;
  homeWatchShort: string;
  homeShareCopied: string;
  homeShareLabel: string;
  homeCreateStory: string;
  homeFollow: string;
  homeFollowing: string;
  homeCommentsTitle: string;
  homeCommentsEmpty: string;
  homeCommentPlaceholder: string;
  homeCommentPost: string;
  homeCommentsLocalNote: string;

  shortVideoClose: string;
  shortVideoPrev: string;
  shortVideoNext: string;
  shortVideoKeyboardHint: string;

  reelsTitle: string;
  reelsFilesTab: string;
  reelsMute: string;
  reelsUnmute: string;
  reelsFillScreen: string;
  reelsFitVideo: string;
  reelsControlsUnlock: string;
  reelsControlsLock: string;
  reelsPullingMore: string;
  reelsSwipeHint: string;
  reelsPlay: string;
  reelsPause: string;
  reelsMore: string;
  reelsLess: string;
  reelsSourcesTitle: string;
  reelsShortBadge: string;
  reelsPageLabel: string;
  reelsParagraphLabel: string;
  reelsLangBadge: string;
  reelsDurationBadge: string;
  reelsAccuracyBadge: string;
  reelsPageOutlineBtn: string;
  reelsPageOutlineTitle: string;
  reelsConceptCardBadge: string;
  reelsCardSearchingBadge: string;
  reelsCardSearchingDesc: string;
  reelsCardSearchFailedBadge: string;
  reelsCardSearchFailedDesc: string;
  reelsCardNoSuitableBadge: string;
  reelsFallbackSearchEnglish: string;
  reelsFallbackExpandDuration: string;
  reelsFallbackRetrySearch: string;
  reelsFallbackRetryLangAr: string;
  reelsFallbackRetryLangEn: string;
  reelsFallbackSearching: string;
  reelsFallbackNoMatch: string;
  reelsMatchedVideoTag: string;
  reelsConceptCardTag: string;
  curationTargetLanguages: string;
  curationVideoLanguageLabel: string;
  curationVideoLanguageHint: string;
  curationMaxDuration: string;
  curationMinAccuracy: string;
  curationLangAr: string;
  curationLangEn: string;
  curationLangRu: string;
  reelsCancelDiscovery: string;
  reelsContextLockLabel: string;
  reelsProviderFailoverToast: string;

  exploreTitle: string;
  exploreSearchPlaceholder: string;
  exploreCuratedTopics: string;
  exploreCuratedSubtitle: string;
  exploreTrending: string;
  exploreSeeAll: string;
  exploreRecommended: string;
  exploreFromYourFeed: string;
  exploreStartTopic: string;
  exploreEmptySearchTitle: string;
  exploreEmptySearchDesc: string;
  exploreRecentSearches: string;
  exploreClearSearch: string;
  exploreClipsCountLabel: string;

  activityTitle: string;
  activityFilterAll: string;
  activityFilterLiked: string;
  activityFilterSaved: string;
  activityFilterSessions: string;
  activityToday: string;
  activityEarlier: string;
  activityEmptyTitle: string;
  activityEmptyDesc: string;
  activitySessionReadyPrefix: string;
  activitySessionProcessingPrefix: string;
  activitySavedPrefix: string;
  activityLikedPrefix: string;
  activityWatchedPrefix: string;
  activityOpenAction: string;

  profileEditBtn: string;
  profileStatSources: string;
  profileStatSaved: string;
  profileStatWatched: string;
  profileTabSaved: string;
  profileTabSources: string;
  profileTabVideos: string;
  profileEmptySavedTitle: string;
  profileEmptySavedDesc: string;
  profileEmptyVideosTitle: string;
  profileEmptyVideosDesc: string;
  profileMemberSince: string;
  profileBioPlaceholder: string;
  profileLocationPlaceholder: string;
  profileBioLabel: string;
  profileLocationLabel: string;
  profileHighlightLearning: string;
  profileHighlightSaved: string;
  profileHighlightSources: string;
  profileHighlightMore: string;

  settingsTitle: string;
  settingsBack: string;
  settingsSectionAccount: string;
  settingsEditProfile: string;
  settingsPrivacy: string;
  settingsNotifications: string;
  settingsSecurityPassword: string;
  settingsLanguage: string;
  settingsSectionPreferences: string;
  settingsAppearance: string;
  settingsDataStorage: string;
  settingsHelpSupport: string;
  settingsAbout: string;
  settingsAppearanceTitle: string;
  settingsAppearanceSubtitle: string;
  settingsThemeSystem: string;
  settingsThemeSystemDesc: string;
  settingsThemeLight: string;
  settingsThemeLightDesc: string;
  settingsThemeDark: string;
  settingsThemeDarkDesc: string;
  settingsDataTitle: string;
  settingsDataDesc: string;
  settingsClearLocalPrefs: string;
  settingsClearedNotice: string;
  settingsAboutTitle: string;
  settingsAboutDesc: string;
  settingsVersionLabel: string;
  settingsSignOut: string;
  settingsNotifFeedReady: string;
  settingsNotifStudyReminders: string;
  settingsNotifSavedUpdates: string;
  settingsPrivacyHistory: string;
  settingsAutoPlayReels: string;
  settingsHelpTitle: string;
  settingsHelpIntro: string;
  settingsInterests: string;

  prefsTitle: string;
  prefsSubtitle: string;
  prefsSpecializationLabel: string;
  prefsSpecializationPlaceholder: string;
  prefsInterestsLabel: string;
  prefsPreferredTopicsLabel: string;
  prefsPreferredTopicsPlaceholder: string;
  prefsExcludedTopicsLabel: string;
  prefsExcludedTopicsPlaceholder: string;
  prefsMaxDurationLabel: string;
  prefsLanguagesLabel: string;
  prefsDifficultyLabel: string;
  prefsDifficultyAny: string;
  prefsAdaptiveFallbackLabel: string;
  prefsExcludeWatchedLabel: string;
  prefsDiversityLabel: string;
  prefsDiversityFocused: string;
  prefsDiversityBalanced: string;
  prefsDiversityHigh: string;
  prefsAddTagBtn: string;
  prefsSaveBtn: string;
  prefsSavedSuccess: string;
  prefsSetupTitle: string;
  prefsSetupSubtitle: string;
  prefsSetupContinueBtn: string;
  prefsRequiredError: string;

  feedModeDocument: string;
  feedModeInterests: string;
  feedModeEditInterests: string;
  feedModeBackToDocument: string;
  feedModeDismiss: string;
  feedModeInterestEmptyTitle: string;
  feedModeInterestEmptyDesc: string;
  videoNotInterested: string;

  composerTitle: string;
  composerSubtitle: string;
  composerTabUrl: string;
  composerTabPdf: string;
  composerTabSamples: string;
  composerUrlLabel: string;
  composerUrlPlaceholder: string;
  composerUrlHelper: string;
  composerUrlSubmit: string;
  composerPdfDropTitle: string;
  composerPdfDropSubtitle: string;
  composerPdfOrUrl: string;
  composerOrPasteLink: string;
  composerPdfSelected: string;
  composerPdfSubmit: string;
  composerSamplesHint: string;
  composerStartSample: string;
  composerSubmitting: string;
  composerAnalyzingWait: string;
  composerCancelWait: string;
  composerSelectFileBtn: string;
  composerAnalyzePrimary: string;
  composerContinueBtn: string;
  composerLocalVaultBadge: string;
  composerLocalVaultSaved: string;

  sessionsTitle: string;
  sessionsSubtitle: string;
  sessionsEmptyTitle: string;
  sessionsEmptyDesc: string;
  sessionsNewCta: string;
  sessionsOpen: string;
  sessionsDelete: string;
  sessionsDeleteConfirm: string;
  sessionsConfirmDeleteBtn: string;
  sessionsCancelBtn: string;
  sessionsClipsCount: string;

  studyBackToSessions: string;
  studySummaryHeading: string;
  studyObjectivesHeading: string;
  studyConceptsHeading: string;
  studyAllConcepts: string;
  studyFeedHeading: string;
  studyRefreshFeed: string;
  studyRetryPipeline: string;
  studyDeleteSession: string;
  studySourceLink: string;
  studyProcessingTitle: string;
  studyProcessingSubtitle: string;
  studyStepExtract: string;
  studyStepAnalyze: string;
  studyStepDiscover: string;
  studyStepRank: string;
  studyFallbackNotice: string;
  studyDegradedBannerTitle: string;
  studyEmptyFeedTitle: string;
  studyEmptyFeedDesc: string;
  studyFailedTitle: string;
  studySearchQueriesHeading: string;
  studyLoadingMore: string;
  studyLoadMoreBtn: string;
  studyEndOfFeed: string;
  studyNewClipsAdded: string;

  videoPlayHere: string;
  videoOpenYoutube: string;
  videoFallbackBadge: string;
  videoLike: string;
  videoDislike: string;
  videoComplete: string;
  videoCompleted: string;
  videoSkip: string;
  videoSave: string;
  videoSaved: string;
  videoMatchLabel: string;

  savedTitle: string;
  savedSubtitle: string;
  savedSearchPlaceholder: string;
  savedEmptyTitle: string;
  savedEmptyDesc: string;
  savedOriginLabel: string;
  savedOriginDeleted: string;
  savedOpenOrigin: string;
  savedRemove: string;

  accountTitle: string;
  accountDisplayName: string;
  accountPreferredLang: string;
  accountSaveProfile: string;
  accountSavedSuccess: string;
  accountPasswordSection: string;
  accountCurrentPassword: string;
  accountNewPassword: string;
  accountUpdatePassword: string;
  accountPasswordUpdated: string;
  accountLogoutAll: string;
  accountClose: string;

  statusLabels: Record<SessionStatus, string>;
  difficultyLabels: Record<DifficultyLevel, string>;
  languageLabels: Record<ContentLanguage, string>;
}

const en: Translations = {
  brandTagline: 'Focused study feeds from your readings',
  brandMotto: 'Scroll Smarter. Learn Better.',
  navStudy: 'Study',
  navSessions: 'Sources',
  navSaved: 'Saved',
  navHome: 'Home',
  navExplore: 'Explore',
  navAddSource: 'Upload Source',
  navReels: 'Reels',
  navActivity: 'Notifications',
  navProfile: 'Profile',
  navSettings: 'Settings',
  navSignIn: 'Sign in',
  navAccount: 'Account',
  navSignOut: 'Log Out',
  toggleLocaleLabel: 'العربية',

  onboardingSkip: 'Skip',
  onboardingContinue: 'Continue',
  onboardingGetStarted: 'Get Started',
  onboardingStep1Title: 'Learn from what you read.',
  onboardingStep1Desc:
    'EduScroll reads your study PDFs and web articles, extracts the core concepts, and turns them into focused short-video feeds.',
  onboardingStep2Title: 'Scroll smarter, not harder.',
  onboardingStep2Desc:
    'Swipe through short, topic-aligned educational Reels and explainers instead of noisy social algorithms.',
  onboardingStep3Title: 'Your learning feed starts with you.',
  onboardingStep3Desc:
    'Upload a PDF lecture, paste an educational webpage URL, or launch a curated topic in English or Arabic.',

  authWelcomeTitle: 'Welcome to EduScroll',
  authWelcomeSubtitle: 'Sign in to continue your focused learning feed or create a new study account.',
  authSignInTab: 'Sign In',
  authRegisterTab: 'Sign Up',
  authDisplayName: 'Full Name',
  authDisplayNamePlaceholder: 'Eduscroll',
  authEmail: 'Email Address',
  authEmailPlaceholder: 'Email Address',
  authPassword: 'Password',
  authPasswordPlaceholder: 'Password',
  authPasswordHint: 'Minimum 8 characters with letters and numbers.',
  authSignInCta: 'Sign In',
  authRegisterCta: 'Create Account',
  authSubmitting: 'Please wait...',
  authNoAccountPrompt: "Don't have an account?",
  authHasAccountPrompt: 'Already have an account?',
  authForgotPassword: 'Forgot password?',
  authForgotPasswordNotice:
    'Password updates are managed inside Settings > Privacy once signed in. Contact your workspace administrator if you are locked out.',
  authShowIntroAgain: 'View intro',
  authOrDivider: 'or',
  authContinueWithGoogle: 'Continue with Google',

  homeAllTopics: 'All',
  homeActiveSource: 'Current source',
  homeViewStudyBrief: 'Study brief',
  homeSwitchSource: 'Switch source',
  homeEmptyTitle: 'Your learning feed is ready to begin',
  homeEmptyDesc:
    'Upload a PDF lecture, paste an educational article URL, or start with a curated reading below to populate your personal feed.',
  homeAddSourceCta: 'Upload Source',
  homeTryCuratedLabel: 'Or start with a curated reading',
  homeWatchShort: 'Watch',
  homeShareCopied: 'Copied',
  homeShareLabel: 'Share',
  homeCreateStory: 'Create',
  homeFollow: 'Follow',
  homeFollowing: 'Following',
  homeCommentsTitle: 'Study Notes & Comments',
  homeCommentsEmpty: 'No study notes on this clip yet. Add your key takeaway below.',
  homeCommentPlaceholder: 'Write a quick study note or question...',
  homeCommentPost: 'Post',
  homeCommentsLocalNote: 'Saved locally on this device for your study review.',

  shortVideoClose: 'Close player',
  shortVideoPrev: 'Previous clip',
  shortVideoNext: 'Next clip',
  shortVideoKeyboardHint: 'Use Up / Down arrows to switch clips',

  reelsTitle: 'Reels',
  reelsFilesTab: 'Files',
  reelsMute: 'Mute',
  reelsUnmute: 'Sound',
  reelsFillScreen: 'Fill',
  reelsFitVideo: 'Fit',
  reelsControlsUnlock: 'Scrub',
  reelsControlsLock: 'Swipe mode',
  reelsPullingMore: 'Pulling more short videos...',
  reelsSwipeHint: 'Swipe up for next',
  reelsPlay: 'Play',
  reelsPause: 'Pause',
  reelsMore: 'Read more',
  reelsLess: 'less',
  reelsSourcesTitle: 'Switch learning source',
  reelsShortBadge: 'Short',
  reelsPageLabel: 'Page',
  reelsParagraphLabel: 'Section',
  reelsLangBadge: 'Lang',
  reelsDurationBadge: 'Duration',
  reelsAccuracyBadge: 'Relevance',
  reelsPageOutlineBtn: 'Page Map',
  reelsPageOutlineTitle: 'Page Outline',
  reelsConceptCardBadge: 'Concept Card',
  reelsCardSearchingBadge: 'Searching',
  reelsCardSearchingDesc: 'Searching verified short educational videos for this concept...',
  reelsCardSearchFailedBadge: 'Search Interrupted',
  reelsCardSearchFailedDesc: 'Video search was interrupted (quota or network). Your concept note is preserved.',
  reelsCardNoSuitableBadge: 'Concept Card',
  reelsFallbackSearchEnglish: 'Search in English',
  reelsFallbackExpandDuration: 'Expand duration to 5 min',
  reelsFallbackRetrySearch: 'Retry video search',
  reelsFallbackRetryLangAr: 'Retry Arabic search',
  reelsFallbackRetryLangEn: 'Retry English search',
  reelsFallbackSearching: 'Searching verified videos...',
  reelsFallbackNoMatch: 'No verified video reached the relevance threshold yet.',
  reelsMatchedVideoTag: 'Video',
  reelsConceptCardTag: 'Concept',
  curationTargetLanguages: 'Video languages',
  curationVideoLanguageLabel: 'Video & Learning Language',
  curationVideoLanguageHint: 'Concepts, queries, and verified videos strictly match your selected language.',
  curationMaxDuration: 'Max length',
  curationMinAccuracy: 'Min relevance',
  curationLangAr: 'العربية',
  curationLangEn: 'English',
  curationLangRu: 'Русский',
  reelsCancelDiscovery: 'Stop background discovery',
  reelsContextLockLabel: 'Context Lock',
  reelsProviderFailoverToast: 'YouTube quota temporarily reached — streaming automatically from Dailymotion, PeerTube & Wikimedia',

  exploreTitle: 'Explore',
  exploreSearchPlaceholder: 'Search videos, topics...',
  exploreCuratedTopics: 'Curated study collections',
  exploreCuratedSubtitle: 'Launch a focused feed in English or Arabic with one tap.',
  exploreTrending: 'Trending',
  exploreSeeAll: 'See all',
  exploreRecommended: 'Recommended for you',
  exploreFromYourFeed: 'Recommended for you',
  exploreStartTopic: 'Start feed',
  exploreEmptySearchTitle: 'No matching videos or topics',
  exploreEmptySearchDesc: 'Try a different keyword or add a new PDF or web article from Upload Source.',
  exploreRecentSearches: 'Recent searches',
  exploreClearSearch: 'Clear',
  exploreClipsCountLabel: 'discovered clips',

  activityTitle: 'Notifications',
  activityFilterAll: 'All',
  activityFilterLiked: 'Likes',
  activityFilterSaved: 'Saved',
  activityFilterSessions: 'Sources',
  activityToday: 'Today',
  activityEarlier: 'Earlier',
  activityEmptyTitle: 'No study activity yet',
  activityEmptyDesc:
    'When you analyze a learning source, save a video, or like a clip, your learning timeline appears here.',
  activitySessionReadyPrefix: 'Feed curated for',
  activitySessionProcessingPrefix: 'Processing source',
  activitySavedPrefix: 'Saved video',
  activityLikedPrefix: 'Liked video',
  activityWatchedPrefix: 'Completed watching',
  activityOpenAction: 'Open',

  profileEditBtn: 'Edit Profile',
  profileStatSources: 'Sources',
  profileStatSaved: 'Saved',
  profileStatWatched: 'Watched',
  profileTabSaved: 'Saved',
  profileTabSources: 'Sources',
  profileTabVideos: 'Clips',
  profileEmptySavedTitle: 'No saved clips yet',
  profileEmptySavedDesc: 'Bookmark helpful videos from your feed to keep them here permanently.',
  profileEmptyVideosTitle: 'No feed clips discovered yet',
  profileEmptyVideosDesc: 'Upload a PDF or webpage URL to build your personal video library.',
  profileMemberSince: 'Learning since',
  profileBioPlaceholder: 'Lifelong learner · Studying Computer Science & AI',
  profileLocationPlaceholder: 'Add city or university',
  profileBioLabel: 'Bio',
  profileLocationLabel: 'Location',
  profileHighlightLearning: 'Learning',
  profileHighlightSaved: 'Saved',
  profileHighlightSources: 'Sources',
  profileHighlightMore: 'More',

  settingsTitle: 'Settings',
  settingsBack: 'Back',
  settingsSectionAccount: 'Account',
  settingsEditProfile: 'Account',
  settingsPrivacy: 'Privacy',
  settingsNotifications: 'Notifications',
  settingsSecurityPassword: 'Privacy & Password',
  settingsLanguage: 'Language',
  settingsSectionPreferences: 'Preferences',
  settingsAppearance: 'Appearance',
  settingsDataStorage: 'Data & Storage',
  settingsHelpSupport: 'Help & Support',
  settingsAbout: 'About EduScroll',
  settingsAppearanceTitle: 'Appearance',
  settingsAppearanceSubtitle: 'Choose how EduScroll looks on your device.',
  settingsThemeSystem: 'System',
  settingsThemeSystemDesc: 'Follows your device light or dark mode automatically.',
  settingsThemeLight: 'Light',
  settingsThemeLightDesc: 'Clean white surfaces with Orange-Pink-Purple EduScroll accents.',
  settingsThemeDark: 'Dark',
  settingsThemeDarkDesc: 'Deep charcoal dark mode built for comfortable night study.',
  settingsDataTitle: 'Data & Storage',
  settingsDataDesc:
    'Raw PDF files are processed in memory and never stored permanently. Only extracted study metadata, saved clips, and your local display preferences are kept.',
  settingsClearLocalPrefs: 'Reset local search & display preferences',
  settingsClearedNotice: 'Local preferences cleared.',
  settingsAboutTitle: 'About EduScroll',
  settingsAboutDesc:
    'EduScroll turns your study PDFs and web articles into immersive, short-video educational feeds across English and Arabic.',
  settingsVersionLabel: 'Edition',
  settingsSignOut: 'Log Out',
  settingsNotifFeedReady: 'Curated feed ready alerts',
  settingsNotifStudyReminders: 'Daily study reminders',
  settingsNotifSavedUpdates: 'Saved clip milestones',
  settingsPrivacyHistory: 'Keep learning activity private on this device',
  settingsAutoPlayReels: 'Auto-play short videos in Reels',
  settingsHelpTitle: 'Help & Support',
  settingsHelpIntro: 'Quick answers for getting the best study feeds out of EduScroll.',
  settingsInterests: 'Learning Interests',

  prefsTitle: 'Learning Interests & Feed',
  prefsSubtitle: 'Personalize your Interest Mode feed and adaptive study recommendations.',
  prefsSpecializationLabel: 'Academic specialization',
  prefsSpecializationPlaceholder: 'Select your field of study',
  prefsInterestsLabel: 'Interests',
  prefsPreferredTopicsLabel: 'Preferred learning topics',
  prefsPreferredTopicsPlaceholder: 'Add a topic (e.g., SQL Indexes, Genetics)...',
  prefsExcludedTopicsLabel: 'Excluded topics',
  prefsExcludedTopicsPlaceholder: 'Topic to hide from recommendations...',
  prefsMaxDurationLabel: 'Max short-video length (up to 2 min)',
  prefsLanguagesLabel: 'Preferred video languages',
  prefsDifficultyLabel: 'Difficulty level',
  prefsDifficultyAny: 'All levels',
  prefsAdaptiveFallbackLabel: 'Switch to Interest Mode when document videos run low',
  prefsExcludeWatchedLabel: 'Hide videos I already watched',
  prefsDiversityLabel: 'Feed topic diversity',
  prefsDiversityFocused: 'Focused',
  prefsDiversityBalanced: 'Balanced',
  prefsDiversityHigh: 'High variety',
  prefsAddTagBtn: 'Add',
  prefsSaveBtn: 'Save preferences',
  prefsSavedSuccess: 'Learning preferences saved.',
  prefsSetupTitle: 'Pick Your Learning Interests',
  prefsSetupSubtitle: 'Select your field or topics so your Reels feed starts personalized from clip #1.',
  prefsSetupContinueBtn: 'Save & Watch Reels',
  prefsRequiredError: 'Please select at least one specialization, interest, or topic to continue.',

  feedModeDocument: 'Document',
  feedModeInterests: 'For You',
  feedModeEditInterests: 'Edit interests',
  feedModeBackToDocument: 'Back to document',
  feedModeDismiss: 'Dismiss',
  feedModeInterestEmptyTitle: 'Personalize your For You feed',
  feedModeInterestEmptyDesc:
    'Pick your academic specialization and learning interests, or upload a PDF or webpage to start watching short educational clips.',
  videoNotInterested: 'Not interested',

  composerTitle: 'Upload Source',
  composerSubtitle: 'Turn a PDF or webpage into a short-video study feed.',
  composerTabUrl: 'Web URL',
  composerTabPdf: 'PDF File',
  composerTabSamples: 'Curated Samples',
  composerUrlLabel: 'Webpage URL',
  composerUrlPlaceholder: 'https://example.com',
  composerUrlHelper: 'Public HTTP/HTTPS articles with readable text (minimum 150 characters).',
  composerUrlSubmit: 'Continue',
  composerPdfDropTitle: 'Upload PDF file',
  composerPdfDropSubtitle: 'Up to 10 MB and 50 pages. Processed in memory only.',
  composerPdfOrUrl: 'Enter webpage URL',
  composerOrPasteLink: 'or paste link here',
  composerPdfSelected: 'Selected file',
  composerPdfSubmit: 'Continue',
  composerSamplesHint: 'One-tap open-license educational readings in English and Arabic.',
  composerStartSample: 'Start feed',
  composerSubmitting: 'Analyzing source...',
  composerAnalyzingWait: 'Analyzing & finding first clips...',
  composerCancelWait: 'Cancel',
  composerSelectFileBtn: 'Choose File',
  composerAnalyzePrimary: 'Continue',
  composerContinueBtn: 'Continue',
  composerLocalVaultBadge: 'Your file stays encrypted locally on your device; only AI-extracted concepts are synced.',
  composerLocalVaultSaved: 'Encrypted locally on this device (AES-GCM-256)',

  sessionsTitle: 'Learning Sources',
  sessionsSubtitle: 'Revisit previous readings, filter concepts, or remove old sessions.',
  sessionsEmptyTitle: 'No learning sources yet',
  sessionsEmptyDesc: 'Submit a PDF, webpage URL, or sample topic to generate your first study brief and video feed.',
  sessionsNewCta: 'Upload Source',
  sessionsOpen: 'Open',
  sessionsDelete: 'Delete',
  sessionsDeleteConfirm: 'Delete this source? Videos you explicitly saved stay safe in Saved.',
  sessionsConfirmDeleteBtn: 'Delete',
  sessionsCancelBtn: 'Cancel',
  sessionsClipsCount: 'clips',

  studyBackToSessions: 'Back to feed',
  studySummaryHeading: 'Study summary',
  studyObjectivesHeading: 'Learning objectives',
  studyConceptsHeading: 'Filter by concept',
  studyAllConcepts: 'All concepts',
  studyFeedHeading: 'Curated study clips',
  studyRefreshFeed: 'Refresh clips',
  studyRetryPipeline: 'Retry analysis',
  studyDeleteSession: 'Delete source',
  studySourceLink: 'Open original source',
  studyProcessingTitle: 'Preparing your learning feed',
  studyProcessingSubtitle: 'Reading your source, extracting concepts, and curating relevant study videos.',
  studyStepExtract: 'Reading source',
  studyStepAnalyze: 'Extracting content',
  studyStepDiscover: 'Identifying topics',
  studyStepRank: 'Preparing recommendations',
  studyFallbackNotice:
    'Fewer than 3 Arabic clips matched the 30s–8m study window, so supplemental English explainers were included and marked below.',
  studyDegradedBannerTitle: 'Partial discovery mode',
  studyEmptyFeedTitle: 'No ranked clips available for this view',
  studyEmptyFeedDesc:
    'Your study summary, learning objectives, and search queries are ready. Clear active concept filters or check video discovery configuration.',
  studyFailedTitle: 'Processing could not finish',
  studySearchQueriesHeading: 'Discovery queries',
  studyLoadingMore: 'Fetching more relevant study clips...',
  studyLoadMoreBtn: 'Load more clips',
  studyEndOfFeed: 'You reached the end — all matching clips for this source are loaded.',
  studyNewClipsAdded: 'new clips added',

  videoPlayHere: 'Watch clip',
  videoOpenYoutube: 'YouTube',
  videoFallbackBadge: 'English fallback',
  videoLike: 'Like',
  videoDislike: 'Hide',
  videoComplete: 'Watched',
  videoCompleted: 'Watched',
  videoSkip: 'Skip',
  videoSave: 'Save',
  videoSaved: 'Saved',
  videoMatchLabel: 'Topic',

  savedTitle: 'Saved library',
  savedSubtitle: 'Bookmarked study clips remain accessible here even if you remove their original source.',
  savedSearchPlaceholder: 'Search saved clips by title, topic, or source...',
  savedEmptyTitle: 'Your saved library is empty',
  savedEmptyDesc: 'Save any helpful clip from your feed to keep it for future revision.',
  savedOriginLabel: 'From',
  savedOriginDeleted: 'Original source removed',
  savedOpenOrigin: 'Open source',
  savedRemove: 'Remove',

  accountTitle: 'Account',
  accountDisplayName: 'Display name',
  accountPreferredLang: 'Preferred interface language',
  accountSaveProfile: 'Save changes',
  accountSavedSuccess: 'Profile updated.',
  accountPasswordSection: 'Change password',
  accountCurrentPassword: 'Current password',
  accountNewPassword: 'New password',
  accountUpdatePassword: 'Update password',
  accountPasswordUpdated: 'Password updated.',
  accountLogoutAll: 'Sign out of all devices',
  accountClose: 'Close',

  statusLabels: {
    QUEUED: 'Queued',
    EXTRACTING: 'Reading',
    ANALYZING: 'Analyzing',
    DISCOVERING: 'Discovering',
    RANKING: 'Curating',
    READY: 'Ready',
    PARTIAL_DEGRADED: 'Summary ready',
    FAILED: 'Failed',
  },
  difficultyLabels: {
    BEGINNER: 'Foundational',
    INTERMEDIATE: 'Intermediate',
    ADVANCED: 'Advanced',
  },
  languageLabels: {
    en: 'English',
    ar: 'Arabic',
    mixed: 'Bilingual',
  },
};

const ar: Translations = {
  brandTagline: 'خلاصات تعليمية مركّزة من مصادر دراستك',
  brandMotto: 'تصفّح بذكاء. تعلّم بعمق.',
  navStudy: 'الدراسة',
  navSessions: 'المصادر',
  navSaved: 'المحفوظات',
  navHome: 'الرئيسية',
  navExplore: 'استكشف',
  navAddSource: 'رفع مصدر',
  navReels: 'ريلز',
  navActivity: 'الإشعارات',
  navProfile: 'حسابي',
  navSettings: 'الإعدادات',
  navSignIn: 'تسجيل الدخول',
  navAccount: 'الحساب',
  navSignOut: 'تسجيل الخروج',
  toggleLocaleLabel: 'English',

  onboardingSkip: 'تخطي',
  onboardingContinue: 'متابعة',
  onboardingGetStarted: 'ابدأ الآن',
  onboardingStep1Title: 'تعلّم مما تقرأ.',
  onboardingStep1Desc:
    'يقرأ EduScroll ملفات PDF والمقالات التعليمية، ويستخلص المفاهيم الأساسية ليحوّلها إلى مقاطع تعليمية قصيرة.',
  onboardingStep2Title: 'تصفّح بذكاء بلا تشتيت.',
  onboardingStep2Desc:
    'قلّب بين مقاطع الريلز التعليمية المرتبطة بموضوعك مباشرة بدلاً من الخوارزميات المشتِّتة.',
  onboardingStep3Title: 'خلاصتك التعليمية تبدأ منك.',
  onboardingStep3Desc:
    'ارفع ملف PDF رقمياً أو ألصق رابط مقال تعليمي أو اختر موضوعاً جاهزاً بالعربية أو الإنجليزية.',

  authWelcomeTitle: 'مرحباً بك في EduScroll',
  authWelcomeSubtitle: 'سجّل الدخول لمتابعة خلاصتك التعليمية أو أنشئ حساباً جديداً.',
  authSignInTab: 'تسجيل الدخول',
  authRegisterTab: 'إنشاء حساب',
  authDisplayName: 'الاسم الكامل',
  authDisplayNamePlaceholder: 'Eduscroll',
  authEmail: 'البريد الإلكتروني',
  authEmailPlaceholder: 'البريد الإلكتروني',
  authPassword: 'كلمة المرور',
  authPasswordPlaceholder: 'كلمة المرور',
  authPasswordHint: '8 أحرف على الأقل مع حروف وأرقام.',
  authSignInCta: 'تسجيل الدخول',
  authRegisterCta: 'إنشاء حساب',
  authSubmitting: 'جارٍ التنفيذ...',
  authNoAccountPrompt: 'ليس لديك حساب؟',
  authHasAccountPrompt: 'لديك حساب بالفعل؟',
  authForgotPassword: 'نسيت كلمة المرور؟',
  authForgotPasswordNotice:
    'يمكن تحديث كلمة المرور من الإعدادات > الخصوصية بعد تسجيل الدخول. تواصل مع مسؤول المساحة في حال فقدان الوصول.',
  authShowIntroAgain: 'عرض المقدمة',
  authOrDivider: 'أو',
  authContinueWithGoogle: 'المتابعة باستخدام Google',

  homeAllTopics: 'الكل',
  homeActiveSource: 'المصدر الحالي',
  homeViewStudyBrief: 'ملخص الدراسة',
  homeSwitchSource: 'تبديل المصدر',
  homeEmptyTitle: 'خلاصتك التعليمية جاهزة للبدء',
  homeEmptyDesc:
    'ارفع محاضرة PDF أو ألصق رابط مقال تعليمي أو ابدأ بأحد الموضوعات المختارة أدناه لبناء خلاصتك الشخصية.',
  homeAddSourceCta: 'رفع مصدر',
  homeTryCuratedLabel: 'أو ابدأ بقراءة جاهزة',
  homeWatchShort: 'مشاهدة',
  homeShareCopied: 'تم النسخ',
  homeShareLabel: 'مشاركة',
  homeCreateStory: 'إنشاء',
  homeFollow: 'متابعة',
  homeFollowing: 'متابَع',
  homeCommentsTitle: 'ملاحظات وتعليقات الدراسة',
  homeCommentsEmpty: 'لا توجد ملاحظات على هذا المقطع بعد. أضف فائدتك أو سؤالك أدناه.',
  homeCommentPlaceholder: 'اكتب ملاحظة دراسية سريعة...',
  homeCommentPost: 'نشر',
  homeCommentsLocalNote: 'تُحفظ محلياً على هذا الجهاز لمراجعتك الدراسية.',

  shortVideoClose: 'إغلاق المشغّل',
  shortVideoPrev: 'المقطع السابق',
  shortVideoNext: 'المقطع التالي',
  shortVideoKeyboardHint: 'استخدم أسهم الأعلى والأسفل للتنقل بين المقاطع',

  reelsTitle: 'ريلز',
  reelsFilesTab: 'ملفاتك',
  reelsMute: 'كتم',
  reelsUnmute: 'صوت',
  reelsFillScreen: 'ملء',
  reelsFitVideo: 'احتواء',
  reelsControlsUnlock: 'تحكّم',
  reelsControlsLock: 'وضع السحب',
  reelsPullingMore: 'جارٍ سحب فيديوهات قصيرة جديدة...',
  reelsSwipeHint: 'اسحب للأعلى للفيديو التالي',
  reelsPlay: 'تشغيل',
  reelsPause: 'إيقاف مؤقت',
  reelsMore: 'قراءة المزيد',
  reelsLess: 'أقل',
  reelsSourcesTitle: 'اختر المصدر التعليمي',
  reelsShortBadge: 'قصير',
  reelsPageLabel: 'صفحة',
  reelsParagraphLabel: 'فقرة',
  reelsLangBadge: 'اللغة',
  reelsDurationBadge: 'المدة',
  reelsAccuracyBadge: 'الصلة',
  reelsPageOutlineBtn: 'خريطة الصفحات',
  reelsPageOutlineTitle: 'خريطة الصفحات',
  reelsConceptCardBadge: 'بطاقة مفهوم ذكية',
  reelsCardSearchingBadge: 'جارٍ البحث',
  reelsCardSearchingDesc: 'جارٍ البحث عن فيديو تعليمي قصير وموثوق لهذا المفهوم...',
  reelsCardSearchFailedBadge: 'تعذّر البحث مؤقتاً',
  reelsCardSearchFailedDesc: 'توقّف البحث مؤقتاً بسبب حصة YouTube أو الاتصال. تم الحفاظ على بطاقة المفهوم.',
  reelsCardNoSuitableBadge: 'بطاقة مفهوم',
  reelsFallbackSearchEnglish: 'البحث بلغة إضافية (English)',
  reelsFallbackExpandDuration: 'توسيع المدة إلى 5 دقائق',
  reelsFallbackRetrySearch: 'إعادة البحث لهذا المفهوم',
  reelsFallbackRetryLangAr: 'إعادة البحث بالعربية',
  reelsFallbackRetryLangEn: 'إعادة البحث بالإنجليزية',
  reelsFallbackSearching: 'جارٍ البحث عن فيديو مطابق...',
  reelsFallbackNoMatch: 'لم يُعثر بعد على فيديو يحقق نسبة الصلة المطلوبة.',
  reelsMatchedVideoTag: 'فيديو',
  reelsConceptCardTag: 'بطاقة مفهوم',
  curationTargetLanguages: 'لغات الشرح المطلوبة',
  curationVideoLanguageLabel: 'لغة الشرح والتعلم',
  curationVideoLanguageHint: 'تُستخرج المفاهيم وتُفلتر الفيديوهات بدقة وفق اللغة التي تختارها.',
  curationMaxDuration: 'الحد الأقصى للمدة',
  curationMinAccuracy: 'الحد الأدنى للصلة',
  curationLangAr: 'العربية',
  curationLangEn: 'English',
  curationLangRu: 'Русский',
  reelsCancelDiscovery: 'إيقاف البحث في الخلفية',
  reelsContextLockLabel: 'قفل السياق',
  reelsProviderFailoverToast: 'انتهت حصة يوتيوب مؤقتاً — يتم العرض تلقائياً من Dailymotion وPeerTube وWikimedia',

  exploreTitle: 'استكشف',
  exploreSearchPlaceholder: 'ابحث في الفيديوهات أو المواضيع...',
  exploreCuratedTopics: 'مجموعات دراسية مختارة',
  exploreCuratedSubtitle: 'ابدأ خلاصة تعليمية مركّزة بالعربية أو الإنجليزية بضغطة واحدة.',
  exploreTrending: 'رائج الآن',
  exploreSeeAll: 'عرض الكل',
  exploreRecommended: 'مقترح لك',
  exploreFromYourFeed: 'مقترح لك',
  exploreStartTopic: 'ابدأ الخلاصة',
  exploreEmptySearchTitle: 'لا توجد مقاطع أو مواضيع مطابقة',
  exploreEmptySearchDesc: 'جرّب كلمة مفتاحية أخرى أو أضف ملف PDF أو مقالاً جديداً من رفع مصدر.',
  exploreRecentSearches: 'عمليات البحث الأخيرة',
  exploreClearSearch: 'مسح',
  exploreClipsCountLabel: 'مقاطع مكتشفة',

  activityTitle: 'الإشعارات',
  activityFilterAll: 'الكل',
  activityFilterLiked: 'الإعجابات',
  activityFilterSaved: 'المحفوظات',
  activityFilterSessions: 'المصادر',
  activityToday: 'اليوم',
  activityEarlier: 'سابقاً',
  activityEmptyTitle: 'لا يوجد نشاط دراسي بعد',
  activityEmptyDesc:
    'عند تحليل مصدر تعليمي أو حفظ فيديو أو الإعجاب بمقطع، سيظهر سجل تعلمك هنا.',
  activitySessionReadyPrefix: 'تم إعداد خلاصة لـ',
  activitySessionProcessingPrefix: 'جارٍ معالجة المصدر',
  activitySavedPrefix: 'حفظت مقطعاً',
  activityLikedPrefix: 'أُعجبت بمقطع',
  activityWatchedPrefix: 'أكملت مشاهدة',
  activityOpenAction: 'فتح',

  profileEditBtn: 'تعديل الملف الشخصي',
  profileStatSources: 'المصادر',
  profileStatSaved: 'المحفوظات',
  profileStatWatched: 'شاهدت',
  profileTabSaved: 'المحفوظات',
  profileTabSources: 'المصادر',
  profileTabVideos: 'المقاطع',
  profileEmptySavedTitle: 'لا توجد مقاطع محفوظة بعد',
  profileEmptySavedDesc: 'احفظ أي مقطع مفيد من خلاصتك للرجوع إليه في أي وقت.',
  profileEmptyVideosTitle: 'لم تُكتشف مقاطع بعد',
  profileEmptyVideosDesc: 'ارفع ملف PDF أو رابط مقال تعليمي لبناء مكتبتك الدراسية.',
  profileMemberSince: 'عضو منذ',
  profileBioPlaceholder: 'متعلم شغوف بالتقنية والذكاء الاصطناعي',
  profileLocationPlaceholder: 'أضف مدينتك أو جامعتك',
  profileBioLabel: 'النبذة التعريفية',
  profileLocationLabel: 'الموقع',
  profileHighlightLearning: 'التعلّم',
  profileHighlightSaved: 'المحفوظات',
  profileHighlightSources: 'المصادر',
  profileHighlightMore: 'المزيد',

  settingsTitle: 'الإعدادات',
  settingsBack: 'رجوع',
  settingsSectionAccount: 'الحساب',
  settingsEditProfile: 'الحساب',
  settingsPrivacy: 'الخصوصية',
  settingsNotifications: 'الإشعارات',
  settingsSecurityPassword: 'الخصوصية وكلمة المرور',
  settingsLanguage: 'اللغة',
  settingsSectionPreferences: 'التفضيلات',
  settingsAppearance: 'المظهر',
  settingsDataStorage: 'البيانات والتخزين',
  settingsHelpSupport: 'المساعدة والدعم',
  settingsAbout: 'حول EduScroll',
  settingsAppearanceTitle: 'المظهر',
  settingsAppearanceSubtitle: 'اختر كيف يظهر EduScroll على جهازك.',
  settingsThemeSystem: 'النظام',
  settingsThemeSystemDesc: 'يتبع مظهر جهازك الفاتح أو الداكن تلقائياً.',
  settingsThemeLight: 'فاتح',
  settingsThemeLightDesc: 'خلفية بيضاء نظيفة مع تدرج EduScroll المميز.',
  settingsThemeDark: 'داكن',
  settingsThemeDarkDesc: 'مظهر داكن عميق ومريح لجلسات الدراسة المسائية.',
  settingsDataTitle: 'البيانات والتخزين',
  settingsDataDesc:
    'تُعالج ملفات PDF الخام في الذاكرة فقط ولا تُحفظ بشكل دائم. نحتفظ فقط ببيانات الدراسة المستخلصة والمقاطع المحفوظة وتفضيلات العرض المحلية.',
  settingsClearLocalPrefs: 'إعادة ضبط تفضيلات البحث والعرض المحلية',
  settingsClearedNotice: 'تم مسح التفضيلات المحلية.',
  settingsAboutTitle: 'حول EduScroll',
  settingsAboutDesc:
    'يحوّل EduScroll موادك التعليمية إلى خلاصة ممتعة من المقاطع القصيرة المرتبطة بمفاهيمك بالعربية والإنجليزية.',
  settingsVersionLabel: 'الإصدار',
  settingsSignOut: 'تسجيل الخروج',
  settingsNotifFeedReady: 'تنبيهات جاهزية الخلاصة التعليمية',
  settingsNotifStudyReminders: 'تذكيرات الدراسة اليومية',
  settingsNotifSavedUpdates: 'إنجازات المقاطع المحفوظة',
  settingsPrivacyHistory: 'إبقاء سجل التعلّم خاصاً على هذا الجهاز',
  settingsAutoPlayReels: 'تشغيل تلقائي لمقاطع الريلز',
  settingsHelpTitle: 'المساعدة والدعم',
  settingsHelpIntro: 'إجابات سريعة للاستفادة القصوى من EduScroll.',
  settingsInterests: 'اهتمامات التعلّم',

  prefsTitle: 'اهتمامات التعلّم والخلاصة',
  prefsSubtitle: 'خصّص خلاصة الاهتمامات والتوصيات التكيفية بما يناسب تخصصك الدراسي.',
  prefsSpecializationLabel: 'التخصص الأكاديمي',
  prefsSpecializationPlaceholder: 'اختر تخصصك الدراسي',
  prefsInterestsLabel: 'الاهتمامات المختارة',
  prefsPreferredTopicsLabel: 'مواضيع التعلّم المفضلة',
  prefsPreferredTopicsPlaceholder: 'أضف موضوعاً (مثل: فهارس SQL، الوراثة)...',
  prefsExcludedTopicsLabel: 'مواضيع مستبعدة',
  prefsExcludedTopicsPlaceholder: 'أضف موضوعاً لإخفائه من التوصيات...',
  prefsMaxDurationLabel: 'الحد الأقصى لمدة الفيديو القصير (حتى دقيقتين)',
  prefsLanguagesLabel: 'لغات الفيديو المفضلة',
  prefsDifficultyLabel: 'مستوى الصعوبة',
  prefsDifficultyAny: 'كل المستويات',
  prefsAdaptiveFallbackLabel: 'الانتقال التلقائي للاهتمامات عند نفاد فيديوهات الملف',
  prefsExcludeWatchedLabel: 'إخفاء الفيديوهات التي شاهدتها مسبقاً',
  prefsDiversityLabel: 'تنوع المواضيع في الخلاصة',
  prefsDiversityFocused: 'مركّز',
  prefsDiversityBalanced: 'متوازن',
  prefsDiversityHigh: 'تنوع عالٍ',
  prefsAddTagBtn: 'إضافة',
  prefsSaveBtn: 'حفظ التفضيلات',
  prefsSavedSuccess: 'تم حفظ تفضيلات التعلّم بنجاح.',
  prefsSetupTitle: 'اختر اهتماماتك التعليمية',
  prefsSetupSubtitle: 'اختر تخصصك أو مواضيعك المفضلة لتبدأ خلاصة الريلز مخصصة لك منذ المقطع الأول.',
  prefsSetupContinueBtn: 'حفظ ومشاهدة الريلز',
  prefsRequiredError: 'يرجى اختيار تخصص أو اهتمام أو موضوع واحد على الأقل للمتابعة.',

  feedModeDocument: 'من ملفك',
  feedModeInterests: 'اهتماماتك',
  feedModeEditInterests: 'تعديل الاهتمامات',
  feedModeBackToDocument: 'العودة للملف',
  feedModeDismiss: 'إغلاق',
  feedModeInterestEmptyTitle: 'خصّص خلاصة اهتماماتك',
  feedModeInterestEmptyDesc:
    'اختر تخصصك الأكاديمي واهتماماتك الدراسية، أو ارفع ملف PDF أو رابطاً تعليمياً لبدء مشاهدة المقاطع القصيرة.',
  videoNotInterested: 'غير مهتم',

  composerTitle: 'رفع مصدر',
  composerSubtitle: 'حوّل ملف PDF أو رابط صفحة ويب إلى خلاصة فيديوهات قصيرة.',
  composerTabUrl: 'رابط ويب',
  composerTabPdf: 'ملف PDF',
  composerTabSamples: 'مواضيع جاهزة',
  composerUrlLabel: 'رابط صفحة ويب',
  composerUrlPlaceholder: 'https://example.com',
  composerUrlHelper: 'صفحات ويب عامة (HTTP/HTTPS) تحتوي نصاً مقروءاً لا يقل عن 150 حرفاً.',
  composerUrlSubmit: 'متابعة',
  composerPdfDropTitle: 'ارفع ملف PDF',
  composerPdfDropSubtitle: 'حتى 10 ميجابايت و50 صفحة. تُعالج في الذاكرة فقط.',
  composerPdfOrUrl: 'أدخل رابط صفحة ويب',
  composerOrPasteLink: 'أو انسخ الرابط هنا',
  composerPdfSelected: 'الملف المختار',
  composerPdfSubmit: 'متابعة',
  composerSamplesHint: 'مقالات تعليمية مفتوحة المصدر بضغطة واحدة بالعربية والإنجليزية.',
  composerStartSample: 'ابدأ الخلاصة',
  composerSubmitting: 'جارٍ تحليل المصدر...',
  composerAnalyzingWait: 'جارٍ التحليل وتجهيز أول المقاطع...',
  composerCancelWait: 'إلغاء',
  composerSelectFileBtn: 'اختيار ملف',
  composerAnalyzePrimary: 'متابعة',
  composerContinueBtn: 'متابعة',
  composerLocalVaultBadge: 'يبقى ملفك مشفّراً محلياً على جهازك؛ تتم مزامنة المفاهيم المستخلصة بالذكاء الاصطناعي فقط.',
  composerLocalVaultSaved: 'تم التشفير والحفظ محلياً على جهازك (AES-GCM-256)',

  sessionsTitle: 'مصادر التعلم',
  sessionsSubtitle: 'ارجع إلى قراءاتك السابقة، أو صفِّ المفاهيم، أو احذف المصادر القديمة.',
  sessionsEmptyTitle: 'لا توجد مصادر تعليمية بعد',
  sessionsEmptyDesc: 'أرسل ملف PDF أو رابط مقال أو اختر مثالاً تعليمياً لإنشاء أول ملخص وخلاصة دراسية.',
  sessionsNewCta: 'رفع مصدر',
  sessionsOpen: 'فتح',
  sessionsDelete: 'حذف',
  sessionsDeleteConfirm: 'هل تريد حذف هذا المصدر؟ ستبقى المقاطع المحفوظة بأمان في المحفوظات.',
  sessionsConfirmDeleteBtn: 'حذف',
  sessionsCancelBtn: 'إلغاء',
  sessionsClipsCount: 'مقاطع',

  studyBackToSessions: 'العودة للخلاصة',
  studySummaryHeading: 'ملخص الدراسة',
  studyObjectivesHeading: 'أهداف التعلم',
  studyConceptsHeading: 'تصفية حسب المفهوم',
  studyAllConcepts: 'كل المفاهيم',
  studyFeedHeading: 'المقاطع التعليمية المقترحة',
  studyRefreshFeed: 'تحديث المقاطع',
  studyRetryPipeline: 'إعادة المحاولة',
  studyDeleteSession: 'حذف المصدر',
  studySourceLink: 'فتح المصدر الأصلي',
  studyProcessingTitle: 'جارٍ تجهيز خلاصتك التعليمية',
  studyProcessingSubtitle: 'قراءة المصدر، استخراج المفاهيم الرئيسية، وترتيب المقاطع التعليمية القصيرة.',
  studyStepExtract: 'قراءة المصدر',
  studyStepAnalyze: 'استخراج المحتوى',
  studyStepDiscover: 'تحديد المواضيع',
  studyStepRank: 'تجهيز التوصيات',
  studyFallbackNotice:
    'توفر أقل من 3 مقاطع عربية ضمن مدة 30 ثانية إلى 8 دقائق، لذا أُضيفت مقاطع مساندة بالإنجليزية وتم وسمها بوضوح.',
  studyDegradedBannerTitle: 'وضع الاكتشاف الجزئي',
  studyEmptyFeedTitle: 'لا توجد مقاطع مرتّبة لهذا العرض حالياً',
  studyEmptyFeedDesc:
    'ملخص الدراسة وأهداف التعلم واستعلامات البحث جاهزة. أزل تصفية المفهوم أو تحقق من إعدادات اكتشاف الفيديو.',
  studyFailedTitle: 'تعذّر إكمال المعالجة',
  studySearchQueriesHeading: 'استعلامات الاكتشاف',
  studyLoadingMore: 'جارٍ جلب مقاطع تعليمية جديدة...',
  studyLoadMoreBtn: 'جلب المزيد من المقاطع',
  studyEndOfFeed: 'وصلت إلى النهاية — تم تحميل جميع المقاطع المطابقة لهذا المصدر.',
  studyNewClipsAdded: 'مقاطع جديدة أُضيفت',

  videoPlayHere: 'مشاهدة المقطع',
  videoOpenYoutube: 'يوتيوب',
  videoFallbackBadge: 'مقطع إنجليزي مساند',
  videoLike: 'إعجاب',
  videoDislike: 'إخفاء',
  videoComplete: 'تمت المشاهدة',
  videoCompleted: 'شاهدت',
  videoSkip: 'تخطي',
  videoSave: 'حفظ',
  videoSaved: 'محفوظ',
  videoMatchLabel: 'الموضوع',

  savedTitle: 'مكتبة المحفوظات',
  savedSubtitle: 'تبقى المقاطع التعليمية المحفوظة متاحة هنا حتى بعد حذف المصدر الأصلي.',
  savedSearchPlaceholder: 'ابحث في المحفوظات بالعنوان أو الموضوع أو المصدر...',
  savedEmptyTitle: 'مكتبة المحفوظات فارغة',
  savedEmptyDesc: 'اضغط على «حفظ» لأي مقطع مفيد أثناء التصفح للرجوع إليه لاحقاً.',
  savedOriginLabel: 'من المصدر',
  savedOriginDeleted: 'تم حذف المصدر الأصلي',
  savedOpenOrigin: 'فتح المصدر',
  savedRemove: 'إزالة',

  accountTitle: 'الحساب',
  accountDisplayName: 'الاسم الظاهر',
  accountPreferredLang: 'لغة الواجهة المفضلة',
  accountSaveProfile: 'حفظ التغييرات',
  accountSavedSuccess: 'تم تحديث الملف الشخصي.',
  accountPasswordSection: 'تغيير كلمة المرور',
  accountCurrentPassword: 'كلمة المرور الحالية',
  accountNewPassword: 'كلمة المرور الجديدة',
  accountUpdatePassword: 'تحديث كلمة المرور',
  accountPasswordUpdated: 'تم تحديث كلمة المرور.',
  accountLogoutAll: 'تسجيل الخروج من جميع الأجهزة',
  accountClose: 'إغلاق',

  statusLabels: {
    QUEUED: 'في الانتظار',
    EXTRACTING: 'قراءة المصدر',
    ANALYZING: 'تحليل المفاهيم',
    DISCOVERING: 'اكتشاف المقاطع',
    RANKING: 'تجهيز الخلاصة',
    READY: 'جاهز',
    PARTIAL_DEGRADED: 'الملخص جاهز',
    FAILED: 'تعذّرت المعالجة',
  },
  difficultyLabels: {
    BEGINNER: 'تأسيسي',
    INTERMEDIATE: 'متوسط',
    ADVANCED: 'متقدم',
  },
  languageLabels: {
    en: 'الإنجليزية',
    ar: 'العربية',
    mixed: 'ثنائي اللغة',
  },
};

export const I18N: Record<Locale, Translations> = { en, ar };

export function getTranslations(locale: Locale): Translations {
  return I18N[locale] ?? I18N.en;
}
