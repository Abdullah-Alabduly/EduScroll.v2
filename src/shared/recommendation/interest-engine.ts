import type {
  CanonicalVideo,
  DifficultyLevel,
  SearchQuerySpec,
  UserVideoFeedbackRecord,
} from '../contracts.ts';
import { resolveVideoIsVertical } from '../video-orientation.ts';
import { type BehavioralProfile, computeBehavioralAdjustment } from './feedback-signals.ts';
import { rankWithContextualDiversity, resolveDiversityWeight } from './ranking.ts';
import {
  buildExplainableReasons,
  evaluateEducationalQuality,
  evaluateFreshnessScore,
  evaluateRecencyPriorityScore,
  evaluateUserInterestMatch,
} from './scoring.ts';
import { getRelatedTopicLabels, resolveTopicNodeIds, tokenizeText } from './topic-hierarchy.ts';
import {
  DEFAULT_INTEREST_SCORING_WEIGHTS,
  type InterestScoringWeights,
  type ScoreBreakdown,
  type ScoredCandidate,
  STRICT_MAX_VIDEO_DURATION_SECONDS,
  type StoredVideoInteraction,
  type UserPreferenceProfile,
} from './types.ts';
import {
  containsArabicScript,
  detectArabicVideoSignals,
  isPredominantlyArabicVideo,
  type LanguagePreferenceMode,
  passesInterestLanguageGate,
  resolveLanguagePreferenceMode,
  validateCandidateBatch,
} from './validator.ts';

// ============================================================================
// Phase H / Section 11 — Independent Interest-Based Recommendation Engine
// Supports:
//  - Smart bilingual hybrid query generation (AR hybrid / EN pure / balanced Both)
//  - Multi-signal Arabic & English language gate + strict vertical Shorts only
//  - User duration bounds enforcement + difficulty-level score boosting
//  - Recency-prioritized scoring for fresh Interest Reels & Home feeds
//  - Cross-session seen video exclusion so returning users never repeat feeds
//  - Rare reappearance rule (<= 1 in 15–20 videos, strictly liked/saved/followed)
//  - Deterministic daily rotation via dailySeed (YYYY-MM-DD) for Home & Reels
// ============================================================================

export const RARE_REAPPEARANCE_INTERVAL = 18; // At most 1 in 18 videos (~5.5%, within 1 in 15–20)

const DEFAULT_FALLBACK_TOPICS_EN = [
  'Computer Science',
  'System Design',
  'Mathematics',
];

const DEFAULT_FALLBACK_TOPICS_AR = [
  'Computer Science',
  'System Design',
  'Mathematics',
];

export interface BilingualTermEntry {
  en: string;
  ar: string;
  arColloquial?: string;
}

