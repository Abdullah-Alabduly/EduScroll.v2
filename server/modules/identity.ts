import crypto from 'node:crypto';
import type { CookieOptions, NextFunction, Request, Response } from 'express';
import { Router } from 'express';
import { z } from 'zod';
import { store, type StoredUser } from '../store.ts';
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

const SESSION_SECRET =
  process.env.AUTH_SESSION_SECRET && process.env.AUTH_SESSION_SECRET.length >= 16
    ? process.env.AUTH_SESSION_SECRET
    : crypto.createHash('sha256').update(`eduscroll-dev-secret:${process.cwd()}`).digest('hex');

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
  const origin = (req.headers.origin ?? '').toString().toLowerCase();
  if (origin.startsWith('https://')) return true;
  const referer = (req.headers.referer ?? '').toString().toLowerCase();
  return referer.startsWith('https://');
}

function getAuthCookieOptions(req: Request): CookieOptions {
  const isCrossSiteHttps =
    isSecureContext(req) &&
    (req.headers['sec-fetch-site'] ?? '').toString().toLowerCase() === 'cross-site';
  if (isCrossSiteHttps) {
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
    secure: process.env.NODE_ENV === 'production',
  };
}

function setAuthCookies(req: Request, res: Response, accessToken: string, refreshToken: string): void {
  const cookieOptions = getAuthCookieOptions(req);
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
  // Ensure any legacy path-scoped refresh cookie is also cleared
  res.clearCookie(REFRESH_COOKIE, { ...cookieOptions, path: '/api/v1/auth' });
}

function issueSessionPair(req: Request, res: Response, user: StoredUser, familyId?: string): void {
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

export function requireAuthMiddleware(req: AppRequest, res: Response, next: NextFunction): void {
  const token = req.cookies?.[ACCESS_COOKIE] as string | undefined;
  if (!token) {
    sendError(req, res, 'AUTH_UNAUTHORIZED');
    return;
  }
  const payload = verifyAccessToken(token);
  if (!payload) {
    sendError(req, res, 'AUTH_UNAUTHORIZED');
    return;
  }
  const user = store.findUserById(payload.sub);
  if (!user) {
    sendError(req, res, 'AUTH_UNAUTHORIZED');
    return;
  }
  req.userId = user.id;
  next();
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

export function createIdentityRouter(): Router {
  const router = Router();
  const authLimiter = createRateLimiter('auth', 25, 60_000);

  // Silent session bootstrap probe (returns 200 for both guests and authenticated users)
  router.get('/auth/session', (req: AppRequest, res) => {
    const accessToken = req.cookies?.[ACCESS_COOKIE] as string | undefined;
    if (accessToken) {
      const payload = verifyAccessToken(accessToken);
      if (payload) {
        const user = store.findUserById(payload.sub);
        if (user) {
          sendSuccess(req, res, { authenticated: true, user: toPublicProfile(user) });
          return;
        }
      }
    }

    const rawRefresh = req.cookies?.[REFRESH_COOKIE] as string | undefined;
    if (rawRefresh) {
      const tokenHash = sha256Hex(rawRefresh);
      const stored = store.findRefreshTokenByHash(tokenHash);
      if (stored && !stored.revokedAt && Date.parse(stored.expiresAt) >= Date.now()) {
        const user = store.findUserById(stored.userId);
        if (user) {
          store.revokeRefreshToken(stored.id);
          issueSessionPair(req, res, user, stored.familyId);
          sendSuccess(req, res, { authenticated: true, user: toPublicProfile(user) });
          return;
        }
      }
      if (stored?.revokedAt) {
        store.revokeTokenFamily(stored.familyId);
      }
      clearAuthCookies(req, res);
    }

    sendSuccess(req, res, { authenticated: false, user: null });
  });

  // Strict current-user probe (returns 401 when access cookie is missing/expired so client triggers refresh)
  router.get('/auth/me', requireAuthMiddleware, (req: AppRequest, res) => {
    const user = store.findUserById(req.userId!)!;
    sendSuccess(req, res, { user: toPublicProfile(user) });
  });

  // API-001: Register
  router.post('/auth/register', authLimiter, (req: AppRequest, res) => {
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

    issueSessionPair(req, res, user);
    logStructured('info', 'auth.register', { userId: user.id });
    sendSuccess(req, res, { user: toPublicProfile(user) }, 201);
  });

  // API-002: Login
  router.post('/auth/login', authLimiter, (req: AppRequest, res) => {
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

    issueSessionPair(req, res, user);
    logStructured('info', 'auth.login', { userId: user.id });
    sendSuccess(req, res, { user: toPublicProfile(user) });
  });

  // API-003: Refresh with family reuse detection (DEC-032)
  router.post('/auth/refresh', authLimiter, (req: AppRequest, res) => {
    const rawRefresh = req.cookies?.[REFRESH_COOKIE] as string | undefined;
    if (!rawRefresh) {
      sendError(req, res, 'AUTH_UNAUTHORIZED');
      return;
    }

    const tokenHash = sha256Hex(rawRefresh);
    const stored = store.findRefreshTokenByHash(tokenHash);
    if (!stored) {
      clearAuthCookies(req, res);
      sendError(req, res, 'AUTH_UNAUTHORIZED');
      return;
    }

    if (stored.revokedAt) {
      // Reuse of a rotated/revoked token revokes the entire token family (DEC-032)
      store.revokeTokenFamily(stored.familyId);
      clearAuthCookies(req, res);
      logStructured('warn', 'auth.refresh_reuse_detected', { userId: stored.userId, familyId: stored.familyId });
      sendError(req, res, 'AUTH_TOKEN_REUSE_DETECTED');
      return;
    }

    if (Date.parse(stored.expiresAt) <= Date.now()) {
      store.revokeRefreshToken(stored.id);
      clearAuthCookies(req, res);
      sendError(req, res, 'AUTH_UNAUTHORIZED');
      return;
    }

    const user = store.findUserById(stored.userId);
    if (!user) {
      clearAuthCookies(req, res);
      sendError(req, res, 'AUTH_UNAUTHORIZED');
      return;
    }

    const accessToken = signAccessToken(user.id);
    const nextRawRefresh = crypto.randomBytes(32).toString('base64url');
    const nextRecord = store.createRefreshToken({
      userId: user.id,
      tokenHash: sha256Hex(nextRawRefresh),
      familyId: stored.familyId,
      revokedAt: null,
      replacedByTokenId: null,
      expiresAt: new Date(Date.now() + REFRESH_TTL_SEC * 1000).toISOString(),
    });
    store.revokeRefreshToken(stored.id, nextRecord.id);
    setAuthCookies(req, res, accessToken, nextRawRefresh);

    sendSuccess(req, res, { user: toPublicProfile(user) });
  });

  // API-004: Logout
  router.post('/auth/logout', (req: AppRequest, res) => {
    const rawRefresh = req.cookies?.[REFRESH_COOKIE] as string | undefined;
    if (rawRefresh) {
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
    const user = store.findUserById(req.userId!)!;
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
    const user = store.findUserById(req.userId!)!;
    if (!verifyPassword(parsed.data.currentPassword, user.passwordSalt, user.passwordHash)) {
      sendError(req, res, 'AUTH_INVALID_CREDENTIALS');
      return;
    }
    const { hash, salt } = hashPassword(parsed.data.newPassword);
    store.updateUser(user.id, { passwordHash: hash, passwordSalt: salt });
    store.revokeAllUserTokens(user.id);
    issueSessionPair(req, res, user);
    sendSuccess(req, res, { updated: true });
  });

  return router;
}
