import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildActivityItems,
  formatUserHandle,
  getUserInitials,
  groupAndFilterActivity,
} from './activity.js';
import {
  appendLocalComment,
  DEFAULT_LOCAL_SOCIAL_STATE,
  isChannelFollowed,
  toggleFollowedChannel,
} from './social-local.js';
import {
  buildReelsFeedKey,
  DEFAULT_REELS_PROGRESS,
  resolveRestoredReelIndex,
  updateReelsProgressState,
} from './reels-progress.js';
import { THEME_TOKENS, parseThemePreference, resolveEffectiveTheme } from './theme.js';

test('theme preference resolves Light as default and respects System/Dark', () => {
  assert.equal(parseThemePreference(null), 'light');
  assert.equal(parseThemePreference('invalid'), 'light');
  assert.equal(parseThemePreference('dark'), 'dark');
  assert.equal(parseThemePreference('system'), 'system');

  assert.equal(resolveEffectiveTheme('light', true), 'light');
  assert.equal(resolveEffectiveTheme('dark', false), 'dark');
  assert.equal(resolveEffectiveTheme('system', true), 'dark');
  assert.equal(resolveEffectiveTheme('system', false), 'light');
});

test('THEME_TOKENS defines exact Dark, Light, and Shared Accent tokens', () => {
  assert.equal(THEME_TOKENS.dark.appBg, '#0C0F14');
  assert.equal(THEME_TOKENS.dark.reelsCanvas, '#000000');
  assert.equal(THEME_TOKENS.dark.elevatedSurface, '#1E2126');
  assert.equal(THEME_TOKENS.dark.elevatedButton, '#26292E');
  assert.equal(THEME_TOKENS.dark.activeNavPill, '#2B2E35');
  assert.equal(THEME_TOKENS.dark.textPrimary, '#F5F6F7');
  assert.equal(THEME_TOKENS.dark.textSecondary, '#9AA0A6');
  assert.equal(THEME_TOKENS.dark.border, '#262A30');

  assert.equal(THEME_TOKENS.light.appBg, '#FFFFFF');
  assert.equal(THEME_TOKENS.light.reelsCanvas, '#000000');
  assert.equal(THEME_TOKENS.light.elevatedSurface, '#EFEFEF');
  assert.equal(THEME_TOKENS.light.elevatedButton, '#F3F4F6');
  assert.equal(THEME_TOKENS.light.activeNavPill, '#EBECEF');
  assert.equal(THEME_TOKENS.light.textPrimary, '#0C0F14');
  assert.equal(THEME_TOKENS.light.textSecondary, '#737373');
  assert.equal(THEME_TOKENS.light.border, '#DBDBDB');

  assert.equal(THEME_TOKENS.accents.like, '#FF3040');
  assert.equal(THEME_TOKENS.accents.notificationDot, '#FF3040');
  assert.equal(THEME_TOKENS.accents.link, '#0095F6');
  assert.equal(THEME_TOKENS.accents.verified, '#0095F6');
});

test('user profile helpers derive clean handle and monogram initials', () => {
  assert.equal(formatUserHandle('Amina.Hassan@university.edu'), '@amina.hassan');
  assert.equal(getUserInitials('Amina Hassan'), 'AH');
  assert.equal(getUserInitials('Samir'), 'SA');
  assert.equal(getUserInitials(''), 'ES');
});

test('local social helpers toggle channel follow cleanly and append sanitized comments', () => {
  const followed = toggleFollowedChannel(DEFAULT_LOCAL_SOCIAL_STATE, 'EduScroll Academy');
  assert.equal(isChannelFollowed(followed, 'eduscroll academy'), true);
  assert.equal(isChannelFollowed(followed, 'Other Channel'), false);

  const unfollowed = toggleFollowedChannel(followed, 'EduScroll Academy');
  assert.equal(isChannelFollowed(unfollowed, 'EduScroll Academy'), false);

  const commented = appendLocalComment(
    unfollowed,
    'vid-1',
    'Amina',
    '  Great breakdown of light reactions!  ',
    '2026-11-30T10:00:00.000Z',
  );
  assert.equal(commented.commentsByVideo['vid-1']?.length, 1);
  assert.equal(
    commented.commentsByVideo['vid-1']?.[0]?.text,
    'Great breakdown of light reactions!',
  );

  // Blank comments are ignored
  const unchanged = appendLocalComment(commented, 'vid-1', 'Amina', '   ');
  assert.equal(unchanged.commentsByVideo['vid-1']?.length, 1);
});

