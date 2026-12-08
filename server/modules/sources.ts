import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Readability } from '@mozilla/readability';
import { Router } from 'express';
import { parseHTML } from 'linkedom';
import multer from 'multer';
import { z } from 'zod';
import {
  detectArabicGarble,
  detectTextLanguage,
  normalizeTextNFC,
} from '../../src/shared/contracts.ts';
import {
  needsMultimodalPdfRecovery,
  type PdfTextItemLike,
  reconstructPdfPageTextFromItems,
} from '../../src/shared/pdf-text-recovery.ts';
import {
  DEFAULT_MAX_DURATION_SECONDS,
  DEFAULT_MIN_ACCURACY_THRESHOLD,
  type PageExtractionDiagnostic,
  segmentDocumentPages,
  type SequentialCurationConfig,
  SequentialCurationConfigSchema,
  type TargetLanguage,
} from '../../src/shared/sequential-curation.ts';
import { CURATED_SAMPLE_PRESETS, store } from '../store.ts';
import { requireAuthMiddleware } from './identity.ts';
import {
  extractPdfPagesWithGemini,
  type MultimodalPdfExtractorFn,
} from './pdf-multimodal-ocr.ts';
import {
  type AppRequest,
  createRateLimiter,
  isValidRouteId,
  logPipelineEvent,
  logStructured,
  redactSensitiveText,
  sendError,
  sendSuccess,
  sha256Hex,
  validatePublicHttpUrl,
} from './shared.ts';

const MAX_PDF_BYTES = 10 * 1024 * 1024; // 10 MB (DEC-007)
const MAX_PDF_PAGES = 50; // 50 pages (DEC-007)
const MIN_EXTRACTED_CHARS = 150; // 150 chars (DEC-010)
const MAX_HTML_BYTES = 2 * 1024 * 1024; // 2 MB download cap (DEC-057)
const MAX_REDIRECTS = 3;

const upload = multer({
  storage: multer.memoryStorage(), // Ephemeral RAM only (DEC-017)
  limits: {
    fileSize: MAX_PDF_BYTES,
    files: 1,
  },
});

function sanitizeSourceTitle(raw: string, fallback: string): string {
  const base = path.basename(raw.replace(/\\/g, '/'));
  const cleaned = base
    .replace(/\.pdf$/i, '')
    .replace(/[\u0000-\u001F\u007F<>]/g, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return (cleaned || fallback).slice(0, 140);
}

export class SourceExtractionError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.code = code;
    this.name = 'SourceExtractionError';
  }
}

function resolvePdfJsAssetUrls(): {
  cMapUrl?: string;
  cMapPacked?: boolean;
  standardFontDataUrl?: string;
} {
  const cmapsDir = path.resolve(process.cwd(), 'node_modules/pdfjs-dist/cmaps');
  const fontsDir = path.resolve(process.cwd(), 'node_modules/pdfjs-dist/standard_fonts');
  const out: { cMapUrl?: string; cMapPacked?: boolean; standardFontDataUrl?: string } = {};

  if (fs.existsSync(cmapsDir)) {
    out.cMapUrl = `${pathToFileURL(cmapsDir).href}/`;
    out.cMapPacked = true;
  }
  if (fs.existsSync(fontsDir)) {
    out.standardFontDataUrl = `${pathToFileURL(fontsDir).href}/`;
  }
  return out;
}

export interface ExtractPdfOptions {
  multimodalExtractor?: MultimodalPdfExtractorFn | null;
}

/**
 * Ephemeral in-memory PDF extraction via pdfjs-dist (DEC-017) with universal Arabic & multilingual support:
 * 1. Loads pdfjs-dist with full Adobe CMaps (`cMapUrl`) and standard fonts (`standardFontDataUrl`).
 * 2. Reconstructs text per page using glyph geometry (fixing broken Arabic word spacing), selective NFKC
 *    for Arabic Presentation Forms, Windows-1256 mojibake decoding, and visual RTL order repair.
 * 3. Automatically falls back to server-side Gemini multimodal PDF extraction when a PDF uses custom
 *    non-Unicode font encodings (broken ToUnicode CMap / PUA / symbol-remapped Arabic) or scanned pages.
 * Preserves exact 1-based page positions in `pages` (empty/unreadable slots stay "") and reports
 * per-page diagnostics without shifting subsequent page numbers.
 */
