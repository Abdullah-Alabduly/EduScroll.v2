import type { UserProfile } from '../shared/contracts.js';
import type { UserPreferenceProfile } from '../shared/recommendation/index.js';

export const AUTH_USER_STORAGE_KEY = 'eduscroll_auth_user';
export const ONBOARDING_DONE_STORAGE_KEY = 'eduscroll_onboarding_done';

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export type AuthFlowScreen = 'storyboard' | 'auth' | 'interests_setup' | 'reels';

function getBrowserStorage(storage?: StorageLike | null): StorageLike | null {
  if (storage !== undefined) return storage;
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

/**
 * Strips any unexpected fields and returns strictly non-sensitive public profile fields.
 */
export function sanitizePublicUserProfile(input: unknown): UserProfile | null {
  if (!input || typeof input !== 'object') return null;
  const candidate = input as Record<string, unknown>;
  if (
    typeof candidate.id !== 'string' ||
    !candidate.id.trim() ||
    typeof candidate.email !== 'string' ||
    !candidate.email.trim() ||
    typeof candidate.displayName !== 'string' ||
    !candidate.displayName.trim()
  ) {
    return null;
  }
  const preferredLocale = candidate.preferredLocale === 'ar' ? 'ar' : 'en';
  const createdAt =
    typeof candidate.createdAt === 'string' && candidate.createdAt.trim()
      ? candidate.createdAt
      : new Date(0).toISOString();

  return {
    id: candidate.id,
    email: candidate.email,
    displayName: candidate.displayName,
    preferredLocale,
    createdAt,
  };
}

export function loadCachedAuthUser(storage?: StorageLike | null): UserProfile | null {
  const target = getBrowserStorage(storage);
  if (!target) return null;
  try {
    const raw = target.getItem(AUTH_USER_STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return sanitizePublicUserProfile(parsed);
  } catch {
    return null;
  }
}

export function saveCachedAuthUser(user: UserProfile, storage?: StorageLike | null): void {
  const target = getBrowserStorage(storage);
  if (!target) return;
  const safeProfile = sanitizePublicUserProfile(user);
  if (!safeProfile) return;
  try {
    target.setItem(AUTH_USER_STORAGE_KEY, JSON.stringify(safeProfile));
  } catch {
    // Ignore storage quota errors
  }
}

export function clearCachedAuthUser(storage?: StorageLike | null): void {
  const target = getBrowserStorage(storage);
  if (!target) return;
  try {
    target.removeItem(AUTH_USER_STORAGE_KEY);
  } catch {
    // Ignore storage unavailability
  }
}

export function isOnboardingDone(storage?: StorageLike | null): boolean {
  const target = getBrowserStorage(storage);
  if (!target) return false;
  try {
    const val = target.getItem(ONBOARDING_DONE_STORAGE_KEY);
    return val === 'true' || val === '1';
  } catch {
    return false;
  }
}

export function markOnboardingDone(storage?: StorageLike | null): void {
  const target = getBrowserStorage(storage);
  if (!target) return;
  try {
    target.setItem(ONBOARDING_DONE_STORAGE_KEY, 'true');
  } catch {
    // Ignore storage unavailability
  }
}

export function hasSavedUserInterests(
  preferences: UserPreferenceProfile | null | undefined,
): boolean {
  if (!preferences) return false;
  return (
    preferences.selectedInterests.length > 0 ||
    preferences.preferredLearningTopics.length > 0 ||
    preferences.academicSpecialization.trim().length > 0
  );
}

export function resolveAuthFlowScreen(params: {
  user: UserProfile | null;
  onboardingDone: boolean;
  isNewRegistration: boolean;
  preferences: UserPreferenceProfile | null | undefined;
}): AuthFlowScreen {
  if (!params.user) {
    return params.onboardingDone ? 'auth' : 'storyboard';
  }
  if (params.isNewRegistration || !hasSavedUserInterests(params.preferences)) {
    return 'interests_setup';
  }
  return 'reels';
}
