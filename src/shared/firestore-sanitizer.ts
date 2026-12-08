import type { DocumentContextProfile, PageCurriculum, SubConceptNode } from './deep-curriculum.ts';

/**
 * Hard limits mirrored verbatim in `firestore.rules` to guarantee
 * validation synchronicity between application writes and Firestore rules.
 */
export const FIRESTORE_LIMITS = {
  MAX_INTERESTS: 25,
  MAX_INTEREST_LEN: 80,
  MAX_KEYWORDS: 100,
  MAX_KEYWORD_LEN: 80,
  MAX_CONCEPTS: 200,
  MAX_REEL_REFS: 150,
  MAX_TITLE_LEN: 200,
  MAX_SUMMARY_LEN: 1500,
  MAX_DISPLAY_NAME_LEN: 100,
  MAX_EMAIL_LEN: 160,
  MAX_PHOTO_URL_LEN: 512,
  MAX_VAULT_KEY_LEN: 200,
  MAX_KEY_FACTS_PER_CONCEPT: 8,
  MAX_TECH_TERMS_PER_CONCEPT: 12,
  MAX_QUERIES_PER_CONCEPT: 6,
  MAX_DOC_ID_LEN: 128,
} as const;

/**
 * Keys that represent raw file content or full raw extracted text dumps.
 * These MUST NEVER be persisted to Cloud Firestore or Firebase Storage.
 */
export const FORBIDDEN_RAW_FILE_KEYS = new Set<string>([
  'rawfile',
  'filebuffer',
  'buffer',
  'filedata',
  'base64',
  'rawtext',
  'blob',
  'pdfbytes',
  'extractedtext',
  'rawbytes',
  'pages',
  'pagetexts',
  'fulltext',
  'documentbytes',
]);

export type FirestoreAuthProvider = 'google' | 'password';
export type FirestoreLocale = 'ar' | 'en' | 'ru';
export type FirestoreSourceFormat = 'pdf' | 'docx' | 'txt' | 'md';
export type FirestoreDocumentLanguage = 'ar' | 'en' | 'ru' | 'mixed';

export interface FirestoreUserProfilePayload {
  uid: string;
  email: string;
  displayName: string;
  photoURL: string | null;
  authProvider: FirestoreAuthProvider;
  locale: FirestoreLocale;
  onboardingCompleted: boolean;
  interests: string[];
  interestWeights?: Record<string, number>;
}

export interface FirestoreConceptSummary {
  id: string;
  pageNumber: number;
  orderInPage: number;
  title: string;
  searchableConceptEn: string;
  searchableConceptAr: string;
  keyFactsFromPdf: string[];
  technicalTerms: string[];
  searchQueries: string[];
}

export interface FirestoreAnalyzedDocumentPayload {
  docId: string;
  title: string;
  sourceFormat: FirestoreSourceFormat;
  fileSizeBytes: number;
  pageCount: number;
  language: FirestoreDocumentLanguage;
  localVaultKeyId: string;
  contextProfile: DocumentContextProfile;
  keywords: string[];
  concepts: FirestoreConceptSummary[];
}

export interface FirestoreSessionReelRef {
  videoId: string;
  provider: string;
  externalVideoId: string;
  title: string;
  channelTitle: string;
  durationSeconds: number;
  thumbnailUrl: string;
  matchScore: number;
  subConceptId: string;
  pageNumber: number;
}

export interface FirestoreStudySessionPayload {
  sessionId: string;
  docId: string;
  sourceTitle: string;
  targetLanguage: FirestoreLocale;
  status: string;
  reelRefs: FirestoreSessionReelRef[];
  lastActiveIndex: number;
}

export interface FirestoreSavedVideoPayload {
  videoKey: string;
  videoId: string;
  isSaved: boolean;
  originSessionId: string | null;
  preservedSourceTitle: string;
  preservedTopicLabel: string;
  title: string;
  channelTitle: string;
  thumbnailUrl: string;
}

export interface FirestoreFeedbackPayload {
  videoKey: string;
  videoId: string;
  reaction: 'none' | 'like' | 'dislike';
  isCompleted: boolean;
  watchCount: number;
  skipCount: number;
}

function isBinaryLike(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  if (value instanceof Uint8Array || value instanceof ArrayBuffer) return true;
  if (ArrayBuffer.isView(value)) return true;
  if (typeof Blob !== 'undefined' && value instanceof Blob) return true;
  if (typeof Buffer !== 'undefined' && Buffer.isBuffer(value)) return true;
  return false;
}

