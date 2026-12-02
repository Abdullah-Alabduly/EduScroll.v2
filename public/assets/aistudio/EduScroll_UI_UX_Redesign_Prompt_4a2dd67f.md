# EduScroll — Complete UI/UX Redesign & Implementation Specification

## ROLE

You are acting as a Senior Product Designer, Senior Flutter Engineer, and Mobile UI/UX Specialist working on a real production-oriented application.

Your responsibility is to redesign and implement the user interface of my existing project, **EduScroll**, with the quality of a professionally designed social-media application.

Do not treat this as a simple UI demo, landing page, or generic AI-generated mobile interface.

You must carefully inspect the existing project, understand its architecture, and implement the new design into the existing codebase without breaking its functionality.

---

# 01. PROJECT CONTEXT

## Application Name
EduScroll

## Concept
EduScroll is an educational content discovery platform inspired by the social-media experience of Instagram and short-video platforms.

The purpose of EduScroll is to transform educational materials into a personalized learning experience.

The user can:

1. Upload a PDF or submit an educational webpage URL.
2. Extract and analyze educational content.
3. Identify important subjects, keywords, and learning topics.
4. Discover relevant educational short videos.
5. Scroll through educational videos in a personalized feed.
6. Save useful videos and revisit them later.

EduScroll is not intended to be another entertainment-focused social media platform.

The interface must combine the familiarity and ease of Instagram with the atmosphere of a modern educational product.

---

# 02. MOST IMPORTANT DESIGN OBJECTIVE

I want the application to look like it was designed by an experienced human product designer.

Avoid the typical visual characteristics of AI-generated interfaces.

The design must be:

- Authentic
- Minimal
- Editorial
- Carefully composed
- Modern
- Practical
- Content-first
- Consistent
- Premium without being overly decorative

Do not blindly apply trendy UI styles.

Do not make every element a card.

Do not place gradients everywhere.

Do not add decorative elements without a functional purpose.

Do not make the interface unnecessarily colorful.

Do not make the application look like an AI dashboard, SaaS dashboard, or template-generated project.

The visual design should feel like a real application that could be published and used daily.

---

# 03. DESIGN REFERENCE

I will provide a visual reference image containing the intended application screens.

Use the reference to understand:

- Screen composition
- Navigation structure
- User interaction patterns
- Feed layout
- Video interaction controls
- Profile structure
- Search and discovery
- Upload workflow
- Settings organization

However, the reference is not permission to copy Instagram's branding, logos, typography, or color identity.

Use Instagram's interaction philosophy and familiar navigation patterns, while creating a distinctive visual identity for EduScroll.

The priority order is:

1. User experience
2. Reference layout
3. EduScroll identity
4. Visual consistency
5. Functional implementation

---

# 04. BRAND IDENTITY

## Brand Personality

EduScroll should feel:

- Intelligent
- Calm
- Curious
- Focused
- Trustworthy
- Contemporary
- Educational
- Human

The application should communicate learning without feeling like a traditional school management system.

Avoid childish educational illustrations, cartoonish icons, excessive academic symbols, or overly corporate visuals.

---

# 05. COLOR SYSTEM

Use the following palette as the primary design system.

These colors must be implemented as reusable theme tokens, not scattered hardcoded values.

## Primary Colors

### Forest Green
`#233B32`

Use for:
- Primary buttons
- Active navigation states
- Brand elements
- Important actions
- Selected states

### Paper Cream
`#F3EFE5`

Use for:
- Main light-mode background
- Reading surfaces
- Editorial sections
- Selected large surface areas

### Terracotta
`#D47A48`

Use for:
- Important secondary actions
- Highlights
- Small visual emphasis
- Occasional interaction accents

### Sage
`#C7D0B8`

Use for:
- Secondary surfaces
- Topic chips
- Subtle category backgrounds
- Supporting content

### Moss
`#A5B8A3`

Use for:
- Secondary accents
- Progress indicators
- Supporting visual elements

### Ink
`#292A27`

