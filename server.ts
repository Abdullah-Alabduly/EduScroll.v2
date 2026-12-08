import './server/env.ts';
import cookieParser from 'cookie-parser';
import express from 'express';
import type http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getAiProviderConfiguration, resolveActiveAnalysisModelSummary } from './server/modules/ai-analysis.ts';
import { createFeedbackRouter } from './server/modules/feedback.ts';
import { createIdentityRouter } from './server/modules/identity.ts';
import { createLibraryRouter } from './server/modules/library.ts';
import { createProviderProxyRouter } from './server/modules/provider-proxy.ts';
import { createRecommendationRouter } from './server/modules/recommendation-router.ts';
import {
  closeAllActiveSseStreams,
  createSessionsRouter,
  enqueueSessionPipeline,
} from './server/modules/sessions.ts';
import {
  type AppRequest,
  attachContextMiddleware,
  createRateLimiter,
  csrfProtectionMiddleware,
  isOriginAllowed,
  logStructured,
  redactSensitiveText,
  sendError,
  sendSuccess,
} from './server/modules/shared.ts';
import { createSourcesRouter } from './server/modules/sources.ts';
import { store } from './server/store.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://apis.google.com https://accounts.google.com https://www.gstatic.com https://www.youtube.com https://s.ytimg.com",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  "img-src 'self' data: blob: https:",
  "media-src 'self' blob: https:",
  "frame-src 'self' https:",
  "connect-src 'self' https://*.googleapis.com https://*.firebaseio.com https://firestore.googleapis.com https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://www.googleapis.com https://accounts.google.com",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');

export interface AppServerRuntime {
  app: express.Express;
  closeVite: () => Promise<void>;
}

export async function createAppServer(): Promise<express.Express> {
  const runtime = await createAppServerRuntime();
  return runtime.app;
}

export async function createAppServerRuntime(): Promise<AppServerRuntime> {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  const isProd = process.env.NODE_ENV === 'production';

  // Hardened HTTP security headers across all responses
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
    res.setHeader('Content-Security-Policy', CONTENT_SECURITY_POLICY);
    const isHttps =
      req.secure ||
      String(req.headers['x-forwarded-proto'] ?? '')
        .toLowerCase()
        .includes('https');
    if (isProd || isHttps) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
  });

  // Strict origin-allowlist CORS on API routes (never wildcard `*` with credentials)
  app.use('/api', (req, res, next) => {
    const origin = req.headers.origin;
    if (origin) {
      if (isOriginAllowed(origin, req)) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Access-Control-Allow-Credentials', 'true');
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
        res.setHeader(
          'Access-Control-Allow-Headers',
          'Content-Type, Authorization, X-EduScroll-Client, X-EduScroll-Locale, X-Correlation-Id, Idempotency-Key',
        );
        if (req.method === 'OPTIONS') {
          res.status(204).end();
          return;
        }
      } else if (req.method === 'OPTIONS') {
        res.status(403).json({
          error: {
            code: 'CORS_FORBIDDEN',
            message: 'Origin not allowed.',
          },
        });
        return;
      }
    } else if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  // Cloud Run lightweight unauthenticated health probes
  app.get('/healthz', (_req, res) => {
    res.status(200).json({ status: 'ok', service: 'eduscroll' });
  });

  app.get('/readyz', (_req, res) => {
    const dbReady = store.checkReadiness();
    if (!dbReady) {
      res.status(503).json({ status: 'not_ready', db: 'error' });
      return;
    }
    res.status(200).json({ status: 'ready', db: 'ok' });
  });

  app.use(express.json({ limit: '1mb' }));
  app.use(cookieParser());
  app.use('/api/v1', attachContextMiddleware);

  // API-033: Liveness probe
  app.get('/api/v1/health/live', (req: AppRequest, res) => {
    sendSuccess(req, res, { status: 'ok', service: 'eduscroll-api' });
  });

  // API-034: Readiness probe (OQ-033)
  app.get('/api/v1/health/ready', (req: AppRequest, res) => {
    const dbReady = store.checkReadiness();
    if (!dbReady) {
      sendError(req, res, 'INTERNAL_ERROR', undefined, 503);
      return;
    }
    const { aiConfigured, groqConfigured, openRouterConfigured } = getAiProviderConfiguration();
    const youtubeConfigured = Boolean(process.env.YOUTUBE_API_KEY?.trim());
    sendSuccess(req, res, {
      status: 'ready',
      db: 'ok',
      providers: {
        geminiConfigured: aiConfigured, // legacy field name kept for frontend contract compatibility
        aiConfigured,
        groqConfigured,
        openRouterConfigured,
        analysisModel: resolveActiveAnalysisModelSummary(),
        youtubeConfigured,
      },
    });
  });

  // Tiered general API throughput limiter (individual auth/upload/SSE routes enforce tighter caps)
  const generalApiLimiter = createRateLimiter('api_general', 600, 60_000, { keyBy: 'ip' });
  app.use('/api/v1', generalApiLimiter);

  // CSRF header + Origin validation on mutating /api/v1/* routes (DEC-056)
  app.use('/api/v1', csrfProtectionMiddleware);

  // Mount Modular Monolith Routers (MOD-002 through MOD-009)
  app.use('/api/v1', createIdentityRouter());
  app.use('/api/v1', createSourcesRouter(enqueueSessionPipeline));
  app.use('/api/v1', createSessionsRouter());
  app.use('/api/v1', createFeedbackRouter());
  app.use('/api/v1', createLibraryRouter());
  app.use('/api/v1', createRecommendationRouter());

  // CORS-safe backend proxy for fallback video providers (Dailymotion, PeerTube, Wikimedia)
  app.use('/api/providers', attachContextMiddleware, createProviderProxyRouter());

  // Fallback for unknown API endpoints
  app.use('/api', (req: AppRequest, res) => {
    sendError(req, res, 'NOT_FOUND');
  });

  // Sanitized global error handler (never leaks stack traces, SQL errors, or secrets to clients)
  app.use((err: unknown, req: AppRequest, res: express.Response, _next: express.NextFunction) => {
    const errObj = err as { status?: number; statusCode?: number; type?: string; message?: string } | null;
    const status = errObj?.status ?? errObj?.statusCode;

    if (errObj?.type === 'entity.too.large' || status === 413) {
      sendError(req, res, 'VALIDATION_ERROR', undefined, 413);
      return;
    }

    if (err instanceof SyntaxError && status === 400) {
      sendError(req, res, 'VALIDATION_ERROR', undefined, 400);
      return;
    }

    logStructured('error', 'server.unhandled_error', {
      correlationId: req.correlationId,
      path: req.path,
      error: redactSensitiveText(err instanceof Error ? err.message : 'unknown', 200),
    });

    if (res.headersSent) {
      if (!res.writableEnded && !res.destroyed) {
        try {
          res.end();
        } catch {
          // Ignore close errors
        }
      }
      return;
    }
    sendError(req, res, 'INTERNAL_ERROR');
  });

  let closeVite = async (): Promise<void> => {};

  if (!isProd) {
    // HMR is disabled in this environment; serve a zero-WebSocket /@vite/client
    // module that preserves Vite CSS injection (updateStyle/removeStyle/createHotContext)
    // without triggering WebSocket connection failures or unhandled rejections.
    app.get('/@vite/client', (_req, res) => {
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      res.send(`
const sheetsMap = new Map();
export function updateStyle(id, content) {
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    document.head.appendChild(style);
    sheetsMap.set(id, style);
  }
  style.textContent = content;
}
export function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style) {
    document.head.removeChild(style);
    sheetsMap.delete(id);
  }
}
export function createHotContext() {
  return {
    data: {},
    accept() {},
    acceptExports() {},
    dispose() {},
    prune() {},
    decline() {},
    invalidate() {},
    on() {},
    off() {},
    send() {},
  };
}
export function injectQuery(url) { return url; }
export class ErrorOverlay extends HTMLElement {}
`);
    });

    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
      },
      appType: 'spa',
    });
    closeVite = () => vite.close();
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  return { app, closeVite };
}