const BILINGUAL_TERM_ENTRIES: readonly BilingualTermEntry[] = [
  { en: 'System Design', ar: 'تصميم الأنظمة', arColloquial: 'سيستم ديزاين' },
  { en: 'Software Engineering', ar: 'هندسة البرمجيات', arColloquial: 'هندسة برمجيات' },
  { en: 'Computer Science', ar: 'علوم الحاسوب', arColloquial: 'علوم حاسوب وبرمجة' },
  { en: 'AI & Data Science', ar: 'الذكاء الاصطناعي وعلوم البيانات', arColloquial: 'ذكاء اصطناعي' },
  { en: 'Artificial Intelligence & Data Science', ar: 'الذكاء الاصطناعي وعلوم البيانات', arColloquial: 'الذكاء الاصطناعي' },
  { en: 'Machine Learning', ar: 'تعلم الآلة', arColloquial: 'ماشين ليرننج' },
  { en: 'Deep Learning', ar: 'التعلم العميق', arColloquial: 'ديب ليرننج' },
  { en: 'Neural Networks', ar: 'الشبكات العصبية' },
  { en: 'Database Systems', ar: 'قواعد البيانات', arColloquial: 'داتابيز' },
  { en: 'Relational Databases', ar: 'قواعد البيانات العلائقية' },
  { en: 'SQL', ar: 'قواعد البيانات SQL', arColloquial: 'سيكوال' },
  { en: 'Algorithms & Data Structures', ar: 'الخوارزميات وهياكل البيانات', arColloquial: 'خوارزميات وداتا ستركشر' },
  { en: 'Data Structures', ar: 'هياكل البيانات', arColloquial: 'داتا ستركشر' },
  { en: 'Algorithms', ar: 'الخوارزميات' },
  { en: 'Web Development', ar: 'تطوير الويب', arColloquial: 'برمجة مواقع' },
  { en: 'Cybersecurity & Networks', ar: 'الأمن السيبراني والشبكات', arColloquial: 'أمن سيبراني وشبكات' },
  { en: 'Clean Architecture', ar: 'المعمارية النظيفة', arColloquial: 'كلين اركتكتشر' },
  { en: 'Design Patterns', ar: 'أنماط التصميم', arColloquial: 'ديزاين باترن' },
  { en: 'Microservices', ar: 'الخدمات المصغرة', arColloquial: 'مايكروسيرفس' },
  { en: 'Web APIs', ar: 'واجهات برمجة التطبيقات', arColloquial: 'اي بي اي' },
  { en: 'Operating Systems', ar: 'نظم التشغيل' },
  { en: 'Cloud Computing', ar: 'الحوسبة السحابية' },
  { en: 'Docker', ar: 'حاويات Docker', arColloquial: 'دوكر' },
  { en: 'Kubernetes', ar: 'كوبرنيتس' },
  { en: 'Python', ar: 'لغة بايثون', arColloquial: 'بايثون' },
  { en: 'JavaScript', ar: 'جافاسكريبت' },
  { en: 'TypeScript', ar: 'تايب سكريبت' },
  { en: 'React', ar: 'مكتبة React', arColloquial: 'رياكت' },
  { en: 'OOP', ar: 'البرمجة كائنية التوجه' },
  { en: 'Git', ar: 'إدارة النسخ Git', arColloquial: 'جيت' },
  { en: 'Linux', ar: 'نظام لينكس', arColloquial: 'لينكس' },
  { en: 'Calculus & Linear Algebra', ar: 'التفاضل والجبر الخطي' },
  { en: 'Linear Algebra', ar: 'الجبر الخطي' },
  { en: 'Probability & Statistics', ar: 'الاحتمالات والإحصاء' },
  { en: 'Discrete Mathematics', ar: 'الرياضيات المتقطعة' },
  { en: 'Mathematics', ar: 'الرياضيات' },
  { en: 'Cell Biology & Genetics', ar: 'بيولوجيا الخلية والوراثة' },
  { en: 'Biology & Life Sciences', ar: 'الأحياء وعلوم الحياة', arColloquial: 'الأحياء' },
  { en: 'Quantum & Classical Physics', ar: 'فيزياء الكم والفيزياء الكلاسيكية', arColloquial: 'الفيزياء' },
  { en: 'Physics & Engineering', ar: 'الفيزياء والهندسة' },
  { en: 'Organic Chemistry', ar: 'الكيمياء العضوية' },
  { en: 'Chemistry', ar: 'الكيمياء' },
  { en: 'Medicine & Health', ar: 'الطب والصحة' },
  { en: 'Economics & Finance', ar: 'الاقتصاد والمالية' },
  { en: 'Microeconomics', ar: 'الاقتصاد الجزئي' },
  { en: 'Macroeconomics', ar: 'الاقتصاد الكلي' },
  { en: 'Neuroscience & Psychology', ar: 'علم الأعصاب وعلم النفس', arColloquial: 'علم الأعصاب' },
  { en: 'General Studies', ar: 'ثقافة عامة وعلوم' },
];

const BILINGUAL_TERM_LOOKUP = new Map<string, BilingualTermEntry>();
for (const entry of BILINGUAL_TERM_ENTRIES) {
  BILINGUAL_TERM_LOOKUP.set(entry.en.toLowerCase(), entry);
  BILINGUAL_TERM_LOOKUP.set(entry.ar.toLowerCase(), entry);
  if (entry.arColloquial) {
    BILINGUAL_TERM_LOOKUP.set(entry.arColloquial.toLowerCase(), entry);
  }
}

export function resolveBilingualTerm(raw: string): {
  raw: string;
  en: string | null;
  ar: string | null;
  arColloquial: string | null;
} {
  const cleaned = raw.replace(/\s+/g, ' ').trim();
  if (!cleaned) {
    return { raw: '', en: null, ar: null, arColloquial: null };
  }
  const exact = BILINGUAL_TERM_LOOKUP.get(cleaned.toLowerCase());
  if (exact) {
    return {
      raw: cleaned,
      en: exact.en,
      ar: exact.ar,
      arColloquial: exact.arColloquial ?? null,
    };
  }
  if (containsArabicScript(cleaned)) {
    return { raw: cleaned, en: null, ar: cleaned, arColloquial: null };
  }
  return { raw: cleaned, en: cleaned, ar: null, arColloquial: null };
}

/**
 * Deterministic 32-bit FNV-1a hash normalized into [0, 1).
 * Used for stable daily feed rotation and rare reappearance spacing.
 */
export function computeDeterministicHashUnit(seed: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) / 0x100000000;
}

