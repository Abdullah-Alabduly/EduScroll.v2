# EduScroll Firebase Auth, Cloud Firestore & Local Encrypted Vault Architecture

This document defines EduScroll's production-grade **Firebase Authentication (Google + Email/Password)**, **Cloud Firestore**, and **Zero-Raw-File Local Encrypted Storage** architecture.

---

## 1. Core Privacy & Security Principle: Zero Raw Files in the Cloud

EduScroll guarantees that **uploaded raw study files (`.pdf`, `.docx`, `.txt`, `.md`), binary buffers, Base64 blobs, and full raw document text dumps are NEVER persisted in Cloud Firestore, Firebase Storage, or server disks**.

- **On the user's device**: Uploaded files are encrypted client-side using Web Crypto API **`AES-GCM` (256-bit)** with a unique random 12-byte IV per file and a **non-extractable `CryptoKey` (`extractable: false`)** stored inside browser `IndexedDB` (`eduscroll_local_vault_v1`).
- **In transient server RAM**: When the user initiates study extraction, the file is uploaded over TLS to `POST /api/v1/sources/pdf` using Multer `memoryStorage()`. The buffer is parsed in RAM, immediately zeroed (`buffer.fill(0)`) and released (`req.file = undefined`), and never written to disk or Cloud Storage.
- **In Cloud Firestore**: Only compact, sanitized **post-AI-analysis outputs** are stored (`contextProfile`, `keywords`, `concepts`, `localVaultKeyId` pointer, study `sessions` with lightweight `reelRefs`, user `interests`, `savedVideos`, and `feedback`). This boundary is enforced in **three layers**: client serializer (`src/shared/firestore-sanitizer.ts`), server Admin SDK serializer (`server/modules/firebase/admin.ts`), and database-level rules (`firestore.rules`).

---

## 2. High-Level Architecture & Data-Flow Diagram

### Mermaid Diagram

```mermaid
flowchart LR
  subgraph Device["User Device (Browser)"]
    UI["React SPA\nAuthView / SourceComposer / ReelsFeed"]
    FBClient["Firebase Client SDK\nsrc/lib/firebase/client.ts\nGoogle + Email/Password\nbrowserLocalPersistence"]
    Vault["Local Encrypted Vault\nsrc/lib/local-file-vault.ts\nIndexedDB + AES-GCM-256\nNon-extractable CryptoKey"]
    UI -->|Sign In / ID Token| FBClient
    UI -->|Encrypt & Store Raw File| Vault
  end

  subgraph Server["Node.js / Express Server (Transient RAM)"]
    AuthBridge["Auth Bridge\nserver/modules/identity.ts\nPOST /api/v1/auth/firebase-session"]
    FBAdmin["Firebase Admin SDK\nserver/modules/firebase/admin.ts\nverifyIdToken(checkRevoked: true)"]
    MulterRAM["Transient Extractor\nserver/modules/sources.ts\nMulter memoryStorage -> buffer.fill(0)"]
    AI["Pass 0 + Pass 1 Curriculum AI\nserver/modules/sessions.ts\n8 SSE Events"]
    YT["Sticky Zero-Cost YouTube Engine\nserver/modules/zero-cost-youtube/*"]
    SQLite["SQLite Local Cache\nserver/store.ts\ndiscovery_query_cache / videos / sessions"]

    AuthBridge -->|Verify Bearer JWT| FBAdmin
    MulterRAM -->|In-Memory Text| AI
    AI -->|Search Queries| YT
    YT <-->|Cache Hits/Writes| SQLite
  end

  subgraph Cloud["Google Cloud / Firebase"]
    FBAuth["Firebase Authentication\nGoogle + Email/Password"]
    FS["Cloud Firestore\nusers/{uid}\n  /analyzedDocuments/{docId}\n  /sessions/{sessionId}\n  /savedVideos/{videoKey}\n  /feedback/{videoKey}"]
    Rules["firestore.rules\nOwner-Only + Zero-Raw-Files Guard"]
    FS --- Rules
  end

  FBClient <-->|OAuth / Credentials| FBAuth
  UI -->|HTTPS + Bearer ID Token| AuthBridge
  UI -->|Transient Multipart Upload| MulterRAM
  FBAdmin -->|Sanitized Post-AI Metadata ONLY| FS
  FBClient -->|Sanitized User Sync| FS
```

