import crypto from 'node:crypto';
import type { CookieOptions, NextFunction, Request, Response } from 'express';
import { Router } from 'express';
import { z } from 'zod';
import type { Locale } from '../../src/shared/contracts.ts';
import { store, type StoredUser } from '../store.ts';
import {
  firestoreAdmin,
  type VerifiedFirebaseUser,
  verifyFirebaseBearerToken,
  verifyFirebaseIdToken,
} from './firebase/admin.ts';
import { invalidatePreparedInterestFallbackCache } from './recommendation-service.ts';
import {
  type AppRequest,
  createRateLimiter,
  logStructured,
  sendError,
  sendSuccess,
  sha256Hex,
} from './shared.ts';

const ACCESS_COOKIE = 'eduscroll_at';
const REFRESH_COOKIE = 'eduscroll_rt';
const ACCESS_TTL_SEC = 15 * 60; // 15 minutes (OQ-024)
const REFRESH_TTL_SEC = 14 * 24 * 3600; // 14 days (OQ-024)
const ACCESS_TTL_MS = ACCESS_TTL_SEC * 1000;
const REFRESH_TTL_MS = 14 * 24 * 60 * 60 * 1000; // 14 days in milliseconds

const envSessionSecret = process.env.AUTH_SESSION_SECRET?.trim() ?? '';
if (process.env.NODE_ENV === 'production' && envSessionSecret.length < 32) {
  logStructured('warn', 'auth.session_secret_ephemeral_fallback', {
    configuredLength: envSessionSecret.length,
    recommendedMinLength: 32,
  });
}
const SESSION_SECRET =
  envSessionSecret.length >= 16
    ? envSessionSecret
    : crypto.randomBytes(32).toString('hex');

export function hashPassword(password: string, salt: string = crypto.randomBytes(16).toString('hex')): {
  hash: string;
  salt: string;
} {
  const derived = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return { hash: derived.toString('hex'), salt };
}

