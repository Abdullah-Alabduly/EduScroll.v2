# Phase 0: Full Backup & Phased Migration Plan

Before modifying any line of code in the text extraction layer, upload UI, or LLM router (`FreeAiGateway`, `deepCurriculumAgents.ts`, `sources.ts`, `sessions.ts`), execute **Prompt 0** below first to create a complete, verifiable backup and rollback point for the legacy implementation.

## Prompt 0 — Create Full Backup Before Refactoring (Copy-Paste to Coding Agent)

```text
CRITICAL TASK — PHASE 0: FULL BACKUP BEFORE ARCHITECTURE REFACTOR (NO LOGIC CHANGES YET)

Before modifying any file in the text extraction, file upload, or LLM routing architecture, create a complete, verifiable backup of the current working implementation:

1. Verify current git status and ensure all existing work is safely captured.
2. Create a dedicated backup branch and annotated tag:
   - Branch: `backup/legacy-extraction-llm-router-v1`
   - Tag: `v1-legacy-llm-router-backup`
3. Create a physical snapshot folder `_backups/legacy_llm_router_v1/` (and add `_backups/` to `.gitignore` if not already ignored so it never bloats future commits), copying these exact files verbatim while preserving their relative paths:
   - `server/modules/sources.ts`
   - `server/modules/pdf-multimodal-ocr.ts`
   - `server/modules/ai-analysis.ts`
   - `server/modules/sessions.ts`
   - `server/modules/recommendation-providers.ts`
   - `src/services/ai/types.ts`
   - `src/services/ai/freeAiGateway.ts`
   - `src/services/ai/chunker.ts`
   - `src/services/ai/analysisOrchestrator.ts`
   - `src/services/ai/deepCurriculumAgents.ts`
   - `src/services/ai/agents/documentAnalyzerAgent.ts`
   - `src/services/ai/agents/searchQueryRouterAgent.ts`
   - `src/services/ai/agents/qualityGateScorerAgent.ts`
   - `src/shared/deep-curriculum.ts`
   - `src/shared/sequential-curation.ts`
   - `src/shared/contracts.ts`
   - `src/shared/pdf-text-recovery.ts`
   - `src/lib/pdf-page-extractor.ts`
   - `src/components/SourceComposer.tsx` (or the active upload composer path)
   - `.env.example`
4. Run baseline verification commands and record their results in `_backups/legacy_llm_router_v1/BASELINE_REPORT.md`:
   - `npm run build` (verify Vite frontend bundling)
   - `npx tsx --test src/services/ai/ai-system.test.ts src/shared/deep-curriculum.test.ts src/shared/pdf-text-recovery.test.ts`
5. Switch to a new working branch: `refactor/openrouter-curriculum-v2`.
6. STOP and report completion. Do NOT edit any application logic in this step.
```

## Instant Rollback Commands

If you ever need to restore the legacy architecture completely or partially:

```bash
# Option 1: Full rollback via Git tag
git checkout v1-legacy-llm-router-backup

# Option 2: Restore specific files from the backup branch
git checkout backup/legacy-extraction-llm-router-v1 -- src/services/ai/freeAiGateway.ts src/services/ai/deepCurriculumAgents.ts server/modules/sources.ts
```

## Phased Migration Roadmap (Execute One Phase per Prompt)

Run `npm run build` and the relevant test suite after each phase before moving to the next:

| Phase | Reference File | Target Scope | Exit Criteria |
| :--- | :--- | :--- | :--- |
| **Phase 0** | `00_backup_and_migration_plan.md` | Git branch, tag, file snapshot, baseline report | Backup verified + `npm run build` passes |
| **Phase 1** | `01_openrouter_architecture_for_eduscroll.md` | Upgrade `types.ts`, `freeAiGateway.ts` (OpenRouter-first, Circuit Breaker, Global Semaphore, env models) + fix Gemini runtime fallback in `deepCurriculumAgents.ts` | `ai-system.test.ts` passes + `node server.ts` boots cleanly |
| **Phase 2** | `02_prompt_pass0_and_pass1_curriculum.md` | Upgrade `PASS0_SYSTEM_PROMPT` & `PASS1_SYSTEM_PROMPT` (concept abstraction, bilingual EN+AR Shorts queries, cross-page `previouslyExtractedConcepts` deduplication) | `deep-curriculum.test.ts` passes + clean Page 1–2 JSON output |
| **Phase 3** | `03_prompt_pass2_judge_and_search_contract.md` | Upgrade `STRICT_GATE_SYSTEM_PROMPT` with transcript excerpts, enforce YouTube Shorts filtering, and remove the 12-page truncation cap in `sessions.ts` | All unit tests pass + end-to-end SSE test on a real PDF |
| **Phase 4** | `04_prompt_multi_format_file_upload.md` | Extend file ingestion & upload UI to support **PDF (`.pdf`), Word (`.docx`), Plain Text (`.txt`), and Markdown (`.md`)** normalized into the same `RawPageText[]` contract | Upload & SSE streaming verified across `.pdf`, `.docx`, `.txt`, and `.md` |
