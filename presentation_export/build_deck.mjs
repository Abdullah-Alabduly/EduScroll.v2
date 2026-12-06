import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import PptxGenJS from 'pptxgenjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const SCREENSHOTS_DIR = path.join(__dirname, 'screenshots');
const OUTPUT_PATH = path.join(__dirname, 'EduScroll_Presentation.pptx');

const SHOTS = {
  upload: path.join(SCREENSHOTS_DIR, '01_upload_composer.png'),
  stream: path.join(SCREENSHOTS_DIR, '02_progressive_stream.png'),
  reels: path.join(SCREENSHOTS_DIR, '03_reel_feed.png'),
  mobile: path.join(SCREENSHOTS_DIR, '04_mobile_or_details.png'),
};

for (const [key, imgPath] of Object.entries(SHOTS)) {
  if (!fs.existsSync(imgPath)) {
    throw new Error(`Missing required screenshot (${key}): ${imgPath}`);
  }
}

// Brand tokens extracted directly from src/index.css
const C = {
  // Signature EduScroll gradient palette
  orange: 'F97316',
  pink: 'EC4899',
  purple: '7C3AED',
  purpleBright: '8B5CF6',
  purpleSoft: 'F3E8FF',
  purpleTint: 'C4B5FD',
  emerald: '10B981',
  emeraldDark: '059669',
  emeraldSoft: 'ECFDF5',
  orangeSoft: 'FFF7ED',
  pinkSoft: 'FDF2F8',
  // Dark theme surfaces (Slides 1 & 11)
  darkBg: '09090D',
  darkSurface: '14141B',
  darkMuted: '1C1C26',
  darkBorder: '242433',
  darkText: 'F8FAFC',
  darkSubtext: '9CA3AF',
  // Light theme surfaces (Slides 2 - 10)
  lightBg: 'FAFAFC',
  white: 'FFFFFF',
  lightMuted: 'F3F4F6',
  border: 'E5E7EB',
  borderStrong: 'D1D5DB',
  ink: '111118',
  muted: '6B7280',
};

const FONT = 'Calibri';
const W = 13.333;
const H = 7.5;
const M = 0.6; // Consistent outer margin
const CW = W - M * 2; // 12.133"

const pptx = new PptxGenJS();
pptx.layout = 'LAYOUT_WIDE';
pptx.author = 'EduScroll Engineering Team';
pptx.company = 'EduScroll';
pptx.subject = 'EduScroll Platform Architecture & Product Presentation';
pptx.title = 'EduScroll — Page-by-Page Short-Form Video Curricula';
pptx.theme = { headFontFace: FONT, bodyFontFace: FONT };

// ============================================================================
// Reusable Visual Primitives
// ============================================================================

function addBrandTopStripe(slide) {
  const seg = W / 3;
  slide.addShape(pptx.ShapeType.rect, { x: 0, y: 0, w: seg + 0.02, h: 0.07, fill: { color: C.orange }, line: { type: 'none' } });
  slide.addShape(pptx.ShapeType.rect, { x: seg, y: 0, w: seg + 0.02, h: 0.07, fill: { color: C.pink }, line: { type: 'none' } });
  slide.addShape(pptx.ShapeType.rect, { x: seg * 2, y: 0, w: seg + 0.02, h: 0.07, fill: { color: C.purple }, line: { type: 'none' } });
}

function addContentHeader(slide, eyebrow, title, subtitle) {
  slide.background = { color: C.lightBg };
  addBrandTopStripe(slide);

  slide.addText(eyebrow.toUpperCase(), {
    x: M,
    y: 0.28,
    w: CW,
    h: 0.24,
    fontFace: FONT,
    fontSize: 10.5,
    bold: true,
    color: C.purple,
    charSpacing: 1.5,
    margin: 0,
  });

  slide.addText(title, {
    x: M,
    y: 0.52,
    w: CW,
    h: 0.48,
    fontFace: FONT,
    fontSize: 25,
    bold: true,
    color: C.ink,
    margin: 0,
  });

  if (subtitle) {
    slide.addText(subtitle, {
      x: M,
      y: 1.0,
      w: CW,
      h: 0.34,
      fontFace: FONT,
      fontSize: 12.5,
      color: C.muted,
      margin: 0,
    });
  }
}

function addFooter(slide, slideNum, sectionLabel) {
  slide.addShape(pptx.ShapeType.line, {
    x: M,
    y: 7.02,
    w: CW,
    h: 0,
    line: { color: C.border, width: 0.75 },
  });
  slide.addText(`EduScroll  ·  ${sectionLabel}`, {
    x: M,
    y: 7.08,
    w: 8,
    h: 0.28,
    fontFace: FONT,
    fontSize: 10,
    color: C.muted,
    margin: 0,
  });
  slide.addText(`${slideNum} / 11`, {
    x: W - M - 1.2,
    y: 7.08,
    w: 1.2,
    h: 0.28,
    fontFace: FONT,
    fontSize: 10,
    bold: true,
    color: C.purple,
    align: 'right',
    margin: 0,
  });
}

function addCard(slide, { x, y, w, h, fill = C.white, border = C.border, accentColor = null, radius = 0.12 }) {
  slide.addShape(pptx.ShapeType.roundRect, {
    x,
    y,
    w,
    h,
    rectRadius: radius,
    fill: { color: fill },
    line: { color: border, width: 1 },
  });
  if (accentColor) {
    slide.addShape(pptx.ShapeType.rect, {
      x: x + 0.14,
      y: y + 0.01,
      w: w - 0.28,
      h: 0.06,
      fill: { color: accentColor },
      line: { type: 'none' },
    });
  }
}

function addBadge(slide, { x, y, w, h = 0.32, text, fill, color, border = null, fontSize = 10.5 }) {
  slide.addShape(pptx.ShapeType.roundRect, {
    x,
    y,
    w,
    h,
    rectRadius: 0.5,
    fill: { color: fill },
    line: border ? { color: border, width: 0.85 } : { type: 'none' },
  });
  slide.addText(text, {
    x,
    y,
    w,
    h,
    fontFace: FONT,
    fontSize,
    bold: true,
    color,
    align: 'center',
    valign: 'middle',
    margin: 0,
  });
}

function addBulletList(slide, items, { x, y, w, h, fontSize = 12.5, color = C.ink, bulletColor = C.purple, paraSpaceAfter = 8 }) {
  const runs = items.map((item) => ({
    text: item,
    options: {
      bullet: { code: '2022', color: bulletColor },
      color,
      fontSize,
      fontFace: FONT,
      paraSpaceAfter,
      breakLine: true,
    },
  }));
  slide.addText(runs, {
    x,
    y,
    w,
    h,
    valign: 'top',
    margin: 0,
  });
}

