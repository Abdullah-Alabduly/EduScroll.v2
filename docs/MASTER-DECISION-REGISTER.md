# EduScroll — Master Decision Register

Records all authoritative engineering decisions across Stages 01–15. Decisions `DEC-001`–`DEC-036` are **USER APPROVED**; decisions `DEC-037`–`DEC-060` are **AUTONOMOUSLY APPROVED** under granted full autonomous execution authority.

| ID | Stage | Decision Summary | Authority |
|---|---|---|---|
| DEC-001 | 01 | EduScroll core mission: source-to-micro-video educational discovery, zero entertainment feed. | USER APPROVED |
| DEC-002 | 01 | Persist video metadata and recommendation records only; never host or re-encode video files. | USER APPROVED |
| DEC-003 | 01 | Strict engineering traceability and Reality & Honesty discipline (zero fabricated data). | USER APPROVED |
| DEC-004 | 02 | Video duration gate: hard `30s–480s` (`8m`), preferred `60s–300s` (`1–5m`); soft-penalized outside sweet spot. | USER APPROVED |
| DEC-005 | 02 | Deterministic user feedback ranking: `DISLIKE` excludes; bounded channel/duration/skip adjustments `Δ_fb ∈ [-0.12, +0.08]`. | USER APPROVED |
| DEC-006 | 02 | Source-centric Study Session feed + Recent Sessions + Saved Library. | USER APPROVED |
| DEC-007 | 02 | Input scope: Digital PDFs (`<=10MB`, `<=50p`) + public HTTP/HTTPS URLs; OCR/paywalls out of MVP. | USER APPROVED |
| DEC-008 | 03 | Full English (`LTR`) + Arabic (`RTL`) UI and educational content localization from day one. | USER APPROVED |
| DEC-009 | 03 | Saved videos survive source/session deletion (`ON DELETE SET NULL` + preserved title/topic snapshots). | USER APPROVED |
| DEC-010 | 03 | Minimum `150` meaningful extracted characters; reject garbled/unreadable PDFs (`EXC-010`). | USER APPROVED |
| DEC-011 | 03 | Arabic source discovery runs `ar` queries first; if `<3` eligible clips, trigger `1` `en` fallback query + language badge. | USER APPROVED |
| DEC-012 | 04 | Modular Monolith architecture (`MOD-001`–`MOD-009`) avoiding premature microservices. | USER APPROVED |
| DEC-013 | 04 | Target production frontend: Next.js App Router + React + TypeScript + `next-intl`. | USER APPROVED |
| DEC-014 | 04 | Target production backend: NestJS + TypeScript Modular Monolith. | USER APPROVED |
| DEC-015 | 04 | Target production ORM: Prisma ORM on PostgreSQL 16. | USER APPROVED |
| DEC-016 | 04 | Target async job queue: PostgreSQL-backed `pg-boss` (Redis/BullMQ deferred to Phase 2). | USER APPROVED |
| DEC-017 | 04 | Ephemeral in-memory PDF extraction via `pdfjs-dist`; raw PDF buffer discarded immediately after extraction. | USER APPROVED |
| DEC-018 | 04 | Server-side AI calls behind `AiAnalysisProvider` port + strict Zod validation; zero client API keys. | USER APPROVED |
| DEC-019 | 04 | First-party auth with strong password hashing, short-lived access token (`15m`), rotating refresh cookie (`14d`). | USER APPROVED |
| DEC-020 | 04 | SSRF-hardened URL extraction (`undici`/fetch DNS IP validation + `linkedom` + `@mozilla/readability`). | USER APPROVED |
| DEC-021 | 04 | `24h` normalized query discovery cache to protect YouTube Data API daily quota. | USER APPROVED |
| DEC-022 | 04 | Click-to-load `youtube-nocookie.com` iframe embeds with external YouTube fallback link (`BR-008`). | USER APPROVED |
| DEC-023 | 05 | UUIDv7 primary keys across domain tables for chronological sortability and index locality. | USER APPROVED |
| DEC-024 | 05 | Hard-delete default for user-deleted sources/sessions with `DEC-009` saved-library preservation. | USER APPROVED |
| DEC-025 | 05 | Global canonical `videos` table + per-session `feed_recommendations` join records. | USER APPROVED |
| DEC-026 | 05 | `saved_videos.origin_session_id ON DELETE SET NULL`, `saved_videos.video_id ON DELETE RESTRICT`. | USER APPROVED |
| DEC-027 | 05 | Single-row `user_video_feedback` per `(user_id, video_id)` enforcing `LIKE`/`DISLIKE` mutual exclusion. | USER APPROVED |
| DEC-028 | 05 | 1:1 `extracted_contents` per source with NFC normalization and SHA-256 content hash. | USER APPROVED |
| DEC-029 | 05 | Persistent `provider_quota_ledger` with `80%` conservation and `95%` cache-only circuit breakers. | USER APPROVED |
| DEC-030 | 06 | `/api/v1` URI versioning and `{ data, pagination?, meta: { correlationId } }` envelope. | USER APPROVED |
| DEC-031 | 06 | Opaque cursor pagination across sessions, recommendations, and saved library. | USER APPROVED |
| DEC-032 | 06 | Refresh token rotation with `token_family_id` reuse detection revoking compromised families. | USER APPROVED |
| DEC-033 | 06 | Asynchronous session processing (`202 Accepted`) with `2s` client polling (`API-022`). | USER APPROVED |
| DEC-034 | 06 | Bilingual EN/AR error catalog (`code`, `messageKey`, `localizedMessage`, `details`, `correlationId`). | USER APPROVED |
| DEC-035 | 06 | `idempotency_keys` table for safe submission retries (`Idempotency-Key` header). | USER APPROVED |
| DEC-036 | 06 | Embedded `viewerState` (`isSaved`, `reaction`, `isCompleted`, `watchCount`, `skipCount`) on video items. | USER APPROVED |
| DEC-037 | 07 | Production/sandbox Gemini adapter uses `@google/genai` with `gemini-4-hydrogen` structured JSON output, zero tools, max 1 repair retry. | AUTONOMOUSLY APPROVED |
| DEC-038 | 07 | Bilingual hybrid chunking (`1,200` chars EN / `950` chars AR) + stratified 3-band context selection (`<=12,000` chars prompt budget). | AUTONOMOUSLY APPROVED |
| DEC-039 | 07 | 6-level prompt-injection defense using per-request random nonce XML delimiters and strict output Zod schemas (`AI-SCH-001`–`006`). | AUTONOMOUSLY APPROVED |
| DEC-040 | 07 | Hard `<=4` YouTube `search.list` calls per session (`2+1+1` budget: up to 3 primary + 1 AR→EN fallback) + batched `videos.list`. | AUTONOMOUSLY APPROVED |
| DEC-041 | 07 | Exact `DEC-011` trigger: if source language is `ar` and `<3` eligible `30s–480s` Arabic videos survive filtering, execute 1 reserved `en` fallback query and tag `isFallbackLanguage: true`. | AUTONOMOUSLY APPROVED |
| DEC-042 | 07 | Single batched relevance scoring (`AI-PROMPT-005`) with automatic zero-AI deterministic lexical/BM25-like fallback on timeout/budget pressure. | AUTONOMOUSLY APPROVED |
| DEC-043 | 07 | Deterministic `S_base` composite formula: `0.38*F_rel + 0.20*F_cov + 0.16*F_dur + 0.12*F_lang + 0.08*F_edu + 0.06*F_fresh`. | AUTONOMOUSLY APPROVED |
| DEC-044 | 07 | Exact `DEC-005` adjustment: `60-day` exponential decay + Bayesian shrinkage `k=2`, clamped to `[-0.1200, +0.0800]`, cold-start `0.0000`. | AUTONOMOUSLY APPROVED |
| DEC-045 | 07 | Greedy diversity reranking (`<=2` per channel in top 10, `<=3` per concept in top 10) with `0.45` minimum relevance floor and deterministic tie-breaking (`score DESC, durationDelta ASC, videoId ASC`). | AUTONOMOUSLY APPROVED |
| DEC-046 | 07 | Stage-aware retry (`AI_FAILED` skips extraction; `DISCOVERY_FAILED` skips extraction & AI). | AUTONOMOUSLY APPROVED |
| DEC-047 | 07 | Refresh cooldown (`15 minutes`) before re-running external discovery on an active session. | AUTONOMOUSLY APPROVED |
| DEC-048 | 07 | Vector DB / semantic embeddings explicitly deferred to Post-MVP (zero pgvector/Pinecone dependency in MVP). | AUTONOMOUSLY APPROVED |
| DEC-049 | 08 | Editorial Academic Daylight visual system: warm parchment `#F7F8F5` ground, crisp white `#FFFFFF` cards, deep academic teal `#0D7377` primary accent, terracotta `#C85A32` highlight, `Plus Jakarta Sans` + `IBM Plex Sans Arabic` + `IBM Plex Mono`. | AUTONOMOUSLY APPROVED |
| DEC-050 | 08 | Curated open-license onboarding sample presets (`OQ-011`) using stable English & Arabic Wikipedia educational articles (Photosynthesis / البناء الضوئي, Binary Search / البحث الثنائي, Cellular Respiration). | AUTONOMOUSLY APPROVED |
| DEC-051 | 08 | Zero decorative pill tags for static metadata; interactive concept filter tabs use crisp underline/segmented buttons with clear active indicators. | AUTONOMOUSLY APPROVED |
| DEC-052 | 08 | Full CSS logical properties (`ms-`, `me-`, `ps-`, `pe-`, `text-start`, `start-`, `end-`) and explicit per-card BiDi `dir="rtl"|"ltr"` matching content language. | AUTONOMOUSLY APPROVED |
| DEC-053 | 09 | Client state split: React Context for Auth + Locale (`en`/`ar`), lightweight typed API client (`src/lib/api.ts`) with automatic 401 refresh-and-retry, and `2s` polling hook for in-flight study sessions. | AUTONOMOUSLY APPROVED |
| DEC-054 | 10 | Development Runtime Bridge (Stage 15): Execute exact `MOD-001`–`MOD-009` modular monolith boundaries inside Express (`server.ts`) + Vite React 19 SPA backed by local project SQLite (`node:sqlite`, WAL mode, `PRAGMA foreign_keys = ON`, `db/schema.sql` -> `db/eduscroll.dev.sqlite`) for development only; production database (PostgreSQL 16 + Prisma) provisioned at deployment time. | USER APPROVED |
| DEC-055 | 11 | Production MVP deployment target: Single-VPS Docker Compose (Caddy TLS reverse proxy, Next.js web, NestJS API/worker, PostgreSQL 16 with daily `pg_dump` encrypted backup) with clean Phase 2 migration path to managed PaaS. | AUTONOMOUSLY APPROVED |
| DEC-056 | 12 | Cross-context safe cookies: `HttpOnly`, `SameSite=None; Secure; Partitioned` under HTTPS iframe or `SameSite=Lax` on plain HTTP localhost, plus Origin/CSRF header validation (`X-EduScroll-Client: web`) on all state-changing endpoints. | AUTONOMOUSLY APPROVED |
| DEC-057 | 12 | Strict SSRF guard: validate `http:`/`https:` scheme only, resolve DNS via `dns.lookup({ all: true })` and block loopback, RFC1918, CGNAT, link-local (`169.254.0.0/16`), IPv6 ULA/link-local, and cap redirects (`<=3`, re-validating every hop) and response size (`<=2MB`). | AUTONOMOUSLY APPROVED |
| DEC-058 | 13 | Automated verification pyramid: pure domain unit tests (`node:test` via `tsx --test`), persistence/security integration tests, `tsc --noEmit` + Vite build verification, and headless Chromium E2E checks via `playwright-cli` in EN LTR and AR RTL. | AUTONOMOUSLY APPROVED |
| DEC-059 | 15 | Honest Video Provider Degradation: When `YOUTUBE_API_KEY` is unset, NEVER fabricate YouTube videos or IDs; complete real PDF/URL extraction and real Gemini semantic analysis, mark session `PARTIAL_DEGRADED` with explicit `VIDEO_PROVIDER_NOT_CONFIGURED` notice, while also verifying full ranking/playback/library flows via deterministic unit tests and real YouTube API adapter code. | AUTONOMOUSLY APPROVED |
| DEC-060 | 15 | Password hashing uses Node native `crypto.scrypt` (`N=16384, r=8, p=1`, 64-byte key, 16-byte random salt, `timingSafeEqual`) in the sandbox runtime; NestJS production blueprint supports `Argon2id` with identical `PasswordHasher` port interface. | AUTONOMOUSLY APPROVED |
