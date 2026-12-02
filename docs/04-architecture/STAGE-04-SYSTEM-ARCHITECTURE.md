# Stage 04 — System & Software Architecture

**Status:** `USER APPROVED`  
**Artifacts:** All 18 `ART-04-*` artifacts (`ARCH-OVERVIEW` through `IMPLEMENTATION-READINESS`)  
**Decisions:** `DEC-012`–`DEC-022`

## 1. Architectural Style & Approved Production Stack
- **Style (`DEC-012`):** Modular Monolith with 9 strictly bounded domain modules (`MOD-001`–`MOD-009`), avoiding premature microservices overhead for a 5-person team.
- **Frontend Blueprint (`DEC-013`):** Next.js App Router + React + TypeScript + `next-intl` (EN LTR + AR RTL).
- **Backend Blueprint (`DEC-014`):** NestJS + TypeScript Modular Monolith.
- **Persistence & Queue (`DEC-015`, `DEC-016`):** PostgreSQL 16 + Prisma ORM + PostgreSQL-backed `pg-boss` job queue (Redis/BullMQ explicitly deferred to Phase 2).
- **Hosting Strategy (`OQ-019`, `OQ-020`):** Monorepo deployed on Single-VPS Docker Compose (or cost-controlled PaaS).

## 2. Module Boundaries (`MOD-001`–`MOD-009`)
| Module | Responsibility |
|---|---|
| `MOD-001 shared` | UUIDv7, schemas, error catalog, correlation ID, SSRF guard, rate limiting, redacted logging |
| `MOD-002 identity` | First-party auth (`DEC-019`), password hashing, access/refresh cookies, token family revocation |
| `MOD-003 sources` | Ephemeral RAM PDF extraction (`pdfjs-dist`, `DEC-017`), SSRF-safe URL scraping (`linkedom` + `@mozilla/readability`, `DEC-020`), sample presets |
| `MOD-004 ai-analysis` | `AiAnalysisProvider` port + server-side Gemini adapter + Zod validation (`DEC-018`) |
| `MOD-005 video-discovery` | `VideoProvider` port + YouTube Data API v3 adapter + `24h` query cache (`DEC-021`) + quota ledger |
| `MOD-006 ranking` | Pure zero-I/O deterministic scorer (`DEC-004`, `DEC-005`, diversity & tie-breaking) |
| `MOD-007 sessions` | Async study session orchestration, polling state machine, concept filtering, retry/refresh |
| `MOD-008 feedback` | Single-row learner feedback signals (`LIKE`/`DISLIKE`/`COMPLETED`/`SKIP`) |
| `MOD-009 library` | Independent Saved Videos library surviving source/session deletion (`DEC-009`) |

## 3. Architectural Security & Playback Decisions
- **Ephemeral PDFs (`DEC-017`):** PDF buffers exist only in RAM during `pdfjs-dist` extraction and are discarded immediately; zero disk/object storage of user PDFs.
- **Privacy-Enhanced Embeds (`DEC-022`):** Click-to-load `youtube-nocookie.com/embed/{id}` iframe with direct external YouTube fallback link (`BR-008`).
- **Server-Only Credentials (`DEC-018`):** AI and video provider keys never touch the browser.
