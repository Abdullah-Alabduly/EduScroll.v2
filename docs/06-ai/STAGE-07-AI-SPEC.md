# Stage 07 — AI Architecture & Recommendation Pipeline Specification

**Status:** `AUTONOMOUSLY APPROVED`  
**Modules:** `MOD-004` (`ai-analysis`), `MOD-005` (`video-discovery`), `MOD-006` (`ranking`)  
**Traceability:** `REQ-F-006`–`REQ-F-016`, `BR-003`–`BR-014`, `DEC-004`, `DEC-005`, `DEC-010`, `DEC-011`, `DEC-018`, `DEC-021`, `DEC-029`, `DEC-037`–`DEC-048`

## 1. Eight-Phase Processing Pipeline

1. **Ingress Validation (`AIC-001`):** Enforce `<=10MB` & `<=50p` PDF or SSRF-safe public URL.
2. **Ephemeral Extraction & NFC Normalization (`AIC-002`–`004`):** Extract text via `pdfjs-dist` (RAM-only, immediately discarded) or `linkedom` + `@mozilla/readability`; normalize Unicode NFC; reject `<150` meaningful chars (`EXC-004`) or Arabic garbled glyph corruption (`EXC-010`).
3. **Language Detection (`AIC-005`):** Compute Arabic Unicode block ratio (`\u0600-\u06FF`, `\u0750-\u077F`, `\u08A0-\u08FF`) vs. Latin scripts -> classify `en`, `ar`, or `mixed`.
4. **Bilingual Hybrid Chunking & Stratified 3-Band Bounding (`AIC-006`–`007`):**
   - Chunk targets: `1,200` chars (EN) / `950` chars (AR) with sentence-boundary preservation.
   - Stratified 3-band selector caps prompt input at `12,000` chars (first 40%, middle 30%, ending 30% of document chunks) so conclusions and definitions are never silently truncated.
5. **Prompt-Injection Defense & Structured Semantic Analysis (`AIC-008`–`011`, `AI-PROMPT-001`, `AI-SCH-001`):**
   - Wrap untrusted source text inside per-request cryptographic nonce XML tags (`<study_source_{nonce}>...</study_source_{nonce}>`).
   - Invoke `@google/genai` (`gemini-4-hydrogen`, `responseMimeType: "application/json"`, strict `responseSchema`, zero tools).
   - Validate response with Zod `AI-SCH-001`: `summary`, `topic`, `subtopics[]`, `concepts[]`, `keywords[]`, `learningObjectives[]`, `difficulty`, `language`, `searchQueries[]` (3 primary queries + 1 optional English query for Arabic sources).
   - Max 1 automated JSON repair attempt on schema failure.
6. **Quota-Guarded Video Discovery (`AIC-012`–`017`):**
   - `24h` normalized query cache (`(provider, normalized_query, language)`).
   - Hard cap `<=4` `search.list` calls per session (`2+1+1` budget).
   - `DEC-011` Arabic fallback: run up to `3` Arabic queries; if `<3` eligible `30s–480s` Arabic videos survive filtering, run `1` reserved English query and tag `isFallbackLanguage: true`.
   - Batch candidate IDs into a single `videos.list` call (`contentDetails`, `statistics`, `status`, `snippet`).
   - Hard filter: `durationSeconds ∈ [30, 480]`, `embeddable === true`, `privacyStatus === 'public'`, non-live, educational relevance guard.
   - `provider_quota_ledger` circuit breaker: `>=80%` daily budget enables conservation mode (max 2 queries); `>=95%` enforces cache-only mode.
7. **Batched Relevance Scoring (`AIC-018`–`019`, `AI-PROMPT-005` / Lexical Fallback `DEC-042`):**
   - Optional single batched LLM scoring call (`AI-SCH-005`) or automatic zero-AI deterministic lexical/concept overlap scorer (`DEC-042`) when budget/latency dictates.
8. **Deterministic Composite Ranking, Bounded Feedback & Greedy Diversity (`AIC-020`–`023`):**
   - Base score (`S_base ∈ [0, 1]`):
     `S_base = 0.38*F_rel + 0.20*F_cov + 0.16*F_dur + 0.12*F_lang + 0.08*F_edu + 0.06*F_fresh`
   - `DEC-004` duration curve `F_dur(d)`:
     - `60 <= d <= 300` -> `1.00`
     - `30 <= d < 60` -> linear `0.65 -> 0.85`
     - `300 < d <= 480` -> linear `0.85 -> 0.60`
     - outside `[30, 480]` -> hard excluded
   - `DEC-005` user feedback adjustment (`Δ_fb ∈ [-0.1200, +0.0800]`):
     - `DISLIKE` on candidate video -> hard excluded.
     - Channel affinity (`LIKE`/`COMPLETED` vs `DISLIKE`/`SKIP` across user history) with `60-day` exponential decay `exp(-ageDays / 60)` and Bayesian shrinkage `n / (n + 2)` -> `[-0.06, +0.05]`.
     - Duration band affinity -> `[-0.03, +0.03]`.
     - Repeated skip penalty on candidate (`skipCount > 0 && !isCompleted`) -> `-min(0.03, skipCount * 0.015)`.
     - Cold start (no feedback history) -> `Δ_fb = 0.0000`.
   - Final score: `S_final = clamp(S_base + Δ_fb, 0, 1)`.
   - Minimum relevance floor: drop candidates with `F_rel < 0.45` (unless zero candidates survive, in which case surface honest empty/partial state).
   - Greedy diversity pass on Top 10: max `2` videos per channel, max `3` videos per primary concept.
   - Total-order deterministic tie-breaker: `S_final DESC`, `|durationSeconds - 180| ASC`, `videoId ASC`.