function addBrowserFrame(slide, { x, y, w, h, imgPath, caption, dark = false }) {
  const bg = dark ? C.darkSurface : C.white;
  const brd = dark ? C.darkBorder : C.borderStrong;
  const topH = 0.28;
  const capH = caption ? 0.34 : 0.08;

  slide.addShape(pptx.ShapeType.roundRect, {
    x,
    y,
    w,
    h,
    rectRadius: 0.1,
    fill: { color: bg },
    line: { color: brd, width: 1.1 },
  });

  // Subtle top bar dots
  const dotY = y + 0.095;
  [C.orange, C.pink, C.purpleBright].forEach((col, i) => {
    slide.addShape(pptx.ShapeType.ellipse, {
      x: x + 0.14 + i * 0.15,
      y: dotY,
      w: 0.09,
      h: 0.09,
      fill: { color: col },
      line: { type: 'none' },
    });
  });

  const pad = 0.1;
  const imgX = x + pad;
  const imgY = y + topH;
  const imgW = w - pad * 2;
  const imgH = h - topH - capH;

  slide.addImage({
    path: imgPath,
    x: imgX,
    y: imgY,
    w: imgW,
    h: imgH,
    sizing: { type: 'contain', w: imgW, h: imgH },
  });

  if (caption) {
    slide.addText(caption, {
      x: x + 0.14,
      y: y + h - capH + 0.03,
      w: w - 0.28,
      h: 0.26,
      fontFace: FONT,
      fontSize: 10,
      bold: true,
      color: dark ? C.purpleTint : C.muted,
      align: 'center',
      valign: 'middle',
      margin: 0,
    });
  }
}

// ============================================================================
// SLIDE 1 — COVER (DARK HERO BOOKEND)
// ============================================================================
{
  const s = pptx.addSlide();
  s.background = { color: C.darkBg };
  addBrandTopStripe(s);

  // Subtle decorative glow blocks on dark canvas
  s.addShape(pptx.ShapeType.ellipse, {
    x: -1.2,
    y: 4.8,
    w: 4.6,
    h: 4.6,
    fill: { color: C.purple, transparency: 88 },
    line: { type: 'none' },
  });
  s.addShape(pptx.ShapeType.ellipse, {
    x: 9.8,
    y: -1.1,
    w: 4.4,
    h: 4.4,
    fill: { color: C.pink, transparency: 90 },
    line: { type: 'none' },
  });

  // Left hero column
  addBadge(s, {
    x: M,
    y: 1.05,
    w: 3.15,
    h: 0.34,
    text: 'AI-POWERED LEARNING PLATFORM',
    fill: C.darkMuted,
    color: C.purpleTint,
    border: C.purple,
    fontSize: 10,
  });

  s.addText(
    [
      { text: 'Edu', options: { color: C.darkText, bold: true } },
      { text: 'Scroll', options: { color: C.pink, bold: true } },
    ],
    {
      x: M,
      y: 1.55,
      w: 6.2,
      h: 0.95,
      fontFace: FONT,
      fontSize: 48,
      margin: 0,
    },
  );

  s.addText('Transforming Static Study Documents into Page-by-Page Short-Form Video Curricula', {
    x: M,
    y: 2.55,
    w: 6.1,
    h: 1.05,
    fontFace: FONT,
    fontSize: 19,
    bold: true,
    color: C.darkText,
    lineSpacingMultiple: 1.2,
    margin: 0,
  });

  s.addText(
    'Bilingual (Arabic RTL & English LTR) study-feed engine combining 3-pass AI curriculum mapping, strict quality verification, and 4-provider video failover.',
    {
      x: M,
      y: 3.72,
      w: 5.9,
      h: 0.9,
      fontFace: FONT,
      fontSize: 13.5,
      color: C.darkSubtext,
      lineSpacingMultiple: 1.3,
      margin: 0,
    },
  );

  // 3 grounded proof pills
  const stats = [
    { val: '3-Pass', lbl: 'AI Quality Gate', col: C.orange },
    { val: '4 Providers', lbl: 'Auto Failover', col: C.pink },
    { val: '169 Tests', lbl: '0 Failures', col: C.purpleBright },
  ];
  stats.forEach((st, idx) => {
    const sx = M + idx * 1.98;
    addCard(s, { x: sx, y: 4.95, w: 1.84, h: 1.05, fill: C.darkSurface, border: C.darkBorder, accentColor: st.col });
    s.addText(st.val, {
      x: sx + 0.12,
      y: 5.15,
      w: 1.6,
      h: 0.4,
      fontFace: FONT,
      fontSize: 17,
      bold: true,
      color: C.darkText,
      margin: 0,
    });
    s.addText(st.lbl, {
      x: sx + 0.12,
      y: 5.56,
      w: 1.6,
      h: 0.3,
      fontFace: FONT,
      fontSize: 10.5,
      color: C.darkSubtext,
      margin: 0,
    });
  });

  s.addText('Scroll Smarter. Learn Better.', {
    x: M,
    y: 6.55,
    w: 5.8,
    h: 0.35,
    fontFace: FONT,
    fontSize: 12.5,
    italic: true,
    color: C.purpleTint,
    margin: 0,
  });

  // Right hero device showcase with real 03_reel_feed.png (1.60 aspect preserved)
  addBrowserFrame(s, {
    x: 6.95,
    y: 1.32,
    w: 5.78,
    h: 4.3,
    imgPath: SHOTS.reels,
    caption: 'Live Platform Capture · Focused Reels Feed & Page Map',
    dark: true,
  });

  // Grounded caption card beneath hero frame
  addCard(s, { x: 6.95, y: 5.82, w: 5.78, h: 0.9, fill: C.darkSurface, border: C.darkBorder });
  s.addText('Live Stack:  OpenRouter · Google Gemini · Node v22 · React 19 · SQLite', {
    x: 7.12,
    y: 5.95,
    w: 5.44,
    h: 0.3,
    fontFace: FONT,
    fontSize: 11,
    bold: true,
    color: C.darkText,
    align: 'center',
    margin: 0,
  });
  s.addText('Supports PDF (up to 50 pages) · Public Web Articles · Trilingual Discovery (AR / EN / RU)', {
    x: 7.12,
    y: 6.28,
    w: 5.44,
    h: 0.28,
    fontFace: FONT,
    fontSize: 10,
    color: C.darkSubtext,
    align: 'center',
    margin: 0,
  });
}

