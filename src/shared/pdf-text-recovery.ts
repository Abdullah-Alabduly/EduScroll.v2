import { detectArabicGarble, normalizeTextNFC } from './contracts.js';

export interface PdfTextItemLike {
  str?: string;
  transform?: number[];
  width?: number;
  height?: number;
  hasEOL?: boolean;
  dir?: string;
}

const ARABIC_CHAR_RE = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/;
const ARABIC_LETTER_RE = /[\u0621-\u064A\u0671-\u06D3]/;
const ARABIC_COMBINING_RE = /[\u064B-\u065F\u0670\u06D6-\u06ED]/;
const PRESENTATION_FORMS_RUN_RE = /[\uFB50-\uFDFF\uFE70-\uFEFF]+/g;
const LATIN_OR_DIGIT_RE = /[A-Za-z0-9\u0400-\u04FF]/;

// Presentation Forms-B initial glyph forms (appear at logical start of an Arabic word)
const ARABIC_INITIAL_FORMS = new Set([
  '\uFE8B', // يئ initial
  '\uFE91', // ب initial
  '\uFE97', // ت initial
  '\uFE9B', // ث initial
  '\uFE9F', // ج initial
  '\uFEA3', // ح initial
  '\uFEA7', // خ initial
  '\uFEB3', // س initial
  '\uFEB7', // ش initial
  '\uFEBB', // ص initial
  '\uFEBF', // ض initial
  '\uFEC3', // ط initial
  '\uFEC7', // ظ initial
  '\uFECB', // ع initial
  '\uFECF', // غ initial
  '\uFED3', // ف initial
  '\uFED7', // ق initial
  '\uFEDB', // ك initial
  '\uFEDF', // ل initial
  '\uFEE3', // م initial
  '\uFEE7', // ن initial
  '\uFEEB', // ه initial
  '\uFEF3', // ي initial
]);

// Presentation Forms-B final glyph forms (appear at logical end of an Arabic word)
const ARABIC_FINAL_FORMS = new Set([
  '\uFE82', // آ final
  '\uFE84', // أ final
  '\uFE86', // ؤ final
  '\uFE88', // إ final
  '\uFE8A', // ئ final
  '\uFE8E', // ا final
  '\uFE90', // ب final
  '\uFE94', // ة final
  '\uFE96', // ت final
  '\uFE9A', // ث final
  '\uFE9E', // ج final
  '\uFEA2', // ح final
  '\uFEA6', // خ final
  '\uFEAA', // د final
  '\uFEAC', // ذ final
  '\uFEAE', // ر final
  '\uFEB0', // ز final
  '\uFEB2', // س final
  '\uFEB6', // ش final
  '\uFEBA', // ص final
  '\uFEBE', // ض final
  '\uFEC2', // ط final
  '\uFEC6', // ظ final
  '\uFECA', // ع final
  '\uFECE', // غ final
  '\uFED2', // ف final
  '\uFED6', // ق final
  '\uFEDA', // ك final
  '\uFEDE', // ل final
  '\uFEE2', // م final
  '\uFEE6', // ن final
  '\uFEEA', // ه final
  '\uFEEE', // و final
  '\uFEF0', // ى final
  '\uFEF2', // ي final
  '\uFEFC', // لا final
]);

const FORWARD_ARABIC_STOPWORDS = new Set([
  'في',
  'من',
  'على',
  'إلى',
  'الى',
  'هذا',
  'هذه',
  'التي',
  'الذي',
  'عن',
  'مع',
  'أن',
  'ان',
  'ما',
  'هو',
  'هي',
  'يكون',
  'خلال',
  'بعد',
  'قبل',
  'بين',
  'حيث',
  'كما',
  'عند',
  'كل',
  'أو',
  'او',
  'التي',
  'الذين',
]);

const REVERSED_ARABIC_STOPWORDS = new Set([
  'يف', // في
  'نم', // من
  'ىلع', // على
  'ىلإ', // إلى
  'ىلا', // الى
  'اذه', // هذا
  'هذه', // palindrome - excluded below
  'يتلا', // التي
  'يذلا', // الذي
  'نع', // عن
  'عم', // مع
  'نأ', // أن
  'وه', // هو
  'يه', // هي
  'نوكي', // يكون
  'للاخ', // خلال
  'دعب', // بعد
  'لبق', // قبل
  'نيب', // بين
  'ثيح', // حيث
  'امك', // كما
  'دنع', // عند
  'لك', // كل
  'نيذلا', // الذين
]);
REVERSED_ARABIC_STOPWORDS.delete('هذه');

