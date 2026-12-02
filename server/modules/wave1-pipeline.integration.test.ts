import assert from 'node:assert/strict';
import test from 'node:test';
import {
  segmentDocumentPages,
  type PageExtractionDiagnostic,
} from '../../src/shared/sequential-curation.js';
import { GeminiAnalysisAdapter } from './ai-analysis.js';
import { extractTextFromPdfBuffer, SourceExtractionError } from './sources.js';

/**
 * Builds a minimal, spec-compliant multi-page PDF 1.4 buffer in memory
 * so integration tests exercise real `pdfjs-dist` parsing without external fixture files.
 */
function buildValidMultiPagePdfBuffer(pageTexts: string[]): Buffer {
  const escapePdfText = (input: string) =>
    input.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');

  // Object layout:
  // 1: Catalog
  // 2: Pages
  // 3: Font (Helvetica)
  // For each page i (0-based):
  //   pageObjId    = 4 + i * 2
  //   contentObjId = 5 + i * 2
  const objects: Array<{ id: number; body: string }> = [];
  const pageObjIds = pageTexts.map((_, i) => 4 + i * 2);

  objects.push({
    id: 1,
    body: '<< /Type /Catalog /Pages 2 0 R >>',
  });
  objects.push({
    id: 2,
    body: `<< /Type /Pages /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageObjIds.length} >>`,
  });
  objects.push({
    id: 3,
    body: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  });

  pageTexts.forEach((rawText, idx) => {
    const pageObjId = 4 + idx * 2;
    const contentObjId = 5 + idx * 2;
    const lines = rawText
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);

    let stream = '';
    if (lines.length > 0) {
      const ops = lines
        .map((line, lineIdx) => `1 0 0 1 50 ${740 - lineIdx * 18} Tm (${escapePdfText(line)}) Tj`)
        .join('\n');
      stream = `BT\n/F1 12 Tf\n${ops}\nET\n`;
    }
    const streamBytes = Buffer.byteLength(stream, 'latin1');

    objects.push({
      id: pageObjId,
      body: `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentObjId} 0 R >>`,
    });
    objects.push({
      id: contentObjId,
      body: `<< /Length ${streamBytes} >>\nstream\n${stream}endstream`,
    });
  });

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];

  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'latin1'));
    pdf += `${obj.id} 0 obj\n${obj.body}\nendobj\n`;
  }

  const xrefOffset = Buffer.byteLength(pdf, 'latin1');
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += '0000000000 65535 f \n';
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;

  return Buffer.from(pdf, 'latin1');
}

