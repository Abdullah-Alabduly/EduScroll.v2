# EduScroll — Project Context & Architecture Audit

> **Audit Scope:** Read-only onboarding baseline after transfer from Google AI Studio.
> **Core Rule:** Preserve the downstream YouTube discovery, Hard Gates, 100-point scoring rubric, and sequential feed assembly contracts intact when replacing the AI provider.

---

## 1. Tech Stack & Entry Points

### Stack Overview
- **Runtime:** Node.js (`v24+`, ESM `"type": "module"`, built-in `node:sqlite` via `DatabaseSync`)
- **Backend:** Express `^4.21.2` modular monolith (`server.ts` + `server/modules/*`), `cookie-parser`, `dotenv`
- **Source Extraction:**
  - PDF: `multer` (`memoryStorage`, 10 MB cap) + `pdfjs-dist` (`legacy/build/pdf.mjs`, <= 50 pages)
  - Web URLs / Samples: SSRF-validated `fetch` + `linkedom` + `@mozilla/readability` (2 MB cap)
- **AI SDK (Current):** `@google/genai` (`^3.6.1`) — server-side only
- **Validation:** `zod` (`^4.6.7`)
- **Frontend:** React `^19.0.1`, Vite `^8.3.0`, Tailwind CSS v4 (`@tailwindcss/vite`), `motion`, `lucide-react`
- **Language & Tooling:** TypeScript `^7.0.2`, `tsx` (`^4.21.0`), `esbuild` (`^0.28.0`)

### Entry Points
| Layer | File | Role |
| :--- | :--- | :--- |
| **Server & Dev Middleware** | `server.ts` | Loads `dotenv/config`, mounts `/api/v1/*` Express routers, serves Vite SPA middleware in dev or static `dist/` in prod on `PORT` (default `3000`). |
| **Frontend HTML** | `index.html` | App shell HTML, theme bootstrap script, mounts `/src/main.tsx`. |
| **Frontend SPA Root** | `src/main.tsx` → `src/App.tsx` | React 19 root rendering `App` and view state machine. |
| **Database Store & CLI** | `server/store.ts`, `db/manage.ts`, `db/schema.sql` | `EduScrollStore` (`node:sqlite` WAL store) and CLI management (`init`, `inspect`, `reset`). |

### NPM Scripts (`package.json`)
- `npm run dev` — `tsx server.ts` (Express API + Vite middleware on port `3000`)
- `npm start` — `node server.ts` (serve built `dist/` when `NODE_ENV=production`)
- `npm run build` — `vite build` (outputs client bundle + copied `src/assets` into `dist/`)
- `npm run preview` — `vite preview`
- `npm run lint` — `tsc --noEmit`
- `npm test` — `tsx --test` across unit & Wave 1–3 pipeline integration tests (67 tests)
- `npm run db:init` / `db:inspect` / `db:reset` — `tsx db/manage.ts <cmd>`
- `npm run clean` — `rm -rf dist server.js`

### Folder Structure
```text
EduScroll/
├── server.ts                         # Express + Vite app entry point
├── index.html                        # SPA HTML shell
├── vite.config.ts                    # Vite 8 + React + Tailwind v4 config
├── tsconfig.json                     # Bundler TS config (@/* -> ./*)
├── package.json                      # Scripts & dependencies
├── .env.example                      # Environment variable template
├── db/
│   ├── schema.sql                    # 17-table SQLite DDL
│   ├── manage.ts                     # DB init / inspect / reset CLI
│   └── eduscroll.dev.sqlite          # Local SQLite database (auto-created)
├── server/
│   ├── store.ts                      # EduScrollStore (node:sqlite repository)
│   ├── store.test.ts
│   └── modules/
│       ├── shared.ts                 # Context, CSRF/Origin check, SSRF guard, structured logs
│       ├── identity.ts               # Auth routes, scrypt hashing, HMAC cookie tokens
│       ├── sources.ts                # PDF/URL/Sample ingestion & text extraction
│       ├── ai-analysis.ts            # GeminiAnalysisAdapter (@google/genai)
│       ├── sessions.ts               # Sequential pipeline orchestrator & session routes
│       ├── video-discovery.ts        # YouTubeDataApiAdapter (multi-key v3 search + hydration)
│       ├── recommendation-providers.ts # GeminiEmbeddingAdapter + YouTubeDiscoveryGateway
│       ├── recommendation-service.ts # Adaptive Document/Interest feed engine
│       ├── recommendation-router.ts  # /preferences, /feed/*, /recommendations/* routes
│       ├── feedback.ts               # Like/Dislike/Watch/Skip feedback routes
│       ├── library.ts                # Saved videos library routes
│       └── *.test.ts                 # Discovery & Wave 1/3 integration tests
└── src/
    ├── main.tsx                      # React DOM entry
    ├── App.tsx                       # Root client controller
    ├── index.css                     # Tailwind v4 styles & design tokens
    ├── assets/images/                # Static explore cards
    ├── components/                   # UI views (SourceComposer, StudySessionView, ReelsScroller, etc.)
    ├── lib/                          # Client API wrapper (api.ts), theme, activity, progress helpers
    └── shared/
        ├── contracts.ts              # Shared DTOs, Zod schemas, error catalog, legacy ranker
        ├── sequential-curation.ts    # Page segmentation, AI batch validator, Hard Gates, 100-pt rubric, feed assembler
        ├── i18n.ts                   # EN/AR translations
        └── recommendation/           # Adaptive feed types, state machine, scoring, diversity ranker
```

