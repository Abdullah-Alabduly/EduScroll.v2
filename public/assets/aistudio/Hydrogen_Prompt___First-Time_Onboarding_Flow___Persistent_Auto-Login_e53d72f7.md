# TASK: PERSISTENT AUTO-LOGIN + FIRST-TIME USER ONBOARDING FLOW (STORYBOARD -> AUTH -> INTERESTS -> REELS)

## GOAL
Implement two tightly coordinated authentication and first-time user flow improvements cleanly without breaking the existing Reels player, Zero-Cost YouTube engine, SQLite store, or test suite:

1. **Persistent Browser Session & Automatic Re-Login (Secure):**
   - When a user registers or logs in, persist their session cleanly in the browser so refreshing the page or closing and reopening the browser automatically logs them back in without asking for credentials again.
   - **SECURITY RULE:** NEVER store plaintext passwords or raw auth secrets in `localStorage`. Rely on the existing `HttpOnly` cookie session (`eduscroll_at` 15m + `eduscroll_rt` 14d in `server/modules/identity.ts`) paired with automatic boot-time session hydration, silent token refresh, and non-sensitive user profile caching in `localStorage`.

2. **Strict First-Time Visitor Flow (Storyboard -> Auth -> Interests -> Interest-Based Reels):**
   - **Step 1 — Storyboard (Before Login):** When a first-time, unauthenticated user visits the site (e.g., `eduscroll_onboarding_done` is not set), show the **Storyboard / Onboarding intro** first before the Login/Register screen.
   - **Step 2 — Register / Login:** After completing (or skipping) the Storyboard, present the Auth screen (Register / Login). Mark the Storyboard as seen so returning unauthenticated users aren't trapped in a loop.
   - **Step 3 — Interests Setup (Right After Auth):** Immediately after a new user registers (or logs in for the first time without saved interests in `user_preferences`), route them to the **Interests Setup** tab/step to pick their topics/interests and save them to the backend (`user_preferences`).
   - **Step 4 — Personalized Reels Feed:** Immediately after saving interests, navigate the user directly to the **Reels** view loaded with their personalized interest-based feed (using the existing `api.getInterestFeed` / adaptive interest feed endpoint).
   - **Returning Authenticated Users:** When a returning user auto-logs in via their persistent session and already has saved interests, skip both the Storyboard and Interests Setup and land them directly on the Reels feed.

---

## NON-NEGOTIABLE GUARDRAILS
1. **STRICT SCOPE:** Modify **ONLY** the authentication backend cookie/refresh handling, frontend auth bootstrap/API client, and top-level onboarding/auth/interests routing flow (`src/App.tsx`, auth/onboarding/interests components, and `server/modules/identity.ts`). Do **NOT** touch `SourceComposer.tsx`, `ReelsScroller.tsx`, `progressive-discovery.ts`, `server/modules/zero-cost-youtube/*`, `server/modules/video-discovery.ts`, or `server/modules/sessions.ts`.
2. **NODE NATIVE TS COMPATIBILITY (`"start": "node server.ts"`):** Any edited server file MUST keep explicit `.ts` relative import extensions and `import type` syntax (no `enum`, no namespaces).
3. **VITE BOUNDARY:** Never import `server/*` modules into `src/*`.

---

## IMPLEMENTATION REQUIREMENTS

### Part 1: Backend Persistent Cookie & Refresh Handling (`server/modules/identity.ts`)
- Audit how `eduscroll_at` (15m) and `eduscroll_rt` (14d) cookies are set on **login**, **register**, and **refresh**:
  - Ensure `eduscroll_rt` has an explicit persistent `maxAge` (`14 * 24 * 60 * 60 * 1000` ms = 14 days) so the browser persists it across browser restarts instead of treating it as a volatile session cookie.
  - Ensure `httpOnly: true`, `path: '/'`, `sameSite: 'lax'`, and `secure: process.env.NODE_ENV === 'production'` (so it works cleanly on `http://localhost` in dev and HTTPS in production).
