# EduScroll — Master Implementation Roadmap & Sprint Plan (Stage 14)

**Status:** `AUTONOMOUSLY APPROVED`  
**Team Context (`FACT-014`):** 5-person Software Engineering team, ~12-month graduation project timeline, constrained infrastructure budget.

| Phase / Sprint | Duration | Scope & Deliverables | Exit Criteria |
|---|---|---|---|
| **Sprints 1–2: Foundation & Identity** | Weeks 1–4 | Monorepo setup, PostgreSQL + Prisma schema (16 tables + `pgboss`), `MOD-001` shared + `MOD-002` auth (`API-001`–`011`), EN/AR shell & RTL design tokens. | Auth E2E passing, refresh rotation reuse test green. |
| **Sprints 3–4: Source Ingestion** | Weeks 5–8 | `MOD-003` PDF RAM extractor (`pdfjs-dist`), SSRF-safe URL extractor (`linkedom`/`Readability`), Arabic garble guard, sample presets (`API-012`–`018`). | 50-page PDF, SSRF block, and garble tests green. |
| **Sprints 5–6: AI Analysis & Discovery** | Weeks 9–12 | `MOD-004` Gemini adapter + nonce defense + `AI-SCH-001` repair, `MOD-005` YouTube adapter + 24h cache + `DEC-011` AR fallback + quota circuit breaker. | Golden AI eval suite + quota breaker tests green. |
| **Sprints 7–8: Ranking, Sessions & Library** | Weeks 13–16 | `MOD-006` deterministic scorer + `DEC-005` feedback, `MOD-007` async worker & polling, `MOD-008` feedback, `MOD-009` independent Saved Library (`DEC-009`). | Full source-to-feed-to-saved-survival flow green. |
| **Sprints 9–10: Hardening & Beta Prep** | Weeks 17–20 | Accessibility & RTL QA audit, Docker Compose VPS staging deploy, observability, encrypted backups, internal dogfooding. | Staging health probes green; zero P0/P1 defects. |
| **Sprints 11–12: Closed Beta & Launch** | Weeks 21–24 | Stage 16 closed student beta (EN + AR cohorts), relevance & UX tuning, Stage 17 production launch & thesis defense packaging. | Beta validation KPIs evaluated; launch sign-off. |

*Note: In this AI Studio engineering workspace, Stage 15 implements a complete, runnable MVP covering Sprints 1–8 core capabilities end-to-end inside the sandbox runtime (`DEC-054`).*
