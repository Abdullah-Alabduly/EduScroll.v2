import type { Request } from 'express';
import { type App, cert, getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { FieldValue, type Firestore, getFirestore } from 'firebase-admin/firestore';
import {
  type FirestoreAnalyzedDocumentPayload,
  type FirestoreAuthProvider,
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
} from '../../../src/shared/firestore-sanitizer.ts';
import { logStructured, redactSensitiveText } from '../shared.ts';

export interface VerifiedFirebaseUser {
  uid: string;
  email: string;
  name: string;
  picture: string | null;
  authProvider: FirestoreAuthProvider;
  emailVerified: boolean;
}

export interface FirebaseAdminConfigStatus {
  configured: boolean;
  mode: 'service_account' | 'adc' | 'unconfigured';
  projectId: string | null;
}

const FIREBASE_ADMIN_TIMEOUT_MS = 8_000;

async function withFirebaseTimeout<T>(promise: Promise<T>, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`FIREBASE_TIMEOUT:${label}`)), FIREBASE_ADMIN_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Safely unescapes literal `\n` sequences in PEM private keys stored in `.env` or secret managers.
 */
export function normalizeFirebasePrivateKey(raw?: string | null): string {
  if (!raw) return '';
  let trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    trimmed = trimmed.slice(1, -1);
  }
  return trimmed.replace(/\\n/g, '\n').trim();
}

export function getFirebaseAdminConfigStatus(
  env: Record<string, string | undefined> = process.env,
): FirebaseAdminConfigStatus {
  const projectId = (env.FIREBASE_PROJECT_ID || env.VITE_FIREBASE_PROJECT_ID || '').trim() || null;
  const clientEmail = (env.FIREBASE_CLIENT_EMAIL || '').trim();
  const privateKey = normalizeFirebasePrivateKey(env.FIREBASE_PRIVATE_KEY);

  if (projectId && clientEmail && privateKey) {
    return { configured: true, mode: 'service_account', projectId };
  }

  // On Cloud Run / GCE with Application Default Credentials when projectId is set
  const hasAdcHint = Boolean(env.GOOGLE_APPLICATION_CREDENTIALS?.trim() || env.K_SERVICE?.trim());
  if (projectId && hasAdcHint) {
    return { configured: true, mode: 'adc', projectId };
  }

  return { configured: false, mode: 'unconfigured', projectId };
}

let cachedAdminApp: App | null = null;
let cachedAdminDb: Firestore | null = null;
let initFailed = false;

function getOrInitializeAdminApp(): App | null {
  if (initFailed) return null;
  if (cachedAdminApp) return cachedAdminApp;

  const status = getFirebaseAdminConfigStatus();
  if (!status.configured || !status.projectId) {
    return null;
  }

  try {
    if (getApps().length > 0) {
      cachedAdminApp = getApp();
      return cachedAdminApp;
    }

    if (status.mode === 'service_account') {
      const clientEmail = (process.env.FIREBASE_CLIENT_EMAIL || '').trim();
      const privateKey = normalizeFirebasePrivateKey(process.env.FIREBASE_PRIVATE_KEY);
      cachedAdminApp = initializeApp({
        credential: cert({
          projectId: status.projectId,
          clientEmail,
          privateKey,
        }),
        projectId: status.projectId,
      });
    } else {
      cachedAdminApp = initializeApp({
        projectId: status.projectId,
      });
    }

    logStructured('info', 'firebase.admin_initialized', {
      mode: status.mode,
      projectId: status.projectId,
    });
    return cachedAdminApp;
  } catch (err) {
    initFailed = true;
    logStructured('warn', 'firebase.admin_init_skipped', {
      mode: status.mode,
      error: redactSensitiveText(err instanceof Error ? err.message : 'unknown', 180),
    });
    return null;
  }
}

function getOrInitializeAdminFirestore(): Firestore | null {
  if (cachedAdminDb) return cachedAdminDb;
  const app = getOrInitializeAdminApp();
  if (!app) return null;
  try {
    const databaseId = (process.env.FIREBASE_DATABASE_ID || '').trim();
    cachedAdminDb =
      databaseId && databaseId !== '(default)'
        ? getFirestore(app, databaseId)
        : getFirestore(app);
    return cachedAdminDb;
  } catch (err) {
    logStructured('warn', 'firebase.firestore_init_failed', {
      error: redactSensitiveText(err instanceof Error ? err.message : 'unknown', 180),
    });
    return null;
  }
}

