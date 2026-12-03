# Non-Breaking Feature Upgrade: Multi-Provider Video Fallback Orchestrator (Dailymotion, PeerTube & Wikimedia Commons) Above Existing YouTube Pipeline

Inspect the workspace first before making changes. Add a resilient **Multi-Provider Video Discovery & Failover Layer** on top of the existing YouTube Pipeline inside this React/TypeScript web application.

## STRICT NON-BREAKING GUARDRAILS (CRITICAL)
1. **DO NOT TOUCH THE AI ANALYSIS LAYER:** Do NOT modify, refactor, or replace the existing AI client, API keys/providers (Groq, OpenRouter, or existing AI gateway), PDF/text extractor, page-by-page concept/sub-concept analyzer, `DocumentContextProfile` (context lock), or prompt logic. Treat the entire AI analysis & extraction pipeline as **READ-ONLY**.
2. **DO NOT BREAK THE EXISTING YOUTUBE PIPELINE:** Keep the existing YouTube discovery logic, caching/tiers, and scoring/verification rules completely intact. Wrap it cleanly as the primary provider (`youtube`) inside a unified adapter interface.
3. **DO NOT BREAK LIVE REELS OR RESULT FORMAT:** Preserve the existing Reels UI layout, scroll stability, live background appending, and quality/language/context-drift filtering. Only extend the video source/player support so videos from fallback providers play smoothly alongside YouTube.
4. **BROWSER-SAFE PUBLIC APIs ONLY:** All new fallback providers must work directly from the browser (CORS-compatible, no paid API keys required). Never crash the app if any single provider is unreachable or returns a CORS/network error.

---

## 1. Unified Provider Interface (`IVideoProvider`)
Create a clean provider abstraction (e.g., `src/services/videoProviders/`) where every video source implements the same contract:
- `id`: `'youtube' | 'dailymotion' | 'peertube' | 'wikimedia'`
- `search(request: ProviderSearchRequest): Promise<ProviderSearchResult>`
  - Receives the existing query, `userTargetLanguage` (`'ar' | 'en' | 'ru'`), optional `requiredContextAnchors` / `forbiddenDriftTerms`, duration constraints (`10s–240s`), and `AbortSignal`.
  - Returns `{ videos: NormalizedVideoCandidate[], status: 'ok' | 'empty' | 'quota_exceeded' | 'error', errorReason?: string }`.
- Normalize all provider responses into the exact video/Reel item shape already used by the app, adding `provider: 'youtube' | 'dailymotion' | 'peertube' | 'wikimedia'`, `embedUrl`, and optional `directVideoUrl` (for HTML5 playback on Wikimedia).

---

## 2. Provider Implementations (All Wrapped Safely with Timeouts & Error Isolation)

