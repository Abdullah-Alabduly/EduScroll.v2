import './server/env.ts';
import cookieParser from 'cookie-parser';
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getAiProviderConfiguration, resolveActiveAnalysisModelSummary } from './server/modules/ai-analysis.ts';
import { createFeedbackRouter } from './server/modules/feedback.ts';
import { createIdentityRouter } from './server/modules/identity.ts';
import { createLibraryRouter } from './server/modules/library.ts';
import { createProviderProxyRouter } from './server/modules/provider-proxy.ts';
import { createRecommendationRouter } from './server/modules/recommendation-router.ts';
import { createSessionsRouter, enqueueSessionPipeline } from './server/modules/sessions.ts';
import {
  type AppRequest,
  attachContextMiddleware,
  csrfProtectionMiddleware,
  logStructured,
  sendError,
  sendSuccess,
} from './server/modules/shared.ts';
import { createSourcesRouter } from './server/modules/sources.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export async function createAppServer() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  // Baseline HTTP security headers
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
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
    const { aiConfigured, groqConfigured, openRouterConfigured } = getAiProviderConfiguration();
    const youtubeConfigured = Boolean(process.env.YOUTUBE_API_KEY?.trim());
    sendSuccess(req, res, {
      status: 'ready',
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

  // Error handler
  app.use((err: unknown, req: AppRequest, res: express.Response, _next: express.NextFunction) => {
    logStructured('error', 'server.unhandled_error', {
      correlationId: req.correlationId,
      error: err instanceof Error ? err.message : 'unknown',
    });
    sendError(req, res, 'INTERNAL_ERROR');
  });

  const isProd = process.env.NODE_ENV === 'production';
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
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  return app;
}

const PORT = Number(process.env.PORT ?? 3000);
createAppServer()
  .then((app) => {
    app.listen(PORT, '0.0.0.0', () => {
      logStructured('info', 'server.started', { port: PORT, env: process.env.NODE_ENV ?? 'development' });
    });
  })
  .catch((err) => {
    console.error('Failed to start EduScroll server:', err);
    process.exit(1);
  });
