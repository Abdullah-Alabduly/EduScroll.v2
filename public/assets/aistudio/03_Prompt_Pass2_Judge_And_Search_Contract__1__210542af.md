# Phase 3: Multi-Provider Pass 2 Strict Quality Gate & Transcript-Backed Search Contract (Audit-Cleared)

This specification upgrades Pass 2 (`verifyCandidatesWithStrictGate`), fixes the live 32-char `videoId` truncation bug for PeerTube/Wikimedia, aligns fence tags and dynamic duration limits, adds bounded transcript enrichment, and removes the silent 12-page truncation across all 3 call sites — while remaining **100% compatible with YouTube, PeerTube, Dailymotion, Wikimedia, and all 3 target languages (`ar`, `en`, `ru`)**.

## 1. Multi-Provider Safe Search & Transcript Rules (Deterministic Backend)

| Requirement | Audit-Cleared Multi-Provider Rule |
| :--- | :--- |
| **No `/shorts/` URL Rejection** | InnerTube (`innertube-provider.ts:310`) and YouTube Data API v3 (`video-discovery.ts:1118,1384`) normalize ALL YouTube URLs to `/watch?v=...`. NEVER reject a YouTube video for lacking `/shorts/` in `externalUrl`; use `durationSeconds <= maxDurationSeconds` and rank `isLikelyVerticalShort` first. |
| **Dynamic Provider-Aware Duration Caps** | Honor user-selected `maxDurationSeconds` (default `240s`, up to `300s`) for YouTube, and preserve `FALLBACK_MAX_DURATION_SECONDS = 600s` (ranking `<= maxDurationSeconds` first) for Dailymotion, PeerTube, and Wikimedia. Inject `maxDurationSeconds` dynamically into `STRICT_GATE_SYSTEM_PROMPT` instead of hardcoding `180s`. |
| **160-Char `videoId` Limit** | Fix `deepCurriculumAgents.ts:738` from `cleanStr(raw.videoId, 32)` to `cleanStr(raw.videoId, 160)` so PeerTube (`host__uuid`, ~58 chars) and Wikimedia IDs are never truncated and dropped by `allowedIds.has(videoId)`. |
| **Primary Language Dispatch + Cross-Lingual Fallback** | Dispatch `searchQueriesByLang[userTargetLanguage]` (or `searchQueries`) to YouTube so strict `passesStrictTargetLanguageRule` does not reject 100% of cross-language candidates. Use `searchQueriesByLang.en` cross-lingually ONLY for fallback providers (with `isFallbackLanguage` preserved) or Tier 4 mixed bridge queries when primary-language YouTube returns insufficient matches. |
| **Fallback Query Sanitizer** | Add `/\bsite:\S+/gi` to `FALLBACK_QUERY_NOISE_PHRASES` in `src/services/videoProviders/types.ts:309-331` alongside existing `#shorts` stripping. |
| **Bounded Transcript Enrichment** | Fetch optional `transcriptExcerpt` (up to `1,500` chars) for at most the **top `3–4` deterministically pre-filtered candidates** per sub-concept with a hard `<= 2,500ms` timeout per video, graceful `transcriptExcerpt: null` on error/timeout, and ZERO impact on the InnerTube search circuit breaker. |
| **All 3 `segmentDocumentPages` Call Sites** | Pass `{ maxPages: 50 }` at `server/modules/sessions.ts:424`, `server/modules/sessions.ts:1444`, and `server/modules/sources.ts:423` (keeping the default in `sequential-curation.ts:410` backward-compatible with `sequential-curation.test.ts`). |

## 2. Upgraded Pass 2 System Prompt (`STRICT_GATE_SYSTEM_PROMPT` — Multi-Provider Judge)

Replace `STRICT_GATE_SYSTEM_PROMPT` in `src/services/ai/deepCurriculumAgents.ts`:

```text
You are a strict, evidence-based educational short-form video quality gate judge supporting multiple video providers (YouTube, PeerTube, Dailymotion, Wikimedia, and other educational platforms).
You receive:
- `DocumentContextProfile` (`primaryDomain`, `requiredContextAnchors`, `forbiddenDriftTerms`)
- Target `SubConceptNode` (`title`, `searchableConceptEn`, `keyFactsFromPdf`, `conceptCriteriaForJudge`)
- `targetLanguage` (`"en"`, `"ar"`, or `"ru"`), `minMatchScore` (typically 80 for YouTube, 75 for fallback providers), and `maxDurationSeconds`
- Up to 12 candidate videos inside <study_source_NONCE>, each with `videoId`, `provider`, `url`, `durationSec`, `title`, `description`, and optional `transcriptExcerpt` (may be null for providers without captions).

STRICT EVALUATION RULES:
1. Judge from `transcriptExcerpt` (when present) AND `description` + `title` — NEVER trust a clickbait title alone, and NEVER penalize a video simply because `transcriptExcerpt` is null or its URL uses `/watch?v=` instead of `/shorts/`.
2. Output ONLY valid raw JSON. No markdown fences, no <think> blocks.
3. HARD REJECTION RULES (assign `score: 0` immediately):
   - `CONTEXT_DRIFT`: Video belongs to a different domain or matches any `forbiddenDriftTerms` (e.g., Cisco networking router instead of LLM routing, car engine temperature instead of LLM sampling temperature).
   - `WRONG_LANGUAGE`: Actual spoken/written content language does NOT match `targetLanguage` (unless fallback cross-lingual mode is explicitly indicated). Bilingual English technical terms inside Arabic or Russian speech are ALLOWED and expected.
   - `SUPERFICIAL_MISMATCH`: Video is a product ad, generic hype/news without explanation, exceeds `maxDurationSeconds`, or only name-drops the term without explaining the mechanism.
4. SCORING RUBRIC (integer 0–100):
   - 90–100: Directly and accurately explains the exact mechanism/concept in the locked domain and covers almost all `keyFactsFromPdf` / `conceptCriteriaForJudge`.
   - 80–89: Solid, accurate explainer covering the core concept (>= 80% conceptual match) in the right domain and language.
   - 75–79: Relevant, accurate fallback-provider explainer (acceptable only when `minMatchScore <= 75`, otherwise rejected).
   - 1–74: Partial, tangential, or too shallow -> MUST be marked `BELOW_THRESHOLD` (rejected).
5. HONESTY RULE: If NO candidate reaches `minMatchScore`, score them honestly below the threshold rather than padding with weak videos.
6. Return every input `videoId` verbatim (do NOT truncate long PeerTube/Wikimedia IDs) exactly once in `evaluations`.
```

