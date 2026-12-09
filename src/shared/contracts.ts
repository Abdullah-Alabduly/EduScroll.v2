import { z } from 'zod';
import type {
  SequentialCurationConfig,
  SequentialSessionPlan,
} from './sequential-curation.ts';

export type Locale = 'en' | 'ar';
export type ContentLanguage = 'en' | 'ar' | 'mixed';
export type SourceType = 'PDF' | 'URL' | 'SAMPLE';
export type DifficultyLevel = 'BEGINNER' | 'INTERMEDIATE' | 'ADVANCED';
export type SessionStatus =
  | 'QUEUED'
  | 'EXTRACTING'
  | 'ANALYZING'
  | 'DISCOVERING'
  | 'RANKING'
  | 'READY'
  | 'PARTIAL_DEGRADED'
  | 'FAILED';
export type FeedbackReaction = 'NONE' | 'LIKE' | 'DISLIKE';

export interface UserProfile {
  id: string;
  email: string;
  displayName: string;
  preferredLocale: Locale;
  createdAt: string;
}

export interface SamplePreset {
  id: string;
  slug: string;
  language: 'en' | 'ar';
  title: string;
  subtitle: string;
  subjectArea: string;
  url: string;
  estimatedReadMinutes: number;
}

export interface SearchQuerySpec {
  query: string;
  language: 'en' | 'ar' | 'ru';
  conceptTarget: string;
}

export const SearchQuerySpecSchema = z.object({
  query: z.string().trim().min(3).max(120),
  language: z.enum(['en', 'ar', 'ru']),
  conceptTarget: z.string().trim().min(2).max(80),
});

export const SourceAnalysisSchema = z.object({
  summary: z.string().trim().min(40).max(1200),
  topic: z.string().trim().min(2).max(120),
  subtopics: z.array(z.string().trim().min(2).max(80)).min(1).max(6),
  concepts: z.array(z.string().trim().min(2).max(80)).min(2).max(10),
  keywords: z.array(z.string().trim().min(2).max(60)).min(3).max(15),
  learningObjectives: z.array(z.string().trim().min(8).max(200)).min(2).max(6),
  difficulty: z.enum(['BEGINNER', 'INTERMEDIATE', 'ADVANCED']),
  language: z.enum(['en', 'ar', 'mixed']),
  searchQueries: z.array(SearchQuerySpecSchema).min(2).max(4),
});

export type SourceAnalysis = z.infer<typeof SourceAnalysisSchema>;

export const BatchedRelevanceItemSchema = z.object({
  videoId: z.string().trim().min(3).max(32),
  relevanceScore: z.number().min(0).max(1),
  matchedConcept: z.string().trim().min(2).max(80),
  educationalSignal: z.number().min(0).max(1),
  reasonShort: z.string().trim().min(5).max(180),
});

export const BatchedRelevanceSchema = z.object({
  items: z.array(BatchedRelevanceItemSchema).max(30),
});

export type BatchedRelevanceItem = z.infer<typeof BatchedRelevanceItemSchema>;

export type VideoProviderName = 'YOUTUBE' | 'DAILYMOTION' | 'PEERTUBE' | 'WIKIMEDIA';

export interface CanonicalVideo {
  id: string;
  provider: VideoProviderName;
  externalVideoId: string;
  title: string;
  description: string;
  channelId: string;
  channelTitle: string;
  thumbnailUrl: string;
  durationSeconds: number;
  language: 'en' | 'ar' | 'ru';
  publishedAt: string;
  viewCount: number;
  likeCount?: number;
  defaultAudioLanguage?: string | null;
  defaultLanguage?: string | null;
  tags?: string[];
  embeddable: boolean;
  externalUrl: string;
  embedUrl?: string;
  directVideoUrl?: string;
  isVertical?: boolean;
  width?: number;
  height?: number;
  cachedAt: string;
}

export interface ViewerState {
  isSaved: boolean;
  reaction: FeedbackReaction;
  isCompleted: boolean;
  watchCount: number;
  skipCount: number;
}

export interface FeedRecommendationDTO {
  id: string;
  sessionId: string;
  rankPosition: number;
  scoreFinal: number;
  scoreBase: number;
  feedbackDelta: number;
  relevanceScore: number;
  matchedConcept: string;
  reasonShort: string;
  isFallbackLanguage: boolean;
  video: CanonicalVideo;
  viewerState: ViewerState;
}