export async function extractTextFromPdfBuffer(
  buffer: Buffer,
  originalFilename: string,
  options: ExtractPdfOptions = {},
): Promise<{
  title: string;
  text: string;
  pages: string[];
  pageDiagnostics: PageExtractionDiagnostic[];
  pageCount: number;
  language: 'en' | 'ar' | 'mixed';
  contentHash: string;
  recoveryMethod?: 'pdfjs' | 'pdfjs_recovered' | 'multimodal_ocr';
}> {
  if (buffer.length > MAX_PDF_BYTES) {
    throw new SourceExtractionError('PDF_TOO_LARGE');
  }
  const signature = buffer.subarray(0, 5).toString('ascii');
  if (signature !== '%PDF-') {
    throw new SourceExtractionError('PDF_INVALID_SIGNATURE');
  }

  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const assetUrls = resolvePdfJsAssetUrls();
  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(buffer),
    ...assetUrls,
    useSystemFonts: true,
    disableFontFace: true,
  });

  let pdfDoc: Awaited<typeof loadingTask.promise>;
  try {
    pdfDoc = await loadingTask.promise;
  } catch (err) {
    logPipelineEvent(
      'error',
      'source.pdf_document_parse_failed',
      { stage: 'EXTRACTING', failureCategory: 'PDF_PARSE_ERROR' },
      {
        bytes: buffer.length,
        errorName: err instanceof Error ? err.name : 'unknown',
      },
    );
    throw new SourceExtractionError('PDF_INVALID_SIGNATURE');
  }

  try {
    const pageCount = pdfDoc.numPages;
    if (pageCount <= 0) {
      throw new SourceExtractionError('SOURCE_TEXT_TOO_SHORT');
    }
    if (pageCount > MAX_PDF_PAGES) {
      throw new SourceExtractionError('PDF_TOO_MANY_PAGES');
    }

    let pages: string[] = [];
    let pageDiagnostics: PageExtractionDiagnostic[] = [];
    const unreadablePages: number[] = [];
    const emptyPages: number[] = [];
    const appliedRecoveryStrategies = new Set<string>();

    for (let i = 1; i <= pageCount; i++) {
      try {
        const page = await pdfDoc.getPage(i);
        const content = await page.getTextContent();
        const reconstructed = reconstructPdfPageTextFromItems(
          content.items as readonly PdfTextItemLike[],
        );
        const pageText = reconstructed.text;
        for (const strat of reconstructed.recoveredStrategies) {
          appliedRecoveryStrategies.add(strat);
        }

        pages.push(pageText);
        if (pageText.replace(/\s+/g, '').length === 0) {
          emptyPages.push(i);
          pageDiagnostics.push({
            pageNumber: i,
            status: 'EMPTY',
            charCount: 0,
            subTopicCount: 0,
            reason: 'BLANK_PAGE',
          });
        }
      } catch (pageErr) {
        // Isolate single-page extraction failures without corrupting surrounding page numbers
        pages.push('');
        unreadablePages.push(i);
        pageDiagnostics.push({
          pageNumber: i,
          status: 'UNREADABLE',
          charCount: 0,
          subTopicCount: 0,
          reason: 'PAGE_READ_ERROR',
        });
        logPipelineEvent(
          'info',
          'source.pdf_page_unreadable',
          { stage: 'EXTRACTING', pageNumber: i, failureCategory: 'UNREADABLE_PAGE' },
          {
            errorName: pageErr instanceof Error ? pageErr.name : 'unknown',
          },
        );
      }
    }

    if (emptyPages.length > 0 || unreadablePages.length > 0) {
      logPipelineEvent(
        'info',
        'source.pdf_page_diagnostics',
        { stage: 'EXTRACTING' },
        {
          pageCount,
          emptyPages,
          unreadablePages,
          recoveryStrategies: Array.from(appliedRecoveryStrategies),
        },
      );
    }

    let normalized = normalizeTextNFC(pages.filter((p) => p.length > 0).join('\n\n'));
    let recoveryMethod: 'pdfjs' | 'pdfjs_recovered' | 'multimodal_ocr' =
      appliedRecoveryStrategies.size > 0 ? 'pdfjs_recovered' : 'pdfjs';

    const multimodalCheck = needsMultimodalPdfRecovery(normalized, MIN_EXTRACTED_CHARS);
    const multimodalExtractor =
      options.multimodalExtractor === undefined
        ? extractPdfPagesWithGemini
        : options.multimodalExtractor;

    if (multimodalCheck.needed && multimodalExtractor) {
      logPipelineEvent(
        'info',
        'source.pdf_triggering_multimodal_ocr',
        { stage: 'EXTRACTING' },
        {
          reason: multimodalCheck.reason,
          pageCount,
          localCharCount: normalized.replace(/\s+/g, '').length,
        },
      );

      const ocrResult = await multimodalExtractor(buffer, { pageCount, originalFilename });
      if (ocrResult && ocrResult.pages.length > 0) {
        const ocrNormalized = normalizeTextNFC(
          ocrResult.pages.filter((p) => p.length > 0).join('\n\n'),
        );
        const ocrMeaningful = ocrNormalized.replace(/\s+/g, '').length;
        const ocrGarble = detectArabicGarble(ocrNormalized);

        if (ocrMeaningful >= MIN_EXTRACTED_CHARS && !ocrGarble.isGarbled) {
          pages = ocrResult.pages.slice(0, MAX_PDF_PAGES);
          while (pages.length < pageCount) {
            pages.push('');
          }
          pageDiagnostics = pages
            .map((p, idx): PageExtractionDiagnostic | null =>
              p.replace(/\s+/g, '').length === 0
                ? {
                    pageNumber: idx + 1,
                    status: 'EMPTY',
                    charCount: 0,
                    subTopicCount: 0,
                    reason: 'BLANK_PAGE',
                  }
                : null,
            )
            .filter((d): d is PageExtractionDiagnostic => d !== null);
          normalized = ocrNormalized;
          recoveryMethod = 'multimodal_ocr';
        }
      }
    }

    const meaningfulChars = normalized.replace(/\s+/g, '').length;
    if (meaningfulChars < MIN_EXTRACTED_CHARS) {
      throw new SourceExtractionError('SOURCE_TEXT_TOO_SHORT');
    }

    const garble = detectArabicGarble(normalized);
    if (garble.isGarbled) {
      throw new SourceExtractionError('SOURCE_GARBLED_ARABIC');
    }

    const lang = detectTextLanguage(normalized).language;
    const cleanTitle = sanitizeSourceTitle(originalFilename, 'Study PDF');

    return {
      title: cleanTitle,
      text: normalized,
      pages, // Exact 1-based page array (pages[i] corresponds to page i + 1)
      pageDiagnostics,
      pageCount,
      language: lang,
      contentHash: sha256Hex(normalized),
      recoveryMethod,
    };
  } finally {
    await pdfDoc.cleanup().catch(() => undefined);
  }
}

