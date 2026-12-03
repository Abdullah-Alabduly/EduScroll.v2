import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import { recoverPdfPageText } from '../../src/shared/pdf-text-recovery.ts';
import { logPipelineEvent, redactSensitiveText } from './shared.ts';

const OCR_PRIMARY_MODEL = 'gemini-4-hydrogen';
const OCR_FALLBACK_MODEL = 'gemini-3.1-flash-lite';
const DEFAULT_OCR_TIMEOUT_MS = 45_000;

export interface MultimodalPdfExtractionResult {
  pages: string[];
  modelUsed: string;
}

export type MultimodalPdfExtractorFn = (
  buffer: Buffer,
  meta: { pageCount: number; originalFilename: string },
) => Promise<MultimodalPdfExtractionResult | null>;

function getConfiguredGeminiApiKey(): string | null {
  const raw = process.env.GEMINI_API_KEY?.trim();
  if (!raw || raw.toUpperCase().startsWith('MY_') || raw.toUpperCase().startsWith('YOUR_')) {
    return null;
  }
  return raw;
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('GEMINI_PDF_OCR_TIMEOUT')), timeoutMs);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

const PDF_OCR_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    pages: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          pageNumber: {
            type: Type.INTEGER,
            description: '1-based page number of the PDF document.',
          },
          text: {
            type: Type.STRING,
            description:
              'Faithful Unicode text extracted visually from this page in its original language and logical reading order.',
          },
        },
        required: ['pageNumber', 'text'],
      },
    },
  },
  required: ['pages'],
};

/**
 * Parses Gemini's structured JSON page output (or falls back to [[PAGE N]] markers if truncated)
 * into an exact 1-based page array of length `pageCount`.
 */
export function parseMultimodalOcrPages(rawOutput: string, expectedPageCount: number): string[] {
  const trimmed = rawOutput.trim();
  if (!trimmed) return [];

  const targetCount = Math.max(1, expectedPageCount);
  const pageMap = new Map<number, string>();

  // 1. Try JSON parsing (direct or fenced)
  const jsonCandidate = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  try {
    const parsed = JSON.parse(jsonCandidate) as {
      pages?: Array<{ pageNumber?: unknown; text?: unknown }>;
    };
    if (parsed && Array.isArray(parsed.pages)) {
      for (const entry of parsed.pages) {
        const num = Number(entry?.pageNumber);
        const text = typeof entry?.text === 'string' ? entry.text.trim() : '';
        if (Number.isInteger(num) && num >= 1 && num <= Math.max(targetCount, 50) && text) {
          const recovered = recoverPdfPageText(text).text;
          if (recovered) {
            pageMap.set(num, recovered);
          }
        }
      }
    }
  } catch {
    // Fallback below if JSON was truncated on a very large PDF
  }

  // 2. Fallback: extract [[PAGE N]] delimited blocks or plain text if JSON didn't yield pages
  if (pageMap.size === 0) {
    const markerRe = /\[\[\s*PAGE\s+(\d+)\s*\]\]/gi;
    const matches = Array.from(trimmed.matchAll(markerRe));
    if (matches.length > 0) {
      for (let i = 0; i < matches.length; i++) {
        const match = matches[i]!;
        const num = Number(match[1]);
        const startIdx = (match.index ?? 0) + match[0].length;
        const endIdx = i + 1 < matches.length ? (matches[i + 1]!.index ?? trimmed.length) : trimmed.length;
        const chunk = trimmed.slice(startIdx, endIdx).trim();
        if (Number.isInteger(num) && num >= 1 && num <= Math.max(targetCount, 50) && chunk) {
          pageMap.set(num, recoverPdfPageText(chunk).text);
        }
      }
    } else if (!trimmed.startsWith('{') && trimmed.length >= 60) {
      // Plain verbatim fallback text
      pageMap.set(1, recoverPdfPageText(trimmed).text);
    }
  }

  if (pageMap.size === 0) return [];

  const maxPage = Math.max(targetCount, ...pageMap.keys());
  const pages: string[] = [];
  for (let p = 1; p <= maxPage; p++) {
    pages.push(pageMap.get(p) ?? '');
  }
  return pages;
}