const MIRROR_BRACKETS: Record<string, string> = {
  '(': ')',
  ')': '(',
  '[': ']',
  ']': '[',
  '{': '}',
  '}': '{',
  '«': '»',
  '»': '«',
  '<': '>',
  '>': '<',
};

/**
 * Selectively normalizes Arabic Presentation Forms-A/B (`U+FB50–U+FDFF`, `U+FE70–U+FEFF`)
 * via NFKC into standard Arabic Unicode (`U+0600–U+06FF`), while leaving non-Arabic
 * scripts and math symbols untouched. Also cleans PDF bidi control artifacts & Kashida Tatweel.
 */
export function normalizeArabicPresentationForms(text: string): string {
  if (!text) return '';

  const converted = text.replace(PRESENTATION_FORMS_RUN_RE, (run) => run.normalize('NFKC'));

  return converted
    .replace(/\u0000|\u00AD/g, '')
    .replace(/[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, '')
    // Strip Kashida/Tatweel elongation inside Arabic words (common in justified Arabic PDFs)
    .replace(/([\u0621-\u064A])\u0640+(?=[\u0621-\u064A])/g, '$1');
}

/**
 * Inspects Arabic Presentation Forms BEFORE NFKC normalization.
 * If initial glyph forms sit at the END of tokens and final glyph forms sit at the START,
 * that is mathematical proof the PDF emitted Arabic glyphs in visual left-to-right order.
 */
export function detectPresentationFormVisualReversal(rawText: string): boolean {
  const tokens = rawText.split(/\s+/).filter((t) => t.length >= 2);
  let reversedHits = 0;
  let forwardHits = 0;

  for (const token of tokens) {
    const chars = Array.from(token).filter((c) => /[\u0600-\u06FF\uFB50-\uFDFF\uFE70-\uFEFF]/.test(c));
    if (chars.length < 2) continue;
    const first = chars[0]!;
    const last = chars[chars.length - 1]!;

    if (ARABIC_INITIAL_FORMS.has(last)) reversedHits += 1;
    if (ARABIC_FINAL_FORMS.has(first)) reversedHits += 1;

    if (ARABIC_INITIAL_FORMS.has(first)) forwardHits += 1;
    if (ARABIC_FINAL_FORMS.has(last)) forwardHits += 1;
  }

  return reversedHits >= 2 && reversedHits > forwardHits * 2;
}

/**
 * Detects visually reversed Arabic text (stored LTR in PDF streams, e.g. "ءاكذلا يعانطصالا")
 * using unmistakable Arabic orthographic invariants:
 * - Teh Marbuta (ة) and Alef Maksura (ى) NEVER start an Arabic word.
 * - Definite article "ال" appears reversed at the end ("لا") of multi-letter words.
 * - High-frequency Arabic stopwords appear spelled backwards ("يف", "نم", "ىلع", "ىلإ").
 */
export function detectLogicalArabicVisualReversal(text: string): boolean {
  const words = text.match(/[\u0621-\u064A]{2,}/g) ?? [];
  if (words.length < 2) return false;

  let reversedScore = 0;
  let forwardScore = 0;

  for (const word of words) {
    const first = word[0]!;
    const last = word[word.length - 1]!;

    // Impossible at start of valid Arabic word
    if (first === 'ة' || first === 'ى') reversedScore += 3;
    if (last === 'ة' || last === 'ى') forwardScore += 2;

    if (first === 'ء' && word.length >= 3) reversedScore += 1.5;
    if (last === 'ء' && word.length >= 3) forwardScore += 1;

    if (word.length >= 4) {
      if (word.endsWith('لا') && !word.startsWith('ال')) reversedScore += 2;
      if (word.startsWith('ال')) forwardScore += 2;
    }

    if (REVERSED_ARABIC_STOPWORDS.has(word)) reversedScore += 3;
    if (FORWARD_ARABIC_STOPWORDS.has(word)) forwardScore += 3;
  }

  return reversedScore >= 4 && reversedScore > forwardScore * 2.2;
}

/**
 * Reverses a visually-reversed Arabic RTL line back into logical reading order
 * while keeping embedded LTR runs (English words, numbers, equations) forward
 * and mirroring paired brackets.
 */
export function reverseVisualArabicLine(line: string): string {
  const trimmed = line.trim();
  if (!trimmed) return '';

  // Tokenize into LTR alphanumeric runs (including internal dots/hyphens/slashes) vs everything else
  const ltrRunRe = /[A-Za-z0-9\u0400-\u04FF]+(?:[._:/+-][A-Za-z0-9\u0400-\u04FF]+)*/g;
  const placeholders: string[] = [];
  const protectedLine = trimmed.replace(ltrRunRe, (match) => {
    const idx = placeholders.length;
    placeholders.push(match);
    return `\uE000${idx}\uE001`;
  });

  // Reverse characters/tokens while keeping placeholders intact as atomic units
  const units: string[] = [];
  for (let i = 0; i < protectedLine.length; i++) {
    const ch = protectedLine[i]!;
    if (ch === '\uE000') {
      const end = protectedLine.indexOf('\uE001', i + 1);
      if (end !== -1) {
        units.push(protectedLine.slice(i, end + 1));
        i = end;
        continue;
      }
    }
    units.push(MIRROR_BRACKETS[ch] ?? ch);
  }

  units.reverse();

  return units
    .join('')
    .replace(/\uE000(\d+)\uE001/g, (_, idxStr: string) => placeholders[Number(idxStr)] ?? '')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

/**
 * Detects & recovers classic Windows-1256-in-Latin1 (WinAnsiEncoding) Arabic PDF mojibake
 * (e.g., "ÇáÐßÇÁ ÇáÇÕØäÇÚí" -> "الذكاء الاصطناعي").
 * Safe against French/Spanish/German/Portuguese because it requires repeated CP1256 Arabic
 * definite-article / high-frequency byte markers and verifies the decoded text is valid Arabic.
 */
export function tryRecoverWindows1256Mojibake(text: string): {
  recovered: boolean;
  text: string;
} {
  if (!text || text.length < 16) {
    return { recovered: false, text };
  }

  // Already has substantial standard Arabic -> do not touch
  const existingArabic = (text.match(/[\u0600-\u06FF]/g) ?? []).length;
  const nonSpaceLen = Math.max(1, text.replace(/\s+/g, '').length);
  if (existingArabic / nonSpaceLen > 0.2) {
    return { recovered: false, text };
  }

  // Count Latin-1 supplement chars (0xC0-0xFF) which correspond to Windows-1256 Arabic letters
  const latin1Chars = (text.match(/[\u00C0-\u00FF]/g) ?? []).length;
  if (latin1Chars < 12 || latin1Chars / nonSpaceLen < 0.28) {
    return { recovered: false, text };
  }

  // Strong CP1256 signature: "Çá" (0xC7 0xE1 = "ال") or common CP1256 Arabic letters (Ç, á, í, å, ã, ä, É, æ, Ñ)
  const cp1256CoreHits = (text.match(/[ÇáíåãäÉæÑÓÊÈÏÚÝÞß]/g) ?? []).length;
  const alArticleHits = (text.match(/Çá/g) ?? []).length;
  if (cp1256CoreHits / Math.max(1, latin1Chars) < 0.55 && alArticleHits < 2) {
    return { recovered: false, text };
  }

  try {
    const decoder = new TextDecoder('windows-1256');
    const outParts: string[] = [];
    let byteBuf: number[] = [];

    const flush = () => {
      if (byteBuf.length === 0) return;
      outParts.push(decoder.decode(Uint8Array.from(byteBuf)));
      byteBuf = [];
    };

    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      if (code <= 0xff) {
        byteBuf.push(code);
      } else {
        flush();
        outParts.push(text[i]!);
      }
    }
    flush();

    const decoded = outParts.join('');
    const decodedArabic = (decoded.match(/[\u0600-\u06FF]/g) ?? []).length;
    const leftoverNoise = (decoded.match(/[\u02B0-\u02FF\u00A8\u00AF\u00B4\u00B8\uFFFD]/g) ?? []).length;
    if (
      decodedArabic >= 10 &&
      decodedArabic / nonSpaceLen >= 0.45 &&
      leftoverNoise / nonSpaceLen < 0.03 &&
      !detectArabicGarble(decoded).isGarbled
    ) {
      return { recovered: true, text: decoded };
    }
  } catch {
    // TextDecoder('windows-1256') unavailable in minimal ICU builds — ignore safely
  }

  return { recovered: false, text };
}

/**
 * Repairs disconnected single-letter Arabic glyph spacing (e.g. "ا ل ذ ك ا ء   ا ل ا ص ط ن ا ع ي")
 * ONLY when a line shows clear single-letter Arabic fragmentation.
 */
export function repairFragmentedArabicSpacing(text: string): string {
  const lines = text.split('\n');
  const repairedLines = lines.map((line) => {
    const tokens = line.trim().split(/\s+/).filter(Boolean);
    const arabicTokens = tokens.filter((t) => ARABIC_CHAR_RE.test(t));
    if (arabicTokens.length < 6) return line;

    const singleLetterArabic = arabicTokens.filter((t) => /^[\u0621-\u064A\u064B-\u065F]$/.test(t)).length;
    if (singleLetterArabic / arabicTokens.length < 0.42) {
      return line;
    }

    // Preserve 2+ spaces as word boundaries, collapse single spaces between isolated Arabic letters
    const SENTINEL = '\uE002';
    return line
      .replace(/ {2,}/g, SENTINEL)
      .replace(/([\u0621-\u064A\u064B-\u065F]) (?=[\u0621-\u064A\u064B-\u065F](?: |$|\uE002))/g, '$1')
      .replace(/\uE002/g, ' ')
      .replace(/[ \t]{2,}/g, ' ')
      .trim();
  });

  return repairedLines.join('\n');
}

/**
 * Full deterministic per-page Arabic & multilingual PDF text recovery pipeline:
 * 1. Detect visual RTL reversal from raw Presentation Forms (before NFKC).
 * 2. Decode Windows-1256-in-Latin1 mojibake if present.
 * 3. Normalize Arabic Presentation Forms-A/B & ligatures via selective NFKC + strip PDF noise.
 * 4. Repair fragmented single-letter Arabic glyph spacing.
 * 5. Reverse visually-reversed RTL Arabic lines back to logical Unicode reading order.
 * 6. Normalize NFC & whitespace cleanly.
 */
export function recoverPdfPageText(rawText: string): {
  text: string;
  recoveredStrategies: string[];
} {
  if (!rawText || !rawText.trim()) {
    return { text: '', recoveredStrategies: [] };
  }

  const strategies: string[] = [];
  let working = rawText;

  // Step 1: Detect Presentation Form visual-order reversal before NFKC erases positional shapes
  const rawLines = working.split(/\r?\n/);
  const presReversedLineFlags = rawLines.map((line) => detectPresentationFormVisualReversal(line));

  // Step 2: Recover Windows-1256-in-Latin1 mojibake
  const cp1256 = tryRecoverWindows1256Mojibake(working);
  if (cp1256.recovered) {
    working = cp1256.text;
    strategies.push('WINDOWS_1256_MOJIBAKE');
  }

  // Step 3: Normalize Arabic Presentation Forms & ligatures to standard Unicode Arabic
  const hadPresForms = PRESENTATION_FORMS_RUN_RE.test(working);
  PRESENTATION_FORMS_RUN_RE.lastIndex = 0;
  working = normalizeArabicPresentationForms(working);
  if (hadPresForms) {
    strategies.push('ARABIC_PRESENTATION_FORMS_NFKC');
  }

  // Step 4: Repair disconnected single-letter Arabic fragmentation
  const beforeFrag = working;
  working = repairFragmentedArabicSpacing(working);
  if (working !== beforeFrag) {
    strategies.push('FRAGMENTED_ARABIC_REJOIN');
  }

  // Step 5: Repair visually-reversed RTL lines (either proved by Presentation Forms or orthographic markers)
  const currentLines = working.split(/\r?\n/);
  let reversedAnyLine = false;
  const logicalLines = currentLines.map((line, idx) => {
    const flaggedByPresForm = presReversedLineFlags[idx] === true;
    const flaggedByOrthography = detectLogicalArabicVisualReversal(line);
    if (flaggedByPresForm || flaggedByOrthography) {
      reversedAnyLine = true;
      return reverseVisualArabicLine(line);
    }
    return line;
  });
  if (reversedAnyLine) {
    working = logicalLines.join('\n');
    strategies.push('VISUAL_RTL_REORDER');
  }

  return {
    text: normalizeTextNFC(working),
    recoveredStrategies: strategies,
  };
}

/**
 * Reconstructs clean page text from `pdfjs-dist` `getTextContent().items` using item coordinates
 * (`transform[4]` x, `transform[5]` y, `width`, `height`, `hasEOL`) instead of naive `.join(' ')`,
 * preventing Arabic shaped glyphs from being torn apart into spaced single letters.
 */
export function reconstructPdfPageTextFromItems(items: readonly PdfTextItemLike[]): {
  text: string;
  recoveredStrategies: string[];
} {
  if (!items || items.length === 0) {
    return { text: '', recoveredStrategies: [] };
  }

  interface PositionedItem {
    str: string;
    x: number;
    y: number;
    width: number;
    fontSize: number;
    hasEOL: boolean;
    hasCoords: boolean;
    streamIndex: number;
  }

  const parsed: PositionedItem[] = [];
  for (let idx = 0; idx < items.length; idx++) {
    const raw = items[idx];
    if (!raw || typeof raw.str !== 'string') continue;
    const tr = Array.isArray(raw.transform) && raw.transform.length >= 6 ? raw.transform : null;
    const hasCoords = Boolean(tr && Number.isFinite(tr[4]) && Number.isFinite(tr[5]));
    const fontSize = tr
      ? Math.max(6, Math.hypot(tr[0] ?? 0, tr[1] ?? 0) || Math.abs(tr[3] ?? 0) || raw.height || 12)
      : Math.max(6, raw.height || 12);
    const width = typeof raw.width === 'number' && Number.isFinite(raw.width) ? Math.max(0, raw.width) : 0;

    parsed.push({
      str: raw.str,
      x: hasCoords ? tr![4]! : 0,
      y: hasCoords ? tr![5]! : 0,
      width,
      fontSize,
      hasEOL: Boolean(raw.hasEOL),
      hasCoords,
      streamIndex: idx,
    });
  }

  if (parsed.length === 0) {
    return { text: '', recoveredStrategies: [] };
  }

  const lines: PositionedItem[][] = [];
  let currentLine: PositionedItem[] = [];
  let currentY: number | null = null;

  for (const item of parsed) {
    if (item.str.length === 0) {
      if (item.hasEOL && currentLine.length > 0) {
        lines.push(currentLine);
        currentLine = [];
        currentY = null;
      }
      continue;
    }

    if (currentLine.length > 0 && item.hasCoords && currentY !== null) {
      const yTolerance = Math.max(2.5, item.fontSize * 0.45);
      if (Math.abs(item.y - currentY) > yTolerance) {
        lines.push(currentLine);
        currentLine = [];
        currentY = null;
      }
    }

    currentLine.push(item);
    if (item.hasCoords && currentY === null) {
      currentY = item.y;
    }

    if (item.hasEOL) {
      lines.push(currentLine);
      currentLine = [];
      currentY = null;
    }
  }

  if (currentLine.length > 0) {
    lines.push(currentLine);
  }

  const builtLines: string[] = [];
  for (const lineItems of lines) {
    let buf = '';
    let prev: PositionedItem | null = null;

    for (const item of lineItems) {
      const text = item.str;
      if (!prev) {
        buf += text;
        prev = item;
        continue;
      }

      const prevEndsSpace = /\s$/.test(buf);
      const currStartsSpace = /^\s/.test(text);

      if (prevEndsSpace || currStartsSpace) {
        buf += text;
        prev = item;
        continue;
      }

      const prevLastChar = buf[buf.length - 1] ?? '';
      const currFirstChar = text[0] ?? '';

      // Combining Arabic diacritics always attach directly with zero space
      if (ARABIC_COMBINING_RE.test(currFirstChar)) {
        buf += text;
        prev = item;
        continue;
      }

      let needsSpace = false;

      if (prev.hasCoords && item.hasCoords && (prev.width > 0 || item.width > 0)) {
        const refSize = Math.max(prev.fontSize, item.fontSize, 8);
        const spaceThreshold = refSize * 0.22;

        // Forward LTR gap or backward RTL gap (both handled cleanly)
        const ltrGap = item.x - (prev.x + prev.width);
        const rtlGap = prev.x - (item.x + item.width);

        if (item.x >= prev.x) {
          needsSpace = ltrGap > spaceThreshold;
        } else {
          // RTL progression right-to-left on the same line
          needsSpace = rtlGap > spaceThreshold;
        }
      } else {
        // Fallback when geometry/width is missing:
        // Do NOT split consecutive single Arabic letters/presentation forms; DO space multi-char words
        const prevIsArabicGlyph =
          ARABIC_LETTER_RE.test(prevLastChar) || /[\uFB50-\uFDFF\uFE70-\uFEFF]/.test(prevLastChar);
        const currIsArabicGlyph =
          ARABIC_LETTER_RE.test(currFirstChar) || /[\uFB50-\uFDFF\uFE70-\uFEFF]/.test(currFirstChar);
        const bothSingleArabic =
          prevIsArabicGlyph &&
          currIsArabicGlyph &&
          (prev.str.trim().length <= 2 || text.trim().length <= 2);

        needsSpace = !bothSingleArabic;
      }

      // Separate script transitions between Arabic and Latin/digits when directly adjacent
      if (
        !needsSpace &&
        ((ARABIC_LETTER_RE.test(prevLastChar) && LATIN_OR_DIGIT_RE.test(currFirstChar)) ||
          (LATIN_OR_DIGIT_RE.test(prevLastChar) && ARABIC_LETTER_RE.test(currFirstChar)))
      ) {
        needsSpace = true;
      }

      buf += (needsSpace ? ' ' : '') + text;
      prev = item;
    }

    const cleaned = buf.replace(/[ \t]{2,}/g, ' ').trim();
    if (cleaned.length > 0) {
      builtLines.push(cleaned);
    }
  }

  return recoverPdfPageText(builtLines.join('\n'));
}

/**
 * Checks whether local `pdfjs-dist` + deterministic Arabic recovery produced usable text,
 * or whether the PDF requires server-side multimodal AI OCR/extraction (e.g., broken
 * ToUnicode CMap with PUA/replacement glyphs, custom ASCII-symbol legacy Arabic fonts,
 * or scanned image-only PDFs).
 */
export function needsMultimodalPdfRecovery(
  normalizedFullText: string,
  minMeaningfulChars: number = 150,
): { needed: boolean; reason?: string } {
  const sample = normalizedFullText.trim();
  const meaningfulChars = sample.replace(/\s+/g, '').length;

  if (meaningfulChars < minMeaningfulChars) {
    return { needed: true, reason: 'INSUFFICIENT_SELECTABLE_TEXT' };
  }

  const garble = detectArabicGarble(sample);
  if (garble.isGarbled) {
    return { needed: true, reason: garble.reason ?? 'GARBLED_TEXT' };
  }

  // Detect custom legacy Arabic fonts that remap Arabic glyphs onto ASCII symbols/punctuation
  // (e.g., AXt / old Arabic Type1 fonts producing high density of #$%&*+/<=>?@[\]^_{|}~)
  const weirdSymbols = (sample.match(/[~`^|\\<>@$#%&*+={}\[\]\u0080-\u009F]/g) ?? []).length;
  if (meaningfulChars >= 80 && weirdSymbols / meaningfulChars > 0.18) {
    return { needed: true, reason: 'CUSTOM_SYMBOL_FONT_ENCODING' };
  }

  // Detect StandardEncoding / MacRoman-corrupted legacy Arabic fonts (stray spacing modifiers
  // like ˙ ˚ ˇ ¸ ¨ ´ mixed into text)
  const modifierNoise = (sample.match(/[\u02B0-\u02FF\u00A8\u00AF\u00B4\u00B8]/g) ?? []).length;
  if (meaningfulChars >= 60 && modifierNoise / meaningfulChars > 0.04) {
    return { needed: true, reason: 'LEGACY_FONT_ENCODING_CORRUPTION' };
  }

  return { needed: false };
}
