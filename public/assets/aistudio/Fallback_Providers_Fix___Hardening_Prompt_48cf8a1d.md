# Fix & Hardening: Make Fallback Video Providers (Dailymotion, PeerTube & Wikimedia Commons) Reliably Deliver Playable Reels When YouTube Quota Is Exhausted

Inspect the current `videoProviders` / `MultiProviderOrchestrator` and the UI error screen that currently displays `"انتهت الحصة اليومية لمفتاح YouTube API ... ولم تجد المزودات البديلة مقاطع قصيرة مطابقة"`.

Right now, when YouTube hits its daily quota (403), the fallback providers are returning 0 accepted results and the app falls into a blocking quota error screen. Fix this so that **Dailymotion**, **PeerTube (Sepia Search)**, and **Wikimedia Commons** reliably discover, score, and play educational videos inside the Reels feed with the same smooth experience as YouTube.

## STRICT NON-BREAKING GUARDRAILS
1. **DO NOT TOUCH THE AI ANALYSIS / EXTRACTION LAYER:** Do NOT modify the AI models, API keys/gateways (Groq / OpenRouter / Gemini), PDF page-by-page extraction, or `DocumentContextProfile` generation.
2. **DO NOT ADD YOUTUBE MULTI-KEY ROTATION YET:** Keep the current single YouTube API key logic untouched (multi-key rotation will be added in a separate next step). Focus 100% on making fallback providers work seamlessly whenever YouTube is out of quota or returns zero matches.
3. **KEEP CONTEXT LOCK & REELS STABILITY:** Never accept off-topic/wrong-framework videos (`CONTEXT_DRIFT`, e.g., PHP/Laravel for a `.NET MVC` PDF), and preserve live background appending and scroll stability inside Reels.

---

