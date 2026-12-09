import type { TargetLanguage } from '../../../src/shared/sequential-curation.ts';

// ============================================================================
// Multi-Tier YouTube Escalation Query Strategies (Server-Only)
// Generates up to 4 distinct, deduplicated search strategies so Zero-Cost
// YouTube persists across progressive query relaxations before ever falling
// back to secondary providers.
// ============================================================================

export interface YouTubeEscalationQueryInput {
  query: string;
  queries?: string[];
  subConceptTitle?: string;
  searchableConceptEn?: string;
  technicalTerms?: string[];
  requiredContextAnchors?: string[];
  userTargetLanguage: TargetLanguage;
  preferShorts?: boolean;
  /** When true (INTEREST_MODE), EVERY escalation tier forces preferShorts: true and rotates Shorts-focused queries without ever falling back to horizontal searches. */
  strictShortsOnly?: boolean;
  retryPass?: number;
}

export interface YouTubeEscalationTier {
  tier: 1 | 2 | 3 | 4;
  label:
    | 'exact_shorts'
    | 'broadened_explainer'
    | 'compact_technical_core'
    | 'cross_lingual_bridge'
    | 'broad_concept_fallback'
    | 'deep_alternative';
  query: string;
  preferShorts: boolean;
}

const SHORTS_TAG_PATTERN = /#shorts?\b|#ريلز\b|\byoutube\s+shorts?\b|\bshorts\b/gi;
const FILLER_CUE_PATTERN =
  /\b(explained|explainer|tutorial|overview|summary|simply|quick|crash\s+course|for\s+beginners|in\s+\d+\s+seconds?|in\s+\d+\s+minutes?|walkthrough)\b|شرح\s+مبسط|شرح\s+سريع|شرح\s+بالعربي|شرح\s+قصير|بالعربي|بالعربية|باختصار|في\s+دقيقة|ملخص\s+سريع|درس\s+تعليمي|توضيح|شرح|объяснение|простыми\s+словами|на\s+русском|за\s+минуту|кратко|урок/gi;

