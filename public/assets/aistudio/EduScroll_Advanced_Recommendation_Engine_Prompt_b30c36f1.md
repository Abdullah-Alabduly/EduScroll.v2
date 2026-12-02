# EduScroll — Advanced AI Recommendation Engine Implementation Prompt

## Role

Act as a Senior AI Engineer, Recommendation Systems Architect, Backend Engineer, and Product Engineer working on EduScroll.

Your task is to architect and implement a production-oriented intelligent educational recommendation engine that integrates into the existing EduScroll application.

Do not create a new project.
Do not rebuild the application.
Do not replace working components.

First analyze the existing codebase, then implement the recommendation system using the current architecture, technologies, naming conventions, database schema, and API contracts.

---

# 1. Product Vision

EduScroll is an educational short-video platform.

Users discover educational videos through:

1. Their academic specialization.
2. Their personal interests.
3. Uploaded educational documents.
4. Their previous learning behavior.
5. Intelligent semantic recommendations.

The system must prioritize document-based learning when a document is active and relevant content is available.

When relevant document videos become insufficient, the system must smoothly transition to interest-based recommendations while transparently informing the user.

The maximum video duration is strictly **120 seconds**.

---

# 2. Analyze the Existing System First

Before writing code:

- Inspect the complete project structure.
- Identify existing authentication and user registration workflows.
- Identify existing user profile models.
- Identify the document upload and extraction pipeline.
- Identify the current AI integration.
- Identify the video discovery provider and existing API integrations.
- Identify feed implementation and pagination.
- Identify database entities and relationships.
- Identify existing caching, queueing, and background processing.
- Identify the current frontend architecture.
- Identify existing tests and build processes.

Do not duplicate existing functionality.

Create a concise technical implementation plan and identify the necessary changes before implementation.

Proceed with implementation after analysis without stopping for approval, unless an actual blocker requires a decision.

---

# 3. User Preference Profile

Implement or extend a user preference profile containing:

- Academic specialization.
- Selected interests.
- Preferred learning topics.
- Explicit content preferences.
- Excluded topics.
- Recommendation settings.

Users must be able to modify their preferences.

The recommendation engine must use these preferences as a foundational signal for interest-based feeds.

Avoid tightly coupling the recommendation engine to the authentication system.

---

# 4. Document Intelligence

Create a document intelligence pipeline that processes uploaded educational materials.

The pipeline should:

1. Extract document text.
2. Clean and normalize the text.
3. Detect the language.
4. Identify the primary subject.
5. Extract topics.
6. Extract subtopics.
7. Extract concepts.
8. Extract keywords.
9. Identify prerequisite concepts where possible.
10. Generate a semantic representation or embeddings when supported.
11. Store a reusable structured document profile.

Use structured outputs and validation.

Example:

```json
{
  "primaryTopic": "Machine Learning",
  "topics": [
    "Supervised Learning",
    "Unsupervised Learning",
    "Classification",
    "Regression"
  ],
  "concepts": [
    "Training Data",
    "Features",
    "Labels",
    "Model Evaluation"
  ],
  "keywords": [
    "Machine Learning",
    "Model",
    "Prediction",
    "Training"
  ],
  "language": "en",
  "confidence": 0.92
}
```

This is an illustrative structure. Adapt it to the existing application architecture.

Document analysis must be reusable. Do not repeatedly analyze the same unchanged document unnecessarily.

---

# 5. Candidate Video Discovery

Implement a candidate generation layer.

Use the extracted document profile to generate multiple search queries.

Queries should cover:

- Primary topic.
- Major subtopics.
- Specific concepts.
- Beginner explanations.
- Practical demonstrations.
- Related prerequisite topics.

Example document: Machine Learning Fundamentals.

Search queries:

- Machine Learning explained in 2 minutes.
- Supervised Learning short educational video.
- Classification vs Regression explained.
- Machine Learning training data.
- Model evaluation explained.

The discovery system must not depend on one query only.

Use existing video APIs or integrations in the project.

If external API keys are missing:

- Identify the required provider.
- Implement a clean provider abstraction.
- Document the missing configuration.
- Do not fabricate video results.
- Do not claim the system is operational without real provider integration.

---

# 6. Video Validation

Every candidate video must pass validation before being included in the recommendation feed.

Requirements:

- Maximum duration: 120 seconds.
- Valid video identifier or URL.
- Valid source.
- No duplicates.
- Video metadata must be available.
- Duration must be verified.
- Exclude videos already watched when appropriate.
- Respect user exclusions and "Not Interested" feedback.
- Handle unavailable videos.
- Handle provider errors.

Videos with unknown or unverified duration must not be treated as validated short videos.

