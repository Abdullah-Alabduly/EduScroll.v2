import { type FirebaseApp, getApp, getApps, initializeApp } from 'firebase/app';
import {
  type Auth,
  browserLocalPersistence,
  createUserWithEmailAndPassword,
  getAuth,
  getRedirectResult,
  GoogleAuthProvider,
  onAuthStateChanged,
  setPersistence,
  signInWithEmailAndPassword,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  updateProfile,
  type User,
} from 'firebase/auth';
import {
  type Firestore,
  getFirestore,
  initializeFirestore,
} from 'firebase/firestore';
import type { Locale } from '../../shared/contracts.js';

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

interface FirebaseClientEnvConfig {
  apiKey: string;
  authDomain: string;
  projectId: string;
  appId: string;
  messagingSenderId: string;
  firestoreDatabaseId?: string;
}

function readEnvValue(key: string): string {
  const metaEnv = (import.meta as unknown as { env?: Record<string, unknown> }).env;
  const fromMeta = metaEnv?.[key];
  if (typeof fromMeta === 'string' && fromMeta.trim()) {
    return fromMeta.trim();
  }
  return '';
}

export function getFirebaseClientConfig(): FirebaseClientEnvConfig | null {
  const apiKey = readEnvValue('VITE_FIREBASE_API_KEY');
  const authDomain = readEnvValue('VITE_FIREBASE_AUTH_DOMAIN');
  const projectId = readEnvValue('VITE_FIREBASE_PROJECT_ID');
  const appId = readEnvValue('VITE_FIREBASE_APP_ID');
  const messagingSenderId = readEnvValue('VITE_FIREBASE_MESSAGING_SENDER_ID');
  const firestoreDatabaseId = readEnvValue('VITE_FIREBASE_DATABASE_ID');

  if (!apiKey || !authDomain || !projectId || !appId) {
    return null;
  }

  return {
    apiKey,
    authDomain,
    projectId,
    appId,
    messagingSenderId,
    ...(firestoreDatabaseId ? { firestoreDatabaseId } : {}),
  };
}

export function isFirebaseClientConfigured(): boolean {
  return getFirebaseClientConfig() !== null;
}

let cachedApp: FirebaseApp | null = null;
let cachedAuth: Auth | null = null;
let cachedDb: Firestore | null = null;
let persistencePromise: Promise<void> | null = null;

function ensureAppInitialized(): { app: FirebaseApp; cfg: FirebaseClientEnvConfig } | null {
  const cfg = getFirebaseClientConfig();
  if (!cfg) return null;

  if (!cachedApp) {
    cachedApp = getApps().length > 0 ? getApp() : initializeApp({
      apiKey: cfg.apiKey,
      authDomain: cfg.authDomain,
      projectId: cfg.projectId,
      appId: cfg.appId,
      ...(cfg.messagingSenderId ? { messagingSenderId: cfg.messagingSenderId } : {}),
    });
  }

  return { app: cachedApp, cfg };
}

function ensureAuthInitialized(): { app: FirebaseApp; auth: Auth } | null {
  const base = ensureAppInitialized();
  if (!base) return null;

  if (!cachedAuth) {
    cachedAuth = getAuth(base.app);
    if (typeof window !== 'undefined' && !persistencePromise) {
      persistencePromise = setPersistence(cachedAuth, browserLocalPersistence).catch(() => {
        // Fallback to default persistence if storage is blocked in a restricted WebView
      });
    }
  }

  return { app: base.app, auth: cachedAuth };
}

function ensureFirestoreInitialized(): Firestore | null {
  const base = ensureAppInitialized();
  if (!base) return null;

  if (!cachedDb) {
    const dbId =
      base.cfg.firestoreDatabaseId && base.cfg.firestoreDatabaseId !== '(default)'
        ? base.cfg.firestoreDatabaseId
        : undefined;
    try {
      cachedDb = dbId
        ? initializeFirestore(base.app, { experimentalAutoDetectLongPolling: true }, dbId)
        : initializeFirestore(base.app, { experimentalAutoDetectLongPolling: true });
    } catch {
      // Fallback if Firestore was already initialized on this FirebaseApp instance
      cachedDb = dbId ? getFirestore(base.app, dbId) : getFirestore(base.app);
    }
  }

  return cachedDb;
}