export function extractBearerToken(req: Pick<Request, 'headers'>): string | null {
  const header = req.headers.authorization;
  if (typeof header === 'string' && header.startsWith('Bearer ')) {
    const token = header.slice(7).trim();
    return token || null;
  }
  return null;
}

/**
 * Verifies a Firebase ID token with revocation checking (`checkRevoked: true`).
 * Returns `null` safely if Firebase Admin is unconfigured or the token is invalid/revoked.
 */
export async function verifyFirebaseIdToken(idToken: string): Promise<VerifiedFirebaseUser | null> {
  const trimmed = idToken.trim();
  // Firebase ID tokens are 3-segment JWTs; avoid calling Admin SDK on 2-segment local HMAC tokens
  if (!trimmed || trimmed.split('.').length !== 3) {
    return null;
  }

  const app = getOrInitializeAdminApp();
  if (!app) return null;

  try {
    const decoded = await withFirebaseTimeout(
      getAuth(app).verifyIdToken(trimmed, true),
      'verifyIdToken',
    );
    const providerRaw = String(decoded.firebase?.sign_in_provider ?? '');
    const authProvider: FirestoreAuthProvider =
      providerRaw === 'google.com' ? 'google' : 'password';
    const email = typeof decoded.email === 'string' ? decoded.email.trim().toLowerCase() : '';
    const fallbackName = email ? email.split('@')[0] || 'Learner' : 'Learner';
    const name =
      typeof decoded.name === 'string' && decoded.name.trim()
        ? decoded.name.trim()
        : fallbackName;
    const picture =
      typeof decoded.picture === 'string' && /^https?:\/\//i.test(decoded.picture.trim())
        ? decoded.picture.trim()
        : null;

    return {
      uid: decoded.uid,
      email,
      name,
      picture,
      authProvider,
      emailVerified: Boolean(decoded.email_verified),
    };
  } catch (err) {
    logStructured('warn', 'firebase.id_token_rejected', {
      error: redactSensitiveText(err instanceof Error ? err.message : 'invalid_token', 160),
    });
    return null;
  }
}

/**
 * Express helper that extracts `Authorization: Bearer <idToken>` and verifies it via Firebase Admin.
 */
export async function verifyFirebaseBearerToken(
  req: Pick<Request, 'headers'>,
): Promise<VerifiedFirebaseUser | null> {
  const token = extractBearerToken(req);
  if (!token) return null;
  return verifyFirebaseIdToken(token);
}

export interface HydratedAdminUserProfile extends FirestoreUserProfilePayload {
  createdAt?: unknown;
  updatedAt?: unknown;
  lastLoginAt?: unknown;
}

/**
 * Server-side Firestore Admin helper enforcing strict sanitization (ZERO raw files/text)
 * and safe degradation when Firebase Admin credentials are not configured.
 */
