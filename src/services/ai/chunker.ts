import {
  CHUNK_DEFAULT_OVERLAP_TOKENS,
  CHUNK_HARD_MAX_TOKENS,
  CHUNK_MAX_TARGET_TOKENS,
  CHUNK_MIN_TARGET_TOKENS,
  type ChunkedDocumentResult,
  type ChunkingOptions,
  type ChunkPageInput,
  type ContentLanguage,
  type DocumentChunk,
  type PageExtractionDiagnostic,
  type SupportedScriptLanguage,
} from './types.js';

export type {
  ChunkedDocumentResult,
  ChunkingOptions,
  ChunkPageInput,
  DocumentChunk,
};

const utf8Decoder = new TextDecoder('utf-8', { fatal: false, ignoreBOM: true });

// ============================================================================
// 1. Full UTF-8 Normalization & Script/Language Detection (EN / AR / RU)
// ============================================================================

/**
 * Decodes raw bytes (strict UTF-8, BOM-safe) if needed, applies Unicode NFC
 * normalization, strips NUL and non-printable ASCII control characters
 * (preserving `\n` and `\t` semantics), and normalizes spacing without
 * altering RTL Arabic ordering, Arabic tashkeel/diacritics, or Cyrillic code points.
 */
export function normalizeUtf8Text(input: string | Uint8Array | Buffer): string {
  const raw = typeof input === 'string' ? input : utf8Decoder.decode(input);

  return raw
    .normalize('NFC')
    // Strip NUL and C0/DEL control chars except \t (0x09), \n (0x0A), \r (0x0D)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    // Normalize CRLF and standalone CR to LF
    .replace(/\r\n?/g, '\n')
    // Collapse horizontal whitespace (spaces, tabs, NBSP) to single space
    .replace(/[ \t\u00A0]+/g, ' ')
    // Remove trailing/leading horizontal space around line breaks
    .replace(/ *\n */g, '\n')
    // Collapse 3+ consecutive newlines to a single blank line
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Detects dominant script (`'en' | 'ar' | 'ru' | 'mixed'`) at a >= 60% threshold
 * and maps it to EduScroll's downstream `ContentLanguage` (`'en' | 'ar' | 'mixed'`).
 */
export function detectScriptAndLanguage(text: string): {
  detectedLanguage: ContentLanguage;
  detectedScript: SupportedScriptLanguage;
} {
  const arabicCount = (text.match(/[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/g) ?? []).length;
  const cyrillicCount = (text.match(/[\u0400-\u052F]/g) ?? []).length;
  const latinCount = (text.match(/[A-Za-z\u00C0-\u024F]/g) ?? []).length;

  const totalLetters = arabicCount + cyrillicCount + latinCount;
  if (totalLetters === 0) {
    return { detectedLanguage: 'en', detectedScript: 'en' };
  }

  const arabicRatio = arabicCount / totalLetters;
  const cyrillicRatio = cyrillicCount / totalLetters;
  const latinRatio = latinCount / totalLetters;

  let detectedScript: SupportedScriptLanguage;
  if (arabicRatio >= 0.6) {
    detectedScript = 'ar';
  } else if (cyrillicRatio >= 0.6) {
    detectedScript = 'ru';
  } else if (latinRatio >= 0.6) {
    detectedScript = 'en';
  } else {
    detectedScript = 'mixed';
  }

  let detectedLanguage: ContentLanguage;
  if (arabicRatio >= 0.65) {
    detectedLanguage = 'ar';
  } else if (latinRatio >= 0.65) {
    detectedLanguage = 'en';
  } else if (detectedScript === 'ru') {
    // Cyrillic-dominant with no Arabic stays compatible with TargetLanguage ('en' | 'ar')
    detectedLanguage = arabicCount > 0 ? 'mixed' : 'en';
  } else if (detectedScript === 'mixed') {
    detectedLanguage = 'mixed';
  } else {
    // 60%-64.9% primary script with substantial secondary script presence
    detectedLanguage = 'mixed';
  }

  return { detectedLanguage, detectedScript };
}

// ============================================================================
// 2. Fast Deterministic O(n) Token Estimator
// ============================================================================

function isWhitespaceCodePoint(cp: number): boolean {
  return (
    cp === 0x20 ||
    cp === 0x09 ||
    cp === 0x0a ||
    cp === 0x0d ||
    cp === 0x0b ||
    cp === 0x0c ||
    cp === 0xa0 ||
    (cp >= 0x2000 && cp <= 0x200b) ||
    cp === 0x2028 ||
    cp === 0x2029 ||
    cp === 0x3000 ||
    cp === 0xfeff
  );
}

function isArabicCodePoint(cp: number): boolean {
  return (
    (cp >= 0x0600 && cp <= 0x06ff) ||
    (cp >= 0x0750 && cp <= 0x077f) ||
    (cp >= 0x08a0 && cp <= 0x08ff) ||
    (cp >= 0xfb50 && cp <= 0xfdff) ||
    (cp >= 0xfe70 && cp <= 0xfeff)
  );
}

function isCyrillicCodePoint(cp: number): boolean {
  return cp >= 0x0400 && cp <= 0x052f;
}

function isLatinCodePoint(cp: number): boolean {
  return (
    (cp >= 0x41 && cp <= 0x5a) ||
    (cp >= 0x61 && cp <= 0x7a) ||
    (cp >= 0x00c0 && cp <= 0x024f)
  );
}

function isCjkCodePoint(cp: number): boolean {
  return (
    (cp >= 0x3040 && cp <= 0x30ff) ||
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0xac00 && cp <= 0xd7af) ||
    (cp >= 0x20000 && cp <= 0x2a6df)
  );
}

/**
 * Deterministic, zero-dependency O(n) BPE token estimator calibrated across scripts:
 * - Latin: max(words * 1.3, latinChars / 3.8)
 * - Arabic & Cyrillic: chars / 2.2
 * - CJK: chars / 1.5
 * - Digits/punctuation/symbols: chars / 2.5
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;

  let nonWhitespaceChars = 0;
  let latinChars = 0;
  let latinWords = 0;
  let inLatinWord = false;
  let arabicAndCyrillicChars = 0;
  let cjkChars = 0;
  let otherChars = 0;

  for (let i = 0; i < text.length; ) {
    const cp = text.codePointAt(i) ?? 0;
    const step = cp > 0xffff ? 2 : 1;
    i += step;

    if (isWhitespaceCodePoint(cp)) {
      inLatinWord = false;
      continue;
    }

    nonWhitespaceChars += 1;

    if (isLatinCodePoint(cp)) {
      latinChars += 1;
      if (!inLatinWord) {
        latinWords += 1;
        inLatinWord = true;
      }
    } else {
      inLatinWord = false;
      if (isArabicCodePoint(cp) || isCyrillicCodePoint(cp)) {
        arabicAndCyrillicChars += 1;
      } else if (isCjkCodePoint(cp)) {
        cjkChars += 1;
      } else {
        otherChars += 1;
      }
    }
  }

  if (nonWhitespaceChars === 0) return 0;

  const latinTokens = Math.max(latinWords * 1.3, latinChars / 3.8);
  const multiByteTokens = arabicAndCyrillicChars / 2.2;
  const cjkTokens = cjkChars / 1.5;
  const otherTokens = otherChars / 2.5;

  return Math.ceil(latinTokens + multiByteTokens + cjkTokens + otherTokens);
}

// ============================================================================
// 3. UTF-8 PDF Page Extractor Helper (pdfjs-dist)
// ============================================================================

/**
 * Extracts 1-based pages from a PDF buffer in logical Unicode reading order
 * using `pdfjs-dist/legacy/build/pdf.mjs` with system fonts enabled, preserving
 * UTF-8 Arabic, English, and Russian Cyrillic text and recording EMPTY/UNREADABLE pages.
 */
export async function extractUtf8PdfPages(buffer: Uint8Array | Buffer): Promise<{
  pages: ChunkPageInput[];
  fullText: string;
  pageDiagnostics: PageExtractionDiagnostic[];
  detectedLanguage: ContentLanguage;
  detectedScript: SupportedScriptLanguage;
}> {
  if (!buffer || buffer.byteLength === 0) {
    throw new Error('EMPTY_PDF_BUFFER');
  }

  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(buffer),
    useSystemFonts: true,
    disableFontFace: true,
  });

  const pdfDoc = await loadingTask.promise;

  try {
    const pageCount = pdfDoc.numPages;
    const pages: ChunkPageInput[] = [];
    const pageDiagnostics: PageExtractionDiagnostic[] = [];

    for (let pageNumber = 1; pageNumber <= pageCount; pageNumber++) {
      try {
        const page = await pdfDoc.getPage(pageNumber);
        const content = await page.getTextContent();

        let rawPageText = '';
        for (const item of content.items) {
          if (!('str' in item)) continue;
          const fragment = item.str;
          const hasEol = 'hasEOL' in item && Boolean(item.hasEOL);
          rawPageText += fragment + (hasEol ? '\n' : ' ');
        }

        const normalizedPageText = normalizeUtf8Text(rawPageText);
        pages.push({ pageNumber, text: normalizedPageText });

        if (normalizedPageText.replace(/\s+/g, '').length === 0) {
          pageDiagnostics.push({
            pageNumber,
            status: 'EMPTY',
            charCount: 0,
            subTopicCount: 0,
            reason: 'BLANK_PAGE',
          });
        }
      } catch {
        pages.push({ pageNumber, text: '' });
        pageDiagnostics.push({
          pageNumber,
          status: 'UNREADABLE',
          charCount: 0,
          subTopicCount: 0,
          reason: 'PAGE_READ_ERROR',
        });
      }
    }

    const fullText = normalizeUtf8Text(
      pages
        .map((p) => p.text)
        .filter((t) => t.length > 0)
        .join('\n\n'),
    );
    const { detectedLanguage, detectedScript } = detectScriptAndLanguage(fullText);

    return {
      pages,
      fullText,
      pageDiagnostics,
      detectedLanguage,
      detectedScript,
    };
  } finally {
    await pdfDoc.cleanup();
    await loadingTask.destroy();
  }
}