---

## 2. Environment Variables

All environment variables are loaded server-side via `import 'dotenv/config'` in `server.ts:1`. Zero env vars are referenced in `src/` client code.

| Variable | Required? | Default / Fallback | Exact Read Locations |
| :--- | :--- | :--- | :--- |
| `GEMINI_API_KEY` | Yes (for AI extraction & embeddings) | None (rejects placeholder `"MY_GEMINI_API_KEY"`) | `server.ts:49` (`/health/ready`), `server/modules/ai-analysis.ts:343` (`GeminiAnalysisAdapter.getClient`), `server/modules/recommendation-providers.ts:53` (`GeminiEmbeddingAdapter.getApiKey`), `server/modules/recommendation-router.ts:193` (`/recommendations/config`) |
| `GEMINI_MODEL` | Optional | `'gemini-4-hydrogen'` (fallback `'gemini-3.1-flash-lite'`) | `server/modules/ai-analysis.ts:72` (`resolveGeminiModel`), `server/modules/ai-analysis.ts:80` (`getCandidateAnalysisModels`) |
| `YOUTUBE_API_KEY` | Yes (for live YouTube video discovery) | Empty → degrades to `VIDEO_PROVIDER_NOT_CONFIGURED` | `server.ts:51`, `server/modules/video-discovery.ts:156` (`parseConfiguredYouTubeApiKeys`, injected at `:394`), `server/modules/recommendation-router.ts:195` |
| `YOUTUBE_API_KEY_2` | Optional | Secondary failover key (`YOUTUBE_2` slot) | `server/modules/video-discovery.ts:157` |
| `YOUTUBE_API_KEY_3` | Optional | Tertiary failover key (`YOUTUBE_3` slot) | `server/modules/video-discovery.ts:158` |
| `YOUTUBE_API_KEYS` | Optional | Comma-separated additional failover keys | `server/modules/video-discovery.ts:160` |
| `AUTH_SESSION_SECRET` | Prod: Yes / Dev: Optional | Deterministic SHA-256 dev secret if unset or `< 16` chars | `server/modules/identity.ts:21-22` |
| `APP_URL` | Optional | Request `Host` header (`.env.example`: `http://localhost:3000`) | `server/modules/shared.ts:105-107` (`csrfProtectionMiddleware` Origin check) |
| `SQLITE_DB_PATH` | Optional | `db/eduscroll.dev.sqlite` | `server/store.ts:326-327`, `db/manage.ts:7` |
| `PORT` | Optional | `3000` | `server.ts:152` |
| `NODE_ENV` | Optional | `'development'` | `server.ts:86,156`, `db/manage.ts:35` |
| `DISABLE_HMR` | Optional | Unset (HMR enabled in `vite.config.ts`) | `vite.config.ts:39,41` |
| `DATABASE_URL` | Unused in code | Defined only in `.env.example:29` | **Not read anywhere in TypeScript source** (planned PostgreSQL placeholder). |

---

## 3. Current AI Flow (Gemini)

### End-to-End Ingestion → Gemini Concept Extraction Flow

