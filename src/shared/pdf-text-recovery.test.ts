import test from 'node:test';
import assert from 'node:assert/strict';
import { detectArabicGarble, detectTextLanguage } from './contracts.ts';
import {
  needsMultimodalPdfRecovery,
  normalizeArabicPresentationForms,
  reconstructPdfPageTextFromItems,
  recoverPdfPageText,
  tryRecoverWindows1256Mojibake,
} from './pdf-text-recovery.ts';
import { parseMultimodalOcrPages } from '../../server/modules/pdf-multimodal-ocr.ts';
import { extractTextFromPdfBuffer } from '../../server/modules/sources.ts';

function buildMinimalPdf(pageStreamBody: string): Buffer {
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n',
    '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
    `5 0 obj\n<< /Length ${Buffer.byteLength(pageStreamBody, 'latin1')} >>\nstream\n${pageStreamBody}\nendstream\nendobj\n`,
  ];

  let out = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(out, 'latin1'));
    out += obj;
  }
  const xrefStart = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objects.length + 1}\n`;
  out += '0000000000 65535 f \n';
  for (let i = 1; i < offsets.length; i++) {
    out += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

test('normalizes Arabic Presentation Forms & Lam-Alef ligatures without breaking math superscripts', () => {
  const raw =
    '\uFE8D\uFEDF\uFEAC\uFEDB\uFE8E\uFE80 \uFEFB \uFEEB\uFEAE\uFE8D \uFE8D\uFEDF\uFE98\uFECC\uFEDF\uFEF4\uFEE2 \u0627\u0644\u0640\u0640\u0630\u0643\u0627\u0621 x\u00B2';
  const normalized = normalizeArabicPresentationForms(raw);

  assert.ok(normalized.includes('الذكاء'), `Expected الذكاء in: ${normalized}`);
  assert.ok(normalized.includes('لا'), `Expected لا in: ${normalized}`);
  assert.ok(normalized.includes('التعليم'), `Expected التعليم in: ${normalized}`);
  assert.ok(normalized.includes('x²'), 'Must preserve English math superscripts');
  assert.equal(detectArabicGarble(normalized).isGarbled, false);
});

test('reconstructPdfPageTextFromItems joins glyph-split Arabic PDF items into intact words', () => {
  // Simulates how pdfjs emits Arabic PDFs: 1 shaped glyph per TextItem with contiguous x coordinates
  const items = [
    { str: '\uFE8D', transform: [12, 0, 0, 12, 400, 700], width: 4, height: 12 },
    { str: '\uFEDF', transform: [12, 0, 0, 12, 396, 700], width: 4, height: 12 },
    { str: '\uFEAC', transform: [12, 0, 0, 12, 392, 700], width: 4, height: 12 },
    { str: '\uFEDB', transform: [12, 0, 0, 12, 387, 700], width: 5, height: 12 },
    { str: '\uFE8E', transform: [12, 0, 0, 12, 383, 700], width: 4, height: 12 },
    { str: '\uFE80', transform: [12, 0, 0, 12, 379, 700], width: 4, height: 12 },
    // Word gap (~8pt > 12 * 0.22 = 2.64pt)
    { str: '\uFE8D', transform: [12, 0, 0, 12, 367, 700], width: 4, height: 12 },
    { str: '\uFEDF', transform: [12, 0, 0, 12, 363, 700], width: 4, height: 12 },
    { str: '\uFEBB', transform: [12, 0, 0, 12, 357, 700], width: 6, height: 12 },
    { str: '\uFEE8', transform: [12, 0, 0, 12, 352, 700], width: 5, height: 12 },
    { str: '\uFE8E', transform: [12, 0, 0, 12, 348, 700], width: 4, height: 12 },
    { str: '\uFECC', transform: [12, 0, 0, 12, 343, 700], width: 5, height: 12 },
    { str: '\uFEF2', transform: [12, 0, 0, 12, 338, 700], width: 5, height: 12, hasEOL: true },
  ];

  const res = reconstructPdfPageTextFromItems(items);
  assert.equal(res.text, 'الذكاء الصناعي');
  assert.equal(detectArabicGarble(res.text).isGarbled, false);
});

test('repairs visually-reversed Arabic PDF lines while keeping embedded English & numbers forward', () => {
  const visualReversed = '2026 يف AI ميلعتلاو يعانطصالا ءاكذلا ةيلمع نم ىلإ ةعماجلا';
  const recovered = recoverPdfPageText(visualReversed);

  assert.ok(recovered.recoveredStrategies.includes('VISUAL_RTL_REORDER'));
  assert.ok(recovered.text.includes('الذكاء الاصطناعي'), `Got: ${recovered.text}`);
  assert.ok(recovered.text.includes('عملية'), `Got: ${recovered.text}`);
  assert.ok(recovered.text.includes('AI'), `Must keep English forward: ${recovered.text}`);
  assert.ok(recovered.text.includes('2026'), `Must keep digits forward: ${recovered.text}`);
  assert.equal(detectArabicGarble(recovered.text).isGarbled, false);
});

test('recovers Windows-1256-in-Latin1 Arabic PDF mojibake while leaving French/European prose untouched', () => {
  // CP1256 bytes for "الذكاء الاصطناعي عملية تعليمية مهمة في العلوم الحديثة" decoded mistakenly as Latin-1
  const cp1256Mojibake =
    'ÇáÐßÇÁ ÇáÇÕØäÇÚí ÚãáíÉ ÊÚáíãíÉ ãåãÉ Ýí ÇáÚáæã ÇáÍÏíËÉ æÇáÊÚáã ÇáÂáí';
  const res = tryRecoverWindows1256Mojibake(cp1256Mojibake);
  assert.equal(res.recovered, true);
  assert.ok(res.text.includes('الذكاء الاصطناعي'), `Got: ${res.text}`);
  assert.ok(res.text.includes('تعليمية'), `Got: ${res.text}`);
  assert.equal(detectTextLanguage(res.text).language, 'ar');

  const frenchText =
    "L'intelligence artificielle révolutionne l'éducation supérieure et les méthodes d'apprentissage numérique à l'université.";
  const frRes = tryRecoverWindows1256Mojibake(frenchText);
  assert.equal(frRes.recovered, false);
  assert.equal(frRes.text, frenchText);
});

test('repairs fragmented single-letter Arabic glyph runs and preserves multilingual Cyrillic/CJK/English', () => {
  const fragmented =
    'ا ل ذ ك ا ء   ا ل ا ص ط ن ا ع ي   ف ي   ا ل ت ع ل ي م   ا ل ح د ي ث';
  const recovered = recoverPdfPageText(fragmented);
  assert.ok(recovered.text.includes('الذكاء'), `Got: ${recovered.text}`);
  assert.ok(recovered.text.includes('الاصطناعي'), `Got: ${recovered.text}`);
  assert.equal(detectArabicGarble(recovered.text).isGarbled, false);

  const russian =
    'Искусственный интеллект и машинное обучение помогают студентам быстрее осваивать сложные концепции и алгоритмы.';
  assert.equal(recoverPdfPageText(russian).text, russian);
  assert.equal(needsMultimodalPdfRecovery(russian, 80).needed, false);

  const normalEnglish =
    'Artificial intelligence and machine learning help university students break down complex computer science lectures into concise visual explanations.';
  assert.equal(needsMultimodalPdfRecovery(normalEnglish, 80).needed, false);

  const symbolGibberish = '~`^|\\<>@$#%&*+={}'.repeat(15);
  const symbolCheck = needsMultimodalPdfRecovery(symbolGibberish, 80);
  assert.equal(symbolCheck.needed, true);
  assert.equal(symbolCheck.reason, 'CUSTOM_SYMBOL_FONT_ENCODING');

  const macRomanCorrupted =
    '˙ئ—ك˙` ˙ئ˙صطن˙عي عھئية ˚عئيھية ھهھة في ˙ئعئوھ ˙ئ˝ˇي¸ة و˙ئ˚عئھ ˙ئ´ئي و˙ئش¨ك˙˚ ˙ئعص¨ية ˙ئعھيقة';
  const modCheck = needsMultimodalPdfRecovery(macRomanCorrupted, 40);
  assert.equal(modCheck.needed, true);
  assert.equal(modCheck.reason, 'LEGACY_FONT_ENCODING_CORRUPTION');
});