test('Integration: PDF -> page extraction -> segmentation -> concept extraction preserves exact page numbers across blank pages', async () => {
  const pdfBuffer = buildValidMultiPagePdfBuffer([
    'Binary Search operates on a sorted array by repeatedly comparing the target value to the midpoint element and discarding half of the search space each iteration for O(log n) logarithmic time complexity.',
    '', // Page 2 is intentionally blank
    'Hash Tables map keys to bucket indices using a hash function and resolve collisions through separate chaining with linked lists or open addressing with linear probing.',
  ]);

  // Stage 1A: Real pdfjs-dist extraction
  const extracted = await extractTextFromPdfBuffer(pdfBuffer, 'algorithms_lecture.pdf');
  assert.equal(extracted.pageCount, 3);
  assert.equal(extracted.pages.length, 3);
  assert.ok(extracted.pages[0]!.includes('Binary Search'));
  assert.equal(extracted.pages[1], '');
  assert.ok(extracted.pages[2]!.includes('Hash Tables'));
  assert.equal(extracted.pageDiagnostics.length, 1);
  assert.equal(extracted.pageDiagnostics[0]?.pageNumber, 2);
  assert.equal(extracted.pageDiagnostics[0]?.status, 'EMPTY');

  // Stage 1B: Segmentation preserving exact 1-based page numbers
  const segmentation = segmentDocumentPages(extracted.text, extracted.pages, {
    initialDiagnostics: extracted.pageDiagnostics,
  });
  assert.deepEqual(
    segmentation.pages.map((p) => p.pageNumber),
    [1, 3],
  );
  assert.equal(segmentation.diagnostics.length, 1);
  assert.equal(segmentation.diagnostics[0]?.pageNumber, 2);
  assert.equal(segmentation.diagnostics[0]?.status, 'EMPTY');

  // Stage 2: Gemini sequential extraction with injected mock model
  let observedPrompt = '';
  const adapter = new GeminiAnalysisAdapter({
    models: ['gemini-4-hydrogen'],
    retryBaseDelayMs: 0,
    generateContent: async (params) => {
      observedPrompt = params.contents;
      return {
        text: JSON.stringify({
          summary: 'Lecture covering binary search on sorted arrays and hash table collision strategies.',
          difficulty: 'INTERMEDIATE',
          pages: [
            {
              pageNumber: 1,
              mainTopics: ['Binary Search'],
              subTopics: [
                {
                  unitId: 'p1_u1',
                  orderIndex: 1,
                  title: 'Binary Search Midpoint Halving',
                  conceptSummary:
                    'Binary search compares the target against the midpoint of a sorted array and halves the remaining interval each step.',
                  keywordsPrimary: ['Binary Search', 'Sorted Array'],
                  keywordsEnglish: ['Binary Search', 'O(log n)'],
                  searchQueries: {
                    en: ['Binary Search in 100 seconds', 'Binary Search explained simply #shorts'],
                  },
                },
              ],
            },
            {
              pageNumber: 3,
              mainTopics: ['Hash Tables'],
              subTopics: [
                {
                  unitId: 'p3_u1',
                  orderIndex: 1,
                  title: 'Hash Collision Resolution',
                  conceptSummary:
                    'Hash tables handle colliding keys using separate chaining linked lists or open addressing linear probing.',
                  keywordsPrimary: ['Hash Table', 'Collision Resolution'],
                  keywordsEnglish: ['Hash Table', 'Separate Chaining', 'Open Addressing'],
                  searchQueries: {
                    en: ['Hash Table collisions explained simply #shorts', 'Separate Chaining vs Open Addressing'],
                  },
                },
              ],
            },
          ],
        }),
      };
    },
  });

  const extraction = await adapter.analyzePagesSequentially({
    title: extracted.title,
    pages: segmentation.pages,
    targetLanguages: ['en'],
    detectedLanguage: extracted.language,
  });

  // Verify Page 1 and Page 3 markers were sent (and blank Page 2 was NOT shifted or sent)
  assert.ok(observedPrompt.includes('[[PAGE 1]]'));
  assert.ok(!observedPrompt.includes('[[PAGE 2]]'));
  assert.ok(observedPrompt.includes('[[PAGE 3]]'));

  assert.deepEqual(
    extraction.pages.map((p) => p.pageNumber),
    [1, 3],
  );
  assert.equal(extraction.pages[0]?.subTopics[0]?.unitId, 'p1_u1');
  assert.equal(extraction.pages[1]?.subTopics[0]?.unitId, 'p3_u1');

  // Merged Stage 1 + Stage 2 diagnostics cleanly account for every page 1..3
  const merged = new Map<number, PageExtractionDiagnostic>();
  for (const d of segmentation.diagnostics) merged.set(d.pageNumber, d);
  for (const d of extraction.pageDiagnostics) merged.set(d.pageNumber, d);
  assert.equal(merged.get(1)?.status, 'EXTRACTED');
  assert.equal(merged.get(2)?.status, 'EMPTY');
  assert.equal(merged.get(3)?.status, 'EXTRACTED');
});

test('Integration: corrupted or non-PDF buffers fail cleanly with SourceExtractionError', async () => {
  await assert.rejects(
    () => extractTextFromPdfBuffer(Buffer.from('not a pdf document', 'utf8'), 'bad.pdf'),
    (err: unknown) => err instanceof SourceExtractionError && err.code === 'PDF_INVALID_SIGNATURE',
  );

  await assert.rejects(
    () => extractTextFromPdfBuffer(Buffer.from('%PDF-1.4\ncorrupted binary garbage', 'utf8'), 'corrupt.pdf'),
    (err: unknown) => err instanceof SourceExtractionError && err.code === 'PDF_INVALID_SIGNATURE',
  );
});

test('Integration: bounded retry recovers from transient 503 and malformed JSON responses', async () => {
  let attempts = 0;
  const adapter = new GeminiAnalysisAdapter({
    models: ['gemini-4-hydrogen'],
    maxRetries: 2,
    retryBaseDelayMs: 5,
    generateContent: async () => {
      attempts += 1;
      if (attempts === 1) {
        throw new Error('503 UNAVAILABLE: transient upstream failure');
      }
      if (attempts === 2) {
        return { text: '{"pages": [truncated' };
      }
      return {
        text: JSON.stringify({
          summary: 'Explains photosynthesis light reactions clearly.',
          difficulty: 'BEGINNER',
          pages: [
            {
              pageNumber: 1,
              mainTopics: ['Photosynthesis'],
              subTopics: [
                {
                  title: 'Light-Dependent Reactions',
                  conceptSummary:
                    'Chlorophyll absorbs sunlight in thylakoid membranes to generate ATP and NADPH while releasing oxygen.',
                  keywordsPrimary: ['Photosynthesis', 'Thylakoid'],
                  keywordsEnglish: ['Light-Dependent Reactions', 'Photosynthesis'],
                  searchQueries: {
                    en: ['Light-Dependent Reactions explained simply #shorts', 'Photosynthesis in 100 seconds'],
                  },
                },
              ],
            },
          ],
        }),
      };
    },
  });

  const result = await adapter.analyzePagesSequentially({
    title: 'Biology Notes',
    pages: [
      {
        pageNumber: 1,
        text: 'Light-dependent reactions in photosynthesis occur in thylakoid membranes using chlorophyll to synthesize ATP and NADPH.',
      },
    ],
    targetLanguages: ['en'],
    detectedLanguage: 'en',
  });

  assert.equal(attempts, 3);
  assert.equal(result.pages.length, 1);
  assert.equal(result.pages[0]?.subTopics[0]?.title, 'Light-Dependent Reactions');
});