export interface StudySessionSummaryDTO {
  id: string;
  sourceId: string;
  sourceType: SourceType;
  sourceTitle: string;
  sourceUrl: string | null;
  status: SessionStatus;
  language: ContentLanguage;
  topic: string | null;
  recommendationCount: number;
  degradedReason: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
  lastRefreshedAt: string | null;
}

export interface StudySessionDetailDTO extends StudySessionSummaryDTO {
  extractedCharCount: number;
  pageCount: number | null;
  analysis: SourceAnalysis | null;
  curationConfig?: SequentialCurationConfig;
  sequentialPlan?: SequentialSessionPlan | null;
  recommendations: FeedRecommendationDTO[];
  fallbackTriggered: boolean;
  quotaStatus: {
    mode: 'NORMAL' | 'CONSERVATION' | 'CACHE_ONLY' | 'PROVIDER_UNCONFIGURED';
    usedUnits: number;
    dailyLimit: number;
  };
}

export interface SavedVideoDTO {
  id: string;
  videoId: string;
  originSessionId: string | null;
  preservedSourceTitle: string;
  preservedTopicLabel: string;
  savedAt: string;
  video: CanonicalVideo;
  viewerState: ViewerState;
}

export interface UserVideoFeedbackRecord {
  userId: string;
  videoId: string;
  channelId: string;
  durationSeconds: number;
  reaction: FeedbackReaction;
  isCompleted: boolean;
  watchCount: number;
  skipCount: number;
  updatedAt: string;
}

export interface CandidateVideoInput {
  video: CanonicalVideo;
  matchedConcept?: string;
  llmRelevanceScore?: number;
  llmEducationalSignal?: number;
  reasonShort?: string;
  isFallbackLanguage: boolean;
}

export interface RankedCandidateOutput {
  video: CanonicalVideo;
  scoreBase: number;
  feedbackDelta: number;
  scoreFinal: number;
  relevanceScore: number;
  matchedConcept: string;
  reasonShort: string;
  isFallbackLanguage: boolean;
}

export interface ErrorCatalogEntry {
  status: number;
  en: string;
  ar: string;
}