export function verifyPassword(password: string, salt: string, expectedHash: string): boolean {
  const derived = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
  const expected = Buffer.from(expectedHash, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

interface AccessPayload {
  sub: string;
  exp: number;
  iat: number;
}

function signAccessToken(userId: string): string {
  const nowSec = Math.floor(Date.now() / 1000);
  const payload: AccessPayload = { sub: userId, iat: nowSec, exp: nowSec + ACCESS_TTL_SEC };
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

function verifyAccessToken(token: string): AccessPayload | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', SESSION_SECRET).update(encoded).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as AccessPayload;
    if (!parsed.sub || parsed.exp <= Math.floor(Date.now() / 1000)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function isSecureContext(req: Request): boolean {
  if (req.secure) return true;
  const proto = (req.headers['x-forwarded-proto'] ?? '').toString().toLowerCase();
  if (proto.includes('https')) return true;
  if ((req.headers['x-forwarded-ssl'] ?? '').toString().toLowerCase() === 'on') return true;
  const forwarded = (req.headers.forwarded ?? '').toString().toLowerCase();
  if (forwarded.includes('proto=https')) return true;
  const origin = (req.headers.origin ?? '').toString().toLowerCase();
  if (origin.startsWith('https://')) return true;
  const referer = (req.headers.referer ?? '').toString().toLowerCase();
  return referer.startsWith('https://');
}

function getAuthCookieOptions(req: Request): CookieOptions {
  if (isSecureContext(req)) {
    return {
      httpOnly: true,
      path: '/',
      sameSite: 'none',
      secure: true,
      partitioned: true,
    };
  }
  return {
    httpOnly: true,
    path: '/',
    sameSite: 'lax',
    secure: false,
  };
}

function getCookieValues(req: Request, name: string): string[] {
  const values: string[] = [];
  const rawHeader = req.headers.cookie;
  if (typeof rawHeader === 'string' && rawHeader.trim()) {
    const prefix = `${name}=`;
    for (const part of rawHeader.split(';')) {
      const trimmed = part.trim();
      if (!trimmed.startsWith(prefix)) continue;
      const rawVal = trimmed.slice(prefix.length).trim();
      if (!rawVal) continue;
      let decoded = rawVal;
      try {
        decoded = decodeURIComponent(rawVal);
      } catch {
        decoded = rawVal;
      }
      if (!values.includes(decoded)) {
        values.push(decoded);
      }
    }
  }
  const parsedCookie = req.cookies?.[name] as string | undefined;
  if (parsedCookie && !values.includes(parsedCookie)) {
    values.push(parsedCookie);
  }
  return values;
}

function setAuthCookies(req: Request, res: Response, accessToken: string, refreshToken: string): void {
  const cookieOptions = getAuthCookieOptions(req);
  // Remove any legacy path-scoped refresh cookie so it never shadows path=/
  res.clearCookie(REFRESH_COOKIE, { ...cookieOptions, path: '/api/v1/auth' });
  res.cookie(ACCESS_COOKIE, accessToken, {
    ...cookieOptions,
    maxAge: ACCESS_TTL_MS,
  });
  res.cookie(REFRESH_COOKIE, refreshToken, {
    ...cookieOptions,
    maxAge: REFRESH_TTL_MS,
  });
}

function clearAuthCookies(req: Request, res: Response): void {
  const cookieOptions = getAuthCookieOptions(req);
  res.clearCookie(ACCESS_COOKIE, cookieOptions);
  res.clearCookie(REFRESH_COOKIE, cookieOptions);
  // Ensure any legacy path-scoped or non-partitioned cookie is also cleared
  res.clearCookie(REFRESH_COOKIE, { ...cookieOptions, path: '/api/v1/auth' });
  if (cookieOptions.partitioned) {
    const unpartitioned: CookieOptions = {
      httpOnly: true,
      path: '/',
      sameSite: cookieOptions.sameSite,
      secure: cookieOptions.secure,
    };
    res.clearCookie(ACCESS_COOKIE, unpartitioned);
    res.clearCookie(REFRESH_COOKIE, unpartitioned);
  }
}

function issueSessionPair(req: Request, res: Response, user: StoredUser, familyId?: string): string {
  const accessToken = signAccessToken(user.id);
  const rawRefresh = crypto.randomBytes(32).toString('base64url');
  const tokenHash = sha256Hex(rawRefresh);
  const nextFamily = familyId ?? crypto.randomUUID();
  const expiresAt = new Date(Date.now() + REFRESH_TTL_SEC * 1000).toISOString();

  store.createRefreshToken({
    userId: user.id,
    tokenHash,
    familyId: nextFamily,
    revokedAt: null,
    replacedByTokenId: null,
    expiresAt,
  });

  setAuthCookies(req, res, accessToken, rawRefresh);
  return accessToken;
}

function toPublicProfile(user: StoredUser) {
  return {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    preferredLocale: user.preferredLocale,
    createdAt: user.createdAt,
  };
}

function resolveBearerToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    return token || null;
  }
  return null;
}

function authenticateAccessFromRequest(req: Request): StoredUser | null {
  const candidates: string[] = [];
  for (const cookieTok of getCookieValues(req, ACCESS_COOKIE)) {
    candidates.push(cookieTok);
  }
  const bearer = resolveBearerToken(req);
  if (bearer && !candidates.includes(bearer)) {
    candidates.push(bearer);
  }
  for (const token of candidates) {
    const payload = verifyAccessToken(token);
    if (!payload) continue;
    const user = store.findUserById(payload.sub);
    if (user) return user;
  }
  return null;
}

function provisionFirebaseLinkedUser(
  verified: VerifiedFirebaseUser,
  preferredLocale: Locale = 'en',
): StoredUser {
  const existingById = store.findUserById(verified.uid);
  if (existingById) return existingById;
  if (verified.email) {
    const existingByEmail = store.findUserByEmail(verified.email);
    if (existingByEmail) return existingByEmail;
  }
  const randomSecret = crypto.randomBytes(32).toString('hex');
  const { hash, salt } = hashPassword(randomSecret);
  return store.upsertExternalUser({
    id: verified.uid,
    email: verified.email || `${verified.uid}@firebase.local`,
    displayName: verified.name || 'Learner',
    preferredLocale,
    passwordHash: hash,
    passwordSalt: salt,
  });
}

export function requireAuthMiddleware(req: AppRequest, res: Response, next: NextFunction): void {
  const localUser = authenticateAccessFromRequest(req);
  if (localUser) {
    req.userId = localUser.id;
    req.authProvider = 'local';
    next();
    return;
  }

  const bearer = resolveBearerToken(req);
  if (!bearer || bearer.split('.').length !== 3) {
    sendError(req, res, 'AUTH_UNAUTHORIZED');
    return;
  }

  void verifyFirebaseBearerToken(req)
    .then((verified) => {
      if (!verified) {
        sendError(req, res, 'AUTH_UNAUTHORIZED');
        return;
      }
      const linked = provisionFirebaseLinkedUser(verified, req.locale ?? 'en');
      req.userId = linked.id;
      req.firebaseUid = verified.uid;
      req.authProvider = verified.authProvider;
      next();
    })
    .catch(() => {
      sendError(req, res, 'AUTH_UNAUTHORIZED');
    });
}

const RegisterSchema = z.object({
  email: z.string().trim().email().max(160),
  password: z.string().min(8).max(128),
  displayName: z.string().trim().min(2).max(80),
  preferredLocale: z.enum(['en', 'ar']).optional(),
});

const LoginSchema = z.object({
  email: z.string().trim().email().max(160),
  password: z.string().min(1).max(128),
});

const UpdateProfileSchema = z.object({
  displayName: z.string().trim().min(2).max(80).optional(),
  preferredLocale: z.enum(['en', 'ar']).optional(),
});

const ChangePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: z.string().min(8).max(128),
});

