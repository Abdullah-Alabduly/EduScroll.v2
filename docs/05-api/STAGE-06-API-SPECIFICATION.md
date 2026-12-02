# Stage 06 — REST API Specification & Contracts

**Status:** `USER APPROVED`  
**Artifacts:** All 30 `ART-06-*` artifacts (`API-001`–`API-034`)  
**Decisions:** `DEC-030`–`DEC-036`, `OQ-028`, `OQ-033`, `ISS-004`

## 1. API Design Standards
- **Versioning & Envelope (`DEC-030`):** URI prefix `/api/v1`; uniform response envelope `{ data, pagination?, meta: { correlationId } }` and bilingual error envelope `{ error: { code, messageKey, localizedMessage, details?, correlationId } }` (`DEC-034`).
- **Pagination (`DEC-031`):** Opaque cursor pagination across lists (`sessions`, `recommendations`, `saved`).
- **Authentication & Rotation (`DEC-032`):** `HttpOnly` access (`15m`) + rotating refresh (`14d`) cookies with `token_family_id` reuse detection; CSRF header (`X-EduScroll-Client: web`) + `Origin` check on mutating routes.
- **Async Processing (`DEC-033`):** Source submissions return `202 Accepted` with session ID; clients poll `GET /api/v1/sessions/:id/status` every `2s`.
- **Idempotency (`DEC-035`):** `POST /api/v1/sources/*` honors `Idempotency-Key` header for `24h`.
- **Embedded Viewer State (`DEC-036`):** Every video item embeds `viewerState: { isSaved, reaction, isCompleted, watchCount, skipCount }`.

## 2. Endpoint Inventory (`API-001`–`API-034`)
- **Identity & Account (`MOD-002`):**
  - `POST /api/v1/auth/register` (`API-001`), `POST /api/v1/auth/login` (`API-002`), `POST /api/v1/auth/refresh` (`API-003`), `POST /api/v1/auth/logout` (`API-004`), `GET /api/v1/users/me` (`API-005`), `POST /api/v1/auth/logout-all` (`API-006`), `PATCH /api/v1/users/me` (`API-007`), `POST /api/v1/users/me/password` (`API-008`).
- **Sources (`MOD-003`):**
  - `GET /api/v1/sources/samples` (`API-012`), `POST /api/v1/sources/url` (`API-013`), `POST /api/v1/sources/pdf` (`API-014`), `POST /api/v1/sources/sample` (`API-015`), `GET /api/v1/sources/:sourceId` (`API-016`), `DELETE /api/v1/sources/:sourceId` (`API-018`).
- **AI Analysis & Sessions (`MOD-004`, `MOD-007`):**
  - `GET /api/v1/sessions` (`API-020`), `GET /api/v1/sessions/:sessionId` (`API-021`), `GET /api/v1/sessions/:sessionId/status` (`API-022`), `GET /api/v1/sessions/:sessionId/recommendations` (`API-023`), `POST /api/v1/sessions/:sessionId/retry` (`API-024`), `POST /api/v1/sessions/:sessionId/refresh` (`API-025`), `DELETE /api/v1/sessions/:sessionId` (`API-026`).
- **Feedback (`MOD-008`):**
  - `PUT /api/v1/videos/:videoId/feedback` (`API-027`), `POST /api/v1/videos/:videoId/events` (`API-028`), `GET /api/v1/feedback/summary` (`API-029`).
- **Saved Library (`MOD-009`):**
  - `GET /api/v1/saved-videos` (`API-030`), `PUT /api/v1/saved-videos/:videoId` (`API-031`), `DELETE /api/v1/saved-videos/:videoId` (`API-032`).
- **Health Probes:**
  - `GET /api/v1/health/live` (`API-033`), `GET /api/v1/health/ready` (`API-034`).
