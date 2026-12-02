# Stage 15 — MVP Implementation & Runtime Mapping

**Status:** `IMPLEMENTED (Sandbox Runtime Bridge — DEC-054)`

## Target Production Blueprint vs. AI Studio Sandbox Runtime

| Layer | Approved Production Blueprint (Stages 04–11) | Stage 15 Live Workspace Runtime | Parity Level |
|---|---|---|---|
| **Backend Architecture** | NestJS Modular Monolith (`MOD-001`–`MOD-009`) | Express + TypeScript Modular Monolith (`server/modules/*`) | Exact module boundaries & `/api/v1` contracts |
| **Frontend** | Next.js App Router + `next-intl` + Tailwind v4 | Vite + React 19 + TypeScript + `src/shared/i18n.ts` + Tailwind v4 | Full EN (LTR) + AR (RTL) UI & BiDi parity |
| **Database** | PostgreSQL 16 + Prisma ORM (16 tables) for production deploy | Local project SQLite (`node:sqlite`, WAL mode, `PRAGMA foreign_keys = ON`, `db/schema.sql` -> `db/eduscroll.dev.sqlite`) for development only | Real SQL foreign keys (`ON DELETE SET NULL` for `DEC-009`, `ON DELETE RESTRICT`, `ON DELETE CASCADE`) & parameterized queries |
| **Async Jobs** | `pg-boss` worker queue | In-process async job runner (`server/modules/sessions.ts`) with `202 Accepted` + `2s` polling | Exact HTTP contract & stage state machine |
| **AI Provider** | Server-side `@google/genai` (`gemini-4-hydrogen`) | Real live server-side `@google/genai` (`gemini-4-hydrogen`) | 100% live implementation |
| **PDF & URL Extraction** | `pdfjs-dist` (RAM-only) + SSRF-safe `linkedom` + `@mozilla/readability` | Real live `pdfjs-dist` + SSRF-safe DNS guard + `linkedom` + `@mozilla/readability` | 100% live implementation |
| **Video Provider** | YouTube Data API v3 (`YouTubeDataApiAdapter`) | Real live `YouTubeDataApiAdapter` when `YOUTUBE_API_KEY` is set; honest `VIDEO_PROVIDER_NOT_CONFIGURED` degraded state when unset (`DEC-059`) | 100% honest, zero fabricated results |