const FirebaseSessionSchema = z.object({
  idToken: z.string().trim().min(20).max(8192).optional(),
  displayName: z.string().trim().min(1).max(100).optional(),
  preferredLocale: z.enum(['en', 'ar']).optional(),
});

const DEFAULT_DEMO_ACCOUNT_EMAIL = 'eduscroll@gmail.com';
const DEFAULT_DEMO_ACCOUNT_NAME = 'EduScroll';
const DEFAULT_DEMO_PASSWORD_SALT = '38cde7d5a0174b236b7b1997cbd821e4';
const DEFAULT_DEMO_PASSWORD_HASH =
  '9c59451b785986c823c68adba35494bf8a785c33cff81d2888c5e2dea772d2d073bd4cb60c3a923cae3b796ce7ef555f8c73ff90ad312de93bd48a7eec9502e3';

export function ensureDemoAccount(
  targetStore: Pick<typeof store, 'findUserByEmail' | 'createUser'> = store,
  env: Record<string, string | undefined> = process.env,
): StoredUser | null {
  if ((env.DEMO_ACCOUNT_ENABLED ?? '').trim().toLowerCase() === 'false') {
    return null;
  }

  const email = (env.DEMO_ACCOUNT_EMAIL?.trim() || DEFAULT_DEMO_ACCOUNT_EMAIL).toLowerCase();
  const existing = targetStore.findUserByEmail(email);
  if (existing) {
    return existing;
  }

  const customPassword = env.DEMO_ACCOUNT_PASSWORD?.trim();
  const credentials =
    customPassword && customPassword.length >= 8
      ? hashPassword(customPassword)
      : { hash: DEFAULT_DEMO_PASSWORD_HASH, salt: DEFAULT_DEMO_PASSWORD_SALT };

  const created = targetStore.createUser({
    email,
    displayName: DEFAULT_DEMO_ACCOUNT_NAME,
    preferredLocale: 'ar',
    passwordHash: credentials.hash,
    passwordSalt: credentials.salt,
  });

  logStructured('info', 'auth.demo_account_seeded', { userId: created.id });
  return created;
}