// ============================================================================
// 4. Smart Semantic Chunker (2,500–3,200 tokens, ~150 overlap, < 3,500 cap)
// ============================================================================

type UnitSeparator = '\n\n' | '\n' | ' ' | '';

interface SemanticUnit {
  pageNumber: number;
  text: string;
  separatorBefore: UnitSeparator;
}

interface ResolvedChunkBounds {
  minTargetTokens: number;
  maxTargetTokens: number;
  overlapTokens: number;
}

function resolveChunkBounds(options?: ChunkingOptions): ResolvedChunkBounds {
  const hardCeiling = CHUNK_HARD_MAX_TOKENS - 1;
  const requestedMax = options?.maxTargetTokens ?? CHUNK_MAX_TARGET_TOKENS;
  const maxTargetTokens = Math.max(1, Math.min(Math.floor(requestedMax), hardCeiling));

  const requestedMin = options?.minTargetTokens ?? CHUNK_MIN_TARGET_TOKENS;
  const minTargetTokens = Math.max(1, Math.min(Math.floor(requestedMin), maxTargetTokens));

  const requestedOverlap = options?.overlapTokens ?? CHUNK_DEFAULT_OVERLAP_TOKENS;
  const maxAllowedOverlap = maxTargetTokens <= 4 ? 0 : Math.floor(maxTargetTokens * 0.4);
  const overlapTokens = Math.max(0, Math.min(Math.floor(requestedOverlap), maxAllowedOverlap));

  return {
    minTargetTokens,
    maxTargetTokens,
    overlapTokens,
  };
}