/**
 * SSRF-safe public URL fetcher + Readability HTML extractor (DEC-020, DEC-057).
 */
export async function extractTextFromPublicUrl(
  rawUrl: string,
  options?: { signal?: AbortSignal },
): Promise<{
  title: string;
  finalUrl: string;
  text: string;
  pages: string[];
  pageDiagnostics: PageExtractionDiagnostic[];
  language: 'en' | 'ar' | 'mixed';
  contentHash: string;
}> {
  if (options?.signal?.aborted) {
    throw new SourceExtractionError('URL_FETCH_FAILED');
  }
  let currentUrl = await validatePublicHttpUrl(rawUrl).catch((err: Error) => {
    throw new SourceExtractionError(err.message === 'URL_SSRF_BLOCKED' ? 'URL_SSRF_BLOCKED' : 'URL_FETCH_FAILED');
  });

  let response: globalThis.Response | null = null;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (options?.signal?.aborted) {
      throw new SourceExtractionError('URL_FETCH_FAILED');
    }
    const controller = new AbortController();
    const onParentAbort = () => controller.abort();
    options?.signal?.addEventListener('abort', onParentAbort, { once: true });
    const timer = setTimeout(() => controller.abort(), 9000);
    try {
      const res = await fetch(currentUrl.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'User-Agent': 'EduScrollBot/1.0 (+https://eduscroll.app; Educational Reader)',
          Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9',
        },
      });

      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        if (!location || hop === MAX_REDIRECTS) {
          throw new SourceExtractionError('URL_FETCH_FAILED');
        }
        const nextUrl = new URL(location, currentUrl);
        currentUrl = await validatePublicHttpUrl(nextUrl.toString()).catch(() => {
          throw new SourceExtractionError('URL_SSRF_BLOCKED');
        });
        continue;
      }

      if (!res.ok) {
        throw new SourceExtractionError('URL_FETCH_FAILED');
      }
      response = res;
      break;
    } catch (err) {
      if (err instanceof SourceExtractionError) throw err;
      throw new SourceExtractionError('URL_FETCH_FAILED');
    } finally {
      clearTimeout(timer);
      options?.signal?.removeEventListener('abort', onParentAbort);
    }
  }

  if (!response || !response.body) {
    throw new SourceExtractionError('URL_FETCH_FAILED');
  }

  // Stream with strict 2MB ceiling
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      if (options?.signal?.aborted) {
        await reader.cancel().catch(() => undefined);
        throw new SourceExtractionError('URL_FETCH_FAILED');
      }
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        totalBytes += value.byteLength;
        if (totalBytes > MAX_HTML_BYTES) {
          chunks.push(value.subarray(0, Math.max(0, MAX_HTML_BYTES - (totalBytes - value.byteLength))));
          break;
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }

  const rawBody = Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8');
  const contentType = (response.headers.get('content-type') ?? '').toLowerCase();

  let title = currentUrl.hostname;
  let extractedRaw = rawBody;

  if (contentType.includes('text/html') || rawBody.includes('<html') || rawBody.includes('<body')) {
    const { document } = parseHTML(rawBody);
    const docTitle = document.querySelector('title')?.textContent?.trim();
    if (docTitle) title = docTitle;

    try {
      const article = new Readability(document as unknown as Document).parse();
      if (article?.textContent && article.textContent.trim().length >= MIN_EXTRACTED_CHARS) {
        extractedRaw = article.textContent;
        if (article.title?.trim()) title = article.title.trim();
      } else {
        // Fallback to main/article/body text excluding scripts/styles/nav
        document.querySelectorAll('script, style, noscript, nav, footer, header').forEach((el) => el.remove());
        const mainEl = document.querySelector('main, article, #mw-content-text, body');
        extractedRaw = mainEl?.textContent ?? '';
      }
    } catch {
      document.querySelectorAll('script, style, noscript, nav, footer, header').forEach((el) => el.remove());
      extractedRaw = document.body?.textContent ?? '';
    }
  }

  const normalized = normalizeTextNFC(extractedRaw);
  const meaningfulChars = normalized.replace(/\s+/g, '').length;
  if (meaningfulChars < MIN_EXTRACTED_CHARS) {
    throw new SourceExtractionError('SOURCE_TEXT_TOO_SHORT');
  }

  const lang = detectTextLanguage(normalized).language;
  const segmented = segmentDocumentPages(normalized, null, { maxPages: 50 });
  return {
    title: sanitizeSourceTitle(
      title.replace(/\s+-\s+Wikipedia$/i, '').replace(/\s+-\s+ويكيبيديا$/i, ''),
      currentUrl.hostname,
    ),
    finalUrl: currentUrl.toString(),
    text: normalized,
    pages: segmented.pages.map((p) => p.text),
    pageDiagnostics: segmented.diagnostics,
    language: lang,
    contentHash: sha256Hex(normalized),
  };
}

