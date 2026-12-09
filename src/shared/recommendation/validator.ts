import type { CanonicalVideo } from '../contracts.ts';
import { resolveVideoIsVertical } from '../video-orientation.ts';
import { STRICT_MAX_VIDEO_DURATION_SECONDS } from './types.ts';

// ============================================================================
// Phase E / Section 6 — Strict Candidate Video Validation Layer
// Enforces <= 120s configurable max duration, verified duration, valid URL/ID,
// valid source, metadata completeness, duplicate filtering, watched exclusion,
// user excluded topics, and "Not Interested" suppression.
// ============================================================================

const YOUTUBE_ID_REGEX = /^[a-zA-Z0-9_-]{11}$/;
const SUPPORTED_SOURCES = new Set(['YOUTUBE']);

export type LanguagePreferenceMode = 'ar' | 'en' | 'both';

export type ArabicSignalKind =
  | 'title_arabic'
  | 'description_arabic'
  | 'tags_arabic'
  | 'channel_arabic'
  | 'channel_whitelisted_arabic'
  | 'audio_metadata_ar'
  | 'default_language_ar';

const ARABIC_SCRIPT_REGEX = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;
const ARABIC_LETTER_GLOBAL_REGEX = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/g;
const LATIN_LETTER_GLOBAL_REGEX = /[A-Za-z]/g;
const ARABIC_TITLE_EXPLAINER_CUE_REGEX =
  /شرح|بالعربي|بالعربية|ما\s+هو|ما\s+هي|للمبتدئين|في\s+دقيقة|أساسيات|اساسيات|تعلم|برمجة|هندسة/;

export const WHITELISTED_ARABIC_EDUCATIONAL_CHANNELS: ReadonlySet<string> = new Set([
  'elzero web school',
  'elzero',
  'osama elzero',
  'الزيرو',
  'أكاديمية الزيرو',
  'codezilla',
  'كودزيلا',
  'droos online',
  'دروس أونلاين',
  'دروس اونلاين',
  'أحمد أبو زيد',
  'احمد ابو زيد',
  'ahmed abouzaid',
  'hsoub',
  'hsoub academy',
  'أكاديمية حسوب',
  'اكاديمية حسوب',
  'حسوب',
  'madrasa',
  'مدرسة',
  'nafham',
  'نفهم',
  'khan academy arabic',
  'أكاديمية خان بالعربية',
  'yehia tech',
  'يحيى تك',
  'metwally labs',
  'متولي لابز',
  'tarmeez',
  'أكاديمية ترميز',
  'اكاديمية ترميز',
  'ghareeb elshaikh',
  'غريب الشيخ',
  'ali shahin',
  'علي شاهين',
  'mohammed el desouki',
  'محمد الدسوقي',
  'adel nasim',
  'عادل نسيم',
  'hassouna academy',
  'أكاديمية حسونة',
  'mustafa saad',
  'مصطفى سعد',
  'arabic competitive programming',
  'octucode',
  'أوكتوكود',
  'programming advices',
  'محمد أبو هدهود',
  'it legends',
  'kimz codes',
  'unique coderz academy',
  'قناة عين',
  'عين دروس',
  'معمل الكيمياء',
  'الدحيح',
  'إسبتالية',
  'اسبتالية',
  'برمجة بالعربي',
  'عرب كود',
]);

export type ValidationRejectionReason =
  | 'INVALID_SOURCE'
  | 'INVALID_VIDEO_ID'
  | 'INVALID_URL'
  | 'MISSING_METADATA'
  | 'UNKNOWN_DURATION'
  | 'DURATION_EXCEEDS_MAX'
  | 'UNAVAILABLE_VIDEO'
  | 'NON_VERTICAL_VIDEO'
  | 'LANGUAGE_MISMATCH'
  | 'DUPLICATE_VIDEO'
  | 'ALREADY_WATCHED'
  | 'NOT_INTERESTED'
  | 'EXCLUDED_TOPIC';

