# Stage 08 — UI/UX Architecture & Design System (EN LTR + AR RTL)

**Status:** `AUTONOMOUSLY APPROVED`  
**Traceability:** `REQ-F-001`–`022`, `REQ-NF-005`–`008`, `DEC-006`, `DEC-008`, `DEC-009`, `DEC-022`, `DEC-049`–`DEC-052`, `OQ-011`

## 1. Visual Direction & Color System ("Academic Daylight Editorial")
Inspired by focused study workbooks and calm editorial reading environments — high legibility, low visual fatigue, zero social-media dopamine clutter.

| Role | Token | Hex | Usage |
|---|---|---|---|
| Ground (60%) | `--surface-canvas` | `#F7F8F5` | Warm parchment page canvas |
| Elevated Card (30%) | `--surface-card` | `#FFFFFF` | Study panels, video cards, modals |
| Subtle Band | `--surface-muted` | `#EEF1EC` | Concept workspace strips, inset panels |
| Hairline Border | `--border-subtle` | `#DCE2DA` | 1px card & divider hairlines |
| Primary Ink | `--ink-primary` | `#14181F` | Headings, video titles, body copy |
| Secondary Ink | `--ink-secondary` | `#4E5968` | Channel names, summaries, captions |
| Primary Accent (10%) | `--accent-teal` | `#0D7377` | Active tabs, primary CTAs, focus rings |
| Accent Hover | `--accent-teal-dark` | `#09585B` | Button hover states |
| Warm Highlight | `--accent-terracotta` | `#C85A32` | Fallback language marker, saved/important notice |
| Semantic Success | `--state-success` | `#1B7A4E` | Completed clip, ready session |
| Semantic Warning | `--state-warning` | `#B45309` | Degraded / partial discovery notice |
| Semantic Danger | `--state-danger` | `#B91C1C` | Destructive delete, validation errors |

## 2. Bilingual Typography & BiDi Rules (`DEC-008`, `DEC-052`)
- **English UI & Latin Copy:** `Plus Jakarta Sans` (display `600/700`, body `400/500`).
- **Arabic UI & Arabic Copy:** `IBM Plex Sans Arabic` (`400/500/600/700`) automatically prioritized when `[dir="rtl"]` is active.
- **Metrics, Durations, IDs:** `IBM Plex Mono` with `tabular-nums` (`03:42`, `84%`).
- **CSS Logical Properties Only:** Use `ms-*`, `me-*`, `ps-*`, `pe-*`, `text-start`, `start-*`, `end-*`; mirror directional chevrons in RTL.
- **Per-Content BiDi Isolation:** Video cards, extracted summaries, and concept labels set explicit `dir={contentLang === 'ar' ? 'rtl' : 'ltr'}` so an English fallback video inside an Arabic session renders cleanly without punctuation scrambling.
- **Zero Static Pill Clutter (`DEC-051`):** Static metadata (channel, duration, matched concept, fallback notice) renders as quiet inline typographic rows separated by `·` rather than rounded pill badges.

## 3. Navigation & Screen Architecture
- **3-Zone Top Navigation Bar:**
  - Start: `EduScroll` brand mark + wordmark.
  - Center: `Study` (new source composer + active session), `Sessions` (history), `Saved` (independent library).
  - End: Single-click `EN / العربية` locale toggle + Account menu / Sign in CTA.
- **Core Screens:**
  1. **Auth View:** Clean Sign In / Create Account switch with localized inline validation and zero marketing clutter.
  2. **Source Composer:** Segmented input switcher (`Web URL` | `PDF Document` | `Sample Topics`), drag-and-drop PDF dropzone (`<=10MB`, `<=50p` helper text), and one-click curated EN/AR presets.
  3. **Study Session Workspace (2-Zone Split on Desktop):**
     - **Study Brief Rail (~34%):** Source metadata, AI summary, learning objectives, interactive concept filter buttons, refresh/retry/delete actions.
     - **Focused Video Feed (~66%):** Ranked vertical card list; click-to-load `youtube-nocookie.com` 16:9 embed + external YouTube link (`BR-008`), inline matched-concept explanation, Like / Dislike / Completed / Skip / Save actions.
  4. **Processing Stepper State:** Clear 4-step live status (`Validating` → `Extracting` → `Analyzing` → `Curating Feed`) polled every `2s`.
  5. **Saved Library View:** Independent searchable list showing preserved source title/topic snapshots even after the origin session is deleted (`DEC-009`).

## 4. Curated Open-License Sample Presets (`OQ-011`, `DEC-050`)
Stable, openly licensed Wikimedia educational articles (verified public HTTPS):
1. **EN — Photosynthesis:** `https://en.wikipedia.org/wiki/Photosynthesis`
2. **EN — Binary Search Algorithm:** `https://en.wikipedia.org/wiki/Binary_search`
3. **AR — البناء الضوئي (Photosynthesis):** `https://ar.wikipedia.org/wiki/%D8%AA%D9%85%D8%AB%D9%8A%D9%84_%D8%B6%D9%88%D8%A6%D9%8A`
4. **AR — الخوارزميات (Algorithms):** `https://ar.wikipedia.org/wiki/%D8%AE%D9%88%D8%A7%D8%B1%D8%B2%D9%85%D9%8A%D8%A9`
