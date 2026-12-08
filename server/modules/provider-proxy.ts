import express from 'express';
import { z } from 'zod';
import {
  createRateLimiter,
  logStructured,
  redactSensitiveText,
  sendError,
  type AppRequest,
} from './shared.ts';

const DAILYMOTION_UPSTREAM = 'https://api.dailymotion.com/videos';
const PEERTUBE_UPSTREAM = 'https://sepiasearch.org/api/v1/search/videos';
const WIKIMEDIA_UPSTREAM = 'https://commons.wikimedia.org/w/api.php';
const ALLOWED_UPSTREAM_HOSTS = new Set([
  'api.dailymotion.com',
  'sepiasearch.org',
  'commons.wikimedia.org',
]);
const PROXY_TIMEOUT_MS = 8_000;
const PROXY_USER_AGENT = 'EduScroll/1.0 (https://eduscroll.app; educational-reels)';

const ProviderQuerySchema = z
  .object({
    q: z.string().trim().min(1).max(140),
    lang: z.enum(['ar', 'en', 'ru']).optional().default('en'),
    omitLang: z.enum(['0', '1']).optional().default('0'),
    minDuration: z.coerce.number().int().min(10).max(600).optional().default(15),
    maxDuration: z.coerce.number().int().min(15).max(600).optional().default(600),
    limit: z.coerce.number().int().min(1).max(15).optional().default(12),
  })
  .strict();

const WikimediaQuerySchema = z
  .object({
    q: z.string().trim().min(1).max(140),
    limit: z.coerce.number().int().min(1).max(15).optional().default(12),
  })
  .strict();