// ============================================================================
// SLIDE 2 — THE PROBLEM
// ============================================================================
{
  const s = pptx.addSlide();
  addContentHeader(
    s,
    'The Problem',
    'Why Studying From Static Documents Breaks Down',
    'Learners face a structural mismatch between dense academic texts and modern short-form attention habits.',
  );

  const problems = [
    {
      num: '01',
      accent: C.orange,
      soft: C.orangeSoft,
      title: 'Dense Document Fatigue',
      bullets: [
        '30–50 page PDFs and lecture decks create heavy startup friction.',
        'Learners switch to passive Reels/Shorts and lose hours of study time.',
        'Long linear reading lacks bite-sized checkpoints to sustain focus.',
      ],
      metric: 'High cognitive load before page 3',
    },
    {
      num: '02',
      accent: C.pink,
      soft: C.pinkSoft,
      title: 'Arabic & Multilingual Friction',
      bullets: [
        'Arabic PDFs often suffer broken glyph spacing and RTL order errors.',
        'Scanned or non-Unicode study handouts fail standard text extractors.',
        'Mixed Arabic + English terminology breaks single-language search tools.',
      ],
      metric: 'Underserved bilingual learners',
    },
    {
      num: '03',
      accent: C.purple,
      soft: C.purpleSoft,
      title: 'Noisy Generic Video Search',
      bullets: [
        'Manual YouTube searches surface hour-long videos and clickbait.',
        'Keyword overlap causes domain drift (wrong field or shallow clips).',
        'Learners lose page order and waste time verifying clip relevance.',
      ],
      metric: 'Unverified, out-of-sequence clips',
    },
  ];

  const cardW = 3.82;
  const gap = 0.335;
  problems.forEach((p, idx) => {
    const cx = M + idx * (cardW + gap);
    addCard(s, { x: cx, y: 1.65, w: cardW, h: 4.95, accentColor: p.accent });

    // Number badge
    addBadge(s, {
      x: cx + 0.22,
      y: 1.92,
      w: 0.58,
      h: 0.38,
      text: p.num,
      fill: p.soft,
      color: p.accent,
      fontSize: 13,
    });

    s.addText(p.title, {
      x: cx + 0.22,
      y: 2.46,
      w: cardW - 0.44,
      h: 0.55,
      fontFace: FONT,
      fontSize: 16,
      bold: true,
      color: C.ink,
      margin: 0,
    });

    addBulletList(s, p.bullets, {
      x: cx + 0.22,
      y: 3.12,
      w: cardW - 0.44,
      h: 2.55,
      fontSize: 12.5,
      color: C.ink,
      bulletColor: p.accent,
      paraSpaceAfter: 11,
    });

    // Bottom takeaway strip
    s.addShape(pptx.ShapeType.roundRect, {
      x: cx + 0.22,
      y: 5.95,
      w: cardW - 0.44,
      h: 0.44,
      rectRadius: 0.08,
      fill: { color: p.soft },
      line: { type: 'none' },
    });
    s.addText(p.metric, {
      x: cx + 0.32,
      y: 5.95,
      w: cardW - 0.64,
      h: 0.44,
      fontFace: FONT,
      fontSize: 11,
      bold: true,
      color: p.accent,
      valign: 'middle',
      margin: 0,
    });
  });

  addFooter(s, 2, 'Problem Statement');
}

// ============================================================================
// SLIDE 3 — THE SOLUTION (PLATFORM OVERVIEW)
// ============================================================================
{
  const s = pptx.addSlide();
  addContentHeader(
    s,
    'The Solution',
    'EduScroll: From Static Source to Verified Micro-Video Curriculum',
    'Redirects the familiar vertical Reels habit into structured, page-ordered academic mastery.',
  );

  const steps = [
    {
      num: '1',
      color: C.orange,
      title: 'Submit Study Source or Interests',
      desc: 'Upload PDFs (<= 10 MB, 50 pages), paste public article URLs, launch EN/AR samples, or select academic interests.',
    },
    {
      num: '2',
      color: C.pink,
      title: 'Page-by-Page AI Concept Mapping',
      desc: 'Locks document domain context, extracts ordered main and sub-concepts per page, and preserves technical terminology.',
    },
    {
      num: '3',
      color: C.purple,
      title: 'Stream Verified Short-Form Reels',
      desc: 'Delivers quality-gated explainers (<= 180s default) with Page Map navigation, trilingual tabs, and Smart Concept Cards.',
    },
  ];

  steps.forEach((st, idx) => {
    const sy = 1.62 + idx * 1.66;
    addCard(s, { x: M, y: sy, w: 5.35, h: 1.48, accentColor: st.color });

    // Number circle
    s.addShape(pptx.ShapeType.ellipse, {
      x: M + 0.2,
      y: sy + 0.38,
      w: 0.56,
      h: 0.56,
      fill: { color: st.color },
      line: { type: 'none' },
    });
    s.addText(st.num, {
      x: M + 0.2,
      y: sy + 0.38,
      w: 0.56,
      h: 0.56,
      fontFace: FONT,
      fontSize: 16,
      bold: true,
      color: C.white,
      align: 'center',
      valign: 'middle',
      margin: 0,
    });

    s.addText(st.title, {
      x: M + 0.92,
      y: sy + 0.22,
      w: 4.22,
      h: 0.34,
      fontFace: FONT,
      fontSize: 14.5,
      bold: true,
      color: C.ink,
      margin: 0,
    });
    s.addText(st.desc, {
      x: M + 0.92,
      y: sy + 0.58,
      w: 4.22,
      h: 0.78,
      fontFace: FONT,
      fontSize: 12,
      color: C.muted,
      lineSpacingMultiple: 1.2,
      margin: 0,
    });
  });

  // Right column: real 01_upload_composer.png inside framed card
  addBrowserFrame(s, {
    x: 6.22,
    y: 1.62,
    w: 6.51,
    h: 4.82,
    imgPath: SHOTS.upload,
    caption: 'Live Upload Composer · PDF / URL / Curated Samples · AR / EN / RU Controls',
    dark: false,
  });

  addFooter(s, 3, 'Platform Overview');
}

