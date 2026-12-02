# Stage 11 — Infrastructure, DevOps & Deployment Architecture

**Status:** `AUTONOMOUSLY APPROVED`  
**Decision Reference:** `DEC-016`, `DEC-055`, `OQ-019`, `FACT-014`

## 1. MVP Production Topology (Single-VPS Docker Compose)
Designed for a 5-person software engineering team with a graduation-project budget and zero cloud lock-in:
- **Reverse Proxy:** Caddy 2 with automatic Let's Encrypt TLS 1.3, HSTS, security headers, and `/api/*` → NestJS / `/*` → Next.js routing.
- **Web Container:** Next.js standalone production server (`NODE_ENV=production`).
- **API + Worker Container:** NestJS modular monolith running HTTP API + in-process `pg-boss` worker pool (splittable into dedicated worker replica in Phase 2 with zero code rewrite).
- **Database Container:** PostgreSQL 16 with `public` (16 domain tables) and `pgboss` (queue tables) schemas on persistent SSD volume.

## 2. CI/CD Pipeline & Quality Gates
1. `lint & typecheck` (`tsc --noEmit`)
2. `unit & integration tests` (`tsx --test` / Vitest + Prisma test schema)
3. `dependency audit` (`bun audit` / `npm audit --audit-level=high`)
4. `container build` (multi-stage non-root Node 22 Alpine images)
5. `zero-downtime deploy` (`prisma migrate deploy` + rolling container restart + `/api/v1/health/ready` gate)

## 3. Backups, Retention & Runbooks
- **Daily Backups:** Automated `pg_dump --format=custom` encrypted with `age` to off-box S3-compatible storage (14-day daily + 4-week weekly retention).
- **TTL Sweeper Jobs (`OQ-024`–`026`):** Daily scheduled cleanup purging expired refresh tokens (`>7d` post-revocation), expired query caches (`>24h`), stale video metadata (`>30d` unreferenced), `pgboss` archive (`>7d`), and quota ledger entries (`>90d`).
- **Incident Runbooks:**
  - *YouTube Quota Exhausted (`>=95%`):* System automatically switches to cache-only mode (`DEC-029`); operator inspects `provider_quota_ledger` and waits for Pacific midnight quota reset.
  - *Gemini Timeout / Schema Spike:* Automated 1-retry repair + lexical relevance fallback (`DEC-042`); verify `GEMINI_API_KEY` quota and latency logs.