const OptionalCurationConfigInputSchema = z.object({
  targetLanguages: z.array(z.enum(['ar', 'en', 'ru'])).min(1).max(3).optional(),
  maxDurationSeconds: z.number().int().min(30).max(300).optional(),
  minAccuracyThreshold: z.number().int().min(50).max(100).optional(),
});

const SubmitUrlSchema = z.object({
  url: z.string().trim().min(8).max(2048),
  title: z.string().trim().min(2).max(140).optional(),
  targetLanguages: z.array(z.enum(['ar', 'en', 'ru'])).min(1).max(3).optional(),
  maxDurationSeconds: z.number().int().min(30).max(300).optional(),
  minAccuracyThreshold: z.number().int().min(50).max(100).optional(),
  progressive: z.boolean().optional(),
});

const SubmitSampleSchema = z.object({
  presetId: z.string().trim().min(2).max(80),
  targetLanguages: z.array(z.enum(['ar', 'en', 'ru'])).min(1).max(3).optional(),
  maxDurationSeconds: z.number().int().min(30).max(300).optional(),
  minAccuracyThreshold: z.number().int().min(50).max(100).optional(),
  progressive: z.boolean().optional(),
});

function resolveSubmittedCurationConfig(
  input: {
    targetLanguages?: TargetLanguage[];
    maxDurationSeconds?: number;
    minAccuracyThreshold?: number;
  },
  fallbackLanguage?: 'en' | 'ar' | 'mixed',
): SequentialCurationConfig {
  const defaultLangs: TargetLanguage[] =
    fallbackLanguage === 'ar' ? ['ar'] : fallbackLanguage === 'en' ? ['en'] : ['ar', 'en'];
  const parsed = SequentialCurationConfigSchema.safeParse({
    targetLanguages:
      input.targetLanguages && input.targetLanguages.length > 0
        ? input.targetLanguages
        : defaultLangs,
    maxDurationSeconds: input.maxDurationSeconds ?? DEFAULT_MAX_DURATION_SECONDS,
    minAccuracyThreshold: input.minAccuracyThreshold ?? DEFAULT_MIN_ACCURACY_THRESHOLD,
  });
  return parsed.success
    ? parsed.data
    : {
        targetLanguages: defaultLangs,
        maxDurationSeconds: DEFAULT_MAX_DURATION_SECONDS,
        minAccuracyThreshold: DEFAULT_MIN_ACCURACY_THRESHOLD,
      };
}

