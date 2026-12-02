import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';
import type { NextFunction, Request, Response } from 'express';
import { ERROR_CATALOG, type Locale, uuidv7 } from '../../src/shared/contracts.ts';

export interface AppRequest extends Request {
  correlationId?: string;
  locale?: Locale;
  userId?: string;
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

/**
 * DEC-056: Custom CSRF header + Origin validation on mutating requests.
 */
export function csrfProtectionMiddleware(req: AppRequest, res: Response, next: NextFunction): void {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    next();
    return;
  }

  const clientHeader = req.headers['x-eduscroll-client'];
  if (clientHeader !== 'web') {
    sendError(req, res, 'CSRF_REJECTED');
    return;
  }

  const origin = req.headers.origin;
  if (origin) {
    const fetchSite = (req.headers['sec-fetch-site'] ?? '').toString().toLowerCase();
    if (fetchSite === 'same-origin') {
      next();
      return;
    }

    try {
      const normalizeHost = (value: string) => value.trim().toLowerCase().replace(/:(80|443)$/, '');
      const originHost = normalizeHost(new URL(origin).host);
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
      if (process.env.APP_URL) {
        try {
          allowedHosts.add(normalizeHost(new URL(process.env.APP_URL).host));
        } catch {
          // Ignore non-URL placeholder values like MY_APP_URL
        }
      }

      if (allowedHosts.size > 0 && !allowedHosts.has(originHost)) {
        sendError(req, res, 'CSRF_REJECTED');
        return;
      }
    } catch {
      sendError(req, res, 'CSRF_REJECTED');
      return;
    }
  }

  next();
}

/**
 * Simple in-memory fixed-window rate limiter keyed by IP + bucket.
 */
const rateBuckets = new Map<string, { count: number; resetAt: number }>();

export function createRateLimiter(bucket: string, maxRequests: number, windowMs: number) {
  return (req: AppRequest, res: Response, next: NextFunction): void => {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const key = `${bucket}:${ip}`;
    const now = Date.now();
    const current = rateBuckets.get(key);
    if (!current || current.resetAt <= now) {
      rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
      next();
      return;
    }
    if (current.count >= maxRequests) {
      sendError(req, res, 'RATE_LIMITED');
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
  const cleaned = ip.trim().toLowerCase();
  if (!cleaned) return true;

  // IPv4-mapped IPv6 (e.g. ::ffff:127.0.0.1)
  if (cleaned.startsWith('::ffff:')) {
    return isBlockedIpAddress(cleaned.slice(7));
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

  const host = parsed.hostname.toLowerCase();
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
    .replace(/AIza[A-Za-z0-9_-]{8,}/g, '[REDACTED_API_KEY]')
    .replace(/([?&]key=)[^&\s"']+/gi, '$1[REDACTED]')
    .replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, '$1[REDACTED]')
    .replace(/(x-goog-api-key\s*[:=]\s*)[^\s,;]+/gi, '$1[REDACTED]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

const SENSITIVE_KEY_PATTERN =
  /password|token|secret|cookie|apikey|api_key|authorization|extractedtext|rawtext|sourcecontent|contenttext|email/i;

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