/**
 * Server-side multimodal PDF text extraction fallback using Gemini (`@google/genai`).
 * Visually reads PDF pages directly (like a human reader), solving:
 * - Legacy / non-Unicode Arabic fonts with missing or corrupted ToUnicode CMaps
 * - Scanned image-only PDFs in Arabic, English, Russian, French, CJK, or ANY language
 * - Complex multi-column / mixed RTL+LTR academic slides and textbooks
 */
export async function extractPdfPagesWithGemini(
  buffer: Buffer,
  meta: { pageCount: number; originalFilename: string },
): Promise<MultimodalPdfExtractionResult | null> {
  const apiKey = getConfiguredGeminiApiKey();
  if (!apiKey) {
    logPipelineEvent(
      'info',
      'source.pdf_multimodal_ocr_skipped_no_key',
      { stage: 'EXTRACTING' },
      { pageCount: meta.pageCount },
    );
    return null;
  }

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });

  const pdfBase64 = buffer.toString('base64');
  const systemInstruction = [
    'You are a high-precision multilingual PDF OCR and text extraction engine.',
    'Visually read every page of the attached PDF and transcribe all educational text faithfully in clean, standard UTF-8 Unicode.',
    'Support ANY language accurately — especially Arabic (standard connected Unicode in natural right-to-left logical reading order, never reversed or spaced letters), English, Russian, French, German, Persian, Urdu, and mixed bilingual documents.',
    'Preserve headings, definitions, bullet points, formulas, and technical terms in their ORIGINAL language without translating, summarizing, or adding commentary.',
    'Return ONLY valid JSON matching the exact schema with 1-based pageNumber entries.',
  ].join(' ');

  const promptText = [
    `Filename: ${meta.originalFilename}`,
    `Expected page count: ${meta.pageCount}`,
    'Extract the readable text of every page in exact 1-based page order.',
    'If a page is completely blank or contains only decorative graphics with no text, omit it or return an empty string for that pageNumber.',
  ].join('\n');

  const models = [OCR_PRIMARY_MODEL, OCR_FALLBACK_MODEL];

  for (const model of models) {
    try {
      const thinkingLevel =
        model === OCR_FALLBACK_MODEL ? ThinkingLevel.MINIMAL : ThinkingLevel.LOW;

      const response = await withTimeout(
        ai.models.generateContent({
          model,
          contents: {
            parts: [
              {
                inlineData: {
                  mimeType: 'application/pdf',
                  data: pdfBase64,
                },
              },
              { text: promptText },
            ],
          },
          config: {
            systemInstruction,
            responseMimeType: 'application/json',
            responseSchema: PDF_OCR_RESPONSE_SCHEMA,
            thinkingConfig: { thinkingLevel },
          },
        }),
        DEFAULT_OCR_TIMEOUT_MS,
      );

      const pages = parseMultimodalOcrPages(response.text ?? '', meta.pageCount);
      const nonEmptyChars = pages.join('').replace(/\s+/g, '').length;
      if (nonEmptyChars >= 80) {
        logPipelineEvent(
          'info',
          'source.pdf_multimodal_ocr_succeeded',
          { stage: 'EXTRACTING' },
          {
            model,
            pageCount: meta.pageCount,
            extractedPages: pages.filter((p) => p.length > 0).length,
            extractedChars: nonEmptyChars,
          },
        );
        return { pages, modelUsed: model };
      }
    } catch (err) {
      logPipelineEvent(
        'warn',
        'source.pdf_multimodal_ocr_attempt_failed',
        { stage: 'EXTRACTING', failureCategory: 'MULTIMODAL_OCR_ERROR' },
        {
          model,
          error: redactSensitiveText(err instanceof Error ? err.message : 'unknown', 180),
        },
      );
    }
  }

  return null;
}
