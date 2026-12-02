# Stage 10 — Backend Implementation Architecture & Engineering Plan

**Status:** `AUTONOMOUSLY APPROVED`  
**Target Production Blueprint:** NestJS + TypeScript Modular Monolith + Prisma ORM + PostgreSQL 16 + `pg-boss`  
**Sandbox Execution Bridge (Stage 15, `DEC-054`):** Express (`server.ts`) enforcing the exact `MOD-001`–`MOD-009` module boundaries, REST `/api/v1` contracts, and relational invariants.

## 1. Modular Monolith Dependency Graph (`MOD-001`–`MOD-009`)
- `MOD-001 shared`: UUIDv7, Zod schemas, error envelope, correlation ID, structured redacted logger, SSRF validator, rate limiter.
- `MOD-002 identity`: First-party auth (`scrypt` / `Argon2id`), HMAC-signed access tokens (`15m`), rotating SHA-256 refresh token families (`14d`), reuse revocation, user profile & password hygiene (`API-001`–`011`).
- `MOD-003 sources`: PDF upload validation (`<=10MB`, `<=50p`, `%PDF-`, RAM-only `pdfjs-dist`, Arabic garble guard), SSRF-safe URL extraction (`linkedom` + `@mozilla/readability`), curated sample preset launcher (`API-012`–`018`).
- `MOD-004 ai-analysis`: `AiAnalysisProvider` port + `GeminiAnalysisAdapter` (`@google/genai`, `gemini-4-hydrogen`, nonce prompt fencing, `AI-SCH-001` / `AI-SCH-005` Zod validation, max 1 repair retry, `API-019`).
- `MOD-005 video-discovery`: `VideoProvider` port + `YouTubeDataApiAdapter` (`24h` query cache, `<=4` calls/session, `DEC-011` AR→EN fallback, batched `videos.list`, `provider_quota_ledger` 80%/95% circuit breaker).
- `MOD-006 ranking`: Pure deterministic scorer (`S_base`, `DEC-004` duration curve, `DEC-005` bounded `Δ_fb ∈ [-0.12, +0.08]`, `0.45` relevance floor, greedy diversity, total-order tie-breaker).
- `MOD-007 sessions`: Study session lifecycle orchestration, async background pipeline, stage-aware retry (`DEC-046`), `15m` refresh cooldown (`DEC-047`), concept filtering, opaque cursor pagination (`API-020`–`026`).
- `MOD-008 feedback`: Single-row `user_video_feedback` upsert (`DEC-027`, `LIKE`/`DISLIKE` mutual exclusion, watch/skip/completion signals) (`API-027`–`029`).
- `MOD-009 library`: Independent `saved_videos` CRUD preserving `preserved_source_title` and `preserved_topic_label` on source/session hard deletion (`DEC-009`, `API-030`–`032`).
- Health Probes: `GET /api/v1/health/live` (`API-033`) and `GET /api/v1/health/ready` (`API-034`).

## 2. Invariant Enforcement
- **Ownership Isolation:** Every source, session, feedback, and saved-library query scopes strictly by authenticated `userId` and returns `404` on cross-user access to avoid resource existence leaks.
- **Idempotency (`DEC-035`):** `POST /api/v1/sources/*` accepts optional `Idempotency-Key` header (stored per `(userId, key)` with `24h` TTL) returning the original `202` payload on duplicate retry.
- **No Raw PDF Persistence (`DEC-017`):** `multer.memoryStorage()` parses PDF bytes in memory and discards the buffer before the HTTP request finishes.
