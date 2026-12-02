# Stage 16 — Beta Testing & Product Validation Plan

**Status:** `PLANNED — NOT EXECUTED YET`  
**Honesty Notice:** Zero real-user beta sessions, surveys, or interviews have been conducted in this workspace. All metrics below are validation targets to execute with real university learners before graduation/launch.

## 1. Beta Cohort Design (EN + AR Bilingual)
- **Cohort A (English Primary):** 15–20 undergraduate STEM/humanities students submitting lecture PDFs and Wikipedia/MDN articles.
- **Cohort B (Arabic Primary / Bilingual):** 15–20 Arabic-speaking students testing Arabic Wikipedia articles, Arabic lecture PDFs (including `EXC-010` garbled-font edge cases), and `DEC-011` Arabic→English fallback transparency.

## 2. Measurable Validation Hypotheses (Linked to Stage 02 `ART-02-VAL-PLAN`)
| Hypothesis | Target Metric | Measurement Method | Current Status |
|---|---|---|---|
| Concise duration window (`DEC-004`, 1–5 min sweet spot) improves study completion | `>= 60%` clip completion rate | `user_video_feedback.is_completed` telemetry | NOT TESTED |
| Concept-matched ranking reduces distraction vs. open YouTube search | `>= 70%` Helpful (`LIKE`) ratio among rated clips | `user_video_feedback.reaction` | NOT TESTED |
| Arabic RTL usability matches English LTR parity | Zero P0/P1 RTL layout or BiDi comprehension defects | Moderated usability checklist | Automated RTL layout PASS; live user testing NOT TESTED |
| Independent Saved Library (`DEC-009`) supports exam revision | Learners retrieve saved clips after deleting old sessions | Post-beta interview + event log | Unit-tested PASS; live user testing NOT TESTED |

## 3. Beta Prerequisites
1. Configure a live `YOUTUBE_API_KEY` with approved daily quota in the staging environment.
2. Provision PostgreSQL 16 + Prisma production schema (`Stage 05` / `Stage 11`) on staging VPS with TLS.
3. Recruit consented student testers and run a 2-week guided study period.
