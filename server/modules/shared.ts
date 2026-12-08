import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';
import type { NextFunction, Request, Response } from 'express';
import { ERROR_CATALOG, type Locale, uuidv7 } from '../../src/shared/contracts.ts';

export interface AppRequest extends Request {
  correlationId?: string;
  locale?: Locale;
  userId?: string;
  firebaseUid?: string;
  authProvider?: 'google' | 'password' | 'local';
}

export function resolveRequestLocale(req: Request): Locale {
  const headerLang = (req.headers['accept-language'] ?? '').toString().toLowerCase();
  const explicit = (req.headers['x-eduscroll-locale'] ?? '').toString().toLowerCase();
  if (explicit === 'ar' || (!explicit && headerLang.startsWith('ar'))) {
    return 'ar';
  }
  return 'en';
}

export function attachContextMiddleware(req: AppRequest, res: Response, next: NextFunction): void {
  const correlationId = (req.headers['x-correlation-id'] as string) || uuidv7();
  req.correlationId = correlationId;
  req.locale = resolveRequestLocale(req);
  res.setHeader('X-Correlation-Id', correlationId);
  next();
}

export function sendSuccess<T>(
  req: AppRequest,
  res: Response,
  data: T,
  status = 200,
  pagination?: { nextCursor: string | null; hasMore: boolean },
): void {
  res.status(status).json({
    data,
    ...(pagination ? { pagination } : {}),
    meta: {
      correlationId: req.correlationId ?? uuidv7(),
    },
  });
}

export function sendError(
  req: AppRequest,
  res: Response,
  code: string,
  details?: Record<string, unknown>,
  overrideStatus?: number,
): void {
  const locale = req.locale ?? 'en';
  const entry = ERROR_CATALOG[code] ?? ERROR_CATALOG.INTERNAL_ERROR;
  const status = overrideStatus ?? entry.status;
  res.status(status).json({
    error: {
      code,
      messageKey: `errors.${code}`,
      localizedMessage: entry[locale],
      ...(details ? { details } : {}),
      correlationId: req.correlationId ?? uuidv7(),
    },
  });
}

export function isValidRouteId(raw: unknown): raw is string {
  return (
    typeof raw === 'string' &&
    raw.length >= 2 &&
    raw.length <= 128 &&
    /^[A-Za-z0-9._:-]+$/.test(raw)
  );
}

function normalizeHost(value: string): string {
  return value.trim().toLowerCase().replace(/:(80|443)$/, '');
}

/**
 * Resolves the strict set of allowed origin hosts for CORS & CSRF checks.
 * Never returns a wildcard; combines request host, X-Forwarded-Host, APP_URL,
 * CORS_ALLOWED_ORIGINS, and localhost origins in non-production environments.
 */
export function resolveAllowedOriginHosts(req: Request): Set<string> {
  const allowedHosts = new Set<string>();
  if (req.headers.host) {
    allowedHosts.add(normalizeHost(req.headers.host));
  }
  const fwdHost = req.headers['x-forwarded-host'];
  if (typeof fwdHost === 'string' && fwdHost.trim()) {
    for (const h of fwdHost.split(',')) {
      const normalized = normalizeHost(h);
      if (normalized) allowedHosts.add(normalized);
    }
  }
  const envOrigins = [
    process.env.APP_URL ?? '',
    ...(process.env.CORS_ALLOWED_ORIGINS ?? '').split(','),
  ];
  for (const raw of envOrigins) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    try {
      allowedHosts.add(normalizeHost(new URL(trimmed).host));
    } catch {
      // Ignore placeholder values like MY_APP_URL
    }
  }
  if (process.env.NODE_ENV !== 'production') {
    allowedHosts.add('localhost:3000');
    allowedHosts.add('127.0.0.1:3000');
  }
  return allowedHosts;
}

export function isOriginAllowed(origin: string, req: Request): boolean {
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return false;
    }
    const originHost = normalizeHost(parsed.host);
    const allowedHosts = resolveAllowedOriginHosts(req);
    return allowedHosts.size > 0 && allowedHosts.has(originHost);
  } catch {
    return false;
  }
}

function hasAuthCookies(req: Request): boolean {
  if (req.cookies?.eduscroll_at || req.cookies?.eduscroll_rt) return true;
  const raw = req.headers.cookie;
  return typeof raw === 'string' && /\b(eduscroll_at|eduscroll_rt)=/.test(raw);
}