function isBase64DataUri(value: string): boolean {
  return /^data:[^;,]+;base64,/i.test(value.trim());
}

/**
 * Recursively strips forbidden raw-file fields (`rawText`, `buffer`, `fileData`, `base64`, etc.),
 * binary buffers, and Base64 data URIs from any object before writing to Firestore.
 */
export function stripForbiddenRawFields<T>(input: T, depth = 0): T {
  if (depth > 8 || input === null || input === undefined) {
    return input;
  }
  if (isBinaryLike(input)) {
    return undefined as unknown as T;
  }
  if (typeof input === 'string') {
    if (isBase64DataUri(input)) {
      return '' as unknown as T;
    }
    return input;
  }
  if (Array.isArray(input)) {
    return input
      .map((item) => stripForbiddenRawFields(item, depth + 1))
      .filter((item) => item !== undefined) as unknown as T;
  }
  if (typeof input === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(input as Record<string, unknown>)) {
      if (FORBIDDEN_RAW_FILE_KEYS.has(key.toLowerCase())) {
        continue;
      }
      if (isBinaryLike(val)) {
        continue;
      }
      if (typeof val === 'string' && isBase64DataUri(val)) {
        continue;
      }
      const cleaned = stripForbiddenRawFields(val, depth + 1);
      if (cleaned !== undefined) {
        out[key] = cleaned;
      }
    }
    return out as T;
  }
  return input;
}

/**
 * Defense-in-depth assertion verifying that a Firestore payload contains zero raw file bytes,
 * Base64 blobs, or forbidden raw-document text keys.
 */
export function assertNoForbiddenRawFields(payload: unknown, path = 'root', depth = 0): void {
  if (depth > 8 || payload === null || payload === undefined) return;
  if (isBinaryLike(payload)) {
    throw new Error(`ZERO_RAW_FILES_VIOLATION: Binary buffer detected at ${path}`);
  }
  if (typeof payload === 'string' && isBase64DataUri(payload)) {
    throw new Error(`ZERO_RAW_FILES_VIOLATION: Base64 data URI detected at ${path}`);
  }
  if (Array.isArray(payload)) {
    for (let i = 0; i < payload.length; i++) {
      assertNoForbiddenRawFields(payload[i], `${path}[${i}]`, depth + 1);
    }
    return;
  }
  if (typeof payload === 'object') {
    for (const [key, val] of Object.entries(payload as Record<string, unknown>)) {
      if (FORBIDDEN_RAW_FILE_KEYS.has(key.toLowerCase())) {
        throw new Error(`ZERO_RAW_FILES_VIOLATION: Forbidden key "${key}" at ${path}.${key}`);
      }
      assertNoForbiddenRawFields(val, `${path}.${key}`, depth + 1);
    }
  }
}

function clampString(value: unknown, maxLen: number, fallback = ''): string {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.replace(/\s+/g, ' ').trim();
  if (!trimmed || isBase64DataUri(trimmed)) return fallback;
  return trimmed.slice(0, maxLen);
}

function clampStringList(value: unknown, maxItems: number, maxItemLen: number): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of value) {
    const cleaned = clampString(raw, maxItemLen);
    if (!cleaned) continue;
    const dedupKey = cleaned.toLowerCase();
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);
    out.push(cleaned);
    if (out.length >= maxItems) break;
  }
  return out;
}

export function sanitizeFirestoreId(raw: string, fallback = 'item'): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, FIRESTORE_LIMITS.MAX_DOC_ID_LEN);
  return cleaned || fallback;
}

export function inferSourceFormat(filename?: string | null): FirestoreSourceFormat {
  const lower = (filename ?? '').trim().toLowerCase();
  if (lower.endsWith('.docx')) return 'docx';
  if (lower.endsWith('.txt')) return 'txt';
  if (lower.endsWith('.md') || lower.endsWith('.markdown')) return 'md';
  return 'pdf';
}

export function normalizeFirestoreLocale(raw?: string | null): FirestoreLocale {
  if (raw === 'ar' || raw === 'ru') return raw;
  return 'en';
}

export function normalizeDocumentLanguage(raw?: string | null): FirestoreDocumentLanguage {
  if (raw === 'ar' || raw === 'en' || raw === 'ru' || raw === 'mixed') return raw;
  return 'en';
}