export interface VideoValidationContext {
  maxDurationSeconds?: number; // default STRICT_MAX_VIDEO_DURATION_SECONDS (120)
  minDurationSeconds?: number; // default 10s so broken 0s/1s clips don't slip through
  /** When true (INTEREST_MODE), strictly rejects any video where resolveVideoIsVertical(video) !== true. */
  requireVertical?: boolean;
  /** When set (e.g. INTEREST_MODE), enforces multi-signal Arabic/English language verification. */
  languageMode?: LanguagePreferenceMode;
  excludeWatched?: boolean;
  watchedVideoIds?: Set<string>;
  notInterestedVideoIds?: Set<string>;
  excludedTopics?: string[];
  existingVideoIds?: Set<string>;
}

export interface VideoValidationResult {
  valid: boolean;
  reason?: ValidationRejectionReason;
}

export interface BatchValidationResult<T extends { video: CanonicalVideo }> {
  valid: T[];
  rejected: Array<{ item: T; reason: ValidationRejectionReason }>;
}

export function resolveLanguagePreferenceMode(
  preferredLanguages?: readonly ('en' | 'ar')[] | null,
): LanguagePreferenceMode {
  if (!Array.isArray(preferredLanguages) || preferredLanguages.length === 0) {
    return 'en';
  }
  const hasAr = preferredLanguages.includes('ar');
  const hasEn = preferredLanguages.includes('en');
  if (hasAr && hasEn) return 'both';
  if (hasAr) return 'ar';
  return 'en';
}

export function containsArabicScript(text: string | null | undefined): boolean {
  if (typeof text !== 'string' || text.length === 0) return false;
  return ARABIC_SCRIPT_REGEX.test(text);
}

export function isWhitelistedArabicEducationalCreator(
  channelTitle: string | null | undefined,
): boolean {
  if (typeof channelTitle !== 'string') return false;
  const normalized = channelTitle.normalize('NFC').trim().toLowerCase().replace(/\s+/g, ' ');
  if (!normalized) return false;
  if (WHITELISTED_ARABIC_EDUCATIONAL_CHANNELS.has(normalized)) {
    return true;
  }
  for (const creator of WHITELISTED_ARABIC_EDUCATIONAL_CHANNELS) {
    if (creator.length >= 5 && normalized.includes(creator)) {
      return true;
    }
  }
  return false;
}

/**
 * Multi-signal Arabic language detector that avoids false rejections on Arabic tech/STEM
 * videos whose titles are written in English or mixed Arabic+English.
 * Accepts a video as Arabic when ANY strong Arabic signal is present across:
 *  1. Title Arabic script
 *  2. Description or hashtags/tags Arabic script
 *  3. Channel name Arabic script or whitelisted Arabic educational creator
 *  4. Video language metadata (`defaultAudioLanguage` or `defaultLanguage` starting with `ar`)
 */
export function detectArabicVideoSignals(video: Partial<CanonicalVideo>): {
  isArabic: boolean;
  signals: ArabicSignalKind[];
} {
  const signals: ArabicSignalKind[] = [];

  if (containsArabicScript(video.title)) {
    signals.push('title_arabic');
  }

  if (containsArabicScript(video.description)) {
    signals.push('description_arabic');
  }

  if (Array.isArray(video.tags) && video.tags.some((tag) => containsArabicScript(tag))) {
    signals.push('tags_arabic');
  }

  if (containsArabicScript(video.channelTitle)) {
    signals.push('channel_arabic');
  }

  if (isWhitelistedArabicEducationalCreator(video.channelTitle)) {
    signals.push('channel_whitelisted_arabic');
  }

  const audioLang = (video.defaultAudioLanguage ?? '').trim().toLowerCase();
  if (audioLang.startsWith('ar')) {
    signals.push('audio_metadata_ar');
  }

  const defaultLang = (video.defaultLanguage ?? '').trim().toLowerCase();
  if (defaultLang.startsWith('ar')) {
    signals.push('default_language_ar');
  }

  return {
    isArabic: signals.length > 0,
    signals,
  };
}