export function validateInterestScoringWeights(weights: InterestScoringWeights): {
  valid: boolean;
  sum: number;
  error?: string;
} {
  const vals = [
    weights.specializationMatch,
    weights.interestMatch,
    weights.behavioralAffinity,
    weights.educationalQuality,
    weights.freshnessDiversity,
  ];
  for (const v of vals) {
    if (!Number.isFinite(v) || v < 0) {
      return { valid: false, sum: NaN, error: 'Interest weights must be finite non-negative numbers.' };
    }
  }
  const sum = vals.reduce((acc, v) => acc + v, 0);
  if (Math.abs(sum - 1.0) > 1e-6) {
    return { valid: false, sum: Number(sum.toFixed(6)), error: `Interest weights must sum to 1.0 (got ${sum.toFixed(4)}).` };
  }
  return { valid: true, sum: Number(sum.toFixed(6)) };
}

function cleanQuerySpaces(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim();
}

function queryContainsExcludedTopic(query: string, excludedLower: ReadonlySet<string>): boolean {
  if (excludedLower.size === 0) return false;
  const lower = query.toLowerCase();
  for (const ex of excludedLower) {
    if (ex.length >= 2 && lower.includes(ex)) return true;
  }
  return false;
}

/**
 * Builds smart hybrid Arabic Shorts queries for a STEM/tech topic by combining natural Arabic
 * explainer patterns ("ما هو ...", "شرح ...", "... بالعربي", "... في دقيقة") with both the
 * English technical term and the Arabic formal/colloquial term, plus Arabic difficulty cues.
 */
export function buildHybridArabicShortQueries(
  topic: string,
  options: {
    specialization?: string;
    difficulty?: DifficultyLevel | 'ANY';
    maxDurationSeconds?: number;
  } = {},
): string[] {
  const term = resolveBilingualTerm(topic);
  if (!term.raw) return [];

  const spec = options.specialization ? resolveBilingualTerm(options.specialization) : null;
  const specAr =
    spec && spec.raw.toLowerCase() !== term.raw.toLowerCase()
      ? (spec.arColloquial ?? spec.ar ?? '')
      : '';
  const difficulty = options.difficulty ?? 'ANY';
  const durationCue =
    typeof options.maxDurationSeconds === 'number' && options.maxDurationSeconds <= 60
      ? 'في 60 ثانية'
      : 'في دقيقة';

  const candidates: string[] = [];
  const push = (q: string) => {
    const cleaned = cleanQuerySpaces(q);
    if (!cleaned) return;
    if (!candidates.some((existing) => existing.toLowerCase() === cleaned.toLowerCase())) {
      candidates.push(cleaned);
    }
  };

  if (term.en) {
    const enTerm = term.en;
    const arSpoken = term.arColloquial ?? term.ar;

    push(`ما هو ${enTerm} #shorts`);
    if (arSpoken) {
      push(`شرح ${arSpoken} #shorts`);
    } else {
      push(`شرح ${enTerm} ${durationCue} #shorts`);
    }
    push(`${enTerm} بالعربي #shorts`);

    if (difficulty === 'ADVANCED') {
      push(`شرح ${enTerm} متقدم ${specAr} #shorts`);
      push(`${enTerm} متقدم بالعربي #shorts`);
    } else if (difficulty === 'INTERMEDIATE') {
      push(`شرح عملي ${enTerm} ${specAr} #shorts`);
      push(`كيف يعمل ${enTerm} بالعربي #shorts`);
    } else if (difficulty === 'BEGINNER') {
      push(`أساسيات ${enTerm} ${specAr || 'للمبتدئين'} #shorts`);
      push(`شرح ${enTerm} للمبتدئين #shorts`);
    } else {
      push(`أساسيات ${enTerm} ${specAr} #shorts`);
    }

    push(`شرح ${enTerm} ${durationCue} #shorts`);
    if (term.ar && term.ar !== arSpoken) {
      push(`شرح ${term.ar} ${enTerm} #shorts`);
    }
  } else {
    const arTerm = term.ar ?? term.raw;
    push(`ما هو ${arTerm} #shorts`);
    push(`شرح ${arTerm} ${durationCue} #shorts`);
    push(`${arTerm} بالعربي #shorts`);
    if (difficulty === 'ADVANCED') {
      push(`شرح ${arTerm} متقدم ${specAr} #shorts`);
    } else if (difficulty === 'INTERMEDIATE') {
      push(`شرح عملي ${arTerm} ${specAr} #shorts`);
    } else {
      push(`أساسيات ${arTerm} للمبتدئين #shorts`);
      if (specAr) {
        push(`أساسيات ${arTerm} ${specAr} #shorts`);
      }
    }
  }

  return candidates;
}

/**
 * Builds pure English Shorts queries combining topic, specialization, difficulty, and `#shorts`.
 */