async function fetchJsonWithTimeout(url: string, timeoutMs = PROXY_TIMEOUT_MS): Promise<{
  ok: boolean;
  status: number;
  data: unknown;
}> {
  const parsedUrl = new URL(url);
  if (parsedUrl.protocol !== 'https:' || !ALLOWED_UPSTREAM_HOSTS.has(parsedUrl.hostname.toLowerCase())) {
    throw new Error('URL_SSRF_BLOCKED');
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(parsedUrl.toString(), {
      method: 'GET',
      redirect: 'error',
      headers: {
        Accept: 'application/json',
        'User-Agent': PROXY_USER_AGENT,
      },
      signal: controller.signal,
    });
    const text = await response.text();
    let parsed: unknown = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = null;
    }
    return { ok: response.ok, status: response.status, data: parsed };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * CORS-safe server-side proxy endpoints for fallback video providers
 * (Dailymotion, PeerTube via Sepia Search, Wikimedia Commons).
 * Uses hardcoded HTTPS upstream origins and strict Zod input validation.
 */
export function createProviderProxyRouter(): express.Router {
  const router = express.Router();
  const limiter = createRateLimiter('provider-proxy', 90, 60_000);
  router.use(limiter);

  router.get('/dailymotion', async (req: AppRequest, res) => {
    const parsed = ProviderQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      sendError(req, res, 'VALIDATION_ERROR', { provider: 'dailymotion' }, 400);
      return;
    }

    const { q, lang, omitLang, minDuration, maxDuration, limit } = parsed.data;
    const safeMaxDur = Math.max(minDuration, maxDuration);
    // Dailymotion API `shorter_than` and `longer_than` are in MINUTES (exact seconds are enforced during normalization)
    const shorterThanMinutes = Math.max(1, Math.min(10, Math.ceil(safeMaxDur / 60)));

    const upstreamParams = new URLSearchParams({
      search: q,
      fields:
        'id,title,description,duration,thumbnail_720_url,embed_url,owner.screenname,views_total,language,created_time,aspect_ratio',
      flags: 'no_live',
      shorter_than: String(shorterThanMinutes),
      sort: 'relevance',
      limit: String(limit),
    });
    if (minDuration >= 60) {
      upstreamParams.set('longer_than', String(Math.floor(minDuration / 60)));
    }
    if (omitLang !== '1') {
      upstreamParams.set('languages', lang);
    }

    try {
      const result = await fetchJsonWithTimeout(`${DAILYMOTION_UPSTREAM}?${upstreamParams.toString()}`);
      if (!result.ok) {
        res.status(result.status === 429 ? 429 : 502).json({
          provider: 'dailymotion',
          list: [],
          error: `Upstream HTTP ${result.status}`,
        });
        return;
      }
      const body = result.data as { list?: unknown[]; error?: unknown } | null;
      const list = Array.isArray(body?.list) ? body.list : [];
      res.status(200).json({ provider: 'dailymotion', list });
    } catch (err) {
      logStructured('warn', 'provider_proxy.dailymotion_failed', {
        error: redactSensitiveText(err instanceof Error ? err.message : 'unknown', 180),
      });
      res.status(504).json({ provider: 'dailymotion', list: [], error: 'Upstream request failed' });
    }
  });

  router.get('/peertube', async (req: AppRequest, res) => {
    const parsed = ProviderQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      sendError(req, res, 'VALIDATION_ERROR', { provider: 'peertube' }, 400);
      return;
    }

    const { q, lang, omitLang, minDuration, maxDuration, limit } = parsed.data;
    const safeMaxDur = Math.max(minDuration, maxDuration);

    const upstreamParams = new URLSearchParams({
      search: q,
      durationMin: String(Math.max(10, minDuration)),
      durationMax: String(safeMaxDur),
      count: String(limit),
      nsfw: 'false',
      sort: '-match',
    });
    if (omitLang !== '1') {
      upstreamParams.set('languageOneOf', lang);
    }

    try {
      const result = await fetchJsonWithTimeout(`${PEERTUBE_UPSTREAM}?${upstreamParams.toString()}`);
      if (!result.ok) {
        res.status(result.status === 429 ? 429 : 502).json({
          provider: 'peertube',
          data: [],
          error: `Upstream HTTP ${result.status}`,
        });
        return;
      }
      const body = result.data as { data?: unknown[]; total?: number } | null;
      const data = Array.isArray(body?.data) ? body.data : [];
      res.status(200).json({ provider: 'peertube', total: body?.total ?? data.length, data });
    } catch (err) {
      logStructured('warn', 'provider_proxy.peertube_failed', {
        error: redactSensitiveText(err instanceof Error ? err.message : 'unknown', 180),
      });
      res.status(504).json({ provider: 'peertube', data: [], error: 'Upstream request failed' });
    }
  });

  router.get('/wikimedia', async (req: AppRequest, res) => {
    const parsed = WikimediaQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      sendError(req, res, 'VALIDATION_ERROR', { provider: 'wikimedia' }, 400);
      return;
    }

    const { q, limit } = parsed.data;
    const upstreamParams = new URLSearchParams({
      action: 'query',
      generator: 'search',
      gsrnamespace: '6',
      gsrsearch: `filetype:video ${q}`,
      gsrlimit: String(limit),
      prop: 'videoinfo|imageinfo',
      iiprop: 'url|mime|duration|size|timestamp|user|extmetadata',
      viprop: 'url|mime|duration|size|timestamp|user|extmetadata',
      iiurlwidth: '720',
      viurlwidth: '720',
      format: 'json',
      origin: '*',
    });

    try {
      const result = await fetchJsonWithTimeout(`${WIKIMEDIA_UPSTREAM}?${upstreamParams.toString()}`);
      if (!result.ok) {
        res.status(result.status === 429 ? 429 : 502).json({
          provider: 'wikimedia',
          query: { pages: {} },
          error: `Upstream HTTP ${result.status}`,
        });
        return;
      }
      const body = result.data as { query?: { pages?: Record<string, unknown> } } | null;
      res.status(200).json({
        provider: 'wikimedia',
        query: body?.query ?? { pages: {} },
      });
    } catch (err) {
      logStructured('warn', 'provider_proxy.wikimedia_failed', {
        error: redactSensitiveText(err instanceof Error ? err.message : 'unknown', 180),
      });
      res.status(504).json({
        provider: 'wikimedia',
        query: { pages: {} },
        error: 'Upstream request failed',
      });
    }
  });

  return router;
}