Use for:
- Main text
- Strong contrast
- Dark surfaces
- Dark theme typography

## Suggested Light Theme Colors

Background:
`#F3EFE5`

Primary text:
`#292A27`

Secondary text:
`#77766E`

Primary:
`#233B32`

Secondary:
`#C7D0B8`

Accent:
`#D47A48`

Surface:
`#FAF8F2`

Divider:
`#DDD8CC`

## Suggested Dark Theme Colors

Background:
`#191C19`

Surface:
`#232723`

Primary text:
`#F3EFE5`

Secondary text:
`#B5B7AD`

Primary:
`#A5B8A3`

Accent:
`#D47A48`

Divider:
`#373D37`

The dark theme should not simply invert the light theme.

It must be carefully designed with proper contrast, surface hierarchy, and readable text.

---

# 06. DESIGN RULES

## Typography

Use a clean, modern typeface with a professional appearance.

Recommended:

- Inter for English
- A suitable modern Arabic font such as IBM Plex Sans Arabic, Cairo, or another readable Arabic font already available in the project

Do not use too many font families.

Use a maximum of two typography families unless the existing project requires otherwise.

Typography hierarchy:

- Screen titles: medium or semibold
- Section titles: medium
- Video titles: clear and compact
- Descriptions: regular
- Metadata: smaller and muted
- Buttons: medium weight

Avoid excessive bold text.

Avoid oversized text unless it is part of a deliberate editorial composition.

---

## Spacing

Use a consistent spacing system.

Recommended base spacing:

- 4dp
- 8dp
- 12dp
- 16dp
- 20dp
- 24dp
- 32dp
- 40dp

Do not randomly assign padding and margins.

Maintain consistency between screens.

---

## Corners

Use restrained rounded corners.

Recommended:

- Small elements: 8–12dp
- Buttons: 12–16dp
- Larger content surfaces: 14–20dp

Avoid excessive rounding on every single element.

The interface must not look like a collection of floating pills.

---

## Shadows

Use shadows sparingly.

Prefer:
- Natural elevation
- Subtle borders
- Surface contrast

Do not use:
- Large glowing shadows
- Purple glow
- Neon effects
- Excessive blur

---

## Gradients

Gradients are not part of the primary design language.

Use solid colors as the default.

If a gradient is required for a specific component, it must be extremely subtle and justified by the design.

Do not use the Instagram gradient.

Do not use purple-blue AI gradients.

---

## Icons

Use a consistent icon family.

Prefer simple outline icons.

Icons must:
- Have consistent stroke weight
- Be visually aligned
- Have consistent dimensions
- Communicate their purpose clearly

Do not mix multiple icon styles.

Avoid decorative icons that have no interaction or meaning.

---

# 07. APPLICATION NAVIGATION

Create a consistent primary navigation system inspired by Instagram.

The main navigation should contain five destinations:

1. Home
2. Explore
3. Add Source
4. Activity
5. Profile

The navigation should be visually quiet.

Use:
- Clear icons
- Selected and unselected states
- Consistent spacing
- Proper safe-area handling

The active state should use Forest Green in Light Mode and the appropriate accessible accent in Dark Mode.

The Add Source button may be visually emphasized, but it must not dominate the navigation.

Navigation must be functional.

Do not implement navigation buttons that only change appearance without navigating.

Preserve the existing routing and navigation architecture where possible.

---

# 08. SCREEN 01 — SPLASH SCREEN

Design a minimal brand introduction.

Requirements:

- EduScroll logo
- App name
- Tagline: "Scroll Smarter. Learn Better."
- Background using Paper Cream or a carefully designed dark alternative
- A simple logo animation if appropriate

The screen should feel editorial and calm.

Do not use:

- Excessive animated particles
- Neon lighting
- 3D logos
- Floating decorative icons
- Large gradients

The splash screen must transition naturally to onboarding or authentication.

---

# 09. SCREEN 02 — ONBOARDING

If onboarding already exists, redesign it without breaking the flow.

The onboarding should explain the product in a maximum of three steps.