1. **Source Ingestion & Raw Text Extraction (`server/modules/sources.ts`)**
   - **PDF Upload (`POST /api/v1/sources/pdf`):** `multer.memoryStorage()` buffers up to 10 MB → `extractTextFromPdfBuffer(buffer, originalFilename)` (`sources.ts:61`) parses pages via `pdfjs-dist` (`<= 50` pages, `>= 150` non-whitespace chars, NFC normalization, `detectArabicGarble`, `detectTextLanguage`). Produces 1-based `pages: string[]` (where `pages[i]` is page `i + 1`), joined `text`, `pageDiagnostics`, `language`, and `contentHash`. Persists `study_sources` + `study_sessions` (`status: 'ANALYZING'`) and calls `enqueueSessionPipeline(session.id)`.
   - **URL / Sample (`POST /api/v1/sources/url`, `POST /api/v1/sources/sample`):** Persists `QUEUED` session → `executeSessionPipeline` (`server/modules/sessions.ts:245`) runs `extractTextFromPublicUrl(url)` (`sources.ts:203`) using SSRF-safe `fetch` + `linkedom` + `@mozilla/readability` and splits text via `segmentDocumentPages(normalized)`.

2. **Page Segmentation (`src/shared/sequential-curation.ts:400`)**
   - `executeSessionPipeline` (`server/modules/sessions.ts:286`) calls:
     ```ts
     segmentDocumentPages(freshSource.extractedText!, freshSource.pages): PageSegmentationResult
     ```
   - Preserves exact 1-based `pageNumber`s (`SegmentedPageInput = { pageNumber: number; text: string }`), filters blank/short pages (`< 25` chars) into `diagnostics`, splits non-PDF text into ~1,800-char pages on paragraph/sentence boundaries, and **caps output at `maxPages = 12`**.

3. **Sequential AI Concept & Query Extraction (`server/modules/ai-analysis.ts`)**
   - **Interface (`ai-analysis.ts:26-48`):**
     ```ts
     export interface AiAnalysisProvider {
       analyzeSource(input: {
         title: string;
         text: string;
         detectedLanguage: ContentLanguage;
       }): Promise<SourceAnalysis>;

       analyzePagesSequentially(input: {
         title: string;
         pages: Array<{ pageNumber: number; text: string }>;
         targetLanguages: TargetLanguage[]; // ('ar' | 'en')[]
         detectedLanguage: ContentLanguage; // 'en' | 'ar' | 'mixed'
         observability?: { jobId?: string; documentId?: string };
       }): Promise<SequentialAnalysisResult>; // alias of ConceptExtractionOutput

       scoreCandidateRelevance(input: {
         analysis: SourceAnalysis;
         candidates: CanonicalVideo[];
       }): Promise<Map<string, BatchedRelevanceItem>>;
     }
     ```
   - **Active Pipeline Call (`server/modules/sessions.ts:55, 302`):**
     `SessionPipelineDeps` only requires `aiProvider: Pick<AiAnalysisProvider, 'analyzePagesSequentially'>`.
   - **Inside `GeminiAnalysisAdapter.analyzePagesSequentially` (`ai-analysis.ts:507-837`):**
     - Filters non-empty pages and slices `.slice(0, 12)`.
     - Groups pages into batches (`BATCH_SIZE = safePages.length <= 6 ? safePages.length : 4`).
     - Formats each page as `[[PAGE N]]\n${p.text.slice(0, 2600)}\n[[/PAGE N]]` wrapped in prompt-injection nonce tags (`buildFencedSourcePrompt`).
     - Calls `@google/genai` `client.models.generateContent` (`responseMimeType: 'application/json'`, `responseSchema: SEQUENTIAL_PAGES_RESPONSE_SCHEMA`, `thinkingConfig`) with model failover (`gemini-4-hydrogen` → `gemini-3.1-flash-lite`), 30s timeout, and up to 3 attempts per model (including schema-repair prompt retry).
     - Validates each batch with `validateAndNormalizeSequentialBatch(rawText, batch, targetLangs)` (`src/shared/sequential-curation.ts:935`), normalizes queries via `normalizeSubTopicSearchQueries`, and runs cross-page `deduplicateSubTopicsContextAware`.
   - **Output Type (`ConceptExtractionOutput` in `src/shared/sequential-curation.ts:176-181`):**
     ```ts
     export interface ConceptExtractionOutput {
       summary: string;
       difficulty: 'BEGINNER' | 'INTERMEDIATE' | 'ADVANCED';
       pages: PageUnit[];
       pageDiagnostics: PageExtractionDiagnostic[];
     }
     ```
     where each `PageUnit` (`{ pageNumber, mainTopics, subTopics: SubTopicUnit[] }`) yields granular `SubTopicUnit`s:
     ```ts
     export interface SubTopicUnit {
       unitId: string;                        // e.g., "p1_u1"
       pageNumber: number;                    // 1-based
       orderIndex: number;                    // 1-based within page
       title: string;
       conceptSummary: string;
       keywordsPrimary: string[];
       keywordsEnglish: string[];
       searchQueries: Record<string, string[]>; // { ar?: string[], en?: string[] } (2-3 queries/lang)
     }
     ```

