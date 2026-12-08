import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  FIRESTORE_LIMITS,
  assertNoForbiddenRawFields,
  sanitizeAnalyzedDocumentForFirestore,
  sanitizeFeedbackForFirestore,
  sanitizeSavedVideoForFirestore,
  sanitizeSessionForFirestore,
  sanitizeUserProfileForFirestore,
  stripForbiddenRawFields,
} from '../../src/shared/firestore-sanitizer.ts';
import {
  firestoreAdmin,
  getFirebaseAdminConfigStatus,
  normalizeFirebasePrivateKey,
  verifyFirebaseIdToken,
} from './firebase/admin.ts';
import { EduScrollStore } from '../store.ts';

test('stripForbiddenRawFields removes raw file buffers, Base64 blobs, and forbidden text keys recursively', () => {
  const dirty = {
    docId: 'abc123',
    title: 'Operating Systems Lecture',
    rawText: 'FULL RAW DOCUMENT TEXT DUMP THAT MUST NEVER REACH FIRESTORE',
    fileBuffer: Buffer.from('%PDF-1.7 raw pdf bytes'),
    buffer: new Uint8Array([1, 2, 3, 4]),
    fileData: 'data:application/pdf;base64,JVBERi0xLjQK',
    base64: 'JVBERi0xLjQK',
    pdfBytes: new Uint8Array([9, 8, 7]),
    extractedText: 'Full extracted text',
    pages: [{ pageNumber: 1, text: 'raw page text' }],
    nested: {
      ok: 'keep-me',
      rawFile: 'should-be-stripped',
      inlineBlob: 'data:image/png;base64,iVBORw0KGgo=',
    },
  };

  const cleaned = stripForbiddenRawFields(dirty) as Record<string, unknown>;
  assert.equal(cleaned.docId, 'abc123');
  assert.equal(cleaned.title, 'Operating Systems Lecture');
  assert.equal('rawText' in cleaned, false);
  assert.equal('fileBuffer' in cleaned, false);
  assert.equal('buffer' in cleaned, false);
  assert.equal('fileData' in cleaned, false);
  assert.equal('base64' in cleaned, false);
  assert.equal('pdfBytes' in cleaned, false);
  assert.equal('extractedText' in cleaned, false);
  assert.equal('pages' in cleaned, false);
  assert.deepEqual(cleaned.nested, { ok: 'keep-me' });

  // Asserting on cleaned output succeeds; asserting on dirty input throws
  assert.doesNotThrow(() => assertNoForbiddenRawFields(cleaned));
  assert.throws(() => assertNoForbiddenRawFields(dirty), /ZERO_RAW_FILES_VIOLATION/);
});

test('sanitizeAnalyzedDocumentForFirestore enforces Zero-Raw-Files and strict caps', () => {
  const oversizedKeywords = Array.from({ length: 150 }, (_, i) => `keyword-${i}`);
  const oversizedConcepts = Array.from({ length: 240 }, (_, i) => ({
    id: `c_${i}`,
    pageNumber: (i % 10) + 1,
    orderInPage: i % 5,
    title: `Concept ${i}`,
    searchableConceptEn: `Searchable concept ${i}`,
    searchableConceptAr: `مفهوم ${i}`,
    keyFactsFromPdf: ['fact 1', 'fact 2'],
    technicalTerms: [`term_${i}`],
    searchQueries: [`query ${i}`],
    rawText: 'SHOULD BE STRIPPED',
  }));

  const payload = sanitizeAnalyzedDocumentForFirestore({
    docId: 'sha256_deadbeef_01',
    title: 'A'.repeat(350),
    sourceFormat: 'pdf',
    fileSizeBytes: 512000,
    pageCount: 14,
    language: 'en',
    localVaultKeyId: 'user_1::sha256_deadbeef_01',
    rawText: 'NEVER STORE THIS',
    fileBuffer: new Uint8Array([37, 80, 68, 70]),
    contextProfile: {
      sourceDocumentLanguage: 'en',
      userTargetLanguage: 'en',
      primaryDomain: 'Distributed Systems',
      techStackOrFramework: ['Go', 'Raft'],
      requiredContextAnchors: ['Consensus'],
      forbiddenDriftTerms: ['Cooking'],
      documentSummary: 'S'.repeat(2500),
    },
    keywords: oversizedKeywords,
    concepts: oversizedConcepts,
  });

  assert.equal(payload.docId, 'sha256_deadbeef_01');
  assert.equal(payload.title.length, FIRESTORE_LIMITS.MAX_TITLE_LEN);
  assert.equal(payload.contextProfile.documentSummary.length, FIRESTORE_LIMITS.MAX_SUMMARY_LEN);
  assert.ok(payload.keywords.length <= FIRESTORE_LIMITS.MAX_KEYWORDS);
  assert.equal(payload.concepts.length, FIRESTORE_LIMITS.MAX_CONCEPTS);
  assert.equal('rawText' in (payload as unknown as Record<string, unknown>), false);
  assert.equal('fileBuffer' in (payload as unknown as Record<string, unknown>), false);
  assert.doesNotThrow(() => assertNoForbiddenRawFields(payload));
});