/**
 * Detects whether a video's title, channel, or audio metadata is predominantly Arabic,
 * used to hard-reject Arabic videos when the user selected English-only (`en`) mode.
 */
export function isPredominantlyArabicVideo(video: Partial<CanonicalVideo>): boolean {
  const audioLang = (video.defaultAudioLanguage ?? '').trim().toLowerCase();
  const defaultLang = (video.defaultLanguage ?? '').trim().toLowerCase();

  if (audioLang.startsWith('ar') || defaultLang.startsWith('ar')) {
    return true;
  }

  if (
    containsArabicScript(video.channelTitle) ||
    isWhitelistedArabicEducationalCreator(video.channelTitle)
  ) {
    return true;
  }

  const title = typeof video.title === 'string' ? video.title : '';
  const titleArabicCount = (title.match(ARABIC_LETTER_GLOBAL_REGEX) ?? []).length;
  const titleLatinCount = (title.match(LATIN_LETTER_GLOBAL_REGEX) ?? []).length;
  const titleAlphaTotal = titleArabicCount + titleLatinCount;

  if (titleArabicCount >= 3) {
    if (
      titleArabicCount >= titleLatinCount ||
      (titleAlphaTotal > 0 && titleArabicCount / titleAlphaTotal >= 0.25) ||
      ARABIC_TITLE_EXPLAINER_CUE_REGEX.test(title)
    ) {
      return true;
    }
  }

  const explicitEnglishMeta = audioLang.startsWith('en') || defaultLang.startsWith('en');
  if (!explicitEnglishMeta) {
    const desc = typeof video.description === 'string' ? video.description : '';
    const descArabicCount = (desc.match(ARABIC_LETTER_GLOBAL_REGEX) ?? []).length;
    const descLatinCount = (desc.match(LATIN_LETTER_GLOBAL_REGEX) ?? []).length;
    if (descArabicCount >= 12 && descArabicCount > descLatinCount) {
      return true;
    }
  }

  return false;
}

/**
 * Enforces the multi-signal INTEREST_MODE language gate:
 * - `ar`: Accept if ANY strong Arabic signal exists; hard-reject ONLY when zero Arabic signals exist.
 * - `en`: Hard-reject videos whose title/channel/audio metadata is predominantly Arabic.
 * - `both`: Accept both Arabic and English videos.
 */
export function passesInterestLanguageGate(
  video: Partial<CanonicalVideo>,
  languageMode: LanguagePreferenceMode,
): boolean {
  if (languageMode === 'both') return true;
  if (languageMode === 'ar') {
    return detectArabicVideoSignals(video).isArabic;
  }
  return !isPredominantlyArabicVideo(video);
}

function isValidVideoUrl(rawUrl: string | null | undefined, provider: string, extId: string): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    if (provider === 'YOUTUBE') {
      const host = parsed.hostname.toLowerCase();
      const allowedHost =
        host === 'www.youtube.com' ||
        host === 'youtube.com' ||
        host === 'youtu.be' ||
        host === 'www.youtube-nocookie.com';
      if (!allowedHost) return false;
      return rawUrl.includes(extId);
    }
    return Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

function matchesExcludedTopic(video: CanonicalVideo, excludedTopics: string[]): boolean {
  if (excludedTopics.length === 0) return false;
  const text = `${video.title} ${video.description} ${video.channelTitle}`.toLowerCase();
  for (const topic of excludedTopics) {
    const cleaned = topic.trim().toLowerCase();
    if (cleaned.length >= 2 && text.includes(cleaned)) {
      return true;
    }
  }
  return false;
}

/**
 * Validates a single candidate video strictly against EduScroll short-video requirements.
 * Videos with unknown, missing, zero, or > maxDurationSeconds (default 120s) are rejected.
 */