// ============================================================================
// SLIDE 4 — LIVE PRODUCT WALKTHROUGH (REAL UI SHOWCASE)
// ============================================================================
{
  const s = pptx.addSlide();
  addContentHeader(
    s,
    'Live Product Walkthrough',
    'Real Running Interface: Progressive Extraction to Vertical Reels',
    'Unedited captures from the running EduScroll platform processing a live curriculum session.',
  );

  // Left: 02_progressive_stream.png (1.60 aspect)
  addBrowserFrame(s, {
    x: M,
    y: 1.56,
    w: 4.68,
    h: 3.68,
    imgPath: SHOTS.stream,
    caption: 'Page-by-Page Outline · Verified Video Match Scores (82–87%)',
  });

  // Center: 03_reel_feed.png (1.60 aspect)
  addBrowserFrame(s, {
    x: 5.48,
    y: 1.56,
    w: 4.68,
    h: 3.68,
    imgPath: SHOTS.reels,
    caption: 'Desktop Reels Player · Page Map & Concept Hashtags',
  });

  // Right: Mobile vertical frame (04_mobile_or_details.png, 0.462 aspect)
  const mobX = 10.38;
  const mobW = 2.35;
  const mobH = 4.95;
  s.addShape(pptx.ShapeType.roundRect, {
    x: mobX,
    y: 1.56,
    w: mobW,
    h: mobH,
    rectRadius: 0.16,
    fill: { color: C.darkBg },
    line: { color: C.darkBorder, width: 1.4 },
  });
  s.addImage({
    path: SHOTS.mobile,
    x: mobX + 0.1,
    y: 1.68,
    w: mobW - 0.2,
    h: mobH - 0.56,
    sizing: { type: 'contain', w: mobW - 0.2, h: mobH - 0.56 },
  });
  s.addText('Mobile Sheet (390×844)', {
    x: mobX + 0.08,
    y: 1.56 + mobH - 0.34,
    w: mobW - 0.16,
    h: 0.26,
    fontFace: FONT,
    fontSize: 9.5,
    bold: true,
    color: C.purpleTint,
    align: 'center',
    valign: 'middle',
    margin: 0,
  });

  // Callout strip below desktop captures (x: 0.6..10.16, y: 5.44..6.51)
  const callouts = [
    { title: 'Page-by-Page Sync', desc: 'Strict (pageNumber, order) progression', col: C.purple, bg: C.purpleSoft },
    { title: 'Match Score Gate', desc: 'Displays verified 80%+ relevance', col: C.emeraldDark, bg: C.emeraldSoft },
    { title: 'Multilingual Switch', desc: 'Native AR / EN / RU curation', col: C.pink, bg: C.pinkSoft },
    { title: 'Live SSE Stream', desc: 'Page 1 plays while pages 2–N load', col: C.orange, bg: C.orangeSoft },
  ];
  const cw = 2.27;
  const cgap = 0.16;
  callouts.forEach((co, i) => {
    const x = M + i * (cw + cgap);
    addCard(s, { x, y: 5.44, w: cw, h: 1.08, fill: C.white, border: C.border, accentColor: co.col });
    s.addText(co.title, {
      x: x + 0.12,
      y: 5.62,
      w: cw - 0.24,
      h: 0.3,
      fontFace: FONT,
      fontSize: 12,
      bold: true,
      color: co.col,
      margin: 0,
    });
    s.addText(co.desc, {
      x: x + 0.12,
      y: 5.94,
      w: cw - 0.24,
      h: 0.46,
      fontFace: FONT,
      fontSize: 10.5,
      color: C.muted,
      margin: 0,
    });
  });

  addFooter(s, 4, 'Live UI Showcase');
}

// ============================================================================
// SLIDE 5 — DOCUMENT INGESTION & ARABIC PDF RECOVERY (100% GROUNDED)
// ============================================================================
{
  const s = pptx.addSlide();
  addContentHeader(
    s,
    'Document Ingestion Pipeline',
    'Multi-Source Ingestion & Arabic PDF Text Recovery',
    'Ephemeral, memory-safe extraction supporting digital PDFs, scanned handouts, web articles, and curated samples.',
  );

  const sources = [
    {
      title: 'Digital & Scanned PDFs',
      badge: 'POST /api/v1/sources/pdf',
      accent: C.purple,
      soft: C.purpleSoft,
      bullets: [
        'Up to 10 MB and 50 pages processed strictly in ephemeral RAM (Multer).',
        'pdfjs-dist loaded with full Adobe CMaps and standard font tables.',
        'Arabic recovery: glyph-geometry spacing, RTL repair & Win-1256 mojibake fix.',
        'Auto-falls back to Gemini Multimodal OCR for scanned or non-Unicode PDFs.',
      ],
    },
    {
      title: 'Public Web Articles (URLs)',
      badge: 'POST /api/v1/sources/url',
      accent: C.pink,
      soft: C.pinkSoft,
      bullets: [
        'SSRF-safe public HTTP/HTTPS validation (<= 2 MB cap, max 3 redirects).',
        'Clean article body extraction via @mozilla/readability + linkedom.',
        'UTF-8 NFC normalization with minimum 150-character readability gate.',
        'Sentence-boundary segmentation into ordered logical study pages.',
      ],
    },
    {
      title: 'Curated Samples & Interests',
      badge: 'POST /sources/sample · /preferences',
      accent: C.orange,
      soft: C.orangeSoft,
      bullets: [
        'Built-in EN & AR open-license sample topics for instant 1-tap sessions.',
        'Zero-document academic interest profiles bootstrap immediate Reels.',
        'Idempotency-Key support prevents duplicate extraction jobs on retry.',
        'Per-page diagnostics isolate blank or unreadable pages safely.',
      ],
    },
  ];

  const sw = 3.82;
  const sgap = 0.335;
  sources.forEach((src, i) => {
    const x = M + i * (sw + sgap);
    addCard(s, { x, y: 1.6, w: sw, h: 3.98, accentColor: src.accent });
    s.addText(src.title, {
      x: x + 0.2,
      y: 1.82,
      w: sw - 0.4,
      h: 0.36,
      fontFace: FONT,
      fontSize: 15,
      bold: true,
      color: C.ink,
      margin: 0,
    });
    addBadge(s, {
      x: x + 0.2,
      y: 2.24,
      w: sw - 0.4,
      h: 0.3,
      text: src.badge,
      fill: src.soft,
      color: src.accent,
      fontSize: 9.8,
    });
    addBulletList(s, src.bullets, {
      x: x + 0.2,
      y: 2.7,
      w: sw - 0.4,
      h: 2.72,
      fontSize: 11.8,
      color: C.ink,
      bulletColor: src.accent,
      paraSpaceAfter: 9,
    });
  });

  // Bottom unified pipeline bar
  addCard(s, { x: M, y: 5.82, w: CW, h: 0.96, fill: C.darkBg, border: C.purple });
  s.addText('UNIFIED NORMALIZATION CONTRACT', {
    x: M + 0.24,
    y: 5.93,
    w: 4.5,
    h: 0.24,
    fontFace: FONT,
    fontSize: 10,
    bold: true,
    color: C.purpleTint,
    charSpacing: 1.2,
    margin: 0,
  });
  s.addText(
    'RawPageText[]  ·  Exact 1-Based Page Numbers (<= 50 Pages)  ·  SHA-256 Content Hash  ·  Detected Language (en / ar / mixed)  ·  PageExtractionDiagnostic[]',
    {
      x: M + 0.24,
      y: 6.22,
      w: CW - 0.48,
      h: 0.42,
      fontFace: FONT,
      fontSize: 12.2,
      bold: true,
      color: C.darkText,
      margin: 0,
    },
  );

  addFooter(s, 5, 'Document Ingestion & Arabic Recovery');
}