export function buildEnglishShortQueries(
  topic: string,
  options: {
    specialization?: string;
    difficulty?: DifficultyLevel | 'ANY';
    maxDurationSeconds?: number;
  } = {},
): string[] {
  const term = resolveBilingualTerm(topic);
  const enTerm = term.en ?? term.raw;
  if (!enTerm) return [];

  const spec = options.specialization ? resolveBilingualTerm(options.specialization) : null;
  const specEn =
    spec?.en &&
    spec.en.toLowerCase() !== enTerm.toLowerCase() &&
    !enTerm.toLowerCase().includes(spec.en.toLowerCase())
      ? spec.en
      : '';
  const difficulty = options.difficulty ?? 'ANY';
  const durationCue =
    typeof options.maxDurationSeconds === 'number' && options.maxDurationSeconds <= 60
      ? 'in 60 seconds'
      : 'in 1 minute';

  const candidates: string[] = [];
  const push = (q: string) => {
    const cleaned = cleanQuerySpaces(q);
    if (!cleaned) return;
    if (!candidates.some((existing) => existing.toLowerCase() === cleaned.toLowerCase())) {
      candidates.push(cleaned);
    }
  };

  if (difficulty === 'BEGINNER') {
    push(`${enTerm} explained #shorts`);
    push(`${specEn ? `${specEn} ` : ''}${enTerm} basics #shorts`);
    push(`${enTerm} for beginners #shorts`);
    push(`${enTerm} fundamentals ${durationCue} #shorts`);
    push(`what is ${enTerm} #shorts`);
  } else if (difficulty === 'ADVANCED') {
    push(`${enTerm} advanced #shorts`);
    push(`${specEn ? `${specEn} ` : ''}${enTerm} deep dive #shorts`);
    push(`${enTerm} architecture explained #shorts`);
    push(`${enTerm} internals ${durationCue} #shorts`);
    push(`${enTerm} optimization #shorts`);
  } else if (difficulty === 'INTERMEDIATE') {
    push(`${enTerm} explained #shorts`);
    push(`${specEn ? `${specEn} ` : ''}${enTerm} practical guide #shorts`);
    push(`how ${enTerm} works ${durationCue} #shorts`);
    push(`${enTerm} real world example #shorts`);
    push(`${enTerm} best practices #shorts`);
  } else {
    push(`${enTerm} explained #shorts`);
    push(`${specEn ? `${specEn} ` : ''}${enTerm} basics #shorts`);
    push(`${enTerm} ${durationCue} #shorts`);
    push(`${enTerm} fundamentals explained #shorts`);
    push(`${enTerm} visual explanation #shorts`);
    push(`how ${enTerm} works #shorts`);
  }

  return candidates;
}

/**
 * Generates multi-angle short-video search queries strictly from the user's saved preferences
 * (`specialization`, `topics`, `duration`, `difficulty`, `language`) independent of any document.
 * - `ar`: Smart hybrid Arabic queries combining Arabic explainer patterns with both Arabic & English technical terms + Arabic difficulty cues.
 * - `en`: Pure English queries combining topic, specialization, difficulty, and `#shorts`.
 * - `both`: Rotates evenly between smart Arabic hybrid queries and pure English queries.
 * When `dailySeed` is provided, deterministically rotates topic order & query templates every day.
 */
