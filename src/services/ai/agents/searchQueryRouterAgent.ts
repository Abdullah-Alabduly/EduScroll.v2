import { normalizeTextNFC, type ContentLanguage } from '../../../shared/contracts.ts';
import {
  buildTargetedSubTopicQueries,
  normalizeSubTopicSearchQueries,
  sanitizeConceptTitle,
} from '../../../shared/sequential-curation.ts';
import {
  AGENT_MODELS,
  ROUTER_MAX_CONCURRENCY,
  type AiGatewayClient,
  type ExtractedConcept,
  type PageUnit,
  type RoutedConceptQueries,
  type SearchQueryRouterInput,
  type SearchQueryRouterOutput,
  type SearchQuerySpec,
  type SubTopicUnit,
  type TargetLanguage,
} from '../types.ts';

// ============================================================================
// Agent 2 — Search Query Router (openai/gpt-oss-20b)
// ============================================================================

const ROUTER_MAX_OUTPUT_TOKENS = 600;
const MAX_KEYWORDS = 6;
const MAX_SUMMARY_CHARS = 420;

interface RawRouterResponse {
  keywordsPrimary: string[];
  keywordsEnglish: string[];
  searchQueries: Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Concurrency pool
// ---------------------------------------------------------------------------

/**
 * Runs `worker` over `items` with at most `concurrency` in-flight calls at any time.
 * Results are returned in input order. The first rejection stops dispatching new work and rejects.
 */
export async function runWithConcurrencyLimit<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const limit = Math.max(1, Math.min(items.length || 1, Math.floor(Number(concurrency)) || 1));
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  let failed = false;

  const runLane = async (): Promise<void> => {
    while (!failed) {
      const index = nextIndex++;
      if (index >= items.length) return;
      try {
        results[index] = await worker(items[index] as T, index);
      } catch (err) {
        failed = true;
        throw err;
      }
    }
  };

  await Promise.all(Array.from({ length: limit }, () => runLane()));
  return results;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function cleanKeywords(value: unknown, max: number = MAX_KEYWORDS): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    const kw = normalizeTextNFC(String(item ?? '')).replace(/\s+/g, ' ').trim().slice(0, 60);
    const key = kw.toLowerCase();
    if (kw.length < 2 || seen.has(key)) continue;
    seen.add(key);
    out.push(kw);
    if (out.length >= max) break;
  }
  return out;
}

function resolveTargetLanguages(targets: TargetLanguage[] | undefined): TargetLanguage[] {
  const langs = (targets ?? []).filter((l): l is TargetLanguage => l === 'ar' || l === 'en');
  return langs.length > 0 ? Array.from(new Set(langs)) : ['ar', 'en'];
}

function describeSourceLanguage(lang: ContentLanguage): string {
  if (lang === 'ar') return 'Arabic';
  if (lang === 'en') return 'English';
  return 'mixed Arabic/English';
}

const SYSTEM_PROMPT = `You are EduScroll's Search Query Router. For ONE study concept you produce YouTube search material optimized for SHORT educational videos (under ~3 minutes). Return STRICT JSON only (no markdown, no commentary).

Rules:
- "keywordsPrimary": 2-5 refined key terms in the document's SOURCE language.
- "keywordsEnglish": 2-5 key terms in standard academic English (keep technical terms in English).
- "searchQueries": an object with one key per requested target language ("ar" and/or "en"), each an array of 2-3 queries.
- Each query is 3-7 words, concrete, and includes a short-explainer modifier such as "explained simply", "in 100 seconds", "#shorts" (English) or "شرح قصير", "في دقيقة", "ببساطة" (Arabic).
- "en" queries must be English. "ar" queries must be Arabic and may embed the English technical term (e.g. "البحث الثنائي Binary Search شرح قصير").
- Never output generic queries; always name the specific concept.

Shape: {"keywordsPrimary":["..."],"keywordsEnglish":["..."],"searchQueries":{"en":["..."],"ar":["..."]}}`;

function buildConceptPrompt(
  input: SearchQueryRouterInput,
  concept: ExtractedConcept,
  langs: TargetLanguage[],
): string {
  return [
    `Document: ${normalizeTextNFC(input.documentTitle).slice(0, 160)}`,
    `Category: ${normalizeTextNFC(input.educationalCategory).slice(0, 60)}`,
    `Source language: ${describeSourceLanguage(input.detectedLanguage)}`,
    `Requested target languages: ${langs.join(', ')}`,
    '',
    `Concept title: ${concept.title}`,
    `Concept summary: ${concept.summary.slice(0, MAX_SUMMARY_CHARS)}`,
    `Key terms (source): ${concept.keyTerms.join(', ') || '(none)'}`,
    `Key terms (English): ${concept.keyTermsEnglish.join(', ') || '(none)'}`,
    '',
    'Return the JSON object now.',
  ].join('\n');
}