### ASCII Separation of Concerns

```text
+------------------------------------------------------------------------------+
| USER DEVICE (BROWSER)                                                        |
|  - Raw Files (.pdf/.docx/.txt/.md) --> AES-GCM-256 + 12B IV --> IndexedDB    |
|    (eduscroll_local_vault_v1: device_keys [extractable:false] + files)       |
|  - Firebase Auth (Google + Email/Password, browserLocalPersistence)          |
+----------------------------+-----------------------------+-------------------+
                             |                             |
     (1) Transient Multipart | (RAM only, zeroed)          | (2) Bearer ID Token
                             v                             v
+------------------------------------------------------------------------------+
| NODE.JS SERVER (server.ts)                                                   |
|  - Multer memoryStorage() -> PDF/text extraction -> buffer.fill(0)           |
|  - Firebase Admin verifyIdToken(token, checkRevoked: true)                   |
|  - POST /api/v1/auth/firebase-session -> HttpOnly cookies + SQLite UID link  |
|  - Sticky Zero-Cost YouTube Engine + SQLite discovery_query_cache/videos     |
+---------------------------------------+--------------------------------------+
                                        |
              (3) Sanitized Post-AI JSON ONLY (stripForbiddenRawFields)
                                        v
+------------------------------------------------------------------------------+
| CLOUD FIRESTORE (Protected by firestore.rules)                               |
|  - users/{uid}                                (Profile, interests, locale)   |
|  - users/{uid}/analyzedDocuments/{docId}      (contextProfile, keywords,     |
|                                                concepts, localVaultKeyId)    |
|  - users/{uid}/sessions/{sessionId}           (Study sessions + reelRefs)    |
|  - users/{uid}/savedVideos/{videoKey}         (Bookmarks)                    |
|  - users/{uid}/feedback/{videoKey}            (Likes/dislikes/watch counts)  |
+------------------------------------------------------------------------------+
```

---

## 3. Cloud Firestore Schema Reference

All user data is strictly scoped under `users/{uid}` (private to the authenticated owner `uid`). Collection enumeration on `/users` is denied (`allow list: if false`).

### 3.1 `users/{uid}`
| Field | Type | Constraints / Notes |
| --- | --- | --- |
| `uid` | `string` | Immutable; must equal path `{uid}` (`^[a-zA-Z0-9_-]{1,128}$`) |
| `email` | `string` | Lowercased, max 160 chars |
| `displayName` | `string` | 1–100 chars |
| `photoURL` | `string \| null` | `null` or `http(s)://` URL, max 512 chars |
| `authProvider` | `'google' \| 'password'` | Identity provider enum |
| `locale` | `'ar' \| 'en' \| 'ru'` | Preferred UI / target language |
| `onboardingCompleted` | `boolean` | `true` once Interests Setup completes |
| `interests` | `string[]` | Deduplicated learning tags, **max 25** items (max 80 chars each) |
| `interestWeights` | `Record<string, number>` *(optional)* | Adaptive ranking weights, max 25 keys |
| `createdAt` | `Timestamp` | Immutable server timestamp |
| `updatedAt` | `Timestamp` | Server timestamp |
| `lastLoginAt` | `Timestamp` | Server timestamp |