/**
 * DEC-056: CSRF protection on cookie-authenticated & browser mutating endpoints.
 * Pure `Authorization: Bearer <token>` API requests without session cookies are permitted
 * while still validating Origin against the strict allowlist if an Origin header is supplied.
 */
export function csrfProtectionMiddleware(req: AppRequest, res: Response, next: NextFunction): void {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    next();
    return;
  }

  const origin = req.headers.origin;
  const authHeader = req.headers.authorization;
  const isPureBearerAuth =
    typeof authHeader === 'string' &&
    authHeader.startsWith('Bearer ') &&
    authHeader.slice(7).trim().length > 0 &&
    !hasAuthCookies(req);

  const clientHeader = req.headers['x-eduscroll-client'];
  if (!isPureBearerAuth && clientHeader !== 'web') {
    sendError(req, res, 'CSRF_REJECTED');
    return;
  }

  if (origin) {
    const fetchSite = (req.headers['sec-fetch-site'] ?? '').toString().toLowerCase();
    if (fetchSite === 'same-origin') {
      next();
      return;
    }

    if (!isOriginAllowed(origin, req)) {
      sendError(req, res, 'CSRF_REJECTED');
      return;
    }
  }

  next();
}

/**
 * Bounded in-memory fixed-window rate limiter with TTL eviction and Retry-After support.
 */
const MAX_RATE_BUCKETS = 10_000;
const rateBuckets = new Map<string, { count: number; resetAt: number }>();
let rateCheckCounter = 0;

function evictExpiredRateBuckets(now: number): void {
  for (const [k, v] of rateBuckets) {
    if (v.resetAt <= now) {
      rateBuckets.delete(k);
    }
  }
  while (rateBuckets.size >= MAX_RATE_BUCKETS) {
    const oldest = rateBuckets.keys().next().value;
    if (!oldest) break;
    rateBuckets.delete(oldest);
  }
}

export function createRateLimiter(
  bucket: string,
  maxRequests: number,
  windowMs: number,
  options: { keyBy?: 'ip' | 'userOrIp' } = {},
) {
  const keyBy = options.keyBy ?? 'ip';
  return (req: AppRequest, res: Response, next: NextFunction): void => {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const principal =
      keyBy === 'userOrIp' && req.userId ? `u:${req.userId}` : `ip:${ip}`;
    const key = `${bucket}:${principal}`;
    const now = Date.now();

    rateCheckCounter = (rateCheckCounter + 1) % 1000;
    if (rateCheckCounter === 0 || rateBuckets.size >= MAX_RATE_BUCKETS) {
      evictExpiredRateBuckets(now);
    }

    const current = rateBuckets.get(key);
    if (!current || current.resetAt <= now) {
      rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
      next();
      return;
    }
    if (current.count >= maxRequests) {
      const retryAfterSeconds = Math.max(1, Math.ceil((current.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSeconds));
      sendError(req, res, 'RATE_LIMITED', { retryAfterSeconds });
      return;
    }
    current.count += 1;
    next();
  };
}

/**
 * DEC-057: Strict IPv4 & IPv6 private/internal/loopback/link-local/CGNAT block check.
 */
export function isBlockedIpAddress(ip: string): boolean {
  const cleaned = ip.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!cleaned) return true;

  // IPv4-mapped IPv6 in dotted form (::ffff:127.0.0.1) or WHATWG hex form (::ffff:7f00:1)
  if (cleaned.startsWith('::ffff:')) {
    const tail = cleaned.slice(7);
    if (net.isIPv4(tail)) {
      return isBlockedIpAddress(tail);
    }
    const hexMatch = tail.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (hexMatch) {
      const hi = parseInt(hexMatch[1]!, 16);
      const lo = parseInt(hexMatch[2]!, 16);
      const dotted = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
      return isBlockedIpAddress(dotted);
    }
    return true;
  }

  if (net.isIPv4(cleaned)) {
    const parts = cleaned.split('.').map(Number);
    const [a, b] = parts;
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 127) return true; // 127.0.0.0/8 loopback
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
    if (a >= 224) return true; // Multicast / reserved
    return false;
  }

  if (net.isIPv6(cleaned)) {
    if (cleaned === '::' || cleaned === '::1') return true;
    if (cleaned.startsWith('fc') || cleaned.startsWith('fd')) return true; // ULA fc00::/7
    if (cleaned.startsWith('fe8') || cleaned.startsWith('fe9') || cleaned.startsWith('fea') || cleaned.startsWith('feb')) {
      return true; // Link-local fe80::/10
    }
    if (cleaned.startsWith('ff')) return true; // Multicast
    return false;
  }

  return true;
}