export const ERROR_CATALOG: Record<string, ErrorCatalogEntry> = {
  VALIDATION_ERROR: {
    status: 400,
    en: 'Please check the submitted fields and try again.',
    ar: 'يرجى التحقق من الحقول المدخلة والمحاولة مرة أخرى.',
  },
  AUTH_INVALID_CREDENTIALS: {
    status: 401,
    en: 'Invalid email or password.',
    ar: 'البريد الإلكتروني أو كلمة المرور غير صحيحة.',
  },
  AUTH_EMAIL_TAKEN: {
    status: 409,
    en: 'An account with this email already exists.',
    ar: 'يوجد حساب مسجل بهذا البريد الإلكتروني مسبقاً.',
  },
  AUTH_UNAUTHORIZED: {
    status: 401,
    en: 'Please sign in to continue.',
    ar: 'يرجى تسجيل الدخول للمتابعة.',
  },
  AUTH_TOKEN_REUSE_DETECTED: {
    status: 401,
    en: 'Session security check failed. Please sign in again.',
    ar: 'فشل التحقق الأمني للجلسة. يرجى تسجيل الدخول مجدداً.',
  },
  CSRF_REJECTED: {
    status: 403,
    en: 'Request origin verification failed.',
    ar: 'فشل التحقق من مصدر الطلب.',
  },
  NOT_FOUND: {
    status: 404,
    en: 'The requested item was not found.',
    ar: 'العنصر المطلوب غير موجود.',
  },
  PDF_INVALID_SIGNATURE: {
    status: 400,
    en: 'The uploaded file is not a valid PDF document.',
    ar: 'الملف المرفوع ليس مستند PDF صالحاً.',
  },
  PDF_TOO_LARGE: {
    status: 413,
    en: 'PDF files must be 10 MB or smaller.',
    ar: 'يجب ألا يتجاوز حجم ملف PDF عشرة ميجابايت.',
  },
  PDF_TOO_MANY_PAGES: {
    status: 422,
    en: 'PDF documents must contain 50 pages or fewer for MVP study sessions.',
    ar: 'يجب ألا يتجاوز مستند PDF خمسين صفحة في جلسة الدراسة.',
  },
  SOURCE_TEXT_TOO_SHORT: {
    status: 422,
    en: 'We extracted fewer than 150 meaningful characters. Scanned images or paywalled pages are not supported yet.',
    ar: 'تم استخراج أقل من 150 حرفاً مفيداً. الصفحات المصوّرة أو المحمية باشتراك غير مدعومة حالياً.',
  },
  SOURCE_GARBLED_ARABIC: {
    status: 422,
    en: 'This PDF uses an unsupported Arabic font encoding that produces garbled text. Try exporting a Unicode PDF or submitting a webpage URL.',
    ar: 'يستخدم ملف PDF ترميز خط عربي غير مدعوم ينتج نصاً مشوّهاً. جرّب تصديره بترميز Unicode أو إرسال رابط صفحة ويب.',
  },
  URL_SSRF_BLOCKED: {
    status: 400,
    en: 'Only public HTTP/HTTPS educational webpages are allowed.',
    ar: 'يُسمح فقط بروابط صفحات الويب التعليمية العامة (HTTP/HTTPS).',
  },
  URL_FETCH_FAILED: {
    status: 422,
    en: 'Could not retrieve readable content from that URL.',
    ar: 'تعذّر استخراج محتوى مقروء من هذا الرابط.',
  },
  AI_ANALYSIS_FAILED: {
    status: 502,
    en: 'Semantic analysis could not complete right now. You can retry this stage without re-uploading.',
    ar: 'تعذّر إكمال التحليل الدلالي حالياً. يمكنك إعادة المحاولة دون إعادة رفع المصدر.',
  },
  AI_QUOTA_EXCEEDED: {
    status: 429,
    en: 'The free-tier Gemini API daily request limit has been reached. You can select a billing-enabled API key in Settings > Secrets for higher quota, or retry after the quota resets.',
    ar: 'تم بلوغ الحد اليومي لطلبات Gemini API في الباقة المجانية. يمكنك اختيار مفتاح API مفعّل للفوترة من Settings > Secrets لزيادة الحصة، أو إعادة المحاولة بعد تجدد الحصة.',
  },
  VIDEO_PROVIDER_NOT_CONFIGURED: {
    status: 200,
    en: 'No YOUTUBE_API_KEY was found on the server. Add YOUTUBE_API_KEY in server Secrets and restart to enable live YouTube discovery.',
    ar: 'لم يتم العثور على مفتاح YOUTUBE_API_KEY في إعدادات الخادم. أضف المفتاح في Secrets ثم أعد تشغيل الخادم لتفعيل جلب مقاطع يوتيوب.',
  },
  VIDEO_QUOTA_EXCEEDED: {
    status: 200,
    en: 'Your current YouTube API key reached its daily quota (10,000 units). Add a new YouTube API key from another Google Cloud project or wait for the daily reset.',
    ar: 'استنفد مفتاح YouTube API الحالي حصته اليومية (10,000 وحدة). أضف مفتاحاً جديداً من مشروع Google Cloud آخر أو انتظر تجديد الحصة اليومية.',
  },
  VIDEO_API_NOT_ENABLED: {
    status: 200,
    en: 'YouTube Data API v3 is not enabled in the Google Cloud project linked to this API key. Enable it in Google Cloud Console > APIs & Services > Library.',
    ar: 'خدمة YouTube Data API v3 غير مفعّلة في مشروع Google Cloud المرتبط بهذا المفتاح. فعّلها من Google Cloud Console > المكتبة.',
  },
  VIDEO_KEY_INVALID: {
    status: 200,
    en: 'YouTube rejected the configured API key as invalid or expired. Verify YOUTUBE_API_KEY in server Secrets.',
    ar: 'رفض YouTube المفتاح المُعدّ لأنه غير صالح أو منتهي الصلاحية. تحقق من صحة مفتاح YOUTUBE_API_KEY.',
  },
  VIDEO_KEY_RESTRICTED: {
    status: 200,
    en: 'YouTube blocked requests because this API key has HTTP Referrer or IP restrictions. Remove Referrer restrictions for server-side use.',
    ar: 'مفتاح YouTube API مقيّد بقيود HTTP Referrer أو IP تمنع طلبات الخادم. أزل قيود Referrer من إعدادات المفتاح في Google Cloud.',
  },
  VIDEO_NETWORK_ERROR: {
    status: 200,
    en: 'Connection to video search providers timed out temporarily. Please retry in a moment.',
    ar: 'تعذّر الاتصال بخوادم البحث عن الفيديو مؤقتاً. أعد المحاولة بعد لحظات.',
  },
  VIDEO_SEARCH_INTERRUPTED: {
    status: 200,
    en: 'Video discovery encountered a temporary provider error. Retry discovery without re-uploading your source.',
    ar: 'توقّف البحث عن المقاطع بسبب خطأ مؤقت من مزود الفيديو. يمكنك إعادة المحاولة دون إعادة رفع المصدر.',
  },
  VIDEO_FILTERED_OUT: {
    status: 200,
    en: 'Candidate videos were found, but none met the strict context, language, and short-duration filters. Try another explanation language.',
    ar: 'عثر البحث على مقاطع لكنها استُبعدت لعدم مطابقتها سياق المصدر أو لغة الشرح أو المدة القصيرة. جرّب لغة شرح أخرى.',
  },
  VIDEO_NO_MATCHING_RESULTS: {
    status: 200,
    en: 'Your study summary and concepts are ready, but search returned no embeddable short clips matching these topics yet.',
    ar: 'تم تحليل المصدر واستخراج المفاهيم بنجاح، لكن البحث لم يعثر على مقاطع قصيرة متاحة للتضمين تطابق هذه المفاهيم حالياً.',
  },
  REFRESH_COOLDOWN_ACTIVE: {
    status: 429,
    en: 'Please wait 15 minutes between discovery refreshes for the same study session.',
    ar: 'يرجى الانتظار 15 دقيقة بين تحديثات الاكتشاف لنفس جلسة الدراسة.',
  },
  RATE_LIMITED: {
    status: 429,
    en: 'Too many requests. Please pause briefly and try again.',
    ar: 'طلبات كثيرة جداً. يرجى الانتظار قليلاً ثم المحاولة مجدداً.',
  },
  INTERNAL_ERROR: {
    status: 500,
    en: 'An unexpected error occurred. Please try again.',
    ar: 'حدث خطأ غير متوقع. يرجى المحاولة مرة أخرى.',
  },
};