export function buildInterestDiscoveryQueries(
  preferences: UserPreferenceProfile,
  page: number = 1,
  maxQueries: number = 3,
  options?: { dailySeed?: string },
): SearchQuerySpec[] {
  const languageMode: LanguagePreferenceMode = resolveLanguagePreferenceMode(
    preferences.contentPreferences.preferredLanguages,
  );
  const safePage = Math.max(1, Math.floor(page));
  const safeMaxQueries = Math.max(1, Math.min(12, Math.floor(maxQueries)));
  const excludedLower = new Set(preferences.excludedTopics.map((t) => t.trim().toLowerCase()));
  const specialization = preferences.academicSpecialization.trim();
  const difficulty = preferences.contentPreferences.preferredDifficulty ?? 'ANY';
  const maxDurationSeconds = preferences.contentPreferences.maxDurationSeconds;

  const topicSeeds: string[] = [];
  const pushSeed = (raw: string) => {
    const cleaned = raw.trim();
    if (!cleaned || excludedLower.has(cleaned.toLowerCase())) return;
    if (queryContainsExcludedTopic(cleaned, excludedLower)) return;
    if (!topicSeeds.some((s) => s.toLowerCase() === cleaned.toLowerCase())) {
      topicSeeds.push(cleaned);
    }
  };

  for (const interest of preferences.selectedInterests) pushSeed(interest);
  for (const preferred of preferences.preferredLearningTopics) pushSeed(preferred);
  if (specialization) {
    pushSeed(specialization);
    for (const child of getRelatedTopicLabels(specialization, 3)) {
      pushSeed(child);
    }
  }

  if (topicSeeds.length === 0) {
    const defaults = languageMode === 'ar' ? DEFAULT_FALLBACK_TOPICS_AR : DEFAULT_FALLBACK_TOPICS_EN;
    for (const d of defaults) pushSeed(d);
  }

  const dailyTopicShift = options?.dailySeed
    ? Math.floor(computeDeterministicHashUnit(`${options.dailySeed}:topics`) * topicSeeds.length)
    : 0;
  const dailyTemplateShift = options?.dailySeed
    ? Math.floor(computeDeterministicHashUnit(`${options.dailySeed}:mods`) * 6)
    : 0;

  const queries: SearchQuerySpec[] = [];
  const seenKeys = new Set<string>();
  const primaryStartIsAr = preferences.contentPreferences.preferredLanguages[0] === 'ar';
  const firstLangParity = (primaryStartIsAr ? 0 : 1) + (safePage - 1);

  const pickLangForSlot = (slotIdx: number): 'ar' | 'en' => {
    if (languageMode === 'ar') return 'ar';
    if (languageMode === 'en') return 'en';
    return (firstLangParity + slotIdx) % 2 === 0 ? 'ar' : 'en';
  };

  const maxAttempts = Math.max(safeMaxQueries * 4, topicSeeds.length * 4);
  for (let attempt = 0; attempt < maxAttempts && queries.length < safeMaxQueries; attempt++) {
    const slotIdx = queries.length;
    const slotLang = pickLangForSlot(slotIdx);
    const topicIdx =
      ((safePage - 1) * Math.min(safeMaxQueries, topicSeeds.length) + dailyTopicShift + attempt) %
      topicSeeds.length;
    const seed = topicSeeds[topicIdx]!;

    const pool =
      slotLang === 'ar'
        ? buildHybridArabicShortQueries(seed, {
            specialization,
            difficulty,
            maxDurationSeconds,
          })
        : buildEnglishShortQueries(seed, {
            specialization,
            difficulty,
            maxDurationSeconds,
          });
    if (pool.length === 0) continue;

    const baseTemplateIdx =
      (Math.floor(attempt / Math.max(1, topicSeeds.length)) +
        (safePage - 1) +
        dailyTemplateShift +
        slotIdx) %
      pool.length;

    for (let tOffset = 0; tOffset < pool.length; tOffset++) {
      const candidateQuery = pool[(baseTemplateIdx + tOffset) % pool.length]!;
      if (queryContainsExcludedTopic(candidateQuery, excludedLower)) continue;
      const dedupKey = `${slotLang}:${candidateQuery.toLowerCase()}`;
      if (seenKeys.has(dedupKey)) continue;
      seenKeys.add(dedupKey);
      queries.push({
        query: candidateQuery,
        language: slotLang,
        conceptTarget: seed,
      });
      break;
    }
  }

  return queries;
}

const BEGINNER_DIFFICULTY_PATTERN =
  /\b(beginner|beginners|basics?|fundamentals?|intro(?:duction)?|101|for dummies|explained simply|what is|starter|crash course|from scratch|easy|simple guide)\b|مبتدئ|للمبتدئين|أساسيات|اساسيات|مقدمة|مبسط|ببساطة|ما\s+هو|ما\s+هي|من\s+الصفر|بداية|تمهيد/i;

const INTERMEDIATE_DIFFICULTY_PATTERN =
  /\b(intermediate|practical|real[- ]world|patterns?|best practices|workflow|hands[- ]on|how it works|in practice|implementation|use cases?)\b|متوسط|عملي|تطبيق\s+عملي|أفضل\s+الممارسات|كيف\s+يعمل|مثال\s+عملي|بالتفصيل|خطوة\s+بخطوة/i;

const ADVANCED_DIFFICULTY_PATTERN =
  /\b(advanced|deep dive|internals?|architecture|optimization|scaling|distributed|low[- ]level|production|under the hood|expert|performance tuning|concurrency|algorithms? analysis)\b|متقدم|للمتقدمين|عميق|متعمق|معمارية|هندسة\s+متقدمة|تحسين\s+الأداء|توسع|تحت\s+الغطاء|احترافي|احتراف/i;

/**
 * Computes a bounded score boost/adjustment for candidates matching the user's selected difficulty level.
 */
export function evaluateDifficultyMatchBonus(
  video: Pick<CanonicalVideo, 'title' | 'description' | 'tags'>,
  preferredDifficulty: DifficultyLevel | 'ANY',
): number {
  if (!preferredDifficulty || preferredDifficulty === 'ANY') return 0;

  const text = `${video.title} ${video.description} ${Array.isArray(video.tags) ? video.tags.join(' ') : ''}`;
  const isBeginner = BEGINNER_DIFFICULTY_PATTERN.test(text);
  const isIntermediate = INTERMEDIATE_DIFFICULTY_PATTERN.test(text);
  const isAdvanced = ADVANCED_DIFFICULTY_PATTERN.test(text);

  if (preferredDifficulty === 'BEGINNER') {
    if (isBeginner && !isAdvanced) return 10;
    if (isBeginner && isAdvanced) return 4;
    if (isAdvanced && !isBeginner) return -6;
    return 0;
  }

  if (preferredDifficulty === 'ADVANCED') {
    if (isAdvanced && !isBeginner) return 10;
    if (isAdvanced && isBeginner) return 4;
    if (isBeginner && !isAdvanced) return -6;
    return 0;
  }

  // INTERMEDIATE
  if (isIntermediate) return 9;
  if (isBeginner && isAdvanced) return 4;
  return 0;
}