test('extractTextFromPdfBuffer automatically falls back to multimodal OCR for scanned / non-Unicode Arabic PDFs', async () => {
  // Minimal PDF with empty/unselectable page content (simulates scanned image or vector-outlined Arabic PDF)
  const scannedPdf = buildMinimalPdf('BT /F1 12 Tf 72 720 Td ( ) Tj ET');

  let ocrInvoked = false;
  const extracted = await extractTextFromPdfBuffer(scannedPdf, 'arabic_lecture_scan.pdf', {
    multimodalExtractor: async (_buf, meta) => {
      ocrInvoked = true;
      assert.equal(meta.pageCount, 1);
      return {
        modelUsed: 'gemini-4-hydrogen',
        pages: [
          'مقدمة في الذكاء الاصطناعي وتعلم الآلة: يهدف الذكاء الاصطناعي إلى بناء أنظمة قادرة على الفهم والتعلم وحل المشكلات المعقدة باستخدام الشبكات العصبية العميقة ومعالجة اللغة الطبيعية.',
        ],
      };
    },
  });

  assert.equal(ocrInvoked, true);
  assert.equal(extracted.recoveryMethod, 'multimodal_ocr');
  assert.equal(extracted.language, 'ar');
  assert.ok(extracted.text.includes('الذكاء الاصطناعي'));
  assert.equal(extracted.pages.length, 1);
});

