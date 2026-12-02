# EduScroll — Master Traceability Matrix

Maps core user-approved requirements (`Stage 03`) through architecture (`Stage 04–07`) to Stage 15 workspace modules and automated tests.

| Req / Rule | Summary | Module / API | Stage 15 File | Verification |
|---|---|---|---|---|
| `REQ-F-001`–`003`, `DEC-019`, `DEC-032` | First-party auth, 15m access / 14d rotating refresh, family reuse revocation | `MOD-002` / `API-001`–`011` | `server/modules/identity.ts` | Unit + Browser E2E |
| `REQ-F-004`–`005`, `DEC-007`, `DEC-010`, `DEC-017`, `DEC-020` | PDF (`<=10MB`, `<=50p`, RAM-only, garble check) & SSRF-safe URL + Sample presets | `MOD-003` / `API-012`–`018` | `server/modules/sources.ts` | Unit + Browser E2E |
| `REQ-F-006`–`008`, `DEC-018`, `DEC-037`–`039` | Server-side Gemini structured analysis, 3-band chunking, nonce defense, Zod validation | `MOD-004` / `API-019` | `server/modules/ai-analysis.ts` | Unit + Live Gemini E2E |
| `REQ-F-009`–`011`, `DEC-004`, `DEC-011`, `DEC-021`, `DEC-029` | YouTube discovery, 24h cache, `<=4` queries, AR→EN fallback, `30s–480s` gate, quota breaker | `MOD-005` | `server/modules/video-discovery.ts` | Unit + Adapter Tests |
| `REQ-F-012`–`014`, `DEC-005`, `DEC-043`–`045` | Deterministic `S_base` + bounded `Δ_fb ∈ [-0.12, +0.08]` + greedy diversity + tie-breaker | `MOD-006` | `src/shared/contracts.ts` | Unit (`ranking.test.ts`) |
| `REQ-F-015`–`017`, `DEC-006`, `DEC-033`, `DEC-046`–`047` | Source-centric session feed, `202` async polling, concept filters, retry & refresh cooldown | `MOD-007` / `API-020`–`026` | `server/modules/sessions.ts`, `src/components/StudySessionView.tsx` | Integration + Browser E2E |
| `REQ-F-018`–`019`, `DEC-027`, `DEC-036` | Single-row Like/Dislike/Complete/Skip feedback + embedded `viewerState` | `MOD-008` / `API-027`–`029` | `server/modules/feedback.ts`, `src/components/VideoCard.tsx` | Unit + Integration |
| `REQ-F-020`–`021`, `DEC-009`, `DEC-026` | Independent Saved Library surviving source/session hard deletion | `MOD-009` / `API-030`–`032` | `server/modules/library.ts`, `src/components/SavedLibraryView.tsx` | Integration (`store.test.ts`) |
| `REQ-NF-005`, `DEC-008`, `DEC-052` | Full English (LTR) + Arabic (RTL) UI, logical CSS, BiDi isolation | Frontend + `i18n.ts` | `src/shared/i18n.ts`, `src/App.tsx` | Browser E2E (EN + AR) |
| `DEC-022`, `BR-008` | Click-to-load `youtube-nocookie.com` embed + external fallback link | Frontend | `src/components/VideoCard.tsx` | Code + Component Review |
| `DEC-035`, `API-033`–`034` | Idempotency keys & live/ready health probes | `MOD-001` / `server.ts` | `server/store.ts`, `server.ts` | Integration + HTTP Check |