function clamp100(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Number(Math.max(0, Math.min(100, v)).toFixed(2));
}

function evaluateSpecializationScore(video: CanonicalVideo, specialization: string): number {
  const spec = specialization.trim().toLowerCase();
  if (!spec) return 50; // Neutral baseline when specialization is unset
  const text = `${video.title} ${video.description} ${Array.isArray(video.tags) ? video.tags.join(' ') : ''}`.toLowerCase();
  if (text.includes(spec)) return 98;

  const bilingual = resolveBilingualTerm(specialization);
  const bilingualForms = [bilingual.en, bilingual.ar, bilingual.arColloquial]
    .filter((v): v is string => Boolean(v))
    .map((v) => v.toLowerCase());
  if (bilingualForms.some((form) => form.length >= 2 && text.includes(form))) {
    return 95;
  }

  const specNodes = new Set(resolveTopicNodeIds(spec));
  const videoNodes = resolveTopicNodeIds(text);
  if (videoNodes.some((n) => specNodes.has(n))) return 85;

  const specTokens = tokenizeText(spec);
  const videoTokens = new Set(tokenizeText(text));
  if (specTokens.length > 0) {
    const ratio = specTokens.filter((t) => videoTokens.has(t)).length / specTokens.length;
    if (ratio > 0) return clamp100(45 + ratio * 45);
  }
  return 25;
}

function matchesIdSet(video: CanonicalVideo, idSet?: ReadonlySet<string>): boolean {
  if (!idSet || idSet.size === 0) return false;
  return idSet.has(video.externalVideoId) || idSet.has(video.id);
}

/**
 * Returns true if a previously seen video is eligible for rare reappearance:
 * it must be liked, saved, or from a followed creator — and NOT already loaded
 * in the active session or marked Not Interested.
 */
export function isRareReappearanceEligible(
  video: CanonicalVideo,
  context: {
    seenVideoIds?: ReadonlySet<string>;
    existingVideoIds?: ReadonlySet<string>;
    notInterestedVideoIds?: ReadonlySet<string>;
    likedVideoIds?: ReadonlySet<string>;
    savedVideoIds?: ReadonlySet<string>;
    followedChannelsNormalized?: ReadonlySet<string>;
    languageMode?: LanguagePreferenceMode;
  },
): boolean {
  if (!resolveVideoIsVertical(video)) return false;
  if (context.languageMode && !passesInterestLanguageGate(video, context.languageMode)) {
    return false;
  }
  if (!matchesIdSet(video, context.seenVideoIds)) return false;
  if (matchesIdSet(video, context.existingVideoIds)) return false;
  if (matchesIdSet(video, context.notInterestedVideoIds)) return false;

  if (matchesIdSet(video, context.likedVideoIds)) return true;
  if (matchesIdSet(video, context.savedVideoIds)) return true;
  const channelNorm = video.channelTitle.trim().toLowerCase();
  if (channelNorm && context.followedChannelsNormalized?.has(channelNorm)) return true;
  return false;
}

/**
 * Determines whether a single rare-reappearance slot is permitted within the current batch.
 * Mathematically bounds reappearances to at most 1 in `interval` (default 18, within 1 in 15–20)
 * videos, never allows more than 1 per batch, and never places a repeat at index 0 of page 1.
 */
export function resolveRareReappearanceSlot(input: {
  seed: string;
  batchSize: number;
  page: number;
  seenHistoryOffset: number;
  interval?: number;
}): number | null {
  const safeBatch = Math.max(0, Math.floor(input.batchSize));
  if (safeBatch === 0) return null;
  const interval = Math.max(15, Math.min(20, Math.floor(input.interval ?? RARE_REAPPEARANCE_INTERVAL)));
  const offset = Math.max(0, Math.floor(input.seenHistoryOffset));
  const targetMod = Math.floor(computeDeterministicHashUnit(`${input.seed}:rare-mod`) * interval);

  for (let slot = 0; slot < safeBatch; slot++) {
    // Fresh session entry (page 1, slot 0) must always be a brand-new unseen video
    if (input.page <= 1 && slot === 0) continue;
    const globalPos = offset + slot;
    if (globalPos > 0 && globalPos % interval === targetMod) {
      return slot;
    }
  }
  return null;
}