function splitIntoSubUnits(
  unit: SemanticUnit,
  pattern: RegExp,
  innerSeparator: UnitSeparator,
): SemanticUnit[] | null {
  const parts = unit.text
    .split(pattern)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

  if (parts.length < 2) return null;

  return parts.map((part, index) => ({
    pageNumber: unit.pageNumber,
    text: part,
    separatorBefore: index === 0 ? unit.separatorBefore : innerSeparator,
  }));
}

function splitUnitFiner(unit: SemanticUnit): SemanticUnit[] | null {
  const byParagraph = splitIntoSubUnits(unit, /\n{2,}/, '\n\n');
  if (byParagraph) return byParagraph;

  const bySentence = splitIntoSubUnits(unit, /(?<=[.!?؟۔。])\s+/, ' ');
  if (bySentence) return bySentence;

  const byLine = splitIntoSubUnits(unit, /\n+/, '\n');
  if (byLine) return byLine;

  const byClause = splitIntoSubUnits(unit, /(?<=[,;،؛:–—])\s+/, ' ');
  if (byClause) return byClause;

  const byWord = splitIntoSubUnits(unit, /\s+/, ' ');
  if (byWord) return byWord;

  // Last resort for oversized whitespace-free tokens: split by Unicode code points
  // (Array.from never splits UTF-16 surrogate pairs).
  const codePoints = Array.from(unit.text);
  if (codePoints.length < 2) return null;

  const midpoint = Math.floor(codePoints.length / 2);
  const left = codePoints.slice(0, midpoint).join('');
  const right = codePoints.slice(midpoint).join('');
  if (!left || !right) return null;

  return [
    {
      pageNumber: unit.pageNumber,
      text: left,
      separatorBefore: unit.separatorBefore,
    },
    {
      pageNumber: unit.pageNumber,
      text: right,
      separatorBefore: '',
    },
  ];
}

