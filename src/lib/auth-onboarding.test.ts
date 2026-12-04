import assert from 'node:assert/strict';
import test from 'node:test';
import type { UserProfile } from '../shared/contracts.ts';
import type { UserPreferenceProfile } from '../shared/recommendation/types.ts';
import {
  AUTH_USER_STORAGE_KEY,
  clearCachedAuthUser,
  hasSavedUserInterests,
  isOnboardingDone,
  loadCachedAuthUser,
  markOnboardingDone,
  ONBOARDING_DONE_STORAGE_KEY,
  resolveAuthFlowScreen,
  saveCachedAuthUser,
  type StorageLike,
} from './auth-onboarding.ts';

function createMemoryStorage(): StorageLike & { raw: Map<string, string> } {
  const raw = new Map<string, string>();
  return {
    raw,
    getItem: (key) => raw.get(key) ?? null,
    setItem: (key, value) => {
      raw.set(key, value);
    },
    removeItem: (key) => {
      raw.delete(key);
    },
  };
}

function makePreferences(overrides: Partial<UserPreferenceProfile> = {}): UserPreferenceProfile {
  return {
    userId: 'user-1',
    academicSpecialization: '',
    selectedInterests: [],
    preferredLearningTopics: [],
    excludedTopics: [],
    contentPreferences: {
      preferredLanguages: ['en'],
      preferredDifficulty: 'ANY',
      maxDurationSeconds: 120,
    },
    recommendationSettings: {
      adaptiveFallbackEnabled: true,
      diversityLevel: 'BALANCED',
      excludeWatchedVideos: false,
    },
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

test('saveCachedAuthUser persists only non-sensitive public fields and strips secrets', () => {
  const storage = createMemoryStorage();
  const dirtyInput = {
    id: 'u-123',
    email: 'learner@example.com',
    displayName: 'Eduscroll',
    preferredLocale: 'en',
    createdAt: '2026-01-01T00:00:00.000Z',
    password: 'SecretPassword123',
    passwordHash: 'deadbeef',
    refreshToken: 'rt-secret',
    accessToken: 'at-secret',
  } as unknown as UserProfile;

  saveCachedAuthUser(dirtyInput, storage);
  const serialized = storage.raw.get(AUTH_USER_STORAGE_KEY);
  assert.ok(serialized);
  assert.ok(!serialized.includes('SecretPassword123'));
  assert.ok(!serialized.includes('deadbeef'));
  assert.ok(!serialized.includes('rt-secret'));
  assert.ok(!serialized.includes('at-secret'));

  const loaded = loadCachedAuthUser(storage);
  assert.deepEqual(loaded, {
    id: 'u-123',
    email: 'learner@example.com',
    displayName: 'Eduscroll',
    preferredLocale: 'en',
    createdAt: '2026-01-01T00:00:00.000Z',
  });

  clearCachedAuthUser(storage);
  assert.equal(loadCachedAuthUser(storage), null);
});

test('onboarding completion persists "true" and accepts legacy "1"', () => {
  const storage = createMemoryStorage();
  assert.equal(isOnboardingDone(storage), false);

  markOnboardingDone(storage);
  assert.equal(storage.raw.get(ONBOARDING_DONE_STORAGE_KEY), 'true');
  assert.equal(isOnboardingDone(storage), true);

  storage.setItem(ONBOARDING_DONE_STORAGE_KEY, '1');
  assert.equal(isOnboardingDone(storage), true);
});

test('hasSavedUserInterests detects specialization, selected interests, or custom topics', () => {
  assert.equal(hasSavedUserInterests(null), false);
  assert.equal(hasSavedUserInterests(makePreferences()), false);
  assert.equal(hasSavedUserInterests(makePreferences({ academicSpecialization: 'cs' })), true);
  assert.equal(hasSavedUserInterests(makePreferences({ selectedInterests: ['AI'] })), true);
  assert.equal(hasSavedUserInterests(makePreferences({ preferredLearningTopics: ['SQL'] })), true);
});

test('resolveAuthFlowScreen enforces Storyboard -> Auth -> Interests -> Reels transitions', () => {
  const user: UserProfile = {
    id: 'u-1',
    email: 'learner@example.com',
    displayName: 'Eduscroll',
    preferredLocale: 'en',
    createdAt: '2026-01-01T00:00:00.000Z',
  };

  // First-time unauthenticated visitor
  assert.equal(
    resolveAuthFlowScreen({
      user: null,
      onboardingDone: false,
      isNewRegistration: false,
      preferences: null,
    }),
    'storyboard',
  );

  // Returning unauthenticated visitor
  assert.equal(
    resolveAuthFlowScreen({
      user: null,
      onboardingDone: true,
      isNewRegistration: false,
      preferences: null,
    }),
    'auth',
  );

  // Newly registered user goes straight to Interests Setup
  assert.equal(
    resolveAuthFlowScreen({
      user,
      onboardingDone: true,
      isNewRegistration: true,
      preferences: makePreferences(),
    }),
    'interests_setup',
  );

  // Returning user with saved interests lands directly on Reels
  assert.equal(
    resolveAuthFlowScreen({
      user,
      onboardingDone: true,
      isNewRegistration: false,
      preferences: makePreferences({ selectedInterests: ['Computer Science'] }),
    }),
    'reels',
  );
});