test('sanitizeUserProfileForFirestore, session, savedVideo, and feedback enforce bounds', () => {
  const profile = sanitizeUserProfileForFirestore({
    uid: 'firebase_uid_123',
    email: 'Learner@Example.COM',
    displayName: 'Nadia Ali',
    photoURL: 'https://lh3.googleusercontent.com/a/avatar',
    authProvider: 'google',
    locale: 'ar',
    onboardingCompleted: true,
    interests: Array.from({ length: 40 }, (_, i) => `Interest ${i}`),
    rawFile: 'malicious-attachment',
  });
  assert.equal(profile.uid, 'firebase_uid_123');
  assert.equal(profile.email, 'learner@example.com');
  assert.equal(profile.authProvider, 'google');
  assert.equal(profile.locale, 'ar');
  assert.equal(profile.interests.length, FIRESTORE_LIMITS.MAX_INTERESTS);

  const session = sanitizeSessionForFirestore({
    sessionId: 'sess_01',
    docId: 'doc_01',
    sourceTitle: 'Algorithms 101',
    targetLanguage: 'en',
    status: 'READY',
    lastActiveIndex: 2,
    reelRefs: Array.from({ length: 200 }, (_, i) => ({
      videoId: `vid_${i}`,
      provider: 'YOUTUBE',
      externalVideoId: `yt_${i}`,
      title: `Clip ${i}`,
      channelTitle: 'CS Channel',
      durationSeconds: 180,
      thumbnailUrl: 'https://i.ytimg.com/vi/abc/hqdefault.jpg',
      matchScore: 92,
      subConceptId: `p1_c${i}`,
      pageNumber: 1,
    })),
  });
  assert.equal(session.reelRefs.length, FIRESTORE_LIMITS.MAX_REEL_REFS);

  const saved = sanitizeSavedVideoForFirestore({
    videoKey: 'vid_1',
    videoId: 'vid_1',
    isSaved: true,
    originSessionId: 'sess_01',
    preservedSourceTitle: 'Algorithms 101',
    preservedTopicLabel: 'Dynamic Programming',
    title: 'DP in 5 minutes',
    channelTitle: 'CS Channel',
    thumbnailUrl: 'https://i.ytimg.com/vi/abc/hqdefault.jpg',
  });
  assert.equal(saved.videoKey, 'vid_1');
  assert.equal(saved.isSaved, true);

  const feedback = sanitizeFeedbackForFirestore({
    videoKey: 'vid_1',
    videoId: 'vid_1',
    reaction: 'like',
    isCompleted: true,
    watchCount: 3,
    skipCount: 0,
  });
  assert.equal(feedback.reaction, 'like');
  assert.equal(feedback.watchCount, 3);
});

test('normalizeFirebasePrivateKey safely unescapes \\n and strips outer quotes', () => {
  const raw = '"-----BEGIN PRIVATE KEY-----\\nLINE1\\nLINE2\\n-----END PRIVATE KEY-----\\n"';
  const normalized = normalizeFirebasePrivateKey(raw);
  assert.equal(
    normalized,
    '-----BEGIN PRIVATE KEY-----\nLINE1\nLINE2\n-----END PRIVATE KEY-----',
  );
  assert.equal(normalizeFirebasePrivateKey(undefined), '');
});

test('Firebase Admin degrades gracefully when env vars are absent', async () => {
  const status = getFirebaseAdminConfigStatus({});
  assert.equal(status.configured, false);
  assert.equal(status.mode, 'unconfigured');

  const saStatus = getFirebaseAdminConfigStatus({
    FIREBASE_PROJECT_ID: 'demo-proj',
    FIREBASE_CLIENT_EMAIL: 'svc@demo-proj.iam.gserviceaccount.com',
    FIREBASE_PRIVATE_KEY: '-----BEGIN PRIVATE KEY-----\\nabc\\n-----END PRIVATE KEY-----',
  });
  assert.equal(saStatus.configured, true);
  assert.equal(saStatus.mode, 'service_account');

  // Calling verification or Firestore admin writers without configured credentials returns safely
  const verified = await verifyFirebaseIdToken('not.a.valid.jwt.token');
  assert.equal(verified, null);
  const nonJwt = await verifyFirebaseIdToken('localhmac.token');
  assert.equal(nonJwt, null);

  if (!getFirebaseAdminConfigStatus().configured) {
    assert.equal(firestoreAdmin.isAvailable(), false);
    assert.equal(await firestoreAdmin.getUserProfile('u1'), null);
    assert.equal(await firestoreAdmin.saveAnalyzedDocument('u1', { docId: 'd1', title: 'T' }), null);
  }
});

test('EduScrollStore.upsertExternalUser links Firebase UID seamlessly with SQLite foreign keys', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eduscroll-fb-store-'));
  const dbPath = path.join(tmpDir, 'test.sqlite');
  const store = new EduScrollStore(dbPath);
  try {
    const linked = store.upsertExternalUser({
      id: 'firebase_uid_xyz987',
      email: 'student.firebase@example.com',
      displayName: 'Firebase Learner',
      preferredLocale: 'en',
      passwordHash: 'external_hash',
      passwordSalt: 'external_salt',
    });
    assert.equal(linked.id, 'firebase_uid_xyz987');
    assert.equal(linked.email, 'student.firebase@example.com');

    // Re-upserting same UID updates displayName cleanly without duplicating
    const updated = store.upsertExternalUser({
      id: 'firebase_uid_xyz987',
      email: 'student.firebase@example.com',
      displayName: 'Updated Firebase Learner',
      preferredLocale: 'ar',
      passwordHash: 'external_hash',
      passwordSalt: 'external_salt',
    });
    assert.equal(updated.id, 'firebase_uid_xyz987');
    assert.equal(updated.displayName, 'Updated Firebase Learner');

    // Preferences and study sessions work cleanly against the linked UID
    const prefs = store.upsertUserPreferences(linked.id, {
      selectedInterests: ['Algorithms', 'AI'],
    });
    assert.deepEqual(prefs.selectedInterests, ['Algorithms', 'AI']);
  } finally {
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