test('extractTextFromPdfBuffer triggers multimodal OCR on broken PUA / replacement-char PDFs and recovers clean Arabic', async () => {
  // PDF containing broken WinAnsi/mojibake symbol gibberish that local extraction cannot decode cleanly
  const gibberish = '~`^|\\<>@$#%&*+={}'.repeat(14);
  const brokenFontPdf = buildMinimalPdf(
    `BT /F1 12 Tf 72 720 Td (${gibberish.replace(/([()\\])/g, '\\$1')}) Tj ET`,
  );

  let ocrInvoked = false;
  const extracted = await extractTextFromPdfBuffer(brokenFontPdf, 'legacy_arabic_font.pdf', {
    multimodalExtractor: async () => {
      ocrInvoked = true;
      return {
        modelUsed: 'gemini-4-hydrogen',
        pages: [
          'الفصل الأول: الخوارزميات وهياكل البيانات. تشرح هذه المحاضرة كيفية تحليل التعقيد الزمني والمكاني للخوارزميات باستخدام ترميز Big-O مع أمثلة تطبيقية على البحث الثنائي والفرز السريع.',
        ],
      };
    },
  });

  assert.equal(ocrInvoked, true);
  assert.equal(extracted.recoveryMethod, 'multimodal_ocr');
  assert.equal(extracted.language, 'ar');
  assert.ok(extracted.text.includes('الخوارزميات وهياكل البيانات'));
});

test('parseMultimodalOcrPages handles structured JSON, fenced JSON, and [[PAGE N]] fallback cleanly', () => {
  const fromJson = parseMultimodalOcrPages(
    '```json\n{"pages":[{"pageNumber":1,"text":"الصفحة الأولى حول الفيزياء الحديثة"},{"pageNumber":2,"text":"الصفحة الثانية حول ميكانيكا الكم"}]}\n```',
    2,
  );
  assert.equal(fromJson.length, 2);
  assert.ok(fromJson[0]!.includes('الفيزياء الحديثة'));
  assert.ok(fromJson[1]!.includes('ميكانيكا الكم'));

  const fromMarkers = parseMultimodalOcrPages(
    '[[PAGE 1]]\nمقدمة في علم الأحياء الجزيئي\n[[PAGE 2]]\nتركيب الحمض النووي DNA',
    2,
  );
  assert.equal(fromMarkers.length, 2);
  assert.ok(fromMarkers[0]!.includes('الأحياء الجزيئي'));
  assert.ok(fromMarkers[1]!.includes('DNA'));
});