- Confirm `POST /api/v1/auth/refresh` rotates/re-issues `eduscroll_at` (and `eduscroll_rt` with persistent `maxAge`) cleanly and returns `200 OK` so `GET /api/v1/auth/me` succeeds immediately afterward.
- Confirm `POST /api/v1/auth/logout` clears both cookies cleanly with matching `path: '/'` and `sameSite`.

### Part 2: Frontend Auto-Login, Instant Hydration & Silent Refresh (`src/App.tsx` + frontend API client)
- Ensure all auth and authenticated API `fetch` calls include `credentials: 'include'`.
- On application startup (mount), run a single silent auth bootstrap before deciding which screen to show (so returning logged-in users never see a flash of the Storyboard or Login screen):
  1. Hydrate non-sensitive cached user info (`id`, `name`, `email` — NEVER passwords or tokens) from `localStorage` (e.g., `eduscroll_auth_user`) for instant startup.
  2. Call `GET /api/v1/auth/me`.
  3. If `GET /api/v1/auth/me` returns `401`, automatically call `POST /api/v1/auth/refresh` (once, guarded against infinite loops) and retry `GET /api/v1/auth/me`.
  4. If valid, update React auth state and refresh `localStorage` (`eduscroll_auth_user`).
  5. If refresh also fails (`401`), clear `localStorage` (`eduscroll_auth_user`) and transition cleanly to the unauthenticated state.
- Add a transparent single-retry `401` handler (via `POST /api/v1/auth/refresh`) on authenticated API requests so a user whose 15-minute access token expires mid-session stays logged in automatically.
- On explicit Logout, clear `localStorage` (`eduscroll_auth_user`) immediately and call `POST /api/v1/auth/logout`.

### Part 3: First-Time Onboarding State Machine (`src/App.tsx` & existing Storyboard / Auth / Interests views)
Inspect the existing onboarding/storyboard component, auth view, and interests setup view in the repo, and wire a deterministic state machine:
1. **Unauthenticated + First Visit (`!user && !localStorage.getItem('eduscroll_onboarding_done')`):**
   - Render the **Storyboard** view first (before Login/Register).
   - When the user finishes the Storyboard, set `eduscroll_onboarding_done = 'true'` in `localStorage` and transition to the **Auth (Register/Login)** view.
2. **Unauthenticated + Storyboard Already Seen (`!user && localStorage.getItem('eduscroll_onboarding_done')`):**
   - Render the **Auth (Register/Login)** view directly.
3. **Post-Auth Interests Gate (`user` is authenticated):**
   - Check whether the user has already configured their interests (from the backend `user_preferences` / user profile state).
   - If the user just registered OR has no saved interests yet, show the **Interests Setup** view/tab.
   - Once the user selects and saves their interests, persist them to the backend (`user_preferences`), trigger loading the personalized interest feed (`api.getInterestFeed`), and **navigate directly to the Reels tab**.
4. **Returning Authenticated User (`user` is authenticated AND already has saved interests):**
   - Skip Storyboard and Interests Setup completely and land directly on the **Reels** tab with their interest-based feed.

---

## VERIFICATION CHECKLIST (MUST PASS BEFORE FINISHING)
1. Run all three checks and fix any issues until all pass with `0` errors:
   - `npm run lint` (`tsc --noEmit`)
   - `npm test`
   - `npm run build` (`vite build`)
2. Confirm no plaintext passwords or tokens are stored in `localStorage`.
3. Reply with a concise summary containing:
   - Exact list of modified files (confirming zero unrelated files were touched).
   - Confirmation of the exact first-time user flow: **Storyboard -> Auth -> Interests Setup -> Interest-Based Reels**, and returning-user auto-login straight to **Reels**.
   - Confirmation of persistent `eduscroll_rt` cookie (`maxAge`), silent `/api/v1/auth/refresh` boot flow, mid-session 401 retry, and logout cleanup.
   - Exact output of `npm run lint`, `npm test`, and `npm run build`.