1. **`YouTubeProviderAdapter` (Primary — Priority #1):**
   - Delegates directly to the **existing YouTube Pipeline** without altering its internal logic.
   - Explicitly detects and classifies failures:
     - `quota_exceeded` / `api_disabled`: HTTP `403` (quotaExceeded / dailyLimitExceeded / accessNotConfigured), `400`/`401` (invalid/missing key), or `429`.
     - `error`: network failure, `5xx`, or timeout (`> 8s`).
     - `empty`: API succeeded, but zero videos passed the existing duration, language, context-lock, or `>= 80%` quality gate.

2. **`DailymotionProvider` (Fallback #1 — Priority #2):**
   - Uses Dailymotion's public CORS-friendly REST API: `https://api.dailymotion.com/videos`
   - Parameters: `search={query}`, `fields=id,title,description,duration,thumbnail_720_url,embed_url,owner.screenname,views_total,language,created_time`, `languages={userTargetLanguage}`, `longer_than=10`, `shorter_than=240`, `limit=10`, `flags=no_live`, `sort=relevance`.
   - Embed URL: `https://geo.dailymotion.com/player.html?video={id}` (or returned `embed_url`).

3. **`PeerTubeProvider` (Fallback #2 — Priority #3):**
   - Uses the public Sepia Search API: `https://sepiasearch.org/api/v1/search/videos`
   - Parameters: `search={query}`, `languageOneOf={userTargetLanguage}`, `durationMin=10`, `durationMax=240`, `nsfw=false`, `count=10`, `sort=-match`.
   - Build embed URL from the video's `embedPath` and instance host (e.g., `https://{account.host}{embedPath}`), ensuring HTTPS and valid duration (`10s–240s`).

4. **`WikimediaCommonsProvider` (Fallback #3 — Priority #4):**
   - Uses Wikimedia Commons MediaWiki API with CORS enabled: `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrnamespace=6&gsrsearch={query} filetype:video&prop=videoinfo|imageinfo&iiprop=url|mime|duration|extmetadata&iiurlwidth=720&format=json&origin=*`
   - Filters strictly for playable video MIME types (`video/webm`, `video/mp4`, `video/ogg`) within reasonable short duration (`10s–240s`), mapping the direct stream URL to `directVideoUrl` for native HTML5 `<video>` playback.

---

## 3. Sequential Failover Orchestrator & Smart Circuit Breaker (`MultiProviderOrchestrator`)
Replace direct calls to the YouTube fetcher with `MultiProviderOrchestrator.discoverVideos(...)` while keeping the exact same return contract expected by the app and Reels feed:

1. **Sequential Fallback Chain:** `youtube` -> `dailymotion` -> `peertube` -> `wikimedia`.
2. **Two Automatic Failover Triggers:**
   - **Trigger A — Provider Failure / API Down:** If YouTube (or any provider) throws an error, times out, returns `403` quota exceeded, invalid key, or network failure, catch it cleanly (never crash the concept or stop background discovery) and **immediately move to the next provider** in the chain.
   - **Trigger B — Zero Qualifying Results:** If YouTube (or any provider) succeeds technically but returns zero videos passing the **existing quality gate, language check, duration limit (`10s–240s`), and context lock (`requiredContextAnchors` / `forbiddenDriftTerms`)**, **immediately search the next provider** in the chain.
3. **YouTube Quota Circuit Breaker (Fast Failover Across Remaining Pages):**
   - If YouTube returns `quota_exceeded` (`403`) or `invalid_key` (`401`/`400`), open a temporary **cooldown circuit breaker** (e.g., 15 minutes or remainder of session) with a clear console log (`[ProviderOrchestrator] YouTube API unavailable/quota exceeded -> bypassing directly to fallback providers`).
   - While the circuit is open, subsequent concepts/pages skip YouTube immediately (0ms delay) and search `dailymotion -> peertube -> wikimedia` directly so the Reels feed continues streaming smoothly without repeated YouTube errors.
   - Include a lightweight per-provider failure guard (if any fallback provider fails 3 consecutive times, temporarily skip it for 5 minutes so discovery stays fast).
4. **Consistent Quality Filtering Across All Providers:**
   - Every candidate returned by Dailymotion, PeerTube, or Wikimedia MUST pass through the **same existing relevance/language/context-lock/duration filter** already in the app before being accepted into the Reels feed.
   - Deduplicate across providers cleanly using a composite key (`${provider}:${videoId}`).
   - **Last-Resort Rule:** If the app has visual fallback cards (`ConceptFallback` / Pexels), ONLY emit them after ALL 4 video providers (`youtube`, `dailymotion`, `peertube`, `wikimedia`) have been tried and returned zero qualifying videos.

---

## 4. Seamless Reels Player & UI Integration
1. **Multi-Provider Player Support inside the Existing Reels Component:**
   - `youtube`: keep the exact existing YouTube IFrame rendering untouched.
   - `dailymotion` & `peertube`: render cleanly via responsive sandboxed `<iframe>` (`allow="autoplay; fullscreen; picture-in-picture"`) matching the Reels vertical container and pausing/unmounting cleanly when the user scrolls away.
   - `wikimedia`: render via native HTML5 `<video playsInline controls muted={isMuted} autoPlay={isActive} />` synced with the active Reel state.
2. **Subtle Source Attribution & Status Visibility:**
   - Display a small, unobtrusive source pill on each Reel (e.g., `YouTube`, `Dailymotion`, `PeerTube`, `Wikimedia`) so the user can see which provider served the lesson.
   - If YouTube's circuit breaker opens due to quota/API failure, show a subtle non-blocking toast/indicator (localized in `ar`, `en`, `ru`) letting the user know fallback video providers are active automatically—without interrupting playback.

---

## 5. Verification Before Finishing
1. Verify TypeScript compiles cleanly with zero errors and no runtime console errors.
2. Confirm ZERO modifications were made to the AI analysis, PDF extraction, or AI model/API configuration files.
3. Add clean structured console logs (`[ProviderOrchestrator]`, `[CircuitBreaker]`) showing:
   - Which provider was tried, why it failed over (`QUOTA_EXCEEDED`, `API_ERROR`, or `NO_QUALIFYING_RESULTS`), and which fallback provider succeeded.
4. Ensure cancelling or uploading a new PDF cleanly aborts any in-flight fallback provider requests via `AbortSignal`.