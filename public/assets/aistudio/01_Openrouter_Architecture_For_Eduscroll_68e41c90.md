# Phase 1: Final OpenRouter-First + Gemini OCR/Embeddings Architecture

This specification upgrades the audited architecture (`text_extraction_llm_router_audit.md`) to achieve **80–90%+ conceptual match quality** across multi-page technical PDFs while preserving all TypeScript contracts, SSE events, Node native TypeScript compatibility (`node server.ts`), and Vite browser-safety (`npm run build`).

## 1. Final Provider Allocation

| Provider | Env Var | Final Role | Engineering Rationale |
| :--- | :--- | :--- | :--- |
| **OpenRouter (Primary)** | `OPENROUTER_API_KEY` | **Primary LLM hub** for all Pass 0, Pass 1, and Pass 2 tasks (identity lock, hierarchical extraction, bilingual query generation, strict judging) | Large context windows (64K–1M tokens), no 8K TPM bottleneck, access to top bilingual reasoning models under one key with automatic fallback chains. |
| **Google Gemini (Direct)** | `GEMINI_API_KEY` | **Three specialized roles:** (1) Multimodal PDF OCR (`pdf-multimodal-ocr.ts`), (2) Embeddings (`gemini-embedding-2`), (3) True runtime fallback in `deepCurriculumAgents.ts` if OpenRouter fails at runtime | Best-in-class visual OCR for scanned/garbled Arabic PDFs and already cached in SQLite for embeddings. |
| **Groq (Optional Legacy)** | `GROQ_API_KEY` *(optional)* | **Demoted from primary**; used only as an optional fallback if `OPENROUTER_API_KEY` is absent | Eliminates 8K TPM / 30 RPM rate-limit stalls across concurrent Pass 1 and Pass 2 workers. |

## 2. Environment Configuration Presets (`.env`)

### Preset A — Recommended Production (Best Value & Quality)

```env
# Primary LLM Hub (OpenRouter-First)
OPENROUTER_API_KEY=your_openrouter_key_here
AI_ENFORCE_FREE_ONLY=false
AI_MAX_GLOBAL_CONCURRENCY=3

# Per-Stage Model Chains (ordered primary -> fallbacks)
OPENROUTER_PASS0_MODELS=google/gemini-2.5-flash,qwen/qwen-2.5-72b-instruct,openrouter/free
OPENROUTER_EXTRACTOR_MODELS=google/gemini-2.5-flash,deepseek/deepseek-chat,qwen/qwen-2.5-72b-instruct
OPENROUTER_QUERY_MODELS=google/gemini-2.5-flash,qwen/qwen-2.5-7b-instruct,openrouter/free
OPENROUTER_JUDGE_MODELS=google/gemini-2.5-flash,qwen/qwen-2.5-72b-instruct,meta-llama/llama-3.3-70b-instruct

# Direct Gemini Services (Multimodal PDF OCR + Embeddings + Emergency Runtime Fallback)
GEMINI_API_KEY=your_gemini_key_here

# Optional Legacy Fallback
GROQ_API_KEY=
```

### Preset B — 100% Free Tier (Development & Testing)

```env
OPENROUTER_API_KEY=your_openrouter_key_here
AI_ENFORCE_FREE_ONLY=true
AI_MAX_GLOBAL_CONCURRENCY=2

OPENROUTER_PASS0_MODELS=openrouter/free,nvidia/nemotron-3.5-lightning:free
OPENROUTER_EXTRACTOR_MODELS=qwen/qwen-2.5-72b-instruct:free,openrouter/free,google/gemma-4-31b-it:free
OPENROUTER_QUERY_MODELS=openrouter/free,google/gemma-4-26b-a4b-it:free
OPENROUTER_JUDGE_MODELS=meta-llama/llama-3.3-70b-instruct:free,openrouter/free,google/gemma-4-31b-it:free

GEMINI_API_KEY=your_gemini_key_here
GROQ_API_KEY=
```

## 3. Repository File Change Map