export interface ScoreInterestFeedInput {
  candidates: Array<{ video: CanonicalVideo; topicHint?: string }>;
  preferences: UserPreferenceProfile;
  feedbackHistory?: UserVideoFeedbackRecord[];
  interactions?: StoredVideoInteraction[];
  behavioralProfile?: BehavioralProfile | null;
  /** Videos already present in the current in-memory session feed (strictly excluded). */
  existingVideoIds?: Set<string>;
  /** Cross-session seen video IDs (excluded on re-entry except via rare reappearance rule). */
  seenVideoIds?: Set<string>;
  /** Liked video IDs eligible for rare reappearance. */
  likedVideoIds?: Set<string>;
  /** Saved video IDs eligible for rare reappearance. */
  savedVideoIds?: Set<string>;
  /** Followed creator channel titles eligible for rare reappearance. */
  followedChannels?: string[];
  /** Daily date seed (e.g. `YYYY-MM-DD:userId`) for daily Home & Reels rotation. */
  dailySeed?: string;
  surface?: 'reels' | 'home';
  page?: number;
  /** Running count of seen/delivered videos for exact rare-reappearance spacing. */
  seenHistoryOffset?: number;
  /** Prioritize recent uploads strongly (defaults to true for Interest Mode). */
  preferRecent?: boolean;
  rareReappearanceInterval?: number;
  weights?: InterestScoringWeights;
  nowMs?: number;
  limit?: number;
}

/**
 * Validates, filters cross-session seen history (with rare liked/saved/followed reappearance),
 * applies recency-prioritized 0-100 scoring + daily rotation, and diversifies candidates.
 */