Implement a configurable maximum duration.

---

# 7. Recommendation Scoring Engine

Create a modular and testable scoring engine.

Each candidate video receives a score from 0 to 100.

For Document Mode, use the following initial weighting:

- Semantic Similarity: 35%
- Topic Match: 25%
- Concept Match: 15%
- User Interest Match: 10%
- Educational Quality: 10%
- Freshness and Diversity: 5%

Formula:

```text
FinalScore =
    SemanticSimilarity * 0.35
    + TopicMatch * 0.25
    + ConceptMatch * 0.15
    + UserInterestMatch * 0.10
    + EducationalQuality * 0.10
    + FreshnessDiversity * 0.05
```

All components must be normalized to 0–100.

Implement the formula as configurable weights.

Validate that the weights sum to 1.0 or 100%, depending on the internal representation.

Do not hardcode these values across multiple services.

### Semantic Similarity

Use embeddings when an embedding provider is available.

Compare document representation against video representation using cosine similarity.

Do not rely exclusively on keyword matching.

If video transcripts or descriptions are unavailable, use available metadata with lower confidence.

### Topic Match

Evaluate relationships between:

- Primary topic.
- Subtopics.
- Video topic.
- Related educational categories.

Support hierarchical relationships where possible.

### Concept Match

Evaluate how many relevant document concepts are explained by the candidate video.

Prioritize direct educational explanations over weakly related videos.

### User Interest Match

Evaluate the candidate against the user's:

- Academic specialization.
- Selected interests.
- Positive interaction history.

User interests must remain secondary to the document's relevance while Document Mode is active.

### Educational Quality

Use available trustworthy signals, including:

- Source reliability.
- Educational classification.
- Description quality.
- Content completeness.
- Metadata quality.

Do not assume popularity automatically means educational quality.

### Freshness & Diversity

Evaluate freshness when useful, but do not excessively prioritize new videos over educational relevance.

Avoid repeatedly presenting the same topic.

---

# 8. Explainable Recommendation Scores

The recommendation engine should be able to explain why a video was recommended.

Example:

```json
{
  "score": 88,
  "reasons": [
    "Matches the document's primary topic",
    "Explains a concept extracted from the document",
    "Matches the user's selected interests"
  ]
}
```

Reasons must be generated from actual scoring signals.

Never fabricate recommendation explanations.

Do not expose technical scoring details to ordinary users unless the product explicitly supports that feature.

---

# 9. Topic Matching System

Implement a topic matching layer that can understand relationships between topics.

Example:

```text
Database Systems
    Relational Databases
        SQL
        Indexes
        Transactions
    Database Design
        Normalization
        ERD
```

A candidate video about SQL Indexes should be considered relevant to a document about Database Systems.

Support:

- Direct topic match.
- Subtopic match.
- Concept match.
- Semantic match.
- Related-topic match.

Direct matches should receive stronger scores than indirect matches.

Do not invent a complete knowledge graph if the existing project does not need one.

Start with a maintainable topic hierarchy and design it so a richer knowledge graph can be added later.

---

# 10. Ranking & Diversity

After scoring candidates, rank them using:

- Relevance.
- Topic diversity.
- Concept coverage.
- User preferences.
- Previous viewing history.
- Duplicate detection.
- Educational progression.

Avoid showing many videos about the same concept consecutively.

Implement a ranking strategy that balances relevance with diversity.

Do not allow diversity logic to push unrelated videos into the feed.

Relevance remains a minimum requirement.

Use a configurable diversity penalty.

Example:

```text
FinalRankingScore = RelevanceScore - DiversityPenalty
```

The diversity penalty must be contextual and must not permanently penalize a topic simply because it was previously shown.

---

# 11. Interest-Based Recommendation Engine

Implement a separate interest-based recommendation strategy.

Its candidate generation and scoring should use:

- Academic specialization.
- Selected interests.
- Positive engagement.
- Watch completion.
- Saves.
- Likes.
- Negative feedback.
- Recent viewing history.

The interest-based engine must be independent of document analysis.

The user should be able to open EduScroll without uploading a document and receive useful educational videos immediately.

Do not require a document upload for normal application usage.

---

# 12. Adaptive Feed State Machine

Implement feed mode management as a dedicated state machine.

Supported states:

- `INTEREST_MODE`
- `DOCUMENT_ANALYZING`
- `DOCUMENT_MODE`
- `FALLBACK_PREPARING`
- `DOCUMENT_CONTENT_EXHAUSTED`

Supported transitions:

