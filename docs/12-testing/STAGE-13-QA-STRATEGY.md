# Stage 13 — Testing Strategy & Quality Assurance

**Status:** `AUTONOMOUSLY APPROVED`  
**Decision Reference:** `DEC-058`

## 1. Automated Verification Pyramid
1. **Pure Domain & AI Pipeline Unit Tests (`src/shared/ranking.test.ts`):**
   - Executed via `npx --yes tsx --test` (`node:test` + `node:assert/strict`).
   - Covers: UUIDv7 uniqueness/format, NFC + Arabic garbled-PDF rejection (`EXC-010`), language detection (`en`/`ar`/`mixed`), hybrid chunking & 3-band bounding (`AI-CH-*`), prompt nonce isolation (`AI-SEC-*`), `DEC-004` duration scoring curve (`30s–480s` boundary & sweet spot), `DEC-005` deterministic feedback (`DISLIKE` exclusion, channel/duration/skip clamp `[-0.12, +0.08]`, cold-start `0.0000`, 60-day decay), `DEC-011` Arabic fallback trigger (`<3` eligible AR clips), `0.45` relevance floor, greedy channel/concept diversity (`<=2` channel, `<=3` concept), and total-order tie-breaking.
2. **Persistence, Auth & Security Integration Tests (`server/store.test.ts`):**
   - Covers: SSRF private/loopback/IPv6 IP blocker (`DEC-057`), `DEC-009` saved-video survival with preserved source/topic snapshot after origin source hard deletion, `DEC-027` single-row feedback mutual exclusion (`LIKE` ↔ `DISLIKE`), `DEC-029` quota circuit breaker (`80%` / `95%`), and `DEC-035` idempotency key replay.
3. **Static & Build Verification:**
   - `npm run lint` (`tsc --noEmit`) + `npm run build` (`vite build`) + `bun audit`.
4. **End-to-End Real Browser Verification (`playwright-cli` on `http://localhost:3000`):**
   - Desktop (`1440x900`) and Mobile (`390x844`) visual and functional verification across English (`LTR`) and Arabic (`RTL`): registration/sign-in, invalid input error handling, submitting an educational source, live async polling to completion, viewing structured AI summary & concepts, Saved Library navigation, and zero console/network `5xx` errors.

## 2. Release Quality Gates (Production Graduation Checklist)
- 100% unit & integration tests passing.
- Zero TypeScript errors, zero Vite bundle errors, zero critical/high vulnerable dependencies without mitigation.
- Zero horizontal overflow in both `dir="ltr"` and `dir="rtl"` at `1440px` and `390px`.
- Honest reporting of unexecuted external tests (e.g., live YouTube quota load testing when `YOUTUBE_API_KEY` is unconfigured).
