# STAGE 4: STICKY ZERO-COST YOUTUBE SEARCH (MULTI-TIER RETRY BEFORE FALLBACK)

## GOAL
Modify the video discovery pipeline so that it **strongly prioritizes and persists on the Zero-Cost YouTube Engine (`youtubei.js` InnerTube + `Invidious`)**:
1. Never abandon Zero-Cost YouTube just because the first query returned `0` results or its candidates failed `evaluateStrictQualityGate`.
2. Instead, automatically retry **inside Zero-Cost YouTube** using progressive alternative query strategies (Tier 1 -> Tier 2 -> Tier 3 -> Tier 4) until valid, embeddable, quality-passing YouTube videos are found.
3. Move to secondary providers (`Dailymotion -> PeerTube -> Wikimedia`, or official `YOUTUBE_API_KEY` if configured in `zero_cost_first`) **ONLY IF**:
   * Zero-Cost YouTube encounters a **hard block / failure** (`429`, `403`, bot-check, circuit breaker open, network error) across both InnerTube and Invidious — in which case short-circuit retries immediately without hammering a blocked provider; **OR**
   * Zero-Cost YouTube has **exhausted all alternative query tiers** and still produced `0` qualified videos.

---

## NON-NEGOTIABLE GUARDRAILS
1. **ZERO FRONTEND CHANGES:** Do NOT modify `src/components/*`, `src/App.tsx`, `src/lib/*`, or any UI/player code.
2. **STRICT SERVER-ONLY BOUNDARY:** Keep `youtubei.js` strictly inside `server/modules/zero-cost-youtube/*` (zero imports under `src/`).
3. **NODE NATIVE TS COMPATIBILITY:** Preserve explicit `.ts` import extensions and `import type` syntax so both `tsx server.ts` and `node server.ts` run cleanly.
4. **SQLITE INTEGRITY:** Persist every discovered video via `store.upsertVideo(...)` before returning or caching in `discovery_query_cache`.
5. **ANTI-BAN SAFETY:** Every retry inside InnerTube MUST still pass through `SerialJitterQueue`, respect `InFlightDeduplicator`, deduplicate already-attempted normalized queries within the same discovery call, and abort further InnerTube retries immediately if `CircuitBreaker` trips.

---

## IMPLEMENTATION STEPS

### Step 1: Multi-Tier Query Escalation Inside Zero-Cost YouTube (`server/modules/zero-cost-youtube/`)
1. Create a helper `server/modules/zero-cost-youtube/query-strategies.ts` that builds up to **4 distinct, deduplicated search strategies** for a given concept request (`query`, `queries`, `subConceptTitle`, `technicalTerms`, `requiredContextAnchors`, `userTargetLanguage`):
   * **Tier 1 (Exact / Shorts-Focused):** Primary context-anchored query in `userTargetLanguage` with Shorts preference (`preferShorts: true`).
   * **Tier 2 (Broadened Explainer — Drop Shorts Lock):** Clean `<subConceptTitle> <topContextAnchor>` + concise language explainer cue (`شرح` for `ar`, `explained` for `en`, `объяснение` for `ru`) with `preferShorts: false` (allows concise 1–4 min YouTube explainers instead of only `#shorts`).
   * **Tier 3 (Compact Technical Core):** Concise 2–4 keyword query combining canonical `technicalTerms` (if provided) + primary tech stack anchor (e.g., `ASP.NET Core MVC routing`, `binary search algorithm`) with `preferShorts: false`.
   * **Tier 4 (Cross-Lingual Bridge — for `ar` / `ru`, or Broad Concept Fallback for `en`):** Combine canonical English `technicalTerms` (or core noun phrase) with a target-language cue (e.g., `<technicalTerm> شرح بالعربي` / `<technicalTerm> на русском`), which captures the large pool of Arabic/Russian STEM videos titled with English technical terms.
2. Update `ZeroCostYouTubeEngine` in `server/modules/zero-cost-youtube/index.ts`:
   * Add a method `searchWithEscalation(request, options)` that iterates through the generated tiers **one by one**:
     * Stops immediately as soon as a tier yields enough verified (oEmbed-passed) videos (e.g., `>= minDesiredResults`, default `3`).
     * Merges and deduplicates verified videos by `externalVideoId` across tiers if an earlier tier returned only 1–2 candidates.
     * **Hard-Failure Short-Circuit:** If `InnerTubeProvider` returns `blocked` / trips its circuit breaker on any tier, do **NOT** run remaining tiers against InnerTube — switch that tier immediately to `InvidiousProvider`; if both InnerTube and Invidious are blocked/unavailable, stop escalation immediately and return `status: 'blocked'` so fallback providers can take over with minimal latency.
     * Track metadata in the returned result: `tiersAttempted: number`, `winningTier?: number`, `source: 'innertube' | 'invidious' | 'none'`, `status: 'ok' | 'empty' | 'blocked'`.

