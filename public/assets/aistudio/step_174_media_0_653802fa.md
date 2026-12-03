# Deep Feature Upgrade: Page-by-Page Hierarchical Extraction (Main + Sub-Concepts), Domain/Stack Context Lock, User-Chosen Language Enforcement & Live-Streaming Reels Feed

Inspect the current project files first (PDF/text parser, existing AI analysis service, existing 3-Way YouTube Pipeline, and Reels Feed UI). Implement this upgrade cleanly inside this React/TypeScript web application.

## CRITICAL NON-BREAKING GUARDRAILS
1. **DO NOT BREAK THE EXISTING PIPELINE:** Keep the existing **3-Way YouTube Pipeline** (and any existing multi-provider fallback if present) working seamlessly. Only enhance the concepts, context-anchored queries, relevance verification, and progressive feed streaming fed into it.
2. **USE THE EXISTING AI SERVICE SAFELY:** Reuse the project's existing AI client/service (whether `@google/genai` Gemini or an existing free gateway) without breaking existing environment variables or adding server-only packages that fail in the browser.
3. **RATE-LIMIT & BROWSER SAFETY:** Keep every AI extraction call compact (strictly under 3,200 tokens per request), enforce JSON output with resilient JSON parsing + 1 automatic retry on malformed JSON, and cap background concurrency to **max 2–3 concurrent calls** so progressive discovery never triggers cascading `429` rate-limit errors.

---

## 1. Shared Data Contracts (TypeScript)
Create/update clean shared TypeScript interfaces for:

1. **`DocumentContextProfile` (Global Domain & Tech-Stack Lock):**
   - `sourceDocumentLanguage`: `'ar' | 'en' | 'ru'`
   - `userTargetLanguage`: `'ar' | 'en' | 'ru'` (explicitly chosen by the user in the UI)
   - `primaryDomain`: string (e.g., `"Software Engineering"`, `"Organic Chemistry"`, `"Calculus"`)
   - `techStackOrFramework`: string[] (e.g., `[".NET", "ASP.NET Core", "C#"]`)
   - `requiredContextAnchors`: string[] (mandatory terms keeping search and scoring locked to the PDF's exact ecosystem)
   - `forbiddenDriftTerms`: string[] (conflicting frameworks/languages to reject—e.g., for `.NET MVC`: `["PHP", "Laravel", "Django", "Python", "Spring Boot", "Java", "Ruby on Rails", "Express.js"]`)
   - `documentSummary`: concise global overview

2. **`PageCurriculum` & `SubConceptNode` (Full Page-by-Page Coverage):**
   - `pageNumber`: number
   - `mainConcept`: `{ title: string; summary: string }`
   - `subConcepts`: ordered array of `{ id: string; pageNumber: number; orderInPage: number; title: string; explanation: string; keyFactsFromPdf: string[]; isMainConcept: boolean }`
   - Every substantive concept AND sub-concept taught on every page MUST be represented so the resulting Reels playlist genuinely explains the entire PDF rather than just top-level headings.

3. **`ProgressiveFeedState` (Live Reactive Reels Store):**
   - `status`: `'idle' | 'extracting_context' | 'streaming' | 'completed' | 'cancelled' | 'error'`
   - `totalPages`, `processedPages`, `totalSubConcepts`, `discoveredVideosCount`
   - `feedItems`: ordered, deduplicated list of Reel items linked to `{ pageNumber, mainConceptTitle, subConceptTitle, matchScore }`
   - `AbortController` lifecycle support so uploading a new PDF immediately cancels any previous background discovery job.

---

## 2. Page-Aware Extraction, Global Context Lock (Pass 0) & Hierarchical Page Analysis (Pass 1)
1. **Page-Preserving Client-Side PDF Extraction:**
   - Extract text page by page into an ordered array of `{ pageNumber, text }` (preserving full UTF-8 encoding for Arabic, English, and Russian Cyrillic) instead of flattening the whole PDF into one string.
   - Skip empty, cover-only, or pure table-of-contents pages cleanly.
2. **Pass 0 — Global Document Context Lock:**
   - Analyze the first 2–3 pages plus short sampled headings across the PDF (under 3,000 tokens total) to build `DocumentContextProfile`—explicitly populating `requiredContextAnchors` and `forbiddenDriftTerms`.
3. **Pass 1 — Deep Page-by-Page Hierarchical Extraction:**
   - Process 1–2 pages per AI call (staying strictly under 3,200 tokens; if a single dense page exceeds 3,200 tokens, sub-chunk it while keeping its `pageNumber`).
   - For EVERY page, extract:
     - The page's **Main Concept**, AND
     - All distinct **Sub-Concepts** taught on that page in teaching order, each with `keyFactsFromPdf` (2–4 concrete facts, steps, code constructs, or rules actually taught on that page).
   - Write titles/summaries in `userTargetLanguage`, while keeping canonical technical identifiers (like `ASP.NET Core`, `MVC`, `Entity Framework`, `IActionResult`, `LINQ`) accurate.
   - Emit each completed `PageCurriculum` immediately via an async callback so video discovery starts on Page 1 without waiting for the rest of the PDF.

---

## 3. User-Chosen Language Enforcement & Context-Anchored Search + Verification
1. **Explicit Video Language Selector in UI:**
   - Add/ensure a clear selector allowing the user to pick their desired **Video & Learning Language** (`العربية / ar`, `English / en`, `Русский / ru`) before starting analysis, and propagate `userTargetLanguage` through the entire pipeline.
2. **Context-Anchored Search Queries:**
   - Generate targeted short-video search queries for each Main Concept AND each Sub-Concept in **`userTargetLanguage`**.
   - **Mandatory Anchor Rule:** Inject relevant `requiredContextAnchors` from `DocumentContextProfile` into every query (e.g., for a `.NET MVC` PDF, sub-concept "Routing", and `userTargetLanguage === 'ar'`, generate queries like `"شرح ASP.NET Core MVC Routing بالعربي"`—NEVER generic `"شرح Routing"` or `"MVC tutorial"`).
   - **Smart Technical Naming:** For `ar` and `ru` queries on programming/STEM subjects, keep universal framework/API terms in English (`.NET`, `C#`, `MVC`, `React`) combined with natural Arabic/Russian instructional phrasing so YouTube returns real instructor videos instead of unnatural literal translations.
   - Pass `relevanceLanguage = userTargetLanguage` into YouTube API requests.
3. **Strict Context-Drift, Language & PDF-Fidelity Gate (`>= 80%`):**
   - Pass `DocumentContextProfile`, the exact `SubConceptNode` (including `keyFactsFromPdf`), and candidate video metadata (title, description, channel, duration) into the relevance scorer.
   - Enforce **3 Hard Rejection Rules (automatic score = 0, never accepted):**
     1. **`CONTEXT_DRIFT`:** Video explains the concept in a conflicting language/framework/domain listed in `forbiddenDriftTerms` (e.g., PHP/Laravel/Django/Spring MVC when the PDF is `.NET MVC`) or lacks the required ecosystem context for framework-specific topics.
     2. **`WRONG_LANGUAGE`:** Video title/description/language indicators clearly do not match `userTargetLanguage` (allow bilingual tech titles where technical terms are English and instructional text is Arabic/Russian, but reject pure wrong-language videos).
     3. **`SUPERFICIAL_MISMATCH`:** Video only shares a keyword with the title and does not actually explain the specific sub-concept or `keyFactsFromPdf` from that page.
   - Enforce `MIN_MATCH_SCORE = 80` on all remaining candidates. Do NOT leak `< 80%` videos or premature fallback cards.

---

## 4. Progressive Background Queue & Live-Appending Reels Feed (Zero Navigation Friction)
1. **Background Streaming Discovery (`ProgressiveDiscoveryService`):**
   - Immediately after Pass 0 finishes and Page 1 emits its concepts/sub-concepts, enqueue them for Query Generation -> YouTube Discovery -> Strict Relevance Verification.
   - Continue analyzing Pages `2..N` and discovering their videos asynchronously in the background with controlled concurrency (`max 2–3`) until the full PDF is covered.
2. **Seamless Live Appending Inside the Active Reels Screen:**
   - Let the user enter and start watching/scrolling the **Reels feed** immediately as soon as the first valid video(s) are discovered—never force them to wait for the full PDF or go back to the analysis screen.
   - **CRITICAL SCROLL-STABILITY RULE:** Whenever newly discovered videos arrive from background pages, **append them strictly AFTER the user's current active Reel index (`currentIndex`)**. Never prepend, reorder, or mutate items at or before `currentIndex`, so active video playback never glitches and scroll position never jumps.
   - Deduplicate by `youtubeVideoId` before appending so the same video never appears twice across sub-concepts.
   - Keep newly appended unseen items ordered naturally by `pageNumber` -> `orderInPage` so the learner moves through the PDF logically.
   - Display a subtle, non-intrusive live progress pill inside the Reels view (localized in `ar`, `en`, `ru`, e.g. `"جاري اكتشاف دروس الصفحة 3 من 12 • +4 فيديوهات جديدة"`) so the user sees new videos arriving automatically while scrolling.
   - Display a clean curriculum tag on each Reel (`Page X • Main Concept • Sub-Concept`) so the user always knows which exact part of the PDF the video explains.

---

## 5. Browser Verification & Clean Build
Before finishing:
1. Ensure TypeScript compiles with zero errors and there are no runtime console errors or unhandled promise rejections in the preview.
2. Add clean, structured browser console logs (`[ContextLock]`, `[PageExtractor]`, `[QualityGate]`, `[LiveReels]`) showing:
   - The generated `requiredContextAnchors` and `forbiddenDriftTerms`.
   - Each extracted page's Main Concept + Sub-Concepts count.
   - Any rejected candidates with their exact rejection reason (`CONTEXT_DRIFT`, `WRONG_LANGUAGE`, `SUPERFICIAL_MISMATCH`, or `< 80`).
   - Every live background append into the Reels feed confirming `currentIndex` remained stable.
3. Verify that cancelling or uploading a second PDF cleanly aborts the previous background discovery job with no duplicate or leaked videos.