export function createIdentityRouter(): Router {
  ensureDemoAccount();
  const router = Router();
  const loginLimiter = createRateLimiter('auth_login', 20, 60_000, { keyBy: 'ip' });
  const registerLimiter = createRateLimiter('auth_register', 30, 60_000, { keyBy: 'ip' });
  const refreshLimiter = createRateLimiter('auth_refresh', 45, 60_000, { keyBy: 'ip' });

  // Silent session bootstrap probe (returns 200 for both guests and authenticated users)
  router.get('/auth/session', async (req: AppRequest, res) => {
    const accessUser = authenticateAccessFromRequest(req);
    if (accessUser) {
      sendSuccess(req, res, { authenticated: true, user: toPublicProfile(accessUser) });
      return;
    }

    const firebaseVerified = await verifyFirebaseBearerToken(req);
    if (firebaseVerified) {
      const linked = provisionFirebaseLinkedUser(firebaseVerified, req.locale ?? 'en');
      const accessToken = issueSessionPair(req, res, linked);
      sendSuccess(req, res, {
        authenticated: true,
        user: toPublicProfile(linked),
        accessToken,
        firebaseUid: firebaseVerified.uid,
        authProvider: firebaseVerified.authProvider,
      });
      return;
    }

    const refreshCandidates = getCookieValues(req, REFRESH_COOKIE);
    if (refreshCandidates.length > 0) {
      let sawRevoked = false;
      for (const rawRefresh of refreshCandidates) {
        const stored = store.findRefreshTokenByHash(sha256Hex(rawRefresh));
        if (!stored) continue;
        if (!stored.revokedAt && Date.parse(stored.expiresAt) >= Date.now()) {
          const user = store.findUserById(stored.userId);
          if (user) {
            const accessToken = signAccessToken(user.id);
            const nextRawRefresh = crypto.randomBytes(32).toString('base64url');
            store.rotateRefreshToken(stored.id, {
              userId: user.id,
              tokenHash: sha256Hex(nextRawRefresh),
              familyId: stored.familyId,
              revokedAt: null,
              replacedByTokenId: null,
              expiresAt: new Date(Date.now() + REFRESH_TTL_SEC * 1000).toISOString(),
            });
            setAuthCookies(req, res, accessToken, nextRawRefresh);
            sendSuccess(req, res, { authenticated: true, user: toPublicProfile(user), accessToken });
            return;
          }
        }
        if (stored.revokedAt) {
          sawRevoked = true;
          store.revokeTokenFamily(stored.familyId);
        }
      }
      if (sawRevoked || refreshCandidates.length > 0) {
        clearAuthCookies(req, res);
      }
    }

    sendSuccess(req, res, { authenticated: false, user: null });
  });

  // Exchange verified Firebase ID token for EduScroll HttpOnly session cookies + hydrated Firestore profile
  router.post('/auth/firebase-session', loginLimiter, async (req: AppRequest, res) => {
    const parsed = FirebaseSessionSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      sendError(req, res, 'VALIDATION_ERROR');
      return;
    }

    const rawToken = resolveBearerToken(req) ?? parsed.data.idToken ?? null;
    if (!rawToken) {
      sendError(req, res, 'AUTH_UNAUTHORIZED');
      return;
    }

    const verified = await verifyFirebaseIdToken(rawToken);
    if (!verified) {
      sendError(req, res, 'AUTH_UNAUTHORIZED');
      return;
    }

    const preferredLocale: Locale = parsed.data.preferredLocale ?? req.locale ?? 'en';
    const linked = provisionFirebaseLinkedUser(
      {
        ...verified,
        name: parsed.data.displayName || verified.name,
      },
      preferredLocale,
    );

    const existingLocalPrefs = store.getUserPreferences(linked.id);
    const firestoreProfile = await firestoreAdmin.upsertUserProfile(verified.uid, {
      uid: verified.uid,
      email: verified.email || linked.email,
      displayName: parsed.data.displayName || verified.name || linked.displayName,
      photoURL: verified.picture,
      authProvider: verified.authProvider,
      locale: linked.preferredLocale,
      onboardingCompleted: existingLocalPrefs.selectedInterests.length > 0,
      interests: existingLocalPrefs.selectedInterests,
    });

    const hydratedInterests =
      firestoreProfile && firestoreProfile.interests.length > 0
        ? firestoreProfile.interests
        : existingLocalPrefs.selectedInterests;

    if (
      firestoreProfile &&
      firestoreProfile.interests.length > 0 &&
      existingLocalPrefs.selectedInterests.length === 0
    ) {
      store.upsertUserPreferences(linked.id, {
        selectedInterests: firestoreProfile.interests,
      });
      invalidatePreparedInterestFallbackCache(linked.id);
    }

    const onboardingCompleted = Boolean(
      firestoreProfile?.onboardingCompleted || hydratedInterests.length > 0,
    );

    const accessToken = issueSessionPair(req, res, linked);
    logStructured('info', 'auth.firebase_session_exchanged', {
      userId: linked.id,
      authProvider: verified.authProvider,
    });

    sendSuccess(req, res, {
      user: toPublicProfile(linked),
      accessToken,
      firebaseUid: verified.uid,
      photoURL: verified.picture,
      authProvider: verified.authProvider,
      interests: hydratedInterests,
      onboardingCompleted,
      firestoreSynced: Boolean(firestoreProfile),
    });
  });

  // Strict current-user probe (returns 401 when access cookie is missing/expired so client triggers refresh)
  router.get('/auth/me', requireAuthMiddleware, (req: AppRequest, res) => {
    const user = store.findUserById(req.userId!);
    if (!user) {
      sendError(req, res, 'AUTH_UNAUTHORIZED');
      return;
    }
    sendSuccess(req, res, { user: toPublicProfile(user) });
  });

  // API-001: Register
  router.post('/auth/register', registerLimiter, (req: AppRequest, res) => {
    const parsed = RegisterSchema.safeParse(req.body);
    if (!parsed.success) {
      sendError(req, res, 'VALIDATION_ERROR', { issues: parsed.error.issues });
      return;
    }

    const existing = store.findUserByEmail(parsed.data.email);
    if (existing) {
      sendError(req, res, 'AUTH_EMAIL_TAKEN');
      return;
    }

    const { hash, salt } = hashPassword(parsed.data.password);
    const user = store.createUser({
      email: parsed.data.email,
      displayName: parsed.data.displayName,
      preferredLocale: parsed.data.preferredLocale ?? req.locale ?? 'en',
      passwordHash: hash,
      passwordSalt: salt,
    });

    const accessToken = issueSessionPair(req, res, user);
    logStructured('info', 'auth.register', { userId: user.id });
    sendSuccess(req, res, { user: toPublicProfile(user), accessToken }, 201);
  });

  // API-002: Login
  router.post('/auth/login', loginLimiter, (req: AppRequest, res) => {
    const parsed = LoginSchema.safeParse(req.body);
    if (!parsed.success) {
      sendError(req, res, 'VALIDATION_ERROR');
      return;
    }

    const user = store.findUserByEmail(parsed.data.email);
    if (!user || !verifyPassword(parsed.data.password, user.passwordSalt, user.passwordHash)) {
      sendError(req, res, 'AUTH_INVALID_CREDENTIALS');
      return;
    }

    const accessToken = issueSessionPair(req, res, user);
    logStructured('info', 'auth.login', { userId: user.id });
    sendSuccess(req, res, { user: toPublicProfile(user), accessToken });
  });

  // API-003: Refresh with family reuse detection (DEC-032)
  router.post('/auth/refresh', refreshLimiter, (req: AppRequest, res) => {
    const refreshCandidates = getCookieValues(req, REFRESH_COOKIE);
    if (refreshCandidates.length === 0) {
      sendError(req, res, 'AUTH_UNAUTHORIZED');
      return;
    }

    let revokedMatch: ReturnType<typeof store.findRefreshTokenByHash> = undefined;
    for (const rawRefresh of refreshCandidates) {
      const stored = store.findRefreshTokenByHash(sha256Hex(rawRefresh));
      if (!stored) continue;
      if (stored.revokedAt) {
        revokedMatch = stored;
        continue;
      }
      if (Date.parse(stored.expiresAt) <= Date.now()) {
        store.revokeRefreshToken(stored.id);
        continue;
      }
      const user = store.findUserById(stored.userId);
      if (!user) {
        clearAuthCookies(req, res);
        sendError(req, res, 'AUTH_UNAUTHORIZED');
        return;
      }

      const accessToken = signAccessToken(user.id);
      const nextRawRefresh = crypto.randomBytes(32).toString('base64url');
      store.rotateRefreshToken(stored.id, {
        userId: user.id,
        tokenHash: sha256Hex(nextRawRefresh),
        familyId: stored.familyId,
        revokedAt: null,
        replacedByTokenId: null,
        expiresAt: new Date(Date.now() + REFRESH_TTL_SEC * 1000).toISOString(),
      });
      setAuthCookies(req, res, accessToken, nextRawRefresh);

      sendSuccess(req, res, { user: toPublicProfile(user), accessToken });
      return;
    }

    if (revokedMatch) {
      // Reuse of a rotated/revoked token revokes the entire token family (DEC-032)
      store.revokeTokenFamily(revokedMatch.familyId);
      clearAuthCookies(req, res);
      logStructured('warn', 'auth.refresh_reuse_detected', {
        userId: revokedMatch.userId,
        familyId: revokedMatch.familyId,
      });
      sendError(req, res, 'AUTH_TOKEN_REUSE_DETECTED');
      return;
    }

    clearAuthCookies(req, res);
    sendError(req, res, 'AUTH_UNAUTHORIZED');
  });

  // API-004: Logout
  router.post('/auth/logout', (req: AppRequest, res) => {
    for (const rawRefresh of getCookieValues(req, REFRESH_COOKIE)) {
      const stored = store.findRefreshTokenByHash(sha256Hex(rawRefresh));
      if (stored) {
        store.revokeRefreshToken(stored.id);
      }
    }
    clearAuthCookies(req, res);
    sendSuccess(req, res, { loggedOut: true });
  });

  // API-006: Logout all sessions (OQ-028)
  router.post('/auth/logout-all', requireAuthMiddleware, (req: AppRequest, res) => {
    store.revokeAllUserTokens(req.userId!);
    clearAuthCookies(req, res);
    sendSuccess(req, res, { loggedOutAll: true });
  });

  // API-005: Current user
  router.get('/users/me', requireAuthMiddleware, (req: AppRequest, res) => {
    const user = store.findUserById(req.userId!);
    if (!user) {
      sendError(req, res, 'AUTH_UNAUTHORIZED');
      return;
    }
    sendSuccess(req, res, { user: toPublicProfile(user) });
  });

  // API-007: Update profile
  router.patch('/users/me', requireAuthMiddleware, (req: AppRequest, res) => {
    const parsed = UpdateProfileSchema.safeParse(req.body);
    if (!parsed.success) {
      sendError(req, res, 'VALIDATION_ERROR');
      return;
    }
    const updated = store.updateUser(req.userId!, parsed.data);
    if (!updated) {
      sendError(req, res, 'NOT_FOUND');
      return;
    }
    sendSuccess(req, res, { user: toPublicProfile(updated) });
  });

  // API-008: Change password
  router.post('/users/me/password', requireAuthMiddleware, (req: AppRequest, res) => {
    const parsed = ChangePasswordSchema.safeParse(req.body);
    if (!parsed.success) {
      sendError(req, res, 'VALIDATION_ERROR');
      return;
    }
    const user = store.findUserById(req.userId!);
    if (!user) {
      sendError(req, res, 'AUTH_UNAUTHORIZED');
      return;
    }
    if (!verifyPassword(parsed.data.currentPassword, user.passwordSalt, user.passwordHash)) {
      sendError(req, res, 'AUTH_INVALID_CREDENTIALS');
      return;
    }
    const { hash, salt } = hashPassword(parsed.data.newPassword);
    store.updateUser(user.id, { passwordHash: hash, passwordSalt: salt });
    store.revokeAllUserTokens(user.id);
    const accessToken = issueSessionPair(req, res, user);
    sendSuccess(req, res, { updated: true, accessToken });
  });

  return router;
}