function normalizeWhitespace(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

export function normalizeEscalationQueryKey(query: string, preferShorts: boolean): string {
  const norm = query
    .normalize('NFC')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
  return `${preferShorts ? 'short' : 'any'}:${norm}`;
}

function stripShortsTags(value: string): string {
  return normalizeWhitespace(value.replace(SHORTS_TAG_PATTERN, ' '));
}

function ensureShortsQuery(
  value: string,
  variant: 'hashtag' | 'youtube_shorts' | 'shorts_suffix' = 'hashtag',
): string {
  const clean = normalizeWhitespace(value);
  if (!clean) return '';
  if (variant === 'hashtag') {
    if (/#shorts?\b/i.test(clean)) return clean;
    const base = stripShortsTags(clean);
    return base ? normalizeWhitespace(`${base} #shorts`) : '#shorts';
  }
  const base = stripShortsTags(clean);
  if (!base) return variant === 'youtube_shorts' ? 'youtube shorts' : 'shorts';
  return variant === 'youtube_shorts'
    ? normalizeWhitespace(`${base} youtube shorts`)
    : normalizeWhitespace(`${base} shorts`);
}

function stripFillerWords(value: string): string {
  return normalizeWhitespace(
    value
      .replace(SHORTS_TAG_PATTERN, ' ')
      .replace(FILLER_CUE_PATTERN, ' ')
      .replace(/[|•·—–:()[\]"'«»]+/g, ' '),
  );
}

function cleanUniqueTerms(items?: string[]): string[] {
  if (!Array.isArray(items)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of items) {
    const cleaned = normalizeWhitespace(stripShortsTags(String(raw ?? '')));
    if (cleaned.length < 2) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
  }
  return out;
}

function containsTermCaseInsensitive(haystack: string, needle: string): boolean {
  const h = haystack.toLowerCase();
  const n = needle.toLowerCase().trim();
  if (!n) return true;
  return h.includes(n);
}

function isLatinTechnicalPhrase(text: string): boolean {
  return /[A-Za-z]/.test(text) && !/[\u0600-\u06FF\u0400-\u04FF]/.test(text);
}

function extractLatinTokens(text: string): string[] {
  const matches = text.match(/[A-Za-z][A-Za-z0-9.+#/_-]{1,}/g) ?? [];
  const out: string[] = [];
  const seen = new Set<string>();
  const skip = new Set([
    'shorts',
    'short',
    'youtube',
    'explained',
    'tutorial',
    'overview',
    'video',
    'summary',
    'guide',
    'quick',
    'simply',
    'beginners',
    'in',
    'for',
    'the',
    'and',
    'with',
    'how',
    'what',
    'is',
    'are',
  ]);
  for (const token of matches) {
    const lower = token.toLowerCase();
    if (skip.has(lower) || seen.has(lower)) continue;
    seen.add(lower);
    out.push(token);
  }
  return out;
}

function truncateWords(phrase: string, maxWords: number): string {
  const words = normalizeWhitespace(phrase).split(' ').filter(Boolean);
  return words.slice(0, maxWords).join(' ');
}

function getExplainerCue(language: TargetLanguage): string {
  if (language === 'ar') return 'شرح';
  if (language === 'ru') return 'объяснение';
  return 'explained';
}

function getBridgeCue(language: TargetLanguage): string {
  if (language === 'ar') return 'شرح بالعربي';
  if (language === 'ru') return 'на русском';
  return 'tutorial';
}

function buildCompactTechnicalCore(input: {
  primaryQuery: string;
  subConceptTitle?: string;
  technicalTerms: string[];
  anchors: string[];
}): string {
  const parts: string[] = [];
  const pushIfNew = (candidate: string) => {
    const clean = normalizeWhitespace(candidate);
    if (!clean) return;
    if (parts.some((p) => containsTermCaseInsensitive(p, clean))) return;
    parts.push(clean);
  };

  const primaryAnchor = input.anchors[0];
  if (primaryAnchor) {
    pushIfNew(primaryAnchor);
  }

  // Prefer canonical technical terms (up to 2)
  const latinTerms = input.technicalTerms.filter(isLatinTechnicalPhrase);
  const preferredTerms = latinTerms.length > 0 ? latinTerms : input.technicalTerms;
  for (const term of preferredTerms) {
    if (parts.join(' ').split(/\s+/).length >= 4) break;
    pushIfNew(term);
  }

  if (parts.length > 0) {
    return truncateWords(parts.join(' '), 5);
  }

  // Fallback: extract Latin technical tokens or stripped core noun phrase (2-4 words)
  const fromQueryLatin = extractLatinTokens(`${input.subConceptTitle ?? ''} ${input.primaryQuery}`);
  if (fromQueryLatin.length >= 2) {
    return truncateWords(fromQueryLatin.slice(0, 4).join(' '), 4);
  }

  const stripped = stripFillerWords(input.subConceptTitle || input.primaryQuery);
  return truncateWords(stripped || stripShortsTags(input.primaryQuery), 4);
}

function buildEnglishTechnicalBridgeSubject(input: {
  primaryQuery: string;
  subConceptTitle?: string;
  searchableConceptEn?: string;
  technicalTerms: string[];
  anchors: string[];
}): string {
  const latinAnchors = input.anchors.filter(isLatinTechnicalPhrase);
  const latinTerms = input.technicalTerms.filter(isLatinTechnicalPhrase);
  const combined: string[] = [];

  const pushUnique = (item: string) => {
    const clean = normalizeWhitespace(item);
    if (!clean) return;
    if (combined.some((c) => containsTermCaseInsensitive(c, clean))) return;
    combined.push(clean);
  };

  if (latinAnchors[0]) pushUnique(latinAnchors[0]);
  if (input.searchableConceptEn && isLatinTechnicalPhrase(input.searchableConceptEn)) {
    pushUnique(stripFillerWords(input.searchableConceptEn));
  }
  for (const term of latinTerms.slice(0, 2)) {
    if (combined.join(' ').split(/\s+/).length >= 4) break;
    pushUnique(term);
  }

  if (combined.length > 0) {
    return truncateWords(combined.join(' '), 4);
  }

  const extractedLatin = extractLatinTokens(`${input.subConceptTitle ?? ''} ${input.primaryQuery}`);
  if (extractedLatin.length > 0) {
    return truncateWords(extractedLatin.slice(0, 4).join(' '), 4);
  }

  const core = stripFillerWords(input.subConceptTitle || input.primaryQuery);
  return truncateWords(core || stripShortsTags(input.primaryQuery), 4);
}

/**
 * Builds up to 4 distinct, deduplicated search strategy tiers for Zero-Cost YouTube:
 * - Tier 1: Exact / Shorts-Focused primary query in `userTargetLanguage` (`preferShorts: true`).
 * - Tier 2: Broadened Explainer (drops Shorts lock unless `strictShortsOnly` is true): `<subConceptTitle> <topContextAnchor> <cue>`.
 * - Tier 3: Compact Technical Core (2-4 keywords): canonical `technicalTerms` + primary anchor.
 * - Tier 4: Cross-Lingual Bridge (`ar`/`ru`) or Broad Concept Fallback (`en`).
 *
 * When `strictShortsOnly` is true (INTEREST_MODE), EVERY tier forces `preferShorts: true`
 * and rotates/broadens Shorts-focused queries (`#shorts`, `youtube shorts`, `shorts`) rather
 * than ever falling back to horizontal searches.
 *
 * When `retryPass >= 2` (quality-gate deep retry), prioritizes alternative/broadened
 * strategies and secondary queries so Pass 2 explores fresh YouTube candidates rather than
 * repeating Pass 1's Tier 1 query.
 */
export function buildYouTubeEscalationTiers(
  input: YouTubeEscalationQueryInput,
): YouTubeEscalationTier[] {
  const primaryQuery = normalizeWhitespace(input.query || input.queries?.[0] || '');
  if (!primaryQuery) return [];

  const strictShortsOnly = Boolean(input.strictShortsOnly);
  const secondaryQueries = cleanUniqueTerms(input.queries).filter(
    (q) => q.toLowerCase() !== stripShortsTags(primaryQuery).toLowerCase() &&
      q.toLowerCase() !== primaryQuery.toLowerCase(),
  );
  const subConceptTitle = normalizeWhitespace(stripShortsTags(input.subConceptTitle ?? ''));
  const technicalTerms = cleanUniqueTerms(input.technicalTerms);
  const anchors = cleanUniqueTerms(input.requiredContextAnchors);
  const topAnchor = anchors[0] ?? '';
  const lang = input.userTargetLanguage;
  const explainerCue = getExplainerCue(lang);
  const bridgeCue = getBridgeCue(lang);
  const isDeepPass = (input.retryPass ?? 1) >= 2;

  const coreConcept =
    subConceptTitle || stripFillerWords(primaryQuery) || stripShortsTags(primaryQuery);

  const ensureArabicHybridShorts = (
    phrase: string,
    style: 'what_is' | 'explain' | 'in_arabic' | 'in_minute',
    shortsVariant: 'hashtag' | 'youtube_shorts' | 'shorts_suffix' = 'hashtag',
  ): string => {
    const clean = stripShortsTags(phrase);
    if (!clean) return '';
    const hasArabic = /[\u0600-\u06FF]/.test(clean);
    let candidate = clean;
    if (!hasArabic) {
      if (style === 'what_is') {
        candidate = `ما هو ${clean}`;
      } else if (style === 'explain') {
        candidate = `شرح ${clean}`;
      } else if (style === 'in_minute') {
        candidate = `شرح ${clean} في دقيقة`;
      } else {
        candidate = `${clean} بالعربي`;
      }
    } else if (style === 'in_arabic' && !/بالعربي|بالعربية/.test(clean)) {
      candidate = `${clean} بالعربي`;
    } else if (style === 'in_minute' && !/دقيقة|ثانية/.test(clean)) {
      candidate = `${clean} في دقيقة`;
    }
    return ensureShortsQuery(candidate, shortsVariant);
  };

  // --- Construct canonical 4 strategies ---
  // Tier 1: Exact / Shorts-Focused
  const tier1Query = strictShortsOnly
    ? lang === 'ar'
      ? ensureArabicHybridShorts(primaryQuery, 'in_arabic', 'hashtag')
      : ensureShortsQuery(primaryQuery, 'hashtag')
    : primaryQuery;
  const tier1PreferShorts = strictShortsOnly ? true : (input.preferShorts ?? true);

  // Tier 2: Broadened Explainer — Drops Shorts Lock in Document Mode, keeps Shorts bias in strictShortsOnly
  const tier2Parts: string[] = [coreConcept];
  if (topAnchor && !containsTermCaseInsensitive(coreConcept, topAnchor)) {
    tier2Parts.push(topAnchor);
  }
  if (!containsTermCaseInsensitive(tier2Parts.join(' '), explainerCue)) {
    tier2Parts.push(explainerCue);
  }
  const tier2Base = normalizeWhitespace(tier2Parts.join(' '));
  const tier2Query = strictShortsOnly
    ? lang === 'ar'
      ? ensureArabicHybridShorts(tier2Base, 'explain', 'hashtag')
      : ensureShortsQuery(tier2Base, 'hashtag')
    : tier2Base;

  // Tier 3: Compact Technical Core (2-4 keywords)
  const tier3Base = buildCompactTechnicalCore({
    primaryQuery,
    subConceptTitle,
    technicalTerms,
    anchors,
  });
  const tier3Query = strictShortsOnly
    ? lang === 'ar'
      ? ensureArabicHybridShorts(tier3Base, 'in_arabic', 'hashtag')
      : ensureShortsQuery(tier3Base, 'youtube_shorts')
    : tier3Base;

  // Tier 4: Cross-Lingual Bridge (for ar/ru) or Broad Concept Fallback (for en)
  const bridgeSubject = buildEnglishTechnicalBridgeSubject({
    primaryQuery,
    subConceptTitle,
    searchableConceptEn: input.searchableConceptEn,
    technicalTerms,
    anchors,
  });
  let tier4Base: string;
  if (lang === 'ar' || lang === 'ru') {
    tier4Base = containsTermCaseInsensitive(bridgeSubject, bridgeCue)
      ? bridgeSubject
      : normalizeWhitespace(`${bridgeSubject} ${bridgeCue}`);
  } else {
    const fallbackBase =
      topAnchor && !containsTermCaseInsensitive(bridgeSubject, topAnchor)
        ? `${bridgeSubject} ${topAnchor}`
        : bridgeSubject;
    tier4Base = containsTermCaseInsensitive(fallbackBase, 'tutorial')
      ? normalizeWhitespace(`${fallbackBase} overview`)
      : normalizeWhitespace(`${fallbackBase} tutorial`);
  }
  const tier4Query = strictShortsOnly
    ? lang === 'ar'
      ? ensureArabicHybridShorts(tier4Base, 'in_arabic', 'youtube_shorts')
      : ensureShortsQuery(tier4Base, 'shorts_suffix')
    : tier4Base;

  // Build ordered candidate pool depending on pass & orientation strictness
  const rawCandidates: Array<{
    tier: 1 | 2 | 3 | 4;
    label: YouTubeEscalationTier['label'];
    query: string;
    preferShorts: boolean;
  }> = [];

  if (strictShortsOnly) {
    if (isDeepPass) {
      if (secondaryQueries[0]) {
        rawCandidates.push({
          tier: 1,
          label: 'deep_alternative',
          query:
            lang === 'ar'
              ? ensureArabicHybridShorts(secondaryQueries[0], 'what_is', 'hashtag')
              : ensureShortsQuery(secondaryQueries[0], 'hashtag'),
          preferShorts: true,
        });
      }
      rawCandidates.push(
        {
          tier: 2,
          label: 'broadened_explainer',
          query:
            lang === 'ar'
              ? ensureArabicHybridShorts(tier2Base, 'in_minute', 'hashtag')
              : ensureShortsQuery(tier2Base, 'youtube_shorts'),
          preferShorts: true,
        },
        {
          tier: 3,
          label: 'compact_technical_core',
          query:
            lang === 'ar'
              ? ensureArabicHybridShorts(tier3Base, 'what_is', 'hashtag')
              : ensureShortsQuery(tier3Base, 'hashtag'),
          preferShorts: true,
        },
        {
          tier: 4,
          label: lang === 'en' ? 'broad_concept_fallback' : 'cross_lingual_bridge',
          query:
            lang === 'ar'
              ? ensureArabicHybridShorts(tier4Base, 'in_arabic', 'youtube_shorts')
              : ensureShortsQuery(bridgeSubject, 'shorts_suffix'),
          preferShorts: true,
        },
      );
      if (secondaryQueries[1]) {
        rawCandidates.push({
          tier: 4,
          label: 'deep_alternative',
          query:
            lang === 'ar'
              ? ensureArabicHybridShorts(secondaryQueries[1], 'in_arabic', 'youtube_shorts')
              : ensureShortsQuery(secondaryQueries[1], 'youtube_shorts'),
          preferShorts: true,
        });
      }
    } else {
      rawCandidates.push(
        {
          tier: 1,
          label: 'exact_shorts',
          query: tier1Query,
          preferShorts: true,
        },
        {
          tier: 2,
          label: 'broadened_explainer',
          query: tier2Query,
          preferShorts: true,
        },
        {
          tier: 3,
          label: 'compact_technical_core',
          query: tier3Query,
          preferShorts: true,
        },
        {
          tier: 4,
          label: lang === 'en' ? 'broad_concept_fallback' : 'cross_lingual_bridge',
          query: tier4Query,
          preferShorts: true,
        },
      );

      if (secondaryQueries[0]) {
        rawCandidates.push({
          tier: 3,
          label: 'deep_alternative',
          query:
            lang === 'ar'
              ? ensureArabicHybridShorts(secondaryQueries[0], 'what_is', 'hashtag')
              : ensureShortsQuery(secondaryQueries[0], 'hashtag'),
          preferShorts: true,
        });
      }
      rawCandidates.push(
        {
          tier: 4,
          label: 'broad_concept_fallback',
          query:
            lang === 'ar'
              ? ensureArabicHybridShorts(coreConcept, 'what_is', 'hashtag')
              : ensureShortsQuery(coreConcept, 'youtube_shorts'),
          preferShorts: true,
        },
        {
          tier: 4,
          label: 'broad_concept_fallback',
          query:
            lang === 'ar'
              ? ensureArabicHybridShorts(bridgeSubject, 'in_minute', 'hashtag')
              : ensureShortsQuery(bridgeSubject, 'hashtag'),
          preferShorts: true,
        },
      );
    }
  } else if (isDeepPass) {
    // Deep quality-gate retry pass: skip Pass 1's Shorts-locked Tier 1 and explore
    // secondary context-anchored queries + broadened explainer + technical core + bridge/overview.
    if (secondaryQueries[0]) {
      rawCandidates.push({
        tier: 1,
        label: 'deep_alternative',
        query: stripShortsTags(secondaryQueries[0]),
        preferShorts: false,
      });
    }
    rawCandidates.push(
      {
        tier: 2,
        label: 'broadened_explainer',
        query: tier2Query,
        preferShorts: false,
      },
      {
        tier: 3,
        label: 'compact_technical_core',
        query: tier3Query,
        preferShorts: false,
      },
      {
        tier: 4,
        label: lang === 'en' ? 'broad_concept_fallback' : 'cross_lingual_bridge',
        query: tier4Query,
        preferShorts: false,
      },
    );
    if (secondaryQueries[1]) {
      rawCandidates.push({
        tier: 4,
        label: 'deep_alternative',
        query: stripShortsTags(secondaryQueries[1]),
        preferShorts: false,
      });
    }
    // Deep conceptual fallback if earlier queries collided
    const deepOverviewCue = lang === 'ar' ? 'درس' : lang === 'ru' ? 'урок' : 'overview';
    rawCandidates.push({
      tier: 4,
      label: 'broad_concept_fallback',
      query: normalizeWhitespace(`${bridgeSubject} ${deepOverviewCue}`),
      preferShorts: false,
    });
  } else {
    rawCandidates.push(
      {
        tier: 1,
        label: 'exact_shorts',
        query: tier1Query,
        preferShorts: tier1PreferShorts,
      },
      {
        tier: 2,
        label: 'broadened_explainer',
        query: tier2Query,
        preferShorts: false,
      },
      {
        tier: 3,
        label: 'compact_technical_core',
        query: tier3Query,
        preferShorts: false,
      },
      {
        tier: 4,
        label: lang === 'en' ? 'broad_concept_fallback' : 'cross_lingual_bridge',
        query: tier4Query,
        preferShorts: false,
      },
    );

    // Extra distinct backup candidates if any of the 4 canonical tiers collided after normalization
    if (secondaryQueries[0]) {
      rawCandidates.push({
        tier: 3,
        label: 'deep_alternative',
        query: stripShortsTags(secondaryQueries[0]),
        preferShorts: false,
      });
    }
    const extraCue = lang === 'ar' ? 'ملخص' : lang === 'ru' ? 'кратко' : 'overview';
    rawCandidates.push({
      tier: 4,
      label: 'broad_concept_fallback',
      query: normalizeWhitespace(`${bridgeSubject} ${extraCue}`),
      preferShorts: false,
    });
  }

  // Deduplicate by normalized (query, preferShorts) while preserving tier order, cap at 4
  const seenKeys = new Set<string>();
  const result: YouTubeEscalationTier[] = [];

  for (const item of rawCandidates) {
    const cleanQ = normalizeWhitespace(item.query);
    if (cleanQ.length < 2) continue;
    const key = normalizeEscalationQueryKey(cleanQ, item.preferShorts);
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    result.push({
      tier: item.tier,
      label: item.label,
      query: cleanQ,
      preferShorts: item.preferShorts,
    });
    if (result.length >= 4) break;
  }

  return result;
}
