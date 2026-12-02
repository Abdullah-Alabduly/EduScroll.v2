# Stage 01 — Project Charter, Governance & Stack Baseline

**Status:** `USER APPROVED`  
**Artifacts:** `ART-01-CHARTER`, `ART-01-ID-STD`, `ART-01-GOV`, `ART-01-STACK-BASELINE`  
**Decisions:** `DEC-001`, `DEC-002`, `DEC-003`

## 1. Project Charter (`ART-01-CHARTER`)
- **Product Name:** EduScroll
- **Mission (`DEC-001`):** Transform a learner's actual educational reading material (digital PDF or public educational webpage) into a focused, ranked feed of concise educational videos — replacing distracting entertainment scrolling with source-grounded micro-learning.
- **Core Boundary (`DEC-002`):** EduScroll persists extracted study metadata, video metadata, and recommendation records only. It never downloads, re-encodes, or hosts external video files.
- **Team & Delivery Context (`FACT-014`):** 5-person software engineering team, ~12-month graduation-project timeline, constrained operational budget.

## 2. Identifier & Traceability Standard (`ART-01-ID-STD`)
- Artifacts: `ART-<stage>-<SLUG>` (e.g., `ART-03-REQ-F`)
- Decisions: `DEC-###` (sequentially numbered across stages)
- Requirements: `REQ-F-###` (functional), `REQ-NF-###` (non-functional)
- Use Cases / Rules / Domain / Exceptions: `UC-###`, `BR-###`, `DOM-###`, `EXC-###`
- Modules / APIs / AI Components: `MOD-###`, `API-###`, `AIC-###`

## 3. Engineering Governance & Reality Discipline (`ART-01-GOV`, `DEC-003`)
- All upstream user-approved artifacts and decisions remain authoritative unless a verified technical contradiction or security defect requires documented reconciliation.
- Strict Reality & Honesty Rule: Never fabricate user research, benchmarks, API responses, video IDs, or unexecuted test results. Clearly distinguish Designed, Documented, Implemented, Tested, Verified, and Deployed states.

## 4. Initial Technology Stack Baseline (`ART-01-STACK-BASELINE`)
- **Frontend:** React + TypeScript + Tailwind CSS (Next.js App Router + `next-intl` approved in Stage 04).
- **Backend:** Modular TypeScript server (NestJS Modular Monolith approved in Stage 04).
- **AI Layer:** Server-side structured LLM analysis (`@google/genai`) with strict schema validation.
- **External Video Discovery:** YouTube Data API v3 behind a provider abstraction (`VideoProvider`), embedded via privacy-enhanced `youtube-nocookie.com`.