export function scoreAndRankInterestCandidates(input: ScoreInterestFeedInput): ScoredCandidate[] {
  const weights = input.weights ?? DEFAULT_INTEREST_SCORING_WEIGHTS;
  const weightCheck = validateInterestScoringWeights(weights);
  if (!weightCheck.valid) {
    throw new Error(weightCheck.error);
  }

  const maxDuration = Math.min(
    STRICT_MAX_VIDEO_DURATION_SECONDS,
    Math.max(15, Math.floor(input.preferences.contentPreferences.maxDurationSeconds)),
  );
  const languageMode = resolveLanguagePreferenceMode(
    input.preferences.contentPreferences.preferredLanguages,
  );
  const preferredDifficulty = input.preferences.contentPreferences.preferredDifficulty ?? 'ANY';
  const preferRecent = input.preferRecent !== false;
  const page = Math.max(1, Math.floor(input.page ?? 1));
  const followedChannelsNormalized = new Set(
    (input.followedChannels ?? []).map((ch) => ch.trim().toLowerCase()).filter(Boolean),
  );

  // Build combined seen set from explicit cross-session history + watched videos when excludeWatched is set
  const effectiveSeenIds = new Set<string>(input.seenVideoIds ?? []);
  if (input.preferences.recommendationSettings.excludeWatchedVideos && input.behavioralProfile) {
    for (const id of input.behavioralProfile.watchedVideoIds) {
      effectiveSeenIds.add(id);
    }
  }

  // First validate structural gates (strict vertical-only Shorts, duration bounds, multi-signal
  // language gate, embeddable, not-interested, excluded topics, current-session dedup) without
  // dropping rare-reappearance-eligible seen videos yet.
  const validated = validateCandidateBatch(input.candidates, {
    maxDurationSeconds: maxDuration,
    minDurationSeconds: 10,
    requireVertical: true,
    languageMode,
    excludeWatched: false,
    watchedVideoIds: undefined,
    notInterestedVideoIds: input.behavioralProfile?.notInterestedVideoIds,
    excludedTopics: input.preferences.excludedTopics,
    existingVideoIds: input.existingVideoIds,
  });

  const unseenEntries: Array<{ video: CanonicalVideo; topicHint?: string }> = [];
  const rareEntries: Array<{ video: CanonicalVideo; topicHint?: string }> = [];

  for (const entry of validated.valid) {
    if (matchesIdSet(entry.video, effectiveSeenIds)) {
      if (
        isRareReappearanceEligible(entry.video, {
          seenVideoIds: effectiveSeenIds,
          existingVideoIds: input.existingVideoIds,
          notInterestedVideoIds: input.behavioralProfile?.notInterestedVideoIds,
          likedVideoIds: input.likedVideoIds,
          savedVideoIds: input.savedVideoIds,
          followedChannelsNormalized,
          languageMode,
        })
      ) {
        rareEntries.push(entry);
      }
      // Ordinary seen videos (not liked/saved/followed) are excluded from fresh feeds
      continue;
    }
    unseenEntries.push(entry);
  }

  const scoreEntries = (
    entries: Array<{ video: CanonicalVideo; topicHint?: string }>,
  ): ScoredCandidate[] => {
    const scoredList: ScoredCandidate[] = [];
    for (const entry of entries) {
      const { video } = entry;
      const specScore = evaluateSpecializationScore(video, input.preferences.academicSpecialization);
      const interestEval = evaluateUserInterestMatch({
        video,
        preferences: input.preferences,
        feedbackHistory: input.feedbackHistory,
        interactions: input.interactions,
      });
      const eduQuality = evaluateEducationalQuality(video);
      const freshness = preferRecent
        ? evaluateRecencyPriorityScore(video.publishedAt, input.nowMs)
        : evaluateFreshnessScore(video.publishedAt, input.nowMs);

      let behavioralAffinity = 55;
      if (input.behavioralProfile) {
        const adj = computeBehavioralAdjustment(video, input.behavioralProfile);
        if (adj.excluded) continue;
        behavioralAffinity = clamp100(55 + adj.delta * 3.5);
      }

      // Small creator-follow boost when user explicitly follows this channel
      const isFollowedChannel = followedChannelsNormalized.has(
        video.channelTitle.trim().toLowerCase(),
      );
      if (isFollowedChannel) {
        behavioralAffinity = clamp100(behavioralAffinity + 10);
      }

      const baseScore =
        specScore * weights.specializationMatch +
        interestEval.score * weights.interestMatch +
        behavioralAffinity * weights.behavioralAffinity +
        eduQuality * weights.educationalQuality +
        freshness * weights.freshnessDiversity;

      // Boost candidates matching the user's selected difficulty level
      const difficultyBonus = evaluateDifficultyMatchBonus(video, preferredDifficulty);

      // Deterministic daily rotation jitter (±6.5 points) so daily Home & Reels feeds rotate
      // freshly each day while keeping relevant & recent videos firmly on top
      const dailyDelta = input.dailySeed
        ? (computeDeterministicHashUnit(`${input.dailySeed}:${video.externalVideoId}`) - 0.5) * 13
        : 0;
      const finalScore = clamp100(baseScore + difficultyBonus + dailyDelta);

      const matchedTopic =
        interestEval.matchedInterest ||
        entry.topicHint ||
        input.preferences.selectedInterests[0] ||
        input.preferences.academicSpecialization ||
        'Learning';

      const breakdown: ScoreBreakdown = {
        semanticSimilarity: specScore,
        topicMatch: interestEval.score,
        conceptMatch: interestEval.score,
        userInterestMatch: interestEval.score,
        educationalQuality: eduQuality,
        freshnessDiversity: freshness,
      };

      const { reasons, reasonsAr } = buildExplainableReasons({
        breakdown,
        matchType: 'INTEREST',
        matchedTopic,
        matchedConcept: matchedTopic,
        matchedInterest: interestEval.matchedInterest || entry.topicHint || null,
        sourceMode: 'INTEREST_MODE',
      });

      const isFallbackLanguage =
        languageMode === 'both'
          ? false
          : languageMode === 'ar'
            ? !detectArabicVideoSignals(video).isArabic
            : isPredominantlyArabicVideo(video);

      scoredList.push({
        video: {
          ...video,
          isVertical: true,
        },
        score: finalScore,
        finalRankingScore: finalScore,
        diversityPenalty: 0,
        breakdown,
        matchedTopic,
        matchedConcept: matchedTopic,
        matchType: 'INTEREST',
        semanticSource: 'metadata_fallback',
        confidence: 0.78,
        reasons,
        reasonsAr,
        sourceMode: 'INTEREST_MODE',
        isFallbackLanguage,
      });
    }
    return scoredList;
  };

  const scoredUnseen = scoreEntries(unseenEntries);
  const rankedUnseen = rankWithContextualDiversity(scoredUnseen, {
    minRelevanceScore: 30,
    diversityPenaltyWeight: resolveDiversityWeight(
      input.preferences.recommendationSettings.diversityLevel,
    ),
    excludeWatched: false,
    behavioralProfile: input.behavioralProfile,
    limit: input.limit,
  });

  // Apply the rare reappearance rule (at most 1 in 15–20 videos, strictly liked/saved/followed)
  if (rareEntries.length > 0) {
    const batchSize = input.limit ?? Math.max(1, rankedUnseen.length);
    const seed = `${input.dailySeed ?? 'default'}:${input.preferences.userId}:${input.surface ?? 'reels'}`;
    const rareSlot = resolveRareReappearanceSlot({
      seed,
      batchSize,
      page,
      seenHistoryOffset: input.seenHistoryOffset ?? effectiveSeenIds.size,
      interval: input.rareReappearanceInterval,
    });

    if (rareSlot !== null) {
      const scoredRare = scoreEntries(rareEntries).sort(
        (a, b) => b.finalRankingScore - a.finalRankingScore,
      );
      const chosenRare = scoredRare[0];
      if (chosenRare) {
        const result = [...rankedUnseen];
        const insertAt = Math.min(rareSlot, result.length);
        result.splice(insertAt, 0, chosenRare);
        return typeof input.limit === 'number' ? result.slice(0, input.limit) : result;
      }
    }
  }

  return rankedUnseen;
}