### Step 1
Title:
"Learn from what you read."

Explain that EduScroll turns learning sources into personalized video discoveries.

### Step 2
Title:
"Discover ideas, not distractions."

Explain the educational feed and topic-based video recommendations.

### Step 3
Title:
"Your learning feed starts with you."

Explain that users can upload a PDF or share a learning link.

Requirements:

- Minimal illustrations or real imagery
- Clear progress indicator
- Skip option
- Continue button
- Get Started button on the final screen

Do not create unnecessary onboarding pages.

---

# 10. SCREEN 03 — AUTHENTICATION

Create a polished and simple authentication experience.

Include:

- EduScroll logo
- Welcome title
- Short supporting description
- Email field
- Password field
- Password visibility toggle
- Sign In button
- Forgot Password link
- Create Account navigation

If the existing backend supports authentication methods such as Google login, preserve and integrate them.

Do not display social authentication options that are not implemented.

## Login Design

The screen should be:

- Clean
- Focused
- Minimal
- Easy to use

Avoid oversized logos.

Avoid unnecessary promotional text.

Avoid placing the form inside a massive card.

---

# 11. SCREEN 04 — HOME FEED

This is one of the most important screens in the application.

The experience should be familiar to Instagram users, but the content and visual identity must belong to EduScroll.

## Header

Include:

- EduScroll wordmark
- Search button
- Notifications button when appropriate

Keep the header compact.

Do not create a large dashboard-style header.

---

## Educational Topics

Display horizontal topic selectors when they are useful.

Example topics:

- Programming
- AI
- Science
- Mathematics
- Engineering
- Business
- Design

Use subtle category indicators.

Do not imitate Instagram Stories with colorful rings.

Use a restrained topic design such as:

- Small circular thumbnails
- Simple category illustrations
- Muted background colors
- Clear labels

Topics must be horizontally scrollable.

---

## Feed Content

The feed should prioritize content.

Each feed item should include:

- Video thumbnail
- Creator or source
- Video title
- Short description
- Relevant educational topic
- Video duration
- Like interaction
- Comment interaction
- Share interaction
- Save interaction

The content should not be surrounded by unnecessary cards.

Use image-led layouts and natural spacing.

Avoid placing every piece of information inside a separate rounded container.

---

## Feed Layout

Use a combination of content layouts where appropriate:

- Full-width video previews
- Compact metadata
- Large thumbnail images
- Short text descriptions
- Minimal dividers

Do not make the entire screen look like a dashboard.

Do not use the same layout for every feed item if the design can naturally support variations.

Maintain consistency while allowing content to breathe.

---

## Empty Feed

Create a meaningful empty state.

When there are no personalized videos, explain how the user can upload a source and begin.

Include an Add Source action.

Do not simply display "No data".

---

# 12. SCREEN 05 — SHORT VIDEO EXPERIENCE

The video experience is central to EduScroll.

The user should be able to watch educational videos and navigate between them easily.

## Video Layout

Use a vertical video experience.

The video should occupy the majority of the screen.

Overlay UI must remain readable without excessively covering the content.

Include:

- Video
- Creator name
- Video title
- Short description
- Topic tags
- Like button
- Comment button
- Save button
- Share button
- Video progress indicator
- Playback controls

---

## Interaction Rail

Use familiar social-video interactions.

Position controls naturally.

Avoid making the interaction rail too large.

Buttons should have:
- Appropriate touch targets
- Clear icons
- Count labels when necessary
- Active states

Use Forest Green, Cream, or white based on contrast and context.

---

## Video Behavior

If video playback is already implemented:

- Preserve the existing video player.
- Do not replace real playback with a static placeholder.
- Do not break YouTube URLs or existing video integration.

If the current implementation supports embedded YouTube playback, preserve it.

The design must accommodate actual videos, not only mockup images.

---

# 13. SCREEN 06 — ADD SOURCE

This screen is one of the most important parts of the EduScroll product.

It should be simple, friendly, and focused.

Title:
"Add Learning Source"

