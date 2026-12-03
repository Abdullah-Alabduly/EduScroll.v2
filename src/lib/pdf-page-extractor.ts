import { normalizeTextNFC } from '../shared/contracts.js';
import type { RawPageText } from '../shared/deep-curriculum.js';
import {
  needsMultimodalPdfRecovery,
  type PdfTextItemLike,
  reconstructPdfPageTextFromItems,
} from '../shared/pdf-text-recovery.js';

const MAX_CLIENT_PAGES = 50;
const MAX_TOTAL_CLIENT_CHARS = 90_000;

/**
 * Extracts text strictly page-by-page (`Page 1`, `Page 2`, ..., `Page N`) in the browser
 * using `pdfjs-dist` with Arabic-safe geometry reconstruction, Presentation Form NFKC,
 * visual RTL reordering, and Windows-1256 mojibake recovery.
 *
 * Returns `null` cleanly if browser-side extraction fails OR if the PDF requires server-side
 * multimodal OCR recovery (custom non-Unicode Arabic fonts / scanned pages), allowing the
 * server's clean extracted/OCR pages to take over seamlessly.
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
      const reconstructed = reconstructPdfPageTextFromItems(
        content.items as readonly PdfTextItemLike[],
      );
      const normalized = normalizeTextNFC(reconstructed.text);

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

    const combined = pages
      .map((p) => p.text)
      .filter((t) => t.length > 0)
      .join('\n\n');

    // If the PDF still looks garbled or scanned in the browser, return null so the server's
    // CMap + Gemini multimodal OCR extracted pages are used instead of broken browser text.
    if (needsMultimodalPdfRecovery(combined, 120).needed) {
      return null;
    }

    const nonEmptyCount = pages.filter((p) => p.text.length >= 20).length;
    return nonEmptyCount > 0 ? pages : null;
  } catch {
    // Graceful fallback: server-side extraction & multimodal OCR handles PDFs seamlessly
    return null;
  }
}
