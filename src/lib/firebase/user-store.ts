import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import {
  type FirestoreAnalyzedDocumentPayload,
  type FirestoreFeedbackPayload,
  type FirestoreSavedVideoPayload,
  type FirestoreStudySessionPayload,
  type FirestoreUserProfilePayload,
  sanitizeAnalyzedDocumentForFirestore,
  sanitizeFeedbackForFirestore,
  sanitizeFirestoreId,
  sanitizeSavedVideoForFirestore,
  sanitizeSessionForFirestore,
  sanitizeUserProfileForFirestore,
} from '../../shared/firestore-sanitizer.ts';
import {
  getFirebaseAuthInstance,
  getFirebaseDbInstance,
  handleFirestoreError,
  OperationType,
} from './client.js';

export interface HydratedFirestoreUserProfile extends FirestoreUserProfilePayload {
  createdAt?: unknown;
  updatedAt?: unknown;
  lastLoginAt?: unknown;
}

export interface FirestoreSyncOptions {
  /**
   * When true (used for best-effort client mirrors when the server already persisted
   * or when a user has not yet published `firestore.rules` in Firebase Console),
   * permission-denied errors degrade safely with a single warning instead of throwing
   * an unhandled `console.error`.
   */
  silentOnPermissionDenied?: boolean;
}

let permissionWarningLogged = false;

function isPermissionDeniedError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const code = 'code' in error ? String((error as { code?: unknown }).code ?? '') : '';
  const msg = error instanceof Error ? error.message : String(error);
  return (
    code === 'permission-denied' ||
    code === 'unavailable' ||
    code === 'failed-precondition' ||
    /missing or insufficient permissions|client is offline|could not reach cloud firestore/i.test(msg)
  );
}

function warnRulesNotPublishedOnce(path: string): void {
  if (permissionWarningLogged) return;
  permissionWarningLogged = true;
  console.warn(
    `[EduScroll] Cloud Firestore direct client sync skipped for "${path}" (backend sync remains active). Verify Firestore is enabled and firestore.rules is published in Firebase Console if you want direct browser sync.`,
  );
}