export function getFirebaseAuthInstance(): Auth | null {
  return ensureAuthInitialized()?.auth ?? null;
}

export function getFirebaseDbInstance(): Firestore | null {
  return ensureFirestoreInitialized();
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
): never {
  const auth = cachedAuth;
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth?.currentUser?.uid,
      email: auth?.currentUser?.email,
      emailVerified: auth?.currentUser?.emailVerified,
      isAnonymous: auth?.currentUser?.isAnonymous,
      tenantId: auth?.currentUser?.tenantId,
      providerInfo:
        auth?.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export interface FirebaseSignInOutcome {
  user: User;
  idToken: string;
  isNewUser: boolean;
  provider: 'google' | 'password';
}

export async function signInWithGoogle(): Promise<FirebaseSignInOutcome | null> {
  const services = ensureAuthInitialized();
  if (!services) {
    throw new Error('FIREBASE_NOT_CONFIGURED');
  }
  await persistencePromise;

  const provider = new GoogleAuthProvider();
  provider.addScope('email');
  provider.addScope('profile');
  provider.setCustomParameters({ prompt: 'select_account' });

  try {
    const cred = await signInWithPopup(services.auth, provider);
    const idToken = await cred.user.getIdToken();
    const isNewUser =
      cred.user.metadata.creationTime !== undefined &&
      cred.user.metadata.creationTime === cred.user.metadata.lastSignInTime;
    return {
      user: cred.user,
      idToken,
      isNewUser,
      provider: 'google',
    };
  } catch (err) {
    const code = (err as { code?: string } | null)?.code ?? '';
    if (
      code === 'auth/popup-blocked' ||
      code === 'auth/operation-not-supported-in-this-environment'
    ) {
      await signInWithRedirect(services.auth, provider);
      return null;
    }
    throw err;
  }
}

export async function consumeGoogleRedirectResult(): Promise<FirebaseSignInOutcome | null> {
  const services = ensureAuthInitialized();
  if (!services) return null;
  await persistencePromise;
  try {
    const result = await getRedirectResult(services.auth);
    if (!result?.user) return null;
    const idToken = await result.user.getIdToken();
    const isNewUser =
      result.user.metadata.creationTime !== undefined &&
      result.user.metadata.creationTime === result.user.metadata.lastSignInTime;
    return {
      user: result.user,
      idToken,
      isNewUser,
      provider: 'google',
    };
  } catch {
    return null;
  }
}

export async function signUpWithEmail(
  email: string,
  password: string,
  displayName: string,
): Promise<FirebaseSignInOutcome> {
  const services = ensureAuthInitialized();
  if (!services) {
    throw new Error('FIREBASE_NOT_CONFIGURED');
  }
  await persistencePromise;

  const cred = await createUserWithEmailAndPassword(services.auth, email.trim(), password);
  const trimmedName = displayName.trim();
  if (trimmedName) {
    await updateProfile(cred.user, { displayName: trimmedName });
  }
  const idToken = await cred.user.getIdToken(true);
  return {
    user: cred.user,
    idToken,
    isNewUser: true,
    provider: 'password',
  };
}

export async function signInWithEmail(
  email: string,
  password: string,
): Promise<FirebaseSignInOutcome> {
  const services = ensureAuthInitialized();
  if (!services) {
    throw new Error('FIREBASE_NOT_CONFIGURED');
  }
  await persistencePromise;

  const cred = await signInWithEmailAndPassword(services.auth, email.trim(), password);
  const idToken = await cred.user.getIdToken();
  return {
    user: cred.user,
    idToken,
    isNewUser: false,
    provider: 'password',
  };
}

export async function signOutFirebase(): Promise<void> {
  const services = ensureAuthInitialized();
  if (services) {
    await signOut(services.auth).catch(() => {});
  }
  if (typeof fetch === 'function') {
    await fetch('/api/v1/auth/logout', {
      method: 'POST',
      credentials: 'include',
      headers: {
        'X-EduScroll-Client': 'web',
      },
    }).catch(() => {});
  }
}

export async function getFreshIdToken(forceRefresh = false): Promise<string | null> {
  const services = ensureAuthInitialized();
  if (!services?.auth.currentUser) return null;
  try {
    return await services.auth.currentUser.getIdToken(forceRefresh);
  } catch {
    return null;
  }
}

export function subscribeToFirebaseAuth(callback: (user: User | null) => void): () => void {
  const services = ensureAuthInitialized();
  if (!services) {
    callback(null);
    return () => {};
  }
  return onAuthStateChanged(services.auth, callback);
}

/**
 * Translates Firebase Auth error codes into clear Arabic / English learner-facing copy.
 */
export function mapFirebaseAuthError(error: unknown, locale: Locale): string {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code ?? '')
      : error instanceof Error
        ? error.message
        : '';

  const isAr = locale === 'ar';

  switch (code) {
    case 'FIREBASE_NOT_CONFIGURED':
      return isAr
        ? 'لم يتم ضبط متغيرات Firebase بعد. أضف مفاتيح VITE_FIREBASE_* في إعدادات المشروع لتفعيل تسجيل الدخول عبر Google وFirebase.'
        : 'Firebase is not configured yet. Add VITE_FIREBASE_* environment variables to enable Google & Firebase authentication.';
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return isAr
        ? 'البريد الإلكتروني أو كلمة المرور غير صحيحة.'
        : 'Invalid email address or password.';
    case 'auth/email-already-in-use':
      return isAr
        ? 'يوجد حساب مسجل بهذا البريد الإلكتروني مسبقاً. جرّب تسجيل الدخول.'
        : 'An account with this email already exists. Try signing in instead.';
    case 'auth/weak-password':
      return isAr
        ? 'كلمة المرور ضعيفة جداً. استخدم 8 أحرف على الأقل مع حروف وأرقام.'
        : 'Password is too weak. Use at least 8 characters with letters and numbers.';
    case 'auth/invalid-email':
      return isAr
        ? 'صيغة البريد الإلكتروني غير صالحة.'
        : 'Please enter a valid email address.';
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
      return isAr
        ? 'تم إغلاق نافذة تسجيل الدخول عبر Google قبل إكمال العملية.'
        : 'Google sign-in popup was closed before finishing.';
    case 'auth/popup-blocked':
      return isAr
        ? 'قام المتصفح بحظر النافذة المنبثقة. جارٍ التحويل لصفحة Google...'
        : 'Browser blocked the sign-in popup. Redirecting to Google...';
    case 'auth/too-many-requests':
      return isAr
        ? 'محاولات متكررة كثيرة. يرجى الانتظار قليلاً ثم المحاولة مرة أخرى.'
        : 'Too many failed attempts. Please wait a moment and try again.';
    case 'auth/network-request-failed':
      return isAr
        ? 'تعذّر الاتصال بخادم المصادقة. تحقق من اتصالك بالإنترنت.'
        : 'Network error while contacting authentication servers. Check your connection.';
    case 'auth/unauthorized-domain':
      return isAr
        ? 'هذا النطاق غير مضاف في النطاقات المصرح بها (Authorized Domains) داخل Firebase Console.'
        : 'This domain is not allowlisted in Firebase Console > Authentication > Authorized domains.';
    case 'auth/operation-not-allowed':
      return isAr
        ? 'طريقة تسجيل الدخول هذه غير مفعّلة بعد في Firebase Console.'
        : 'This sign-in provider is not enabled yet in Firebase Console.';
    default:
      return isAr
        ? 'تعذّر إكمال تسجيل الدخول. يرجى المحاولة مرة أخرى.'
        : 'Unable to complete authentication. Please try again.';
  }
}