## 1. Fix Fallback Provider Fetching (CORS-Safe + Valid API Parameters)
Inspect how `DailymotionProvider`, `PeerTubeProvider`, and `WikimediaCommonsProvider` make HTTP requests:
- **Backend Proxy First (if the project has an Express/Node/Vite server):** Route Dailymotion, PeerTube (`sepiasearch.org`), and Wikimedia API calls through lightweight server proxy endpoints (e.g., `/api/providers/dailymotion`, `/api/providers/peertube`, `/api/providers/wikimedia`) with a clean direct-fetch fallback so browser CORS or adblockers NEVER silently zero out results.
- **Verify Exact API Endpoints & Response Mapping:**
  1. **Dailymotion (`https://api.dailymotion.com/videos`):**
     - Request fields: `id,title,description,duration,thumbnail_720_url,embed_url,owner.screenname,views_total,language,created_time`.
     - Use `flags=no_live`, `sort=relevance`, `limit=12`, and valid duration filters (`longer_than=15`, `shorter_than=600` — prefer `<= 240s` first when ranking, allow up to 10 min on fallback so valid lessons aren't dropped).
     - Ensure embed URL uses `https://geo.dailymotion.com/player.html?video={id}` (clean HTTPS).
  2. **PeerTube via Sepia Search (`https://sepiasearch.org/api/v1/search/videos`):**
     - Use `search={query}`, `durationMin=15`, `durationMax=600`, `nsfw=false`, `count=12`, `sort=-match`.
     - Map `embedUrl` reliably from `item.embedPath` + `item.account.host` (or `item.url` converted to `/videos/embed/{uuid}`), ensuring valid HTTPS URLs and playable thumbnail URLs.
  3. **Wikimedia Commons (`https://commons.wikimedia.org/w/api.php`):**
     - Use `action=query&generator=search&gsrnamespace=6&gsrlimit=12&prop=videoinfo|imageinfo&iiprop=url|mime|duration|extmetadata&iiurlwidth=720&format=json&origin=*`.
     - Query with `gsrsearch="{conciseQuery} filetype:video"`.
     - Accept playable browser video MIME types (`video/webm`, `video/mp4`, `video/ogg`) with duration between `10s` and `600s` and map the actual stream URL to `directVideoUrl` for HTML5 `<video>`.

---

## 2. Add Progressive Query Relaxation (Critical Fix for 0-Result Fallbacks)
Unlike YouTube, Dailymotion, PeerTube, and Wikimedia use strict literal keyword search and many uploaders omit language metadata. For EVERY fallback provider, implement a fast **3-tier query relaxation cascade** (stopping as soon as at least 3 raw candidates are returned):
1. **Tier A (Targeted Query):** Compact 3–5 word query combining the main technical anchor + sub-concept in `userTargetLanguage` (strip stop words, punctuation, and long sentences). Do NOT send an overly narrow query string.
2. **Tier B (Remove Strict Language Query Parameter):** If Tier A returns 0 raw items, repeat the concise query **WITHOUT** the API-level `languages=` / `languageOneOf=` parameter (many Arabic/Russian videos on Dailymotion & PeerTube have empty or `en` metadata tags even when spoken in Arabic/Russian). Let our post-fetch scorer evaluate language relevance instead.
3. **Tier C (Clean Technical Anchor Query):** If Tier B still returns 0 raw items, search using a clean 2–4 word core technical/academic query (`requiredContextAnchors` + core sub-concept term, e.g., `"ASP.NET Core MVC"` or `"Entity Framework"` or `"binary search"`), especially effective for PeerTube and Wikimedia Commons.

---

## 3. Calibrate Scoring Fairly for Fallback Providers (No Unfair YouTube Whitelist Penalty)
Fix the reason valid Dailymotion/PeerTube/Wikimedia videos were failing the `>= 80%` gate:
- **Re-weight the 100-Point Formula for Non-YouTube Providers:**
  - Since fallback providers are NOT part of the 50-channel YouTube whitelist, do **NOT** subtract 20 missing whitelist points from them!
  - Redistribute those 20 points cleanly for fallback providers:
    - **Topic, Concept & Context-Lock Relevance:** `70 pts` (instead of 50 pts)
    - **Duration Fit:** `20 pts` (full 20 pts for `15s–240s`, 14 pts for `241s–600s`)
    - **Metadata / Engagement / Playability:** `10 pts`
- **Keep Strict Safety Gates:**
  - Still hard-reject `CONTEXT_DRIFT` (conflicting frameworks/languages in `forbiddenDriftTerms`).
  - Keep `MIN_FALLBACK_MATCH_SCORE` calibrated cleanly (accept strong matches scoring `>= 75` on the re-weighted fallback scale, prioritizing `>= 80` first and `userTargetLanguage` matches first; if only a strong English technical video exists on PeerTube/Wikimedia when YouTube is down, allow it as a labeled fallback rather than failing with 0 videos).
  - Never fail silently if Agent 3 (LLM scorer) hits a rate limit during fallback—fall back automatically to deterministic keyword + anchor + `forbiddenDriftTerms` scoring so fallback videos still appear!

---

## 4. Remove the Blocking Quota Screen When Fallbacks Succeed
- When YouTube returns `403 quotaExceeded` (or any API error):
  1. Immediately trip the YouTube **Quota Circuit Breaker** for the session so remaining pages/concepts skip YouTube in `0ms` and go straight to `Dailymotion -> PeerTube -> Wikimedia`.
  2. **DO NOT** show the full-screen blocking error (`"انتهت الحصة اليومية لمفتاح YouTube API"`) as long as ANY fallback provider returns playable videos.
  3. Instead, display a **non-blocking top status banner** inside the app/Reels view (localized in `ar`, `en`, `ru`, e.g., `"انتهت حصة يوتيوب مؤقتاً — يتم العرض تلقائياً من Dailymotion وPeerTube وWikimedia"`) while videos stream and play smoothly inside the Reels player.
  4. Only show the full retry/error screen if ALL 4 providers (`youtube`, `dailymotion`, `peertube`, `wikimedia`) were actually queried (with relaxation) and returned zero playable videos.

---

## 5. Diagnostic Logging & Built-In Verification
1. Add clear, structured console logs for every concept search:
   - `[Fallback:Dailymotion] query="..." -> rawCount=X -> acceptedCount=Y (droppedReasons: ...)`
   - `[Fallback:PeerTube] query="..." -> rawCount=X -> acceptedCount=Y (droppedReasons: ...)`
   - `[Fallback:Wikimedia] query="..." -> rawCount=X -> acceptedCount=Y (droppedReasons: ...)`
2. Verify that every provider's video renders and plays cleanly inside the Reels container (Dailymotion iframe, PeerTube iframe, Wikimedia HTML5 `<video>`) with the provider badge visible (`Dailymotion`, `PeerTube`, `Wikimedia`).
3. Ensure TypeScript compiles cleanly with zero build or runtime errors.