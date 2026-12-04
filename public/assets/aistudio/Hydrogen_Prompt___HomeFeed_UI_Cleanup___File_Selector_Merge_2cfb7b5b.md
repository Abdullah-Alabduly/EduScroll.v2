# TASK: HOME FEED CONTROL BAR CLEANUP & MERGE FILE SELECTOR INTO "من ملفك"

## GOAL
Simplify the top feed-switcher card in `src/components/HomeFeedView.tsx` by removing redundant controls and consolidating the uploaded-file/session selector directly into the **"من ملفك"** (`From your file`) button—with **ZERO** changes to backend APIs, video discovery, auth, or the Reels player.

---

## EXACT UI & BEHAVIORAL CHANGES

1. **Remove the Red-Circled Middle Row (View-Mode Buttons):**
   - Completely remove the secondary row inside the feed-switcher card containing the **"ريلز"** (Reels gradient pill) button and the circular **book icon** button next to it.
   - Ensure removing these buttons leaves no dead state, unused handlers, or TypeScript warnings (and keep the bottom navigation bar's "ريلز" tab completely untouched).

2. **Remove the Separate Yellow-Circled File Selector Bar (`Introduction to HTML (28)`):**
   - Remove the standalone full-width dropdown/selector row below the tabs that currently displays the active document title and count (e.g., `Introduction to HTML (28)` with a chevron).

3. **Transfer the File-Selector Functionality Directly into the "من ملفك" Button:**
   - Keep the **"من ملفك"** (with book icon) and **"اهتماماتك"** (with sparkle icon) mode-switcher tabs cleanly in place.
   - Upgrade the **"من ملفك"** button so it now owns the exact functionality previously performed by the removed `Introduction to HTML (28)` dropdown:
     - Add a subtle chevron-down (`ChevronDown`) indicator inside the **"من ملفك"** button (when the user has uploaded files/sessions) to signal it can open the file selector.
     - **Click behavior:**
       - If the user is currently on **"اهتماماتك"**, clicking **"من ملفك"** switches the feed mode to the document/file feed (`من ملفك`).
       - If the user is already on **"من ملفك"** (or clicks the chevron/button while active), clicking **"من ملفك"** opens/toggles the exact same file/session selector dropdown/popover listing all available uploaded files/sessions (e.g., `Introduction to HTML (28)`, etc.).
       - Selecting a file/session from the dropdown updates the active session/document feed, updates the concept filter chips below (e.g., `الكل`, `Markup Language Definition`, ...), and closes the dropdown cleanly (also close on outside click or `Escape`).
     - Keep RTL alignment (`ar`) and LTR (`en`/`ru`) layout clean, responsive on mobile screens, and visually consistent with the existing card styling.

---

## NON-NEGOTIABLE GUARDRAILS
1. **STRICT SCOPE:** Modify **ONLY** `src/components/HomeFeedView.tsx` (and any directly coupled sub-component/i18n helper if strictly required). Do **NOT** touch `server/*`, `src/services/*`, `src/shared/*`, `ReelsScroller.tsx`, `SourceComposer.tsx`, or auth/onboarding flows.
2. **NO BROKEN FUNCTIONALITY:** Concept filter chips (`الكل`, etc.), switching between **"من ملفك"** and **"اهتماماتك"**, and switching between uploaded documents must continue to work identically.

---

## VERIFICATION CHECKLIST (MUST PASS BEFORE FINISHING)
1. Run all three checks and ensure `0` errors:
   - `npm run lint` (`tsc --noEmit`)
   - `npm test`
   - `npm run build` (`vite build`)
2. Reply with a brief summary listing the modified file(s), confirming removal of the `ريلز` + book-icon row and standalone file-selector bar, confirming the merged dropdown behavior on **"من ملفك"**, and showing the exact results of `lint`, `test`, and `build`.