### 3.2 `users/{uid}/analyzedDocuments/{docId}` *(Post-AI Metadata ONLY)*
| Field | Type | Constraints / Notes |
| --- | --- | --- |
| `docId` | `string` | Immutable; matches SHA-256 `contentHash` (`<= 128` chars) |
| `title` | `string` | Sanitized document title (1–200 chars) |
| `sourceFormat` | `'pdf' \| 'docx' \| 'txt' \| 'md'` | File format label |
| `fileSizeBytes` | `number` | File size metadata (`0..104857600`) |
| `pageCount` | `number` | `1..500` |
| `language` | `'ar' \| 'en' \| 'ru' \| 'mixed'` | Detected source language |
| `localVaultKeyId` | `string` | Local IndexedDB pointer (`${uid}::${docId}`), max 200 chars — **never** a URL or `data:` URI |
| `contextProfile` | `DocumentContextProfile` | `primaryDomain`, `techStackOrFramework` (<=15), `requiredContextAnchors` (<=15), `forbiddenDriftTerms` (<=24), `documentSummary` (<=1500 chars) |
| `keywords` | `string[]` | Deduplicated AI-extracted terms, **max 100** items |
| `concepts` | `FirestoreConceptSummary[]` | Compact AI-extracted concept nodes (`id`, `pageNumber`, `orderInPage`, `title`, `searchableConceptEn`, `searchableConceptAr`, `keyFactsFromPdf`, `technicalTerms`, `searchQueries`), **max 200** items |
| `createdAt`, `updatedAt` | `Timestamp` | Server timestamps (`createdAt` immutable) |

### 3.3 `users/{uid}/sessions/{sessionId}`
| Field | Type | Constraints / Notes |
| --- | --- | --- |
| `sessionId` | `string` | Immutable; matches path `{sessionId}` |
| `docId` | `string` | Foreign reference to `analyzedDocuments/{docId}` |
| `sourceTitle` | `string` | 1–200 chars |
| `targetLanguage` | `'ar' \| 'en' \| 'ru'` | Session language |
| `status` | `string` | Session status (`READY`, `PROCESSING`, etc., <=40 chars) |
| `reelRefs` | `FirestoreSessionReelRef[]` | Lightweight video metadata (`videoId`, `provider`, `externalVideoId`, `title`, `channelTitle`, `durationSeconds`, `thumbnailUrl`, `matchScore`, `subConceptId`, `pageNumber`), **max 150** |
| `lastActiveIndex` | `number` | Current feed index (`0..500`) |
| `createdAt`, `updatedAt` | `Timestamp` | Server timestamps |

### 3.4 `users/{uid}/savedVideos/{videoKey}`
| Field | Type | Constraints / Notes |
| --- | --- | --- |
| `videoKey` | `string` | Immutable sanitized key |
| `videoId` | `string` | Canonical video ID (<=128 chars) |
| `isSaved` | `boolean` | Bookmark state (unsaving deletes the doc) |
| `originSessionId` | `string \| null` | Optional study session ID |
| `preservedSourceTitle` | `string` | <=200 chars |
| `preservedTopicLabel` | `string` | <=160 chars |
| `title`, `channelTitle`, `thumbnailUrl` | `string` | Display metadata |
| `createdAt`, `updatedAt` | `Timestamp` | Server timestamps |

### 3.5 `users/{uid}/feedback/{videoKey}`
| Field | Type | Constraints / Notes |
| --- | --- | --- |
| `videoKey` | `string` | Immutable sanitized key |
| `videoId` | `string` | Canonical video ID |
| `reaction` | `'none' \| 'like' \| 'dislike'` | User reaction |
| `isCompleted` | `boolean` | Watch completion flag |
| `watchCount`, `skipCount` | `number` | Non-negative counters (`0..100000`) |
| `createdAt`, `updatedAt` | `Timestamp` | Server timestamps |

---

## 4. Multi-Layer Security & Encryption Matrix

