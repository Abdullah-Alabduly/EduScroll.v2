import { GoogleGenAI } from '@google/genai';
import type { CanonicalVideo, SearchQuerySpec } from '../../src/shared/contracts.ts';
import {
  type DocumentProfile,
  type LanguagePreferenceMode,
  STRICT_MAX_VIDEO_DURATION_SECONDS,
} from '../../src/shared/recommendation/index.ts';
import { logStructured, redactSensitiveText } from './shared.ts';
import {
  type DiscoveryResult,
  type InterestPreferenceCacheContext,
  videoDiscoveryProvider,
} from './video-discovery.ts';

// ============================================================================
// Phase J / Section 17 — Decoupled Recommendation Provider Abstractions
// - EmbeddingProvider (GeminiEmbeddingAdapter via gemini-embedding-2, never faking vectors)
// - VideoDiscoveryGateway (YouTubeDiscoveryGateway wrapping YouTube Data API v3)
// - Multi-angle Document Discovery Query Generator (Section 5)
// ============================================================================

export interface EmbeddingProvider {
  isConfigured(): boolean;
  getModelName(): string;
  embedText(text: string): Promise<number[] | null>;
  embedTexts(texts: string[]): Promise<Array<number[] | null>>;
}

export interface VideoDiscoveryGateway {
  discoverByQueries(
    specs: SearchQuerySpec[],
    options?: {
      maxDurationSeconds?: number;
      existingExternalVideoIds?: Set<string>;
      maxNetworkCalls?: number;
      preferredLanguage?: 'en' | 'ar';
      languageMode?: LanguagePreferenceMode;
      preferenceContext?: InterestPreferenceCacheContext;
      publishedAfter?: string;
      preferRecent?: boolean;
      preferShorts?: boolean;
      strictVerticalShorts?: boolean;
    },
  ): Promise<DiscoveryResult>;
}

const EMBEDDING_MODEL = 'gemini-embedding-2';
const QUOTA_COOLDOWN_MS = 15 * 60 * 1000;

function isQuotaError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err ?? '');
  return /429|RESOURCE_EXHAUSTED|quota|rate limit/i.test(message);
}

/**
 * Server-side semantic embedding adapter using @google/genai gemini-embedding-2.
 * Returns null cleanly when GEMINI_API_KEY is missing or quota-throttled so the scoring
 * engine transparently falls back to lower-confidence metadata matching (never faking vectors).
 */
export class GeminiEmbeddingAdapter implements EmbeddingProvider {
  private quotaBlockedUntil = 0;

  private getApiKey(): string | null {
    const key = process.env.GEMINI_API_KEY?.trim();
    if (!key || key === 'MY_GEMINI_API_KEY') return null;
    return key;
  }

  isConfigured(): boolean {
    return Boolean(this.getApiKey()) && Date.now() >= this.quotaBlockedUntil;
  }

  getModelName(): string {
    return EMBEDDING_MODEL;
  }

  async embedText(text: string): Promise<number[] | null> {
    const results = await this.embedTexts([text]);
    return results[0] ?? null;
  }

  async embedTexts(texts: string[]): Promise<Array<number[] | null>> {
    const cleaned = texts.map((t) => t.replace(/\s+/g, ' ').trim().slice(0, 2000));
    if (cleaned.length === 0) return [];

    const apiKey = this.getApiKey();
    if (!apiKey || Date.now() < this.quotaBlockedUntil) {
      return cleaned.map(() => null);
    }

    const EMBEDDING_TIMEOUT_MS = 10_000;
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
      });

      const response = await Promise.race([
        ai.models.embedContent({
          model: EMBEDDING_MODEL,
          contents: cleaned,
        }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('EMBEDDING_TIMEOUT')), EMBEDDING_TIMEOUT_MS);
        }),
      ]);

      const vectors = response.embeddings ?? [];
      return cleaned.map((_, idx) => {
        const values = vectors[idx]?.values;
        if (!Array.isArray(values) || values.length === 0) return null;
        return values.filter((n) => typeof n === 'number' && Number.isFinite(n));
      });
    } catch (err) {
      if (isQuotaError(err)) {
        this.quotaBlockedUntil = Date.now() + QUOTA_COOLDOWN_MS;
        logStructured('warn', 'embeddings.quota_cooldown', {
          model: EMBEDDING_MODEL,
          cooldownMinutes: 15,
        });
      } else {
        logStructured('warn', 'embeddings.call_failed', {
          model: EMBEDDING_MODEL,
          error: redactSensitiveText(err instanceof Error ? err.message : 'unknown', 180),
        });
      }
      return cleaned.map(() => null);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}

export class YouTubeDiscoveryGateway implements VideoDiscoveryGateway {
  discoverByQueries(
    specs: SearchQuerySpec[],
    options?: {
      maxDurationSeconds?: number;
      existingExternalVideoIds?: Set<string>;
      maxNetworkCalls?: number;
      preferredLanguage?: 'en' | 'ar';
      languageMode?: LanguagePreferenceMode;
      preferenceContext?: InterestPreferenceCacheContext;
      publishedAfter?: string;
      preferRecent?: boolean;
      preferShorts?: boolean;
      strictVerticalShorts?: boolean;
    },
  ): Promise<DiscoveryResult> {
    return videoDiscoveryProvider.discoverByQueries(specs, {
      ...options,
      maxDurationSeconds: Math.min(
        STRICT_MAX_VIDEO_DURATION_SECONDS,
        options?.maxDurationSeconds ?? STRICT_MAX_VIDEO_DURATION_SECONDS,
      ),
    });
  }
}

