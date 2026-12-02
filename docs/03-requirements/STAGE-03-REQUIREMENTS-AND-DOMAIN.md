# Stage 03 — Functional Requirements, Business Rules & Domain Model

**Status:** `USER APPROVED`  
**Artifacts:** `ART-03-ACTORS`, `ART-03-REQ-F`, `ART-03-REQ-NF`, `ART-03-UC`, `ART-03-BR`, `ART-03-DOMAIN`, `ART-03-LIFECYCLE`, `ART-03-EDGE`, `ART-03-RTM`, `ART-03-PRIO`  
**Decisions:** `DEC-008`, `DEC-009`, `DEC-010`, `DEC-011`

## 1. Core Decisions Locked in Stage 03
- **`DEC-008` (Full EN + AR Localization):** English (`LTR`) and Arabic (`RTL`) UI, language-aware text extraction, bilingual error messaging, and per-content BiDi isolation are architectural requirements from day one.
- **`DEC-009` (Independent Saved Library):** Explicitly saved videos MUST remain accessible in the learner's Saved Library even after the learner deletes the original source or study session (`preserved_source_title` and `preserved_topic_label` retained).
- **`DEC-010` (Extraction Quality Floor):** Extracted source text must contain at least `150` meaningful characters after normalization; unreadable or garbled Arabic PDF encodings (`EXC-010`) must be rejected with clear guidance.
- **`DEC-011` (Arabic-First with Controlled English Fallback):** Arabic study sources query Arabic videos first; if fewer than `3` eligible `30s–480s` Arabic clips remain after filtering, execute one reserved English fallback query and visibly badge returned English clips.

## 2. Actors & Core Functional Requirements (`REQ-F-001`–`022`)
- **Actors:** Guest Learner, Authenticated Learner, External AI Provider, External Video Provider.
- **Identity (`REQ-F-001`–`003`):** Register, sign in, refresh session, sign out, update display name/preferred locale, change password.
- **Source Ingestion (`REQ-F-004`–`005`):** Submit digital PDF (`<=10MB`, `<=50p`), public webpage URL, or one-click onboarding sample preset; extract & normalize text.
- **AI Analysis (`REQ-F-006`–`008`):** Generate validated structured study brief (summary, topic, subtopics, concepts, keywords, learning objectives, difficulty, language, search queries).
- **Video Discovery & Filtering (`REQ-F-009`–`014`):** Discover educational clips, enforce `30s–480s` gate, deduplicate, apply `DEC-011` Arabic fallback, score deterministically with `DEC-005` bounded feedback and diversity rules.
- **Study Session Workspace (`REQ-F-015`–`017`):** Async status tracking, study brief display, concept filtering, click-to-load `youtube-nocookie.com` playback + external link (`BR-008`), session retry/refresh/delete.
- **Feedback & Saved Library (`REQ-F-018`–`022`):** Like/Dislike (mutually exclusive), Mark Watched/Completed, Skip, Save/Unsave, search Saved Library independently of deleted sessions.

## 3. Non-Functional Requirements (`REQ-NF-001`–`014`)
- Async non-blocking ingestion (`202 Accepted` + status polling).
- Zero permanent storage of uploaded raw PDF binaries.
- SSRF protection on all user-submitted URLs; server-only API secrets.
- Full WCAG AA contrast and complete RTL visual mirroring in Arabic mode.

## 4. Domain Model & Session Lifecycle (`DOM-001`–`012`, `ART-03-LIFECYCLE`)
- **Entities:** `User`, `RefreshSession`, `StudySource`, `ExtractedContent`, `StudySession`, `SourceAnalysis`, `CanonicalVideo`, `FeedRecommendation`, `UserVideoFeedback`, `SavedVideo`, `DiscoveryCache`, `QuotaLedger`.
- **Session State Machine:** `QUEUED` → `EXTRACTING` → `ANALYZING` → `DISCOVERING` → `RANKING` → `READY` (or `PARTIAL_DEGRADED` / `FAILED`, with stage-aware retry).
- **Key Edge Cases (`EXC-001`–`012`):** Oversized PDF, `>50` pages, invalid `%PDF-` signature, `<150` chars, SSRF blocked URL, unreachable URL, garbled Arabic PDF (`EXC-010`), AI schema failure, YouTube quota exhaustion, zero matching clips.