/**
 * DEC-057: Validates scheme, hostname, and resolved DNS addresses against SSRF blocklists.
 */
export async function validatePublicHttpUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('URL_SSRF_BLOCKED');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('URL_SSRF_BLOCKED');
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal'
  ) {
    throw new Error('URL_SSRF_BLOCKED');
  }

  if (net.isIP(host)) {
    if (isBlockedIpAddress(host)) {
      throw new Error('URL_SSRF_BLOCKED');
    }
    return parsed;
  }

  const addresses = await dns.lookup(host, { all: true }).catch(() => []);
  if (addresses.length === 0) {
    throw new Error('URL_FETCH_FAILED');
  }
  for (const addr of addresses) {
    if (isBlockedIpAddress(addr.address)) {
      throw new Error('URL_SSRF_BLOCKED');
    }
  }
  return parsed;
}

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export function randomNonce(bytes = 12): string {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function redactSensitiveText(raw: string, maxLen = 200): string {
  return raw
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[REDACTED_PRIVATE_KEY]')
    .replace(/AIza[A-Za-z0-9_-]{8,}/g, '[REDACTED_API_KEY]')
    .replace(/\b(sk-[A-Za-z0-9_-]{12,}|gsk_[A-Za-z0-9_-]{12,})\b/g, '[REDACTED_API_KEY]')
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[REDACTED_JWT]')
    .replace(/([?&]key=)[^&\s"']+/gi, '$1[REDACTED]')
    .replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, '$1[REDACTED]')
    .replace(/(x-goog-api-key\s*[:=]\s*)[^\s,;]+/gi, '$1[REDACTED]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

const SENSITIVE_KEY_PATTERN =
  /password|token|secret|cookie|apikey|api_key|authorization|extractedtext|rawtext|sourcecontent|contenttext|email|privatekey|private_key|clientsecret|client_secret/i;

function sanitizeLogValue(value: unknown, depth = 0): unknown {
  if (depth > 3) return '[TRUNCATED]';
  if (typeof value === 'string') {
    return redactSensitiveText(value, 240);
  }
  if (Array.isArray(value)) {
    return value.slice(0, 20).map((item) => sanitizeLogValue(item, depth + 1));
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SENSITIVE_KEY_PATTERN.test(k) ? '[REDACTED]' : sanitizeLogValue(v, depth + 1);
    }
    return out;
  }
  return value;
}

export function formatStructuredLogEntry(
  level: 'info' | 'warn' | 'error',
  event: string,
  meta: Record<string, unknown> = {},
): Record<string, unknown> {
  const safeMeta: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(meta)) {
    if (SENSITIVE_KEY_PATTERN.test(k)) {
      safeMeta[k] = '[REDACTED]';
    } else {
      safeMeta[k] = sanitizeLogValue(v);
    }
  }
  return { ts: new Date().toISOString(), level, event, ...safeMeta };
}

export function logStructured(level: 'info' | 'warn' | 'error', event: string, meta: Record<string, unknown> = {}): void {
  const entry = formatStructuredLogEntry(level, event, meta);
  const line = JSON.stringify(entry);
  if (level === 'error') {
    console.error(line);
  } else if (level === 'warn') {
    console.warn(line);
  } else {
    console.info(line);
  }
}

export type PipelineStageName =
  | 'INGESTION'
  | 'EXTRACTING'
  | 'SEGMENTATION'
  | 'ANALYZING'
  | 'CACHE_LOOKUP'
  | 'DISCOVERING'
  | 'RANKING'
  | 'FALLBACK_SEARCH'
  | 'COMPLETED';

export interface PipelineObservabilityContext {
  stage: PipelineStageName;
  jobId?: string;
  documentId?: string;
  pageNumber?: number;
  unitId?: string;
  language?: string;
  attempt?: number;
  failureCategory?: string;
  retryCount?: number;
}

export function logPipelineEvent(
  level: 'info' | 'warn' | 'error',
  event: string,
  ctx: PipelineObservabilityContext,
  extra: Record<string, unknown> = {},
): void {
  logStructured(level, event, {
    ...ctx,
    ...extra,
  });
}