| Layer | Files | Architectural Decision |
| :--- | :--- | :--- |
| **PDF Ingestion, Arabic Recovery & OCR** | `sources.ts`, `pdf-multimodal-ocr.ts`, `pdf-text-recovery.ts`, `pdf-page-extractor.ts` | **Keep unchanged** (CMap + RTL recovery + Gemini OCR work well). Add `GEMINI_API_KEY` and `OPENROUTER_*` to `.env.example`. |
| **Shared Contracts & SSE** | `src/shared/deep-curriculum.ts`, `src/shared/contracts.ts`, `src/lib/progressive-discovery.ts` | **Keep all 8 SSE event names unchanged**; add only backward-compatible optional fields to `SubConceptNode`. |
| **LLM Router** | `src/services/ai/types.ts`, `src/services/ai/freeAiGateway.ts` | **Upgrade to OpenRouter-First** with env-driven per-stage chains, an in-memory per-model **Circuit Breaker** (`60–180s` cooldown on `429`/`5xx`), and a **Global Concurrency Semaphore**. |
| **Progressive SSE Agents** | `src/services/ai/deepCurriculumAgents.ts` | **Upgrade Pass 0, Pass 1, and Pass 2 prompts** (Files `02` & `03`) + fix `runResilientJsonCall()` to fall back to Gemini on runtime failures before degrading to deterministic regex builders. |
| **Session Pipeline** | `server/modules/sessions.ts:424` | Override `segmentDocumentPages` `maxPages` to `50` to remove the silent 12-page truncation. |

## 4. Non-Negotiable Runtime Constraints

* **Node Native TypeScript (`"start": "node server.ts"`):**
  * Every relative import in server-executed files (`server/*`, `src/services/ai/*`, server-imported `src/shared/*`) MUST use explicit `.ts` extensions.
  * All type-only imports MUST use `import type { ... }` or inline `type` specifiers.
  * Never use non-erasable TypeScript syntax (`enum`, `namespace`, parameter properties).
* **Vite Frontend Boundary (`npm run build`):**
  * Zero imports of `src/services/ai/*` or `server/*` inside `src/components/*` or `src/lib/*`.
  * `src/shared/deep-curriculum.ts` MUST remain 100% browser-safe (zero `node:*` imports).
* **Error Classification Contract (`sessions.ts` & Tests):**
  * Preserve `AiQuotaError` (`AI_QUOTA_EXCEEDED`), `AiAnalysisError` (`AI_ANALYSIS_FAILED`), `SourceExtractionError`, and `AI_NON_FREE_MODEL_BLOCKED` (when `AI_ENFORCE_FREE_ONLY=true`).

## 5. Prompt 1 — Phase 1 Refactor (Copy-Paste to Coding Agent)

```text
PHASE 1 REFACTOR: Upgrade `src/services/ai/types.ts`, `src/services/ai/freeAiGateway.ts`, and `runResilientJsonCall` in `src/services/ai/deepCurriculumAgents.ts` to the OpenRouter-First + Gemini OCR/Embeddings architecture.

Requirements:
1. Maintain 100% Node native TypeScript compatibility (explicit `.ts` relative extensions, `import type`, no `enum`, no namespaces). Never import server or `src/services/ai/*` modules into frontend files.
2. Switch `FreeAiGateway` to OpenRouter-First whenever `OPENROUTER_API_KEY` is configured. Read per-stage model chains from environment variables:
   - `OPENROUTER_PASS0_MODELS`
   - `OPENROUTER_EXTRACTOR_MODELS`
   - `OPENROUTER_QUERY_MODELS`
   - `OPENROUTER_JUDGE_MODELS`
   Default to `google/gemini-2.5-flash` -> `deepseek/deepseek-chat` / `qwen/qwen-2.5-72b-instruct` -> `openrouter/free`.
3. Gate strict free-only model enforcement behind `AI_ENFORCE_FREE_ONLY` (preserve `AI_NON_FREE_MODEL_BLOCKED` behavior when `AI_ENFORCE_FREE_ONLY=true` so existing unit tests stay green, while allowing `AI_ENFORCE_FREE_ONLY=false` in production `.env`).
4. Implement an in-memory per-model Circuit Breaker / cooldown map (`modelCooldownUntil`, 60s–180s cooldown on HTTP 429 or repeated 5xx) inside `freeAiGateway.ts` so concurrent Pass 1 and Pass 2 workers immediately skip rate-limited models instead of stalling.
5. Add a shared concurrency semaphore (`AI_MAX_GLOBAL_CONCURRENCY`, default 3) inside `FreeAiGateway` to coordinate Pass 1 and Pass 2 requests.
6. Fix `runResilientJsonCall()` in `src/services/ai/deepCurriculumAgents.ts` so that if `FreeAiGateway` throws at runtime AND `GEMINI_API_KEY` is configured, it falls back to Gemini (`gemini-3.1-flash-lite`) before degrading to deterministic regex builders.
7. Update `.env.example` to document `OPENROUTER_PASS0_MODELS`, `OPENROUTER_EXTRACTOR_MODELS`, `OPENROUTER_QUERY_MODELS`, `OPENROUTER_JUDGE_MODELS`, `AI_ENFORCE_FREE_ONLY`, `AI_MAX_GLOBAL_CONCURRENCY`, and `GEMINI_API_KEY`.
8. Run `npm run build` and `npx tsx --test src/services/ai/ai-system.test.ts` and verify all checks pass.
```