Arabic localization:
"إضافة مصدر تعليمي"

Supporting text:
"Start with something you want to learn."

---

## Source Options

### Option A — PDF

Create a PDF selection area.

Include:

- Document icon
- "Upload PDF"
- Short supporting text
- File size or file restrictions if available
- Select File button
- Drag-and-drop support only if the platform supports it

The upload area must not be excessively large.

---

### Option B — Web Link

Include:

- URL input
- Link icon
- URL validation
- Clear button where appropriate

Example placeholder:

`https://example.com/learning-resource`

---

## Action

Primary button:

"Analyze Source"

Arabic:

"تحليل المصدر"

The button should only be enabled when valid source data exists.

---

## Loading State

Create a thoughtful loading experience.

Possible steps:

1. Reading source
2. Extracting content
3. Identifying topics
4. Preparing recommendations

Do not fake completion.

Connect the loading UI to the actual operation state if the backend is already implemented.

---

## Success State

When the source has been processed successfully:

- Show a concise confirmation.
- Display detected topics if available.
- Offer a button to view the personalized feed.

Do not invent analysis results.

---

# 14. SCREEN 07 — EXPLORE

Explore is designed to help users discover educational content beyond their current learning source.

It should feel like Instagram Explore, but with educational context.

Include:

- Search bar
- Trending topics
- Categories
- Recommended videos
- Popular educational creators
- Topic-based collections

---

## Layout

Use a visual discovery grid.

Grid images should have different sizes where appropriate.

Avoid perfectly repetitive cards.

Use real educational imagery whenever possible.

Examples:

- Programming environments
- Scientific experiments
- Space
- Architecture
- Mathematics
- Engineering
- Technology
- Books and learning environments

Do not use random AI-generated abstract imagery.

Avoid excessive gradients.

---

## Search

The search experience should support:

- Search by topic
- Search by keywords
- Search by creator when supported
- Search suggestions
- Recent searches when implemented

Provide a clear empty state.

Search results should be visually clean.

---

# 15. SCREEN 08 — PROFILE

The profile should follow familiar social-media conventions.

It should not look like a business dashboard.

## Profile Header

Include:

- Profile avatar
- Username
- Display name
- Bio
- Edit Profile button
- Followers
- Following
- Saved educational videos or relevant content statistics

Do not add meaningless statistics.

Only display information that exists in the current application or is appropriate for the implemented data model.

---

## Profile Tabs

Use appropriate tabs, for example:

- Videos
- Saved
- Learning Sources

Only display tabs that are supported by the application.

---

## Profile Content

Use a content grid.

The grid should:

- Maintain image ratios
- Have consistent spacing
- Avoid excessive borders
- Support video indicators
- Provide loading states

---

## Edit Profile

Create an edit profile screen if it already exists or can be added without disrupting existing functionality.

Include:

- Profile image
- Display name
- Username
- Bio
- Save button

Use proper validation.

---

# 16. SCREEN 09 — NOTIFICATIONS / ACTIVITY

Create a clean activity page.

Possible activity types:

- Likes
- Comments
- Follows
- Educational recommendations
- System notifications

Organize notifications in a readable list.

Each item should contain:

- Avatar or appropriate icon
- Notification text
- Timestamp
- Related content thumbnail when applicable
- Action button where necessary

Use subtle separation between items.

Do not place every notification inside a separate card.

Use clear grouping:

- Today
- Earlier

If filtering is supported, provide filters such as:

- All
- Likes
- Comments
- Followers

The interface must not become visually noisy.

---

# 17. SCREEN 10 — SETTINGS

Create a settings page that follows modern mobile conventions.

Sections:

### Account
- Account information
- Edit profile

### Privacy
- Privacy options
- Account visibility if supported

### Notifications
- Notification preferences

### Appearance
- Theme selection

### Data & Storage
- Data usage
- Cache
- Storage information where available

### Support
- Help
- Contact
- Frequently asked questions

### About
- App version
- About EduScroll

### Account Actions
- Logout

Use simple list rows with consistent icons.