test('activity builder groups real sessions and saved videos into Today vs Earlier and filters accurately', () => {
  const now = Date.UTC(2026, 10, 29, 15, 0, 0);
  const twoHoursAgo = new Date(now - 2 * 3_600_000).toISOString();
  const threeDaysAgo = new Date(now - 3 * 86_400_000).toISOString();

  const items = buildActivityItems({
    sessions: [
      {
        id: 's1',
        sourceId: 'src1',
        sourceType: 'SAMPLE',
        sourceTitle: 'Photosynthesis',
        sourceUrl: null,
        status: 'READY',
        language: 'en',
        topic: 'Photosynthesis',
        recommendationCount: 12,
        degradedReason: null,
        errorCode: null,
        errorMessage: null,
        createdAt: twoHoursAgo,
        updatedAt: twoHoursAgo,
        lastRefreshedAt: null,
      },
    ],
    savedVideos: [
      {
        id: 'sv1',
        videoId: 'v1',
        originSessionId: 's1',
        preservedSourceTitle: 'Photosynthesis',
        preservedTopicLabel: 'Calvin Cycle',
        savedAt: threeDaysAgo,
        video: {
          id: 'v1',
          provider: 'YOUTUBE',
          externalVideoId: 'abcdefghijk',
          title: 'Calvin Cycle Explained',
          description: 'Desc',
          channelId: 'ch1',
          channelTitle: 'BioLab',
          thumbnailUrl: 'https://example.com/t.jpg',
          durationSeconds: 180,
          language: 'en',
          publishedAt: threeDaysAgo,
          viewCount: 1000,
          embeddable: true,
          externalUrl: 'https://youtu.be/abcdefghijk',
          cachedAt: threeDaysAgo,
        },
        viewerState: {
          isSaved: true,
          reaction: 'NONE',
          isCompleted: false,
          watchCount: 1,
          skipCount: 0,
        },
      },
    ],
    recommendations: [],
  });

  const all = groupAndFilterActivity(items, 'all', now);
  assert.equal(all.today.length, 1);
  assert.equal(all.today[0]?.id, 'session-s1');
  assert.equal(all.earlier.length, 1);
  assert.equal(all.earlier[0]?.id, 'saved-sv1');

  const onlySaved = groupAndFilterActivity(items, 'saved', now);
  assert.equal(onlySaved.today.length, 0);
  assert.equal(onlySaved.earlier.length, 1);
});

test('reels progress persists last watched video per feed key and restores exact video even if list reorders', () => {
  const keyDoc = buildReelsFeedKey('DOCUMENT_MODE', 'sess-1', null);
  const keyInterest = buildReelsFeedKey('INTEREST_MODE', null, null);
  assert.equal(keyDoc, 'DOCUMENT_MODE:sess-1:all');
  assert.equal(keyInterest, 'INTEREST_MODE:interest:all');

  let state = updateReelsProgressState(DEFAULT_REELS_PROGRESS, {
    feedMode: 'DOCUMENT_MODE',
    sessionId: 'sess-1',
    concept: null,
    index: 3,
    videoId: 'vid-4',
    now: 1000,
  });
  assert.equal(state.lastFeedMode, 'DOCUMENT_MODE');
  assert.equal(state.positionsByFeedKey[keyDoc]?.index, 3);
  assert.equal(state.positionsByFeedKey[keyDoc]?.videoId, 'vid-4');

  // Restores exact video by ID even if new videos shifted its index
  assert.equal(
    resolveRestoredReelIndex(['vid-0', 'vid-1', 'vid-2', 'vid-3', 'vid-4', 'vid-5'], state.positionsByFeedKey[keyDoc]),
    4,
  );

  // Falls back to clamped index if saved video was hidden/removed
  assert.equal(
    resolveRestoredReelIndex(['vid-a', 'vid-b'], state.positionsByFeedKey[keyDoc]),
    1,
  );

  // Separate feed mode tracks its own position independently
  state = updateReelsProgressState(state, {
    feedMode: 'INTEREST_MODE',
    sessionId: null,
    concept: null,
    index: 2,
    videoId: 'int-3',
    now: 2000,
  });
  assert.equal(state.lastFeedMode, 'INTEREST_MODE');
  assert.equal(state.positionsByFeedKey[keyDoc]?.videoId, 'vid-4');
  assert.equal(state.positionsByFeedKey[keyInterest]?.videoId, 'int-3');
});