export function sanitizeUserProfileForFirestore(
  input: Record<string, unknown>,
): FirestoreUserProfilePayload {
  const stripped = stripForbiddenRawFields(input);
  const uid = sanitizeFirestoreId(String(stripped.uid ?? ''), 'unknown');
  const email = clampString(stripped.email, FIRESTORE_LIMITS.MAX_EMAIL_LEN).toLowerCase();
  const displayName = clampString(
    stripped.displayName,
    FIRESTORE_LIMITS.MAX_DISPLAY_NAME_LEN,
    email.split('@')[0] || 'Learner',
  );
  const rawPhoto =
    typeof stripped.photoURL === 'string' && /^https?:\/\//i.test(stripped.photoURL.trim())
      ? stripped.photoURL.trim().slice(0, FIRESTORE_LIMITS.MAX_PHOTO_URL_LEN)
      : null;
  const authProvider: FirestoreAuthProvider =
    stripped.authProvider === 'google' ? 'google' : 'password';
  const locale = normalizeFirestoreLocale(
    typeof stripped.locale === 'string' ? stripped.locale : undefined,
  );
  const onboardingCompleted = Boolean(stripped.onboardingCompleted);
  const interests = clampStringList(
    stripped.interests,
    FIRESTORE_LIMITS.MAX_INTERESTS,
    FIRESTORE_LIMITS.MAX_INTEREST_LEN,
  );

  const payload: FirestoreUserProfilePayload = {
    uid,
    email,
    displayName,
    photoURL: rawPhoto,
    authProvider,
    locale,
    onboardingCompleted,
    interests,
  };

  if (stripped.interestWeights && typeof stripped.interestWeights === 'object' && !Array.isArray(stripped.interestWeights)) {
    const cleanWeights: Record<string, number> = {};
    let count = 0;
    for (const [k, v] of Object.entries(stripped.interestWeights as Record<string, unknown>)) {
      if (count >= FIRESTORE_LIMITS.MAX_INTERESTS) break;
      const key = clampString(k, FIRESTORE_LIMITS.MAX_INTEREST_LEN);
      if (!key || typeof v !== 'number' || !Number.isFinite(v)) continue;
      cleanWeights[key] = Math.max(0, Math.min(100, Number(v.toFixed(4))));
      count += 1;
    }
    if (Object.keys(cleanWeights).length > 0) {
      payload.interestWeights = cleanWeights;
    }
  }

  assertNoForbiddenRawFields(payload);
  return payload;
}

export function sanitizeContextProfileForFirestore(
  raw: Partial<DocumentContextProfile> | Record<string, unknown> | null | undefined,
  fallbackTitle = 'Study Document',
): DocumentContextProfile {
  const cleaned = stripForbiddenRawFields((raw ?? {}) as Record<string, unknown>);
  return {
    sourceDocumentLanguage: normalizeFirestoreLocale(
      typeof cleaned.sourceDocumentLanguage === 'string' ? cleaned.sourceDocumentLanguage : 'en',
    ),
    userTargetLanguage: normalizeFirestoreLocale(
      typeof cleaned.userTargetLanguage === 'string' ? cleaned.userTargetLanguage : 'en',
    ),
    primaryDomain: clampString(cleaned.primaryDomain, 140, fallbackTitle.slice(0, 140) || 'General Study'),
    techStackOrFramework: clampStringList(cleaned.techStackOrFramework, 15, 80),
    requiredContextAnchors: clampStringList(cleaned.requiredContextAnchors, 15, 80),
    forbiddenDriftTerms: clampStringList(cleaned.forbiddenDriftTerms, 24, 80),
    documentSummary: clampString(
      cleaned.documentSummary,
      FIRESTORE_LIMITS.MAX_SUMMARY_LEN,
      fallbackTitle.slice(0, FIRESTORE_LIMITS.MAX_SUMMARY_LEN),
    ),
  };
}