// ============================================================================
// SLIDE 6 — 3-PASS AI CURRICULUM ENGINE
// ============================================================================
{
  const s = pptx.addSlide();
  addContentHeader(
    s,
    'Core AI Pipeline',
    '3-Pass Progressive Curriculum Engine',
    'Structured multi-agent pipeline separating domain grounding, concept extraction, and candidate verification.',
  );

  const passes = [
    {
      tag: 'PASS 0 · CONTEXT LOCK',
      budget: '< 3,000 tokens',
      accent: C.orange,
      soft: C.orangeSoft,
      title: 'Global Domain Grounding',
      bullets: [
        'Samples document pages to lock primaryDomain & techStackOrFramework.',
        'Defines requiredContextAnchors to keep video searches on-topic.',
        'Builds forbiddenDriftTerms list to block homonym & cross-domain noise.',
        'Validated strictly against DocumentContextProfileSchema (Zod).',
      ],
      output: 'Output: DocumentContextProfile',
    },
    {
      tag: 'PASS 1 · PAGE EXTRACTION',
      budget: '2,800-token batches',
      accent: C.pink,
      soft: C.pinkSoft,
      title: 'Hierarchical Concept Mapping',
      bullets: [
        'Extracts Main & Sub-concepts strictly ordered by (pageNumber, orderInPage).',
        'Abstracts niche paper terms into searchableConceptEn / Ar.',
        'Deduplicates repeated concepts across pages while preserving context.',
        'Generates targeted AR / EN / RU context-anchored search queries.',
      ],
      output: 'Output: PageCurriculum[] & SubConceptNode[]',
    },
    {
      tag: 'PASS 2 · QUALITY GATE',
      budget: '80+ YT / 75+ Fallback',
      accent: C.purple,
      soft: C.purpleSoft,
      title: 'Transcript-Backed Verification',
      bullets: [
        'Scores candidate metadata + bounded YouTube transcript excerpts.',
        'Enforces 3 hard vetoes: CONTEXT_DRIFT, WRONG_LANGUAGE, SUPERFICIAL_MISMATCH.',
        'Requires >= 80 match score on YouTube or >= 75 on fallback providers.',
        'Replaces weak clips with Smart Concept Cards instead of filler videos.',
      ],
      output: 'Output: Verified ProgressiveReelItem[]',
    },
  ];

  const pw = 3.68;
  const pgap = 0.54;
  passes.forEach((p, idx) => {
    const x = M + idx * (pw + pgap);
    addCard(s, { x, y: 1.65, w: pw, h: 4.98, accentColor: p.accent });

    addBadge(s, {
      x: x + 0.18,
      y: 1.88,
      w: 2.15,
      h: 0.3,
      text: p.tag,
      fill: p.soft,
      color: p.accent,
      fontSize: 9.5,
    });
    addBadge(s, {
      x: x + 2.4,
      y: 1.88,
      w: 1.12,
      h: 0.3,
      text: p.budget,
      fill: C.lightMuted,
      color: C.muted,
      fontSize: 9,
    });

    s.addText(p.title, {
      x: x + 0.18,
      y: 2.34,
      w: pw - 0.36,
      h: 0.38,
      fontFace: FONT,
      fontSize: 15.5,
      bold: true,
      color: C.ink,
      margin: 0,
    });

    addBulletList(s, p.bullets, {
      x: x + 0.18,
      y: 2.82,
      w: pw - 0.36,
      h: 2.95,
      fontSize: 11.8,
      color: C.ink,
      bulletColor: p.accent,
      paraSpaceAfter: 9,
    });

    s.addShape(pptx.ShapeType.roundRect, {
      x: x + 0.18,
      y: 6.02,
      w: pw - 0.36,
      h: 0.42,
      rectRadius: 0.08,
      fill: { color: p.soft },
      line: { type: 'none' },
    });
    s.addText(p.output, {
      x: x + 0.24,
      y: 6.02,
      w: pw - 0.48,
      h: 0.42,
      fontFace: FONT,
      fontSize: 10.2,
      bold: true,
      color: p.accent,
      align: 'center',
      valign: 'middle',
      margin: 0,
    });

    // Connector chevron arrow between passes
    if (idx < 2) {
      s.addShape(pptx.ShapeType.rightArrow, {
        x: x + pw + 0.1,
        y: 3.92,
        w: 0.34,
        h: 0.36,
        fill: { color: idx === 0 ? C.pink : C.purple },
        line: { type: 'none' },
      });
    }
  });

  addFooter(s, 6, '3-Pass AI Curriculum Engine');
}

// ============================================================================
// SLIDE 7 — RESILIENT OPENROUTER-FIRST MULTI-MODEL ARCHITECTURE
// ============================================================================
{
  const s = pptx.addSlide();
  addContentHeader(
    s,
    'AI Infrastructure & Resilience',
    'OpenRouter-First Multi-Model Routing & Fault Isolation',
    'Stage-specific model chains with circuit breakers, bounded concurrency, and isolated direct Gemini services.',
  );

  // Compact stage routing table
  const rows = [
    [
      { text: 'Stage / Env Override', options: { bold: true, color: C.white, fill: { color: C.darkBg } } },
      { text: 'Primary Model', options: { bold: true, color: C.white, fill: { color: C.darkBg } } },
      { text: 'Ordered OpenRouter Fallback Chain', options: { bold: true, color: C.white, fill: { color: C.darkBg } } },
      { text: 'Guardrails & Schema', options: { bold: true, color: C.white, fill: { color: C.darkBg } } },
    ],
    [
      { text: 'PASS0 · Context Lock\nOPENROUTER_PASS0_MODELS', options: { bold: true, color: C.orange } },
      { text: 'google/gemini-2.5-flash', options: { bold: true, color: C.ink } },
      { text: 'qwen/qwen-2.5-72b-instruct → openrouter/free' },
      { text: '< 3,000 tokens · Zod context schema' },
    ],
    [
      { text: 'EXTRACTOR · Curriculum\nOPENROUTER_EXTRACTOR_MODELS', options: { bold: true, color: C.pink } },
      { text: 'google/gemini-2.5-flash', options: { bold: true, color: C.ink } },
      { text: 'deepseek/deepseek-chat → qwen-2.5-72b → openrouter/free' },
      { text: '1 auto JSON repair · Page order lock' },
    ],
    [
      { text: 'QUERY · Search Router\nOPENROUTER_QUERY_MODELS', options: { bold: true, color: C.purple } },
      { text: 'google/gemini-2.5-flash', options: { bold: true, color: C.ink } },
      { text: 'qwen/qwen-2.5-7b-instruct → openrouter/free' },
      { text: 'Max 3 concurrent · AR / EN / RU terms' },
    ],
    [
      { text: 'JUDGE · Quality Gate\nOPENROUTER_JUDGE_MODELS', options: { bold: true, color: C.emeraldDark } },
      { text: 'google/gemini-2.5-flash', options: { bold: true, color: C.ink } },
      { text: 'qwen-2.5-72b → llama-3.3-70b-instruct → openrouter/free' },
      { text: '0–100 rubric · 3 hard rejection rules' },
    ],
  ];

  s.addTable(rows, {
    x: M,
    y: 1.56,
    w: CW,
    h: 2.95,
    colW: [2.85, 2.35, 4.18, 2.75],
    fontFace: FONT,
    fontSize: 11,
    color: C.ink,
    fill: { color: C.white },
    border: { pt: 0.75, color: C.border },
    valign: 'middle',
    margin: [0.06, 0.1, 0.06, 0.1],
    autoPage: false,
  });

  // 3 Resilience Pillar Cards below table
  const pillars = [
    {
      title: 'Circuit Breaker & Global Semaphore',
      accent: C.orange,
      bullets: [
        'Per-model 60s–180s cooldown on HTTP 429 or 2× 5xx.',
        'FIFO AsyncSemaphore caps global concurrency (default 3).',
        'Automatic 1-shot JSON validation & repair retry.',
      ],
    },
    {
      title: 'Isolated Direct Gemini Services',
      accent: C.purple,
      bullets: [
        'Multimodal PDF OCR via @google/genai for scanned files.',
        'gemini-embedding-2 semantic vectors for cosine ranking.',
        'Emergency runtime fallback via gemini-3.1-flash-lite.',
      ],
    },
    {
      title: 'Free-Tier & Groq Safeguards',
      accent: C.pink,
      bullets: [
        'Optional strict :free lock (nemotron-3.5, gemma-4-31b/26b).',
        'Legacy Groq fallback when OPENROUTER_API_KEY is absent.',
        'Whitelisted Groq models: qwen3.8-27b & gpt-oss-20b/120b.',
      ],
    },
  ];

  const cardW = 3.82;
  const gap = 0.335;
  pillars.forEach((pl, i) => {
    const x = M + i * (cardW + gap);
    addCard(s, { x, y: 4.78, w: cardW, h: 2.02, accentColor: pl.accent });
    s.addText(pl.title, {
      x: x + 0.18,
      y: 4.96,
      w: cardW - 0.36,
      h: 0.34,
      fontFace: FONT,
      fontSize: 13.5,
      bold: true,
      color: C.ink,
      margin: 0,
    });
    addBulletList(s, pl.bullets, {
      x: x + 0.18,
      y: 5.36,
      w: cardW - 0.36,
      h: 1.32,
      fontSize: 11.2,
      color: C.muted,
      bulletColor: pl.accent,
      paraSpaceAfter: 6,
    });
  });

  addFooter(s, 7, 'Multi-Model AI Architecture');
}