4. **Deterministic Legacy Derivation & Auxiliary AI Paths**
   - `deriveLegacySourceAnalysisFromPages` (`src/shared/sequential-curation.ts:1962`) deterministically converts `PageUnit[]` into `SourceAnalysis` (`src/shared/contracts.ts:53-65`) without another LLM call, populating `session.analysis` and `DocumentProfile`.
   - **Unused / Secondary Methods on `GeminiAnalysisAdapter`:** `analyzeSource()` (`ai-analysis.ts:369`, uses `chunkAndBoundText` 12k char cap) and `scoreCandidateRelevance()` (`ai-analysis.ts:843`) are implemented on `GeminiAnalysisAdapter` and tested in `store.test.ts`, but are **not invoked** by `executeSessionPipeline` or infinite scroll.
   - **Embeddings (`server/modules/recommendation-providers.ts:49`):** `GeminiEmbeddingAdapter` (`embeddingProvider`) calls `ai.models.embedContent` (`gemini-embedding-2`) for `ensureDocumentProfile` and `resolveVideoEmbeddings` in `server/modules/recommendation-service.ts`. When unconfigured or returning `null`, adaptive scoring transparently falls back to lexical/metadata scoring.

---

## 4. Protected Core (3-Way YouTube Pipeline) — `DO NOT BREAK`

The downstream YouTube retrieval, validation, scoring, and feed assembly layer operates across **three discovery pathways** (1: Sequential Sub-Topic Reels, 2: Session Infinite-Scroll Expansion, 3: Multi-Angle Adaptive/Interest Discovery) backed by a multi-key YouTube Data API v3 failover pool (`YOUTUBE_API_KEY`, `YOUTUBE_API_KEY_2`, `YOUTUBE_API_KEY_3`, `YOUTUBE_API_KEYS`).

### Protected Files (`DO NOT BREAK`)

#### 1. `server/modules/video-discovery.ts` — **[DO NOT BREAK]**
- **Role:** Live YouTube Data API v3 client (`search.list` + batched `videos.list` hydration), multi-key quota circuit breaker (`NORMAL` / `CONSERVATION` / `CACHE_ONLY` / `PROVIDER_UNCONFIGURED`), concurrency/spacing limiter, 24h SQLite discovery cache, Hard Gate re-verification, and early-stop query execution.
- **Must-Preserve Exports & Signatures:**
  - `videoDiscoveryProvider: YouTubeDataApiAdapter`
  - `parseConfiguredYouTubeApiKeys(env?): ConfiguredYouTubeKey[]`
  - `prioritizeSubTopicQueries(subTopic: SubTopicUnit, queries: string[]): string[]`
  - `buildExpansionQueries(analysis: SourceAnalysis, page: number, conceptFilter?: string): SearchQuerySpec[]`
  - **Pathway 1 (Sequential Sub-Topic Curation):**
    ```ts
    discoverForSubTopicLanguage(input: {
      subTopic: SubTopicUnit;
      language: TargetLanguage;
      maxDurationSeconds: number;
      topicHash?: string;
      maxQueries?: number;
      maxCandidates?: number;
      minRelevanceThreshold?: number;
      allowNetwork?: boolean;
      observability?: DiscoveryObservabilityContext;
    }): Promise<{
      providerConfigured: boolean;
      candidates: VideoCandidateForScoring[];
      fromCache: boolean;
      earlyStopped: boolean;
      retrievalStatus: RetrievalStatus;
      networkCallsMade: number;
      quotaMode: 'NORMAL' | 'CONSERVATION' | 'CACHE_ONLY' | 'PROVIDER_UNCONFIGURED';
      usedUnits: number;
      dailyLimit: number;
    }>
    ```
  - **Targeted Fallback Cache Invalidation:**
    ```ts
    invalidateSubTopicDurationCache(input: {
      subTopic: SubTopicUnit;
      topicHash?: string;
      languages: TargetLanguage[];
      maxDurationSeconds: number;
    }): number
    ```
  - **Pathway 2 (Session Infinite-Scroll / SourceAnalysis Discovery):**
    - `discoverMoreForAnalysis(input: { analysis: SourceAnalysis; existingExternalVideoIds: Set<string>; page: number; conceptFilter?: string }): Promise<DiscoveryMoreResult>`
    - `discoverForAnalysis(analysis: SourceAnalysis): Promise<DiscoveryResult>`
  - **Pathway 3 (Multi-Angle Adaptive & Interest Discovery):**
    - `discoverByQueries(specs: SearchQuerySpec[], options?): Promise<DiscoveryResult>`
  - **Quota Telemetry:** `getAggregateQuotaStatus(dateKey?)`

