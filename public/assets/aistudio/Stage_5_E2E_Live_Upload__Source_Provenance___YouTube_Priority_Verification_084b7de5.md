# STAGE 5: END-TO-END LIVE DOCUMENT UPLOAD, SOURCE PROVENANCE & YOUTUBE PRIORITY VERIFICATION

## GOAL
Run a real, end-to-end live verification of the full application pipeline (document ingestion -> concept extraction -> Sticky Zero-Cost YouTube Engine -> SQLite cache -> SSE progressive stream -> Reels feed output) against the live running Express server (`server.ts`), measure real latency, **prove the exact source of every fetched video**, and **verify that YouTube was strictly prioritized**—**without modifying any production frontend or backend logic**.

---

## GUARDRAILS
1. **NO PRODUCTION CODE EDITS:** Do NOT modify `src/*`, `server/modules/*`, `server.ts`, or `package.json` dependencies.
2. **CLEANUP:** If you create a temporary verification script (e.g., `scripts/e2e-live-verify.ts`), keep it isolated under `scripts/` and verify `npm run lint` and `npm run build` still pass.
3. **REAL EGRESS TEST:** Run with `YOUTUBE_DISCOVERY_MODE=zero_cost_only` so we verify 100% zero-cost operation (`0` official `YOUTUBE_API_KEY` calls).

---

## WHAT TO EXECUTE AND MEASURE

Start the Express server locally (or use the running instance on `PORT` / `3000`) and run an automated end-to-end probe performing the following **3 live runs**:

### Run 1: Cold-Start Real Document Upload, Source Provenance & YouTube Priority Audit
1. Authenticate (register or log in a temporary test user via `/api/v1/auth/*` and capture session cookies + CSRF token if required).
2. Submit a realistic multi-concept study document (upload a generated minimal PDF buffer containing 2 pages of real technical/educational text — e.g., Page 1: *Binary Search & Time Complexity*, Page 2: *HTTP REST APIs & Status Codes* — via the exact same PDF upload endpoint used by `SourceComposer.tsx`).
3. Open the real SSE stream (`POST /api/v1/sessions/:id/progressive-stream`) and record timestamps for EVERY SSE event until `completed`:
   * Time to `context_lock` (ms)
   * Time to first `page_extracted` (ms)
   * **Time to First Video (`videos_discovered`) (ms)**
   * Total stream duration until `completed` (ms)
   * Capture ALL `provider_failover` events (if any occurred).
4. **Exact Video Source & Priority Trace (CRITICAL):** For EVERY sub-concept and EVERY discovered reel in the stream, record and verify:
   * `pageNumber`, `subConceptTitle`, `provider` (`YOUTUBE`, `DAILYMOTION`, `PEERTUBE`, `WIKIMEDIA`).
   * **Exact Origin / Engine Source:** Was it fetched from `YouTube via youtubei.js (InnerTube)`, `YouTube via Invidious`, `YouTube Official Data API v3`, `SQLite discovery_query_cache`, `Dailymotion`, `PeerTube`, or `Wikimedia`?
   * **Attempt Order & Escalation Metadata:** Confirm the exact provider attempt sequence per concept, `tiersAttempted` (`1..4`), `winningTier`, and `retryPass` (`1` vs `2`).
   * Video details: `externalVideoId`, `channelTitle`, `title`, `durationSeconds`, `matchScore`, `embedUrl`, and confirmation of `oEmbed` pass + persistence in SQLite `videos` and `discovery_query_cache`.
   * **Strict YouTube Priority Verification:**
     * Confirm whether YouTube was queried **FIRST** for 100% of extracted sub-concepts.
     * Calculate exact percentage of final Reels from `YOUTUBE` vs non-YouTube fallback providers.
     * Confirm that `Dailymotion`, `PeerTube`, and `Wikimedia` were **NEVER called** for concepts where YouTube returned qualifying results.
     * Confirm that `0` official YouTube Data API v3 quota units were consumed (`provider_quota_ledger`).
     * If ANY non-YouTube video appeared in Run 1, explicitly explain the exact reason (e.g., all 4 YouTube escalation tiers + Pass 2 exhausted with 0 qualified videos, OR hard block on InnerTube + Invidious).

### Run 2: Warm-Cache Repeat Run (Same Document / Concepts)
1. Trigger a second session with the **same document content** immediately after Run 1.
2. Measure:
   * Time to First Video (ms) and Total stream duration (ms).
   * Confirm exact source for Run 2 reels (`SQLite discovery_query_cache` hit rate vs live upstream calls).

### Run 3: Chaos Failover Check (`SIMULATE_INNERTUBE_BLOCK=true`)
1. Run one fresh, uncached concept query with `SIMULATE_INNERTUBE_BLOCK=true` and `YOUTUBE_DISCOVERY_MODE=zero_cost_only`.
2. Measure and report:
   * Did `youtubei.js` short-circuit immediately without wasting Tiers 2–4?
   * Exact failover path taken (`InnerTube [blocked] -> Invidious -> Dailymotion -> PeerTube -> Wikimedia`) and which exact source delivered the final videos.
   * Total failover latency (ms) and confirmation that the SSE stream completed cleanly without hanging or throwing.

---

## FINAL REPORT FORMAT (OUTPUT IN CHAT)
Reply with a concise Markdown report containing:
1. **YouTube Priority & Source Verdict (Executive Summary):**
   * **Did YouTube get strict first priority?** (`YES / NO` with evidence).
   * **Exact Source Breakdown Table:** Count & percentage of reels per exact origin (`InnerTube / youtubei.js`, `Invidious`, `Official YouTube API`, `SQLite Cache`, `Dailymotion`, `PeerTube`, `Wikimedia`).
   * **Official YouTube Quota Consumed:** Exact units (`0` expected).
2. **Run 1 (Cold Start) Metrics Table:** Time to `context_lock`, Time to First Video, Total Duration, Total Reels Returned, Escalation Tiers & Pass 2 triggers, and SQLite Persistence Check.
3. **Detailed Per-Video Provenance Table (All or top 6–8 Reels):**
   `subConceptTitle` | `provider` | `exactEngineSource` | `winningTier / retryPass` | `channelTitle` | `externalVideoId` | `title` | `matchScore` | `durationSeconds`
4. **Run 2 (Warm Cache) Comparison:** Cold vs Warm latency comparison and confirmed cache hit source.
5. **Run 3 (Chaos Failover) Result:** Exact failover trace, winning fallback source, latency, and clean-completion confirmation.
6. **Bottlenecks & Observations:** Any slow step (LLM extraction vs video discovery, oEmbed latency, Invidious timeouts) worth optimizing next.