test('Integration: Gemini timeout triggers bounded retries and throws distinguishable AiAnalysisError (no infinite loop)', async () => {
  let attempts = 0;
  const adapter = new GeminiAnalysisAdapter({
    models: ['gemini-4-hydrogen'],
    timeoutMs: 30,
    maxRetries: 2, // 3 total bounded attempts
    retryBaseDelayMs: 5,
    generateContent: async () => {
      attempts += 1;
      // Never resolves within 30ms timeout
      return new Promise((resolve) => {
        const timer = setTimeout(() => resolve({ text: '{}' }), 200);
        timer.unref();
      });
    },
  });

  await assert.rejects(
    () =>
      adapter.analyzePagesSequentially({
        title: 'Stalled Doc',
        pages: [{ pageNumber: 1, text: 'Thermodynamics first law conservation of energy in closed systems.' }],
        targetLanguages: ['en'],
        detectedLanguage: 'en',
      }),
    (err: unknown) =>
      err instanceof Error &&
      err.name === 'AiAnalysisError' &&
      err.message.includes('GEMINI_TIMEOUT'),
  );

  // Strictly bounded: 1 initial attempt + 2 retries = 3 total attempts
  assert.equal(attempts, 3);
});

test('Integration: non-retryable auth error fails fast without retries, while 429 quota switches immediately to fallback model', async () => {
  // 1. Non-retryable error -> 1 call only, zero wasted retries
  let authAttempts = 0;
  const authAdapter = new GeminiAnalysisAdapter({
    models: ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'],
    maxRetries: 2,
    retryBaseDelayMs: 0,
    generateContent: async () => {
      authAttempts += 1;
      throw new Error('403 PERMISSION_DENIED: API_KEY_INVALID AIzaSySECRETKEY123456789');
    },
  });

  await assert.rejects(
    () =>
      authAdapter.analyzePagesSequentially({
        title: 'Auth Fail Doc',
        pages: [{ pageNumber: 1, text: 'Quantum superposition and wave-particle duality principles.' }],
        targetLanguages: ['en'],
        detectedLanguage: 'en',
      }),
    (err: unknown) =>
      err instanceof Error &&
      err.name === 'AiAnalysisError' &&
      !err.message.includes('AIzaSySECRETKEY123456789'),
  );
  assert.equal(authAttempts, 1);

  // 2. Quota 429 on primary switches immediately to fallback model on attempt 2
  const modelsCalled: string[] = [];
  const quotaAdapter = new GeminiAnalysisAdapter({
    models: ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'],
    maxRetries: 2,
    retryBaseDelayMs: 0,
    generateContent: async (params) => {
      modelsCalled.push(params.model);
      if (params.model === 'gemini-4-hydrogen') {
        throw new Error('429 RESOURCE_EXHAUSTED: quota exceeded');
      }
      return {
        text: JSON.stringify({
          summary: 'Explains recursion base cases and call stack unwinding.',
          difficulty: 'BEGINNER',
          pages: [
            {
              pageNumber: 1,
              mainTopics: ['Recursion'],
              subTopics: [
                {
                  title: 'Recursion Base Case',
                  conceptSummary:
                    'A recursive function requires a terminating base case to prevent infinite call stack overflow.',
                  keywordsPrimary: ['Recursion', 'Base Case'],
                  keywordsEnglish: ['Recursion', 'Base Case'],
                  searchQueries: {
                    en: ['Recursion base case explained simply #shorts', 'Recursion in 100 seconds'],
                  },
                },
              ],
            },
          ],
        }),
      };
    },
  });

  const fallbackResult = await quotaAdapter.analyzePagesSequentially({
    title: 'Recursion Guide',
    pages: [{ pageNumber: 1, text: 'Every recursive algorithm needs a base case to terminate cleanly.' }],
    targetLanguages: ['en'],
    detectedLanguage: 'en',
  });

  assert.deepEqual(modelsCalled, ['gemini-4-hydrogen', 'gemini-3.1-flash-lite']);
  assert.equal(fallbackResult.pages.length, 1);
  assert.equal(fallbackResult.pages[0]?.subTopics[0]?.title, 'Recursion Base Case');
});