#### 2. `src/shared/sequential-curation.ts` — **[DO NOT BREAK]**
- **Role:** Pure domain models, search-query normalizers, cache key builders, 6 Mandatory Hard Gates, 100-Point Relevance Rubric (`45%` semantic / `25%` keyword / `15%` authority / `15%` pacing), and strict `(pageNumber ASC, orderIndex ASC)` feed assembly with Smart Concept Fallback Cards.
- **Must-Preserve Data Shapes & Functions:**
  - Types: `TargetLanguage`, `SequentialCurationConfig`, `SubTopicUnit`, `PageUnit`, `ConceptExtractionOutput`, `VideoCandidateForScoring`, `ScoredVideo`, `VideoReelFeedItem`, `ConceptFallbackCardItem`, `SequentialFeedItem`, `SequentialSessionPlan`, `PageExtractionDiagnostic`, `UnitRetrievalStatus`, `SubTopicResolutionState`.
  - Functions: `segmentDocumentPages`, `validateAndNormalizeSequentialBatch`, `normalizeSubTopicUnit`, `normalizeSubTopicSearchQueries`, `deduplicateSubTopicsContextAware`, `buildTargetedSubTopicQueries`, `computeNormalizedConceptKey`, `buildSubTopicCacheKey`, `buildQueryCacheKey`, `resolveTargetedFallbackCacheKeys`, `evaluateHardGates`, `calculateRelevanceScore`, `rankSubTopicCandidates`, `evaluateSubTopicCandidates`, `assembleSequentialFeed`, `deriveLegacySourceAnalysisFromPages`, `resolveSubTopicDisplayState`.

#### 3. `src/shared/contracts.ts` — **[DO NOT BREAK]**
- **Role:** Shared API DTOs, `CanonicalVideo`, `SearchQuerySpec`, `SourceAnalysis` (`SourceAnalysisSchema`), `CandidateVideoInput`, `FeedRecommendationDTO`, `StudySessionDetailDTO`, `ERROR_CATALOG`, and deterministic `rankCandidates` (`scoreDurationDEC004` + `computeFeedbackDeltaDEC005` + `computeLexicalRelevance`).

#### 4. `server/modules/sessions.ts` (Discovery Loop & Endpoints) — **[DO NOT BREAK DOWNSTREAM STAGES]**
- **Role:** Orchestrates `executeSessionPipeline` (`Stage 3 DISCOVERING` → `Stage 5/6 RANKING & COMPLETED`), progressive `sequentialPlan` updates, `syncRecommendationsFromPlan`, `POST /sessions/:sessionId/recommendations/load-more`, and `POST /sessions/:sessionId/units/:unitId/fallback-search` (`ADD_ENGLISH`, `EXPAND_DURATION_300`, `RETRY_SEARCH`, `RETRY_LANGUAGE`).
- **Seam:** Injects `aiProvider: Pick<AiAnalysisProvider, 'analyzePagesSequentially'>` via `SessionPipelineDeps` (`sessions.ts:53-71`). Only the `aiProvider` binding and error-code mapping (`sessions.ts:596-599`) touch AI analysis.