function validateRouterResponse(parsed: unknown): RawRouterResponse {
  if (!isRecord(parsed)) {
    throw new Error('Search query router response root must be a JSON object.');
  }
  if (!isRecord(parsed.searchQueries)) {
    throw new Error('Search query router response must contain a "searchQueries" object.');
  }
  return {
    keywordsPrimary: cleanKeywords(parsed.keywordsPrimary),
    keywordsEnglish: cleanKeywords(parsed.keywordsEnglish),
    searchQueries: parsed.searchQueries,
  };
}

function toLegacySpecs(unit: SubTopicUnit, langs: TargetLanguage[]): SearchQuerySpec[] {
  const specs: SearchQuerySpec[] = [];
  const seen = new Set<string>();
  for (const language of langs) {
    for (const query of unit.searchQueries[language] ?? []) {
      const key = `${language}:${query.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      specs.push({ query, language, conceptTarget: unit.title });
    }
  }
  return specs;
}

function buildUnit(
  concept: ExtractedConcept,
  raw: RawRouterResponse | null,
  langs: TargetLanguage[],
  documentTitle?: string,
): SubTopicUnit {
  const title = sanitizeConceptTitle(concept.title, 110) || concept.conceptId;
  const parentTopic = sanitizeConceptTitle(concept.mainTopic || documentTitle || '', 80);
  const conceptSummary =
    normalizeTextNFC(concept.summary).replace(/\s+/g, ' ').trim().slice(0, MAX_SUMMARY_CHARS) || title;

  const primary = cleanKeywords(raw?.keywordsPrimary);
  const english = cleanKeywords(raw?.keywordsEnglish);
  const keywordsPrimary =
    primary.length > 0 ? primary : cleanKeywords(concept.keyTerms).length > 0 ? cleanKeywords(concept.keyTerms) : [title];
  const keywordsEnglish =
    english.length > 0
      ? english
      : cleanKeywords(concept.keyTermsEnglish).length > 0
        ? cleanKeywords(concept.keyTermsEnglish)
        : [title];

  const searchQueries = normalizeSubTopicSearchQueries(
    { title, keywordsPrimary, keywordsEnglish },
    raw?.searchQueries,
    langs,
  );

  // Guarantee every requested language has at least one valid query enriched with parent topic context.
  const unit: SubTopicUnit = {
    unitId: concept.conceptId || `p${concept.pageNumber}_u${concept.orderIndex}`,
    pageNumber: concept.pageNumber,
    orderIndex: concept.orderIndex,
    title,
    conceptSummary,
    keywordsPrimary,
    keywordsEnglish,
    searchQueries,
  };
  for (const lang of langs) {
    if (!unit.searchQueries[lang] || unit.searchQueries[lang]!.length === 0) {
      unit.searchQueries[lang] = buildTargetedSubTopicQueries({ ...unit, searchQueries: {} }, lang, parentTopic);
    }
  }
  return unit;
}

function compareConcepts(a: ExtractedConcept, b: ExtractedConcept): number {
  return a.pageNumber !== b.pageNumber ? a.pageNumber - b.pageNumber : a.orderIndex - b.orderIndex;
}

function pickTopSearchQueries(
  routedUnits: RoutedConceptQueries[],
  input: SearchQueryRouterInput,
  langs: TargetLanguage[],
): SearchQuerySpec[] {
  const MAX_TOP = 4;
  const MIN_TOP = 2;
  const out: SearchQuerySpec[] = [];
  const seen = new Set<string>();
  const push = (spec: SearchQuerySpec | undefined): void => {
    if (!spec || out.length >= MAX_TOP) return;
    const key = `${spec.language}:${spec.query.toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(spec);
  };

  // Evenly sample up to 4 units across the document so top queries cover the whole source.
  const sampleCount = Math.min(MAX_TOP, routedUnits.length);
  const sampled: RoutedConceptQueries[] = [];
  for (let i = 0; i < sampleCount; i++) {
    const idx = sampleCount === 1 ? 0 : Math.round((i * (routedUnits.length - 1)) / (sampleCount - 1));
    const unit = routedUnits[idx];
    if (unit && !sampled.includes(unit)) sampled.push(unit);
  }

  for (let depth = 0; depth < 3 && out.length < MAX_TOP; depth++) {
    for (const routed of sampled) {
      for (const lang of langs) {
        push(routed.legacySearchQueries.filter((s) => s.language === lang)[depth]);
      }
    }
  }

  if (out.length < MIN_TOP) {
    // Deterministic document-title fallback.
    const title = normalizeTextNFC(input.documentTitle).replace(/\s+/g, ' ').trim().slice(0, 80) || 'study topic';
    const stub: SubTopicUnit = {
      unitId: 'doc',
      pageNumber: 1,
      orderIndex: 1,
      title,
      conceptSummary: title,
      keywordsPrimary: [title],
      keywordsEnglish: [title],
      searchQueries: {},
    };
    for (const lang of langs) {
      for (const query of buildTargetedSubTopicQueries(stub, lang)) {
        push({ query, language: lang, conceptTarget: title });
      }
    }
  }

  return out;
}

// ---------------------------------------------------------------------------
// Agent
// ---------------------------------------------------------------------------

export class SearchQueryRouterAgent {
  private readonly gateway: AiGatewayClient;

  constructor(gateway: AiGatewayClient) {
    this.gateway = gateway;
  }

  async route(input: SearchQueryRouterInput): Promise<SearchQueryRouterOutput> {
    const langs = resolveTargetLanguages(input.targetLanguages);
    const concurrency = Math.max(
      1,
      Math.min(ROUTER_MAX_CONCURRENCY, Math.floor(input.maxConcurrency ?? ROUTER_MAX_CONCURRENCY) || 1),
    );
    const concepts = [...input.concepts].sort(compareConcepts);

    const routedUnits = await runWithConcurrencyLimit(
      concepts,
      concurrency,
      async (concept): Promise<RoutedConceptQueries> => {
        let raw: RawRouterResponse | null = null;
        try {
          const response = await this.gateway.completeJson<RawRouterResponse>({
            agent: 'searchQueryRouter',
            stage: 'QUERY_GENERATION',
            primaryModel: AGENT_MODELS.searchQueryRouter,
            messages: [
              { role: 'system', content: SYSTEM_PROMPT },
              { role: 'user', content: buildConceptPrompt(input, concept, langs) },
            ],
            maxOutputTokens: ROUTER_MAX_OUTPUT_TOKENS,
            temperature: 0.3,
            validate: validateRouterResponse,
          });
          raw = response.data;
        } catch {
          // Deterministic fallback below: never drop a concept because routing failed.
          raw = null;
        }
        const subTopicUnit = buildUnit(concept, raw, langs, input.documentTitle);
        return {
          conceptId: concept.conceptId,
          subTopicUnit,
          legacySearchQueries: toLegacySpecs(subTopicUnit, langs),
        };
      },
    );

    const byPage = new Map<number, PageUnit>();
    for (const routed of routedUnits) {
      const unit = routed.subTopicUnit;
      let page = byPage.get(unit.pageNumber);
      if (!page) {
        page = { pageNumber: unit.pageNumber, mainTopics: [], subTopics: [] };
        byPage.set(unit.pageNumber, page);
      }
      page.subTopics.push(unit);
    }

    const conceptById = new Map(concepts.map((c) => [c.conceptId, c]));
    const pages = [...byPage.values()]
      .sort((a, b) => a.pageNumber - b.pageNumber)
      .map((page) => {
        page.subTopics.sort((a, b) => a.orderIndex - b.orderIndex);
        const topics: string[] = [];
        for (const sub of page.subTopics) {
          const topic = conceptById.get(sub.unitId)?.mainTopic || sub.title;
          if (!topics.some((t) => t.toLowerCase() === topic.toLowerCase()) && topics.length < 5) {
            topics.push(topic);
          }
        }
        return { ...page, mainTopics: topics };
      });

    return {
      routedUnits,
      pages,
      topSearchQueries: pickTopSearchQueries(routedUnits, input, langs),
    };
  }
}

export async function runSearchQueryRouterAgent(
  input: SearchQueryRouterInput,
  gateway: AiGatewayClient,
): Promise<SearchQueryRouterOutput> {
  return new SearchQueryRouterAgent(gateway).route(input);
}