function renderUnits(units: SemanticUnit[], includePageHeaders: boolean): string {
  if (units.length === 0) return '';

  let out = '';
  let lastPageNumber: number | null = null;

  for (const unit of units) {
    if (!unit.text) continue;

    if (includePageHeaders && unit.pageNumber !== lastPageNumber) {
      if (out.length > 0) {
        out += '\n\n';
      }
      out += `[[PAGE ${unit.pageNumber}]]\n${unit.text}`;
      lastPageNumber = unit.pageNumber;
      continue;
    }

    if (out.length === 0) {
      out = unit.text;
    } else {
      const sep = unit.separatorBefore || '';
      out += `${sep}${unit.text}`;
    }
    lastPageNumber = unit.pageNumber;
  }

  return out;
}

function takeTailAligned(unit: SemanticUnit, maxTokens: number): SemanticUnit[] {
  if (maxTokens <= 0 || !unit.text) return [];

  // 1. Try sentence-aligned tail
  const sentences = unit.text
    .split(/(?<=[.!?؟۔。])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  if (sentences.length >= 2) {
    const picked: string[] = [];
    for (let i = sentences.length - 1; i >= 0; i--) {
      const candidate = [sentences[i], ...picked].join(' ');
      if (estimateTokens(candidate) <= maxTokens) {
        picked.unshift(sentences[i]);
      } else {
        break;
      }
    }
    if (picked.length > 0) {
      return picked.map((text, idx) => ({
        pageNumber: unit.pageNumber,
        text,
        separatorBefore: idx === 0 ? unit.separatorBefore : ' ',
      }));
    }
    // If even the final sentence exceeds maxTokens, fall through to word-level on that sentence
    const lastSentence = sentences[sentences.length - 1];
    return takeWordTailAligned(lastSentence, unit.pageNumber, unit.separatorBefore, maxTokens);
  }

  return takeWordTailAligned(unit.text, unit.pageNumber, unit.separatorBefore, maxTokens);
}

function takeWordTailAligned(
  text: string,
  pageNumber: number,
  initialSeparator: UnitSeparator,
  maxTokens: number,
): SemanticUnit[] {
  if (maxTokens <= 0 || !text) return [];

  const words = text
    .split(/\s+/)
    .map((w) => w.trim())
    .filter(Boolean);

  if (words.length >= 2) {
    const picked: string[] = [];
    for (let i = words.length - 1; i >= 0; i--) {
      const candidate = [words[i], ...picked].join(' ');
      if (estimateTokens(candidate) <= maxTokens) {
        picked.unshift(words[i]);
      } else {
        break;
      }
    }
    if (picked.length > 0) {
      return picked.map((word, idx) => ({
        pageNumber,
        text: word,
        separatorBefore: idx === 0 ? initialSeparator : ' ',
      }));
    }
  }

  // Fallback for single massive unbroken token: take suffix code points safely
  const codePoints = Array.from(words[words.length - 1] ?? text);
  if (codePoints.length === 0) return [];

  // Binary search suffix length whose token estimate fits within maxTokens
  let low = 1;
  let high = codePoints.length;
  let bestLen = 0;

  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const slice = codePoints.slice(codePoints.length - mid).join('');
    if (estimateTokens(slice) <= maxTokens) {
      bestLen = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }

  if (bestLen <= 0) return [];

  return [
    {
      pageNumber,
      text: codePoints.slice(codePoints.length - bestLen).join(''),
      separatorBefore: initialSeparator,
    },
  ];
}

function extractOverlapUnits(
  bodyUnits: SemanticUnit[],
  overlapBudget: number,
): { overlapUnits: SemanticUnit[]; overlapTokens: number } {
  if (overlapBudget <= 0 || bodyUnits.length === 0) {
    return { overlapUnits: [], overlapTokens: 0 };
  }

  const selected: SemanticUnit[] = [];

  for (let i = bodyUnits.length - 1; i >= 0; i--) {
    const unit = bodyUnits[i];
    const candidate = [unit, ...selected];
    const candidateTokens = estimateTokens(renderUnits(candidate, false));

    if (candidateTokens <= overlapBudget) {
      selected.unshift(unit);
      continue;
    }

    const currentTokens = estimateTokens(renderUnits(selected, false));
    const remainingBudget = overlapBudget - currentTokens;
    if (remainingBudget > 0) {
      const partialTail = takeTailAligned(unit, remainingBudget);
      if (partialTail.length > 0) {
        const refinedCandidate = [...partialTail, ...selected];
        if (estimateTokens(renderUnits(refinedCandidate, false)) <= overlapBudget) {
          selected.unshift(...partialTail);
        }
      }
    }
    break;
  }

  if (selected.length === 0) {
    return { overlapUnits: [], overlapTokens: 0 };
  }

  const overlapTokens = estimateTokens(renderUnits(selected, false));
  return { overlapUnits: selected, overlapTokens };
}

function buildChunksFromUnits(
  initialUnits: SemanticUnit[],
  bounds: ResolvedChunkBounds,
  includePageHeaders: boolean,
  explicitPageNumbers?: number[],
): DocumentChunk[] {
  if (initialUnits.length === 0) return [];

  const queue: SemanticUnit[] = [...initialUnits];
  const rawChunks: Array<{
    text: string;
    estimatedTokens: number;
    overlapTokens: number;
    pageNumbers: number[];
    detectedScript: SupportedScriptLanguage;
  }> = [];

  let overlapUnits: SemanticUnit[] = [];
  let currentOverlapTokens = 0;
  let currentBodyUnits: SemanticUnit[] = [];

  const getActiveUnits = (): SemanticUnit[] =>
    overlapUnits.length > 0 ? [...overlapUnits, ...currentBodyUnits] : currentBodyUnits;

  const flushCurrentChunk = (): void => {
    if (currentBodyUnits.length === 0) return;

    const allUnits = getActiveUnits();
    const text = renderUnits(allUnits, includePageHeaders);
    const estimatedTokens = estimateTokens(text);
    const plainBodyText = renderUnits(allUnits, false);
    const { detectedScript } = detectScriptAndLanguage(plainBodyText);

    const pageNumbers = explicitPageNumbers
      ? explicitPageNumbers
      : Array.from(new Set(allUnits.map((u) => u.pageNumber))).sort((a, b) => a - b);

    rawChunks.push({
      text,
      estimatedTokens,
      overlapTokens: rawChunks.length === 0 ? 0 : currentOverlapTokens,
      pageNumbers,
      detectedScript,
    });

    const nextOverlap = extractOverlapUnits(currentBodyUnits, bounds.overlapTokens);
    overlapUnits = nextOverlap.overlapUnits;
    currentOverlapTokens = nextOverlap.overlapTokens;
    currentBodyUnits = [];
  };

  let currentEstimatedTokens = 0;

  while (queue.length > 0) {
    const nextUnit = queue.shift()!;
    const candidateUnits = [...getActiveUnits(), nextUnit];
    const candidateText = renderUnits(candidateUnits, includePageHeaders);
    const candidateTokens = estimateTokens(candidateText);

    if (candidateTokens <= bounds.maxTargetTokens) {
      currentBodyUnits.push(nextUnit);
      currentEstimatedTokens = candidateTokens;
      continue;
    }

    // Reserve overlap budget inside maxTargetTokens so total tokens stay < CHUNK_HARD_MAX_TOKENS
    const effectiveBodyMax = Math.max(1, bounds.maxTargetTokens - currentOverlapTokens);
    const nextUnitTokens = estimateTokens(nextUnit.text);
    const canSplitIntoSmaller = splitUnitFiner(nextUnit);

    // Split finer if current chunk is still empty, below minTargetTokens, or unit alone exceeds a fresh chunk
    if (
      canSplitIntoSmaller &&
      (currentBodyUnits.length === 0 ||
        currentEstimatedTokens < bounds.minTargetTokens ||
        nextUnitTokens > effectiveBodyMax)
    ) {
      queue.unshift(...canSplitIntoSmaller);
      continue;
    }

    if (currentBodyUnits.length > 0) {
      flushCurrentChunk();
      // Account for the newly computed overlap in the fresh chunk
      currentEstimatedTokens = estimateTokens(renderUnits(overlapUnits, includePageHeaders));
      queue.unshift(nextUnit);
      continue;
    }

    // Defensive fallback when nextUnit is a 1-codepoint indivisible token
    currentBodyUnits.push(nextUnit);
    currentEstimatedTokens = candidateTokens;
  }

  flushCurrentChunk();

  const totalChunks = rawChunks.length;
  return rawChunks.map((chunk, chunkIndex) => ({
    chunkIndex,
    totalChunks,
    text: chunk.text,
    estimatedTokens: chunk.estimatedTokens,
    overlapTokens: chunk.overlapTokens,
    charCount: chunk.text.length,
    pageNumbers: chunk.pageNumbers,
    primaryPageNumber: chunk.pageNumbers[0] ?? 1,
    detectedScript: chunk.detectedScript,
  }));
}

function pageTextToParagraphUnits(pageNumber: number, normalizedText: string): SemanticUnit[] {
  if (!normalizedText) return [];
  const paragraphs = normalizedText
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);

  return paragraphs.map((text) => ({
    pageNumber,
    text,
    separatorBefore: '\n\n',
  }));
}