// ============================================================================
// SLIDE 8 — MULTI-PROVIDER VIDEO DISCOVERY & FAILOVER
// ============================================================================
{
  const s = pptx.addSlide();
  addContentHeader(
    s,
    'Video Discovery Orchestrator',
    '4-Provider Video Discovery Chain & Automatic Failover',
    'Zero-cost-first YouTube search cascading seamlessly through Dailymotion, PeerTube, and Wikimedia Commons.',
  );

  // Horizontal 4-provider cascade
  const providers = [
    {
      rank: 'PRIORITY #1',
      name: 'YouTube',
      accent: C.orange,
      soft: C.orangeSoft,
      meta: '10–240s · Gate >= 80',
      desc: 'Zero-Cost InnerTube (youtubei.js) → Invidious → oEmbed + optional Data API v3.',
    },
    {
      rank: 'FALLBACK #2',
      name: 'Dailymotion',
      accent: C.pink,
      soft: C.pinkSoft,
      meta: '15–600s · Gate >= 75',
      desc: '3-tier query relaxation (A/B/C) proxied via CORS-safe /api/providers endpoint.',
    },
    {
      rank: 'FALLBACK #3',
      name: 'PeerTube',
      accent: C.purple,
      soft: C.purpleSoft,
      meta: '15–600s · Gate >= 75',
      desc: 'Federated open educational video instances with SSRF host & NSFW filtering.',
    },
    {
      rank: 'FALLBACK #4',
      name: 'Wikimedia',
      accent: C.emeraldDark,
      soft: C.emeraldSoft,
      meta: '10–240s · Gate >= 75',
      desc: 'Open-license educational MP4/WebM/Ogg clips verified directly from Commons.',
    },
  ];

  const pw = 2.74;
  const pgap = 0.39;
  providers.forEach((pr, idx) => {
    const x = M + idx * (pw + pgap);
    addCard(s, { x, y: 1.65, w: pw, h: 2.65, accentColor: pr.accent });

    addBadge(s, {
      x: x + 0.16,
      y: 1.86,
      w: 1.25,
      h: 0.28,
      text: pr.rank,
      fill: pr.soft,
      color: pr.accent,
      fontSize: 9,
    });

    s.addText(pr.name, {
      x: x + 0.16,
      y: 2.24,
      w: pw - 0.32,
      h: 0.38,
      fontFace: FONT,
      fontSize: 17,
      bold: true,
      color: C.ink,
      margin: 0,
    });

    s.addText(pr.meta, {
      x: x + 0.16,
      y: 2.62,
      w: pw - 0.32,
      h: 0.26,
      fontFace: FONT,
      fontSize: 10.5,
      bold: true,
      color: pr.accent,
      margin: 0,
    });

    s.addText(pr.desc, {
      x: x + 0.16,
      y: 2.96,
      w: pw - 0.32,
      h: 1.18,
      fontFace: FONT,
      fontSize: 11.2,
      color: C.muted,
      lineSpacingMultiple: 1.22,
      margin: 0,
    });

    if (idx < 3) {
      s.addShape(pptx.ShapeType.rightArrow, {
        x: x + pw + 0.06,
        y: 2.8,
        w: 0.27,
        h: 0.28,
        fill: { color: pr.accent },
        line: { type: 'none' },
      });
    }
  });

  // Bottom 3 orchestration mechanics cards
  const mechanics = [
    {
      title: 'Dual Failover Triggers',
      accent: C.purple,
      bullets: [
        'Trigger A: YouTube quota exhaustion opens 15-min circuit breaker (0ms bypass).',
        'Trigger B: 0 qualifying videos after Pass 2 quality gate cascades automatically.',
        'Emits live provider_failover SSE events for full transparency.',
      ],
    },
    {
      title: 'Safety & Deduplication',
      accent: C.pink,
      bullets: [
        '3 consecutive errors on a fallback provider open a 5-minute circuit guard.',
        'Composite PROVIDER:externalVideoId keys block duplicate reels across providers.',
        'Strict HTTPS & public-host URL sanitizer blocks javascript:/data:/loopback URLs.',
      ],
    },
    {
      title: 'Trilingual Coverage (AR / EN / RU)',
      accent: C.orange,
      bullets: [
        'Respects user-selected learning language across all 4 providers.',
        'Tier-C cross-lingual English technical fallback labeled clearly when needed.',
        'Honest Smart Concept Cards fill gaps when all providers exhaust.',
      ],
    },
  ];

  const mw = 3.82;
  const mgap = 0.335;
  mechanics.forEach((mc, i) => {
    const x = M + i * (mw + mgap);
    addCard(s, { x, y: 4.58, w: mw, h: 2.2, accentColor: mc.accent });
    s.addText(mc.title, {
      x: x + 0.18,
      y: 4.76,
      w: mw - 0.36,
      h: 0.34,
      fontFace: FONT,
      fontSize: 13.5,
      bold: true,
      color: C.ink,
      margin: 0,
    });
    addBulletList(s, mc.bullets, {
      x: x + 0.18,
      y: 5.16,
      w: mw - 0.36,
      h: 1.48,
      fontSize: 11.2,
      color: C.muted,
      bulletColor: mc.accent,
      paraSpaceAfter: 6,
    });
  });

  addFooter(s, 8, 'Multi-Provider Discovery & Failover');
}

