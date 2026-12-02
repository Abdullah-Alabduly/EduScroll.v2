# Stage 02 — Product Discovery & Problem Validation

**Status:** `USER APPROVED`  
**Artifacts:** `ART-02-PROBLEM`, `ART-02-PERSONAS`, `ART-02-VALUE-PROP`, `ART-02-MVP-SCOPE`, `ART-02-VAL-PLAN`  
**Decisions:** `DEC-004`, `DEC-005`, `DEC-006`, `DEC-007`

## 1. Problem Definition (`ART-02-PROBLEM`)
Students reading dense lecture PDFs or long online articles frequently turn to video platforms for quick conceptual explanations, but encounter:
1. High query friction (translating dense reading passages into effective search queries).
2. Unbounded video lengths (30–90 minute lectures when a 2–4 minute targeted explanation is needed).
3. Algorithmic distraction (sidebar entertainment feeds pulling learners off task).
4. Language gaps for Arabic-speaking STEM and university learners seeking concise Arabic explanations.

## 2. Target Personas (`ART-02-PERSONAS`)
- **Primary Persona — University Self-Learner (EN / AR Bilingual):** Reviews weekly lecture PDFs and Wikipedia/course articles; needs concise concept explainers mapped to their exact reading before exams.
- **Secondary Persona — Arabic-First STEM Student:** Reads Arabic course material or bilingual slides; prefers Arabic explainers first, with clearly labeled English fallback clips when concise Arabic explanations are scarce.

## 3. Value Proposition & MVP Boundaries (`ART-02-VALUE-PROP`, `ART-02-MVP-SCOPE`)
- **Source-Centric Study Sessions (`DEC-006`):** Every learning feed is anchored to one specific reading source (summary + key concepts + ranked clips). No generic entertainment "For You" home feed.
- **Approved Video Duration Window (`DEC-004`):**
  - Hard boundaries: minimum `30 seconds`, maximum `8 minutes` (`480 seconds`).
  - Preferred sweet spot: `1–5 minutes` (`60–300 seconds`).
  - Relevant clips in `30–59s` or `301–480s` remain eligible with soft ranking weighting.
- **Deterministic Feedback Ranking (`DEC-005`):**
  - Learner feedback (`LIKE`, `DISLIKE`, `COMPLETED`, `SKIP`) adjusts ranking deterministically per user.
  - `DISLIKE` hard-excludes the video; soft preference adjustments are bounded so relevance to the current reading always dominates.
- **Input Scope (`DEC-007`):**
  - Included in MVP: Digital PDFs (`<= 10 MB`, `<= 50` pages), public HTTP/HTTPS webpages, and curated EN/AR onboarding sample URLs (`OQ-008`).
  - Explicitly Out of MVP: OCR for scanned image PDFs, paywalled/authenticated URL scraping, video hosting/downloading, social comments, gamification streaks, and multi-user classrooms.

## 4. Product Validation Plan (`ART-02-VAL-PLAN`)
- Validate hypotheses during closed student beta (Stage 16) using measurable behavioral metrics (session completion, concept relevance rating, clip save rate, and EN/AR usability parity) — without fabricating pre-beta survey numbers.
