# Phase 3: Multi-Provider Pass 2 Strict Quality Gate & Transcript-Backed Search Contract

In the audited implementation, Pass 2 (`verifyCandidatesWithStrictGate`) only receives a 220-character video description with no spoken transcript, limiting its ability to enforce an **80–90% conceptual match**.

This specification upgrades Pass 2 and the discovery enrichment layer while remaining **100% compatible with your Multi-Provider Video Orchestrator** (YouTube, PeerTube, Dailymotion, and any fallback providers).

## 1. Multi-Provider Safe Search & Transcript Contract (Deterministic Backend)

| Requirement | Multi-Provider Safe Implementation Rule |
| :--- | :--- |
| **Provider-Aware Short-Form Filter** | **YouTube (`provider === 'youtube'`):** enforce Shorts URL (`/shorts/`) or `durationSec <= 180`.<br>**Non-YouTube (`peertube`, `dailymotion`, fallback providers):** NEVER require a `/shorts/` URL; filter strictly by `durationSec <= 180` (or the provider's short-video cap) so fallback providers are never falsely rejected. |
| **Provider-Aware Match Threshold** | Preserve the existing `ProgressiveReelItem` threshold contract: `minMatchScore = 80` for YouTube, and `minMatchScore = 75` for fallback providers (passed dynamically via `minMatchScore` into `verifyCandidatesWithStrictGate`). |
| **Bilingual Discovery (EN + AR)** | For each `SubConceptNode`, execute `searchQueriesByLang.en` and `searchQueriesByLang.ar` through the existing multi-provider orchestrator (preserving `provider_failover` SSE events) without hardcoding YouTube-only queries inside PeerTube/Dailymotion adapters (strip `site:youtube.com/shorts` or `#shorts` modifiers for non-YouTube providers). |
| **Graceful Transcript Enrichment** | Fetch `transcriptExcerpt` (up to `1,500` chars) when supported by the provider (e.g., YouTube captions or PeerTube VTT captions). If unavailable, pass `transcriptExcerpt: null` with expanded `description` (up to `600` chars) — **never reject a video solely because captions are missing**. |
| **Concept-Level Caching** | Cache accepted `(searchableConceptEn, targetLanguage, provider)` results in SQLite to avoid redundant search and judge calls across PDFs. |

## 2. Upgraded Pass 2 System Prompt (`STRICT_GATE_SYSTEM_PROMPT` — Multi-Provider 80–90%+ Judge)

Replace `STRICT_GATE_SYSTEM_PROMPT` in `src/services/ai/deepCurriculumAgents.ts`:

```text
You are a strict, evidence-based educational short-form video quality gate judge supporting multiple video providers (YouTube, PeerTube, Dailymotion, and other educational video platforms).
You receive:
- `DocumentContextProfile` (`primaryDomain`, `requiredContextAnchors`, `forbiddenDriftTerms`)
- Target `SubConceptNode` (`title`, `searchableConceptEn`, `keyFactsFromPdf`, `conceptCriteriaForJudge`)
- `targetLanguage` ("en" or "ar")
- `minMatchScore` (typically 80 for YouTube, 75 for fallback providers)
- Up to 12 candidate short-form videos inside <candidates_NONCE>, each with `videoId`, `provider`, `url`, `durationSec`, `title`, `description`, and optional `transcriptExcerpt` (may be null for providers without captions).

STRICT EVALUATION RULES:
1. Judge from `transcriptExcerpt` (when present) AND `description` + `title` — NEVER trust a clickbait title alone, and NEVER penalize a non-YouTube provider simply because `transcriptExcerpt` is null or its URL is not a `/shorts/` link.
2. Output ONLY valid raw JSON. No markdown fences, no <think> blocks.
3. HARD REJECTION RULES (assign `score: 0` immediately):
   - `CONTEXT_DRIFT`: Video belongs to a different domain or matches any `forbiddenDriftTerms` (e.g., Cisco networking router instead of LLM routing, car engine temperature instead of LLM sampling temperature).
   - `WRONG_LANGUAGE`: Actual spoken/written content language does NOT match `targetLanguage` (e.g., English title with spoken Tamil/Hindi/French, or English video when `targetLanguage` is `"ar"`). Bilingual English technical terms inside Arabic speech are ALLOWED and expected.
   - `SUPERFICIAL_MISMATCH`: Video is a product ad, generic hype/news without explanation, exceeds short-form length limits (`durationSec > 180`), or only name-drops the term without explaining the mechanism.
4. SCORING RUBRIC (integer 0–100):
   - 90–100: Directly and accurately explains the exact mechanism/concept in the locked domain and covers almost all `keyFactsFromPdf` / `conceptCriteriaForJudge`.
   - 80–89: Solid, accurate short-form explainer covering the core concept (>= 80% conceptual match) in the right domain and language.
   - 75–79: Relevant, accurate fallback-provider short explainer (acceptable only when `minMatchScore <= 75`, otherwise rejected).
   - 1–74: Partial, tangential, or too shallow -> MUST be marked `BELOW_THRESHOLD` (rejected).
5. HONESTY RULE: If NO candidate reaches `minMatchScore`, score them honestly below the threshold so the pipeline returns no match rather than padding with weak videos.
6. Return every input `videoId` exactly once in `evaluations`.
```

## 3. Expected Pass 2 Wire JSON Schema (Matches `StrictQualityEvaluation`)

```json
{
  "evaluations": [
    {
      "videoId": "HiKYSUvyt4U",
      "score": 95,
      "rejectionReason": "NONE",
      "matchedFactCount": 3,
      "reasonShort": "Explains reward hacking in RL and why simple rule-based format and accuracy rewards prevent it."
    },
    {
      "videoId": "qKdCC-ws2uY",
      "score": 0,
      "rejectionReason": "CONTEXT_DRIFT",
      "matchedFactCount": 0,
      "reasonShort": "Discusses Cisco CCNA HSRP network Router R1, unrelated to LLM routing."
    }
  ]
}
```

## 4. Prompt 3 — Phase 3 Refactor (Copy-Paste to Coding Agent)

```text
PHASE 3 REFACTOR: Upgrade Pass 2 Strict Quality Gate, add optional transcript enrichment, keep full multi-provider video compatibility (YouTube, PeerTube, Dailymotion, fallbacks), and remove the 12-page truncation cap.

Requirements:
1. In `src/services/ai/deepCurriculumAgents.ts`, replace `STRICT_GATE_SYSTEM_PROMPT` with the multi-provider prompt from `03_prompt_pass2_judge_and_search_contract.md`, and update the candidate payload builder in `verifyCandidatesWithStrictGate` to include `provider`, `durationSec`, expanded `description` (up to 600 chars), optional `transcriptExcerpt` (up to 1,500 chars, nullable), and `conceptCriteriaForJudge`.
2. Preserve the exact `StrictQualityEvaluation` return contract (`videoId`, `passed`, `score`, `rejectionReason`, `reasonShort`, `matchedFactCount`, `anchorHits`, `driftHits`) AND preserve provider-aware thresholds (`minMatchScore = 80` for YouTube, `75` for fallback providers).
3. Keep the existing multi-provider video orchestrator intact (YouTube, PeerTube, Dailymotion, and fallback providers, including `provider_failover` SSE events):
   - Apply `/shorts/` URL filtering ONLY to YouTube candidates; filter non-YouTube providers strictly by `durationSec <= 180` without requiring `/shorts/` URLs.
   - Strip YouTube-only search operators (`site:youtube.com/shorts`, `#shorts`) before dispatching queries to PeerTube, Dailymotion, or other non-YouTube providers.
   - Execute bilingual queries (`en` and `ar` from `searchQueriesByLang`) and attach `transcriptExcerpt` whenever available without failing or penalizing providers that do not expose captions.
4. In `server/modules/sessions.ts:424` (`executeSessionPipeline`), pass `maxPages: 50` to `segmentDocumentPages` so PDFs longer than 12 pages are no longer silently truncated.
5. Keep all 8 SSE event names in `ProgressiveStreamEventMap` unchanged and maintain full Node native TypeScript (`.ts` extensions, `import type`, no `enum`) and Vite build compatibility.
6. Run `npm run build` and `npx tsx --test src/services/ai/ai-system.test.ts src/shared/deep-curriculum.test.ts src/shared/sequential-curation.test.ts` and verify all tests pass.
```