// Global process safety handlers (sanitized structured diagnostics)
process.on('unhandledRejection', (reason) => {
  logStructured('error', 'process.unhandled_rejection', {
    error: redactSensitiveText(
      reason instanceof Error ? `${reason.name}: ${reason.message}` : String(reason ?? 'unknown'),
      240,
    ),
  });
});

process.on('uncaughtException', (err) => {
  logStructured('error', 'process.uncaught_exception', {
    error: redactSensitiveText(`${err.name}: ${err.message}`, 240),
  });
});

const isDirectEntry =
  typeof process.argv[1] === 'string' &&
  path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectEntry) {
  const PORT = Number(process.env.PORT) || 3000;
  createAppServerRuntime()
    .then(({ app, closeVite }) => {
      const httpServer: http.Server = app.listen(PORT, '0.0.0.0', () => {
        logStructured('info', 'server.started', {
          port: PORT,
          env: process.env.NODE_ENV ?? 'development',
        });
      });

      let shuttingDown = false;
      const gracefulShutdown = (signalName: string) => {
        if (shuttingDown) return;
        shuttingDown = true;
        logStructured('info', 'server.shutdown_started', { signal: signalName });

        // Force-exit safety net within Cloud Run's 10s SIGTERM grace window
        const forceTimer = setTimeout(() => {
          logStructured('warn', 'server.shutdown_forced_exit', { signal: signalName });
          store.close();
          process.exit(1);
        }, 8_000);
        forceTimer.unref();

        closeAllActiveSseStreams();
        httpServer.close(() => {
          void closeVite()
            .catch(() => undefined)
            .finally(() => {
              store.close();
              clearTimeout(forceTimer);
              logStructured('info', 'server.shutdown_complete', { signal: signalName });
              process.exit(0);
            });
        });
      };

      process.once('SIGTERM', () => gracefulShutdown('SIGTERM'));
      process.once('SIGINT', () => gracefulShutdown('SIGINT'));
    })
    .catch((err) => {
      logStructured('error', 'server.start_failed', {
        error: redactSensitiveText(err instanceof Error ? err.message : 'unknown', 240),
      });
      process.exit(1);
    });
}