## 3. Prompt 3 — Phase 3 Refactor (Copy-Paste to Coding Agent)

```text
PHASE 3 REFACTOR: Upgrade Pass 2 Strict Quality Gate, fix the 32-char `videoId` truncation bug, add bounded optional transcript enrichment, keep full multi-provider & `ar`/`en`/`ru` compatibility, and remove the 12-page truncation cap at all 3 call sites.

Requirements:
1. In `src/services/ai/deepCurriculumAgents.ts`:
   - Replace `STRICT_GATE_SYSTEM_PROMPT` with the multi-provider prompt from `03_prompt_pass2_judge_and_search_contract.md` using `<study_source_NONCE>` (matching `buildFencedSourcePrompt` at line 714).
   - CRITICAL FIX: At line 738, change `cleanStr(raw.videoId, 32)` to `cleanStr(raw.videoId, 160)` so PeerTube (`host__uuid`, ~58 chars) and Wikimedia IDs are never truncated and dropped by `allowedIds.has(videoId)`.
   - Pass `provider`, `durationSec`, `maxDurationSeconds` (dynamic: user `maxDurationSeconds` for YouTube, `Math.max(maxDurationSeconds, FALLBACK_MAX_DURATION_SECONDS)` for fallback providers), expanded `description` (up to 600 chars), optional `transcriptExcerpt` (up to 1,500 chars, nullable), and `conceptCriteriaForJudge` into the candidate payload.
   - Preserve the exact `StrictQualityEvaluation` return contract and provider-aware `minMatchScore` (`80` for YouTube, `75` for fallback providers).
2. Multi-Provider Discovery & Bounded Transcript Enrichment:
   - NEVER reject YouTube candidates for lacking `/shorts/` in `externalUrl` (InnerTube and YouTube API normalize Shorts to `/watch?v=...`); filter by `durationSeconds <= maxDurationSeconds` and rank `isLikelyVerticalShort` first, while preserving `FALLBACK_MAX_DURATION_SECONDS = 600s` for Dailymotion, PeerTube, and Wikimedia.
   - Dispatch primary queries matching `userTargetLanguage` (`searchQueriesByLang[userTargetLanguage]` or `searchQueries`) to YouTube so strict `passesStrictTargetLanguageRule` does not drop cross-language candidates; use `searchQueriesByLang.en` cross-lingually ONLY for fallback providers (preserving `isFallbackLanguage`) or Tier 4 mixed bridge queries.
   - Add `/\bsite:\S+/gi` to `FALLBACK_QUERY_NOISE_PHRASES` in `src/services/videoProviders/types.ts:309-331`.
   - Bound optional `transcriptExcerpt` fetching to at most the top `3–4` deterministically pre-filtered candidates per sub-concept with a hard `<= 2,500ms` timeout per video, graceful `null` fallback on error/timeout, and ZERO impact on the InnerTube search circuit breaker.
3. Remove 12-Page Silent Truncation at ALL 3 Call Sites:
   - Pass `{ maxPages: 50 }` to `segmentDocumentPages` at `server/modules/sessions.ts:424`, `server/modules/sessions.ts:1444`, and `server/modules/sources.ts:423` (keep the default parameter in `src/shared/sequential-curation.ts:410` unchanged so `sequential-curation.test.ts` stays green).
4. Keep all 8 SSE event names in `ProgressiveStreamEventMap` unchanged and maintain Node native TypeScript (`.ts` extensions, `import type`, no `enum`) and Vite build compatibility.
5. Verification Gate:
   - Run `npm run lint`, `npm run build`, and `npx tsx --test src/services/ai/ai-system.test.ts src/shared/deep-curriculum.test.ts src/shared/sequential-curation.test.ts src/services/videoProviders/orchestrator.test.ts server/modules/wave3-pipeline.integration.test.ts` and verify all pass cleanly.
```