export async function getFirestoreUserProfile(uid: string): Promise<HydratedFirestoreUserProfile | null> {
  const db = getFirebaseDbInstance();
  if (!db) return null;
  const safeUid = sanitizeFirestoreId(uid);
  const path = `users/${safeUid}`;
  try {
    const snap = await getDoc(doc(db, 'users', safeUid));
    if (!snap.exists()) return null;
    return snap.data() as HydratedFirestoreUserProfile;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function upsertFirestoreUserProfile(
  profile: Record<string, unknown>,
  options: FirestoreSyncOptions = {},
): Promise<FirestoreUserProfilePayload | null> {
  const db = getFirebaseDbInstance();
  const auth = getFirebaseAuthInstance();
  if (!db || !auth?.currentUser) return null;

  // Always scope client Firestore writes to the authenticated Firebase UID
  const activeUid = auth.currentUser.uid;
  const sanitized = sanitizeUserProfileForFirestore({ ...profile, uid: activeUid });
  const ref = doc(db, 'users', sanitized.uid);
  const path = `users/${sanitized.uid}`;

  try {
    const existing = await getDoc(ref);
    if (existing.exists()) {
      const prev = existing.data() as Partial<HydratedFirestoreUserProfile>;
      const mergedInterests =
        sanitized.interests.length > 0
          ? sanitized.interests
          : Array.isArray(prev.interests)
            ? prev.interests
            : [];
      const mergedOnboarding = Boolean(prev.onboardingCompleted || sanitized.onboardingCompleted);
      await updateDoc(ref, {
        displayName: sanitized.displayName,
        photoURL: sanitized.photoURL,
        locale: sanitized.locale,
        onboardingCompleted: mergedOnboarding,
        interests: mergedInterests,
        ...(sanitized.interestWeights ? { interestWeights: sanitized.interestWeights } : {}),
        updatedAt: serverTimestamp(),
        lastLoginAt: serverTimestamp(),
      });
      return {
        ...sanitized,
        interests: mergedInterests,
        onboardingCompleted: mergedOnboarding,
      };
    }

    await setDoc(ref, {
      ...sanitized,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      lastLoginAt: serverTimestamp(),
    });
    return sanitized;
  } catch (error) {
    if (options.silentOnPermissionDenied && isPermissionDeniedError(error)) {
      warnRulesNotPublishedOnce(path);
      return null;
    }
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function saveFirestoreUserInterests(
  uid: string,
  interests: string[],
  onboardingCompleted = true,
  interestWeights?: Record<string, number>,
  options: FirestoreSyncOptions = {},
): Promise<void> {
  const db = getFirebaseDbInstance();
  const auth = getFirebaseAuthInstance();
  if (!db || !auth?.currentUser) return;

  // Always use active Firebase UID to satisfy `request.auth.uid == uid`
  const safeUid = sanitizeFirestoreId(auth.currentUser.uid || uid);
  const sanitized = sanitizeUserProfileForFirestore({
    uid: safeUid,
    email: auth.currentUser.email ?? 'sync@placeholder.local',
    displayName: auth.currentUser.displayName ?? 'Learner',
    photoURL: auth.currentUser.photoURL ?? null,
    authProvider:
      auth.currentUser.providerData?.some((p) => p.providerId === 'google.com')
        ? 'google'
        : 'password',
    locale: 'en',
    onboardingCompleted,
    interests,
    interestWeights,
  });
  const ref = doc(db, 'users', safeUid);
  const path = `users/${safeUid}`;
  try {
    const existing = await getDoc(ref);
    if (existing.exists()) {
      await updateDoc(ref, {
        interests: sanitized.interests,
        onboardingCompleted: sanitized.onboardingCompleted,
        ...(sanitized.interestWeights ? { interestWeights: sanitized.interestWeights } : {}),
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        ...sanitized,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        lastLoginAt: serverTimestamp(),
      });
    }
  } catch (error) {
    if (options.silentOnPermissionDenied && isPermissionDeniedError(error)) {
      warnRulesNotPublishedOnce(path);
      return;
    }
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

/**
 * Persists ONLY post-AI-analysis document metadata to `users/{uid}/analyzedDocuments/{docId}`.
 * Strict serializer strips any rawText/buffer/fileData/base64 before touching Firestore.
 */
export async function saveAnalyzedDocumentToFirestore(
  uid: string,
  rawDoc: Record<string, unknown>,
): Promise<FirestoreAnalyzedDocumentPayload | null> {
  const db = getFirebaseDbInstance();
  if (!db) return null;

  const safeUid = sanitizeFirestoreId(uid);
  const sanitized = sanitizeAnalyzedDocumentForFirestore(rawDoc);
  const path = `users/${safeUid}/analyzedDocuments/${sanitized.docId}`;
  const ref = doc(db, 'users', safeUid, 'analyzedDocuments', sanitized.docId);

  try {
    const existing = await getDoc(ref);
    if (existing.exists()) {
      await updateDoc(ref, {
        ...sanitized,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        ...sanitized,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    return sanitized;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function listAnalyzedDocumentsFromFirestore(
  uid: string,
  maxCount = 25,
): Promise<FirestoreAnalyzedDocumentPayload[]> {
  const db = getFirebaseDbInstance();
  if (!db) return [];
  const safeUid = sanitizeFirestoreId(uid);
  const path = `users/${safeUid}/analyzedDocuments`;
  try {
    const q = query(
      collection(db, 'users', safeUid, 'analyzedDocuments'),
      orderBy('createdAt', 'desc'),
      limit(Math.max(1, Math.min(50, maxCount))),
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data() as FirestoreAnalyzedDocumentPayload);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function saveStudySessionToFirestore(
  uid: string,
  rawSession: Record<string, unknown>,
): Promise<FirestoreStudySessionPayload | null> {
  const db = getFirebaseDbInstance();
  if (!db) return null;
  const safeUid = sanitizeFirestoreId(uid);
  const sanitized = sanitizeSessionForFirestore(rawSession);
  const path = `users/${safeUid}/sessions/${sanitized.sessionId}`;
  const ref = doc(db, 'users', safeUid, 'sessions', sanitized.sessionId);

  try {
    const existing = await getDoc(ref);
    if (existing.exists()) {
      await updateDoc(ref, {
        ...sanitized,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        ...sanitized,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    return sanitized;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function syncSavedVideoToFirestore(
  uid: string,
  rawSaved: Record<string, unknown>,
): Promise<void> {
  const db = getFirebaseDbInstance();
  if (!db) return;
  const safeUid = sanitizeFirestoreId(uid);
  const sanitized = sanitizeSavedVideoForFirestore(rawSaved);
  const path = `users/${safeUid}/savedVideos/${sanitized.videoKey}`;
  const ref = doc(db, 'users', safeUid, 'savedVideos', sanitized.videoKey);

  try {
    if (!sanitized.isSaved) {
      await deleteDoc(ref);
      return;
    }
    const existing = await getDoc(ref);
    if (existing.exists()) {
      await updateDoc(ref, {
        ...sanitized,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        ...sanitized,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function syncFeedbackToFirestore(
  uid: string,
  rawFeedback: Record<string, unknown>,
): Promise<void> {
  const db = getFirebaseDbInstance();
  if (!db) return;
  const safeUid = sanitizeFirestoreId(uid);
  const sanitized = sanitizeFeedbackForFirestore(rawFeedback);
  const path = `users/${safeUid}/feedback/${sanitized.videoKey}`;
  const ref = doc(db, 'users', safeUid, 'feedback', sanitized.videoKey);

  try {
    const existing = await getDoc(ref);
    if (existing.exists()) {
      await updateDoc(ref, {
        ...sanitized,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        ...sanitized,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}
