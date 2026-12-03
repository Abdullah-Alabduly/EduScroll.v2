import { normalizeTextNFC } from '../shared/contracts.js';
import type { RawPageText } from '../shared/deep-curriculum.js';

const MAX_CLIENT_PAGES = 50;
const MAX_TOTAL_CLIENT_CHARS = 90_000;

/**
 * Extracts text strictly page-by-page (`Page 1`, `Page 2`, ..., `Page N`) in the browser
 * using `pdfjs-dist`, preserving full UTF-8 encoding for Arabic, English, and Russian Cyrillic.
 *
 * Returns `null` cleanly if browser-side extraction cannot initialize (e.g., headless worker
 * restriction), allowing the server's `pdfjs-dist` extraction to take over seamlessly.
 */
export async function extractPdfPagesInBrowser(file: File): Promise<RawPageText[] | null> {
  try {
    const buffer = await file.arrayBuffer();
    if (!buffer || buffer.byteLength === 0) return null;

    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const loadingTask = pdfjs.getDocument({
      data: new Uint8Array(buffer),
      useSystemFonts: true,
      disableFontFace: true,
    });

    const doc = await loadingTask.promise;
    const totalPages = Math.min(doc.numPages, MAX_CLIENT_PAGES);
    const pages: RawPageText[] = [];
    let totalChars = 0;

    for (let pageNumber = 1; pageNumber <= totalPages; pageNumber++) {
      const page = await doc.getPage(pageNumber);
      const content = await page.getTextContent();
      const rawText = content.items
        .map((item) => ('str' in item && typeof item.str === 'string' ? item.str : ''))
        .join(' ')
        .replace(/[ \t]+/g, ' ')
        .trim();

      const normalized = normalizeTextNFC(rawText);
      if (totalChars + normalized.length > MAX_TOTAL_CLIENT_CHARS) {
        const remaining = Math.max(0, MAX_TOTAL_CLIENT_CHARS - totalChars);
        pages.push({
          pageNumber,
          text: normalized.slice(0, remaining),
        });
        break;
      }

      totalChars += normalized.length;
      pages.push({
        pageNumber,
        text: normalized,
      });
    }

    await loadingTask.destroy().catch(() => {});

    const nonEmptyCount = pages.filter((p) => p.text.length >= 20).length;
    return nonEmptyCount > 0 ? pages : null;
  } catch {
    // Graceful fallback: server-side pdfjs-dist extraction handles PDFs identically
    return null;
  }
}