- `INTEREST_MODE` → `DOCUMENT_ANALYZING`
- `DOCUMENT_ANALYZING` → `DOCUMENT_MODE`
- `DOCUMENT_ANALYZING` → `INTEREST_MODE`
- `DOCUMENT_MODE` → `FALLBACK_PREPARING`
- `FALLBACK_PREPARING` → `DOCUMENT_MODE`
- `FALLBACK_PREPARING` → `INTEREST_MODE`
- `DOCUMENT_MODE` → `INTEREST_MODE`
- `INTEREST_MODE` → `DOCUMENT_MODE` when a new document session begins

Do not implement mode transitions as scattered frontend conditions.

Create a centralized feed mode manager.

---

# 13. Adaptive Relevance Monitoring

Implement batch-based relevance monitoring.

Initial configuration:

- Minimum accepted relevance score: 65.
- Healthy relevance target: 75 or higher.
- Low relevance confirmation: 3 consecutive candidate batches.
- Minimum fallback batch size: configurable.
- Cooldown between mode transitions: configurable.
- Maximum video duration: 120 seconds.

These values must be configurable.

### Document Mode

Continue showing document-related videos when relevant candidates exist.

### Fallback Preparation

When relevance declines:

- Continue evaluating document candidates.
- Prepare interest-based candidates in the background.
- Avoid interrupting playback.
- Avoid switching prematurely.
- Avoid sending a notification unless an actual transition occurs.

### Transition to Interest Mode

Switch when:

- Three consecutive candidate batches fail the relevance requirements; OR
- No valid document-related videos remain after candidate generation and validation; OR
- Document-related discovery repeatedly fails due to provider limitations.

Do not evaluate relevance using only one candidate video.

Do not use raw search result count as a substitute for relevance.

---

# 14. Interest Fallback Notification

When the feed transitions from Document Mode to Interest Mode, notify the user non-intrusively.

English:

"We've explored most videos related to your document. We're now showing videos based on your interests to help you continue learning."

Arabic:

"استكشفنا معظم الفيديوهات المرتبطة بملفك. نعرض لك الآن فيديوهات بناءً على اهتماماتك لمواصلة التعلم."

Requirements:

- Notification must not interrupt playback.
- Notification must be dismissible.
- Do not show repeated notifications for the same transition.
- Include a clear feed mode indicator.
- Maintain the active document session.
- Allow the user to revisit document recommendations.
- Do not falsely claim that all document content has been exhausted if only the current provider results are exhausted.

Use accurate wording based on the actual transition reason.

---

# 15. Return to Document Mode

The system must support returning to Document Mode when relevant content becomes available again.

Return conditions:

- A newly discovered batch contains enough high-relevance videos.
- Videos satisfy the quality requirements.
- Videos satisfy duration requirements.
- Videos are not duplicates.
- The transition cooldown has expired.
- The document session is still active.

Do not switch back and forth frequently.

Use a higher threshold for returning than the threshold used to leave Document Mode when appropriate.

This hysteresis mechanism should prevent feed instability.

---

# 16. Feedback & Behavioral Personalization

Track recommendation-related user interactions using a structured event system.

Events may include:

- `VIDEO_IMPRESSION`
- `VIDEO_STARTED`
- `WATCH_DURATION`
- `VIDEO_COMPLETED`
- `VIDEO_SKIPPED`
- `VIDEO_LIKED`
- `VIDEO_SAVED`
- `VIDEO_SHARED`
- `NOT_INTERESTED`
- `FEED_MODE_CHANGED`

Use interaction signals to adjust future recommendations.

Suggested signal behavior:

- Completed video: positive signal.
- Saved video: strong positive signal.
- Liked video: positive signal.
- Immediate skip: negative signal, but weak and contextual.
- Not Interested: strong negative signal.
- Repeated exposure without interaction: gradually reduce priority.

Do not treat one skip as a definitive dislike.

Avoid creating an intrusive tracking system.

Store only the data required for recommendation improvement.

---

# 17. Recommendation Provider Abstraction

Create provider-independent interfaces.

The recommendation system should not depend directly on a single AI or video provider.

Support abstraction for:

- Document AI analysis.
- Embeddings.
- Semantic similarity.
- Video discovery.
- Video metadata.
- Ranking.

The architecture must allow providers to be changed without rewriting the recommendation engine.

Use the existing project's dependency injection and configuration patterns.

Never expose API keys in the frontend.

---

# 18. API & Database Integration

Analyze existing entities before adding ones.

Implement only the necessary data structures.

Potential data models include:

- UserPreferences
- UserInterest
- UserSpecialization
- DocumentProfile
- DocumentTopic
- DocumentLearningSession
- VideoCandidate
- RecommendationScore
- VideoInteraction
- FeedSession
- FeedModeTransition

Avoid unnecessary entity proliferation.

Implement appropriate:

- Foreign keys.
- Indexes.
- Unique constraints.
- Relationships.
- Migrations.
- Retention rules.

Implement or extend APIs for:

- User preference management.
- Interest management.
- Document analysis.
- Starting a learning session.
- Retrieving document recommendations.
- Retrieving interest-based recommendations.
- Feed mode status.
- Recommendation feedback.
- Transition history where necessary.

Follow the existing API versioning, authentication, validation, and authorization standards.

---

# 19. Performance & Scalability

Requirements:

- Do not perform expensive AI analysis for every feed request.
- Cache document analysis when the source document has not changed.
- Cache candidate video metadata.
- Avoid duplicate discovery queries.
- Use pagination.
- Retrieve recommendation batches rather than all candidates at once.
- Use asynchronous processing for expensive document analysis.
- Avoid blocking video playback.
- Implement provider timeout handling.
- Implement retry policies where appropriate.
- Respect rate limits.
- Use caching only when it makes sense for the existing infrastructure.
- Do not introduce Redis or additional infrastructure unnecessarily.

Prioritize a working, maintainable MVP.

---

# 20. Testing

Implement automated tests for:

### Scoring

- Semantic score normalization.
- Topic matching.
- Concept matching.
- Weight validation.
- Score calculation.
- Missing metadata.
- Low-confidence results.

### Ranking

- Duplicate removal.
- Diversity.
- Relevance prioritization.
- Watched video exclusion.
- Negative feedback.

### Adaptive Feed

- Document Mode retention.
- Low-relevance detection.
- Three consecutive low batches.
- Fallback transition.
- Notification generation.
- Cooldown.
- Hysteresis.
- Return to Document Mode.

### User Preferences

- Initial preference creation.
- Updating interests.
- Empty preferences.
- Invalid selections.

### Video Validation

- Duration less than 120 seconds.
- Duration exactly 120 seconds.
- Duration above 120 seconds.
- Unknown duration.
- Invalid URL.
- Unavailable video.

---

# 21. Implementation Rules

- Use the existing project's technology stack.
- Follow its architecture.
- Keep business logic separate from UI.
- Do not create duplicate services.
- Do not introduce unnecessary dependencies.
- Do not replace existing APIs without a reason.
- Do not fabricate video data.
- Do not fake semantic similarity.
- Do not claim external integrations are functional when they are not configured.
- Keep all scoring thresholds configurable.
- Use structured logging.
- Handle errors gracefully.
- Make the implementation testable.
- Preserve existing functionality.

If an external API or configuration is missing, complete all independent implementation work and clearly identify the remaining dependency.

Do not stop merely because an API key is missing.

---

# 22. Execution Plan

Implement in the following sequence:

- Phase A — Codebase Audit
- Phase B — Recommendation Domain & Interfaces
- Phase C — Document Intelligence Pipeline
- Phase D — Video Candidate Discovery
- Phase E — Video Validation
- Phase F — Scoring & Semantic Matching
- Phase G — Ranking & Diversity
- Phase H — Interest-Based Engine
- Phase I — Adaptive Feed State Machine
- Phase J — Feedback & Behavioral Signals
- Phase K — API & Database Integration
- Phase L — Frontend Integration
- Phase M — Automated Tests
- Phase N — Verification & Optimization

Complete each phase, verify it, and continue to the next.

Do not create fake completion reports.

---

# 23. Final Verification

Before considering the task complete:

1. Run the existing test suite.
2. Run newly added tests.
3. Run linting.
4. Run type checking.
5. Run database migrations.
6. Verify API contracts.
7. Verify document processing.
8. Verify candidate video discovery.
9. Verify video duration enforcement.
10. Verify scoring and ranking.
11. Verify Interest Mode.
12. Verify Document Mode.
13. Verify adaptive fallback.
14. Verify notification behavior.
15. Verify return-to-document logic.
16. Verify the frontend integration.
17. Fix any failures caused by your implementation.

---

# 24. Final Report

Provide a detailed but concise engineering report containing:

- Architecture implemented.
- Recommendation algorithm.
- Scoring formula.
- Semantic similarity implementation.
- Topic matching implementation.
- Video discovery providers.
- Database changes.
- API changes.
- Feed state machine.
- UI changes.
- Configuration values.
- Tests performed.
- Test results.
- Missing API keys.
- Known limitations.
- Future improvements.

The final implementation must make EduScroll capable of understanding educational documents, discovering short relevant videos, intelligently ranking them, learning from user interactions, maintaining topic diversity, and smoothly transitioning to personalized interests when document-related content is no longer sufficiently relevant.

Build this as a maintainable, modular, production-oriented feature integrated into the existing EduScroll codebase—not as a standalone demo.