| Layer | Mechanism | Enforcement Point | What It Protects Against |
| --- | --- | --- | --- |
| **In-Transit** | HTTPS / TLS 1.3 | Browser <-> Express / Firebase | Eavesdropping & MITM token interception |
| **Session Auth** | Firebase Auth (`browserLocalPersistence`) + `verifyIdToken(token, true)` (`checkRevoked: true`) + `HttpOnly`/`SameSite=Lax` app cookies | `src/lib/firebase/client.ts`, `server/modules/firebase/admin.ts`, `server/modules/identity.ts` | Session hijacking, revoked-token replay, XSS cookie theft |
| **Cloud Access Control** | Per-UID owner rules (`request.auth.uid == uid`), default deny all, immutable `uid`/`createdAt`, strict `hasOnly` allowlists | `firestore.rules` | Cross-tenant IDOR, mass assignment, privilege escalation |
| **Cloud Data At Rest** | Google Cloud default AES-256 encryption | Cloud Firestore | Physical storage compromise |
| **Zero-Raw-Files Guard** | Forbidden key blocklist (`rawFile`, `fileBuffer`, `buffer`, `fileData`, `base64`, `rawText`, `blob`, `pdfBytes`, `extractedText`, `pages`, etc.) + Base64 data URI stripping + Multer `memoryStorage()` with `buffer.fill(0)` | `src/shared/firestore-sanitizer.ts`, `server/modules/sources.ts`, `firestore.rules` | Accidental leakage of proprietary/private user documents into cloud storage |
| **Device Vault At Rest** | Web Crypto API `AES-GCM-256`, unique random 12-byte IV per file, non-extractable `CryptoKey` (`extractable: false`) in IndexedDB `device_keys` | `src/lib/local-file-vault.ts` | Plaintext file inspection in browser IndexedDB storage & raw key extraction by scripts |
| **Server/Client Boundary** | `firebase` strictly under `src/lib/firebase/*`; `firebase-admin` & `youtubei.js` strictly under `server/modules/*` | Module architecture & Vite bundle verification | Leaking Admin credentials or Node-only SDKs into browser bundles |

---

## 5. Firebase Console Setup Checklist

Follow these steps to activate Firebase Authentication and Cloud Firestore for your deployment:

1. **Create / Select Firebase Project**
   - Open [Firebase Console](https://console.firebase.google.com/) and create or select your project.
2. **Enable Authentication Providers**
   - Go to **Authentication -> Sign-in method**.
   - Enable **Google** (configure project support email).
   - Enable **Email/Password** (leave Email link optional).
3. **Configure Authorized Domains**
   - Go to **Authentication -> Settings -> Authorized domains**.
   - Add `localhost`, your Google AI Studio preview domain, and your production Cloud Run / custom domain.
4. **Provision Cloud Firestore**
   - Go to **Firestore Database -> Create database** in **Production mode** (select your target region, e.g., `us-central1` or `eur3`).
5. **Deploy Security Rules & Composite Indexes**
   - Install Firebase CLI (`npm i -g firebase-tools`), run `firebase login`, and deploy:
     ```bash
     firebase deploy --only firestore:rules,firestore:indexes
     ```
   - Or paste `firestore.rules` directly into **Firestore Database -> Rules** and publish.
6. **Register Web App (Client Config)**
   - Go to **Project Settings -> General -> Your apps -> Add Web App**.
   - Copy the config values into `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_APP_ID`, and `VITE_FIREBASE_MESSAGING_SENDER_ID`.
7. **Generate Service Account Credentials (Server Admin SDK)**
   - Go to **Project Settings -> Service accounts -> Generate new private key**.
   - Set `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, and `FIREBASE_PRIVATE_KEY` (preserving `\n` escapes; `normalizeFirebasePrivateKey()` unescapes them safely at runtime).
   - *Note*: On Cloud Run, you may omit `FIREBASE_CLIENT_EMAIL`/`FIREBASE_PRIVATE_KEY` and rely on Application Default Credentials (ADC) if the Cloud Run service account has Firebase Auth Admin + Cloud Datastore User IAM roles.
8. **Graceful Unconfigured Mode**
   - If these environment variables are omitted (e.g., local CI tests or preview without secrets), EduScroll degrades safely without crashing, preserving SQLite sessions, local auth, and the Zero-Cost YouTube Engine.
