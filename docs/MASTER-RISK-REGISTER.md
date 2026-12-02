# EduScroll — Master Risk Register

| ID | Risk | Severity | Likelihood | Mitigation / Current Status |
|---|---|---|---|---|
| `RSK-001` | YouTube Data API daily quota exhaustion (10,000 units/day default) | High | High | Mitigated in design & code via `24h` query cache (`DEC-021`), `<=4` queries/session cap (`DEC-040`), batched `videos.list`, and `provider_quota_ledger` 80%/95% circuit breaker (`DEC-029`). |
| `RSK-002` | `YOUTUBE_API_KEY` absent in sandbox/dev environment | Medium | High | Handled honestly (`DEC-059`): extraction & real Gemini analysis run normally; session surfaces `PARTIAL_DEGRADED` (`VIDEO_PROVIDER_NOT_CONFIGURED`) without fabricating video results. |
| `RSK-003` | Arabic PDF font encoding produces garbled glyph strings | High | Medium | Mitigated via Unicode NFC normalization + Arabic garble detector (`EXC-010`) rejecting corrupted extractions with actionable Arabic/English guidance. |
| `RSK-004` | Prompt injection embedded in uploaded academic PDFs or scraped webpages | High | Medium | Mitigated via per-request cryptographic nonce delimiters, zero tool calling, and strict Zod output schemas (`DEC-039`). |
| `RSK-005` | SSRF via user-submitted URLs targeting cloud metadata or loopback services | Critical | Medium | Mitigated via scheme allowlist, DNS lookup IP blocklist on every hop (`DEC-057`), `<=3` redirects, and `<=2MB` download cap. |
| `RSK-006` | Sandbox persistence vs. PostgreSQL 16 production drift | Medium | Low | Mitigated via clean repository abstraction (`server/store.ts`) enforcing identical relational invariants (`DEC-009`, `DEC-027`, `DEC-029`, `DEC-035`) documented in `STAGE-15-RUNTIME-MAPPING.md`. |
| `RSK-007` | Cookie blocking in cross-origin preview iframes | Medium | Medium | Mitigated via `SameSite=None; Secure; Partitioned` when HTTPS/forwarded-proto is detected and `SameSite=Lax` on local HTTP (`DEC-056`). |