export function validateCandidateVideo(
  video: Partial<CanonicalVideo> | null | undefined,
  ctx: VideoValidationContext = {},
): VideoValidationResult {
  if (!video || typeof video !== 'object') {
    return { valid: false, reason: 'MISSING_METADATA' };
  }

  const maxDuration = Math.min(
    STRICT_MAX_VIDEO_DURATION_SECONDS,
    Math.max(15, Math.floor(ctx.maxDurationSeconds ?? STRICT_MAX_VIDEO_DURATION_SECONDS)),
  );
  const minDuration = Math.max(1, Math.floor(ctx.minDurationSeconds ?? 10));

  if (!video.provider || !SUPPORTED_SOURCES.has(video.provider)) {
    return { valid: false, reason: 'INVALID_SOURCE' };
  }

  if (!video.externalVideoId || !YOUTUBE_ID_REGEX.test(video.externalVideoId.trim())) {
    return { valid: false, reason: 'INVALID_VIDEO_ID' };
  }

  if (!isValidVideoUrl(video.externalUrl, video.provider, video.externalVideoId.trim())) {
    return { valid: false, reason: 'INVALID_URL' };
  }

  if (!video.title?.trim() || !video.channelTitle?.trim() || !video.thumbnailUrl?.trim()) {
    return { valid: false, reason: 'MISSING_METADATA' };
  }

  if (video.embeddable === false) {
    return { valid: false, reason: 'UNAVAILABLE_VIDEO' };
  }

  // Strict verified duration enforcement: unknown / null / NaN / <= 0 are NOT valid short videos
  if (
    typeof video.durationSeconds !== 'number' ||
    !Number.isFinite(video.durationSeconds) ||
    video.durationSeconds <= 0
  ) {
    return { valid: false, reason: 'UNKNOWN_DURATION' };
  }

  if (video.durationSeconds < minDuration) {
    return { valid: false, reason: 'UNKNOWN_DURATION' };
  }

  if (video.durationSeconds > maxDuration) {
    return { valid: false, reason: 'DURATION_EXCEEDS_MAX' };
  }

  const canonical = video as CanonicalVideo;
  if (ctx.requireVertical && !resolveVideoIsVertical(canonical)) {
    return { valid: false, reason: 'NON_VERTICAL_VIDEO' };
  }

  if (ctx.languageMode && !passesInterestLanguageGate(canonical, ctx.languageMode)) {
    return { valid: false, reason: 'LANGUAGE_MISMATCH' };
  }

  if (
    ctx.notInterestedVideoIds?.has(canonical.id) ||
    ctx.notInterestedVideoIds?.has(canonical.externalVideoId)
  ) {
    return { valid: false, reason: 'NOT_INTERESTED' };
  }

  if (
    ctx.excludeWatched &&
    (ctx.watchedVideoIds?.has(canonical.id) || ctx.watchedVideoIds?.has(canonical.externalVideoId))
  ) {
    return { valid: false, reason: 'ALREADY_WATCHED' };
  }

  if (ctx.excludedTopics && matchesExcludedTopic(canonical, ctx.excludedTopics)) {
    return { valid: false, reason: 'EXCLUDED_TOPIC' };
  }

  return { valid: true };
}

/**
 * Validates and deduplicates a batch of candidate videos while reporting exact rejection reasons.
 */
export function validateCandidateBatch<T extends { video: CanonicalVideo }>(
  items: T[],
  ctx: VideoValidationContext = {},
): BatchValidationResult<T> {
  const valid: T[] = [];
  const rejected: Array<{ item: T; reason: ValidationRejectionReason }> = [];
  const seenExternalIds = new Set<string>(ctx.existingVideoIds ?? []);

  for (const item of items) {
    const extId = item.video?.externalVideoId?.trim();
    if (extId && seenExternalIds.has(extId)) {
      rejected.push({ item, reason: 'DUPLICATE_VIDEO' });
      continue;
    }

    const result = validateCandidateVideo(item.video, ctx);
    if (!result.valid) {
      rejected.push({ item, reason: result.reason ?? 'MISSING_METADATA' });
      continue;
    }

    if (extId) seenExternalIds.add(extId);
    valid.push(item);
  }

  return { valid, rejected };
}