### Step 2: Prune Dead Invidious Instances (`server/modules/zero-cost-youtube/invidious-provider.ts`)
Based on our Stage 3 live probe where all 7 hardcoded default domains failed (`fetch failed`, `403`, HTML instead of JSON, or `3000ms` timeout):
* Remove the broken hardcoded domains (`invidious.jing.rocks`, `invidious.privacyredirect.com`, `iv.datura.network`, `vid.puffyan.us`, `yewtu.be`).
* Fetch live healthy `api === true && type === 'https'` instances dynamically from `https://api.invidious.io/instances.json?sort_by=health` (with `2000ms` timeout and 12h in-memory cache), send `Accept: application/json`, reduce per-instance search timeout to `1800ms`, and cap attempts to `2` healthy instances per call so Invidious works when available without stalling escalation.
* Allow optional `INVIDIOUS_INSTANCES` env var (comma-separated custom/self-hosted URLs) to take priority if provided.

### Step 3: Wire Escalation & Quality-Gate Retry into `video-discovery.ts` and `MultiProviderOrchestrator`
1. **`server/modules/video-discovery.ts`:**
   * Route `discoverForContextAnchoredQueries` (and other zero-cost entry points) through `zeroCostYouTubeEngine.searchWithEscalation(...)`, passing `subConceptTitle`, `technicalTerms`, `requiredContextAnchors`, and `userTargetLanguage`.
   * Support an optional `retryPass?: number` (or `escalationLevel?: 'standard' | 'deep'`) so that if Pass 1 returned raw YouTube candidates that all failed `evaluateStrictQualityGate`, Pass 2 can request deeper/alternative YouTube tiers excluding already-rejected `videoId`s.
   * Only fall back to official `YOUTUBE_API_KEY` (when `YOUTUBE_DISCOVERY_MODE=zero_cost_first`) if zero-cost escalation is `blocked` OR returned `0` results across all tiers.
   * Cache only verified non-empty results (24h) or genuinely exhausted-all-tiers empty results (2h) — never cache `blocked` failures.
2. **`src/services/videoProviders/types.ts`, `youtube-adapter.ts`, & `orchestrator.ts`:**
   * Add optional non-breaking fields on `ProviderSearchRequest`: `retryPass?: number` and `excludeVideoIds?: string[]`.
   * In `MultiProviderOrchestrator.discover(...)`:
     * When `providerId === 'youtube'` returns `status === 'ok'` with raw videos, **but `qualify(videos)` returns `0` qualified videos** (and the YouTube circuit is NOT open and status was NOT `quota_exceeded`/`error`), run **1 deep retry pass on `'youtube'`** (passing `retryPass: 2` and `excludeVideoIds` of the rejected candidates) **BEFORE** advancing to `'dailymotion' -> 'peertube' -> 'wikimedia'`.
     * If `providerId === 'youtube'` returns `quota_exceeded` or `error` (real failure/block), do **NOT** retry `'youtube'` — immediately fall over to `'dailymotion' -> 'peertube' -> 'wikimedia'` just as before.
     * Keep all existing failover events (`onFailoverEvent`), circuit breaker semantics, and return shapes 100% backward-compatible.

### Step 4: Tests & Full Verification
1. Expand `server/modules/zero-cost-youtube.test.ts` (and orchestrator tests if applicable) with deterministic mocked tests verifying:
   * **Sticky empty retry:** Tier 1 returns `0` videos -> engine automatically escalates to Tier 2/3 inside InnerTube -> finds valid YouTube videos and **never** calls Dailymotion/PeerTube.
   * **Sticky quality-gate retry:** Pass 1 returns YouTube videos that fail `qualify()` -> `MultiProviderOrchestrator` triggers Pass 2 on `'youtube'` with `excludeVideoIds` -> Pass 2 returns a qualifying YouTube video and **never** leaves YouTube.
   * **Hard-failure immediate failover:** InnerTube returns `429`/blocked -> engine skips remaining InnerTube tiers immediately, tries Invidious, and if Invidious also fails/is unavailable, immediately transitions to `Dailymotion` with minimal latency.
   * **Full exhaustion failover:** All 4 YouTube tiers return `0` results (while healthy) -> cleanly falls back to `Dailymotion -> PeerTube -> Wikimedia`.
2. Run and ensure ALL pass with zero errors:
   * `npm run lint`
   * `npm test`
   * `npm run build`
   * Verify `youtubei.js` has zero imports under `src/` and no frontend files were modified.

---

## FINAL REPORT EXPECTED FROM YOU
Reply concisely with:
1. Created/modified files.
2. Summary of the 4 query escalation tiers and how hard-failure short-circuiting works.
3. Exact results of `npm run lint`, `npm test`, and `npm run build`.