// ============================================================================
// SLIDE 9 — REAL-TIME UX & PERFORMANCE ENGINEERING
// ============================================================================
{
  const s = pptx.addSlide();
  addContentHeader(
    s,
    'Performance & Real-Time Engineering',
    '8-Event SSE Progressive Stream & Intelligent Caching',
    'Eliminates full-document wait times by streaming Page 1 reels live while background workers process pages 2–50.',
  );

  // Left panel: 8-Event SSE Progressive Stream
  addCard(s, { x: M, y: 1.6, w: 6.15, h: 5.16, accentColor: C.purple });
  s.addText('8-Event SSE Protocol (/progressive-stream)', {
    x: M + 0.22,
    y: 1.82,
    w: 5.7,
    h: 0.36,
    fontFace: FONT,
    fontSize: 15,
    bold: true,
    color: C.ink,
    margin: 0,
  });

  const sseEvents = [
    { name: 'context_lock', col: C.orange, bg: C.orangeSoft },
    { name: 'page_extracted', col: C.pink, bg: C.pinkSoft },
    { name: 'videos_discovered', col: C.emeraldDark, bg: C.emeraldSoft },
    { name: 'candidate_rejected', col: C.muted, bg: C.lightMuted },
    { name: 'provider_failover', col: C.purple, bg: C.purpleSoft },
    { name: 'page_completed', col: C.emeraldDark, bg: C.emeraldSoft },
    { name: 'completed', col: C.purple, bg: C.purpleSoft },
    { name: 'error', col: 'DC2626', bg: 'FEF2F2' },
  ];

  sseEvents.forEach((ev, idx) => {
    const col = idx % 2;
    const row = Math.floor(idx / 2);
    const bx = M + 0.22 + col * 2.9;
    const by = 2.3 + row * 0.48;
    addBadge(s, {
      x: bx,
      y: by,
      w: 2.74,
      h: 0.36,
      text: `event: ${ev.name}`,
      fill: ev.bg,
      color: ev.col,
      fontSize: 10.5,
    });
  });

  addBulletList(
    s,
    [
      'Page 1 renders immediately while 3-worker queue processes up to 64 tasks.',
      'Scroll-stable appender inserts new reels strictly after currentIndex.',
      '15-second keepalive heartbeats & clean AbortSignal teardown on disconnect.',
    ],
    {
      x: M + 0.22,
      y: 4.42,
      w: 5.7,
      h: 2.15,
      fontSize: 12,
      color: C.ink,
      bulletColor: C.purple,
      paraSpaceAfter: 9,
    },
  );

  // Right panel: 3 stacked persistence & caching cards
  const perfCards = [
    {
      title: 'SQLite document_profiles SHA-256 Cache',
      accent: C.orange,
      desc: 'Keyed by content_hash to reuse analyzed topics, subtopics, concepts, and document embeddings across repeat uploads.',
    },
    {
      title: 'Semantic Vector Cache (gemini-embedding-2)',
      accent: C.pink,
      desc: 'Persists normalized embeddings in document_profiles & video_embeddings for deterministic cosine similarity scoring.',
    },
    {
      title: 'Adaptive Feed State Machine & Query Cache',
      accent: C.emeraldDark,
      desc: '24h discovery_query_cache, provider_quota_ledger, and feed_sessions enabling smooth DOCUMENT_MODE ↔ INTEREST_MODE transitions.',
    },
  ];

  perfCards.forEach((pc, idx) => {
    const y = 1.6 + idx * 1.78;
    addCard(s, { x: 7.0, y, w: 5.73, h: 1.6, accentColor: pc.accent });
    s.addText(pc.title, {
      x: 7.22,
      y: y + 0.2,
      w: 5.3,
      h: 0.34,
      fontFace: FONT,
      fontSize: 14,
      bold: true,
      color: C.ink,
      margin: 0,
    });
    s.addText(pc.desc, {
      x: 7.22,
      y: y + 0.58,
      w: 5.3,
      h: 0.86,
      fontFace: FONT,
      fontSize: 12,
      color: C.muted,
      lineSpacingMultiple: 1.22,
      margin: 0,
    });
  });

  addFooter(s, 9, 'Real-Time UX & Caching');
}

// ============================================================================
// SLIDE 10 — TECHNOLOGY STACK & ENGINEERING QUALITY
// ============================================================================
{
  const s = pptx.addSlide();
  addContentHeader(
    s,
    'Engineering Foundation',
    'Verified Technology Stack & Automated Quality Gates',
    'Every package, runtime, and test count below is extracted directly from our live repository.',
  );

  const quadrants = [
    {
      title: 'Frontend Architecture',
      accent: C.orange,
      soft: C.orangeSoft,
      tag: 'SPA · RTL & LTR',
      bullets: [
        'React 19 + TypeScript + Vite 8 production bundling.',
        'Tailwind CSS 4 (@tailwindcss/vite) with dark/light & Arabic RTL tokens.',
        'Motion 12 for fluid transitions and Lucide React icon system.',
        'Reactive progressive-discovery store + CSS scroll-snap Reels player.',
      ],
    },
    {
      title: 'Backend, Auth & Persistence',
      accent: C.purple,
      soft: C.purpleSoft,
      tag: 'Node v22 Native TS',
      bullets: [
        'Node.js v22 running server.ts natively + Express 4 modular routers.',
        'Built-in node:sqlite (DatabaseSync) across 15 relational tables.',
        'scrypt password hashing, HttpOnly/Partitioned cookies & refresh rotation.',
        'Strict CSRF header/origin validation, Zod 4 schemas & Multer RAM uploads.',
      ],
    },
    {
      title: 'AI & Media Extraction Layer',
      accent: C.pink,
      soft: C.pinkSoft,
      tag: 'Multi-Provider',
      bullets: [
        'OpenRouter (openai SDK) + Groq fallback + @google/genai SDK.',
        'pdfjs-dist (Adobe CMaps) + @mozilla/readability + linkedom.',
        'youtubei.js (InnerTube) + Invidious + oEmbed + YouTube Data API v3.',
        'Dailymotion, PeerTube & Wikimedia adapters with /api/providers proxy.',
      ],
    },
    {
      title: 'Verification & Deployment',
      accent: C.emeraldDark,
      soft: C.emeraldSoft,
      tag: '169 Passing Tests',
      bullets: [
        '169 automated node:test checks passing (148 core + 21 auth/orchestrator).',
        '0 failing tests across curriculum, ranking, PDF recovery & failover suites.',
        'Zero-error TypeScript linting (tsc --noEmit) & clean Vite production build.',
        'Verified Cloud Run production startup (NODE_ENV=production node server.ts).',
      ],
    },
  ];

  const qw = 5.9;
  const qh = 2.46;
  const gx = 0.33;
  const gy = 0.28;

  quadrants.forEach((q, idx) => {
    const col = idx % 2;
    const row = Math.floor(idx / 2);
    const x = M + col * (qw + gx);
    const y = 1.58 + row * (qh + gy);

    addCard(s, { x, y, w: qw, h: qh, accentColor: q.accent });
    s.addText(q.title, {
      x: x + 0.2,
      y: y + 0.18,
      w: 3.7,
      h: 0.34,
      fontFace: FONT,
      fontSize: 15,
      bold: true,
      color: C.ink,
      margin: 0,
    });
    addBadge(s, {
      x: x + qw - 1.75,
      y: y + 0.18,
      w: 1.55,
      h: 0.3,
      text: q.tag,
      fill: q.soft,
      color: q.accent,
      fontSize: 9.8,
    });
    addBulletList(s, q.bullets, {
      x: x + 0.2,
      y: y + 0.62,
      w: qw - 0.4,
      h: 1.72,
      fontSize: 11.4,
      color: C.ink,
      bulletColor: q.accent,
      paraSpaceAfter: 6,
    });
  });

  addFooter(s, 10, 'Tech Stack & Verification');
}