#### 5. `src/shared/recommendation/*`, `server/modules/recommendation-service.ts`, & `YouTubeDiscoveryGateway` in `server/modules/recommendation-providers.ts` — **[DO NOT BREAK]**
- **Role:** Consumes `SourceAnalysis` → `DocumentProfile` → `buildDocumentDiscoveryQueries` / `buildInterestDiscoveryQueries` → `YouTubeDiscoveryGateway.discoverByQueries` (`<= 120s` strict short videos) + adaptive state machine (`DOCUMENT_MODE` ↔ `FALLBACK_PREPARING` ↔ `INTEREST_MODE`).

#### 6. `server/store.ts` & `db/schema.sql` — **[DO NOT BREAK]**
- **Role:** SQLite persistence for `videos`, `discovery_query_cache`, `provider_quota_ledger` (`YOUTUBE`, `YOUTUBE_2`, `YOUTUBE_3` slots), `feed_recommendations`, `study_sessions.sequential_plan_json`, `document_profiles`, and `video_embeddings`.

---

## 5. Architectural Gaps & Risks

1. **Browser-Exposed Keys Check:**
   - **Status: Safe (No keys leaked to browser).** `src/` has zero references to `import.meta.env`, `process.env`, `GEMINI_API_KEY`, or `YOUTUBE_API_KEY`, and `vite.config.ts` does not inject any `define` secrets into the client bundle.
   - **Minor Metadata Leakage / Naming Coupling:** `GET /api/v1/health/ready` (`server.ts:47`) and `GET /api/v1/recommendations/config` (`recommendation-router.ts:191`) return `geminiConfigured: boolean` and `analysisModel` / `embeddingModel` strings directly tied to Gemini env vars. Also, avoid adding `VITE_*` prefixes to `.env` keys, as Vite auto-exposes `VITE_*` to client bundles.

2. **Missing Full-Document PDF Chunking & Silent Truncation:**
   - **Pages 13–50 Silently Dropped:** `extractTextFromPdfBuffer` (`sources.ts:35,106`) accepts PDFs up to **50 pages**, but `segmentDocumentPages` (`sequential-curation.ts:410,454`) defaults to `maxPages = 12` (marking pages 13–50 as `PAGE_LIMIT_TRUNCATED`), and `analyzePagesSequentially` (`ai-analysis.ts:519`) hard-caps `.slice(0, 12)`.
   - **Mid-Page Character Slicing (2,600 chars/page):** `analyzePagesSequentially` (`ai-analysis.ts:582`) truncates every page via `p.text.slice(0, 2600)` without sentence-aware chunking or sliding windows, dropping dense academic content at the bottom of long PDF pages.
   - **Unused Legacy Chunker:** `chunkAndBoundText` (`contracts.ts:407`, 12,000-char 40%/30%/30% sampler) is only used by `analyzeSource()`, which is never called by `executeSessionPipeline`.

3. **Direct SDK Coupling to `@google/genai`:**
   - `server/modules/ai-analysis.ts:1` directly imports `{ GoogleGenAI, ThinkingLevel, Type } from '@google/genai'`, defines JSON schemas using SDK-proprietary `Type.*` enums (`SEQUENTIAL_PAGES_RESPONSE_SCHEMA`, etc.) instead of portable JSON Schema / Zod JSON Schema, uses `ThinkingLevel` enums, and exports `aiAnalysisProvider = new GeminiAnalysisAdapter()` directly wired into `sessions.ts:30`.
   - `server/modules/recommendation-providers.ts:1` directly imports `{ GoogleGenAI } from '@google/genai'` inside `GeminiEmbeddingAdapter` (`gemini-embedding-2`).
   - `server/modules/sessions.ts:598` checks `err.message === 'GEMINI_API_KEY_MISSING'` in its pipeline catch handler.
   - `server/store.test.ts:3` directly imports `{ ThinkingLevel } from '@google/genai'`.

4. **Operational / Documentation Gaps:**
   - **In-Memory Pipeline Queue:** `enqueueSessionPipeline` (`sessions.ts:631`) uses `setImmediate` + an in-memory `Set` (`runningPipelines`); a server restart during `ANALYZING` or `DISCOVERING` orphans the in-flight job until manual `/retry`.
   - **Env File Mismatch in `README.md`:** `README.md:18` instructs setting `GEMINI_API_KEY` in `.env.local`, whereas `dotenv/config` in `server.ts:1` only loads `.env`.
   - **Unimplemented `DATABASE_URL`:** Present in `.env.example:29`, but `server/store.ts` exclusively uses local synchronous `node:sqlite`.