function parseMultipartCurationConfig(
  body: Record<string, unknown> | undefined,
  detectedLanguage: 'en' | 'ar' | 'mixed',
): SequentialCurationConfig {
  if (!body) {
    return resolveSubmittedCurationConfig({}, detectedLanguage);
  }
  let targetLanguages: TargetLanguage[] | undefined;
  const rawLangs = body.targetLanguages;
  if (typeof rawLangs === 'string' && rawLangs.trim()) {
    try {
      const parsed = JSON.parse(rawLangs);
      if (Array.isArray(parsed)) {
        targetLanguages = parsed.filter(
          (l): l is TargetLanguage => l === 'ar' || l === 'en' || l === 'ru',
        );
      }
    } catch {
      targetLanguages = rawLangs
        .split(',')
        .map((s) => s.trim())
        .filter((l): l is TargetLanguage => l === 'ar' || l === 'en' || l === 'ru');
    }
  } else if (Array.isArray(rawLangs)) {
    targetLanguages = rawLangs.filter(
      (l): l is TargetLanguage => l === 'ar' || l === 'en' || l === 'ru',
    );
  }

  const maxDurRaw = Number(body.maxDurationSeconds);
  const minAccRaw = Number(body.minAccuracyThreshold);
  const checked = OptionalCurationConfigInputSchema.safeParse({
    targetLanguages: targetLanguages && targetLanguages.length > 0 ? targetLanguages : undefined,
    maxDurationSeconds: Number.isFinite(maxDurRaw) && maxDurRaw > 0 ? Math.round(maxDurRaw) : undefined,
    minAccuracyThreshold: Number.isFinite(minAccRaw) && minAccRaw > 0 ? Math.round(minAccRaw) : undefined,
  });

  return resolveSubmittedCurationConfig(checked.success ? checked.data : {}, detectedLanguage);
}