/**
 * Splits raw UTF-8 text into semantic chunks targeting 2,500–3,200 tokens with
 * ~150-token sentence/word-aligned overlap, strictly capped below 3,500 tokens.
 */
export function chunkTextForFreeTier(
  rawText: string,
  options?: ChunkingOptions & { primaryPageNumber?: number; pageNumbers?: number[] },
): DocumentChunk[] {
  const normalized = normalizeUtf8Text(rawText);
  if (!normalized) return [];

  const bounds = resolveChunkBounds(options);

  let explicitPageNumbers: number[] | undefined;
  if (options?.pageNumbers && options.pageNumbers.length > 0) {
    const cleaned = Array.from(
      new Set(
        options.pageNumbers
          .map((n) => Math.floor(n))
          .filter((n) => Number.isFinite(n) && n >= 1),
      ),
    ).sort((a, b) => a - b);
    if (cleaned.length > 0) {
      explicitPageNumbers = cleaned;
    }
  }

  const primaryPage =
    options?.primaryPageNumber && Number.isFinite(options.primaryPageNumber) && options.primaryPageNumber >= 1
      ? Math.floor(options.primaryPageNumber)
      : explicitPageNumbers?.[0] ?? 1;

  if (!explicitPageNumbers) {
    explicitPageNumbers = [primaryPage];
  }

  const units = pageTextToParagraphUnits(primaryPage, normalized);
  return buildChunksFromUnits(units, bounds, false, explicitPageNumbers);
}