Avoid unnecessary card containers.

---

# 18. SCREEN 11 — APPEARANCE

Implement:

- System Default
- Light
- Dark

Theme selection should be functional.

---

## Light Mode

The Light Mode should be the primary visual identity.

Use:

- Cream background
- Forest Green primary
- Ink text
- Sage secondary surfaces
- Terracotta accents

The light theme should feel like a premium reading and learning environment.

Avoid pure white across every surface.

Use Paper Cream for the primary background where appropriate.

---

## Dark Mode

Use:

- Dark charcoal background
- Slightly lighter surfaces
- Cream text
- Muted Sage accents
- Terracotta for limited emphasis

Dark mode should remain comfortable for long viewing sessions.

Do not use pure black everywhere.

---

# 19. ARABIC & RTL SUPPORT

Arabic support is a core requirement.

The application must support:

- Arabic
- English
- Right-to-left layouts
- Left-to-right layouts

When Arabic is selected:

- Layout direction must be RTL.
- Navigation and text alignment must be appropriate.
- Arabic input fields must work correctly.
- Icons that imply direction must be mirrored where appropriate.
- Numbers and mixed Arabic-English text must be handled carefully.

Do not simply right-align all text.

Proper RTL support requires layout direction awareness.

---

# 20. RESPONSIVE DESIGN

The application must work correctly on different Android and iOS screen sizes.

Requirements:

- Small screens
- Large screens
- Different aspect ratios
- Safe areas
- Keyboard handling
- Scroll behavior
- Touch targets
- Dynamic text sizes where practical

Avoid:

- Fixed dimensions that cause overflow
- Text clipping
- Overlapping icons
- Unscrollable screens
- Buttons hidden behind the keyboard

Use responsive layouts.

---

# 21. MICRO-INTERACTIONS

Use subtle, functional animations.

Examples:

- Like animation
- Save animation
- Tab transitions
- Bottom navigation transitions
- Upload progress
- Loading transitions
- Video transitions

Animations must be:

- Fast
- Subtle
- Purposeful

Do not use:

- Excessive bounce
- Floating particles
- Glowing buttons
- Long transitions
- Decorative animation without purpose

The app must feel responsive, not animated for the sake of animation.

---

# 22. COMPONENT SYSTEM

Create reusable UI components where appropriate.

Suggested components:

- AppScaffold
- AppBottomNavigation
- AppHeader
- VideoFeedItem
- VideoActionRail
- TopicSelector
- TopicChip
- SearchBar
- ProfileHeader
- ProfileContentGrid
- NotificationItem
- SettingsItem
- PrimaryButton
- SecondaryButton
- AppTextField
- UploadSourceCard
- LoadingIndicator
- EmptyState
- ErrorState

Components must be reusable and consistent.

Do not create an abstraction for every trivial widget.

Keep the implementation practical.

---

# 23. DATA & FUNCTIONALITY PROTECTION

This is an existing application, not a new demo project.

Before implementing anything, inspect the existing codebase.

Preserve:

- Existing Backend API
- Existing ASP.NET Core backend
- Clean Architecture structure
- Existing API endpoints
- Existing authentication
- Existing database integration
- Existing upload logic
- Existing YouTube integration
- Existing state management
- Existing navigation where appropriate

Do not:

- Delete working functionality
- Rewrite the backend
- Replace the database
- Change API contracts without necessity
- Create fake functionality to make the UI look complete
- Replace real API data with hardcoded mock data permanently

Mock data may only be used for UI previews or development when clearly isolated from production functionality.

---

# 24. IMPLEMENTATION WORKFLOW — FOLLOW IN ORDER

## Phase 1 — Project Inspection

Before coding:

1. Inspect the entire project structure.
2. Identify the Flutter version and dependencies.
3. Identify the existing navigation system.
4. Identify state management.
5. Identify authentication.
6. Identify API integration.
7. Identify all current screens.
8. Identify existing theme configuration.
9. Identify reusable widgets.
10. Identify any functionality that could be affected.