export const firestoreAdmin = {
  isAvailable(): boolean {
    return getOrInitializeAdminFirestore() !== null;
  },

  getDb(): Firestore | null {
    return getOrInitializeAdminFirestore();
  },

  async getUserProfile(uid: string): Promise<HydratedAdminUserProfile | null> {
    const db = getOrInitializeAdminFirestore();
    if (!db) return null;
    try {
      const safeUid = sanitizeFirestoreId(uid);
      const snap = await withFirebaseTimeout(db.collection('users').doc(safeUid).get(), 'getUserProfile');
      if (!snap.exists) return null;
      return snap.data() as HydratedAdminUserProfile;
    } catch (err) {
      logStructured('warn', 'firebase.admin_get_user_failed', {
        uid,
        error: redactSensitiveText(err instanceof Error ? err.message : 'unknown', 160),
      });
      return null;
    }
  },

  async upsertUserProfile(
    uid: string,
    input: Record<string, unknown>,
  ): Promise<FirestoreUserProfilePayload | null> {
    const db = getOrInitializeAdminFirestore();
    if (!db) return null;
    try {
      const sanitized = sanitizeUserProfileForFirestore({ ...input, uid });
      const ref = db.collection('users').doc(sanitized.uid);
      const existing = await withFirebaseTimeout(ref.get(), 'upsertUserProfile.get');
      const now = FieldValue.serverTimestamp();

      if (existing.exists) {
        const prev = existing.data() as Partial<HydratedAdminUserProfile>;
        const mergedInterests =
          sanitized.interests.length > 0
            ? sanitized.interests
            : Array.isArray(prev.interests)
              ? prev.interests
              : [];
        const mergedOnboarding = Boolean(prev.onboardingCompleted || sanitized.onboardingCompleted);

        await withFirebaseTimeout(
          ref.set(
            {
              uid: sanitized.uid,
              email: sanitized.email || prev.email || '',
              displayName: sanitized.displayName || prev.displayName || 'Learner',
              photoURL: sanitized.photoURL ?? prev.photoURL ?? null,
              authProvider: sanitized.authProvider,
              locale: sanitized.locale,
              onboardingCompleted: mergedOnboarding,
              interests: mergedInterests,
              ...(sanitized.interestWeights ? { interestWeights: sanitized.interestWeights } : {}),
              updatedAt: now,
              lastLoginAt: now,
            },
            { merge: true },
          ),
          'upsertUserProfile.merge',
        );

        return {
          ...sanitized,
          interests: mergedInterests,
          onboardingCompleted: mergedOnboarding,
        };
      }

      await withFirebaseTimeout(
        ref.set({
          ...sanitized,
          createdAt: now,
          updatedAt: now,
          lastLoginAt: now,
        }),
        'upsertUserProfile.create',
      );
      return sanitized;
    } catch (err) {
      logStructured('warn', 'firebase.admin_upsert_user_failed', {
        uid,
        error: redactSensitiveText(err instanceof Error ? err.message : 'unknown', 160),
      });
      return null;
    }
  },

  async updateUserInterests(
    uid: string,
    interests: string[],
    onboardingCompleted = true,
    interestWeights?: Record<string, number>,
  ): Promise<boolean> {
    const db = getOrInitializeAdminFirestore();
    if (!db) return false;
    try {
      const safeUid = sanitizeFirestoreId(uid);
      const sanitized = sanitizeUserProfileForFirestore({
        uid: safeUid,
        email: 'sync@placeholder.local',
        displayName: 'Learner',
        photoURL: null,
        authProvider: 'password',
        locale: 'en',
        onboardingCompleted,
        interests,
        interestWeights,
      });
      const ref = db.collection('users').doc(safeUid);
      const existing = await withFirebaseTimeout(ref.get(), 'updateUserInterests.get');
      const now = FieldValue.serverTimestamp();
      if (existing.exists) {
        await withFirebaseTimeout(
          ref.set(
            {
              uid: safeUid,
              interests: sanitized.interests,
              onboardingCompleted: sanitized.onboardingCompleted,
              ...(sanitized.interestWeights ? { interestWeights: sanitized.interestWeights } : {}),
              updatedAt: now,
            },
            { merge: true },
          ),
          'updateUserInterests.merge',
        );
      } else {
        await withFirebaseTimeout(
          ref.set({
            ...sanitized,
            createdAt: now,
            updatedAt: now,
            lastLoginAt: now,
          }),
          'updateUserInterests.create',
        );
      }
      return true;
    } catch (err) {
      logStructured('warn', 'firebase.admin_update_interests_failed', {
        uid,
        error: redactSensitiveText(err instanceof Error ? err.message : 'unknown', 160),
      });
      return false;
    }
  },

  /**
   * Persists ONLY post-AI-analysis metadata to `users/{uid}/analyzedDocuments/{docId}`.
   * All raw file buffers, Base64 blobs, and full document raw text are strictly stripped.
   */
  async saveAnalyzedDocument(
    uid: string,
    rawDoc: Record<string, unknown>,
  ): Promise<FirestoreAnalyzedDocumentPayload | null> {
    const db = getOrInitializeAdminFirestore();
    if (!db) return null;
    try {
      const safeUid = sanitizeFirestoreId(uid);
      const sanitized = sanitizeAnalyzedDocumentForFirestore(rawDoc);
      const ref = db
        .collection('users')
        .doc(safeUid)
        .collection('analyzedDocuments')
        .doc(sanitized.docId);

      const existing = await withFirebaseTimeout(ref.get(), 'saveAnalyzedDocument.get');
      const now = FieldValue.serverTimestamp();
      if (existing.exists) {
        await withFirebaseTimeout(
          ref.set({ ...sanitized, updatedAt: now }, { merge: true }),
          'saveAnalyzedDocument.merge',
        );
      } else {
        await withFirebaseTimeout(
          ref.set({ ...sanitized, createdAt: now, updatedAt: now }),
          'saveAnalyzedDocument.create',
        );
      }
      return sanitized;
    } catch (err) {
      logStructured('warn', 'firebase.admin_save_analyzed_doc_failed', {
        uid,
        error: redactSensitiveText(err instanceof Error ? err.message : 'unknown', 160),
      });
      return null;
    }
  },

  async saveStudySession(
    uid: string,
    rawSession: Record<string, unknown>,
  ): Promise<FirestoreStudySessionPayload | null> {
    const db = getOrInitializeAdminFirestore();
    if (!db) return null;
    try {
      const safeUid = sanitizeFirestoreId(uid);
      const sanitized = sanitizeSessionForFirestore(rawSession);
      const ref = db
        .collection('users')
        .doc(safeUid)
        .collection('sessions')
        .doc(sanitized.sessionId);

      const existing = await withFirebaseTimeout(ref.get(), 'saveStudySession.get');
      const now = FieldValue.serverTimestamp();
      if (existing.exists) {
        await withFirebaseTimeout(
          ref.set({ ...sanitized, updatedAt: now }, { merge: true }),
          'saveStudySession.merge',
        );
      } else {
        await withFirebaseTimeout(
          ref.set({ ...sanitized, createdAt: now, updatedAt: now }),
          'saveStudySession.create',
        );
      }
      return sanitized;
    } catch (err) {
      logStructured('warn', 'firebase.admin_save_session_failed', {
        uid,
        error: redactSensitiveText(err instanceof Error ? err.message : 'unknown', 160),
      });
      return null;
    }
  },

  async syncSavedVideo(
    uid: string,
    rawSaved: Record<string, unknown>,
  ): Promise<FirestoreSavedVideoPayload | null> {
    const db = getOrInitializeAdminFirestore();
    if (!db) return null;
    try {
      const safeUid = sanitizeFirestoreId(uid);
      const sanitized = sanitizeSavedVideoForFirestore(rawSaved);
      const ref = db
        .collection('users')
        .doc(safeUid)
        .collection('savedVideos')
        .doc(sanitized.videoKey);

      if (!sanitized.isSaved) {
        await withFirebaseTimeout(ref.delete(), 'syncSavedVideo.delete');
        return sanitized;
      }

      const existing = await withFirebaseTimeout(ref.get(), 'syncSavedVideo.get');
      const now = FieldValue.serverTimestamp();
      if (existing.exists) {
        await withFirebaseTimeout(
          ref.set({ ...sanitized, updatedAt: now }, { merge: true }),
          'syncSavedVideo.merge',
        );
      } else {
        await withFirebaseTimeout(
          ref.set({ ...sanitized, createdAt: now, updatedAt: now }),
          'syncSavedVideo.create',
        );
      }
      return sanitized;
    } catch (err) {
      logStructured('warn', 'firebase.admin_sync_saved_video_failed', {
        uid,
        error: redactSensitiveText(err instanceof Error ? err.message : 'unknown', 160),
      });
      return null;
    }
  },

  async syncFeedback(
    uid: string,
    rawFeedback: Record<string, unknown>,
  ): Promise<FirestoreFeedbackPayload | null> {
    const db = getOrInitializeAdminFirestore();
    if (!db) return null;
    try {
      const safeUid = sanitizeFirestoreId(uid);
      const sanitized = sanitizeFeedbackForFirestore(rawFeedback);
      const ref = db
        .collection('users')
        .doc(safeUid)
        .collection('feedback')
        .doc(sanitized.videoKey);

      const existing = await withFirebaseTimeout(ref.get(), 'syncFeedback.get');
      const now = FieldValue.serverTimestamp();
      if (existing.exists) {
        await withFirebaseTimeout(
          ref.set({ ...sanitized, updatedAt: now }, { merge: true }),
          'syncFeedback.merge',
        );
      } else {
        await withFirebaseTimeout(
          ref.set({ ...sanitized, createdAt: now, updatedAt: now }),
          'syncFeedback.create',
        );
      }
      return sanitized;
    } catch (err) {
      logStructured('warn', 'firebase.admin_sync_feedback_failed', {
        uid,
        error: redactSensitiveText(err instanceof Error ? err.message : 'unknown', 160),
      });
      return null;
    }
  },
};
