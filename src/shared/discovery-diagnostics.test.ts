import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeDiscoveryDiagnosticCode,
  resolveEmptyFeedDiagnostic,
} from './discovery-diagnostics';

test('normalizeDiscoveryDiagnosticCode maps raw provider statuses to canonical VIDEO_* diagnostic codes', () => {
  assert.equal(normalizeDiscoveryDiagnosticCode('QUOTA_EXHAUSTED'), 'VIDEO_QUOTA_EXCEEDED');
  assert.equal(normalizeDiscoveryDiagnosticCode('QUOTA_CIRCUIT_OPEN'), 'VIDEO_QUOTA_EXCEEDED');
  assert.equal(normalizeDiscoveryDiagnosticCode('API_NOT_ENABLED'), 'VIDEO_API_NOT_ENABLED');
  assert.equal(normalizeDiscoveryDiagnosticCode('KEY_INVALID'), 'VIDEO_KEY_INVALID');
  assert.equal(normalizeDiscoveryDiagnosticCode('KEY_RESTRICTED'), 'VIDEO_KEY_RESTRICTED');
  assert.equal(normalizeDiscoveryDiagnosticCode('PROVIDER_UNCONFIGURED'), 'VIDEO_PROVIDER_NOT_CONFIGURED');
  assert.equal(normalizeDiscoveryDiagnosticCode('NETWORK_ERROR'), 'VIDEO_NETWORK_ERROR');
  assert.equal(normalizeDiscoveryDiagnosticCode('API_ERROR'), 'VIDEO_SEARCH_INTERRUPTED');
  assert.equal(normalizeDiscoveryDiagnosticCode('VIDEO_FILTERED_OUT'), 'VIDEO_FILTERED_OUT');
  assert.equal(normalizeDiscoveryDiagnosticCode(null), null);
});

test('resolveEmptyFeedDiagnostic prioritizes active concept filter with clear action button', () => {
  const ar = resolveEmptyFeedDiagnostic({
    locale: 'ar',
    selectedConcept: 'طبقة ربط البيانات',
    degradedReason: 'VIDEO_QUOTA_EXCEEDED',
  });
  assert.equal(ar.code, 'VIDEO_CONCEPT_FILTER_EMPTY');
  assert.equal(ar.canClearConceptFilter, true);
  assert.match(ar.description, /طبقة ربط البيانات/);
});

test('resolveEmptyFeedDiagnostic returns expressive localized messages for API key, quota, disabled API, and strict-filter causes', () => {
  const apiDisabledAr = resolveEmptyFeedDiagnostic({
    locale: 'ar',
    emptyReason: 'VIDEO_API_NOT_ENABLED',
  });
  assert.equal(apiDisabledAr.code, 'VIDEO_API_NOT_ENABLED');
  assert.equal(apiDisabledAr.severity, 'error');
  assert.match(apiDisabledAr.title, /YouTube Data API v3/);
  assert.match(apiDisabledAr.actionHint, /Google Cloud Console/);

  const keyInvalidAr = resolveEmptyFeedDiagnostic({
    locale: 'ar',
    degradedReason: 'VIDEO_KEY_INVALID',
  });
  assert.equal(keyInvalidAr.code, 'VIDEO_KEY_INVALID');
  assert.equal(keyInvalidAr.severity, 'error');
  assert.match(keyInvalidAr.title, /غير صالح/);

  const keyRestrictedEn = resolveEmptyFeedDiagnostic({
    locale: 'en',
    emptyReason: 'VIDEO_KEY_RESTRICTED',
  });
  assert.equal(keyRestrictedEn.code, 'VIDEO_KEY_RESTRICTED');
  assert.match(keyRestrictedEn.actionHint, /HTTP Referrer/);

  const quotaAr = resolveEmptyFeedDiagnostic({
    locale: 'ar',
    quotaMode: 'CACHE_ONLY',
  });
  assert.equal(quotaAr.code, 'VIDEO_QUOTA_EXCEEDED');
  assert.equal(quotaAr.severity, 'warning');
  assert.match(quotaAr.title, /الحصة اليومية/);

  const filteredAr = resolveEmptyFeedDiagnostic({
    locale: 'ar',
    rejectedCount: 14,
  });
  assert.equal(filteredAr.code, 'VIDEO_FILTERED_OUT');
  assert.match(filteredAr.description, /14/);

  const noMatchEn = resolveEmptyFeedDiagnostic({
    locale: 'en',
  });
  assert.equal(noMatchEn.code, 'VIDEO_NO_MATCHING_RESULTS');
  assert.equal(noMatchEn.canRetry, true);
});