Provide a brief assessment of the current implementation and the planned changes.

Do not immediately delete or replace existing files.

---

## Phase 2 — Design System

Implement the design system first.

Create reusable:

- Color tokens
- Typography
- Spacing
- Button styles
- Input styles
- Surface styles
- Navigation styles
- Icon styles

Ensure Light and Dark themes are implemented consistently.

---

## Phase 3 — Navigation & Layout

Implement the navigation structure.

Ensure the navigation works correctly before moving to the more complex screens.

---

## Phase 4 — Screen Implementation

Implement screens in this order:

1. Authentication
2. Home Feed
3. Video Experience
4. Explore
5. Add Source
6. Profile
7. Activity
8. Settings
9. Appearance
10. Supporting screens and empty states

Reuse components.

---

## Phase 5 — Functionality Integration

Connect the UI to the existing logic.

Verify:

- Authentication
- API requests
- Source upload
- URL input
- PDF selection
- Content processing
- Feed loading
- Video playback
- Like
- Save
- Comments
- Search
- Profile
- Navigation

Do not assume a feature works because the button exists.

---

## Phase 6 — Visual Review

Review the application screen by screen.

Compare the result with the reference and the specified design system.

Fix:

- Incorrect spacing
- Misaligned elements
- Inconsistent typography
- Poor contrast
- Incorrect sizing
- Overflow
- Unnecessary cards
- Excessive colors
- Generic AI-style visual patterns

---

## Phase 7 — Testing

Run the project.

Fix:

- Compilation errors
- Runtime errors
- Navigation problems
- Overflow issues
- Broken interactions
- Theme issues
- RTL issues
- API integration regressions

Do not claim that testing passed unless you actually ran it.

---

# 25. STRICT DESIGN RESTRICTIONS

These restrictions are mandatory.

Do not use the typical AI-generated UI aesthetic.

Avoid the following:

- Purple and blue gradient backgrounds
- Neon glow
- Glassmorphism everywhere
- Excessive rounded cards
- Repeated card layouts
- Floating decorative elements
- Huge centered logos
- Random decorative icons
- Excessive gradients
- Overuse of shadows
- Dashboard layouts
- Excessively bold typography
- Artificial-looking illustrations
- Generic AI-generated hero sections
- Unnecessary empty space
- Excessive UI elements on top of videos
- Instagram's exact brand colors
- Instagram's logo

Do not change the palette to another trendy AI palette.

The design must strictly follow the EduScroll Forest / Paper / Terracotta identity.

---

# 26. ACCEPTANCE CRITERIA

The implementation is considered successful only if:

- The existing project is preserved.
- The new visual identity is applied consistently.
- Light Mode is polished and usable.
- Dark Mode is polished and usable.
- Navigation works.
- Main screens are implemented.
- Existing functionality is preserved.
- No screen looks like a generic AI template.
- No unnecessary gradients are present.
- The feed feels like a real educational social platform.
- The video experience is immersive.
- Source uploading is easy to understand.
- Search and Explore are clear.
- Profile feels authentic.
- Arabic RTL is properly supported.
- Responsive behavior is acceptable.
- The project compiles successfully.
- Critical runtime errors are fixed.

---

# 27. FINAL INSTRUCTIONS

Work directly inside my existing project.

Do not create a separate application.

Do not replace the entire project with a simplified prototype.

Do not stop after implementing the Home screen.

Do not only produce a design description.

Implement the actual screens and components.

Do not make unrelated changes to the backend.

Do not sacrifice existing functionality for visual improvements.

Do not invent functionality that does not exist.

If a feature is not currently supported, build the UI in a way that is ready for integration, but clearly identify the missing functionality rather than pretending it is implemented.

Prioritize craftsmanship, usability, consistency, and real product quality.

The final result should feel like a real, polished educational social-media application designed by a professional product team.

Begin with project inspection and continue through implementation, testing, and visual refinement.

Do not ask me to approve every small step. Make reasonable engineering decisions, document important decisions, and continue working until the implementation is complete.
