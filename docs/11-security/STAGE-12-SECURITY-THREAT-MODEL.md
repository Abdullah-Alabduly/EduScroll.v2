# Stage 12 — Security, Privacy & Threat Modeling

**Status:** `AUTONOMOUSLY APPROVED`  
**Decision Reference:** `DEC-017`–`DEC-020`, `DEC-032`, `DEC-039`, `DEC-056`, `DEC-057`, `DEC-060`

## 1. Threat Model (STRIDE Summary)

| Threat | Vector | Control Implemented |
|---|---|---|
| **SSRF / Internal Network Probing** | Malicious URL submitted to `POST /api/v1/sources/url` | Scheme allowlist (`http`/`https`), DNS pre-resolution blocking RFC1918/loopback/CGNAT/link-local/IPv6-ULA (`DEC-057`), redirect cap (`<=3`, re-validated each hop), `<=2MB` download limit, `8s` timeout. |
| **Prompt Injection via Study Material** | Adversarial instructions embedded inside PDF/webpage text | Random cryptographic nonce XML tags (`<study_source_{nonce}>`), system-level anti-injection instruction, zero tool calling, strict Zod `AI-SCH-001` output validation (`DEC-039`). |
| **Credential Theft / Session Hijacking** | Weak passwords, XSS token exfiltration, stolen refresh token replay | `crypto.scrypt` per-user random salt + `timingSafeEqual` (`Argon2id` in NestJS prod), `HttpOnly` signed cookies (never `localStorage`), SHA-256 refresh hash + `token_family_id` reuse detection revoking entire family (`DEC-032`). |
| **CSRF on Cookie Auth** | Cross-site form/fetch forging state changes | `SameSite` cookie policy + custom header validation (`X-EduScroll-Client: web`) + `Origin` check on mutating `/api/v1/*` requests (`DEC-056`). |
| **IDOR / Broken Object Level Auth** | Accessing another learner's source/session/saved item by ID | Server-side `userId` scoping on every repository read/write; returns `404` on mismatch. |
| **Malicious PDF / DoS** | Oversized file, non-PDF spoofed MIME, memory exhaustion | `10MB` `multer` hard cap, `%PDF-` magic byte verification, `<=50` page limit, ephemeral RAM buffer immediately discarded (`DEC-017`), per-IP/user rate limits. |
| **XSS / Content Injection** | Malicious HTML/JS in webpage title, summary, or video snippet | React text-only auto-escaping, zero `dangerouslySetInnerHTML`, `youtube-nocookie.com` iframe restricted by `videoId` regex `^[a-zA-Z0-9_-]{11}$`. |
| **Secret Leakage** | API keys in client bundle or logs | `GEMINI_API_KEY` & `YOUTUBE_API_KEY` strictly server-side (`process.env`); structured logger redacts `authorization`, `cookie`, `password`, and API keys. |

## 2. Privacy & Data Minimization
- Raw uploaded PDFs are never written to disk or object storage (`DEC-017`).
- Video embeds use privacy-enhanced `https://www.youtube-nocookie.com/embed/{videoId}` loaded strictly on explicit user click (`DEC-022`).
- Hard-delete on source/session removal purges extracted text and session records while preserving only explicitly bookmarked video metadata (`DEC-009`, `DEC-024`).