export function sanitizeConceptSummary(raw: Partial<SubConceptNode> | Record<string, unknown>): FirestoreConceptSummary {
  const cleaned = stripForbiddenRawFields(raw as Record<string, unknown>);
  const pageNumber = Math.max(1, Math.min(500, Math.floor(Number(cleaned.pageNumber) || 1)));
  const orderInPage = Math.max(0, Math.min(100, Math.floor(Number(cleaned.orderInPage) || 0)));
  const title = clampString(cleaned.title, 160, 'Concept');
  const searchableConceptEn = clampString(cleaned.searchableConceptEn, 160, title);
  const searchableConceptAr = clampString(cleaned.searchableConceptAr, 160, '');
  const id = sanitizeFirestoreId(
    typeof cleaned.id === 'string' && cleaned.id.trim() ? cleaned.id : `p${pageNumber}_c${orderInPage}`,
    `p${pageNumber}_c${orderInPage}`,
  );
  return {
    id,
    pageNumber,
    orderInPage,
    title,
    searchableConceptEn,
    searchableConceptAr,
    keyFactsFromPdf: clampStringList(
      cleaned.keyFactsFromPdf,
      FIRESTORE_LIMITS.MAX_KEY_FACTS_PER_CONCEPT,
      240,
    ),
    technicalTerms: clampStringList(
      cleaned.technicalTerms,
      FIRESTORE_LIMITS.MAX_TECH_TERMS_PER_CONCEPT,
      80,
    ),
    searchQueries: clampStringList(
      cleaned.searchQueries,
      FIRESTORE_LIMITS.MAX_QUERIES_PER_CONCEPT,
      140,
    ),
  };
}

export function extractKeywordsFromAnalysis(
  contextProfile: DocumentContextProfile,
  concepts: ReadonlyArray<Pick<FirestoreConceptSummary, 'title' | 'searchableConceptEn' | 'technicalTerms'>>,
  extraKeywords: readonly string[] = [],
): string[] {
  const pool: string[] = [
    contextProfile.primaryDomain,
    ...contextProfile.techStackOrFramework,
    ...contextProfile.requiredContextAnchors,
    ...extraKeywords,
  ];
  for (const concept of concepts) {
    if (concept.title) pool.push(concept.title);
    if (concept.searchableConceptEn) pool.push(concept.searchableConceptEn);
    if (Array.isArray(concept.technicalTerms)) {
      pool.push(...concept.technicalTerms);
    }
  }
  return clampStringList(pool, FIRESTORE_LIMITS.MAX_KEYWORDS, FIRESTORE_LIMITS.MAX_KEYWORD_LEN);
}

export function flattenPageCurriculaToConcepts(pages: readonly PageCurriculum[]): FirestoreConceptSummary[] {
  const out: FirestoreConceptSummary[] = [];
  for (const page of pages) {
    for (const sub of page.subConcepts ?? []) {
      out.push(sanitizeConceptSummary(sub));
      if (out.length >= FIRESTORE_LIMITS.MAX_CONCEPTS) return out;
    }
  }
  return out;
}

export function sanitizeAnalyzedDocumentForFirestore(
  input: Record<string, unknown>,
): FirestoreAnalyzedDocumentPayload {
  const stripped = stripForbiddenRawFields(input);
  const docId = sanitizeFirestoreId(String(stripped.docId ?? ''), 'doc');
  const title = clampString(stripped.title, FIRESTORE_LIMITS.MAX_TITLE_LEN, 'Untitled Document');
  const sourceFormat = inferSourceFormat(
    typeof stripped.sourceFormat === 'string' ? `.${stripped.sourceFormat}` : title,
  );
  const fileSizeBytes = Math.max(0, Math.floor(Number(stripped.fileSizeBytes) || 0));
  const pageCount = Math.max(1, Math.min(500, Math.floor(Number(stripped.pageCount) || 1)));
  const language = normalizeDocumentLanguage(
    typeof stripped.language === 'string' ? stripped.language : undefined,
  );
  const localVaultKeyId = clampString(
    stripped.localVaultKeyId,
    FIRESTORE_LIMITS.MAX_VAULT_KEY_LEN,
    `vault:${docId}`,
  );
  const contextProfile = sanitizeContextProfileForFirestore(
    stripped.contextProfile as Record<string, unknown> | undefined,
    title,
  );

  const rawConcepts = Array.isArray(stripped.concepts) ? stripped.concepts : [];
  const concepts = rawConcepts
    .slice(0, FIRESTORE_LIMITS.MAX_CONCEPTS)
    .map((item) => sanitizeConceptSummary((item ?? {}) as Record<string, unknown>));

  const explicitKeywords = Array.isArray(stripped.keywords)
    ? stripped.keywords.filter((k): k is string => typeof k === 'string')
    : [];
  const keywords = extractKeywordsFromAnalysis(contextProfile, concepts, explicitKeywords);

  const payload: FirestoreAnalyzedDocumentPayload = {
    docId,
    title,
    sourceFormat,
    fileSizeBytes,
    pageCount,
    language,
    localVaultKeyId,
    contextProfile,
    keywords,
    concepts,
  };

  assertNoForbiddenRawFields(payload);
  return payload;
}

