# Stage 09 — Frontend Application Architecture

**Status:** `AUTONOMOUSLY APPROVED`  
**Target Production Blueprint:** Next.js App Router + React 19 + TypeScript + `next-intl` + Tailwind CSS v4  
**Workspace Implementation (Stage 15):** Vite + React 19 + TypeScript + Tailwind CSS v4 (1:1 module and API parity)

## 1. Module & Component Tree
```
src/
  shared/
    contracts.ts      # Shared domain types, Zod schemas, pure ranking engine, error catalog
    i18n.ts           # Complete EN (LTR) + AR (RTL) translation tables & helpers
  lib/
    api.ts            # Typed /api/v1 client with credentials: 'include', CSRF header, 401 refresh retry
  components/
    TopNav.tsx        # 3-zone responsive header + EN/AR locale switcher + account controls
    AuthView.tsx      # Login & Registration forms with field-level localized error feedback
    SourceComposer.tsx# URL input, PDF dropzone (client pre-checks <=10MB, .pdf), EN/AR sample presets
    SessionList.tsx   # Recent study sessions with status labels, language tags, delete confirmation
    StudySessionView.tsx # 2-zone study brief + concept filter tabs + polling stepper + video feed
    VideoCard.tsx     # Click-to-load youtube-nocookie.com player, BiDi title, feedback & save controls
    SavedLibraryView.tsx # Independent saved library with search + preserved origin snapshot display
    AccountSettingsModal.tsx # Display name, preferred language, password update, logout all sessions
  App.tsx             # Root shell managing auth bootstrap, locale/dir sync, and active workspace view
```

## 2. State Management & Data Flows
- **Locale State:** Synced to `<html lang="en|ar" dir="ltr|rtl">` and `localStorage` (`eduscroll_locale`), persisted to user profile (`PATCH /api/v1/users/me`) when authenticated.
- **Auth Session Lifecycle:** Access token & refresh token live strictly in `HttpOnly` cookies (never `localStorage`). On `401`, `apiFetch` triggers a single coalesced `POST /api/v1/auth/refresh` and retries the original request once before redirecting to `AuthView`.
- **Async Pipeline Polling (`DEC-033`):** When a session is in `QUEUED | EXTRACTING | ANALYZING | DISCOVERING | RANKING`, `StudySessionView` polls `GET /api/v1/sessions/:id/status` every `2000ms` until terminal (`READY | PARTIAL_DEGRADED | FAILED`), cleaning up timers on unmount.
- **Optimistic UI with Rollback:** Save/Unsave (`API-030`/`031`) and Like/Dislike/Complete (`API-027`) update local card state immediately and reconcile with authoritative server `viewerState`.