// ============================================================================
// SLIDE 11 — ROADMAP & CLOSING (DARK BOOKEND)
// ============================================================================
{
  const s = pptx.addSlide();
  s.background = { color: C.darkBg };
  addBrandTopStripe(s);

  // Ambient subtle glow
  s.addShape(pptx.ShapeType.ellipse, {
    x: 9.2,
    y: -1.4,
    w: 5.0,
    h: 5.0,
    fill: { color: C.purple, transparency: 88 },
    line: { type: 'none' },
  });

  s.addText('ROADMAP & NEXT PHASE', {
    x: M,
    y: 0.36,
    w: CW,
    h: 0.24,
    fontFace: FONT,
    fontSize: 10.5,
    bold: true,
    color: C.purpleTint,
    charSpacing: 1.5,
    margin: 0,
  });

  s.addText("What's Next for EduScroll", {
    x: M,
    y: 0.62,
    w: CW,
    h: 0.52,
    fontFace: FONT,
    fontSize: 28,
    bold: true,
    color: C.darkText,
    margin: 0,
  });

  s.addText('Expanding from verified micro-video discovery into complete active recall and offline-ready learning.', {
    x: M,
    y: 1.16,
    w: CW,
    h: 0.34,
    fontFace: FONT,
    fontSize: 13,
    color: C.darkSubtext,
    margin: 0,
  });

  const milestones = [
    {
      phase: 'PHASE 1 · ACTIVE RECALL',
      title: 'Page-Anchored Quizzes & Flashcards',
      accent: C.orange,
      bullets: [
        'Generate 1–2 quick recall checks after each page sub-concept.',
        'Tie spaced-repetition flashcards directly to extracted PDF facts.',
        'Measure real comprehension instead of passive watch time.',
      ],
    },
    {
      phase: 'PHASE 2 · PERSONALIZATION',
      title: 'Watch-Time Feedback Loop',
      accent: C.pink,
      bullets: [
        'Train ranking weights on real completion, replay, and skip telemetry.',
        'Adapt clip pacing and preferred channels per learner profile.',
        'Refine Arabic & English bilingual switching from interaction history.',
      ],
    },
    {
      phase: 'PHASE 3 · REACH & ACCESS',
      title: 'Offline Concept Mode & Mobile App',
      accent: C.purpleBright,
      bullets: [
        'Cache Smart Concept Cards & Page Maps for low-bandwidth regions.',
        'Add .docx / slide-deck ingestion alongside PDF and web URLs.',
        'Package installable PWA and native mobile wrappers for students.',
      ],
    },
  ];

  const mw = 3.82;
  const mgap = 0.335;
  milestones.forEach((ms, i) => {
    const x = M + i * (mw + mgap);
    addCard(s, { x, y: 1.78, w: mw, h: 3.12, fill: C.darkSurface, border: C.darkBorder, accentColor: ms.accent });

    addBadge(s, {
      x: x + 0.2,
      y: 2.0,
      w: 2.15,
      h: 0.3,
      text: ms.phase,
      fill: C.darkMuted,
      color: ms.accent,
      fontSize: 9.5,
    });

    s.addText(ms.title, {
      x: x + 0.2,
      y: 2.42,
      w: mw - 0.4,
      h: 0.5,
      fontFace: FONT,
      fontSize: 15,
      bold: true,
      color: C.darkText,
      margin: 0,
    });

    addBulletList(s, ms.bullets, {
      x: x + 0.2,
      y: 3.0,
      w: mw - 0.4,
      h: 1.75,
      fontSize: 11.8,
      color: C.darkSubtext,
      bulletColor: ms.accent,
      paraSpaceAfter: 8,
    });
  });

  // Closing contact / demo banner
  addCard(s, { x: M, y: 5.26, w: CW, h: 1.62, fill: C.darkSurface, border: C.purple, accentColor: C.pink });

  s.addText(
    [
      { text: 'Edu', options: { color: C.darkText, bold: true } },
      { text: 'Scroll', options: { color: C.pink, bold: true } },
    ],
    {
      x: M + 0.3,
      y: 5.5,
      w: 4.5,
      h: 0.62,
      fontFace: FONT,
      fontSize: 30,
      margin: 0,
    },
  );
  s.addText('Scroll Smarter. Learn Better.', {
    x: M + 0.3,
    y: 6.16,
    w: 4.5,
    h: 0.36,
    fontFace: FONT,
    fontSize: 13,
    italic: true,
    color: C.purpleTint,
    margin: 0,
  });

  // Divider line
  s.addShape(pptx.ShapeType.line, {
    x: 5.25,
    y: 5.52,
    w: 0,
    h: 1.1,
    line: { color: C.darkBorder, width: 1 },
  });

  s.addText('LIVE DEMO & PRESENTER DETAILS', {
    x: 5.55,
    y: 5.5,
    w: 6.8,
    h: 0.26,
    fontFace: FONT,
    fontSize: 10,
    bold: true,
    color: C.orange,
    charSpacing: 1.2,
    margin: 0,
  });
  s.addText('[Presenter Name]   ·   [Email / Demo Link]', {
    x: 5.55,
    y: 5.82,
    w: 6.8,
    h: 0.36,
    fontFace: FONT,
    fontSize: 14,
    bold: true,
    color: C.darkText,
    margin: 0,
  });
  s.addText('Reviewer Demo Account:  eduscroll@gmail.com  (Auto-seeded on startup · Instant sign-in)', {
    x: 5.55,
    y: 6.24,
    w: 6.8,
    h: 0.32,
    fontFace: FONT,
    fontSize: 11.5,
    color: C.darkSubtext,
    margin: 0,
  });

  s.addText('11 / 11', {
    x: W - M - 1.0,
    y: 7.08,
    w: 1.0,
    h: 0.26,
    fontFace: FONT,
    fontSize: 10,
    bold: true,
    color: C.purpleTint,
    align: 'right',
    margin: 0,
  });
}

await pptx.writeFile({ fileName: OUTPUT_PATH });
const stat = fs.statSync(OUTPUT_PATH);
console.log(`Generated ${OUTPUT_PATH} (${(stat.size / 1024).toFixed(1)} KB, 11 slides)`);