export function sanitizeSessionForFirestore(
  input: Record<string, unknown>,
): FirestoreStudySessionPayload {
  const stripped = stripForbiddenRawFields(input);
  const sessionId = sanitizeFirestoreId(String(stripped.sessionId ?? ''), 'session');
  const docId = sanitizeFirestoreId(String(stripped.docId ?? ''), 'doc');
  const sourceTitle = clampString(stripped.sourceTitle, FIRESTORE_LIMITS.MAX_TITLE_LEN, 'Study Session');
  const targetLanguage = normalizeFirestoreLocale(
    typeof stripped.targetLanguage === 'string' ? stripped.targetLanguage : 'en',
  );
  const status = clampString(stripped.status, 40, 'READY');
  const lastActiveIndex = Math.max(0, Math.floor(Number(stripped.lastActiveIndex) || 0));

  const rawRefs = Array.isArray(stripped.reelRefs) ? stripped.reelRefs : [];
  const reelRefs: FirestoreSessionReelRef[] = rawRefs
    .slice(0, FIRESTORE_LIMITS.MAX_REEL_REFS)
    .map((item) => {
      const r = (item ?? {}) as Record<string, unknown>;
      return {
        videoId: clampString(r.videoId, 128, ''),
        provider: clampString(r.provider, 32, 'YOUTUBE'),
        externalVideoId: clampString(r.externalVideoId, 128, ''),
        title: clampString(r.title, 200, ''),
        channelTitle: clampString(r.channelTitle, 120, ''),
        durationSeconds: Math.max(0, Math.min(7200, Math.floor(Number(r.durationSeconds) || 0))),
        thumbnailUrl: clampString(r.thumbnailUrl, 512, ''),
        matchScore: Math.max(0, Math.min(100, Math.round(Number(r.matchScore) || 0))),
        subConceptId: clampString(r.subConceptId, 128, ''),
        pageNumber: Math.max(1, Math.min(500, Math.floor(Number(r.pageNumber) || 1))),
      };
    })
    .filter((ref) => ref.videoId.length > 0 || ref.externalVideoId.length > 0);

  const payload: FirestoreStudySessionPayload = {
    sessionId,
    docId,
    sourceTitle,
    targetLanguage,
    status,
    reelRefs,
    lastActiveIndex,
  };

  assertNoForbiddenRawFields(payload);
  return payload;
}

export function sanitizeSavedVideoForFirestore(
  input: Record<string, unknown>,
): FirestoreSavedVideoPayload {
  const stripped = stripForbiddenRawFields(input);
  const videoKey = sanitizeFirestoreId(String(stripped.videoKey ?? stripped.videoId ?? ''), 'video');
  const payload: FirestoreSavedVideoPayload = {
    videoKey,
    videoId: clampString(stripped.videoId, 128, videoKey),
    isSaved: Boolean(stripped.isSaved ?? true),
    originSessionId:
      typeof stripped.originSessionId === 'string' && stripped.originSessionId.trim()
        ? sanitizeFirestoreId(stripped.originSessionId)
        : null,
    preservedSourceTitle: clampString(stripped.preservedSourceTitle, 200, 'Study Session'),
    preservedTopicLabel: clampString(stripped.preservedTopicLabel, 160, 'Study Clip'),
    title: clampString(stripped.title, 200, ''),
    channelTitle: clampString(stripped.channelTitle, 120, ''),
    thumbnailUrl: clampString(stripped.thumbnailUrl, 512, ''),
  };
  assertNoForbiddenRawFields(payload);
  return payload;
}

export function sanitizeFeedbackForFirestore(
  input: Record<string, unknown>,
): FirestoreFeedbackPayload {
  const stripped = stripForbiddenRawFields(input);
  const videoKey = sanitizeFirestoreId(String(stripped.videoKey ?? stripped.videoId ?? ''), 'video');
  const rawReaction = String(stripped.reaction ?? 'none').toLowerCase();
  const reaction: 'none' | 'like' | 'dislike' =
    rawReaction === 'like' ? 'like' : rawReaction === 'dislike' ? 'dislike' : 'none';
  const payload: FirestoreFeedbackPayload = {
    videoKey,
    videoId: clampString(stripped.videoId, 128, videoKey),
    reaction,
    isCompleted: Boolean(stripped.isCompleted),
    watchCount: Math.max(0, Math.floor(Number(stripped.watchCount) || 0)),
    skipCount: Math.max(0, Math.floor(Number(stripped.skipCount) || 0)),
  };
  assertNoForbiddenRawFields(payload);
  return payload;
}