/**
 * Processes all 1-based document pages (1..50+ with no 12-page truncation),
 * normalizes UTF-8 text, records EMPTY pages in `pageDiagnostics`, embeds `[[PAGE N]]`
 * headers in chunks, and produces 2,500–3,200 token semantic chunks (< 3,500 hard cap).
 */
export function chunkDocumentPagesForFreeTier(
  pages: ChunkPageInput[],
  options?: ChunkingOptions,
): ChunkedDocumentResult {
  const bounds = resolveChunkBounds(options);
  const sortedPages = [...pages]
    .map((page, index) => ({
      pageNumber:
        Number.isInteger(page.pageNumber) && page.pageNumber >= 1 ? page.pageNumber : index + 1,
      text: normalizeUtf8Text(page.text ?? ''),
    }))
    .sort((a, b) => a.pageNumber - b.pageNumber);

  const pageDiagnostics: PageExtractionDiagnostic[] = [];
  const nonEmptyPages: ChunkPageInput[] = [];
  const allUnits: SemanticUnit[] = [];

  for (const page of sortedPages) {
    if (page.text.replace(/\s+/g, '').length === 0) {
      pageDiagnostics.push({
        pageNumber: page.pageNumber,
        status: 'EMPTY',
        charCount: 0,
        subTopicCount: 0,
        reason: 'BLANK_PAGE',
      });
      continue;
    }

    nonEmptyPages.push(page);
    allUnits.push(...pageTextToParagraphUnits(page.pageNumber, page.text));
  }

  const normalizedText = normalizeUtf8Text(nonEmptyPages.map((p) => p.text).join('\n\n'));
  const { detectedLanguage, detectedScript } = detectScriptAndLanguage(normalizedText);
  const totalEstimatedTokens = estimateTokens(normalizedText);
  const chunks = buildChunksFromUnits(allUnits, bounds, true);

  return {
    normalizedText,
    detectedLanguage,
    detectedScript,
    totalEstimatedTokens,
    chunks,
    pageDiagnostics,
  };
}
