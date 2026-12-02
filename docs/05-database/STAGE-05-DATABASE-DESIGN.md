# Stage 05 — Database Design, Schema & Data Governance

**Status:** `USER APPROVED`  
**Artifacts:** All 24 `ART-05-*` artifacts  
**Decisions:** `DEC-023`–`DEC-029`, `OQ-024`–`OQ-026`, `ISS-004`

## 1. Schema Architecture & Core Decisions
- **Engine & ORM:** PostgreSQL 16 (`public` schema for 16 normalized domain tables + `idempotency_keys`; isolated `pgboss` schema for background jobs) managed via Prisma ORM (`DEC-015`).
- **Primary Keys (`DEC-023`):** UUIDv7 across all domain entities for chronological index locality.
- **Deletion Policy (`DEC-024`, `DEC-026`):** Hard-delete default for deleted sources/sessions, paired with `saved_videos.origin_session_id ON DELETE SET NULL` and `saved_videos.video_id ON DELETE RESTRICT` so explicitly bookmarked videos survive source deletion (`DEC-009`).
- **Canonical Video Deduplication (`DEC-025`):** Global `videos` table keyed by `(provider, external_video_id)` referenced by per-session `feed_recommendations`.
- **Single-Row Feedback (`DEC-027`):** `user_video_feedback` keyed by unique `(user_id, video_id)` storing `reaction (NONE|LIKE|DISLIKE)`, `is_completed`, `watch_count`, and `skip_count` — structurally enforcing `LIKE`/`DISLIKE` mutual exclusion.
- **1:1 Extracted Content (`DEC-028`):** `extracted_contents` linked 1:1 to `study_sources` with NFC-normalized text and SHA-256 `content_hash`.
- **Quota Ledger (`DEC-029`):** Persistent `provider_quota_ledger` tracking daily YouTube API unit usage with `80%` conservation and `95%` cache-only circuit breakers.
- **Idempotency Keys (`ISS-004` / `DEC-035`):** Additive `idempotency_keys` table storing `(user_id, key, status_code, payload, expires_at)`.

## 2. Normalized Domain Tables (16 Core + 1 Additive)
1. `users`
2. `refresh_tokens` (SHA-256 hash + `token_family_id` reuse detection)
3. `sample_source_presets`
4. `study_sources`
5. `extracted_contents` (1:1)
6. `study_sessions`
7. `source_analyses`
8. `source_concepts`
9. `search_query_plans`
10. `videos` (global canonical metadata)
11. `feed_recommendations`
12. `user_video_feedback` (single-row per user+video)
13. `saved_videos` (survives origin deletion)
14. `discovery_query_cache` (24h TTL)
15. `provider_quota_ledger`
16. `audit_events`
17. `idempotency_keys` (additive from Stage 06 `ISS-004`)

## 3. Approved Retention & TTL Defaults (`OQ-024`–`026`)
| Artifact | Retention / TTL |
|---|---|
| Access token | `15 minutes` |
| Refresh token | `14 days` (revoked rows purged after `7 days`) |
| Idempotency keys | `24 hours` |
| Normalized query discovery cache | `24 hours` |
| Unreferenced cached video metadata | `30 days` |
| `pgboss` completed job archive | `7 days` |
| `provider_quota_ledger` history | `90 days` |