/**
 * Formats a concise semantic representation of a DocumentProfile for embedding generation.
 */
export function buildDocumentEmbeddingText(profile: DocumentProfile): string {
  return [
    `Primary topic: ${profile.primaryTopic}`,
    profile.topics.length > 0 ? `Topics: ${profile.topics.join(', ')}` : '',
    profile.subtopics.length > 0 ? `Subtopics: ${profile.subtopics.join(', ')}` : '',
    profile.concepts.length > 0 ? `Concepts: ${profile.concepts.join(', ')}` : '',
    profile.keywords.length > 0 ? `Keywords: ${profile.keywords.slice(0, 12).join(', ')}` : '',
  ]
    .filter(Boolean)
    .join('. ');
}

/**
 * Formats a concise semantic representation of a CanonicalVideo for embedding generation.
 */
export function buildVideoEmbeddingText(video: CanonicalVideo): string {
  return [video.title, video.description.slice(0, 450), `Channel: ${video.channelTitle}`]
    .filter(Boolean)
    .join('. ');
}

/**
 * Multi-Angle Document Video Discovery Query Builder (Section 5).
 * Generates focused short-video queries covering:
 *  1. Primary topic
 *  2. Subtopics
 *  3. Key concepts
 *  4. Beginner explanations
 *  5. Practical demonstrations
 *  6. Prerequisite topics
 */
export function buildDocumentDiscoveryQueries(
  profile: DocumentProfile,
  options: {
    page?: number;
    maxQueries?: number;
    conceptFilter?: string;
    preferredLanguages?: Array<'en' | 'ar'>;
  } = {},
): SearchQuerySpec[] {
  const safePage = Math.max(1, Math.floor(options.page ?? 1));
  const maxQueries = Math.min(6, Math.max(1, options.maxQueries ?? 4));
  const lang: 'en' | 'ar' =
    profile.language === 'ar'
      ? 'ar'
      : profile.language === 'en'
        ? 'en'
        : options.preferredLanguages?.[0] === 'ar'
          ? 'ar'
          : 'en';

  const angles: Array<{ query: string; conceptTarget: string }> = [];

  if (options.conceptFilter?.trim()) {
    const c = options.conceptFilter.trim();
    if (lang === 'ar') {
      angles.push(
        { query: `${c} ${profile.primaryTopic} شرح مبسط #shorts`, conceptTarget: c },
        { query: `${c} مثال عملي سريع #shorts`, conceptTarget: c },
        { query: `${c} للمبتدئين في دقيقة #shorts`, conceptTarget: c },
      );
    } else {
      angles.push(
        { query: `${c} ${profile.primaryTopic} explained #shorts`, conceptTarget: c },
        { query: `${c} practical example #shorts`, conceptTarget: c },
        { query: `${c} beginner explanation #shorts`, conceptTarget: c },
      );
    }
  } else {
    const primary = profile.primaryTopic;
    const subtopic = profile.subtopics[(safePage - 1) % Math.max(1, profile.subtopics.length)] ?? primary;
    const concept = profile.concepts[(safePage - 1) % Math.max(1, profile.concepts.length)] ?? primary;
    const concept2 =
      profile.concepts[safePage % Math.max(1, profile.concepts.length)] ?? concept;
    const prereq =
      profile.prerequisites.length > 0
        ? profile.prerequisites[(safePage - 1) % profile.prerequisites.length]
        : null;

    if (lang === 'ar') {
      angles.push(
        { query: `${primary} شرح مبسط #shorts`, conceptTarget: primary },
        { query: `${subtopic} شرح سريع #shorts`, conceptTarget: subtopic },
        { query: `${concept} مفهوم وتعريف #shorts`, conceptTarget: concept },
        { query: `${primary} للمبتدئين في دقيقة #shorts`, conceptTarget: primary },
        { query: `${concept2} تطبيق عملي ومثال #shorts`, conceptTarget: concept2 },
      );
      if (prereq) {
        angles.push({ query: `${prereq} أساسيات قبل ${primary} #shorts`, conceptTarget: prereq });
      }
    } else {
      angles.push(
        { query: `${primary} explained in 1 minute #shorts`, conceptTarget: primary },
        { query: `${subtopic} ${primary} #shorts`, conceptTarget: subtopic },
        { query: `${concept} concept explained #shorts`, conceptTarget: concept },
        { query: `${primary} beginner explanation #shorts`, conceptTarget: primary },
        { query: `${concept2} practical demonstration #shorts`, conceptTarget: concept2 },
      );
      if (prereq) {
        angles.push({ query: `${prereq} fundamentals explained #shorts`, conceptTarget: prereq });
      }
    }
  }

  const seen = new Set<string>();
  const rotated: SearchQuerySpec[] = [];
  const start = ((safePage - 1) * 2) % Math.max(1, angles.length);

  for (let i = 0; i < angles.length && rotated.length < maxQueries; i++) {
    const item = angles[(start + i) % angles.length];
    const clean = item.query.replace(/\s+/g, ' ').trim();
    const key = clean.toLowerCase();
    if (!clean || seen.has(key)) continue;
    seen.add(key);
    rotated.push({
      query: clean,
      language: lang,
      conceptTarget: item.conceptTarget,
    });
  }

  return rotated;
}

export const embeddingProvider: EmbeddingProvider = new GeminiEmbeddingAdapter();
export const discoveryGateway: VideoDiscoveryGateway = new YouTubeDiscoveryGateway();