/**
 * Generates an RFC 9562 UUIDv7 identifier (48-bit Unix ms timestamp + random bits).
 */
export function uuidv7(nowMs: number = Date.now()): string {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);

  const ts = BigInt(nowMs);
  bytes[0] = Number((ts >> 40n) & 0xffn);
  bytes[1] = Number((ts >> 32n) & 0xffn);
  bytes[2] = Number((ts >> 24n) & 0xffn);
  bytes[3] = Number((ts >> 16n) & 0xffn);
  bytes[4] = Number((ts >> 8n) & 0xffn);
  bytes[5] = Number(ts & 0xffn);

  bytes[6] = (bytes[6] & 0x0f) | 0x70; // version 7
  bytes[8] = (bytes[8] & 0x3f) | 0x80; // variant RFC 4122

  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function normalizeTextNFC(raw: string): string {
  return raw
    .normalize('NFC')
    .replace(/\u00A0/g, ' ')
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function detectTextLanguage(text: string): {
  language: ContentLanguage;
  arabicRatio: number;
  latinRatio: number;
  cyrillicRatio: number;
} {
  const arabicMatches = text.match(/[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/g) ?? [];
  const cyrillicMatches = text.match(/[\u0400-\u04FF]/g) ?? [];
  const latinMatches = text.match(/[A-Za-z]/g) ?? [];
  const totalLetters = arabicMatches.length + cyrillicMatches.length + latinMatches.length;

  if (totalLetters === 0) {
    return { language: 'en', arabicRatio: 0, latinRatio: 0, cyrillicRatio: 0 };
  }

  const arabicRatio = arabicMatches.length / totalLetters;
  const cyrillicRatio = cyrillicMatches.length / totalLetters;
  const latinRatio = latinMatches.length / totalLetters;

  if (arabicRatio >= 0.65) {
    return { language: 'ar', arabicRatio, latinRatio, cyrillicRatio };
  }
  if (latinRatio >= 0.65) {
    return { language: 'en', arabicRatio, latinRatio, cyrillicRatio };
  }
  return { language: 'mixed', arabicRatio, latinRatio, cyrillicRatio };
}

/**
 * EXC-010: Detects corrupted PDF text / broken Arabic glyph encodings.
 */
export function detectArabicGarble(text: string): { isGarbled: boolean; reason?: string } {
  const sample = text.trim();
  if (!sample) return { isGarbled: false };

  const replacementChars = (sample.match(/\uFFFD/g) ?? []).length;
  const privateUseChars = (sample.match(/[\uE000-\uF8FF]/g) ?? []).length;
  const presentationForms = (sample.match(/[\uFB50-\uFDFF\uFE70-\uFEFF]/g) ?? []).length;
  const standardArabic = (sample.match(/[\u0600-\u06FF]/g) ?? []).length;

  const totalLen = Math.max(1, sample.length);
  if ((replacementChars + privateUseChars) / totalLen > 0.08) {
    return { isGarbled: true, reason: 'EXCESSIVE_REPLACEMENT_OR_PUA_GLYPHS' };
  }

  if (presentationForms > 25 && presentationForms > standardArabic * 2) {
    return { isGarbled: true, reason: 'UNMAPPED_ARABIC_PRESENTATION_FORMS' };
  }

  // Detect disconnected single-letter Arabic fragmentation (e.g. "ا ل ب ن ا ء")
  const tokens = sample.split(/\s+/).filter(Boolean);
  if (standardArabic > 60 && tokens.length > 30) {
    const singleArabicTokens = tokens.filter((t) => /^[\u0600-\u06FF]$/.test(t)).length;
    if (singleArabicTokens / tokens.length > 0.45) {
      return { isGarbled: true, reason: 'FRAGMENTED_ARABIC_GLYPHS' };
    }
  }

  return { isGarbled: false };
}

/**
 * AIC-006 & AIC-007: Bilingual hybrid chunking + stratified 3-band context bounding (<= 12,000 chars).
 */
export function chunkAndBoundText(
  normalizedText: string,
  language: ContentLanguage,
  maxPromptChars: number = 12_000,
): {
  chunks: string[];
  boundedText: string;
  totalChars: number;
  wasTruncated: boolean;
} {
  const targetChunkSize = language === 'ar' ? 950 : 1200;
  const paragraphs = normalizedText.split(/\n{2,}/).filter((p) => p.trim().length > 0);
  const chunks: string[] = [];
  let buffer = '';

  const flushBuffer = () => {
    if (buffer.trim()) {
      chunks.push(buffer.trim());
      buffer = '';
    }
  };

  for (const para of paragraphs) {
    if (para.length > targetChunkSize) {
      flushBuffer();
      const sentences = para.split(/(?<=[.!?؟۔])\s+/);
      let sentenceBuf = '';
      for (const sentence of sentences) {
        if ((sentenceBuf + ' ' + sentence).trim().length > targetChunkSize && sentenceBuf.trim()) {
          chunks.push(sentenceBuf.trim());
          sentenceBuf = sentence;
        } else {
          sentenceBuf = sentenceBuf ? `${sentenceBuf} ${sentence}` : sentence;
        }
      }
      if (sentenceBuf.trim()) {
        // Hard slice if single sentence exceeded chunk limit
        let remaining = sentenceBuf.trim();
        while (remaining.length > targetChunkSize) {
          chunks.push(remaining.slice(0, targetChunkSize));
          remaining = remaining.slice(targetChunkSize);
        }
        if (remaining) chunks.push(remaining);
      }
    } else if ((buffer + '\n\n' + para).length > targetChunkSize && buffer) {
      flushBuffer();
      buffer = para;
    } else {
      buffer = buffer ? `${buffer}\n\n${para}` : para;
    }
  }
  flushBuffer();

  const fullJoined = chunks.join('\n\n');
  if (fullJoined.length <= maxPromptChars) {
    return {
      chunks,
      boundedText: fullJoined,
      totalChars: normalizedText.length,
      wasTruncated: false,
    };
  }

  // Stratified 3-band selection: 40% start, 30% middle, 30% end
  const startBudget = Math.floor(maxPromptChars * 0.4);
  const midBudget = Math.floor(maxPromptChars * 0.3);
  const endBudget = maxPromptChars - startBudget - midBudget;

  const selectedStart: string[] = [];
  let usedStart = 0;
  let startIdx = 0;
  while (startIdx < chunks.length && usedStart + chunks[startIdx].length <= startBudget) {
    selectedStart.push(chunks[startIdx]);
    usedStart += chunks[startIdx].length + 2;
    startIdx++;
  }
  if (selectedStart.length === 0 && chunks.length > 0) {
    selectedStart.push(chunks[0].slice(0, startBudget));
    startIdx = 1;
  }

  const selectedEnd: string[] = [];
  let usedEnd = 0;
  let endIdx = chunks.length - 1;
  while (endIdx >= startIdx && usedEnd + chunks[endIdx].length <= endBudget) {
    selectedEnd.unshift(chunks[endIdx]);
    usedEnd += chunks[endIdx].length + 2;
    endIdx--;
  }

  const selectedMid: string[] = [];
  let usedMid = 0;
  if (endIdx >= startIdx) {
    const midCenter = Math.floor((startIdx + endIdx) / 2);
    for (let i = midCenter; i <= endIdx && usedMid + chunks[i].length <= midBudget; i++) {
      selectedMid.push(chunks[i]);
      usedMid += chunks[i].length + 2;
    }
  }

  const boundedText = [
    selectedStart.join('\n\n'),
    selectedMid.length ? `[...]\n${selectedMid.join('\n\n')}` : '',
    selectedEnd.length ? `[...]\n${selectedEnd.join('\n\n')}` : '',
  ]
    .filter(Boolean)
    .join('\n\n')
    .slice(0, maxPromptChars);

  return {
    chunks,
    boundedText,
    totalChars: normalizedText.length,
    wasTruncated: true,
  };
}

/**
 * DEC-039: Wraps untrusted study text with cryptographic nonce tags to neutralize prompt injection.
 */
export function buildFencedSourcePrompt(boundedText: string, nonce: string): string {
  const safeNonce = nonce.replace(/[^a-zA-Z0-9_-]/g, '');
  const tag = `study_source_${safeNonce}`;
  const sanitized = boundedText.replaceAll(`</${tag}>`, `[escaped_end_${tag}]`);
  return `<${tag}>\n${sanitized}\n</${tag}>`;
}

/**
 * DEC-004: Piecewise duration suitability curve.
 * Hard gate: [30s, 480s]. Preferred sweet spot: [60s, 300s] => 1.00.
 */
export function scoreDurationDEC004(durationSeconds: number): number | null {
  if (!Number.isFinite(durationSeconds) || durationSeconds < 30 || durationSeconds > 480) {
    return null;
  }
  if (durationSeconds >= 60 && durationSeconds <= 300) {
    return 1.0;
  }
  if (durationSeconds < 60) {
    // Linear 30s -> 0.65, 60s -> 0.85
    const ratio = (durationSeconds - 30) / 30;
    return Number((0.65 + ratio * 0.2).toFixed(4));
  }
  // 301s..480s: Linear 300s -> 0.85, 480s -> 0.60
  const ratio = (durationSeconds - 300) / 180;
  return Number((0.85 - ratio * 0.25).toFixed(4));
}

export function shouldTriggerArabicFallbackDEC011(
  sourceLanguage: ContentLanguage,
  eligibleArabicCount: number,
): boolean {
  return sourceLanguage === 'ar' && eligibleArabicCount < 3;
}

function tokenize(text: string): string[] {
  return normalizeTextNFC(text)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2);
}

/**
 * DEC-042: Zero-AI deterministic lexical relevance & concept matcher fallback.
 */
export function computeLexicalRelevance(
  video: CanonicalVideo,
  analysis: SourceAnalysis,
): {
  relevanceScore: number;
  matchedConcept: string;
  educationalSignal: number;
  reasonShort: string;
} {
  const videoText = `${video.title} ${video.description}`.toLowerCase();
  const videoTokens = new Set(tokenize(videoText));

  const topicTokens = tokenize(analysis.topic);
  const keywordTokens = analysis.keywords.flatMap((k) => tokenize(k));
  const targetTokens = Array.from(new Set([...topicTokens, ...keywordTokens]));

  let hits = 0;
  for (const token of targetTokens) {
    if (videoTokens.has(token)) hits++;
  }
  const tokenOverlap = targetTokens.length > 0 ? Math.min(1, hits / Math.min(6, targetTokens.length)) : 0;

  let bestConcept = analysis.concepts[0] ?? analysis.topic;
  let bestConceptScore = 0;
  for (const concept of analysis.concepts) {
    const cTokens = tokenize(concept);
    if (cTokens.length === 0) continue;
    const cHits = cTokens.filter((t) => videoTokens.has(t)).length;
    const score = cHits / cTokens.length;
    if (score > bestConceptScore) {
      bestConceptScore = score;
      bestConcept = concept;
    }
  }

  const eduKeywords = [
    'explained',
    'tutorial',
    'lecture',
    'course',
    'lesson',
    'introduction',
    'overview',
    'guide',
    'how',
    'science',
    'math',
    'algorithm',
    'شرح',
    'درس',
    'مقدمة',
    'تعلم',
    'تبسيط',
    'محاضرة',
    'مفهوم',
  ];
  const eduHits = eduKeywords.filter((k) => videoText.includes(k)).length;
  const educationalSignal = Math.min(1, 0.5 + eduHits * 0.15);

  const relevanceScore = Number(
    Math.min(1, Math.max(0, 0.55 * tokenOverlap + 0.35 * bestConceptScore + 0.1 * educationalSignal)).toFixed(4),
  );

  const reasonShort =
    video.language === 'ar'
      ? `يطابق المفهوم: ${bestConcept}`
      : `Matches concept: ${bestConcept}`;

  return {
    relevanceScore,
    matchedConcept: bestConcept,
    educationalSignal: Number(educationalSignal.toFixed(4)),
    reasonShort,
  };
}

function getDurationBand(durationSeconds: number): 'SHORT' | 'SWEET_SPOT' | 'EXTENDED' {
  if (durationSeconds < 60) return 'SHORT';
  if (durationSeconds <= 300) return 'SWEET_SPOT';
  return 'EXTENDED';
}

/**
 * DEC-005 / DEC-044: Deterministic bounded feedback adjustment Δ_fb ∈ [-0.1200, +0.0800].
 * Cold start = 0.0000. DISLIKE on the exact video hard-excludes it.
 */
export function computeFeedbackDeltaDEC005(
  video: CanonicalVideo,
  history: UserVideoFeedbackRecord[],
  nowMs: number = Date.now(),
): { excluded: boolean; delta: number } {
  if (history.length === 0) {
    return { excluded: false, delta: 0 };
  }

  const exactRecord = history.find((h) => h.videoId === video.id);
  if (exactRecord && exactRecord.reaction === 'DISLIKE') {
    return { excluded: true, delta: 0 };
  }

  const HALF_LIFE_DAYS = 60;
  const SHRINKAGE_K = 2;

  let channelWeightedSum = 0;
  let channelWeightTotal = 0;

  const targetBand = getDurationBand(video.durationSeconds);
  let bandWeightedSum = 0;
  let bandWeightTotal = 0;

  for (const record of history) {
    const updatedMs = Date.parse(record.updatedAt);
    const ageDays = Number.isFinite(updatedMs) ? Math.max(0, (nowMs - updatedMs) / 86_400_000) : 0;
    const decay = Math.exp(-ageDays / HALF_LIFE_DAYS);

    let signal = 0;
    if (record.reaction === 'LIKE') signal += 1.0;
    if (record.reaction === 'DISLIKE') signal -= 1.2;
    if (record.isCompleted) signal += 0.6;
    if (record.skipCount > 0 && !record.isCompleted) signal -= Math.min(0.6, record.skipCount * 0.25);

    if (signal === 0) continue;

    if (record.channelId === video.channelId) {
      channelWeightedSum += signal * decay;
      channelWeightTotal += decay;
    }
    if (getDurationBand(record.durationSeconds) === targetBand) {
      bandWeightedSum += signal * decay;
      bandWeightTotal += decay;
    }
  }

  const channelShrunk =
    channelWeightTotal > 0 ? channelWeightedSum / (channelWeightTotal + SHRINKAGE_K) : 0;
  const channelAdj = Math.max(-0.06, Math.min(0.05, channelShrunk * 0.055));

  const bandShrunk = bandWeightTotal > 0 ? bandWeightedSum / (bandWeightTotal + SHRINKAGE_K) : 0;
  const bandAdj = Math.max(-0.03, Math.min(0.03, bandShrunk * 0.03));

  const skipPenalty =
    exactRecord && exactRecord.skipCount > 0 && !exactRecord.isCompleted
      ? -Math.min(0.03, exactRecord.skipCount * 0.015)
      : 0;

  const rawDelta = channelAdj + bandAdj + skipPenalty;
  const clamped = Math.max(-0.12, Math.min(0.08, rawDelta));
  return {
    excluded: false,
    delta: Number(clamped.toFixed(4)),
  };
}

/**
 * MOD-006: Full deterministic composite ranking + DEC-004 + DEC-005 + 0.45 relevance floor + greedy diversity.
 */
export function rankCandidates(
  candidates: CandidateVideoInput[],
  analysis: SourceAnalysis,
  userFeedbackHistory: UserVideoFeedbackRecord[],
  nowMs: number = Date.now(),
): RankedCandidateOutput[] {
  const RELEVANCE_FLOOR = 0.45;
  const scored: RankedCandidateOutput[] = [];
  const seenVideoIds = new Set<string>();

  for (const item of candidates) {
    const { video } = item;
    if (!video.embeddable) continue;
    if (seenVideoIds.has(video.externalVideoId)) continue;
    seenVideoIds.add(video.externalVideoId);

    const fDur = scoreDurationDEC004(video.durationSeconds);
    if (fDur === null) continue;

    const fb = computeFeedbackDeltaDEC005(video, userFeedbackHistory, nowMs);
    if (fb.excluded) continue;

    const lexical = computeLexicalRelevance(video, analysis);
    const fRel =
      typeof item.llmRelevanceScore === 'number'
        ? Math.max(0, Math.min(1, item.llmRelevanceScore))
        : lexical.relevanceScore;

    if (fRel < RELEVANCE_FLOOR) continue;

    const matchedConcept = item.matchedConcept?.trim() || lexical.matchedConcept;
    const fEdu =
      typeof item.llmEducationalSignal === 'number'
        ? Math.max(0, Math.min(1, item.llmEducationalSignal))
        : lexical.educationalSignal;

    // Concept coverage factor: bonus when candidate explicitly targets a listed concept
    const conceptIdx = analysis.concepts.findIndex(
      (c) => c.toLowerCase() === matchedConcept.toLowerCase(),
    );
    const fCov = conceptIdx >= 0 ? 1.0 : 0.7;

    // Language alignment factor (DEC-011: slight preference for native language over fallback)
    const fLang =
      analysis.language === 'mixed'
        ? 0.95
        : video.language === analysis.language
          ? 1.0
          : item.isFallbackLanguage
            ? 0.72
            : 0.6;

    // Freshness factor (gentle decay for very old uploads while preserving timeless evergreen STEM explainers)
    const publishedMs = Date.parse(video.publishedAt);
    const ageYears = Number.isFinite(publishedMs)
      ? Math.max(0, (nowMs - publishedMs) / (365.25 * 86_400_000))
      : 3;
    const fFresh = Number(Math.max(0.55, Math.min(1.0, 1.0 - ageYears * 0.045)).toFixed(4));

    const scoreBase = Number(
      (
        0.38 * fRel +
        0.2 * fCov +
        0.16 * fDur +
        0.12 * fLang +
        0.08 * fEdu +
        0.06 * fFresh
      ).toFixed(4),
    );
    const scoreFinal = Number(Math.max(0, Math.min(1, scoreBase + fb.delta)).toFixed(4));

    scored.push({
      video,
      scoreBase,
      feedbackDelta: fb.delta,
      scoreFinal,
      relevanceScore: Number(fRel.toFixed(4)),
      matchedConcept,
      reasonShort: item.reasonShort?.trim() || lexical.reasonShort,
      isFallbackLanguage: item.isFallbackLanguage,
    });
  }

  // Total-order deterministic sort (DEC-045)
  const compareDeterministic = (a: RankedCandidateOutput, b: RankedCandidateOutput) => {
    if (b.scoreFinal !== a.scoreFinal) return b.scoreFinal - a.scoreFinal;
    const aDelta = Math.abs(a.video.durationSeconds - 180);
    const bDelta = Math.abs(b.video.durationSeconds - 180);
    if (aDelta !== bDelta) return aDelta - bDelta;
    return a.video.externalVideoId.localeCompare(b.video.externalVideoId);
  };

  scored.sort(compareDeterministic);

  // Greedy diversity reranking on Top 10: <= 2 per channel, <= 3 per matchedConcept
  const topSelected: RankedCandidateOutput[] = [];
  const overflow: RankedCandidateOutput[] = [];
  const channelCounts = new Map<string, number>();
  const conceptCounts = new Map<string, number>();

  for (const candidate of scored) {
    if (topSelected.length >= 10) {
      overflow.push(candidate);
      continue;
    }
    const chCount = channelCounts.get(candidate.video.channelId) ?? 0;
    const conceptKey = candidate.matchedConcept.toLowerCase();
    const coCount = conceptCounts.get(conceptKey) ?? 0;

    if (chCount < 2 && coCount < 3) {
      topSelected.push(candidate);
      channelCounts.set(candidate.video.channelId, chCount + 1);
      conceptCounts.set(conceptKey, coCount + 1);
    } else {
      overflow.push(candidate);
    }
  }

  return [...topSelected, ...overflow];
}

export function formatDurationMMSS(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}