export function createSourcesRouter(enqueuePipeline: (sessionId: string) => void): Router {
  const router = Router();
  const submitLimiter = createRateLimiter('source_submit', 20, 60_000, { keyBy: 'userOrIp' });

  // API-012: Curated EN + AR onboarding sample presets (OQ-008, OQ-011)
  router.get('/sources/samples', (req: AppRequest, res) => {
    sendSuccess(req, res, { samples: CURATED_SAMPLE_PRESETS });
  });

  // API-013: Submit public educational webpage URL
  router.post('/sources/url', requireAuthMiddleware, submitLimiter, async (req: AppRequest, res) => {
    const idempotencyKey = (req.headers['idempotency-key'] as string | undefined)?.trim();
    if (idempotencyKey) {
      const replay = store.getIdempotencyRecord(req.userId!, idempotencyKey);
      if (replay) {
        res.status(replay.statusCode).json(replay.payload);
        return;
      }
    }

    const parsed = SubmitUrlSchema.safeParse(req.body);
    if (!parsed.success) {
      sendError(req, res, 'VALIDATION_ERROR');
      return;
    }

    try {
      await validatePublicHttpUrl(parsed.data.url);
    } catch (err) {
      const code = err instanceof Error && err.message === 'URL_SSRF_BLOCKED' ? 'URL_SSRF_BLOCKED' : 'URL_FETCH_FAILED';
      sendError(req, res, code);
      return;
    }

    const urlHost = new URL(parsed.data.url).hostname;
    const curationConfig = resolveSubmittedCurationConfig({
      targetLanguages: parsed.data.targetLanguages,
      maxDurationSeconds: parsed.data.maxDurationSeconds,
      minAccuracyThreshold: parsed.data.minAccuracyThreshold,
    });
    const { source, session } = store.createSourceAndSession({
      userId: req.userId!,
      sourceType: 'URL',
      title: sanitizeSourceTitle(parsed.data.title || urlHost, urlHost),
      originalUrl: parsed.data.url,
      curationConfig,
      initialStatus: 'QUEUED',
    });

    const responseBody = {
      data: {
        sessionId: session.id,
        sourceId: source.id,
        status: session.status,
      },
      meta: { correlationId: req.correlationId },
    };

    if (idempotencyKey) {
      store.saveIdempotencyRecord(req.userId!, idempotencyKey, 202, responseBody);
    }

    if (!parsed.data.progressive) {
      enqueuePipeline(session.id);
    }
    logStructured('info', 'source.url_submitted', { userId: req.userId, sessionId: session.id });
    res.status(202).json(responseBody);
  });

  // API-014: Submit digital PDF (<= 10MB, <= 50 pages, ephemeral RAM extraction)
  router.post('/sources/pdf', requireAuthMiddleware, submitLimiter, (req: AppRequest, res) => {
    upload.single('file')(req, res, async (uploadErr: unknown) => {
      if (uploadErr) {
        const isSize =
          typeof uploadErr === 'object' &&
          uploadErr !== null &&
          'code' in uploadErr &&
          (uploadErr as { code?: string }).code === 'LIMIT_FILE_SIZE';
        sendError(req, res, isSize ? 'PDF_TOO_LARGE' : 'VALIDATION_ERROR');
        return;
      }

      const file = req.file;
      if (!file || !file.buffer || file.buffer.length === 0) {
        sendError(req, res, 'VALIDATION_ERROR');
        return;
      }

      const idempotencyKey = (req.headers['idempotency-key'] as string | undefined)?.trim();
      if (idempotencyKey) {
        const replay = store.getIdempotencyRecord(req.userId!, idempotencyKey);
        if (replay) {
          file.buffer.fill(0);
          req.file = undefined;
          res.status(replay.statusCode).json(replay.payload);
          return;
        }
      }

      const fileSizeBytes = file.buffer.length;
      try {
        const extracted = await extractTextFromPdfBuffer(file.buffer, file.originalname || 'study.pdf');
        // Zero & discard transient RAM buffer immediately after extraction (ZERO RAW FILES ON DISK/CLOUD)
        file.buffer.fill(0);
        req.file = undefined;

        const curationConfig = parseMultipartCurationConfig(
          req.body as Record<string, unknown> | undefined,
          extracted.language,
        );
        const { source, session } = store.createSourceAndSession({
          userId: req.userId!,
          sourceType: 'PDF',
          title: extracted.title,
          originalUrl: null,
          contentHash: extracted.contentHash,
          extractedText: extracted.text,
          pages: extracted.pages,
          extractedCharCount: extracted.text.length,
          pageCount: extracted.pageCount,
          detectedLanguage: extracted.language,
          curationConfig,
          initialStatus: 'ANALYZING',
        });

        const responseBody = {
          data: {
            sessionId: session.id,
            sourceId: source.id,
            contentHash: extracted.contentHash,
            fileSizeBytes,
            pageCount: extracted.pageCount,
            status: session.status,
          },
          meta: { correlationId: req.correlationId },
        };
        if (idempotencyKey) {
          store.saveIdempotencyRecord(req.userId!, idempotencyKey, 202, responseBody);
        }

        const isProgressive =
          req.body &&
          (req.body.progressive === true ||
            req.body.progressive === 'true' ||
            req.body.progressive === '1');
        if (!isProgressive) {
          enqueuePipeline(session.id);
        }
        logStructured('info', 'source.pdf_submitted', {
          userId: req.userId,
          sessionId: session.id,
          pageCount: extracted.pageCount,
          progressive: Boolean(isProgressive),
        });
        res.status(202).json(responseBody);
      } catch (err) {
        if (file.buffer.length > 0) {
          file.buffer.fill(0);
        }
        req.file = undefined;
        if (err instanceof SourceExtractionError) {
          sendError(req, res, err.code);
          return;
        }
        logPipelineEvent(
          'error',
          'source.pdf_extract_failed',
          { stage: 'EXTRACTING', failureCategory: 'PDF_PARSE_ERROR' },
          {
            error: redactSensitiveText(err instanceof Error ? err.message : 'unknown', 180),
          },
        );
        sendError(req, res, 'PDF_INVALID_SIGNATURE');
      }
    });
  });

  // API-015: Launch curated EN/AR sample preset
  router.post('/sources/sample', requireAuthMiddleware, submitLimiter, (req: AppRequest, res) => {
    const parsed = SubmitSampleSchema.safeParse(req.body);
    if (!parsed.success) {
      sendError(req, res, 'VALIDATION_ERROR');
      return;
    }

    const preset = CURATED_SAMPLE_PRESETS.find((p) => p.id === parsed.data.presetId);
    if (!preset) {
      sendError(req, res, 'NOT_FOUND');
      return;
    }

    const curationConfig = resolveSubmittedCurationConfig(
      {
        targetLanguages: parsed.data.targetLanguages,
        maxDurationSeconds: parsed.data.maxDurationSeconds,
        minAccuracyThreshold: parsed.data.minAccuracyThreshold,
      },
      preset.language,
    );

    const { source, session } = store.createSourceAndSession({
      userId: req.userId!,
      sourceType: 'SAMPLE',
      title: preset.title,
      originalUrl: preset.url,
      detectedLanguage: preset.language,
      curationConfig,
      initialStatus: 'QUEUED',
    });

    if (!parsed.data.progressive) {
      enqueuePipeline(session.id);
    }
    logStructured('info', 'source.sample_submitted', {
      userId: req.userId,
      sessionId: session.id,
      presetId: preset.id,
      progressive: Boolean(parsed.data.progressive),
    });
    sendSuccess(req, res, { sessionId: session.id, sourceId: source.id, status: session.status }, 202);
  });

  // API-016: Get source metadata
  router.get('/sources/:sourceId', requireAuthMiddleware, (req: AppRequest, res) => {
    const sourceId = String(req.params.sourceId);
    if (!isValidRouteId(sourceId)) {
      sendError(req, res, 'VALIDATION_ERROR');
      return;
    }
    const source = store.getSourceForUser(req.userId!, sourceId);
    if (!source) {
      sendError(req, res, 'NOT_FOUND');
      return;
    }
    sendSuccess(req, res, {
      id: source.id,
      sourceType: source.sourceType,
      title: source.title,
      originalUrl: source.originalUrl,
      extractedCharCount: source.extractedCharCount,
      pageCount: source.pageCount,
      detectedLanguage: source.detectedLanguage,
      createdAt: source.createdAt,
    });
  });

  return router;
}
